import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import type { VideoSample } from 'mediabunny'
import { getAssetList } from '@/shared/api/assets'
import { createFrameReader, type FrameMetadata, type FrameReader } from '../frameReader'
import MediaFrameLab from '../MediaFrameLab.vue'

vi.mock('../frameReader', () => ({ createFrameReader: vi.fn() }))
vi.mock('@/shared/api/assets', () => ({
  getAssetList: vi.fn(),
  getAssetFileUrl: (id: string) => `/api/assets/${id}/file`,
}))

const info: FrameMetadata = {
  duration: 5,
  startTimestamp: 0.04,
  width: 1920,
  height: 1080,
  codec: 'avc',
}
let wrapper: VueWrapper | undefined
let reader: FrameReader

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function sample(timestamp = 0.04) {
  return { timestamp, draw: vi.fn(), close: vi.fn() } as unknown as VideoSample
}

function makeReader(): FrameReader {
  return {
    readMetadata: vi.fn().mockResolvedValue(info),
    getSample: vi.fn().mockImplementation(async () => sample()),
    getSamples: vi.fn().mockImplementation(async function* () { yield sample() }),
    dispose: vi.fn(),
  }
}

async function openPage() {
  wrapper = mount(MediaFrameLab, { global: { stubs: { RouterLink: true } } })
  await flushPromises()
  await wrapper.get('#lab-asset').setValue('one')
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('VideoDecoder', class {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    clearRect: vi.fn(),
  } as unknown as CanvasRenderingContext2D)
  vi.mocked(getAssetList).mockResolvedValue(
    ['one', 'two'].map((id) => ({
      id,
      name: `视频-${id}`,
      type: 'video',
      mimeType: 'video/mp4',
      ratio: '16:9',
      duration: 5,
      createdAt: '',
    })),
  )
  reader = makeReader()
  vi.mocked(createFrameReader).mockReturnValue(reader)
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('独立取帧页：这些替身只验证控制逻辑，不证明浏览器能解码', () => {
  it('读取真实资产地址、展示元数据，绘制后立即关闭样本', async () => {
    const first = sample()
    vi.mocked(reader.getSample).mockResolvedValue(first)
    const page = await openPage()
    expect(createFrameReader).toHaveBeenCalledWith('/api/assets/one/file', expect.any(Function))
    expect(page.text()).toContain('1920 × 1080 · 5.000 秒')
    expect(first.draw).toHaveBeenCalledWith(expect.anything(), 0, 0, 960, 540)
    expect(first.close).toHaveBeenCalledTimes(1)
    expect(page.get('.frame-result').text()).toContain('0.000 秒')
  })

  it('快速拖动只保留最后一个待处理目标，旧帧不得绘制但必须关闭', async () => {
    const page = await openPage()
    const oldRequest = deferred<VideoSample>()
    const latest = sample(3.04)
    vi.mocked(reader.getSample)
      .mockClear()
      .mockReturnValueOnce(oldRequest.promise)
      .mockResolvedValueOnce(latest)
    await page.get('#lab-time').setValue(1)
    await page.get('#lab-time').setValue(2)
    await page.get('#lab-time').setValue(3)
    expect(reader.getSample).toHaveBeenCalledTimes(1)
    const old = sample(1.04)
    oldRequest.resolve(old)
    await flushPromises()
    expect(vi.mocked(reader.getSample).mock.calls).toEqual([[1], [3]])
    expect(old.draw).not.toHaveBeenCalled()
    expect(old.close).toHaveBeenCalledTimes(1)
    expect(latest.draw).toHaveBeenCalledTimes(1)
    expect(latest.close).toHaveBeenCalledTimes(1)
    expect(page.get('.frame-result').text()).toContain('3.000 秒')
  })

  it('旧目标失败不覆盖新目标，新目标仍然继续', async () => {
    const page = await openPage()
    const oldRequest = deferred<VideoSample>()
    vi.mocked(reader.getSample)
      .mockReturnValueOnce(oldRequest.promise)
      .mockResolvedValueOnce(sample(3.04))
    await page.get('#lab-time').setValue(1)
    await page.get('#lab-time').setValue(3)
    oldRequest.reject(new Error('过期错误'))
    await flushPromises()
    expect(page.text()).not.toContain('过期错误')
    expect(page.get('.frame-result').text()).toContain('3.000 秒')
  })

  it('更换素材释放旧 Input，旧帧不能覆盖新素材', async () => {
    const page = await openPage()
    const pending = deferred<VideoSample>()
    vi.mocked(reader.getSample).mockReturnValueOnce(pending.promise)
    await page.get('#lab-time').setValue(2)
    const nextReader = makeReader()
    vi.mocked(createFrameReader).mockReturnValue(nextReader)
    await page.get('#lab-asset').setValue('two')
    await flushPromises()
    const old = sample(2.04)
    pending.resolve(old)
    await flushPromises()
    expect(reader.dispose).toHaveBeenCalledTimes(1)
    expect(old.draw).not.toHaveBeenCalled()
    expect(old.close).toHaveBeenCalledTimes(1)
    expect(page.get('h2').text()).toBe('视频-two')
    expect(page.get('.frame-result').text()).toContain('0.000 秒')
  })

  it('加载元数据时切换，旧元数据不能创建取帧请求', async () => {
    const pending = deferred<FrameMetadata>()
    vi.mocked(reader.readMetadata).mockReturnValue(pending.promise)
    const page = await openPage()
    const nextReader = makeReader()
    vi.mocked(createFrameReader).mockReturnValue(nextReader)
    await page.get('#lab-asset').setValue('two')
    await flushPromises()
    pending.resolve({ ...info, width: 100 })
    await flushPromises()
    expect(reader.dispose).toHaveBeenCalledTimes(1)
    expect(reader.getSample).not.toHaveBeenCalled()
    expect(page.text()).toContain('1920 × 1080')
  })

  it('绘制异常也关闭帧，显示错误并可重新取帧', async () => {
    const bad = sample()
    vi.mocked(bad.draw).mockImplementation(() => {
      throw new Error('绘制失败')
    })
    vi.mocked(reader.getSample).mockResolvedValueOnce(bad)
    const page = await openPage()
    expect(page.text()).toContain('绘制失败')
    expect(bad.close).toHaveBeenCalledTimes(1)
    await page.get('#lab-time').setValue(1)
    await flushPromises()
    expect(page.find('.error').exists()).toBe(false)
  })

  it('没有视频帧时显示错误而非假成功', async () => {
    vi.mocked(reader.getSample).mockResolvedValue(null)
    const page = await openPage()
    expect(page.text()).toContain('此时间没有可显示的视频帧')
    expect(page.get('.frame-result').text()).toContain('暂无')
  })

  it('非法文件的元数据失败后释放 Input', async () => {
    vi.mocked(reader.readMetadata).mockRejectedValue(new Error('无法读取 MP4'))
    const page = await openPage()
    expect(reader.dispose).toHaveBeenCalledTimes(1)
    expect(page.text()).toContain('无法读取 MP4')
    expect(page.find('#lab-time').exists()).toBe(false)
  })

  it('后台预读取错误也会显示并释放素材', async () => {
    const page = await openPage()
    vi.mocked(createFrameReader).mock.calls[0]![1](new Error('连接中断'))
    await flushPromises()
    expect(page.text()).toContain('连接中断')
    expect(reader.dispose).toHaveBeenCalledTimes(1)
    expect(page.find('#lab-time').exists()).toBe(false)
  })

  it('关闭后清除选项，可以重新选择同一素材', async () => {
    const page = await openPage()
    await page
      .findAll('button')
      .find((button) => button.text().includes('关闭素材'))!
      .trigger('click')
    expect((page.get('#lab-asset').element as HTMLSelectElement).value).toBe('')
    expect(reader.dispose).toHaveBeenCalledTimes(1)
    await page.get('#lab-asset').setValue('one')
    await flushPromises()
    expect(createFrameReader).toHaveBeenCalledTimes(2)
  })

  it('卸载取消列表请求、释放 Input，迟到的帧也关闭', async () => {
    const page = await openPage()
    const pending = deferred<VideoSample>()
    vi.mocked(reader.getSample).mockReturnValueOnce(pending.promise)
    await page.get('#lab-time').setValue(2)
    page.unmount()
    wrapper = undefined
    const late = sample()
    pending.resolve(late)
    await flushPromises()
    expect(reader.dispose).toHaveBeenCalledTimes(1)
    expect(vi.mocked(getAssetList).mock.calls[0]![0]!.aborted).toBe(true)
    expect(late.draw).not.toHaveBeenCalled()
    expect(late.close).toHaveBeenCalledTimes(1)
  })

  it('缺少 WebCodecs 时不创建媒体资源', async () => {
    vi.stubGlobal('VideoDecoder', undefined)
    // in 操作检查属性存在性，模拟真正没有 API 的浏览器。
    Reflect.deleteProperty(window, 'VideoDecoder')
    const page = await openPage()
    expect(createFrameReader).not.toHaveBeenCalled()
    expect(page.text()).toContain('需要支持 WebCodecs')
  })

  it('数字输入越界时钳制到区间终点，空输入不创建无效请求', async () => {
    const page = await openPage()
    await page.get('#lab-seconds').setValue(90)
    await flushPromises()
    expect(reader.getSample).toHaveBeenLastCalledWith(5)
    const count = vi.mocked(reader.getSample).mock.calls.length
    await page.get('#lab-seconds').setValue('')
    expect(reader.getSample).toHaveBeenCalledTimes(count)
  })
})

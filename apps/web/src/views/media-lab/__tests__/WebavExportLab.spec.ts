import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import WebavExportLab from '../WebavExportLab.vue'
import { composeWebavDemo } from '../composeWebavDemo'

vi.mock('../composeWebavDemo', () => ({ composeWebavDemo: vi.fn<typeof composeWebavDemo>() }))
let page: VueWrapper | undefined
beforeEach(() => {
  vi.mocked(composeWebavDemo).mockReset().mockResolvedValue(new Blob(['mp4'], { type: 'video/mp4' }))
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () => new Response('video')))
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:three-tracks')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
})
afterEach(() => { page?.unmount(); page = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals() })
function open() {
  page = mount(WebavExportLab, { global: { stubs: { RouterLink: true } } })
  return page
}
describe('WebAV独立实验页', () => {
  it('不自动执行；默认样本合成成功后才展示下载和结果，卸载释放URL', async () => {
    const view = open()
    expect(composeWebavDemo).not.toHaveBeenCalled()
    expect(view.text()).toContain('不替换正式导出')
    await view.get('button').trigger('click'); await flushPromises()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(composeWebavDemo).toHaveBeenCalledWith(expect.objectContaining({ text: '三轨合成：这是后期叠加的中文字幕' }), expect.any(AbortSignal), expect.any(Function))
    expect(view.get('a[download]').attributes('href')).toBe('blob:three-tracks')
    expect(view.get('video').attributes('src')).toBe('blob:three-tracks')
    view.unmount(); page = undefined
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:three-tracks')
    expect(HTMLMediaElement.prototype.load).toHaveBeenCalled()
  })
  it('取消/卸载后晚到结果不能创建下载链接，运行时禁用输入', async () => {
    let finish!: (value: Blob) => void
    vi.mocked(composeWebavDemo).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const view = open()
    await view.get('button').trigger('click'); await flushPromises()
    expect(view.get('fieldset').attributes('disabled')).toBeDefined()
    const signal = vi.mocked(composeWebavDemo).mock.calls[0]![1]
    await view.get('button:not([disabled])').trigger('click')
    expect(signal.aborted).toBe(true)
    view.unmount(); page = undefined; finish(new Blob(['late'])); await flushPromises()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })
  it('合成或加载失败只给错误，不生成半文件，可以手动再次开始', async () => {
    vi.mocked(composeWebavDemo).mockRejectedValueOnce(new Error('无法解码当前视频'))
    const view = open()
    await view.get('button').trigger('click'); await flushPromises()
    expect(view.text()).toContain('无法解码当前视频')
    expect(view.find('a[download]').exists()).toBe(false)
    await view.get('button').trigger('click'); await flushPromises()
    expect(view.find('a[download]').exists()).toBe(true)
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import TimelineThumbnails from '../TimelineThumbnails.vue'
import { readTimelineThumbnails } from '../timelineThumbnails'

vi.mock('../timelineThumbnails', async importOriginal => ({
  ...await importOriginal<typeof import('../timelineThumbnails')>(),
  readTimelineThumbnails: vi.fn<typeof readTimelineThumbnails>(),
}))
let page: VueWrapper | undefined
const props = { assetId: 'a', sourceStart: 2, sourceEnd: 6 }
beforeEach(() => {
  vi.mocked(readTimelineThumbnails).mockReset().mockResolvedValue(['data:image/jpeg;base64,new'])
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { page?.unmount(); page = undefined; vi.restoreAllMocks() })

describe('片段缩略图组件', () => {
  it('按正式范围读取，无播放节点与编辑事件，背景图不产生原生图片拖动', async () => {
    page = mount(TimelineThumbnails, { props })
    await flushPromises()
    expect(readTimelineThumbnails).toHaveBeenCalledExactlyOnceWith('a', 2, 6, expect.any(AbortSignal))
    expect(page.get('.thumbnail-cell').attributes('style')).toContain('data:image/jpeg;base64,new')
    expect(page.find('video, audio, img').exists()).toBe(false)
    expect(page.emitted()).not.toHaveProperty('change')
    await page.setProps({ ...props })
    expect(vi.mocked(readTimelineThumbnails).mock.calls).toHaveLength(1)
  })
  it('切范围取消旧请求，旧图片晚到不能覆盖最新范围', async () => {
    let finish!: (images: string[]) => void
    vi.mocked(readTimelineThumbnails).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    page = mount(TimelineThumbnails, { props })
    const oldSignal = vi.mocked(readTimelineThumbnails).mock.calls[0]![3]
    await page.setProps({ sourceStart: 3 }); await flushPromises()
    expect(oldSignal.aborted).toBe(true)
    expect(readTimelineThumbnails).toHaveBeenLastCalledWith('a', 3, 6, expect.any(AbortSignal))
    finish(['data:image/jpeg;base64,old']); await flushPromises()
    expect(page.get('.thumbnail-cell').attributes('style')).toContain('data:image/jpeg;base64,new')
  })
  it('切素材、结束范围或卸载都会取消旧任务', async () => {
    page = mount(TimelineThumbnails, { props })
    const signal = () => {
      const calls = vi.mocked(readTimelineThumbnails).mock.calls
      return calls[calls.length - 1]![3]
    }
    const first = signal()
    await page.setProps({ assetId: 'b' })
    expect(first.aborted).toBe(true)
    const second = signal()
    await page.setProps({ sourceEnd: 5 })
    expect(second.aborted).toBe(true)
    const third = signal()
    page.unmount(); page = undefined
    expect(third.aborted).toBe(true)
    await flushPromises()
  })
  it('失败只回退色块，不向父页面报播放错误；范围改变可以重新读取', async () => {
    vi.mocked(readTimelineThumbnails).mockRejectedValueOnce(new Error('不支持WebM'))
    page = mount(TimelineThumbnails, { props }); await flushPromises()
    expect(page.text()).toContain('重试缩略图')
    expect(page.get('.timeline-thumbnails').attributes('title')).toContain('不支持WebM')
    expect(page.find('.thumbnail-cell').exists()).toBe(false)
    expect(page.emitted()).not.toHaveProperty('error')
    await page.setProps({ sourceEnd: 5 }); await flushPromises()
    expect(page.find('.thumbnail-status').exists()).toBe(false)
    expect(page.find('.thumbnail-cell').exists()).toBe(true)
  })
  it('点击重试不触发片段拖动，并让同素材的所有失败片段重新读取', async () => {
    vi.mocked(readTimelineThumbnails).mockRejectedValueOnce(new Error('HTTP 503'))
    page = mount(TimelineThumbnails, { props })
    await flushPromises()
    vi.mocked(readTimelineThumbnails).mockRejectedValueOnce(new Error('HTTP 503'))
    const other = mount(TimelineThumbnails, { props: { ...props, sourceStart: 3 } })
    await flushPromises()
    try {
      const down = new MouseEvent('pointerdown', { bubbles: true })
      const parentDown = vi.fn()
      page.element.addEventListener('pointerdown', parentDown)
      page.get('.thumbnail-retry').element.dispatchEvent(down)
      expect(parentDown).not.toHaveBeenCalled()
      await page.get('.thumbnail-retry').trigger('click')
      await flushPromises()
      expect(readTimelineThumbnails).toHaveBeenCalledTimes(4)
      expect(page.find('.thumbnail-cell').exists()).toBe(true)
      expect(other.find('.thumbnail-cell').exists()).toBe(true)
      expect(page.find('.thumbnail-retry').exists()).toBe(false)
    } finally { other.unmount() }
  })
  it('按时间顺序保留六个代表时段，容器变宽不增加取帧或节点', async () => {
    const images = Array.from({ length: 6 }, (_, index) => `data:image/jpeg;base64,frame${index}`)
    vi.mocked(readTimelineThumbnails).mockResolvedValueOnce(images)
    page = mount(TimelineThumbnails, { props, attrs: { style: 'width: 600px' } })
    await flushPromises()
    const cells = page.findAll('.thumbnail-cell')
    expect(cells).toHaveLength(6)
    cells.forEach((cell, index) => expect(cell.attributes('style')).toContain(images[index]))
    // 缩放只改变外部容器宽度；实际等比平铺效果由浏览器布局验证。
    await page.setProps({ style: 'width: 6000px' })
    expect(page.findAll('.thumbnail-cell')).toHaveLength(6)
    expect(readTimelineThumbnails).toHaveBeenCalledTimes(1)
  })
})

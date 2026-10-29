import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import ProjectExport from '../ProjectExport.vue'
import { exportProject } from '../exportProject'

vi.mock('../exportProject', () => ({ exportProject: vi.fn<typeof exportProject>() }))
let page: VueWrapper | undefined
beforeEach(() => {
  vi.mocked(exportProject).mockReset().mockResolvedValue(new Blob(['mp4'], { type: 'video/mp4' }))
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:export')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
})
afterEach(() => { page?.unmount(); page = undefined; vi.restoreAllMocks() })
function open() {
  page = mount(ProjectExport, { props: { name: 'A/B', snapshot: { assets: [], clips: [{ id: 'a', assetId: 'file', sourceStart: 1, sourceEnd: 2 }], subtitles: [], audioClips: [] } } })
  return page
}
describe('成片导出窗口', () => {
  it('明确范围，不打开即开始；成功才出现下载，关闭释放临时URL', async () => {
    const view = open()
    expect(view.text()).toContain('中文字幕、视频原声和背景音乐')
    expect(view.text()).toContain('音乐按实际保留区间导出，不按整首时长限制')
    expect(view.text()).not.toContain('音乐≤60秒')
    expect(exportProject).not.toHaveBeenCalled()
    expect(view.find('a').exists()).toBe(false)
    await view.get('button').trigger('click'); await flushPromises()
    expect(view.get('a').attributes('download')).toBe('A_B-成片.mp4')
    expect(view.get('a').attributes('href')).toBe('blob:export')
    view.unmount(); page = undefined
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:export')
  })
  it('失败只显示错误，没有半成品下载', async () => {
    vi.mocked(exportProject).mockRejectedValueOnce(new Error('编码不支持'))
    const view = open()
    await view.get('button').trigger('click'); await flushPromises()
    expect(view.text()).toContain('编码不支持')
    expect(view.find('a').exists()).toBe(false)
  })
  it('取消/卸载终止任务，晚到成功不能创建URL', async () => {
    let finish!: (value: Blob) => void
    vi.mocked(exportProject).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const view = open()
    await view.get('button').trigger('click')
    const signal = vi.mocked(exportProject).mock.calls[0]![1]
    await view.get('button').trigger('click')
    expect(signal.aborted).toBe(true)
    view.unmount(); page = undefined
    finish(new Blob(['late'])); await flushPromises()
    expect(URL.createObjectURL).not.toHaveBeenCalled()
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import EditorGenerations from '../EditorGenerations.vue'
import { requestEditorGenerations, type EditorGeneration } from '@/shared/api/editorGenerations'
vi.mock('@/shared/api/editorGenerations', () => ({ requestEditorGenerations: vi.fn() }))
vi.mock('../AssetThumbnail.vue', () => ({ default: { props: ['assetId'], template: '<div />' } }))
const { track, refresh } = vi.hoisted(() => ({ track: vi.fn(), refresh: vi.fn() }))
vi.mock('@/stores/videoTasks', () => ({ useVideoTasksStore: () => ({ tasks: {}, track, refresh }) }))
const proposal: EditorGeneration = { id: 'g1', conversationId: 'c1', prompt: '小狗追球', ratio: '16:9', claimed: false, error: null, task: null }
let wrapper: VueWrapper
beforeEach(() => { vi.resetAllMocks(); vi.mocked(requestEditorGenerations).mockResolvedValue([proposal]) })
afterEach(() => wrapper?.unmount())
const open = async () => {
  wrapper = mount(EditorGenerations, { props: { projectId: 'p1', refreshKey: 0, existingIds: [], disabled: false } })
  await flushPromises()
}
describe('项目内生成卡片', () => {
  it('明确引用指定旧结果，点击不提交生成或追加；已保存来源可恢复展示', async () => {
    const success = { id: 't1', status: 'succeeded' as const, assetId: 'video-1', duration: 5, error: null }
    vi.mocked(requestEditorGenerations).mockResolvedValue([
      { ...proposal, id: 'latest', claimed: true, task: { ...success, id: 't2', assetId: 'video-2' },
        reference: { sourceTurnId: 'g1', sourceTaskId: 't1', prompt: '竖屏小狗追球', ratio: '9:16' } },
      { ...proposal, prompt: '竖屏小狗追球', ratio: '9:16', firstFrameAssetId: 'image-a', claimed: true, task: success },
    ])
    await open()
    await wrapper.findAll('.revise-generated-video')[1]!.trigger('click')
    expect(wrapper.emitted('revise')).toEqual([[{ id: 'g1', prompt: '竖屏小狗追球', ratio: '9:16', firstFrameAssetId: 'image-a' }]])
    expect(wrapper.get('.generation-first-frame img').attributes('src')).toBe('/api/assets/image-a/file')
    expect(wrapper.emitted('append')).toBeUndefined()
    expect(requestEditorGenerations).toHaveBeenCalledTimes(1)
    expect(wrapper.findAll('article')).toHaveLength(2)
    expect(wrapper.get('.source-reference').text()).toContain('竖屏小狗追球')
  })
  it('刷新只读，确认后仍需点击追加；入轨后禁重复，撤销移除引用后可再追加', async () => {
    await open()
    expect(requestEditorGenerations).toHaveBeenCalledExactlyOnceWith('p1', expect.any(AbortSignal))
    const result: EditorGeneration = { ...proposal, claimed: true, task: { id: 't1', status: 'succeeded', assetId: 'new-video', duration: 5, error: null } }
    vi.mocked(requestEditorGenerations).mockResolvedValue([result])
    await wrapper.get('.generate').trigger('click'); await flushPromises()
    expect(requestEditorGenerations).toHaveBeenLastCalledWith('p1', expect.any(AbortSignal), 'g1')
    expect(wrapper.emitted('append')).toBeUndefined()
    await wrapper.get('.append-generated-video').trigger('click')
    expect(wrapper.emitted('append')).toEqual([[{ id: 'g1', assetId: 'new-video' }]])
    await wrapper.setProps({ existingIds: ['new-video'] })
    expect(wrapper.get('.append-generated-video').attributes('disabled')).toBeDefined()
    await wrapper.setProps({ existingIds: [] })
    expect(wrapper.get('.append-generated-video').attributes('disabled')).toBeUndefined()
    wrapper.unmount(); await open()
    expect(requestEditorGenerations).toHaveBeenLastCalledWith('p1', expect.any(AbortSignal))
    expect(wrapper.find('.append-generated-video').exists()).toBe(true)
  })
  it('确认网络失败不重发；离页取消观察，旧响应不带到别的项目', async () => {
    await open()
    vi.mocked(requestEditorGenerations).mockRejectedValueOnce(new Error('连接中断'))
    await wrapper.get('.generate').trigger('click'); await flushPromises()
    expect(wrapper.text()).toContain('不会自动再次生成')
    expect(wrapper.find('.generate').exists()).toBe(false)
    expect(requestEditorGenerations).toHaveBeenCalledTimes(2)
    const signal = vi.mocked(requestEditorGenerations).mock.calls[0]![1]
    wrapper.unmount()
    expect(signal.aborted).toBe(true)
  })
})

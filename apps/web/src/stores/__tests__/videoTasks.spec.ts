import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, disposePinia, setActivePinia, type Pinia } from 'pinia'
import { getVideoTask, createVideoTask, cancelVideoTask, observeVideoTasks, type GetVideoTaskResponse } from '@/shared/api/videoTasks'
import { requestAgentResult } from '@/shared/api/conversations'
import { useVideoTasksStore } from '../videoTasks'

vi.mock('@/shared/api/videoTasks', () => ({ getVideoTask: vi.fn<typeof getVideoTask>(), createVideoTask: vi.fn<typeof createVideoTask>(), cancelVideoTask: vi.fn<typeof cancelVideoTask>(), observeVideoTasks: vi.fn<typeof observeVideoTasks>() }))
vi.mock('@/shared/api/conversations', () => ({ requestAgentResult: vi.fn<typeof requestAgentResult>() }))
const source = (taskId = 'a', conversationId = 'conversation-a') => ({ taskId, conversationId,
  turnId: `turn-${taskId}`, prompt: '猫视频', status: 'queued' as const, videoUrl: '', duration: null })
const result = (status: GetVideoTaskResponse['status'] = 'running', taskId = 'a'): GetVideoTaskResponse => ({
  taskId, status, duration: 5, assetId: status === 'succeeded' ? 'asset-a' : null,
  videoUrl: null, errorMessage: status === 'failed' ? '生成模型拒绝' : null,
})
let pinia: Pinia
const stopStream = vi.fn()
const lastSubscription = () => {
  const calls = vi.mocked(observeVideoTasks).mock.calls
  return calls[calls.length - 1]!
}
const handlers = () => lastSubscription()[1]
beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  pinia = createPinia(); setActivePinia(pinia)
  vi.mocked(getVideoTask).mockResolvedValue(result())
  vi.mocked(observeVideoTasks).mockReturnValue(stopStream)
})
afterEach(() => { disposePinia(pinia); vi.useRealTimers() })

describe('应用级视频任务跟踪', () => {
  it('同一ID重复注册、查询中重查等待同一个在途GET，不产生并发', async () => {
    let finish!: (value: GetVideoTaskResponse) => void
    vi.mocked(getVideoTask).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const store = useVideoTasksStore()
    const first = store.track(source()), second = store.track(source()), third = store.refresh('a')
    await vi.advanceTimersByTimeAsync(9000)
    expect(getVideoTask).toHaveBeenCalledOnce()
    finish(result()); await Promise.all([first, second, third])
    await store.track(source()); expect(getVideoTask).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(2999); expect(getVideoTask).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(1); expect(getVideoTask).toHaveBeenCalledOnce()
    expect(observeVideoTasks).toHaveBeenCalledOnce()
  })
  it('全局连接订阅不同对话，完成事件更新所属对话，不轮询浏览器GET', async () => {
    const store = useVideoTasksStore()
    vi.mocked(getVideoTask).mockImplementation(async id => result('running', id))
    await store.track(source()); await store.track(source('b', 'conversation-b'))
    expect(Object.keys(store.tasks)).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(3000)
    expect(getVideoTask).toHaveBeenCalledTimes(2)
    expect(lastSubscription()[0]).toEqual(['a', 'b'])
    handlers().onTask(result('succeeded', 'a'))
    expect(store.completedConversations.has('conversation-a')).toBe(true)
    expect(store.completedConversations.has('conversation-b')).toBe(false)
    expect(store.tasks.a!.conversationId).toBe('conversation-a')
    expect(store.tasks.b!.conversationId).toBe('conversation-b')
  })
  it.each(['succeeded', 'failed', 'cancelled'] as const)('%s终态停止，仅成功标记完成，不被旧running快照倒退', async status => {
    const store = useVideoTasksStore()
    vi.mocked(getVideoTask).mockResolvedValueOnce(result())
    await store.track(source()); await vi.advanceTimersByTimeAsync(3000)
    const events = handlers()
    events.onTask(result(status))
    expect(store.completedConversations.has('conversation-a')).toBe(status === 'succeeded')
    expect(store.tasks.a!.status).toBe(status)
    expect(store.tasks.a!.videoUrl).toBe(status === 'succeeded' ? '/api/assets/asset-a/file' : '')
    expect(store.tasks.a!.errorMessage).toBe(status === 'failed' ? '生成模型拒绝' : '')
    store.markConversationRead('conversation-a'); expect(store.completedConversations.size).toBe(0)
    events.onTask(result(status)) // 重复终态事件不恢复已读标记。
    await store.track(source()); await vi.advanceTimersByTimeAsync(12000)
    expect(getVideoTask).toHaveBeenCalledOnce()
    expect(store.tasks.a!.status).toBe(status)
    expect(store.completedConversations.size).toBe(0)
    expect(createVideoTask).not.toHaveBeenCalled(); expect(cancelVideoTask).not.toHaveBeenCalled(); expect(requestAgentResult).not.toHaveBeenCalled()
  })
  it('同一对话多个结果只标记一次，查看仅清本对话，新结果完成可再次标记', async () => {
    const store = useVideoTasksStore()
    vi.mocked(getVideoTask).mockImplementation(async id => result('succeeded', id))
    await store.track(source()); await store.track(source('a2'))
    await store.track(source('b', 'conversation-b'))
    expect(store.completedConversations).toEqual(new Set(['conversation-a', 'conversation-b']))
    store.markConversationRead('conversation-a')
    expect([...store.completedConversations]).toEqual(['conversation-b'])
    await store.track(source()) // 旧任务重复注册，不恢复已清除的标记。
    expect(store.completedConversations.has('conversation-a')).toBe(false)
    await store.track(source('a3'))
    expect(store.completedConversations.has('conversation-a')).toBe(true)
  })
  it('查询失败保留生成状态并暂停；重复注册不隐式重试，手动重查仍只GET', async () => {
    const store = useVideoTasksStore()
    vi.mocked(getVideoTask).mockRejectedValueOnce(new Error('offline'))
    await store.track(source())
    expect(store.tasks.a).toMatchObject({ status: 'queued', queryError: 'offline', isChecking: false, unread: false })
    await store.track(source()); await vi.advanceTimersByTimeAsync(15000)
    expect(getVideoTask).toHaveBeenCalledOnce()
    vi.mocked(getVideoTask).mockResolvedValueOnce(result('succeeded'))
    await store.refresh('a')
    expect(store.tasks.a).toMatchObject({ status: 'succeeded', queryError: '', videoUrl: '/api/assets/asset-a/file' })
    expect(createVideoTask).not.toHaveBeenCalled()
  })
  it('收到其他任务ID的响应时暂停，不把错误终态映射进当前任务', async () => {
    const store = useVideoTasksStore()
    vi.mocked(getVideoTask).mockResolvedValueOnce(result('succeeded', 'other'))
    await store.track(source())
    expect(store.tasks.a!.status).toBe('queued')
    expect(store.tasks.a!.queryError).toContain('不一致')
    expect(store.tasks.a!.videoUrl).toBe('')
  })
  it('初始已完成但首次读取地址失败时仍可手动重查，不展示假视频', async () => {
    const store = useVideoTasksStore()
    vi.mocked(getVideoTask).mockRejectedValueOnce(new Error('offline'))
    await store.track({ ...source(), status: 'succeeded' })
    expect(store.tasks.a!.videoUrl).toBe('')
    vi.mocked(getVideoTask).mockResolvedValueOnce(result('succeeded'))
    await store.refresh('a')
    expect(store.tasks.a!.videoUrl).toBe('/api/assets/asset-a/file')
    expect(store.tasks.a!.queryError).toBe('')
  })
  it('等待中的GET取消确认后失效；晚到成功不能覆盖已取消，不能恢复轮询', async () => {
    const store = useVideoTasksStore()
    let finish!: (value: GetVideoTaskResponse) => void
    vi.mocked(getVideoTask).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const pending = store.track(source())
    store.acceptCancellation('a')
    finish(result('succeeded')); await pending; await vi.advanceTimersByTimeAsync(9000)
    expect(store.tasks.a).toMatchObject({ status: 'cancelled', unread: false, isChecking: false })
    expect(getVideoTask).toHaveBeenCalledOnce(); expect(cancelVideoTask).not.toHaveBeenCalled()
  })
  it('更晚读取的历史终态可终止在途旧GET；旧running不能再覆盖', async () => {
    const store = useVideoTasksStore()
    let finish!: (value: GetVideoTaskResponse) => void
    vi.mocked(getVideoTask).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const pending = store.track(source())
    await store.track({ ...source(), status: 'succeeded', videoUrl: '/saved.mp4', duration: 5 })
    finish(result()); await pending; await vi.advanceTimersByTimeAsync(9000)
    expect(store.tasks.a).toMatchObject({ status: 'succeeded', videoUrl: '/saved.mp4', unread: true, isChecking: false })
    expect(getVideoTask).toHaveBeenCalledOnce()
  })
  it('删除一轮忘记其全部重试任务，不影响其他轮；晚到响应不复活删除项', async () => {
    const store = useVideoTasksStore()
    let finish!: (value: GetVideoTaskResponse) => void
    vi.mocked(getVideoTask).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const pending = store.track(source())
    vi.mocked(getVideoTask).mockImplementation(async id => result('running', id))
    await store.track({ ...source('a2'), turnId: 'turn-a' })
    await store.track(source('b', 'conversation-b'))
    store.forgetTurn('conversation-a', 'turn-a')
    finish(result('succeeded')); await pending
    expect(Object.keys(store.tasks)).toEqual(['b'])
    await vi.advanceTimersByTimeAsync(3000)
    expect(getVideoTask).toHaveBeenLastCalledWith('b')
    expect(getVideoTask).toHaveBeenCalledTimes(3)
  })
  it('应用停止或Store释放只清浏览器跟踪，不取消远端，也不让晚到失败污染状态', async () => {
    const store = useVideoTasksStore()
    let fail!: (error: Error) => void
    vi.mocked(getVideoTask).mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    const pending = store.track(source())
    store.stopAll(); fail(new Error('late')); await pending
    expect(store.tasks.a).toMatchObject({ status: 'queued', queryError: '', isChecking: false })
    vi.mocked(getVideoTask).mockResolvedValue(result('running', 'b'))
    await store.track(source('b'))
    disposePinia(pinia)
    await vi.advanceTimersByTimeAsync(6000)
    expect(getVideoTask).toHaveBeenCalledTimes(2)
    expect(cancelVideoTask).not.toHaveBeenCalled()
  })
  it('断流保留任务，重连后用状态事件补齐；SSE终态使旧GET失效', async () => {
    const store = useVideoTasksStore()
    let finish!: (value: GetVideoTaskResponse) => void
    vi.mocked(getVideoTask).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const pending = store.track(source())
    await vi.advanceTimersByTimeAsync(0)
    const events = handlers()
    events.onError('连接已断开')
    expect(store.tasks.a).toMatchObject({ status: 'queued', queryError: '连接已断开' })
    events.onOpen()
    events.onTask(result('succeeded'))
    finish(result('running')); await pending
    expect(store.tasks.a).toMatchObject({ status: 'succeeded', unread: true, queryError: '', isChecking: false })
    await vi.advanceTimersByTimeAsync(0)
    expect(stopStream).toHaveBeenCalled()
    expect(createVideoTask).not.toHaveBeenCalled()
  })
  it('规划时切到别的对话，SSE发现原轮次的视频并在完成时标记原对话', async () => {
    const store = useVideoTasksStore()
    store.trackRun({ conversationId: 'conversation-a', turnId: 'turn-a', prompt: '咖啡广告' })
    await vi.advanceTimersByTimeAsync(0)
    expect(lastSubscription()[2]).toEqual(['turn-a'])
    handlers().onRun!('turn-a', result('running'), true, { status: 'waiting_video', updatedAt: '2026-11-25T00:00:00.000Z' })
    await vi.advanceTimersByTimeAsync(0)
    expect(lastSubscription()[0]).toEqual([])
    expect(lastSubscription()[2]).toEqual(['turn-a'])
    handlers().onRun!('turn-a', result('succeeded'), false, { status: 'completed', updatedAt: '2026-11-25T00:00:01.000Z' })
    expect(store.tasks.a!.conversationId).toBe('conversation-a')
    expect(store.completedConversations.has('conversation-a')).toBe(true)
    expect(getVideoTask).not.toHaveBeenCalled()
    expect(createVideoTask).not.toHaveBeenCalled()
  })
  it.each([
    ['needs_input', '有新回复'], ['awaiting_image_approval', '待确认参考图'], ['failed', '创作失败'],
  ] as const)('无视频任务的%s也通知所属对话，已读后重复事件不恢复提醒', async (status, text) => {
    const store = useVideoTasksStore()
    const run = { status, updatedAt: '2026-11-25T00:00:01.000Z' }
    store.trackRun({ conversationId: 'conversation-a', turnId: 'turn-a', prompt: '小狗视频' })
    await vi.advanceTimersByTimeAsync(0)
    const events = handlers()
    events.onRun!('turn-a', null, false, run)
    expect(store.conversationNotices['conversation-a']?.text).toBe(text)
    store.markConversationRead('conversation-a')
    events.onRun!('turn-a', null, false, run)
    expect(store.conversationNotices['conversation-a']).toBeUndefined()
    await vi.advanceTimersByTimeAsync(0)
    expect(stopStream).toHaveBeenCalled()
    expect(createVideoTask).not.toHaveBeenCalled()
  })
  it('已展示的版本先于全局事件到达时不提醒；旧页面快照不能清掉新结果', async () => {
    const store = useVideoTasksStore()
    const source = { conversationId: 'conversation-a', turnId: 'turn-a', prompt: '咖啡' }
    const first = { status: 'needs_input' as const, updatedAt: '2026-11-25T00:00:01.000Z' }
    store.trackRun(source)
    store.markRunRead(source.turnId, first.updatedAt)
    await vi.advanceTimersByTimeAsync(0)
    handlers().onRun!(source.turnId, null, false, first)
    expect(store.conversationNotices['conversation-a']).toBeUndefined()
    await vi.advanceTimersByTimeAsync(0)
    store.trackRun(source)
    await vi.advanceTimersByTimeAsync(0)
    const latest = { status: 'awaiting_image_approval' as const, updatedAt: '2026-11-25T00:00:02.000Z' }
    handlers().onRun!(source.turnId, null, false, latest)
    store.markConversationRead(source.conversationId, [{ turnId: source.turnId, updatedAt: first.updatedAt }])
    expect(store.conversationNotices['conversation-a']?.text).toBe('待确认参考图')
    store.markRunRead(source.turnId, latest.updatedAt)
    expect(store.conversationNotices['conversation-a']).toBeUndefined()
  })
  it('视频任务出现后仍跟踪创作收尾，完成后停止；删除和应用停止不接受迟到事件', async () => {
    const store = useVideoTasksStore()
    store.trackRun({ conversationId: 'conversation-a', turnId: 'turn-a', prompt: '咖啡' })
    await vi.advanceTimersByTimeAsync(0)
    handlers().onRun!('turn-a', result('running'), true, { status: 'waiting_video', updatedAt: '2026-11-25T00:00:01.000Z' })
    await vi.advanceTimersByTimeAsync(0)
    expect(lastSubscription()[2]).toEqual(['turn-a'])
    const events = handlers()
    events.onRun!('turn-a', result('succeeded'), false, { status: 'completed', updatedAt: '2026-11-25T00:00:02.000Z' })
    expect(store.conversationNotices['conversation-a']?.text).toBe('已完成')
    store.forgetTurn('conversation-a', 'turn-a')
    events.onRun!('turn-a', result('succeeded'), false, { status: 'completed', updatedAt: '2026-11-25T00:00:02.000Z' })
    expect(store.conversationNotices['conversation-a']).toBeUndefined()
    expect(Object.keys(store.tasks)).toHaveLength(0)
    store.trackRun({ conversationId: 'conversation-b', turnId: 'turn-b', prompt: '小狗' })
    await vi.advanceTimersByTimeAsync(0)
    const late = handlers()
    store.stopAll()
    late.onRun!('turn-b', null, false, { status: 'needs_input', updatedAt: '2026-11-25T00:00:03.000Z' })
    expect(store.conversationNotices['conversation-b']).toBeUndefined()
  })
})

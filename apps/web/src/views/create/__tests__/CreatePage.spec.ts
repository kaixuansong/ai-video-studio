import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, disposePinia, getActivePinia } from 'pinia'
import {
  addConversationTurn,
  deleteConversation,
  getConversationDetail,
  getConversationList,
  requestConversationReply,
  confirmAgentGeneration,
  requestAgentResult,
  requestReferenceImage,
  type ConversationReply,
  type ConversationTurn,
} from '@/shared/api/conversations'
import { createVideoTask, getVideoTask, cancelVideoTask, observeVideoTasks, type GetVideoTaskResponse } from '@/shared/api/videoTasks'
import { reactive } from 'vue'
import { useVideoTasksStore } from '@/stores/videoTasks'
import { useCreationHistoryStore } from '@/stores/creationHistory'
import CreatePage from '../CreatePage.vue'
import { uploadCreationImage } from '@/shared/api/assets'
import { requestCreationRun, observeCreationRunText, type CreationRun } from '@/shared/api/creationRuns'

vi.mock('@/shared/api/creationRuns', async importOriginal => ({
  ...await importOriginal<typeof import('@/shared/api/creationRuns')>(), requestCreationRun: vi.fn<typeof requestCreationRun>(),
  observeCreationRunText: vi.fn<typeof observeCreationRunText>(),
}))

vi.mock('@/shared/api/assets', async importOriginal => ({
  ...await importOriginal<typeof import('@/shared/api/assets')>(), uploadCreationImage: vi.fn<typeof uploadCreationImage>(),
}))

vi.mock('@/shared/api/conversations', () => ({
  deleteConversation: vi.fn<typeof deleteConversation>(),
  createConversation: vi.fn<typeof import('@/shared/api/conversations').createConversation>(), addConversationTurn: vi.fn<typeof addConversationTurn>(),
  deleteConversationTurn: vi.fn<typeof import('@/shared/api/conversations').deleteConversationTurn>(), requestConversationReply: vi.fn<typeof requestConversationReply>(), confirmAgentGeneration: vi.fn<typeof confirmAgentGeneration>(),
  requestAgentResult: vi.fn<typeof requestAgentResult>(),
  requestReferenceImage: vi.fn<typeof requestReferenceImage>(),
  getConversationDetail: vi.fn<typeof getConversationDetail>(), getConversationList: vi.fn<typeof getConversationList>(),
}))
vi.mock('@/shared/api/videoTasks', () => ({
  createVideoTask: vi.fn<typeof createVideoTask>(), getVideoTask: vi.fn<typeof getVideoTask>(), cancelVideoTask: vi.fn<typeof cancelVideoTask>(),
  observeVideoTasks: vi.fn<typeof observeVideoTasks>(),
}))
const navigation = vi.hoisted(() => ({ route: null as { query: { conversationId?: string; turnId?: string } } | null,
  push: vi.fn<(to: { query?: { conversationId?: string; turnId?: string } }) => Promise<void>>() }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: navigation.push }), useRoute: () => navigation.route!, onBeforeRouteUpdate: vi.fn<typeof import('vue-router').onBeforeRouteUpdate>() }))

let wrapper: VueWrapper | undefined
const timestamp = '2026-10-15T08:00:00Z'

function savedTurn(overrides: Partial<ConversationTurn> = {}): ConversationTurn {
  return {
    id: 'turn-1', prompt: '生成猫的视频', mode: 'agent', ratio: '16:9',
    assistantContent: '你想拍摄什么主体？', generationPrompt: null,
    action: 'reply', executionState: 'idle', executionError: null,
    createdAt: timestamp, generationTasks: [], ...overrides,
  }
}

async function openPage(turns: ConversationTurn[]) {
  vi.mocked(getConversationDetail).mockResolvedValue({
    id: 'conversation-1', title: '猫视频', createdAt: timestamp, updatedAt: timestamp, turns,
  })
  useCreationHistoryStore().activeConversationId = 'conversation-1'
  wrapper = mount(CreatePage, {
    global: { stubs: {
      AppSidebar: true,
      CreationHistoryPanel: true,
      InputComposer: { name: 'InputComposer', emits: ['submit', 'removeFirstFrame', 'removeVideoReference', 'removeImageRevision', 'dismissImageReply'], methods: { restoreInput() {}, useSavedFirstFrame() {}, beginVideoReference() {}, beginImageReply() {} }, template: '<div />' },
    } },
  })
  await flushPromises()
  return wrapper
}

it('取消不删，删除其他对话保留当前消息，删除当前记录进入新对话', async () => {
  vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true)
  vi.mocked(getConversationList).mockResolvedValue(['conversation-1','other'].map(id => ({ id, title: id, updatedAt: timestamp })))
  const page = await openPage([savedTurn()])
  const panel = page.findComponent({ name: 'CreationHistoryPanel' })
  panel.vm.$emit('delete-chat', 'other')
  expect(deleteConversation).not.toHaveBeenCalled()
  panel.vm.$emit('delete-chat', 'other')
  await flushPromises()
  const history = useCreationHistoryStore()
  expect(history.conversations.map(c => c.id)).toEqual(['conversation-1'])
  expect(page.text()).toContain('生成猫的视频')
  panel.vm.$emit('delete-chat', 'conversation-1')
  await flushPromises()
  expect(history.activeConversationId).toBeNull()
  expect(history.conversations).toEqual([])
  expect(page.text()).not.toContain('生成猫的视频')
})

function generationButtons(page: VueWrapper) {
  return page.findAll('button').filter(button => button.text().includes('按此描述生成'))
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(observeCreationRunText).mockImplementation(() => new Promise(() => {}))
  vi.mocked(observeVideoTasks).mockReturnValue(() => {})
  setActivePinia(createPinia())
  navigation.route = reactive({ query: {} })
  navigation.push.mockImplementation(async (to: { query?: { conversationId?: string; turnId?: string } }) => { navigation.route!.query = to.query ?? {} })
  vi.mocked(getConversationList).mockResolvedValue([])
  vi.mocked(createVideoTask).mockResolvedValue({ taskId: 'task-1', status: 'queued' })
  vi.mocked(confirmAgentGeneration).mockResolvedValue({
    turnId: 'turn-1', assistantContent: '小猫在温暖的客厅玩球', generationPrompt: '小猫在温暖的客厅玩球',
    action: 'prepare_video', executionState: 'submitted', executionError: null,
    task: { taskId: 'task-1', status: 'queued' },
  })
  vi.mocked(getVideoTask).mockResolvedValue({
    taskId: 'task-1', status: 'succeeded', videoUrl: null,
    assetId: 'asset-1', duration: 5, errorMessage: null,
  })
  vi.mocked(addConversationTurn).mockResolvedValue({
    id: 'turn-2', conversationId: 'conversation-1', prompt: '生成橘猫玩球视频',
    mode: 'agent', ratio: '16:9', createdAt: timestamp, updatedAt: timestamp,
  })
  vi.mocked(requestAgentResult).mockResolvedValue({
    turnId: 'turn-2', assistantContent: '任务已提交', generationPrompt: '猫在玩球',
    action: 'generate_video', executionState: 'submitted', executionError: null,
    task: { taskId: 'task-1', status: 'succeeded' },
    resultSummary: '视频已生成，已保存到资产库。', resultSummaryState: 'completed',
    resultSummaryError: null, canSummarizeResult: true,
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  disposePinia(getActivePinia()!)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const autonomousRun: CreationRun = {
  turnId: 'turn-2', status: 'queued', policy: { maxImages: 1, maxVideos: 1, maxDecisions: 4, duration: 5 },
  decisionCount: 0, stopRequested: false, message: '等待开始', steps: [], createdAt: timestamp, updatedAt: timestamp,
}
it('直接提交失败留下待确认反馈，只读找回已创建任务，不再次生成', async () => {
  const page = await openPage([])
  vi.mocked(createVideoTask).mockRejectedValueOnce(new TypeError('Failed to fetch'))
  page.findComponent({ name: 'InputComposer' }).vm.$emit('submit', { prompt: '小狗追球', mode: 'video', ratio: '16:9', image: null })
  await flushPromises()
  expect(page.text()).toContain('视频提交结果待确认')
  expect(page.text()).not.toContain('视频生成失败，请稍后重试')
  expect(page.findAll('button').some(b => b.text() === '重新生成')).toBe(false)
  vi.mocked(getConversationDetail).mockResolvedValueOnce({ id: 'conversation-1', title: '小狗', createdAt: timestamp, updatedAt: timestamp,
    turns: [savedTurn({ id: 'turn-2', mode: 'video', generationTasks: [{ id: 'recovered-task', status: 'succeeded', ratio: '16:9', duration: 5,
      resolution: '720p', videoUrl: null, errorMessage: null, createdAt: timestamp, asset: { id: 'recovered-asset' } }] })] })
  vi.mocked(getVideoTask).mockResolvedValueOnce({ taskId: 'recovered-task', status: 'succeeded', assetId: 'recovered-asset', duration: 5, videoUrl: null, errorMessage: null })
  await page.findAll('button').find(b => b.text() === '查询本轮任务')!.trigger('click'); await flushPromises()
  expect(page.find('.direct-submission').exists()).toBe(false)
  expect(page.get('video').attributes('src')).toContain('recovered-asset')
  expect(createVideoTask).toHaveBeenCalledOnce()
})

it('直接模式空任务历史仍显示待确认，查询不到不发起生成', async () => {
  const page = await openPage([savedTurn({ mode: 'video', assistantContent: null })])
  expect(page.text()).toContain('视频提交结果待确认')
  await page.findAll('button').find(b => b.text() === '查询本轮任务')!.trigger('click'); await flushPromises()
  expect(page.text()).toContain('尚未查到本次提交的新任务')
  expect(createVideoTask).not.toHaveBeenCalled()
})

it('直接重新生成提交失败保留旧视频，阻止连续重发，只查询新任务', async () => {
  const page = await openPage([savedTurn({ mode: 'video', generationTasks: [{ id: 'old-task', status: 'succeeded', ratio: '16:9', duration: 5,
    resolution: '720p', videoUrl: null, errorMessage: null, createdAt: timestamp, asset: { id: 'old-asset' } }] })])
  const originalUrl = page.get('video').attributes('src')
  vi.mocked(createVideoTask).mockRejectedValueOnce(new Error('请求超时'))
  await page.findAll('button').find(b => b.text() === '重新生成')!.trigger('click'); await flushPromises()
  expect(page.get('video').attributes('src')).toBe(originalUrl)
  expect(page.text()).toContain('视频提交结果待确认')
  expect(page.findAll('button').find(b => b.text() === '重新生成')!.attributes('disabled')).toBeDefined()
  await page.findAll('button').find(b => b.text() === '查询本轮任务')!.trigger('click'); await flushPromises()
  expect(page.text()).toContain('尚未查到本次提交的新任务')
  expect(createVideoTask).toHaveBeenCalledOnce()
})
it.each(['queued', 'running', 'waiting_video'] as const)('同一对话串行：%s时禁止发送下一轮，进入等待补充后解锁', async status => {
  const run = { ...autonomousRun, turnId: 'turn-1', status }
  const page = await openPage([savedTurn({ run })])
  const input = page.findComponent({ name: 'InputComposer' })
  expect(input.attributes('submit-blocked')).toBe('true')
  input.vm.$emit('submit', { prompt: '第二轮', mode: 'agent', ratio: '16:9', image: null, autonomyConsent: 'one_image_one_video_4s' })
  await flushPromises()
  expect(addConversationTurn).not.toHaveBeenCalled()
  expect(page.text()).toContain('当前创作进行中')
  vi.mocked(requestCreationRun).mockResolvedValueOnce({ run: { ...run, status: 'needs_input' },
    assistantContent: '请补充主体', generationPrompt: null, referenceImage: null, task: null })
  vi.mocked(observeCreationRunText).mock.calls[0]![2].onEvent({ id: '3-0', type: 'end', turnId: 'turn-1', phase: 'planning' })
  await flushPromises()
  expect(input.attributes('submit-blocked')).toBe('false')
})

it('同一对话串行不锁导航，切换到其它对话后可以发送', async () => {
  const page = await openPage([savedTurn({ run: { ...autonomousRun, turnId: 'turn-1', status: 'running' } })])
  vi.mocked(getConversationDetail).mockResolvedValueOnce({ id: 'conversation-b', title: 'B', createdAt: timestamp, updatedAt: timestamp,
    turns: [savedTurn({ id: 'turn-b', prompt: '这是B的需求' })] })
  await page.findComponent({ name: 'CreationHistoryPanel' }).vm.$emit('select-chat', 'conversation-b')
  await flushPromises()
  expect(useCreationHistoryStore().activeConversationId).toBe('conversation-b')
  expect(page.text()).toContain('这是B的需求')
  expect(page.findComponent({ name: 'InputComposer' }).attributes('submit-blocked')).toBe('false')
})

it('自主流式草稿实时追加，结束后读取正式方案，关闭连接不执行生成', async () => {
  const run = { ...autonomousRun, turnId: 'turn-1', status: 'running' as const }
  const page = await openPage([savedTurn({ run })])
  const options = vi.mocked(observeCreationRunText).mock.calls[0]![2]
  options.onEvent({ id: '2-0', type: 'snapshot', turnId: 'turn-1', draft: { phase: 'planning', text: '小狗' } })
  options.onEvent({ id: '3-0', type: 'delta', turnId: 'turn-1', phase: 'planning', text: '追球' })
  await flushPromises()
  await vi.waitFor(() => expect(page.get('.run-draft').text()).toContain('小狗追球'))
  expect(page.get('.run-draft').text()).toContain('临时草稿')
  expect(createVideoTask).not.toHaveBeenCalled(); expect(requestConversationReply).not.toHaveBeenCalled()
  vi.mocked(requestCreationRun).mockResolvedValueOnce({ run: { ...run, status: 'needs_input', message: '请确认正式方案' },
    assistantContent: '请确认正式方案', generationPrompt: '小狗追球的正式要求', imagePrompt: null, referenceImage: null, task: null })
  options.onEvent({ id: '4-0', type: 'end', turnId: 'turn-1', phase: 'planning' }); await flushPromises()
  expect(page.find('.run-draft').exists()).toBe(false)
  expect(page.text()).toContain('小狗追球的正式要求'); expect(options.signal.aborted).toBe(true)
  expect(page.get('.autonomous-run-card details').attributes('open')).toBeDefined()
  options.onEvent({ id: '5-0', type: 'delta', turnId: 'turn-1', phase: 'planning', text: '迟到片段' }); await flushPromises()
  expect(page.text()).not.toContain('迟到片段')
  expect(requestCreationRun).toHaveBeenCalledExactlyOnceWith('conversation-1', 'turn-1', 'refresh', options.signal)
})

it('同一对话串行：另一轮执行时旧参考图不能通过确认按钮启动', async () => {
  const page = await openPage([
    savedTurn({ run: { ...autonomousRun, turnId: 'turn-1', status: 'awaiting_image_approval' },
      referenceImage: { turnId: 'turn-1', status: 'succeeded', assetId: 'old-image', errorMessage: null } }),
    savedTurn({ id: 'turn-2', run: { ...autonomousRun, status: 'running' } }),
  ])
  const button = page.findAll('button').find(item => item.text().includes('用这张参考图继续生成'))!
  expect(button.attributes('disabled')).toBeDefined()
  await button.trigger('click')
  expect(requestCreationRun).not.toHaveBeenCalled()
  expect(observeCreationRunText).toHaveBeenCalledTimes(1)
  expect(vi.mocked(observeCreationRunText).mock.calls[0]![1]).toBe('turn-2')
})

function pushRun(run: CreationRun, summaryState?: 'completed' | 'failed') {
  const calls = vi.mocked(observeVideoTasks).mock.calls
  const events = calls[calls.length - 1]![1]
  events.onRun!(run.turnId, null, run.status === 'running', { ...run, summaryState })
}

it('单轮订阅：页面不轮询，状态变化时读取详情，切对话和离页清理连接', async () => {
  vi.useFakeTimers()
  const run = { ...autonomousRun, turnId: 'turn-1', status: 'queued' as const }
  const page = await openPage([savedTurn({ run })])
  const first = vi.mocked(observeCreationRunText).mock.calls[0]![2]
  vi.mocked(requestCreationRun).mockResolvedValueOnce({ run: { ...run, status: 'running' },
    assistantContent: null, generationPrompt: null, referenceImage: null, task: null })
  await vi.advanceTimersByTimeAsync(9000)
  expect(requestCreationRun).not.toHaveBeenCalled()
  pushRun({ ...run, status: 'running' })
  await flushPromises()
  expect(observeCreationRunText).toHaveBeenCalledTimes(1)
  expect(first.signal.aborted).toBe(false)

  vi.mocked(getConversationDetail).mockResolvedValueOnce({ id: 'conversation-b', title: 'B',
    createdAt: timestamp, updatedAt: timestamp,
    turns: [savedTurn({ id: 'turn-b', run: { ...run, turnId: 'turn-b' } })] })
  page.findComponent({ name: 'CreationHistoryPanel' }).vm.$emit('select-chat', 'conversation-b')
  await flushPromises()
  const second = vi.mocked(observeCreationRunText).mock.calls[1]![2]
  expect(first.signal.aborted).toBe(true)
  expect(second.signal.aborted).toBe(false)
  expect(observeCreationRunText).toHaveBeenCalledTimes(2)
  first.onEvent({ id: '1-0', type: 'delta', turnId: 'turn-1', phase: 'planning', text: '旧对话的迟到文字' })
  second.onEvent({ id: '2-0', type: 'draft', turnId: 'turn-b', phase: 'planning', text: 'B的文字' })
  await flushPromises()
  expect(page.get('.run-draft').text()).toContain('B的文字')
  expect(page.text()).not.toContain('旧对话的迟到文字')

  page.unmount()
  wrapper = undefined
  expect(second.signal.aborted).toBe(true)
  await vi.advanceTimersByTimeAsync(3000)
  expect(requestCreationRun).toHaveBeenCalledTimes(1)
  expect(createVideoTask).not.toHaveBeenCalled()
})

it('自主文字流断开保留草稿并显示重连提示，进度查询仍可得到最终结果，离页释放订阅', async () => {
  vi.useFakeTimers()
  const run = { ...autonomousRun, turnId: 'turn-1', status: 'running' as const }
  const page = await openPage([savedTurn({ run })])
  const options = vi.mocked(observeCreationRunText).mock.calls[0]![2]
  options.onEvent({ id: '1-0', type: 'snapshot', turnId: 'turn-1', draft: { phase: 'planning', text: '已收到的文字' } })
  options.onConnectionError?.('实时文字连接已断开，正在重连')
  await flushPromises()
  expect(page.text()).toContain('实时文字连接已断开')
  expect(page.get('.run-draft').text()).toContain('已收到的文字')
  vi.mocked(requestCreationRun).mockResolvedValueOnce({ run: { ...run, status: 'completed' }, assistantContent: null, generationPrompt: null,
    referenceImage: null, task: { taskId: 'task-1', status: 'succeeded', assetId: 'asset-1', duration: 5 }, resultSummaryState: 'completed', resultSummary: '已保存' })
  pushRun({ ...run, status: 'completed' }, 'completed')
  await flushPromises()
  expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
  expect(page.text()).not.toContain('实时文字连接已断开')
  expect(observeCreationRunText).toHaveBeenCalledTimes(1); expect(createVideoTask).not.toHaveBeenCalled()
  expect(vi.mocked(observeCreationRunText).mock.calls[0]![2].signal.aborted).toBe(true)
})

it('自主提交保存明确授权，进度只GET，不走手动回复或生成入口', async () => {
  const page = await openPage([savedTurn()]);
  vi.mocked(addConversationTurn).mockResolvedValueOnce({ id: 'turn-2', conversationId: 'conversation-1', prompt: '小狗追球', mode: 'agent', ratio: '16:9', createdAt: timestamp, updatedAt: timestamp, run: autonomousRun });
  vi.mocked(requestCreationRun).mockResolvedValueOnce({ run: { ...autonomousRun, status: 'needs_input', message: '请补充视频主体' }, assistantContent: '请补充视频主体', generationPrompt: null, referenceImage: null, task: null });
  page.findComponent({ name: 'InputComposer' }).vm.$emit('submit', { prompt: '小狗追球', mode: 'agent', ratio: '16:9', image: null, autonomyConsent: 'one_image_one_video_4s' });
  await flushPromises();
  expect(addConversationTurn).toHaveBeenCalledWith('conversation-1', expect.objectContaining({ autonomyConsent: 'one_image_one_video_4s' }));
  expect(requestCreationRun).toHaveBeenCalledExactlyOnceWith('conversation-1', 'turn-2', 'refresh', undefined);
  expect(requestConversationReply).not.toHaveBeenCalled(); expect(createVideoTask).not.toHaveBeenCalled();
  expect(requestReferenceImage).not.toHaveBeenCalled(); expect(page.get('.autonomous-run-card').text()).toContain('等待补充');
});

it('自主历史只恢复，停止按钮只POST停止，不重发生成', async () => {
  const run = { ...autonomousRun, turnId: 'turn-1', status: 'running' as const };
  const page = await openPage([savedTurn({ run })]);
  expect(requestCreationRun).not.toHaveBeenCalled(); expect(requestConversationReply).not.toHaveBeenCalled();
  vi.mocked(requestCreationRun).mockResolvedValueOnce({ run: { ...run, status: 'stopped', stopRequested: true }, assistantContent: null, generationPrompt: null, referenceImage: null, task: null });
  await page.get('.autonomous-run-card button').trigger('click'); await flushPromises();
  expect(requestCreationRun).toHaveBeenCalledExactlyOnceWith('conversation-1', 'turn-1', 'stop', undefined);
  expect(createVideoTask).not.toHaveBeenCalled(); expect(confirmAgentGeneration).not.toHaveBeenCalled();
  expect(page.get('.autonomous-run-card').text()).toContain('已停止');
});

it('自主历史恢复待采用图片，点击才携带这张图片继续，不调用手动生图/视频入口', async () => {
  const run: CreationRun = { ...autonomousRun, turnId: 'turn-1', status: 'awaiting_image_approval', decisionCount: 1,
    steps: [{ id: 'image-call', action: 'prepare_image', text: '参考图', status: 'succeeded', assetId: 'generated-image' }] };
  const image = { turnId: 'turn-1', status: 'succeeded' as const, assetId: 'generated-image', errorMessage: null };
  const page = await openPage([savedTurn({ run, referenceImage: image })]);
  expect(requestCreationRun).not.toHaveBeenCalled();
  expect(page.get('.autonomous-run-card img').attributes('src')).toBe('/api/assets/generated-image/file');
  vi.mocked(requestCreationRun).mockResolvedValueOnce({ run: { ...run, status: 'running' }, assistantContent: '继续生成视频', generationPrompt: '小狗追球', referenceImage: image, task: null });
  await page.get('.autonomous-run-card button').trigger('click'); await flushPromises();
  expect(requestCreationRun).toHaveBeenCalledExactlyOnceWith('conversation-1', 'turn-1', { confirmImageAssetId: 'generated-image' }, undefined);
  expect(page.get('.autonomous-run-card').text()).not.toContain('用这张参考图继续生成');
  expect(requestReferenceImage).not.toHaveBeenCalled(); expect(confirmAgentGeneration).not.toHaveBeenCalled();
  expect(createVideoTask).not.toHaveBeenCalled();
});

it('文字确认只保存回复和刷新原卡片，不创建新自主运行或在前端生成', async () => {
  const source = { ...autonomousRun, turnId: 'turn-1', status: 'awaiting_image_approval' as const };
  const page = await openPage([savedTurn({ run: source, referenceImage: { turnId: 'turn-1', status: 'succeeded', assetId: 'image-a', errorMessage: null } })]);
  const input = page.findComponent({ name: 'InputComposer' });
  const begin = vi.spyOn(input.vm as unknown as { beginImageReply: (id: string) => void }, 'beginImageReply');
  await page.get('.reply-image-button').trigger('click');
  expect(begin).toHaveBeenCalledExactlyOnceWith('turn-1'); expect(addConversationTurn).not.toHaveBeenCalled();
  vi.mocked(requestConversationReply).mockResolvedValueOnce({ turnId: 'turn-2', assistantContent: '已确认采用，继续原任务',
    generationPrompt: null, action: null, executionState: 'idle', executionError: null, task: null });
  vi.mocked(requestCreationRun).mockResolvedValueOnce({ run: { ...source, status: 'running', decisionCount: 2 },
    assistantContent: null, generationPrompt: null, referenceImage: null, task: null });
  input.vm.$emit('submit', { prompt: '就用这张图生成视频', mode: 'agent', ratio: '16:9', image: null, imageReply: true, replyImageTurnId: 'turn-1' });
  await flushPromises();
  const payload = vi.mocked(addConversationTurn).mock.calls[0]![1];
  expect(payload).toMatchObject({ imageReply: true, replyImageTurnId: 'turn-1', firstFrameAssetId: null });
  expect(payload).not.toHaveProperty('generationConsent'); expect(payload).not.toHaveProperty('executionMode');
  expect(requestCreationRun).toHaveBeenCalledExactlyOnceWith('conversation-1', 'turn-1', 'refresh', undefined);
  expect(createVideoTask).not.toHaveBeenCalled(); expect(requestReferenceImage).not.toHaveBeenCalled();
  expect(page.get('.image-reply').text()).toContain('已确认采用，继续原任务');
  expect(page.get('.image-reply .agent-plan-title').text()).toBe('参考图回复');
  expect(page.find('.creation-progress-card').exists()).toBe(false);
  expect(page.find('.agent-followup-hint').exists()).toBe(false);
});

it('重新读取历史仍把参考图回复展示为简短回执，不重放确认或生成', async () => {
  const page = await openPage([savedTurn({ id: 'reply', isImageReply: true,
    assistantContent: '已确认采用，继续原任务', action: null })]);
  expect(page.get('.image-reply .agent-plan-title').text()).toBe('参考图回复');
  expect(page.text()).toContain('已确认采用，继续原任务');
  expect(page.find('.creation-progress-card').exists()).toBe(false);
  expect(page.find('.agent-followup-hint').exists()).toBe(false);
  expect(requestConversationReply).not.toHaveBeenCalled();
  expect(requestCreationRun).not.toHaveBeenCalled();
  expect(createVideoTask).not.toHaveBeenCalled();
});

describe('自主任务收尾', () => {
  it.each([false, true])('未核对画面时用程序提示替代冗长说明，技术原因折叠，run=%j', async autonomous => {
    const page = await openPage([savedTurn({
      run: autonomous ? { ...autonomousRun, turnId: 'turn-1', status: 'completed', decisionCount: 4 } : null,
      resultSummary: '**任务状态 succeeded**，assetId 为 internal-asset，不应直接展示。', resultSummaryState: 'completed',
      resultReview: { state: 'skipped', taskId: 'task-1', reason: '本次调用预算不足，未执行画面核对。' },
      generationTasks: [{ id: 'task-1', status: 'succeeded', ratio: '16:9', duration: 5, resolution: '720p', videoUrl: null,
        errorMessage: null, createdAt: timestamp, asset: { id: 'asset-1' } }],
    })]);
    expect(page.get('.video-result-review').text()).toContain('尚未核对实际画面，请预览确认效果。');
    expect(page.get('.video-result-review details').attributes('open')).toBeUndefined();
    expect(page.get('.video-result-review details').text()).toContain('预算不足');
    expect(page.text()).not.toContain('internal-asset');
    expect(page.text()).not.toContain('**任务状态');
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file');
    expect(requestAgentResult).not.toHaveBeenCalled(); expect(requestConversationReply).not.toHaveBeenCalled();
    expect(createVideoTask).not.toHaveBeenCalled();
  });

  it.each([false, true])('已保存的画面核对依据在普通/自主对话恢复，run=%j，刷新不重放模型', async autonomous => {
    const turn = savedTurn({
      run: autonomous ? { ...autonomousRun, turnId: 'turn-1', status: 'completed', decisionCount: 4 } : null,
      resultSummary: '足球要求不符合，实际观察是橙色网球。', resultSummaryState: 'completed',
      resultReview: { state: 'completed', taskId: 'task-1', assetId: 'asset-1', content: '小狗追的是橙色网球，最后仍在跑。' },
      generationTasks: [{ id: 'task-1', status: 'succeeded', ratio: '16:9', duration: 5, resolution: '720p', videoUrl: null,
        errorMessage: null, createdAt: timestamp, asset: { id: 'asset-1' } }],
    })
    const page = await openPage([turn])
    expect(page.get('.video-result-review').text()).toContain('已读取实际视频')
    expect(page.get('.video-result-review details').text()).toContain('橙色网球')
    expect(page.text()).toContain('足球要求不符合')
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
    expect(requestAgentResult).not.toHaveBeenCalled(); expect(requestConversationReply).not.toHaveBeenCalled()
    expect(requestCreationRun).not.toHaveBeenCalled(); expect(createVideoTask).not.toHaveBeenCalled()
  })
  function completedTurn(state: 'processing' | 'completed') {
    return savedTurn({ run: { ...autonomousRun, turnId: 'turn-1', status: 'completed', decisionCount: 2 },
      resultSummaryState: state, resultSummary: state === 'completed' ? '视频已保存，使用了确认的参考图。' : null,
      generationTasks: [{ id: 'task-1', status: 'succeeded', ratio: '16:9', duration: 5, resolution: '720p', videoUrl: null,
        errorMessage: null, createdAt: timestamp, asset: { id: 'asset-1' } }] });
  }
  it('刷新只展示已保存的收尾说明和视频，不重新调用模型', async () => {
    const page = await openPage([completedTurn('completed')]);
    expect(page.get('.run-summary').text()).toContain('视频已保存，使用了确认的参考图');
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file');
    expect(requestCreationRun).not.toHaveBeenCalled(); expect(requestAgentResult).not.toHaveBeenCalled();
    expect(requestConversationReply).not.toHaveBeenCalled(); expect(createVideoTask).not.toHaveBeenCalled();
  });
  it('视频已完成仍读取收尾进度，说明失败保留视频且不重新生成', async () => {
    vi.useFakeTimers();
    const page = await openPage([completedTurn('processing')]);
    expect(page.text()).toContain('Agent 正在交付结果');
    vi.mocked(requestCreationRun).mockResolvedValueOnce({ run: { ...autonomousRun, turnId: 'turn-1', status: 'completed', decisionCount: 2 },
      assistantContent: null, generationPrompt: null, referenceImage: null,
      task: { taskId: 'task-1', status: 'succeeded', assetId: 'asset-1', duration: 5 },
      resultSummary: null, resultSummaryState: 'failed', resultSummaryError: '说明超时，视频已保留，不自动重试。' });
    pushRun({ ...autonomousRun, turnId: 'turn-1', status: 'completed' }, 'failed');
    await flushPromises();
    expect(requestCreationRun).toHaveBeenCalledExactlyOnceWith('conversation-1', 'turn-1', 'refresh', expect.any(AbortSignal));
    expect(page.text()).toContain('说明超时，视频已保留');
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file');
    await vi.advanceTimersByTimeAsync(3000);
    expect(requestCreationRun).toHaveBeenCalledTimes(1);
    expect(requestAgentResult).not.toHaveBeenCalled(); expect(createVideoTask).not.toHaveBeenCalled();
  });
});

describe('自主参考图反馈迭代', () => {
  function sourceTurn() {
    return savedTurn({ id: 'source-turn', prompt: '小狗追球', ratio: '9:16', generationPrompt: '小狗追球，镜头推进',
      run: { ...autonomousRun, turnId: 'source-turn', status: 'awaiting_image_approval' },
      referenceImage: { turnId: 'source-turn', status: 'succeeded', assetId: 'source-image', errorMessage: null } });
  }
  it('修改指定旧图只准备输入，提交保留新授权，成功后停止旧卡片并展示已保存的视频上下文', async () => {
    const page = await openPage([sourceTurn(), savedTurn({ id: 'latest', firstFrameAssetId: 'latest-image' })]);
    const input = page.findComponent({ name: 'InputComposer' });
    const restore = vi.spyOn(input.vm as unknown as { restoreInput: (data: unknown) => void }, 'restoreInput');
    await page.get('.modify-image-button').trigger('click');
    expect(input.attributes('first-frame-url')).toBe('/api/assets/source-image/file');
    expect(input.attributes('image-revision-label')).toContain('第 1 轮');
    expect(restore).toHaveBeenCalledWith({ prompt: '', image: null, mode: 'agent', ratio: '9:16' });
    expect(addConversationTurn).not.toHaveBeenCalled(); expect(requestCreationRun).not.toHaveBeenCalled();
    const savedPrompt = '原视频目标：小狗追球，镜头推进\n本次修改：球换成足球';
    vi.mocked(addConversationTurn).mockResolvedValueOnce({ id: 'revision', conversationId: 'conversation-1', prompt: savedPrompt,
      mode: 'agent', ratio: '9:16', createdAt: timestamp, updatedAt: timestamp, run: { ...autonomousRun, turnId: 'revision' } });
    vi.mocked(requestCreationRun).mockResolvedValueOnce({ run: { ...autonomousRun, turnId: 'revision', status: 'needs_input' },
      assistantContent: '补充修改说明', generationPrompt: null, referenceImage: null, task: null });
    input.vm.$emit('submit', { prompt: '球换成足球', mode: 'agent', ratio: '9:16', image: null,
      autonomyConsent: 'one_image_one_video_4s' });
    await flushPromises();
    expect(addConversationTurn).toHaveBeenCalledWith('conversation-1', expect.objectContaining({ sourceImageTurnId: 'source-turn', firstFrameAssetId: 'source-image',
      ratio: '9:16', autonomyConsent: 'one_image_one_video_4s' }));
    expect(page.text()).toContain('已转入新一轮参考图修改'); expect(page.text()).toContain(savedPrompt);
    expect(page.find('.modify-image-button').exists()).toBe(false);
    expect(requestCreationRun).toHaveBeenCalledExactlyOnceWith('conversation-1', 'revision', 'refresh', undefined);
    expect(requestReferenceImage).not.toHaveBeenCalled(); expect(createVideoTask).not.toHaveBeenCalled();
  });
  it('提交失败保留来源和旧待确认流程，不先发送停止请求', async () => {
    vi.spyOn(window, 'alert').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const page = await openPage([sourceTurn()]);
    await page.get('.modify-image-button').trigger('click');
    vi.mocked(addConversationTurn).mockRejectedValueOnce(new Error('保存失败'));
    const input = page.findComponent({ name: 'InputComposer' });
    input.vm.$emit('submit', { prompt: '换足球', mode: 'agent', ratio: '9:16', image: null, autonomyConsent: 'one_image_one_video_4s' });
    await flushPromises();
    expect(page.text()).toContain('等待采用参考图'); expect(input.attributes('image-revision-label')).toContain('第 1 轮');
    expect(page.get('.modify-image-button').attributes('disabled')).toBeUndefined();
    expect(requestCreationRun).not.toHaveBeenCalled(); expect(requestReferenceImage).not.toHaveBeenCalled();
  });
  it('取消修改或移除首帧清除修改来源，不停止旧运行', async () => {
    const page = await openPage([sourceTurn()]);
    const input = page.findComponent({ name: 'InputComposer' });
    await page.get('.modify-image-button').trigger('click');
    input.vm.$emit('removeImageRevision'); await flushPromises();
    expect(input.attributes('image-revision-label')).toBeUndefined();
    await page.get('.modify-image-button').trigger('click');
    input.vm.$emit('removeFirstFrame'); await flushPromises();
    expect(input.attributes('image-revision-label')).toBeUndefined();
    expect(input.attributes('first-frame-url')).toBe('');
    expect(requestCreationRun).not.toHaveBeenCalled(); expect(addConversationTurn).not.toHaveBeenCalled();
  });
});

describe('基于成功视频方案继续创作', () => {
  const snapshot = { sourceTaskId: 'source-task', sourceTurnId: 'source', prompt: '小狗追球的原生成描述', ratio: '16:9' as const, firstFrameAssetId: 'source-frame' };
  function sourceTurn() {
    return savedTurn({ id: 'source', prompt: '旧的小狗视频', firstFrameAssetId: 'source-frame',
      generationTasks: [{ id: 'source-task', status: 'succeeded', ratio: '16:9', duration: 5, resolution: '720p', videoUrl: '/source.mp4', errorMessage: null, createdAt: timestamp, asset: { id: 'source-asset' } }] })
  }
  it('引用旧视频选择其首帧而非最新图片，只有提交后才保存来源，不自动生成', async () => {
    const page = await openPage([sourceTurn(), savedTurn({ id: 'latest', firstFrameAssetId: 'latest-frame' })])
    const input = page.findComponent({ name: 'InputComposer' })
    expect(input.attributes('first-frame-url')).toBe('/api/assets/latest-frame/file')
    await page.get('.continue-video-button').trigger('click')
    expect(input.attributes('video-reference-label')).toContain('第 1 轮 · 旧的小狗视频')
    expect(input.attributes('first-frame-url')).toBe('/api/assets/source-frame/file')
    expect(addConversationTurn).not.toHaveBeenCalled()
    expect(requestConversationReply).not.toHaveBeenCalled()
    expect(createVideoTask).not.toHaveBeenCalled()
    vi.mocked(addConversationTurn).mockResolvedValueOnce({ id: 'continued', conversationId: 'conversation-1', prompt: '镜头近一点，先给方案', mode: 'agent', ratio: '16:9', createdAt: timestamp, updatedAt: timestamp, videoReference: snapshot })
    vi.mocked(requestConversationReply).mockResolvedValueOnce({ turnId: 'continued', assistantContent: '请确认新方案', generationPrompt: '小狗近景玩球', action: 'prepare_video', executionState: 'idle', executionError: null, task: null })
    input.vm.$emit('submit', { prompt: '镜头近一点，先给方案', mode: 'agent', ratio: '16:9', image: null })
    await flushPromises()
    expect(addConversationTurn).toHaveBeenCalledWith('conversation-1', expect.objectContaining({ sourceTaskId: 'source-task', firstFrameAssetId: 'source-frame' }))
    expect(page.get('.saved-video-reference').text()).toContain(snapshot.prompt)
    expect(page.findAll('video')).toHaveLength(1)
    expect(input.attributes('video-reference-label')).toBeUndefined()
    expect(confirmAgentGeneration).not.toHaveBeenCalled(); expect(createVideoTask).not.toHaveBeenCalled()
  })
  it('取消仅移除方案来源，当前首帧仍可单独移除；发送不偷带来源', async () => {
    const page = await openPage([sourceTurn()])
    await page.get('.continue-video-button').trigger('click')
    const input = page.findComponent({ name: 'InputComposer' })
    input.vm.$emit('removeVideoReference'); await flushPromises()
    expect(input.attributes('video-reference-label')).toBeUndefined()
    expect(input.attributes('first-frame-url')).toBe('/api/assets/source-frame/file')
    vi.mocked(requestConversationReply).mockResolvedValueOnce({ turnId: 'turn-2', assistantContent: '仅沟通', generationPrompt: null, action: 'reply', executionState: 'idle', executionError: null, task: null })
    input.vm.$emit('submit', { prompt: '只讨论', mode: 'agent', ratio: '16:9', image: null }); await flushPromises()
    expect(addConversationTurn).toHaveBeenCalledWith('conversation-1', expect.not.objectContaining({ sourceTaskId: expect.anything() }))
  })
  it('来源文生视频无首帧时，引用不能沿用最近另一轮的图', async () => {
    const page = await openPage([sourceTurn(), savedTurn({ id: 'latest', firstFrameAssetId: 'latest-frame' })])
    const old = sourceTurn(); old.firstFrameAssetId = null
    vi.mocked(getConversationDetail).mockResolvedValueOnce({ id: 'other', title: '别的对话', createdAt: timestamp, updatedAt: timestamp, turns: [old, savedTurn({ id: 'latest', firstFrameAssetId: 'latest-frame' })] })
    navigation.route!.query = { conversationId: 'other' }; await flushPromises()
    await page.get('.continue-video-button').trigger('click')
    expect(page.findComponent({ name: 'InputComposer' }).attributes('first-frame-url')).toBe('')
  })
  it('保存失败保留引用；历史已保存的引用无需源视频仍存在便可展示', async () => {
    vi.spyOn(window, 'alert').mockImplementation(() => {})
    const page = await openPage([sourceTurn()])
    await page.get('.continue-video-button').trigger('click')
    vi.mocked(addConversationTurn).mockRejectedValueOnce(new Error('保存失败'))
    const input = page.findComponent({ name: 'InputComposer' })
    input.vm.$emit('submit', { prompt: '镜头近一些', mode: 'agent', ratio: '16:9', image: null }); await flushPromises()
    expect(input.attributes('video-reference-label')).toContain('第 1 轮')
    expect(requestConversationReply).not.toHaveBeenCalled()
    vi.mocked(getConversationDetail).mockResolvedValueOnce({ id: 'other', title: '已存引用', createdAt: timestamp, updatedAt: timestamp, turns: [savedTurn({ id: 'continued', videoReference: snapshot })] })
    navigation.route!.query = { conversationId: 'other' }; await flushPromises()
    expect(input.attributes('video-reference-label')).toBeUndefined()
    expect(page.get('.saved-video-reference').text()).toContain(snapshot.prompt)
    expect(createVideoTask).not.toHaveBeenCalled()
  })
})

describe('首帧输入与历史恢复', () => {
  function imageTurn(id: string, assetId: string, prompt: string) {
    return savedTurn({ id, prompt, action: 'prepare_image', generationPrompt: `${prompt}的视频动作`, imagePrompt: prompt,
      referenceImage: { turnId: id, status: 'succeeded', assetId, errorMessage: null } })
  }

  it('旧参考图A可以替换最新B，仅选图无请求，下一轮显式保存A而不是B', async () => {
    const page = await openPage([imageTurn('a', 'image-a', '小狗白天图A'), imageTurn('b', 'image-b', '小猫夜晚图B')])
    const input = page.findComponent({ name: 'InputComposer' })
    expect(input.attributes('first-frame-url')).toBe('/api/assets/image-b/file')
    await page.findAll('.reference-image-card')[0]!.get('.select-reference-button').trigger('click')
    expect(input.attributes('first-frame-url')).toBe('/api/assets/image-a/file')
    expect(input.attributes('first-frame-source')).toContain('第 1 轮参考图 · 小狗白天图A')
    expect(page.findAll('.reference-image-card')[0]!.get('.select-reference-button').text()).toBe('当前输入使用此图')
    expect(requestReferenceImage).not.toHaveBeenCalled()
    expect(addConversationTurn).not.toHaveBeenCalled()
    expect(requestConversationReply).not.toHaveBeenCalled()
    expect(confirmAgentGeneration).not.toHaveBeenCalled()
    expect(createVideoTask).not.toHaveBeenCalled()
    vi.mocked(requestConversationReply).mockResolvedValue({ turnId: 'turn-2', assistantContent: '已记录动作要求', generationPrompt: null,
      action: 'reply', executionState: 'idle', executionError: null, task: null })
    input.vm.$emit('submit', { prompt: '先讨论这张图的动作，不生成', mode: 'agent', ratio: '9:16', image: null })
    await flushPromises()
    expect(addConversationTurn).toHaveBeenCalledExactlyOnceWith('conversation-1', expect.objectContaining({ firstFrameAssetId: 'image-a', ratio: '9:16' }))
    expect(input.attributes('first-frame-url')).toBe('/api/assets/image-a/file')
    expect(uploadCreationImage).not.toHaveBeenCalled()
    expect(createVideoTask).not.toHaveBeenCalled()
  })

  it('移除所选A后显式发送null，不退回最新图片B', async () => {
    const page = await openPage([imageTurn('a', 'image-a', '图A'), imageTurn('b', 'image-b', '图B')])
    await page.findAll('.reference-image-card')[0]!.get('.select-reference-button').trigger('click')
    const input = page.findComponent({ name: 'InputComposer' })
    input.vm.$emit('removeFirstFrame')
    await flushPromises()
    expect(input.attributes('first-frame-url')).toBe('')
    expect(input.attributes('first-frame-source')).toBe('')
    vi.mocked(requestConversationReply).mockResolvedValue({ turnId: 'turn-2', assistantContent: '仅文字方案', generationPrompt: null,
      action: 'reply', executionState: 'idle', executionError: null, task: null })
    input.vm.$emit('submit', { prompt: '先讨论，不带图片', mode: 'agent', ratio: '16:9', image: null })
    await flushPromises()
    expect(addConversationTurn).toHaveBeenCalledWith('conversation-1', expect.objectContaining({ firstFrameAssetId: null }))
  })

  it('已保存的后续轮次引用A，重新打开仍显示A和最初来源，不自动请求模型', async () => {
    const page = await openPage([imageTurn('a', 'image-a', '旧图A'), imageTurn('b', 'image-b', '新图B'),
      savedTurn({ id: 'continued', firstFrameAssetId: 'image-a' })])
    const input = page.findComponent({ name: 'InputComposer' })
    expect(input.attributes('first-frame-url')).toBe('/api/assets/image-a/file')
    expect(input.attributes('first-frame-source')).toContain('第 1 轮参考图 · 旧图A')
    expect(requestConversationReply).not.toHaveBeenCalled()
    expect(requestReferenceImage).not.toHaveBeenCalled()
    expect(confirmAgentGeneration).not.toHaveBeenCalled()
  })

  it('选择A只影响输入，点击B卡片原确认仍执行冻结的B轮次', async () => {
    const page = await openPage([imageTurn('a', 'image-a', '图A'), imageTurn('b', 'image-b', '图B')])
    await page.findAll('.reference-image-card')[0]!.get('.select-reference-button').trigger('click')
    await page.findAll('.reference-image-card')[1]!.findAll('button').find(button => button.text().includes('按此图生成视频'))!.trigger('click')
    await flushPromises()
    expect(confirmAgentGeneration).toHaveBeenCalledExactlyOnceWith('conversation-1', 'b')
    expect(uploadCreationImage).not.toHaveBeenCalled()
    expect(addConversationTurn).not.toHaveBeenCalled()
  })

  it('保存轮次失败仍保留选择A，不恢复成B、不请求模型或生成', async () => {
    vi.spyOn(window, 'alert').mockImplementation(() => {})
    const page = await openPage([imageTurn('a', 'image-a', '图A'), imageTurn('b', 'image-b', '图B')])
    await page.findAll('.reference-image-card')[0]!.get('.select-reference-button').trigger('click')
    vi.mocked(addConversationTurn).mockRejectedValueOnce(new Error('保存失败'))
    const input = page.findComponent({ name: 'InputComposer' })
    input.vm.$emit('submit', { prompt: '保留动作要求', mode: 'agent', ratio: '16:9', image: null })
    await flushPromises()
    expect(input.attributes('first-frame-url')).toBe('/api/assets/image-a/file')
    expect(requestConversationReply).not.toHaveBeenCalled()
    expect(confirmAgentGeneration).not.toHaveBeenCalled()
    expect(createVideoTask).not.toHaveBeenCalled()
  })

  it('参考图方案先展示，只有点击生图才POST，成功后仍不生成视频', async () => {
    const page = await openPage([savedTurn({ action: 'prepare_image', generationPrompt: '猫在玩球', imagePrompt: '小猫坐在红球前' })]);
    expect(page.text()).toContain('生成1张参考图');
    expect(requestReferenceImage).not.toHaveBeenCalled();
    expect(confirmAgentGeneration).not.toHaveBeenCalled();
    vi.mocked(requestReferenceImage).mockResolvedValue({ turnId: 'turn-1', status: 'succeeded', assetId: 'ai-image', errorMessage: null });
    await page.findAll('button').find(button => button.text().includes('生成1张参考图'))!.trigger('click');
    await flushPromises();
    expect(requestReferenceImage).toHaveBeenCalledWith('conversation-1', 'turn-1', 'POST', expect.any(AbortSignal));
    expect(page.get('.reference-image-card img').attributes('src')).toBe('/api/assets/ai-image/file');
    expect(page.findComponent({ name: 'InputComposer' }).attributes('first-frame-url')).toBe('/api/assets/ai-image/file');
    expect(confirmAgentGeneration).not.toHaveBeenCalled();
    expect(createVideoTask).not.toHaveBeenCalled();
    await page.findAll('button').find(button => button.text().includes('按此图生成视频'))!.trigger('click');
    await flushPromises();
    expect(confirmAgentGeneration).toHaveBeenCalledExactlyOnceWith('conversation-1', 'turn-1');
    expect(createVideoTask).not.toHaveBeenCalled();
  });
  it('已保存参考图刷新仅显示，不重发请求；修改画面要求沿用结果图作为原图', async () => {
    const page = await openPage([savedTurn({ action: 'prepare_image', generationPrompt: '猫玩球', imagePrompt: '小猫首帧',
      referenceImage: { turnId: 'turn-1', status: 'succeeded', assetId: 'ai-image', errorMessage: null } })]);
    expect(page.get('.reference-image-card img').attributes('src')).toBe('/api/assets/ai-image/file');
    expect(requestReferenceImage).not.toHaveBeenCalled();
    expect(confirmAgentGeneration).not.toHaveBeenCalled();
    await page.findAll('button').find(button => button.text().includes('修改画面要求'))!.trigger('click');
    expect(page.findComponent({ name: 'InputComposer' }).attributes('first-frame-url')).toBe('/api/assets/ai-image/file');
    expect(requestReferenceImage).not.toHaveBeenCalled();
  });
  it('提交结果未知时隐藏重试生图，改为只GET读取；未知回执不触发视频', async () => {
    const page = await openPage([savedTurn({ action: 'prepare_image', generationPrompt: '猫玩球', imagePrompt: '小猫首帧' })]);
    vi.mocked(requestReferenceImage).mockRejectedValueOnce(new Error('断线'));
    await page.findAll('button').find(button => button.text().includes('生成1张参考图'))!.trigger('click');
    await flushPromises();
    expect(page.findAll('button').some(button => button.text().includes('生成1张参考图'))).toBe(false);
    vi.mocked(requestReferenceImage).mockResolvedValueOnce({ turnId: 'turn-1', status: 'unconfirmed', assetId: null, errorMessage: '结果待确认' });
    await page.findAll('button').find(button => button.text().includes('读取图片结果'))!.trigger('click');
    await flushPromises();
    expect(requestReferenceImage).toHaveBeenLastCalledWith('conversation-1', 'turn-1', 'GET', expect.any(AbortSignal));
    expect(page.findAll('button').some(button => button.text().includes('按此图生成视频'))).toBe(false);
    expect(confirmAgentGeneration).not.toHaveBeenCalled();
  });
  it('恢复图片并在多轮提交时显式沿用，刷新本身不生成', async () => {
    const page = await openPage([savedTurn({ firstFrameAssetId: 'image-a' })]);
    expect(page.get('.user-message-image').attributes('src')).toBe('/api/assets/image-a/file');
    expect(page.findComponent({ name: 'InputComposer' }).attributes('first-frame-url')).toBe('/api/assets/image-a/file');
    expect(createVideoTask).not.toHaveBeenCalled();
    expect(requestConversationReply).not.toHaveBeenCalled();
    expect(uploadCreationImage).not.toHaveBeenCalled();
    vi.mocked(requestConversationReply).mockResolvedValue({ turnId: 'turn-2', assistantContent: '收到', generationPrompt: null,
      action: 'reply', executionState: 'idle', executionError: null, task: null });
    page.findComponent({ name: 'InputComposer' }).vm.$emit('submit', { prompt: '镜头缓慢推进', mode: 'agent', ratio: '16:9', image: null });
    await flushPromises();
    expect(addConversationTurn).toHaveBeenCalledWith('conversation-1', expect.objectContaining({ firstFrameAssetId: 'image-a' }));
    expect(uploadCreationImage).not.toHaveBeenCalled();
  });
  it('新图先上传再保存引用，直接视频仍只提交turnId和原参数', async () => {
    const page = await openPage([savedTurn()]);
    vi.mocked(uploadCreationImage).mockResolvedValue({ id: 'image-b' });
    const image = new File(['image'], '首帧.png', { type: 'image/png' });
    page.findComponent({ name: 'InputComposer' }).vm.$emit('submit', { prompt: '动起来', mode: 'video', ratio: '9:16', image });
    await flushPromises();
    expect(uploadCreationImage).toHaveBeenCalledExactlyOnceWith(image);
    expect(addConversationTurn).toHaveBeenCalledWith('conversation-1', expect.objectContaining({ firstFrameAssetId: 'image-b', ratio: '9:16' }));
    expect(page.findAll('.user-message-image').pop()!.attributes('src')).toBe('/api/assets/image-b/file');
    expect(createVideoTask).toHaveBeenCalledWith({ turnId: 'turn-2', prompt: '动起来', ratio: '9:16' });
  });
  it('上传失败不保存轮次、不调用模型或生成接口', async () => {
    const page = await openPage([savedTurn()]);
    vi.spyOn(window, 'alert').mockImplementation(() => {});
    vi.mocked(uploadCreationImage).mockRejectedValueOnce(new Error('上传失败'));
    page.findComponent({ name: 'InputComposer' }).vm.$emit('submit', { prompt: '动起来', mode: 'video', ratio: '16:9', image: new File(['a'], 'a.png') });
    await flushPromises();
    expect(addConversationTurn).not.toHaveBeenCalled();
    expect(requestConversationReply).not.toHaveBeenCalled();
    expect(createVideoTask).not.toHaveBeenCalled();
  });
});

describe('共享任务状态与页面归属', () => {
  const generatingTurn = (status: 'queued' | 'running' = 'running') => savedTurn({
    action: 'generate_video', generationPrompt: '猫视频', executionState: 'submitted', canSummarizeResult: true,
    generationTasks: [{ id: 'task-1', status, ratio: '16:9', duration: 5, resolution: '720p', videoUrl: null,
      errorMessage: null, createdAt: timestamp, asset: null }],
  })
  it.each(['success', 'failure'])('旧页面历史%s晚返回不能抢走新对话、弹旧错误或恢复旧查询', async mode => {
    let finish!: (value: Awaited<ReturnType<typeof getConversationDetail>>) => void
    let fail!: (error: Error) => void
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {})
    navigation.route!.query = { conversationId: 'old-conversation' }
    vi.mocked(getConversationDetail).mockReturnValueOnce(new Promise((resolve, reject) => { finish = resolve; fail = reject }))
    const old = await openPage([])
    old.unmount(); wrapper = undefined
    navigation.route!.query = { conversationId: 'new-conversation' }
    const page = await openPage([savedTurn({ prompt: '新页面的需求' })])
    if (mode === 'success') finish({ id: 'old-conversation', title: '旧对话', createdAt: timestamp, updatedAt: timestamp, turns: [generatingTurn()] })
    else fail(new Error('旧历史读取失败'))
    await flushPromises()
    expect(useCreationHistoryStore().activeConversationId).toBe('new-conversation')
    expect(page.text()).toContain('新页面的需求')
    expect(getVideoTask).not.toHaveBeenCalled()
    expect(alert).not.toHaveBeenCalled()
  })
  it('离页后收到追问提醒，回到对话展示正式回复并清除该版本提醒', async () => {
    const run = { ...autonomousRun, turnId: 'turn-1', status: 'running' as const }
    const page = await openPage([savedTurn({ run, assistantContent: null })])
    page.unmount(); wrapper = undefined
    const calls = vi.mocked(observeVideoTasks).mock.calls
    const events = calls[calls.length - 1]![1]
    const updated = { ...run, status: 'needs_input' as const, updatedAt: '2026-11-25T00:00:01.000Z', message: '你希望小狗在哪里追球？' }
    events.onRun!('turn-1', null, false, updated)
    await flushPromises()
    const tasks = useVideoTasksStore()
    expect(tasks.conversationNotices['conversation-1']?.text).toBe('有新回复')
    const restored = await openPage([savedTurn({ run: updated, assistantContent: '你希望小狗在哪里追球？' })])
    expect(restored.text()).toContain('你希望小狗在哪里追球？')
    expect(tasks.conversationNotices['conversation-1']).toBeUndefined()
    expect(createVideoTask).not.toHaveBeenCalled()
    expect(requestConversationReply).not.toHaveBeenCalled()
  })
  it('离开页面后全局SSE仍接收完成；返回历史消费结果，不重复GET或调用模型总结', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      vi.mocked(getVideoTask).mockResolvedValueOnce({ taskId: 'task-1', status: 'running', videoUrl: null, assetId: null, duration: 5, errorMessage: null })
      const page = await openPage([generatingTurn()])
      page.unmount(); wrapper = undefined
      const calls = vi.mocked(observeVideoTasks).mock.calls
      calls[calls.length - 1]![1].onTask({ taskId: 'task-1', status: 'succeeded',
        videoUrl: null, assetId: 'asset-1', duration: 5, errorMessage: null })
      await flushPromises()
      expect(useVideoTasksStore().tasks['task-1']!.status).toBe('succeeded')
      expect(getVideoTask).toHaveBeenCalledOnce()
      expect(requestAgentResult).not.toHaveBeenCalled()
      const restored = await openPage([generatingTurn()]) // 数据库夹具仍running，不能倒退应用中已观察到的终态。
      expect(restored.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
      expect(restored.text()).toContain('让 Agent 交付结果（按需核对画面）')
      expect(getVideoTask).toHaveBeenCalledOnce()
      expect(requestAgentResult).not.toHaveBeenCalled(); expect(createVideoTask).not.toHaveBeenCalled()
    } finally { useVideoTasksStore().stopAll(); vi.useRealTimers() }
  })
  it('任务query切到另一对话并定位目标轮，旧任务更新不写进新对话', async () => {
    vi.mocked(getVideoTask).mockResolvedValueOnce({ taskId: 'task-1', status: 'running', videoUrl: null, assetId: null, duration: 5, errorMessage: null })
    const page = await openPage([generatingTurn()])
    vi.mocked(getConversationDetail).mockResolvedValueOnce({ id: 'conversation-b', title: 'B', createdAt: timestamp, updatedAt: timestamp,
      turns: [savedTurn({ id: 'turn-b', prompt: '这是B的需求', assistantContent: '这是B的回复' })] })
    const scroll = vi.fn<() => void>()
    vi.spyOn(document, 'getElementById').mockReturnValue({ scrollIntoView: scroll } as unknown as HTMLElement)
    navigation.route!.query = { conversationId: 'conversation-b', turnId: 'turn-b' }; await flushPromises()
    expect(page.text()).toContain('这是B的需求')
    expect(page.text()).not.toContain('视频任务：')
    expect(useCreationHistoryStore().activeConversationId).toBe('conversation-b')
    const calls = vi.mocked(observeVideoTasks).mock.calls
    calls[calls.length - 1]![1].onTask({ taskId: 'task-1', status: 'succeeded',
      videoUrl: null, assetId: 'asset-1', duration: 5, errorMessage: null })
    await flushPromises()
    expect(useVideoTasksStore().completedConversations.has('conversation-1')).toBe(true)
    expect(useVideoTasksStore().completedConversations.has('conversation-b')).toBe(false)
    expect(page.text()).not.toContain('视频任务：已完成')
    expect(page.get('#turn-turn-b').classes()).toContain('is-target-turn')
    expect(scroll).toHaveBeenCalled()
    expect(requestAgentResult).not.toHaveBeenCalled()
  })
  it('查询失败显示进度提示而不是生成失败，在原消息中重新查询，不重新生成', async () => {
    vi.mocked(getVideoTask).mockRejectedValueOnce(new Error('offline'))
    const page = await openPage([generatingTurn()])
    expect(page.text()).toContain('任务进度提示：offline')
    expect(page.text()).toContain('视频任务：生成中')
    await page.findAll('button').find(button => button.text() === '重新查询')!.trigger('click')
    await flushPromises()
    expect(getVideoTask).toHaveBeenCalledTimes(2)
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
    expect(page.text()).not.toContain('任务进度提示')
    expect(page.find('.task-center-trigger').exists()).toBe(false)
    expect(createVideoTask).not.toHaveBeenCalled()
  })
  it('打开对话清除已有完成标记；点击当前对话也能清除后来完成的标记', async () => {
    const tasks = useVideoTasksStore()
    const source = { taskId: 'task-1', conversationId: 'conversation-1', turnId: 'turn-1', prompt: '猫', status: 'running' as const, videoUrl: '', duration: 5 }
    await tasks.track(source)
    vi.mocked(getVideoTask).mockResolvedValueOnce({ taskId: 'other-task', status: 'succeeded', videoUrl: '/other.mp4', assetId: null, duration: 5, errorMessage: null })
    await tasks.track({ ...source, taskId: 'other-task', conversationId: 'other-conversation', status: 'succeeded', videoUrl: '/other.mp4' })
    expect(tasks.completedConversations.has('conversation-1')).toBe(true)
    const page = await openPage([generatingTurn()])
    expect(tasks.completedConversations.has('conversation-1')).toBe(false)
    tasks.tasks['task-1']!.unread = true
    page.findComponent({ name: 'CreationHistoryPanel' }).vm.$emit('select-chat', 'conversation-1')
    await flushPromises()
    expect(tasks.completedConversations.has('conversation-1')).toBe(false)
    expect(tasks.completedConversations.has('other-conversation')).toBe(true)
    expect(getConversationDetail).toHaveBeenCalledOnce()
  })
  it('切换对话读取失败时，不把未显示的对话标记为已读', async () => {
    const page = await openPage([])
    const tasks = useVideoTasksStore()
    vi.mocked(getVideoTask).mockResolvedValueOnce({ taskId: 'task-b', status: 'succeeded', videoUrl: '/b.mp4', assetId: null, duration: 5, errorMessage: null })
    await tasks.track({ taskId: 'task-b', conversationId: 'conversation-b', turnId: 'turn-b', prompt: 'B', status: 'running', videoUrl: '', duration: 5 })
    vi.mocked(getConversationDetail).mockRejectedValueOnce(new Error('读取失败'))
    vi.spyOn(window, 'alert').mockImplementation(() => {})
    page.findComponent({ name: 'CreationHistoryPanel' }).vm.$emit('select-chat', 'conversation-b')
    await flushPromises()
    expect(tasks.completedConversations.has('conversation-b')).toBe(true)
    expect(useCreationHistoryStore().activeConversationId).toBe('conversation-1')
  })
  it('确认取消后在途GET成功也不能复活消息卡片', async () => {
    let finish!: (value: GetVideoTaskResponse) => void
    vi.mocked(getVideoTask).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    vi.mocked(cancelVideoTask).mockResolvedValueOnce({ taskId: 'task-1', status: 'cancelled' })
    const page = await openPage([generatingTurn('queued')])
    await page.findAll('button').find(button => button.text() === '取消生成')!.trigger('click'); await flushPromises()
    finish({ taskId: 'task-1', status: 'succeeded', videoUrl: null, assetId: 'asset-1', duration: 5, errorMessage: null }); await flushPromises()
    expect(page.text()).toContain('视频任务：已取消')
    expect(page.find('video').exists()).toBe(false)
    expect(useVideoTasksStore().tasks['task-1']!.status).toBe('cancelled')
    expect(requestAgentResult).not.toHaveBeenCalled()
  })
})

describe('生成确认入口分流', () => {
  it('刷新读取普通追问：显示回复，不显示生成按钮', async () => {
    const page = await openPage([savedTurn({ assistantContent: '你想拍摄**什么主体**？' })])
    expect(page.text()).toContain('你想拍摄什么主体？')
    expect(page.get('.agent-reply-content strong').text()).toBe('什么主体')
    expect(generationButtons(page)).toHaveLength(0)
    expect(page.text()).toContain('可以在下方继续沟通')
    expect(createVideoTask).not.toHaveBeenCalled()
  })

  it('读取有效提议后仍须点击，点击才使用generationPrompt创建任务', async () => {
    const page = await openPage([savedTurn({
      assistantContent: '小猫在温暖的客厅玩球', generationPrompt: '小猫在温暖的客厅玩球',
      action: 'prepare_video',
    })])
    expect(generationButtons(page)).toHaveLength(1)
    expect(createVideoTask).not.toHaveBeenCalled()
    await generationButtons(page)[0]!.trigger('click')
    await flushPromises()
    expect(confirmAgentGeneration).toHaveBeenCalledExactlyOnceWith('conversation-1', 'turn-1')
    expect(createVideoTask).not.toHaveBeenCalled()
    expect(generationButtons(page)).toHaveLength(0)
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
  })

  it('旧记录缺少生成描述时，不使用普通正文兜底', async () => {
    const page = await openPage([savedTurn({ generationPrompt: undefined })])
    expect(generationButtons(page)).toHaveLength(0)
  })

  it('存在多个有效提议时，只开放最新轮次', async () => {
    const page = await openPage([
      savedTurn({ generationPrompt: '旧描述', action: 'prepare_video' }),
      savedTurn({ id: 'turn-2', generationPrompt: '新描述', action: 'prepare_video' }),
    ])
    expect(generationButtons(page)).toHaveLength(1)
  })

  it('流式片段不是有效提议，收到done后才开放确认', async () => {
    let finishReply!: (reply: ConversationReply) => void
    let sendDelta!: (text: string) => void
    vi.mocked(requestConversationReply).mockImplementation((_conversationId, _turnId, options) => {
      sendDelta = options.onDelta
      options.onDelta('正在整理橘猫的画面')
      return new Promise(resolve => { finishReply = resolve })
    })
    const page = await openPage([])
    page.findComponent({ name: 'InputComposer' }).vm.$emit('submit', {
      prompt: '生成橘猫玩球视频', mode: 'agent', ratio: '16:9', image: null,
    })
    await flushPromises()
    await vi.waitFor(() => expect(page.text()).toContain('正在整理橘猫的画面'))
    expect(generationButtons(page)).toHaveLength(0)
    sendDelta('，让它轻轻拨动毛线球')
    await flushPromises()
    await vi.waitFor(() => expect(page.text()).toContain('正在整理橘猫的画面，让它轻轻拨动毛线球'))
    expect(generationButtons(page)).toHaveLength(0)

    finishReply({
      turnId: 'turn-2', assistantContent: '橘猫轻轻拨动毛线球', generationPrompt: '橘猫轻轻拨动毛线球',
      action: 'prepare_video', executionState: 'idle', executionError: null, task: null,
    })
    await flushPromises()
    expect(generationButtons(page)).toHaveLength(1)
    expect(page.text()).not.toContain('正在整理橘猫的画面')
    expect(page.text()).toContain('橘猫轻轻拨动毛线球')
    expect(createVideoTask).not.toHaveBeenCalled()
  })

  it('流中断时保留片段并标明未确认完成，不开放生成', async () => {
    let failReply!: (error: Error) => void
    vi.mocked(requestConversationReply).mockImplementation((_conversationId, _turnId, options) => {
      options.onDelta('只收到一半的描述')
      return new Promise((_resolve, reject) => { failReply = reject })
    })
    const page = await openPage([])
    page.findComponent({ name: 'InputComposer' }).vm.$emit('submit', {
      prompt: '生成橘猫玩球视频', mode: 'agent', ratio: '16:9', image: null,
    })
    await flushPromises()
    failReply(new Error('未收到回复完成确认'))
    await flushPromises()
    expect(page.text()).toContain('只收到一半的描述')
    expect(page.text()).toContain('尚未确认完成的回复片段')
    expect(page.text()).toContain('未收到回复完成确认')
    expect(generationButtons(page)).toHaveLength(0)
    expect(createVideoTask).not.toHaveBeenCalled()
    expect(confirmAgentGeneration).not.toHaveBeenCalled()
  })

  it('参考图文字草稿逐段显示，但只有done后才显示参考图操作', async () => {
    let send!: (text: string) => void
    let finish!: (reply: ConversationReply) => void
    vi.mocked(requestConversationReply).mockImplementation((_conversationId, _turnId, options) => {
      send = options.onDelta
      return new Promise(resolve => { finish = resolve })
    })
    const page = await openPage([])
    page.findComponent({ name: 'InputComposer' }).vm.$emit('submit', {
      prompt: '先看小狗追球参考图', mode: 'agent', ratio: '16:9', image: null,
    })
    await flushPromises()
    send('一只小狗站在草地上')
    await flushPromises()
    await vi.waitFor(() => expect(page.get('.agent-reply-content.is-streaming').text()).toBe('一只小狗站在草地上'))
    expect(page.find('.reference-image-card').exists()).toBe(false)
    send('，前方有一颗橙色球')
    await flushPromises()
    await vi.waitFor(() => expect(page.get('.agent-reply-content.is-streaming').text()).toContain('草地上，前方有一颗橙色球'))
    expect(requestReferenceImage).not.toHaveBeenCalled()
    finish({ turnId: 'turn-2', assistantContent: '请确认参考图方案',
      generationPrompt: '小狗向橙色球跑去', imagePrompt: '一只小狗站在草地上，前方有一颗橙色球',
      action: 'prepare_image', executionState: 'idle', executionError: null, task: null })
    await flushPromises()
    expect(page.find('.is-streaming').exists()).toBe(false)
    expect(page.find('.reference-image-card').exists()).toBe(true)
    expect(requestReferenceImage).not.toHaveBeenCalled()
    expect(confirmAgentGeneration).not.toHaveBeenCalled()
  })

  it('离开页面后中止接收，晚到片段和done不能触发新任务', async () => {
    let finishReply!: (reply: ConversationReply) => void
    let signal!: AbortSignal
    let sendDelta!: (text: string) => void
    vi.mocked(requestConversationReply).mockImplementation((_conversationId, _turnId, options) => {
      signal = options.signal
      sendDelta = options.onDelta
      return new Promise(resolve => { finishReply = resolve })
    })
    const page = await openPage([])
    page.findComponent({ name: 'InputComposer' }).vm.$emit('submit', {
      prompt: '生成橘猫玩球视频', mode: 'agent', ratio: '16:9', image: null,
    })
    await flushPromises()
    page.unmount()
    wrapper = undefined
    expect(signal.aborted).toBe(true)
    sendDelta('晚到的片段')
    finishReply({
      turnId: 'turn-2', assistantContent: '任务已提交', generationPrompt: '橘猫玩球',
      action: 'generate_video', executionState: 'submitted', executionError: null,
      task: { taskId: 'late-task', status: 'queued' },
    })
    await flushPromises()
    expect(getVideoTask).not.toHaveBeenCalled()
    expect(createVideoTask).not.toHaveBeenCalled()
    expect(confirmAgentGeneration).not.toHaveBeenCalled()
  })

  it('收到说明限制的done后也不开放生成', async () => {
    vi.mocked(requestConversationReply).mockResolvedValue({
      turnId: 'turn-2', assistantContent: '当前仅支持5秒视频，不能生成30秒。', generationPrompt: null,
      action: 'reply', executionState: 'idle', executionError: null, task: null,
    })
    const page = await openPage([])
    page.findComponent({ name: 'InputComposer' }).vm.$emit('submit', {
      prompt: '生成30秒视频', mode: 'agent', ratio: '16:9', image: null,
    })
    await flushPromises()
    expect(page.text()).toContain('当前仅支持5秒视频')
    expect(generationButtons(page)).toHaveLength(0)
    expect(createVideoTask).not.toHaveBeenCalled()
  })

  it('直接生成的done接收已有任务并播放，不从页面再次创建', async () => {
    vi.mocked(requestConversationReply).mockResolvedValue({
      turnId: 'turn-2', assistantContent: '为你制作猫视频。', generationPrompt: '猫在玩球',
      action: 'generate_video', executionState: 'submitted', executionError: null,
      task: { taskId: 'task-1', status: 'queued' },
    })
    const page = await openPage([])
    page.findComponent({ name: 'InputComposer' }).vm.$emit('submit', {
      prompt: '生成猫视频', mode: 'agent', ratio: '16:9', image: null,
    })
    await flushPromises()
    expect(addConversationTurn).toHaveBeenCalledWith('conversation-1', expect.objectContaining({
      autonomyConsent: undefined,
    }))
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
    expect(generationButtons(page)).toHaveLength(0)
    expect(createVideoTask).not.toHaveBeenCalled()
    expect(confirmAgentGeneration).not.toHaveBeenCalled()
  })

  it('重读已提交的历史只展示任务，不执行确认或创建', async () => {
    await openPage([savedTurn({
      action: 'generate_video', generationPrompt: '猫在玩球', executionState: 'submitted',
      generationTasks: [{ id: 'task-1', status: 'succeeded', ratio: '16:9', duration: 5,
        resolution: '720p', videoUrl: null, errorMessage: null, createdAt: timestamp, asset: { id: 'asset-1' } }],
    })])
    expect(createVideoTask).not.toHaveBeenCalled()
    expect(confirmAgentGeneration).not.toHaveBeenCalled()
    expect(requestConversationReply).not.toHaveBeenCalled()
  })

  it('提交结果不确定时显示原因，刷新也不开放再次付费入口', async () => {
    const page = await openPage([savedTurn({
      action: 'generate_video', generationPrompt: '猫在玩球', executionState: 'unconfirmed',
      executionError: '提交结果不确定，不会自动重试',
    })])
    expect(page.text()).toContain('不会自动重试')
    expect(generationButtons(page)).toHaveLength(0)
    expect(createVideoTask).not.toHaveBeenCalled()
  })

  it('本次生成到达真实终态后请求一次结果说明，不再次创建视频', async () => {
    vi.mocked(requestConversationReply).mockResolvedValue({
      turnId: 'turn-2', assistantContent: '任务已提交', generationPrompt: '猫在玩球',
      action: 'generate_video', executionState: 'submitted', executionError: null,
      task: { taskId: 'task-1', status: 'queued' }, canSummarizeResult: true,
    })
    const page = await openPage([])
    page.findComponent({ name: 'InputComposer' }).vm.$emit('submit', {
      prompt: '生成猫视频', mode: 'agent', ratio: '16:9', image: null,
    })
    await flushPromises()
    expect(requestAgentResult).toHaveBeenCalledExactlyOnceWith('conversation-1', 'turn-2')
    expect(page.text()).toContain('视频已生成，已保存到资产库。')
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
    expect(createVideoTask).not.toHaveBeenCalled()
  })

  it('历史任务完成不隐式调用模型，由用户主动请求说明', async () => {
    const page = await openPage([savedTurn({
      action: 'generate_video', generationPrompt: '猫在玩球', executionState: 'submitted',
      canSummarizeResult: true, resultSummaryState: 'idle',
      generationTasks: [{ id: 'task-1', status: 'running', ratio: '16:9', duration: 5,
        resolution: '720p', videoUrl: null, errorMessage: null, createdAt: timestamp, asset: null }],
    })])
    expect(requestAgentResult).not.toHaveBeenCalled()
    vi.mocked(requestAgentResult).mockResolvedValue({
      turnId: 'turn-1', assistantContent: '任务已提交', generationPrompt: '猫在玩球',
      action: 'generate_video', executionState: 'submitted', executionError: null,
      task: { taskId: 'task-1', status: 'succeeded' },
      resultSummary: '任务真实完成了', resultSummaryState: 'completed', canSummarizeResult: true,
    })
    const button = page.findAll('button').find(item => item.text() === '让 Agent 交付结果（按需核对画面）')!
    await button.trigger('click')
    await flushPromises()
    expect(requestAgentResult).toHaveBeenCalledExactlyOnceWith('conversation-1', 'turn-1')
    expect(page.text()).toContain('任务真实完成了')
  })

  it('总结失败保留视频，不自动重试或变成视频生成失败', async () => {
    vi.mocked(requestConversationReply).mockResolvedValue({
      turnId: 'turn-2', assistantContent: '任务已提交', generationPrompt: '猫在玩球',
      action: 'generate_video', executionState: 'submitted', executionError: null,
      task: { taskId: 'task-1', status: 'queued' }, canSummarizeResult: true,
    })
    vi.mocked(requestAgentResult).mockRejectedValue(new Error('network timeout'))
    const page = await openPage([])
    page.findComponent({ name: 'InputComposer' }).vm.$emit('submit', {
      prompt: '生成猫视频', mode: 'agent', ratio: '16:9', image: null,
    })
    await flushPromises()
    expect(page.text()).toContain('结果说明暂不可用，视频结果已保留')
    expect(page.text()).toContain('视频任务：已完成')
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
    expect(requestAgentResult).toHaveBeenCalledTimes(1)
    expect(createVideoTask).not.toHaveBeenCalled()
  })

  it('刷新只显示已保存说明，不重新调用模型', async () => {
    const page = await openPage([savedTurn({
      canSummarizeResult: true, resultSummary: '已保存的Agent结果说明', resultSummaryState: 'completed',
    })])
    expect(page.text()).toContain('已保存的Agent结果说明')
    expect(requestAgentResult).not.toHaveBeenCalled()
    expect(requestConversationReply).not.toHaveBeenCalled()
  })

  it('返回正在生成的历史时仅恢复任务查询，不重新提交模型或视频', async () => {
    const page = await openPage([savedTurn({
      action: 'generate_video', generationPrompt: '猫在玩球', executionState: 'submitted',
      generationTasks: [{ id: 'task-1', status: 'running', ratio: '16:9', duration: 5,
        resolution: '720p', videoUrl: null, errorMessage: null, createdAt: timestamp, asset: null }],
    })])
    expect(getVideoTask).toHaveBeenCalledExactlyOnceWith('task-1')
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
    expect(createVideoTask).not.toHaveBeenCalled()
    expect(confirmAgentGeneration).not.toHaveBeenCalled()
    expect(requestConversationReply).not.toHaveBeenCalled()
  })
})

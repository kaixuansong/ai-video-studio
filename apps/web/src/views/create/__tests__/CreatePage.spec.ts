import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import {
  addConversationTurn,
  getConversationDetail,
  getConversationList,
  requestConversationReply,
  confirmAgentGeneration,
  requestAgentResult,
  type ConversationReply,
  type ConversationTurn,
} from '@/shared/api/conversations'
import { createVideoTask, getVideoTask } from '@/shared/api/videoTasks'
import { useCreationHistoryStore } from '@/stores/creationHistory'
import CreatePage from '../CreatePage.vue'

vi.mock('@/shared/api/conversations', () => ({
  createConversation: vi.fn(), addConversationTurn: vi.fn(),
  deleteConversationTurn: vi.fn(), requestConversationReply: vi.fn(), confirmAgentGeneration: vi.fn(),
  requestAgentResult: vi.fn(),
  getConversationDetail: vi.fn(), getConversationList: vi.fn(),
}))
vi.mock('@/shared/api/videoTasks', () => ({
  createVideoTask: vi.fn(), getVideoTask: vi.fn(), cancelVideoTask: vi.fn(),
}))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))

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
      InputComposer: { name: 'InputComposer', emits: ['submit'], template: '<div />' },
    } },
  })
  await flushPromises()
  return wrapper
}

function generationButtons(page: VueWrapper) {
  return page.findAll('button').filter(button => button.text().includes('按此描述生成'))
}

beforeEach(() => {
  vi.resetAllMocks()
  setActivePinia(createPinia())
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
})

describe('生成确认入口分流', () => {
  it('刷新读取普通追问：显示回复，不显示生成按钮', async () => {
    const page = await openPage([savedTurn()])
    expect(page.text()).toContain('你想拍摄什么主体？')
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
    expect(page.text()).toContain('正在整理橘猫的画面')
    expect(generationButtons(page)).toHaveLength(0)
    sendDelta('，让它轻轻拨动毛线球')
    await flushPromises()
    expect(page.text()).toContain('正在整理橘猫的画面，让它轻轻拨动毛线球')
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
      generationConsent: 'single_video_5s',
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
    const button = page.findAll('button').find(item => item.text() === '让 Agent 总结结果')!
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

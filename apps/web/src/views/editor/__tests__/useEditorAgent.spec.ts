import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { useEditorAgent } from '../useEditorAgent'
import { requestEditorProposal, requestProjectCreationProposal, summarizeEditorResult, type EditorSnapshot, type EditorAgentReply } from '@/shared/api/editorAgent'

vi.mock('@/shared/api/editorAgent', async original => ({
  ...await original<typeof import('@/shared/api/editorAgent')>(),
  requestEditorProposal: vi.fn<typeof requestEditorProposal>(),
  requestProjectCreationProposal: vi.fn<typeof requestProjectCreationProposal>(),
  summarizeEditorResult: vi.fn<typeof summarizeEditorResult>(),
}))
const wrappers: ReturnType<typeof mount>[] = []
type EditorActions = Parameters<typeof useEditorAgent>[0]
beforeEach(() => {
  vi.mocked(requestEditorProposal).mockReset().mockImplementation(async ({ snapshot }) => ({ snapshot, message: '文案和时间是什么？', proposal: null }))
  vi.mocked(requestProjectCreationProposal).mockReset().mockImplementation(async ({ snapshot }) => ({ snapshot, message: '想改成什么风格？', proposal: null }))
  vi.mocked(summarizeEditorResult).mockReset().mockResolvedValue('已添加，可撤销')
})
afterEach(() => wrappers.splice(0).forEach(wrapper => wrapper.unmount()))

function setup(projectId?: string) {
  const state = ref<EditorSnapshot>({ assetId: 'a', duration: 5, revision: 1, range: { start: 0, end: 5 },
    timeline: { duration: 10, subtitleCount: 0 }, selection: 'video' })
  const clipId = ref('clip-a')
  const insertSubtitle = vi.fn<EditorActions['insertSubtitle']>((input) => {
    state.value.revision++
    state.value.selection = 'subtitle'
    return { ...input, id: 's1', fontSize: 36, color: '#ffffff' }
  })
  const applyProjectWithSubtitle = vi.fn<EditorActions['applyProjectWithSubtitle']>((range, input) => {
    state.value.revision++
    return { status: 'applied', range, duration: range.end - range.start, revision: state.value.revision,
      videoClipCount: 1, subtitleCount: 1, audioClipCount: 0, subtitle: { ...input, id: 'combined-s', fontSize: 36, color: '#ffffff' } }
  })
  let agent!: ReturnType<typeof useEditorAgent>
  wrappers.push(mount(defineComponent({ setup() {
    agent = useEditorAgent({ getRevision: () => state.value.revision, getSelectedClipId: () => clipId.value,
      getSnapshot: () => JSON.parse(JSON.stringify(state.value)) as EditorSnapshot,
      getProjectContext: () => projectId ? { kind: 'project', projectId, revision: state.value.revision } : null,
      isDragging: () => false, stopPreview: vi.fn<EditorActions['stopPreview']>(), previewRange: vi.fn<EditorActions['previewRange']>(),
      applyRange: vi.fn<EditorActions['applyRange']>(), applyProjectRange: vi.fn<EditorActions['applyProjectRange']>(),
      applyProjectWithSubtitle, insertSubtitle, insertSubtitles: vi.fn<EditorActions['insertSubtitles']>(), onGenerationPrepared: vi.fn() })
    return () => null
  } })))
  const ask = async (text: string) => { agent.instruction.value = text; await agent.propose(); await nextTick() }
  return { agent, state, clipId, insertSubtitle, applyProjectWithSubtitle, ask }
}

describe('编辑器指定方案反馈', () => {
  const source = { id: 'old-generation', prompt: '竖屏小狗在草地追球', ratio: '9:16' as const }
  it('引用只准备输入，多轮携带同一来源；新建议刷新卡片而不应用任何本地编辑', async () => {
    const { agent, ask, state, insertSubtitle, applyProjectWithSubtitle } = setup('p1')
    agent.instruction.value = '动作改成慢跑'
    agent.beginGenerationRevision(source)
    expect(agent.instruction.value).toBe('动作改成慢跑')
    expect(requestProjectCreationProposal).not.toHaveBeenCalled()
    await agent.propose()
    expect(vi.mocked(requestProjectCreationProposal).mock.calls[0]![0]).toEqual({
      instruction: '动作改成慢跑', snapshot: { kind: 'project', projectId: 'p1', revision: 1 },
      history: [], sourceGenerationId: source.id, firstFrameAssetId: null,
    })
    expect(agent.generationSource.value).toEqual(source)
    vi.mocked(requestProjectCreationProposal).mockImplementationOnce(async ({ snapshot }) => ({ snapshot, message: '新方案待确认', proposal: {
      kind: 'generate_video', prompt: '动画小狗在草地慢跑追球', ratio: '9:16', generationId: 'new-generation',
      call: { id: 'new-call', type: 'function', function: { name: 'generate_video', arguments: '{}' } },
    } }))
    await ask('改成动画风格')
    expect(vi.mocked(requestProjectCreationProposal).mock.calls[1]![0]).toMatchObject({ sourceGenerationId: source.id,
      history: [{ instruction: '动作改成慢跑', reply: '想改成什么风格？' }] })
    expect(agent.generationSource.value).toBeNull()
    expect(agent.pending.value).toBeNull()
    expect(state.value.revision).toBe(1)
    expect(requestEditorProposal).not.toHaveBeenCalled()
    expect(insertSubtitle).not.toHaveBeenCalled()
    expect(applyProjectWithSubtitle).not.toHaveBeenCalled()
    expect(summarizeEditorResult).not.toHaveBeenCalled()
  })
  it('切换来源取消旧请求并忽略晚到回复；取消引用保留输入，下次回到正常编辑', async () => {
    const { agent, ask } = setup('p1')
    let finish!: (reply: Awaited<ReturnType<typeof requestProjectCreationProposal>>) => void
    vi.mocked(requestProjectCreationProposal).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    agent.beginGenerationRevision(source)
    const waiting = ask('改成动画')
    const [request, signal] = vi.mocked(requestProjectCreationProposal).mock.calls[0]!
    agent.beginGenerationRevision({ ...source, id: 'another-generation' })
    finish({ snapshot: request.snapshot, message: '旧回复', proposal: null })
    await waiting
    expect(signal.aborted).toBe(true)
    expect(agent.message.value).toBe('')
    expect(agent.generationSource.value!.id).toBe('another-generation')
    expect(agent.instruction.value).toBe('改成动画')
    agent.reset()
    expect(agent.instruction.value).toBe('改成动画')
    await ask('只保留第1到4秒')
    expect(requestEditorProposal).toHaveBeenCalledTimes(1)
    expect(vi.mocked(requestEditorProposal).mock.calls[0]![0].sourceGenerationId).toBeUndefined()
  })
})

describe('编辑器首帧输入', () => {
  it('换图保留文字与来源但取消旧澄清/请求；上传未就绪不提交，移除图显式null', async () => {
    const { agent, ask, state } = setup('p1')
    agent.beginGenerationRevision({ id: 'old', prompt: '小狗追球', ratio: '16:9', firstFrameAssetId: 'image-a' })
    expect(agent.firstFrameAssetId.value).toBe('image-a')
    agent.instruction.value = '改成慢跑'
    agent.isFirstFrameBlocked.value = true
    await agent.propose()
    expect(requestProjectCreationProposal).not.toHaveBeenCalled()
    agent.isFirstFrameBlocked.value = false
    await agent.propose()
    expect(agent.clarifications.value).toHaveLength(1)
    agent.instruction.value = '新图中的小狗继续追球'
    agent.setFirstFrame('image-b')
    expect(agent.clarifications.value).toHaveLength(0)
    expect(agent.generationSource.value!.id).toBe('old')
    expect(agent.instruction.value).toBe('新图中的小狗继续追球')
    await agent.propose()
    expect(requestProjectCreationProposal).toHaveBeenLastCalledWith(expect.objectContaining({ firstFrameAssetId: 'image-b', history: [] }), expect.any(AbortSignal))
    agent.setFirstFrame(null)
    await ask('不要参考图，文字生成')
    expect(requestProjectCreationProposal).toHaveBeenLastCalledWith(expect.objectContaining({ firstFrameAssetId: null, sourceGenerationId: 'old' }), expect.any(AbortSignal))
    expect(state.value.revision).toBe(1)
  })
})

describe('编辑器有限多轮澄清', () => {
  function proposeCombined() {
    vi.mocked(requestEditorProposal).mockImplementationOnce(async ({ snapshot }) => ({ snapshot, message: '两步等待确认', proposal: {
      kind: 'trim_project_with_subtitle', range: { start: 1, end: 8 }, subtitle: { text: '出发', start: 0, end: 2 },
      call: { id: 'combo', type: 'function', function: { name: 'trim_project_with_subtitle', arguments: '{}' } },
    } }))
  }
  it('组合确认才执行，连点只消费一次并回传整体真实结果，说明失败不重做', async () => {
    const { agent, ask, state, applyProjectWithSubtitle, insertSubtitle } = setup()
    proposeCombined(); await ask('保留1～8秒，再在新成片0～2秒加出发')
    expect(applyProjectWithSubtitle).not.toHaveBeenCalled()
    vi.mocked(summarizeEditorResult).mockRejectedValueOnce(new Error('网络失败'))
    await agent.apply(); await agent.apply()
    expect(applyProjectWithSubtitle).toHaveBeenCalledExactlyOnceWith({ start: 1, end: 8 }, { text: '出发', start: 0, end: 2 })
    expect(insertSubtitle).not.toHaveBeenCalled(); expect(state.value.revision).toBe(2)
    expect(summarizeEditorResult).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ subtitle: expect.objectContaining({ id: 'combined-s' }), subtitleCount: 1, revision: 2 }) }), expect.any(AbortSignal))
    expect(agent.summaryError.value).toContain('组合编辑已应用')
    expect(agent.pending.value!.status).toBe('applied')
  })
  it('裁后实际校验失败不消费提议、不上报成功，旧版本也不能执行组合', async () => {
    const { agent, ask, state, applyProjectWithSubtitle } = setup()
    proposeCombined(); await ask('组合修改')
    applyProjectWithSubtitle.mockReturnValueOnce(null)
    await agent.apply()
    expect(agent.error.value).toContain('组合修改未应用')
    expect(agent.pending.value!.status).toBe('pending'); expect(state.value.revision).toBe(1)
    expect(summarizeEditorResult).not.toHaveBeenCalled()
    state.value.revision++; await nextTick(); await agent.apply()
    expect(applyProjectWithSubtitle).toHaveBeenCalledTimes(1)
  })
  it('首轮不带历史；补充带上完整问答和最新快照，不提前修改工程', async () => {
    const { agent, ask, insertSubtitle } = setup()
    await ask('帮我加一条字幕')
    expect(vi.mocked(requestEditorProposal).mock.calls[0]![0].history).toEqual([])
    expect(agent.instruction.value).toBe('')
    await ask('第1到3秒，写今天很开心')
    expect(vi.mocked(requestEditorProposal).mock.calls[1]![0]).toMatchObject({
      instruction: '第1到3秒，写今天很开心', snapshot: { revision: 1 },
      history: [{ instruction: '帮我加一条字幕', reply: '文案和时间是什么？' }],
    })
    expect(insertSubtitle).not.toHaveBeenCalled()
    expect(agent.clarifications.value).toHaveLength(2)
  })

  it('参数补全仍需确认；回执携带澄清上下文；下一动作不重放上个工具', async () => {
    const { agent, ask, insertSubtitle } = setup()
    await ask('帮我加一条字幕')
    vi.mocked(requestEditorProposal).mockImplementationOnce(async ({ snapshot }) => ({ snapshot, message: '等待确认', proposal: {
      kind: 'add_subtitle', subtitle: { text: '今天很开心', start: 1, end: 3 },
      call: { id: 'call-s', type: 'function', function: { name: 'add_subtitle', arguments: '{}' } },
    } }))
    await ask('第1到3秒，写今天很开心')
    expect(insertSubtitle).not.toHaveBeenCalled()
    expect(agent.clarifications.value).toEqual([])
    await agent.apply()
    await nextTick()
    await agent.apply()
    expect(insertSubtitle).toHaveBeenCalledTimes(1)
    expect(summarizeEditorResult).toHaveBeenCalledWith(expect.objectContaining({
      history: [{ instruction: '帮我加一条字幕', reply: '文案和时间是什么？' }],
      call: expect.objectContaining({ id: 'call-s' }), result: expect.objectContaining({ revision: 2 }),
    }), expect.any(AbortSignal))
    expect(agent.summary.value).toBe('已添加，可撤销')
    await ask('另一件事')
    expect(vi.mocked(requestEditorProposal).mock.calls[2]![0].history).toEqual([])
  })

  it.each(['revision', 'clip', 'selection'] as const)('%s变化清理澄清，下轮从新目标开始', async change => {
    const { agent, ask, state, clipId } = setup()
    await ask('帮我加字幕')
    if (change === 'revision') state.value.revision++
    if (change === 'clip') clipId.value = 'clip-b'
    if (change === 'selection') state.value.selection = 'audio'
    await nextTick()
    expect(agent.clarifications.value).toEqual([])
    await ask('保留成片1到3秒')
    expect(vi.mocked(requestEditorProposal).mock.calls[1]![0].history).toEqual([])
  })

  it('请求失败保留上一轮；重试不重复追加失败消息', async () => {
    const { agent, ask } = setup()
    await ask('加字幕')
    vi.mocked(requestEditorProposal).mockRejectedValueOnce(new Error('网络失败'))
    await ask('1到3秒')
    expect(agent.error.value).toBe('网络失败')
    expect(agent.clarifications.value).toHaveLength(1)
    await ask('1到3秒')
    expect(vi.mocked(requestEditorProposal).mock.calls[2]![0].history).toHaveLength(1)
  })

  it('4轮后停下，手动重新开始清空上下文，不无界堆积或丢掉最初需求', async () => {
    const { agent, ask } = setup()
    for (let i = 0; i < 4; i++) await ask(`补充${i}`)
    expect(agent.clarificationLimitReached.value).toBe(true)
    await ask('超过限制')
    expect(requestEditorProposal).toHaveBeenCalledTimes(4)
    agent.reset()
    await ask('重新开始')
    expect(vi.mocked(requestEditorProposal).mock.calls[4]![0].history).toEqual([])
  })

  it('等待期间编辑后晚到的普通回复不成为新澄清', async () => {
    const { agent, ask, state } = setup()
    let finish!: (reply: EditorAgentReply) => void
    vi.mocked(requestEditorProposal).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const waiting = ask('加字幕')
    const captured = structuredClone(vi.mocked(requestEditorProposal).mock.calls[0]![0].snapshot)
    state.value.revision++
    finish({ snapshot: captured, message: '写什么？', proposal: null })
    await waiting
    expect(agent.clarifications.value).toEqual([])
    expect(agent.error.value).toContain('内容已变化')
  })

  it('重新开始取消等待，晚到回复不能复活旧问答；等待时新输入不被清空', async () => {
    const { agent, ask } = setup()
    let finish!: (reply: EditorAgentReply) => void
    vi.mocked(requestEditorProposal).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const waiting = ask('加字幕')
    const input = vi.mocked(requestEditorProposal).mock.calls[0]![0]
    const signal = vi.mocked(requestEditorProposal).mock.calls[0]![1]
    agent.reset()
    finish({ snapshot: input.snapshot, message: '写什么？', proposal: null })
    await waiting
    expect(signal.aborted).toBe(true)
    expect(agent.clarifications.value).toEqual([])
    const next = ask('新需求')
    agent.instruction.value = '正在写的补充'
    await next
    expect(agent.instruction.value).toBe('正在写的补充')
  })
})

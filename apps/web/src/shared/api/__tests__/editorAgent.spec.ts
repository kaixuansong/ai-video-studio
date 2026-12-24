import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestEditorProposal, requestProjectCreationProposal, summarizeEditorResult, type EditorRequest } from '../editorAgent'

const input: EditorRequest = {
  instruction: '保留第1到第4秒',
  snapshot: {
    taskId: 'task-1',
    assetId: 'asset-1',
    duration: 5,
    revision: 1,
    range: { start: 0, end: 5 },
    timeline: { duration: 5, subtitleCount: 0 },
    selection: 'video',
  },
}
function reply() {
  return {
    snapshot: structuredClone(input.snapshot),
    message: '等待用户确认',
    proposal: {
      kind: 'trim_video' as const,
      range: { start: 1, end: 4 },
      call: {
        id: 'call-trim-1',
        type: 'function' as const,
        function: {
          name: 'trim_video' as const,
          arguments: JSON.stringify({ start: 1, end: 4, message: '建议保留1到4秒' }),
        },
      },
    },
  }
}
const fetchMock = vi.fn<typeof fetch>()
beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

describe('空项目创作接口', () => {
  it('只携带项目事实，拒绝其他项目、额外假素材或裁剪回包', async () => {
    const request = { instruction: '生成小狗视频', snapshot: { kind: 'project' as const, projectId: 'p1', revision: 0 }, history: [] }
    const data = { snapshot: request.snapshot, message: '等待确认', proposal: {
      kind: 'generate_video', generationId: 'g1', prompt: '小狗追球', ratio: '16:9',
      call: { id: 'call-g1', type: 'function', function: { name: 'generate_video', arguments: JSON.stringify({ prompt: '小狗追球', ratio: '16:9', message: '等待确认' }) } },
    } }
    fetchMock.mockResolvedValueOnce(Response.json(data))
    expect((await requestProjectCreationProposal(request, new AbortController().signal)).proposal?.generationId).toBe('g1')
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toEqual(request)
    fetchMock.mockResolvedValueOnce(Response.json({ ...data, snapshot: { ...request.snapshot, projectId: 'other' } }))
    await expect(requestProjectCreationProposal(request, new AbortController().signal)).rejects.toThrow('项目不一致')
    fetchMock.mockResolvedValueOnce(Response.json({ ...data, proposal: reply().proposal }))
    await expect(requestProjectCreationProposal(request, new AbortController().signal)).rejects.toThrow()
    fetchMock.mockResolvedValueOnce(Response.json({ ...data, snapshot: { ...request.snapshot, assetId: 'fake' } }))
    await expect(requestProjectCreationProposal(request, new AbortController().signal)).rejects.toThrow()
  })
})

describe('编辑器Agent接口边界', () => {
  it('画面配文必须有观察，源时间按所选片段位置映射，整组拒绝错位或超容量', async () => {
    const snapshot = { ...input.snapshot, duration: 12, range: { start: 5, end: 10 }, timeline: { duration: 20, subtitleCount: 0, clipStart: 8 } }
    const body = { snapshot, message: '等待确认配文', observation: { assetId: snapshot.assetId, range: snapshot.range, content: '第6秒追球' },
      proposal: { kind: 'add_video_captions', subtitles: [{ text: '冲呀', start: 9, end: 10 }],
        call: { id: 'captions', type: 'function', function: { name: 'add_video_captions', arguments: JSON.stringify({ message: '等待确认', subtitles: [{ text: '冲呀', start: 6, end: 7 }] }) } } } }
    fetchMock.mockResolvedValueOnce(Response.json(body))
    expect((await requestEditorProposal({ ...input, snapshot }, new AbortController().signal)).proposal).toMatchObject({ subtitles: [{ start: 9, end: 10 }] })
    for (const invalid of [
      { ...body, observation: undefined },
      { ...body, proposal: { ...body.proposal, subtitles: [{ text: '冲呀', start: 6, end: 7 }] } },
      { ...body, snapshot: { ...snapshot, timeline: { ...snapshot.timeline, subtitleCount: 100 } } },
    ]) {
      fetchMock.mockResolvedValueOnce(Response.json(invalid))
      await expect(requestEditorProposal({ ...input, snapshot: invalid.snapshot }, new AbortController().signal)).rejects.toThrow()
    }
  })
  it('按内容裁剪的观察必须绑定当前素材和已保留范围，不能借观察扩大范围', async () => {
    const body = { ...reply(), observation: { assetId: input.snapshot.assetId, range: { ...input.snapshot.range }, content: '小狗追球' } };
    fetchMock.mockResolvedValueOnce(Response.json(body));
    expect((await requestEditorProposal(input, new AbortController().signal)).observation?.content).toBe('小狗追球');
    fetchMock.mockResolvedValueOnce(Response.json({ ...body, observation: { ...body.observation, assetId: 'other-asset' } }));
    await expect(requestEditorProposal(input, new AbortController().signal)).rejects.toThrow('所选片段不一致');
    fetchMock.mockResolvedValueOnce(Response.json(body));
    const cropped = { ...input, snapshot: { ...input.snapshot, range: { start: 2, end: 5 } } };
    await expect(requestEditorProposal(cropped, new AbortController().signal)).rejects.toThrow();
  })
  const combined = () => ({ snapshot: { ...structuredClone(input.snapshot), timeline: { duration: 10, subtitleCount: 100 } }, message: '组合等待确认', proposal: {
    kind: 'trim_project_with_subtitle', range: { start: 1, end: 8 }, subtitle: { text: '出发', start: 0, end: 2 },
    call: { id: 'combo', type: 'function', function: { name: 'trim_project_with_subtitle', arguments: JSON.stringify({ start: 1, end: 8, subtitle: { text: '出发', start: 0, end: 2 }, message: '等待确认' }) } },
  } })
  it('固定组合允许跨素材成片裁剪，字幕按裁后时间；原100条不提前拒绝', async () => {
    const reply = combined(); fetchMock.mockResolvedValueOnce(Response.json(reply))
    const result = await requestEditorProposal({ ...input, snapshot: reply.snapshot }, new AbortController().signal)
    expect(result.proposal).toMatchObject({ kind: 'trim_project_with_subtitle', range: { start: 1, end: 8 }, subtitle: { start: 0, end: 2 } })
  })
  it.each(['range', 'text', 'time', 'name', 'arguments'])('组合%s不一致或越界时阻断，不交付未校验提议', async kind => {
    const reply = combined()
    if (kind === 'range') reply.proposal.range.start = 2
    if (kind === 'text') reply.proposal.subtitle.text = '另一个文案'
    if (kind === 'time') reply.proposal.subtitle.end = 8
    if (kind === 'name') reply.proposal.call.function.name = 'trim_project'
    if (kind === 'arguments') reply.proposal.call.function.arguments = JSON.stringify({ start: 1, end: 8, subtitle: { text: '出发', start: 0, end: 2, fontSize: 72 }, message: '等待确认' })
    fetchMock.mockResolvedValueOnce(Response.json(reply))
    await expect(requestEditorProposal({ ...input, snapshot: reply.snapshot }, new AbortController().signal)).rejects.toThrow()
  })
  it('问答历史随本轮请求传给BFF，不在前端拼成工具或执行', async () => {
    const request = { ...input, history: [{ instruction: '加字幕', reply: '文案和时间？' }] }
    fetchMock.mockResolvedValueOnce(Response.json({ snapshot: input.snapshot, message: '请补充', proposal: null }))
    await requestEditorProposal(request, new AbortController().signal)
    expect(JSON.parse(vi.mocked(fetchMock).mock.calls[0]![1]!.body as string)).toEqual(request)
  })
  it('发送当前快照、真实用户输入和AbortSignal，只接收已校验的裁剪建议', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(reply()))
    const signal = new AbortController().signal
    expect((await requestEditorProposal(input, signal)).proposal).toMatchObject({ kind: 'trim_video', range: { start: 1, end: 4 } })
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
      '/api/editor-agent/proposal',
      expect.objectContaining({
        method: 'POST',
        signal,
        body: JSON.stringify(input),
      }),
    )
  })

  it('返回其他素材/版本的建议时拒绝', async () => {
    const data = reply()
    data.snapshot.revision++
    fetchMock.mockResolvedValueOnce(Response.json(data))
    await expect(requestEditorProposal(input, new AbortController().signal)).rejects.toThrow(
      '快照不一致',
    )
  })

  it('工具参数与展示区间不一致时拒绝', async () => {
    const data = reply()
    data.proposal.range.start = 2
    fetchMock.mockResolvedValueOnce(Response.json(data))
    await expect(requestEditorProposal(input, new AbortController().signal)).rejects.toThrow(
      '区间无效',
    )
  })

  it('工具名不是trim_video时拒绝，不执行任意工具', async () => {
    const data = reply()
    fetchMock.mockResolvedValueOnce(
      Response.json({
        ...data,
        proposal: {
          ...data.proposal,
          call: {
            ...data.proposal.call,
            function: { ...data.proposal.call.function, name: 'generate_video' },
          },
        },
      }),
    )
    await expect(requestEditorProposal(input, new AbortController().signal)).rejects.toThrow(/模型编辑区间无效或工具参数不一致/)
  })

  it('普通澄清允许proposal为空，不伪造参数', async () => {
    fetchMock.mockResolvedValueOnce(
      Response.json({ snapshot: input.snapshot, message: '希望保留哪一段？', proposal: null }),
    )
    expect((await requestEditorProposal(input, new AbortController().signal)).proposal).toBeNull()
  })

  it('结果说明失败保留明确错误，不把HTTP失败当成成功文本', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ message: '文本模型超时' }, { status: 502 }))
    await expect(
      summarizeEditorResult(
        {
          ...input,
          call: reply().proposal.call,
          result: { status: 'applied', range: { start: 1, end: 4 }, revision: 2 },
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow('文本模型超时')
  })
})

describe('成片裁剪HTTP入口', () => {
  const projectInput = (): EditorRequest => ({ ...structuredClone(input), instruction: '保留成片1到9秒',
    snapshot: { ...structuredClone(input.snapshot), timeline: { duration: 10.08, subtitleCount: 0 } } })
  const projectReply = () => ({ snapshot: projectInput().snapshot, message: '等待确认', proposal: {
    kind: 'trim_project', range: { start: 1, end: 9 },
    call: { id: 'call-project', type: 'function', function: { name: 'trim_project',
      arguments: JSON.stringify({ start: 1, end: 9, message: '等待确认' }) } },
  } })
  it('按成片而非素材时长校验', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(projectReply()))
    expect((await requestEditorProposal(projectInput(), new AbortController().signal)).proposal).toMatchObject({ kind: 'trim_project', range: { start: 1, end: 9 } })
  })
  it.each(['name', 'arguments', 'range', 'overflow'])('拒绝工具种类、参数或范围错误：%s', async field => {
    const data = projectReply()
    if (field === 'name') data.proposal.call.function.name = 'trim_video'
    if (field === 'arguments') data.proposal.call.function.arguments = JSON.stringify({ start: 1, end: 8, message: '不一致' })
    if (field === 'range') data.proposal.range.start = 2
    if (field === 'overflow') { data.proposal.range.end = 11; data.proposal.call.function.arguments = JSON.stringify({ start: 1, end: 11, message: '越界' }) }
    fetchMock.mockResolvedValueOnce(Response.json(data))
    await expect(requestEditorProposal(projectInput(), new AbortController().signal)).rejects.toThrow('区间无效')
  })
  it('选中音频且字幕满100条不阻断成片裁剪', async () => {
    const request = projectInput(); request.snapshot.selection = 'audio'; request.snapshot.timeline.subtitleCount = 100
    const data = projectReply(); data.snapshot = request.snapshot
    fetchMock.mockResolvedValueOnce(Response.json(data))
    expect((await requestEditorProposal(request, new AbortController().signal)).proposal?.kind).toBe('trim_project')
  })
})

describe('新增字幕的HTTP入口', () => {
  const subtitleInput = (): EditorRequest => ({ instruction: '在成片8到10秒加字幕：今天也要开心',
    snapshot: { ...input.snapshot, timeline: { duration: 12, subtitleCount: 0 } } })
  const subtitleReply = () => ({ snapshot: subtitleInput().snapshot, message: '等待确认', proposal: {
    kind: 'add_subtitle', subtitle: { text: '今天也要开心', start: 8, end: 10 },
    call: { id: 'call-subtitle', type: 'function', function: { name: 'add_subtitle',
      arguments: JSON.stringify({ text: '今天也要开心', start: 8, end: 10, message: '等待确认' }) } },
  } })

  it('按成片而非素材时长校验，返回受控字幕建议', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(subtitleReply()))
    expect((await requestEditorProposal(subtitleInput(), new AbortController().signal)).proposal).toMatchObject({
      kind: 'add_subtitle', subtitle: { text: '今天也要开心', start: 8, end: 10 },
    })
  })
  it.each(['text', 'start', 'end', 'name', 'kind'])('显示内容/工具参数不一致拒绝：%s', async field => {
    const data = subtitleReply()
    if (field === 'name') data.proposal.call.function.name = 'trim_video'
    else if (field === 'kind') data.proposal.kind = 'trim_video'
    else Object.assign(data.proposal.subtitle, { [field]: field === 'text' ? '另一句话' : 9 })
    fetchMock.mockResolvedValueOnce(Response.json(data))
    await expect(requestEditorProposal(subtitleInput(), new AbortController().signal)).rejects.toThrow(field === 'kind' ? /range/ : /模型编辑区间无效/)
  })
  it.each([
    { text: '', start: 8, end: 10 }, { text: '字'.repeat(201), start: 8, end: 10 },
    { text: '今天也要开心', start: -1, end: 10 }, { text: '今天也要开心', start: 8, end: 13 },
  ])('拒绝非法字幕文案与时间%j', async subtitle => {
    const data = subtitleReply(); data.proposal.subtitle = subtitle
    data.proposal.call.function.arguments = JSON.stringify({ ...subtitle, message: '等待确认' })
    fetchMock.mockResolvedValueOnce(Response.json(data))
    await expect(requestEditorProposal(subtitleInput(), new AbortController().signal)).rejects.toThrow(/Too small|Too big|区间无效/)
  })
  it.each(['selection', 'subtitleCount', 'duration'])('选择或成片事实变化时拒绝旧回包：%s', async field => {
    const data = subtitleReply()
    if (field === 'selection') data.snapshot.selection = 'subtitle'
    else data.snapshot.timeline[field as 'duration' | 'subtitleCount']++
    fetchMock.mockResolvedValueOnce(Response.json(data))
    await expect(requestEditorProposal(subtitleInput(), new AbortController().signal)).rejects.toThrow('快照不一致')
  })
  it('满100条时不能把模型回复作为可添加建议', async () => {
    const request = subtitleInput(); request.snapshot.timeline.subtitleCount = 100
    const data = subtitleReply(); data.snapshot = request.snapshot
    fetchMock.mockResolvedValueOnce(Response.json(data))
    await expect(requestEditorProposal(request, new AbortController().signal)).rejects.toThrow('区间无效')
  })
})

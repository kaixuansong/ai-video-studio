import { afterEach, describe, expect, it, vi } from 'vitest'
import { requestConversationReply, requestReferenceImage, addConversationTurn, getConversationDetail } from '../conversations'

// 使用真实的前端SSE解析函数，只替换网络。让测试控制何时发送、何时结束。
function replyStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const response = new Response(new ReadableStream<Uint8Array>({
    start(value) { controller = value },
  }), { headers: { 'Content-Type': 'text/event-stream' } })
  return {
    response,
    event(name: string, data: Record<string, unknown>) {
      const bytes = new TextEncoder().encode(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
      // 有意拆开中文UTF-8字节和事件边界，不能按一次网络read当作一个事件。
      for (let i = 0; i < bytes.length; i += 2) controller.enqueue(bytes.slice(i, i + 2))
    },
    close() { controller.close() },
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('引用视频方案的API边界', () => {
  const reference = { sourceTaskId: 'task-a', sourceTurnId: 'turn-a', prompt: '原视频生成描述', ratio: '16:9', firstFrameAssetId: null }
  it('只提交来源ID，接收后端的快照；历史读取恢复快照，不执行模型', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'continued', videoReference: reference })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'c', turns: [{ id: 'continued', videoReference: reference }] })))
    vi.stubGlobal('fetch', fetchMock)
    const input = { prompt: '镜头近一些', mode: 'agent' as const, ratio: '16:9' as const, sourceTaskId: 'task-a', firstFrameAssetId: null }
    expect((await addConversationTurn('c', input)).videoReference).toEqual(reference)
    expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toEqual(input)
    expect((await getConversationDetail('c')).turns[0]!.videoReference).toEqual(reference)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
  it('来源快照格式不合法时不交给页面使用', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ turns: [{ id: 't', videoReference: { ...reference, prompt: null } }] }))))
    await expect(getConversationDetail('c')).rejects.toThrow()
  })
})

describe('独立图片执行与只读入口', () => {
  it.each(['GET', 'POST'] as const)('%s保持显式方法，只返回本轮图片资产引用', async method => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ turnId: 't', status: 'succeeded', assetId: 'a', errorMessage: null })));
    vi.stubGlobal('fetch', fetchMock);
    expect(await requestReferenceImage('c', 't', method)).toMatchObject({ assetId: 'a' });
    expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/conversations/c/turns/t/image', { method, signal: undefined });
  });
  it('拒绝其他轮次和无资产的成功响应', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ turnId: 'foreign', status: 'succeeded', assetId: 'a', errorMessage: null })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ turnId: 't', status: 'succeeded', assetId: null, errorMessage: null })));
    vi.stubGlobal('fetch', fetchMock);
    await expect(requestReferenceImage('c', 't', 'GET')).rejects.toThrow('不属于当前轮次');
    await expect(requestReferenceImage('c', 't', 'GET')).rejects.toThrow('缺少资产');
  });
})

describe('Agent回复的真实SSE解析', () => {
  it('done抵达前就把完整事件内的正文逐段交给页面', async () => {
    const stream = replyStream()
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(stream.response))
    const onDelta = vi.fn<(text: string) => void>()
    const reply = requestConversationReply('conversation-1', 'turn-1', {
      signal: new AbortController().signal, onDelta,
    })
    let completed = false
    void reply.then(() => { completed = true })
    stream.event('delta', { turnId: 'turn-1', text: '一只橘猫' })
    await vi.waitFor(() => expect(onDelta).toHaveBeenCalledExactlyOnceWith('一只橘猫'))
    expect(completed).toBe(false)
    stream.event('delta', { turnId: 'turn-1', text: '在玩球' })
    await vi.waitFor(() => expect(onDelta.mock.calls).toEqual([['一只橘猫'], ['在玩球']]))
    expect(completed).toBe(false)

    stream.event('done', {
      turnId: 'turn-1', assistantContent: '一只橘猫在玩球', generationPrompt: null,
      action: 'reply', executionState: 'idle', executionError: null, task: null,
    })
    stream.close()
    expect((await reply).assistantContent).toBe('一只橘猫在玩球')
    expect(onDelta).toHaveBeenCalledTimes(2)
  })

  it('收到过delta但没有done，仍应报错，不能把连接结束当成成功', async () => {
    const stream = replyStream()
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(stream.response))
    const onDelta = vi.fn<(text: string) => void>()
    const reply = requestConversationReply('conversation-1', 'turn-1', {
      signal: new AbortController().signal, onDelta,
    })
    // 在等待delta前就接住预期拒绝，避免测试自身制造未处理的Promise。
    const result = reply.catch((error: Error) => error)
    stream.event('delta', { turnId: 'turn-1', text: '未完成的正文' })
    await vi.waitFor(() => expect(onDelta).toHaveBeenCalledWith('未完成的正文'))
    stream.close()
    expect(await result).toMatchObject({ message: expect.stringContaining('未收到回复完成确认') })
  })

  it('其他轮次的delta不能写入当前页面', async () => {
    const stream = replyStream()
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(stream.response))
    const onDelta = vi.fn<(text: string) => void>()
    const reply = requestConversationReply('conversation-1', 'turn-1', {
      signal: new AbortController().signal, onDelta,
    })
    stream.event('delta', { turnId: 'other-turn', text: '不属于本轮' })
    stream.close()
    await expect(reply).rejects.toThrow('轮次不正确')
    expect(onDelta).not.toHaveBeenCalled()
  })
})

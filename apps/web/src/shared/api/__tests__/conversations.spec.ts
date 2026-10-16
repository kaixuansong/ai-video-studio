import { afterEach, describe, expect, it, vi } from 'vitest'
import { requestConversationReply } from '../conversations'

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

describe('Agent回复的真实SSE解析', () => {
  it('done抵达前就把完整事件内的正文逐段交给页面', async () => {
    const stream = replyStream()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(stream.response))
    const onDelta = vi.fn()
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
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(stream.response))
    const onDelta = vi.fn()
    const rejection = expect(requestConversationReply('conversation-1', 'turn-1', {
      signal: new AbortController().signal, onDelta,
    })).rejects.toThrow('未收到回复完成确认')
    stream.event('delta', { turnId: 'turn-1', text: '未完成的正文' })
    await vi.waitFor(() => expect(onDelta).toHaveBeenCalledWith('未完成的正文'))
    stream.close()
    await rejection
  })

  it('其他轮次的delta不能写入当前页面', async () => {
    const stream = replyStream()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(stream.response))
    const onDelta = vi.fn()
    const rejection = expect(requestConversationReply('conversation-1', 'turn-1', {
      signal: new AbortController().signal, onDelta,
    })).rejects.toThrow('轮次不正确')
    stream.event('delta', { turnId: 'other-turn', text: '不属于本轮' })
    stream.close()
    await rejection
    expect(onDelta).not.toHaveBeenCalled()
  })
})

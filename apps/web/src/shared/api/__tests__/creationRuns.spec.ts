import { afterEach, expect, it, vi } from 'vitest'
import { observeCreationRunText } from '../creationRuns'

afterEach(() => vi.unstubAllGlobals())

it('自主文字流按UTF8/SSE分块解析，前缀和新增片段分别交给页面，只发GET', async () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start(value) { controller = value } })
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }))
  vi.stubGlobal('fetch', fetchMock)
  const onEvent = vi.fn(); const signal = new AbortController().signal
  const pending = observeCreationRunText('c', 't', { signal, onEvent })
  const data = ': keepalive\n\nevent: text\ndata: ' + JSON.stringify({ type: 'draft', turnId: 't', phase: 'planning', text: '小狗' }) + '\n\n' +
    'event: text\ndata: ' + JSON.stringify({ type: 'delta', turnId: 't', phase: 'planning', text: '追球' }) + '\n\n'
  const bytes = new TextEncoder().encode(data)
  for (let index = 0; index < bytes.length; index += 7) controller.enqueue(bytes.slice(index, index + 7))
  await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(2))
  expect(onEvent.mock.calls.map(([event]) => event.text)).toEqual(['小狗', '追球'])
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/conversations/c/turns/t/run/events', { headers: { Accept: 'text/event-stream' }, signal })
  const closed = expect(pending).rejects.toThrow('连接已结束'); controller.close(); await closed
})

it('其他轮次事件被拒绝，不交给页面也不重连或生成', async () => {
  const bytes = new TextEncoder().encode('event: text\ndata: ' + JSON.stringify({ type: 'delta', turnId: 'other', phase: 'summary', text: '错误轮次' }) + '\n\n')
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } }),
    { headers: { 'Content-Type': 'text/event-stream' } }))
  vi.stubGlobal('fetch', fetchMock)
  const onEvent = vi.fn()
  await expect(observeCreationRunText('c', 't', { signal: new AbortController().signal, onEvent })).rejects.toThrow('轮次不匹配')
  expect(onEvent).not.toHaveBeenCalled(); expect(fetchMock).toHaveBeenCalledTimes(1)
})

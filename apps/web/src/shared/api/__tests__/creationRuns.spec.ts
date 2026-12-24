import { afterEach, expect, it, vi } from 'vitest'
import { creationRunSchema, observeCreationRunText } from '../creationRuns'
import { setUnauthorizedHandler } from '../auth'

it('兼容历史预算并校验新规格范围', () => {
  const sample = { turnId: 't', status: 'queued', decisionCount: 0, stopRequested: false, message: null,
    createdAt: '2026-12-03T00:00:00Z', updatedAt: '2026-12-03T00:00:00Z', steps: [],
    policy: { maxImages: 1, maxVideos: 1, maxDecisions: 4, duration: 4 } };
  expect(creationRunSchema.parse(sample).policy.duration).toBe(4);
  expect(creationRunSchema.parse({ ...sample, policy: { ...sample.policy, duration: 5 } }).policy.duration).toBe(5);
  expect(creationRunSchema.parse({ ...sample, policy: { ...sample.policy, duration: 15, resolution: '720p' } }).policy.resolution).toBe('720p');
  for (const duration of [3, 4.5, 16]) {
    expect(creationRunSchema.safeParse({ ...sample, policy: { ...sample.policy, duration } }).success).toBe(false);
  }
});

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

it('自主文字流按UTF8/SSE分块解析，前缀和新增片段分别交给页面，只发GET', async () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start(value) { controller = value } })
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }))
  vi.stubGlobal('fetch', fetchMock)
  const onEvent = vi.fn(); const connection = new AbortController(); const signal = connection.signal
  const pending = observeCreationRunText('c', 't', { signal, onEvent })
  const data = ': keepalive\n\nid: 500-0\nevent: text\ndata: ' + JSON.stringify({ id: '500-0', type: 'snapshot', turnId: 't', draft: { phase: 'planning', text: '小狗' } }) + '\n\n' +
    'id: 501-0\nevent: text\ndata: ' + JSON.stringify({ id: '501-0', type: 'delta', turnId: 't', phase: 'planning', text: '追球' }) + '\n\n'
  const bytes = new TextEncoder().encode(data)
  for (let index = 0; index < bytes.length; index += 7) controller.enqueue(bytes.slice(index, index + 7))
  await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(2))
  expect(onEvent.mock.calls.map(([event]) => event.type === 'snapshot' ? event.draft.text : event.text)).toEqual(['小狗', '追球'])
  expect(fetchMock).toHaveBeenCalledExactlyOnceWith('/api/conversations/c/turns/t/run/events', { headers: { Accept: 'text/event-stream' }, signal })
  connection.abort(); await pending
})

it('其他轮次事件被拒绝，不交给页面也不重连或生成', async () => {
  const bytes = new TextEncoder().encode('id: 1-0\nevent: text\ndata: ' + JSON.stringify({ id: '1-0', type: 'delta', turnId: 'other', phase: 'summary', text: '错误轮次' }) + '\n\n')
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close() } }),
    { headers: { 'Content-Type': 'text/event-stream' } }))
  vi.stubGlobal('fetch', fetchMock)
  const onEvent = vi.fn(); const connection = new AbortController()
  await observeCreationRunText('c', 't', { signal: connection.signal, onEvent, onConnectionError: () => connection.abort() })
  expect(onEvent).not.toHaveBeenCalled(); expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('当前页断流带Last-Event-ID重连，重复事件不再应用，离页取消退避等待', async () => {
  vi.useFakeTimers()
  let first!: ReadableStreamDefaultController<Uint8Array>
  const connection = new AbortController()
  const frame = (id: string, text: string) => `id: ${id}\nevent: text\ndata: ${JSON.stringify({ id, type: 'delta', turnId: 't', phase: 'planning', text })}\n\n`
  const response = (stream: ReadableStream<Uint8Array>) => new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } })
  const fetchMock = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(response(new ReadableStream({ start(value) { first = value } })))
    .mockResolvedValueOnce(response(new ReadableStream({ start(value) {
      value.enqueue(new TextEncoder().encode(frame('102-9', '重复') + frame('102-10', '追球')))
      value.close()
    } })))
  vi.stubGlobal('fetch', fetchMock)
  let content = ''
  const onConnectionError = vi.fn()
  const pending = observeCreationRunText('c', 't', { signal: connection.signal,
    onEvent(event) { if (event.type === 'delta') content += event.text }, onConnectionError })
  first.enqueue(new TextEncoder().encode(frame('102-9', '小狗')))
  await vi.waitFor(() => expect(content).toBe('小狗'))
  first.close()
  await vi.waitFor(() => expect(onConnectionError).toHaveBeenCalledOnce())
  expect(content).toBe('小狗')
  await vi.advanceTimersByTimeAsync(1000)
  await vi.waitFor(() => expect(content).toBe('小狗追球'))
  expect(fetchMock.mock.calls[1]![1]?.headers).toEqual({ Accept: 'text/event-stream', 'Last-Event-ID': '102-9' })
  connection.abort(); await pending
  await vi.advanceTimersByTimeAsync(10_000)
  expect(fetchMock).toHaveBeenCalledTimes(2)
})

it('缓存过期快照可重置较小游标，新流继续追加而不混入旧文字', async () => {
  const connection = new AbortController()
  const events = [
    { id: '100-0', type: 'snapshot', turnId: 't', draft: { phase: 'planning', text: '旧文字' } },
    { id: '101-0', type: 'delta', turnId: 't', phase: 'planning', text: '旧增量' },
    { id: '0-0', type: 'snapshot', turnId: 't', draft: null, expired: true },
    { id: '1-0', type: 'draft', turnId: 't', phase: 'planning', text: '' },
    { id: '2-0', type: 'delta', turnId: 't', phase: 'planning', text: '新文字' },
    { id: '2-0', type: 'delta', turnId: 't', phase: 'planning', text: '重复' },
  ]
  const bytes = new TextEncoder().encode(events.map(event => `id: ${event.id}\nevent: text\ndata: ${JSON.stringify(event)}\n\n`).join(''))
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new ReadableStream({ start(controller) {
    controller.enqueue(bytes); controller.close()
  } }), { headers: { 'Content-Type': 'text/event-stream' } })))
  let content = ''
  const onEvent = vi.fn((event: Parameters<Parameters<typeof observeCreationRunText>[2]['onEvent']>[0]) => {
    if (event.type === 'snapshot') content = event.draft?.text ?? ''
    else if (event.type === 'draft') content = event.text
    else if (event.type === 'delta') content += event.text
  })
  await observeCreationRunText('c', 't', { signal: connection.signal, onEvent, onConnectionError: () => connection.abort() })
  expect(content).toBe('新文字')
  expect(onEvent).toHaveBeenCalledTimes(5)
})

it('收到 401 登录失效时立即停止 SSE 订阅并通知登出，不再退避重连', async () => {
  vi.useFakeTimers()
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ message: '请先登录' }), { status: 401 }))
  vi.stubGlobal('fetch', fetchMock)
  const onUnauthorized = vi.fn()
  const onConnectionError = vi.fn()
  setUnauthorizedHandler(onUnauthorized)
  try {
    const connection = new AbortController()
    await observeCreationRunText('c', 't', { signal: connection.signal, onEvent: vi.fn(), onConnectionError })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(onUnauthorized).toHaveBeenCalledOnce()
    expect(onConnectionError).toHaveBeenCalledOnce()
  } finally {
    setUnauthorizedHandler(null)
  }
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createVideoTask, getVideoTask, observeVideoTasks } from '../videoTasks'

afterEach(() => vi.unstubAllGlobals())
describe('任务查询HTTP入口', () => {
  it('创建响应缺少有效taskId时拒绝假成功，不自动重发', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ status: 'queued' }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(createVideoTask({ turnId: 'turn', prompt: '小狗', ratio: '16:9' })).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledOnce()
  })
  const response = { taskId: 'task-1', status: 'running', videoUrl: null, assetId: null, duration: 5, errorMessage: null }
  it('解析实际任务并编码ID；服务端其他字段不参与跟踪', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...response, source: 'real' })))
    vi.stubGlobal('fetch', fetchMock)
    expect(await getVideoTask('a/b')).toEqual(response)
    expect(fetchMock).toHaveBeenCalledWith('/api/video-tasks/a%2Fb')
  })
  it.each([{ status: 'unknown' }, { duration: 0 }, { assetId: 123 }, { taskId: '' }])('拒绝非法响应%j，不让错误值驱动轮询', async patch => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...response, ...patch }))))
    await expect(getVideoTask('task-1')).rejects.toThrow()
  })
  it('HTTP失败保留错误，不作为生成失败终态', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('查询服务暂不可用', { status: 502 })))
    await expect(getVideoTask('task-1')).rejects.toThrow('查询服务暂不可用')
  })
})

it('全局任务SSE解析状态，断流提示交给EventSource重连，释放时关闭连接', () => {
  class Stream extends EventTarget {
    static current: Stream
    close = vi.fn()
    onopen: (() => void) | null = null
    onerror: (() => void) | null = null
    constructor(readonly url: string) { super(); Stream.current = this }
  }
  vi.stubGlobal('EventSource', Stream)
  const onTask = vi.fn(), onError = vi.fn(), onOpen = vi.fn(), onRun = vi.fn()
  const stop = observeVideoTasks(['a', 'b'], { onTask, onError, onOpen, onRun })
  const stream = Stream.current
  expect(stream.url).toBe('/api/video-tasks/events?ids=a%2Cb')
  stream.onopen!()
  const task = { taskId: 'a', status: 'succeeded', videoUrl: null, assetId: 'asset-a', duration: 5, errorMessage: null }
  stream.dispatchEvent(new MessageEvent('task', { data: JSON.stringify({ type: 'task', task }) }))
  expect(onTask).toHaveBeenCalledExactlyOnceWith(task)
  const run = { status: 'needs_input', updatedAt: '2026-11-25T00:00:01.000Z' }
  stream.dispatchEvent(new MessageEvent('task', { data: JSON.stringify({ type: 'run', turnId: 'turn-a', task: null, active: false, run }) }))
  expect(onRun).toHaveBeenCalledExactlyOnceWith('turn-a', null, false, run)
  stream.onerror!()
  expect(onError).toHaveBeenCalledWith(expect.stringContaining('正在重连'))
  stream.dispatchEvent(new MessageEvent('task', { data: '{broken' }))
  expect(onError).toHaveBeenLastCalledWith(expect.stringContaining('数据不正确'))
  stop(); expect(stream.close).toHaveBeenCalledOnce()
})

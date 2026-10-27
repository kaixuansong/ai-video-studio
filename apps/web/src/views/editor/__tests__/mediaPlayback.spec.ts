import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { waitForMetadata, seekVideo, playVideo } from '../mediaPlayback'

let video: HTMLVideoElement
let controller: AbortController
beforeEach(() => {
  vi.useFakeTimers()
  video = document.createElement('video')
  controller = new AbortController()
})
afterEach(() => { controller.abort(); vi.restoreAllMocks(); vi.useRealTimers() })

describe('可取消的媒体等待', () => {
  it('资源已就绪时不等待第二次元数据事件', async () => {
    Object.defineProperty(video, 'readyState', { value: 1 })
    await expect(waitForMetadata(video, controller.signal)).resolves.toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('未就绪时等待元数据，完成后清理监听和超时', async () => {
    const remove = vi.spyOn(video, 'removeEventListener')
    const pending = waitForMetadata(video, controller.signal)
    const done = vi.fn<() => void>()
    void pending.then(done)
    await Promise.resolve()
    expect(done).not.toHaveBeenCalled()
    video.dispatchEvent(new Event('loadedmetadata'))
    await pending
    expect(remove).toHaveBeenCalledWith('loadedmetadata', expect.any(Function))
    expect(remove).toHaveBeenCalledWith('error', expect.any(Function))
    expect(vi.getTimerCount()).toBe(0)
  })
  it('异步seek必须等待seeked，相同位置且未seeking则直接完成', async () => {
    let seeking = true
    Object.defineProperty(video, 'seeking', { get: () => seeking })
    const pending = seekVideo(video, 2, controller.signal)
    expect(video.currentTime).toBe(2)
    const done = vi.fn<() => void>()
    void pending.then(done)
    await Promise.resolve()
    expect(done).not.toHaveBeenCalled()
    seeking = false
    video.dispatchEvent(new Event('seeked'))
    await pending
    await expect(seekVideo(video, 2, controller.signal)).resolves.toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })
  it.each(['metadata', 'seek', 'play'])('取消%s等待后晚到的成功不恢复操作', async kind => {
    Object.defineProperty(video, 'seeking', { value: true })
    let finishPlay!: () => void
    vi.spyOn(video, 'play').mockReturnValue(new Promise(resolve => { finishPlay = resolve }))
    const pending = kind === 'metadata' ? waitForMetadata(video, controller.signal)
      : kind === 'seek' ? seekVideo(video, 1, controller.signal) : playVideo(video, controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    video.dispatchEvent(new Event('loadedmetadata'))
    video.dispatchEvent(new Event('seeked'))
    finishPlay()
    expect(vi.getTimerCount()).toBe(0)
  })
  it.each(['metadata', 'seek', 'play'])('%s等待有15秒超时，不永久卡住', async kind => {
    Object.defineProperty(video, 'seeking', { value: true })
    vi.spyOn(video, 'play').mockReturnValue(new Promise(() => {}))
    const pending = kind === 'metadata' ? waitForMetadata(video, controller.signal)
      : kind === 'seek' ? seekVideo(video, 1, controller.signal) : playVideo(video, controller.signal)
    const result = pending.catch((error: Error) => error)
    await vi.advanceTimersByTimeAsync(15000)
    expect(await result).toEqual(expect.objectContaining({ message: expect.stringContaining('超时') }))
    expect(vi.getTimerCount()).toBe(0)
  })
  it('媒体错误立即结束等待', async () => {
    const pending = waitForMetadata(video, controller.signal)
    video.dispatchEvent(new Event('error'))
    await expect(pending).rejects.toThrow('读取或解码失败')
    expect(vi.getTimerCount()).toBe(0)
  })
  it('播放被拒绝和定位同步异常也会清理资源', async () => {
    vi.spyOn(video, 'play').mockRejectedValue(new Error('NotAllowedError'))
    await expect(playVideo(video, controller.signal)).rejects.toThrow('NotAllowedError')
    Object.defineProperty(video, 'currentTime', { get: () => 0, set: () => { throw new Error('不可定位') } })
    await expect(seekVideo(video, 2, controller.signal)).rejects.toThrow('不可定位')
    expect(vi.getTimerCount()).toBe(0)
  })
  it('seeked没有到达目标位置时明确失败，不播放错误区间', async () => {
    let time = 0
    Object.defineProperties(video, {
      seeking: { value: true }, currentTime: { get: () => time, set: () => { time = 1 } },
    })
    const pending = seekVideo(video, 2, controller.signal)
    video.dispatchEvent(new Event('seeked'))
    await expect(pending).rejects.toThrow('未定位到片段起点')
    expect(vi.getTimerCount()).toBe(0)
  })
  it('已经取消的信号不再发起play或seek', async () => {
    const play = vi.spyOn(video, 'play')
    controller.abort()
    await expect(playVideo(video, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    await expect(seekVideo(video, 2, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(play).not.toHaveBeenCalled()
    expect(video.currentTime).toBe(0)
  })
})

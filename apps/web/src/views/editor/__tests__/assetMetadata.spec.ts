import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readAssetDuration } from '../assetMetadata'

let video: HTMLVideoElement
beforeEach(() => {
  vi.useFakeTimers()
  video = document.createElement('video')
  vi.spyOn(document, 'createElement').mockReturnValue(video)
  vi.spyOn(video, 'load').mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

describe('独立读取导入素材时长', () => {
  it('读取真实时长，不播放；成功后释放地址和事件监听', async () => {
    const controller = new AbortController()
    const pending = readAssetDuration('video-b', controller.signal)
    expect(video.getAttribute('src')).toBe('/api/assets/video-b/file')
    expect(video.preload).toBe('metadata')
    Object.defineProperty(video, 'duration', { value: 8.14 })
    video.dispatchEvent(new Event('loadedmetadata'))
    await expect(pending).resolves.toBe(8.14)
    expect(video.getAttribute('src')).toBeNull()
    expect(video.onloadedmetadata).toBeNull()
    expect(video.onerror).toBeNull()
    expect(video.load).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
  it.each([NaN, Infinity, 0, -1, 3601])('拒绝无效或过长时长：%s', async duration => {
    const pending = readAssetDuration('b', new AbortController().signal)
    Object.defineProperty(video, 'duration', { value: duration })
    video.dispatchEvent(new Event('loadedmetadata'))
    await expect(pending).rejects.toThrow('不超过1小时')
    expect(video.getAttribute('src')).toBeNull()
  })
  it('媒体读取失败时释放探测资源', async () => {
    const pending = readAssetDuration('b', new AbortController().signal)
    video.dispatchEvent(new Event('error'))
    await expect(pending).rejects.toThrow('原有时间线未改变')
    expect(video.onerror).toBeNull()
  })
  it('15秒没有元数据则超时，不永久卡住导入', async () => {
    const pending = readAssetDuration('b', new AbortController().signal)
    const result = pending.catch((error: Error) => error)
    await vi.advanceTimersByTimeAsync(15000)
    expect(await result).toEqual(expect.objectContaining({ message: expect.stringContaining('超时') }))
    expect(video.getAttribute('src')).toBeNull()
  })
  it.each([false, true])('离页或已经取消的请求停止探测（预取消：%s）', async preAborted => {
    const controller = new AbortController()
    if (preAborted) controller.abort()
    const pending = readAssetDuration('b', controller.signal)
    controller.abort()
    await expect(pending).rejects.toThrow('已取消')
    expect(video.getAttribute('src')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })
})

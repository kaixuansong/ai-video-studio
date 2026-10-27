// 这里只封装原生媒体的异步等待，不决定片段顺序，也不修改编辑数据。
// 每次等待都支持取消、超时和清理，避免离页后遗留监听或永远等待。
function waitForMedia(
  video: HTMLVideoElement,
  signal: AbortSignal,
  eventName: 'loadedmetadata' | 'seeked' | null,
  start: (done: () => void, fail: (error: Error) => void) => void,
  timeoutMessage: string,
) {
  return new Promise<void>((resolve, reject) => {
    let settled = false
    const timer = window.setTimeout(() => finish(new Error(timeoutMessage)), 15000)
    function finish(error?: Error) {
      if (settled) return
      settled = true
      window.clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      video.removeEventListener('error', mediaError)
      if (eventName) video.removeEventListener(eventName, done)
      if (error) reject(error)
      else resolve()
    }
    function done() { finish() }
    function abort() { finish(new DOMException('预览已取消', 'AbortError')) }
    function mediaError() { finish(new Error('视频文件读取或解码失败')) }
    if (signal.aborted) { abort(); return }
    signal.addEventListener('abort', abort, { once: true })
    video.addEventListener('error', mediaError)
    if (eventName) video.addEventListener(eventName, done)
    try { start(done, finish) } catch (error) {
      finish(error instanceof Error ? error : new Error('媒体操作失败'))
    }
  })
}

export function waitForMetadata(video: HTMLVideoElement, signal: AbortSignal) {
  return waitForMedia(video, signal, 'loadedmetadata', done => {
    // 事件可能在调用前已经发生；不能只注册监听而错过已就绪的资源。
    if (video.readyState >= 1) done()
  }, '读取视频时长超时')
}

export function seekVideo(video: HTMLVideoElement, time: number, signal: AbortSignal) {
  return waitForMedia(video, signal, 'seeked', done => {
    if (Math.abs(video.currentTime - time) > 0.001) video.currentTime = time
    // 相同位置不一定产生seeked。真实异步定位则必须等到seeked再播放。
    if (!video.seeking) done()
  }, '定位视频区间超时').then(() => {
    if (Math.abs(video.currentTime - time) > 0.001) throw new Error('视频未定位到片段起点')
  })
}

export function playVideo(video: HTMLVideoElement, signal: AbortSignal) {
  return waitForMedia(video, signal, null, (done, fail) => {
    // play()也可能因权限、解码或缓冲失败，不能只把按钮改成“播放中”。
    void video.play().then(done, fail)
  }, '启动视频播放超时')
}

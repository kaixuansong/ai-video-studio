import { BlobSource, CanvasSink, Input, MP4, WEBM, type WrappedCanvas } from 'mediabunny'
import type { IClip } from '@webav/av-cliper'

// 实时预览读取。区别于导出的逐次getCanvas：连续读取交给库的canvases迭代器，
// 复用内部解码流水线；应用只按AVCanvas给的时间选帧，不自行调度VideoDecoder。
export class StreamingVideoClip implements IClip {
  private input: Input
  private sink!: CanvasSink
  private frames: AsyncGenerator<WrappedCanvas, void> | null = null
  private frame: WrappedCanvas | null = null
  private lastTime = -1
  private closed = false
  hasAudio = false
  readonly meta = { width: 0, height: 0, duration: 0 }
  readonly ready: IClip['ready']

  constructor(private file: Blob, private start: number, private end: number, private maxSourceDuration = 15) {
    this.input = new Input({ formats: [MP4, WEBM], source: new BlobSource(file) })
    this.ready = this.prepare()
  }
  private async prepare() {
    const track = await this.input.getPrimaryVideoTrack()
    if (!track || !(await track.canDecode())) throw new Error('视频没有可解码画面')
    const duration = await this.input.computeDuration(), width = await track.getDisplayWidth(), height = await track.getDisplayHeight()
    if (duration > this.maxSourceDuration || Math.max(width, height) > 4096 || Math.round(this.end * 1e6) > Math.round(duration * 1e6)) {
      throw new Error(`预览须为${this.maxSourceDuration}秒/4096边长以内、覆盖所需源范围的MP4或WebM`)
    }
    this.hasAudio = (await this.input.getPrimaryAudioTrack()) !== null
    this.sink = new CanvasSink(track, { poolSize: 1, decoderOptions: { hardwareAcceleration: 'prefer-software' } })
    Object.assign(this.meta, { width, height, duration: Math.round((this.end - this.start) * 1e6) })
    return this.meta
  }
  async tick(time: number): ReturnType<IClip['tick']> {
    if (this.closed || time >= this.meta.duration) return { state: 'done' }
    const target = this.start + time / 1e6
    // 明显跳转时重新从目标位置建流；250ms只用于识别跳转，不是取帧精度容差。
    if (!this.frames || time < this.lastTime || time - this.lastTime > 250_000) {
      await this.frames?.return()
      if (this.closed) return { state: 'done' }
      this.frames = this.sink.canvases(target, this.end)
      this.frame = null
    }
    this.lastTime = time
    const frames = this.frames
    while (!this.frame || this.frame.timestamp + this.frame.duration <= target) {
      const next = await frames.next()
      if (this.closed) return { state: 'done' }
      if (next.done) break
      this.frame = next.value
    }
    return { state: 'success', video: this.frame ? new VideoFrame(this.frame.canvas,
      { timestamp: Math.round((this.frame.timestamp - this.start) * 1e6) }) : null }
  }
  async clone(): Promise<this> {
    const copy = new StreamingVideoClip(this.file, this.start, this.end, this.maxSourceDuration)
    try { await copy.ready; return copy as this } catch (error) { copy.destroy(); throw error }
  }
  destroy() {
    if (this.closed) return
    this.closed = true
    const frames = this.frames
    this.frames = null
    this.frame = null
    // 先结束迭代，再释放Input；不要在一个next尚未返回时突然销毁它的解码上下文。
    if (frames) void frames.return().then(() => this.input.dispose(), () => this.input.dispose())
    else this.input.dispose()
  }
}

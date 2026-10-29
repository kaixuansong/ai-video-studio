import { BlobSource, CanvasSink, Input, MP4 } from 'mediabunny'
import { AudioClip, type IClip } from '@webav/av-cliper'

export type SourceRange = { start: number; end: number }
const us = (seconds: number) => Math.round(seconds * 1_000_000)

// WebAV公开的IClip接口：只衔接“按源时间读取画面”，不接管合成循环或编码器。
// Mediabunny负责MP4 edit list/呈现时间和画面旋转，不写固定83ms补偿。
export class BunnyVideoClip implements IClip {
  private input: Input
  private sink!: CanvasSink // ready成功后才允许tick，和WebAV内置素材相同。
  readonly ready: IClip['ready']
  readonly meta = { width: 0, height: 0, duration: 0 }
  hasAudio = false

  constructor(private file: Blob, private range: SourceRange, private maxDuration = 15) {
    this.input = new Input({ formats: [MP4], source: new BlobSource(file) })
    this.ready = this.prepare()
  }

  private async prepare() {
    if (!(await this.input.canRead())) throw new Error('视频须为有效MP4')
    const track = await this.input.getPrimaryVideoTrack()
    if (!track || !(await track.canDecode())) throw new Error('视频没有可解码的画面轨道')
    // 编辑器原生video使用整个文件时长，音轨可能比最后一帧稍长。
    const duration = await this.input.computeDuration()
    const width = await track.getDisplayWidth(), height = await track.getDisplayHeight()
    if (duration > this.maxDuration) throw new Error(`视频源时长${duration.toFixed(6)}秒，超过当前导出的${this.maxDuration}秒上限`)
    if (Math.max(width, height) > 4096) throw new Error(`视频尺寸${width}×${height}，单边不能超过4096像素`)
    // 工程末尾可能已四舍五入到6位小数；两边统一为导出使用的整数微秒再比较。
    // 例如5.041667和5.041666666666667都为5041667微秒，不放宽到一帧或任意毫秒。
    if (us(this.range.end) > us(duration)) {
      throw new Error(`视频裁剪终点${this.range.end}秒超出实际时长${duration.toFixed(6)}秒`)
    }
    this.hasAudio = (await this.input.getPrimaryAudioTrack()) !== null
    Object.assign(this.meta, { width, height, duration: us(this.range.end - this.range.start) })
    // CanvasSink同时处理旋转/像素比例；只保留一个可复用画布，不自建帧缓存。
    this.sink = new CanvasSink(track, { poolSize: 1, decoderOptions: { hardwareAcceleration: 'prefer-software' } })
    return this.meta
  }

  async tick(time: number): ReturnType<IClip['tick']> {
    if (time >= this.meta.duration) return { state: 'done' }
    // time为片段内微秒；源时间为工程入点+片段内偏移，不重新把素材首帧归零。
    const frame = await this.sink.getCanvas(this.range.start + time / 1_000_000)
    return { state: 'success', video: frame ? new VideoFrame(frame.canvas, { timestamp: time }) : null }
  }

  async clone(): Promise<this> {
    // 每份克隆独占Input/解码生命周期，不共享一个可被别的片段关闭的reader。
    const copy = new BunnyVideoClip(this.file, this.range, this.maxDuration)
    try { await copy.ready; return copy as this } catch (error) { copy.destroy(); throw error }
  }

  destroy() { this.input.dispose() }
}

// 原声和音乐共用此入口：浏览器解码到标准PCM后，截取新数组、仅乘一次音量。
// 不向AudioClip传volume；后续split/clone/addSprite都只看到默认1倍音量。
export async function readAudioRange(file: Blob, range: SourceRange, volume: number, signal: AbortSignal,
  options: { maxKeptDuration: number; allowSilenceTail?: boolean } = { maxKeptDuration: 15 }) {
  // 限制实际保留的长度，而不是整首音乐的长度或源出点；后半段的短选区同样可以导出。
  if (range.end - range.start > options.maxKeptDuration) {
    throw new Error(`保留的音频片段不能超过${options.maxKeptDuration}秒`)
  }
  // AudioClip仍会先解码整个文件；短选区不代表只解码这几秒。
  const source = new AudioClip(file.stream())
  try {
    const meta = await source.ready
    signal.throwIfAborted()
    if (!options.allowSilenceTail && us(range.end) > Math.round(meta.duration)) {
      throw new Error(`音频须覆盖源${range.end}秒，裁剪范围超出实际音频末尾`)
    }
    const start = Math.round(range.start * source.meta.sampleRate), end = Math.round(range.end * source.meta.sampleRate)
    const pcm = source.getPCMData().map(channel => {
      // 视频原声短于画面时，剩余部分静音；独立音乐越界仍在上面拒绝。
      const kept = new Float32Array(end - start)
      kept.set(channel.subarray(start, end))
      return kept.map(value => value * volume)
    })
    return new AudioClip(pcm)
  } finally {
    source.destroy()
  }
}

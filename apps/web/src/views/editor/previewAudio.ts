import { AudioBufferSink, BlobSource, Input, MP3, MP4, WAVE, WEBM } from 'mediabunny'
import type { IClip } from '@webav/av-cliper'
import type { PreviewPcm, PreviewResources } from './previewResources'

const rate = 48000
// WebAV要求48k立体声PCM。只把当前小窗口交给浏览器重采样，不解码整首长音乐。
export async function readPreviewAudio(resources: PreviewResources, id: string, file: Blob,
  start: number, end: number, volume: number, signal: AbortSignal, allowSilenceTail = false) {
  const key = JSON.stringify([id, start, end, allowSilenceTail])
  let pcm = resources.getPcm(key)
  if (!pcm) {
    const epoch = resources.epoch
    const input = new Input({ source: new BlobSource(file), formats: [MP3, MP4, WAVE, WEBM] })
    try {
      const track = await input.getPrimaryAudioTrack()
      signal.throwIfAborted()
      if (!track) {
        if (allowSilenceTail) return null
        throw new Error('音乐素材没有音频轨道')
      }
      if (!(await track.canDecode())) throw new Error('浏览器不能解码该音频')
      const duration = await input.computeDuration()
      if (!allowSilenceTail && Math.round(end * 1e6) > Math.round(duration * 1e6)) throw new Error('音乐范围超出素材末尾')
      const context = new OfflineAudioContext(2, Math.max(1, Math.round((end - start) * rate)), rate)
      const sink = new AudioBufferSink(track)
      for await (const part of start < duration ? sink.buffers(start, Math.min(end, duration)) : []) {
        signal.throwIfAborted()
        const from = Math.max(start, part.timestamp), to = Math.min(end, part.timestamp + part.duration)
        if (to <= from) continue
        const source = context.createBufferSource()
        source.buffer = part.buffer; source.connect(context.destination)
        source.start(from - start, from - part.timestamp, to - from)
      }
      signal.throwIfAborted()
      const rendered = await context.startRendering()
      signal.throwIfAborted()
      if (resources.epoch !== epoch) throw new Error('工程已切换，音频准备失效')
      pcm = [rendered.getChannelData(0), rendered.getChannelData(1)]
      resources.setPcm(key, pcm)
    } finally { input.dispose() }
  }
  return new PreviewAudioClip(pcm, volume)
}

// 薄IClip适配：媒体读取/重采样交库和浏览器，WebAV仍负责播放调度。
// PCM只读共享，tick才缩放输出，静音/clone不会重复修改缓存。
class PreviewAudioClip implements IClip {
  readonly meta: IClip['meta']
  readonly ready: IClip['ready']
  private previous = 0
  constructor(private pcm: PreviewPcm, private volume: number) {
    this.meta = { width: 0, height: 0, duration: Math.round(pcm[0].length / rate * 1e6) }
    this.ready = Promise.resolve(this.meta)
  }
  async tick(time: number): ReturnType<IClip['tick']> {
    if (time >= this.meta.duration) return { state: 'done' }
    const from = this.previous
    this.previous = time
    if (time < from || time - from > 3_000_000) return { state: 'success', audio: [] }
    const left = Math.round(from / 1e6 * rate), right = Math.round(time / 1e6 * rate)
    return { state: 'success', audio: this.pcm.map(c => c.slice(left, right).map(v => v * this.volume)) }
  }
  async clone(): Promise<this> { return new PreviewAudioClip(this.pcm, this.volume) as this }
  destroy() { this.pcm = [new Float32Array(), new Float32Array()] }
}

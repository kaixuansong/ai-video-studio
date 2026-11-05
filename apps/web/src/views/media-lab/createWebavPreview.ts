import { MP4Clip, type IClip } from '@webav/av-cliper'
import { BunnyVideoClip, readAudioRange } from '@/shared/media/webavSources'
import { ProjectSubtitleClip } from '@/views/editor/ProjectSubtitleClip'
import { makeDemoMusic } from './demoMusic'
import { StreamingVideoClip } from '../editor/StreamingVideoClip'
import { createPreviewStage, PREVIEW_SIZE } from '../editor/createPreviewStage'

// 与正式工程一样：源入出点决定取哪段，offset决定它在成片中的位置。
// A→B→A验证跨文件切换及同素材复用，不拿一段循环冒充多素材预览。
export const PREVIEW_SEGMENTS = [
  { label: 'A', source: 0, start: .4, end: 2.4, offset: 0 },
  { label: 'B', source: 1, start: .6, end: 2.6, offset: 2 },
  { label: 'A', source: 0, start: 2.4, end: 4.4, offset: 4 },
] as const
export const PREVIEW_DURATION = 6
const { width, height } = PREVIEW_SIZE
const us = (seconds: number) => Math.round(seconds * 1e6)

// 只做实验对照：用库公开split得到已归零的片段，声音也从裁剪入点开始。
// 不直接tick(start+time)，否则首次音频读取可能把裁掉的前缀一起交给播放器。
async function nativeClip(file: Blob, start: number, end: number, signal: AbortSignal) {
  let kept = new MP4Clip(file.stream(), { audio: { volume: .5 } })
  const owned = new Set<IClip>([kept])
  try {
    const meta = await kept.ready
    signal.throwIfAborted()
    if (meta.duration > 15e6 || Math.max(meta.width, meta.height) > 4096 || us(end) > Math.round(meta.duration)) {
      throw new Error('原生WebAV对照须为15秒/4096边长以内、覆盖所需源范围的MP4')
    }
    if (us(end) < meta.duration) {
      const [head, tail] = await kept.split(us(end))
      owned.add(head); owned.add(tail); kept = head
    }
    const [prefix, selected] = await kept.split(us(start))
    owned.add(prefix); owned.add(selected)
    signal.throwIfAborted()
    owned.delete(selected)
    return selected
  } finally { for (const source of owned) source.destroy() }
}

export async function createWebavPreview(host: HTMLElement, input: {
  videos: readonly [Blob, Blob]; music: Blob | null; text: string; reader: 'webav' | 'mediabunny' | 'streaming'
}, signal: AbortSignal, onTime: (time: number) => void, onPaused: () => void) {
  if (input.videos.some(file => file.size > 20 * 1024 * 1024) || (input.music?.size ?? 0) > 20 * 1024 * 1024) {
    throw new Error('独立预览实验每个文件不超过20MB')
  }
  const { canvas, add, destroy } = createPreviewStage(host, signal, onTime, onPaused)

  try {
    signal.throwIfAborted()
    for (const segment of PREVIEW_SEGMENTS) {
      const file = input.videos[segment.source]
      const range = { start: segment.start, end: segment.end }
      // 复用正式导出已验证的呈现时间/旋转适配，不改库、不写解码器或自建逐帧循环。
      const source = input.reader === 'webav'
        ? await nativeClip(file, range.start, range.end, signal)
        : input.reader === 'streaming' ? new StreamingVideoClip(file, range.start, range.end) : new BunnyVideoClip(file, range)
      await add(source, segment.offset, segment.end - segment.start, true)
      // 原生MP4Clip自己输出50%原声；现有Bunny适配只读画面，原声沿用已有独立音频适配。
      if ((source instanceof BunnyVideoClip || source instanceof StreamingVideoClip) && source.hasAudio) {
        const audio = await readAudioRange(file, range, .5, signal, { maxKeptDuration: 6, allowSilenceTail: true })
        await add(audio, segment.offset, segment.end - segment.start)
      }
    }
    const music = await readAudioRange(input.music ?? makeDemoMusic(), { start: 0, end: 5 }, .3, signal,
      { maxKeptDuration: 6 })
    await add(music, .5, 5)
    await add(new ProjectSubtitleClip([
      { id: 'lab-caption', text: input.text, start: 1, end: 5, fontSize: 36, color: '#ffffff' },
    ], width, height, PREVIEW_DURATION), 0, PREVIEW_DURATION)
    // 打开先预览第0秒，不自动播放；播放期间的备帧和声音调度交给AVCanvas。
    await canvas.previewFrame(0)
    signal.throwIfAborted()
    return { canvas, destroy }
  } catch (error) {
    destroy()
    throw error
  }
}

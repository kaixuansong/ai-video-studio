import { Combinator, EmbedSubtitlesClip, OffscreenSprite, type IClip } from '@webav/av-cliper'
import { BunnyVideoClip, readAudioRange } from '@/shared/media/webavSources'

// 固定一个足以检验三轨的短工程，不建设第二套编辑器或通用媒体引擎。
// 应用使用秒；只有进入WebAV时才转微秒。音乐比视频长，输出尾部应为黑画面。
export const DEMO = {
  width: 1280, height: 720, fps: 30, bitrate: 2_500_000,
  videos: [{ start: 1, end: 2.2 }, { start: 3, end: 4.2 }],
  subtitle: { start: .6, end: 1.8 },
  music: { start: .4, sourceStart: 1, sourceEnd: 4.2 },
  duration: 3.6,
} as const
export type DemoInput = { videos: [Blob, Blob]; music: Blob; musicVolume: number; text: string }
export type DemoProgress = { phase: 'preparing' | 'encoding'; percent: number }
const us = (seconds: number) => Math.round(seconds * 1_000_000)
const outputConfig = { width: DEMO.width, height: DEMO.height, fps: DEMO.fps, bitrate: DEMO.bitrate }

export async function composeWebavDemo(
  input: DemoInput, signal: AbortSignal, onProgress: (value: DemoProgress) => void,
): Promise<Blob> {
  // 实验入口只校验一次：短文件/短文字。实际时长与视频尺寸在库读出元数据后检查。
  if ([...input.videos, input.music].some(file => file.size === 0 || file.size > 20 * 1024 * 1024)) {
    throw new Error('实验素材必须非空，且每个文件不超过20MB')
  }
  if (!input.text.trim() || input.text.length > 80) throw new Error('请输入1～80字的实验字幕')
  if (!Number.isFinite(input.musicVolume) || input.musicVolume < 0 || input.musicVolume > 1) {
    throw new Error('音乐音量须在0～1之间')
  }
  if (!window.isSecureContext || !(await Combinator.isSupported(outputConfig))) {
    throw new Error('需要支持WebCodecs / H.264 / AAC的桌面Chrome或Edge，请使用localhost或HTTPS')
  }
  signal.throwIfAborted()
  const clips = new Set<IClip>()
  const sprites: OffscreenSprite[] = []
  let compositor: Combinator | null = null
  const stop = () => compositor!.destroy()

  try {
    onProgress({ phase: 'preparing', percent: 0 })
    let offset = 0
    for (const [index, file] of input.videos.entries()) {
      const range = DEMO.videos[index]!
      const source = new BunnyVideoClip(file, range)
      clips.add(source)
      const meta = await source.ready
      signal.throwIfAborted()
      const sprite = new OffscreenSprite(source)
      sprites.push(sprite)
      await sprite.ready
      // contain等比居中；Mediabunny读取画面，WebAV负责合成与输出。
      const scale = Math.min(DEMO.width / meta.width, DEMO.height / meta.height)
      sprite.rect.w = meta.width * scale; sprite.rect.h = meta.height * scale
      sprite.rect.x = (DEMO.width - sprite.rect.w) / 2; sprite.rect.y = (DEMO.height - sprite.rect.h) / 2
      sprite.time = { offset: us(offset), duration: us(range.end - range.start) }
      // 原声单独读取，避免WebAV的MP4Clip对视频/音频使用不同于原生的时间基准。
      if (source.hasAudio) {
        const originalAudio = await readAudioRange(file, range, 1, signal)
        clips.add(originalAudio)
        const audioSprite = new OffscreenSprite(originalAudio)
        sprites.push(audioSprite)
        await audioSprite.ready
        audioSprite.time = { offset: us(offset), duration: meta.duration }
      }
      offset += range.end - range.start
    }
    const music = await readAudioRange(input.music,
      { start: DEMO.music.sourceStart, end: DEMO.music.sourceEnd }, input.musicVolume, signal)
    clips.add(music)
    await music.ready
    signal.throwIfAborted()
    const musicSprite = new OffscreenSprite(music)
    sprites.push(musicSprite)
    await musicSprite.ready
    musicSprite.time = { offset: us(DEMO.music.start), duration: us(3.2) }

    // 直接用库的字幕素材，不把DOM预览截图，也不让模型在画面中生成文字。
    const subtitle = new EmbedSubtitlesClip([{ text: input.text, start: us(DEMO.subtitle.start), end: us(DEMO.subtitle.end) }], {
      videoWidth: DEMO.width, videoHeight: DEMO.height,
      fontSize: 36, fontWeight: 600, fontFamily: 'Microsoft YaHei, sans-serif',
      color: '#ffffff', bottomOffset: 108, strokeStyle: '#000000', lineWidth: 2,
    })
    clips.add(subtitle)
    const subtitleSprite = new OffscreenSprite(subtitle)
    sprites.push(subtitleSprite)
    await subtitleSprite.ready
    subtitleSprite.zIndex = 10
    signal.throwIfAborted()

    compositor = new Combinator({ ...outputConfig, bgColor: '#000000' })
    compositor.on('OutputProgress', value => onProgress({ phase: 'encoding', percent: Math.floor(value * 100) }))
    // addSprite内部克隆对象。取消若发生在这段等待中，等克隆完成、启动输出后再destroy，
    // 让库统一释放它持有的克隆，不在异步clone一半时销毁容器。
    for (const sprite of sprites) await compositor.addSprite(sprite)
    onProgress({ phase: 'encoding', percent: 0 })
    const stream = compositor.output({ maxTime: us(DEMO.duration) })
    signal.addEventListener('abort', stop, { once: true })
    if (signal.aborted) stop()
    const blob = await new Response(stream).blob()
    signal.throwIfAborted() // destroy可能正常关闭流，半份MP4也绝不能交付。
    return new Blob([blob], { type: 'video/mp4' })
  } finally {
    signal.removeEventListener('abort', stop)
    compositor?.destroy()
    sprites.forEach(sprite => sprite.destroy())
    clips.forEach(clip => clip.destroy())
  }
}

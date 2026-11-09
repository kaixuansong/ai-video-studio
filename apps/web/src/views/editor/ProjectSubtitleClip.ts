import type { IClip } from '@webav/av-cliper'
import type { Subtitle } from '@/shared/api/editorProjects'
import { createSubtitleLayout } from './subtitleLayout'

// 字幕是前端画面布局，不参与解码。合成器只需要一个透明字幕层。
// 每条独立字号/颜色，重叠时按工程顺序向上排列；预览与导出共用此层。
export class ProjectSubtitleClip implements IClip {
  readonly meta: IClip['meta']
  readonly ready: IClip['ready']
  private canvas: OffscreenCanvas
  private context: OffscreenCanvasRenderingContext2D
  private layout: ReturnType<typeof createSubtitleLayout>

  constructor(private subtitles: readonly Subtitle[], width: number, height: number, duration: number) {
    this.meta = { width, height, duration: Math.round(duration * 1e6) }
    this.canvas = new OffscreenCanvas(width, height)
    this.context = this.canvas.getContext('2d')!
    this.ready = Promise.resolve(this.meta)
    this.layout = createSubtitleLayout(subtitles, width, height, this.context)
  }

  async tick(time: number): ReturnType<IClip['tick']> {
    if (time >= this.meta.duration) return { state: 'done' }
    const { width, height } = this.meta, ctx = this.context, seconds = time / 1e6
    ctx.clearRect(0, 0, width, height)
    ctx.textAlign = 'center'; ctx.textBaseline = 'top'
    ctx.shadowColor = '#000000'; ctx.shadowBlur = 3; ctx.shadowOffsetY = 1
    for (const { subtitle, size, lineHeight, lines, x, y, width: textWidth } of this.layout(seconds)) {
      ctx.font = `600 ${size}px system-ui, sans-serif`; ctx.fillStyle = subtitle.color
      lines.forEach((line, index) => ctx.fillText(line, x + textWidth / 2, y + index * lineHeight + (lineHeight - size) / 2))
    }
    return { state: 'success', video: new VideoFrame(this.canvas, { timestamp: time, alpha: 'keep' }) }
  }

  async clone(): Promise<this> {
    return new ProjectSubtitleClip(this.subtitles, this.meta.width, this.meta.height, this.meta.duration / 1e6) as this
  }

  destroy() { this.canvas.width = 0; this.canvas.height = 0 }
}

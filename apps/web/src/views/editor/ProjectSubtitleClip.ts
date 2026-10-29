import type { IClip } from '@webav/av-cliper'
import type { Subtitle } from '@/shared/api/editorProjects'

// 字幕是前端画面布局，不参与解码。合成器只需要一个透明字幕层。
// 每条独立字号/颜色，重叠时按工程顺序向上排列，与SubtitleOverlay相同。
export class ProjectSubtitleClip implements IClip {
  readonly meta: IClip['meta']
  readonly ready: IClip['ready']
  private canvas: OffscreenCanvas
  private context: OffscreenCanvasRenderingContext2D
  private lines: string[][]

  constructor(private subtitles: readonly Subtitle[], width: number, height: number, duration: number) {
    this.meta = { width, height, duration: Math.round(duration * 1e6) }
    this.canvas = new OffscreenCanvas(width, height)
    this.context = this.canvas.getContext('2d')!
    this.ready = Promise.resolve(this.meta)
    // 固定输出尺寸下只排一次换行，保留用户输入的换行与空行。
    this.lines = subtitles.map(subtitle => {
      this.context.font = `600 ${subtitle.fontSize * height / 720}px system-ui, sans-serif`
      return subtitle.text.split('\n').flatMap(paragraph => {
        const lines: string[] = []
        let line = ''
        for (const char of paragraph) {
          if (line && this.context.measureText(line + char).width > width * .88) { lines.push(line); line = '' }
          line += char
        }
        lines.push(line)
        return lines
      })
    })
  }

  async tick(time: number): ReturnType<IClip['tick']> {
    if (time >= this.meta.duration) return { state: 'done' }
    const { width, height } = this.meta, ctx = this.context, seconds = time / 1e6
    ctx.clearRect(0, 0, width, height)
    ctx.textAlign = 'center'; ctx.textBaseline = 'top'
    ctx.shadowColor = '#000000'; ctx.shadowBlur = 3; ctx.shadowOffsetY = 1
    let bottom = height * .85
    for (let i = this.subtitles.length - 1; i >= 0; i--) {
      const subtitle = this.subtitles[i]!
      if (seconds < subtitle.start || seconds >= subtitle.end) continue // [start,end)
      const size = subtitle.fontSize * height / 720, lineHeight = size * 1.4, lines = this.lines[i]!
      bottom -= lines.length * lineHeight
      ctx.font = `600 ${size}px system-ui, sans-serif`; ctx.fillStyle = subtitle.color
      lines.forEach((line, index) => ctx.fillText(line, width / 2, bottom + index * lineHeight + (lineHeight - size) / 2))
      bottom -= 4 * height / 720
    }
    return { state: 'success', video: new VideoFrame(this.canvas, { timestamp: time, alpha: 'keep' }) }
  }

  async clone(): Promise<this> {
    return new ProjectSubtitleClip(this.subtitles, this.meta.width, this.meta.height, this.meta.duration / 1e6) as this
  }

  destroy() { this.canvas.width = 0; this.canvas.height = 0 }
}

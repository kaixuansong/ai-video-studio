import type { Subtitle } from '@/shared/api/editorProjects'

type MeasureContext = Pick<CanvasRenderingContext2D, 'font' | 'measureText'>
export type SubtitleBox = {
  subtitle: Subtitle; lines: string[]; size: number; lineHeight: number;
  x: number; y: number; width: number; height: number;
}

// 透明选中框、预览和导出共用排版，避免鼠标命中区域与实际文字位置不一致。
export function createSubtitleLayout(subtitles: readonly Subtitle[], width: number, height: number, context: MeasureContext) {
  // 字幕内容或画面尺寸变化时排一次；播放时只计算当前可见字幕的位置。
  const entries = subtitles.map(subtitle => {
    const size = subtitle.fontSize * height / 720, lineHeight = size * 1.4
    context.font = `600 ${size}px system-ui, sans-serif`
    const lines = subtitle.text.split('\n').flatMap(paragraph => {
      const result: string[] = []
      let line = ''
      for (const char of paragraph) {
        if (line && context.measureText(line + char).width > width * .88) { result.push(line); line = '' }
        line += char
      }
      result.push(line)
      return result
    })
    return { subtitle, size, lineHeight, lines,
      width: Math.max(1, ...lines.map(line => context.measureText(line).width)), height: lines.length * lineHeight }
  })
  return (seconds: number) => {
    let bottom = height * .85
    const visible: SubtitleBox[] = []
    for (let i = entries.length - 1; i >= 0; i--) {
      const item = entries[i]!, { subtitle } = item
      if (seconds < subtitle.start || seconds >= subtitle.end) continue
      const automaticY = bottom - item.height
      // 即使手动移动某句，也保留其他自动字幕原有的堆叠位置。
      bottom = automaticY - 4 * height / 720
      const x = subtitle.position ? subtitle.position.x * width : (width - item.width) / 2
      const y = subtitle.position ? subtitle.position.y * height : automaticY
      visible.push({ ...item, x: Math.max(0, Math.min(width - item.width, x)),
        y: Math.max(0, Math.min(height - item.height, y)) })
    }
    return visible
  }
}

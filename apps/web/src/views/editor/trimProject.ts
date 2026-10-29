import type { AudioClip, Subtitle } from '@/shared/api/editorProjects'
import { audioClipEnd } from '@/shared/api/editorProjects'
import { isValidTrimRange, type TrimRange, type SubtitleInput } from '@/shared/api/editorAgent'
import { buildProjectClips, type SourceClip } from './projectTimeline'

// 只计算内容，不操作播放器、模型、历史或原文件。入口负责校验保留区间。
export function trimProjectTracks(
  state: { clips: SourceClip[]; subtitles: Subtitle[]; audioClips: AudioClip[] },
  range: TrimRange,
) {
  const clips = buildProjectClips(state.clips).flatMap(clip => {
    const { projectStart, projectEnd, ...source } = clip
    const start = Math.max(projectStart, range.start)
    const end = Math.min(projectEnd, range.end)
    if (start >= end) return []
    // 成片交集 → 原素材入出点；保持原片段ID，不需要模型逐段计算。
    // 复制源片段属性（含原声音量），只改范围，不把派生的成片坐标存回工程。
    return [{ ...source,
      sourceStart: clip.sourceStart + (start - projectStart),
      sourceEnd: clip.sourceEnd - (projectEnd - end) }]
  })
  const subtitles = state.subtitles.flatMap(subtitle => {
    const start = Math.max(subtitle.start, range.start)
    const end = Math.min(subtitle.end, range.end)
    return start < end ? [{ ...subtitle, start: start - range.start, end: end - range.start }] : []
  })
  const audioClips = state.audioClips.flatMap(audio => {
    const start = Math.max(audio.start, range.start)
    const end = Math.min(audioClipEnd(audio), range.end)
    if (start >= end) return []
    return [{ ...audio, start: start - range.start,
      sourceStart: audio.sourceStart + (start - audio.start),
      sourceEnd: audio.sourceEnd - (audioClipEnd(audio) - end) }]
  })
  // 工程没有独立的“尾部空白”字段，实际时长仍由保留内容的最晚结束点决定。
  const duration = Math.max(
    clips.reduce((sum, clip) => sum + (clip.sourceEnd - clip.sourceStart), 0),
    ...subtitles.map(subtitle => subtitle.end),
    ...audioClips.map(audioClipEnd),
  )
  return { clips, subtitles, audioClips, duration }
}

// 固定的两步组合只在副本中计算；这里不提交历史、不改播放器，也不执行任何异步工具。
export function trimProjectWithSubtitle(
  state: Parameters<typeof trimProjectTracks>[0], range: TrimRange, input: SubtitleInput, subtitleId: string,
): (ReturnType<typeof trimProjectTracks> & { subtitle: Subtitle }) | { error: string } {
  const tracks = trimProjectTracks(state, range)
  if (tracks.duration <= 0) return { error: '保留范围没有实际内容，组合修改未应用' } as const
  // HTTP只能按保留区间长度校验；裁后尾部可能是纯空白，必须按实际结果再检查。
  if (!isValidTrimRange(input, tracks.duration)) return { error: '字幕超出裁剪后实际成片范围，组合修改未应用' } as const
  if (tracks.subtitles.length >= 100) return { error: '裁剪后字幕仍有100条，组合修改未应用' } as const
  const subtitle: Subtitle = { id: subtitleId, ...input, fontSize: 36, color: '#ffffff' }
  return { ...tracks, subtitles: [...tracks.subtitles, subtitle], subtitle }
}

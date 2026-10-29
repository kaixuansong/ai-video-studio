import { describe, expect, it } from 'vitest'
import { trimProjectTracks, trimProjectWithSubtitle } from '../trimProject'
import { projectSnapshotSchema, type AudioClip, type Subtitle } from '@/shared/api/editorProjects'

const subtitle = (id: string, start: number, end: number): Subtitle => ({
  id, start, end, text: id, fontSize: 36, color: '#ffffff',
})
const audio = (id: string, start: number, sourceStart: number, sourceEnd: number): AudioClip => ({
  id, assetId: 'music', name: '音乐', duration: 300, volume: .5, start, sourceStart, sourceEnd,
})
const state = () => ({
  clips: [
    { id: 'a', assetId: 'video-a', sourceStart: 0, sourceEnd: 5.04 },
    { id: 'b', assetId: 'video-b', sourceStart: 0, sourceEnd: 5.04 },
  ],
  subtitles: [subtitle('left', 0, .5), subtitle('cross-left', .5, 2),
    subtitle('middle', 3, 4), subtitle('cross-right', 8, 10), subtitle('right', 9, 10)],
  audioClips: [audio('music-a', 0, 20, 40)],
})

describe('成片范围截取：三轨交集与素材映射', () => {
  it('组合先裁三轨再加字幕，新字幕使用裁后0～2秒，原工程不变', () => {
    const before = state(), original = structuredClone(before)
    const result = trimProjectWithSubtitle(before, { start: 1, end: 9 }, { text: '出发', start: 0, end: 2 }, 'new-sub')
    expect(result).not.toHaveProperty('error')
    expect(result).toMatchObject({ duration: 8, subtitle: { id: 'new-sub', text: '出发', start: 0, end: 2, fontSize: 36, color: '#ffffff' } })
    expect('subtitles' in result ? result.subtitles[result.subtitles.length - 1] : null).toEqual({ id: 'new-sub', text: '出发', start: 0, end: 2, fontSize: 36, color: '#ffffff' })
    expect(before).toEqual(original)
  })
  it('裁后实际内容比名义区间短，新字幕越界时整组失败，不返回半份裁剪', () => {
    const before = { clips: [{ id: 'v', assetId: 'a', sourceStart: 0, sourceEnd: 2 }], subtitles: [], audioClips: [] }
    const result = trimProjectWithSubtitle(before, { start: 0, end: 8 }, { text: '越界', start: 3, end: 4 }, 's')
    expect(result).toEqual({ error: '字幕超出裁剪后实际成片范围，组合修改未应用' })
    expect(before.clips[0]!.sourceEnd).toBe(2)
  })
  it('原有100条但裁剪移除后允许新增；裁后仍100条拒绝，输入不变', () => {
    const before = { clips: [{ id: 'v', assetId: 'a', sourceStart: 0, sourceEnd: 5, volume: 0 }],
      subtitles: Array.from({ length: 100 }, (_, i) => subtitle(String(i), 0, 1)), audioClips: [] }
    expect(trimProjectWithSubtitle(before, { start: 0, end: 5 }, { text: '满额', start: 1, end: 2 }, 's')).toEqual({ error: '裁剪后字幕仍有100条，组合修改未应用' })
    const result = trimProjectWithSubtitle(before, { start: 1, end: 4 }, { text: '新字幕', start: 0, end: 2 }, 's')
    expect(result).toMatchObject({ duration: 3, clips: [{ id: 'v', volume: 0 }], subtitles: [{ id: 's' }] })
    expect(before.subtitles).toHaveLength(100)
  })
  it('纯空白范围不能靠新字幕填充成片，拒绝整组', () => {
    expect(trimProjectWithSubtitle({ clips: [], subtitles: [], audioClips: [audio('a', 10, 0, 2)] },
      { start: 2, end: 5 }, { text: '空白', start: 0, end: 1 }, 's')).toEqual({ error: '保留范围没有实际内容，组合修改未应用' })
  })
  it('成片裁剪保留每个视频片段的独立原声音量，不把静音恢复为100%', () => {
    const data = state()
    const result = trimProjectTracks({ ...data, clips: [
      { ...data.clips[0]!, volume: 0 }, { ...data.clips[1]!, volume: .35 },
    ] }, { start: 1, end: 9 })
    expect(result.clips.map(c => c.volume)).toEqual([0, .35])
    expect(result.clips[0]).not.toHaveProperty('projectStart')
  })
  it('两个5.04秒视频保留成片1～9秒，得到8秒，三轨一起前移，输入不变', () => {
    const original = state(), before = structuredClone(original)
    const result = trimProjectTracks(original, { start: 1, end: 9 })
    expect(result.clips[0]).toEqual({ id: 'a', assetId: 'video-a', sourceStart: 1, sourceEnd: 5.04 })
    expect(result.clips[1]!.sourceEnd).toBeCloseTo(3.96)
    expect(result.duration).toBeCloseTo(8)
    expect(result.subtitles.map(s => [s.id, s.start, s.end])).toEqual([
      ['cross-left', 0, 1], ['middle', 2, 3], ['cross-right', 7, 8],
    ])
    expect(result.audioClips).toEqual([audio('music-a', 0, 21, 29)])
    expect(original).toEqual(before)
  })
  it('已裁剪的素材仍按各自源入点计算，不把成片秒数写成素材秒数', () => {
    const result = trimProjectTracks({ clips: [
      { id: 'a', assetId: 'a', sourceStart: 10, sourceEnd: 13 },
      { id: 'b', assetId: 'b', sourceStart: 20, sourceEnd: 25 },
    ], subtitles: [], audioClips: [] }, { start: 2, end: 5 })
    expect(result.clips.map(c => [c.sourceStart, c.sourceEnd])).toEqual([[12, 13], [20, 22]])
    expect(result.duration).toBe(3)
  })
  it('切点按半开区间处理：不生成零时长片段，保留已有ID', () => {
    const result = trimProjectTracks(state(), { start: 5.04, end: 10.08 })
    expect(result.clips).toEqual([{ id: 'b', assetId: 'video-b', sourceStart: 0, sourceEnd: 5.04 }])
  })
  it('短于0.1秒的边缘交集不丢帧段，仍符合保存结构', () => {
    const result = trimProjectTracks(state(), { start: 5, end: 6 })
    expect(result.clips).toHaveLength(2)
    expect(result.clips[0]!.sourceEnd - result.clips[0]!.sourceStart).toBeCloseTo(.04)
    expect(projectSnapshotSchema.safeParse({ assetId: 'video-a', assets: [
      { id: 'video-a', name: 'A', duration: 5.04 }, { id: 'video-b', name: 'B', duration: 5.04 },
    ], selectedClipId: 'a', clips: result.clips, subtitles: result.subtitles, audioClips: result.audioClips }).success).toBe(true)
  })
  it('音频保留源偏移、独立音量及中间空隙，纯音频范围可以没有视频', () => {
    const original = state()
    original.audioClips = [audio('x', 12, 20, 24), { ...audio('y', 18, 30, 36), volume: .2 }]
    const result = trimProjectTracks(original, { start: 14, end: 20 })
    expect(result.clips).toEqual([])
    expect(result.subtitles).toEqual([])
    expect(result.audioClips).toEqual([audio('x', 0, 22, 24), { ...audio('y', 4, 30, 32), volume: .2 }])
    expect(result.duration).toBe(6)
  })
  it('末尾纯空白不另造时长，完全空白返回0交给入口拒绝，不修改原数据', () => {
    const original = { clips: [], subtitles: [], audioClips: [audio('x', 0, 0, 2), audio('y', 10, 0, 2)] }
    expect(trimProjectTracks(original, { start: 1, end: 8 }).duration).toBe(1)
    expect(trimProjectTracks(original, { start: 3, end: 8 })).toEqual({ clips: [], subtitles: [], audioClips: [], duration: 0 })
  })
})

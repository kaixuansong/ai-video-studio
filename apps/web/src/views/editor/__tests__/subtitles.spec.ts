import { describe, expect, it } from 'vitest'
import { projectSnapshotSchema, subtitleSchema, type Subtitle } from '@/shared/api/editorProjects'

const subtitle = (): Subtitle => ({ id: 's1', text: '第一句', start: 1, end: 2, fontSize: 36, color: '#ffffff' })
// 正式字幕绘制已统一到ProjectSubtitleClip，渲染用例在对应测试维护。
describe('字幕数据校验', () => {
  it('旧工程不要求字幕字段，新字幕随项目快照保留', () => {
    const old = { assetId: null, clips: [], selectedClipId: null }
    expect(projectSnapshotSchema.parse(old)).toEqual(old)
    expect(projectSnapshotSchema.parse({ ...old, subtitles: [subtitle()] }).subtitles).toEqual([subtitle()])
    expect(projectSnapshotSchema.safeParse({ ...old, subtitles: [subtitle(), subtitle()] }).success).toBe(false)
  })
  it.each([
    { text: '' }, { text: 'x'.repeat(201) }, { start: -1 }, { start: 2 },
    { end: Infinity }, { end: 720001 }, { fontSize: 11 }, { fontSize: 72.5 }, { color: 'red' },
  ])('外部数据拒绝无效字幕：%o', patch => {
    expect(subtitleSchema.safeParse({ ...subtitle(), ...patch }).success).toBe(false)
  })
})

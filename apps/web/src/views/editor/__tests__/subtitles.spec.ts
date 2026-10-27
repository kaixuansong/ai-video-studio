import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { projectSnapshotSchema, subtitleSchema, type Subtitle } from '@/shared/api/editorProjects'
import SubtitleOverlay from '../SubtitleOverlay.vue'

const subtitle = (): Subtitle => ({ id: 's1', text: '第一句', start: 1, end: 2, fontSize: 36, color: '#ffffff' })
describe('独立字幕数据与渲染', () => {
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
  it('字幕用左闭右开范围判断；相邻切点只显示下一句，跳转不累加时间', async () => {
    const page = mount(SubtitleOverlay, { props: { time: 1, subtitles: [subtitle(), { ...subtitle(), id: 's2', text: '第二句', start: 2, end: 3 }] } })
    expect(page.text()).toBe('第一句')
    await page.setProps({ time: 2 })
    expect(page.text()).toBe('第二句')
    await page.setProps({ time: 3 })
    expect(page.text()).toBe('')
    await page.setProps({ time: 1.5 })
    expect(page.text()).toBe('第一句')
    await page.setProps({ time: null })
    expect(page.text()).toBe('')
    page.unmount()
  })
  it('重叠字幕均可显示；文案插值而非HTML执行，样式只来自校验后的字段', () => {
    const page = mount(SubtitleOverlay, { props: { time: 1.5, subtitles: [
      { ...subtitle(), text: '<img src=x onerror=alert(1)>', color: '#ffcc00', fontSize: 48 },
      { ...subtitle(), id: 's2', text: '第二行' },
    ] } })
    expect(page.findAll('.subtitle-text')).toHaveLength(2)
    expect(page.find('img').exists()).toBe(false)
    expect(page.get('.subtitle-text').attributes('style')).toContain('--subtitle-size: 48')
    expect(page.text()).toContain('<img')
    page.unmount()
  })
})

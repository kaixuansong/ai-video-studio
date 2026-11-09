import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectSubtitleClip } from '../ProjectSubtitleClip'
import type { Subtitle } from '@/shared/api/editorProjects'

const draws: { text: string; x: number; y: number; color: string; font: string }[] = []
const makeContext = () => ({ font: '', fillStyle: '', textAlign: '', textBaseline: '', shadowColor: '', shadowBlur: 0, shadowOffsetY: 0,
  clearRect: vi.fn<() => void>(), measureText: (text: string) => ({ width: [...text].length * 10 }),
  fillText(text: string, x: number, y: number) { draws.push({ text, x, y, color: this.fillStyle, font: this.font }) } })
const subtitles: Subtitle[] = [
  { id: 'a', text: '上层', start: 0, end: 2, fontSize: 36, color: '#ff0000' },
  { id: 'b', text: '下层', start: .5, end: 1.5, fontSize: 48, color: '#00ff00' },
]
beforeEach(() => {
  draws.length = 0
  vi.stubGlobal('OffscreenCanvas', class { context = makeContext(); constructor(public width: number, public height: number) {} getContext() { return this.context } })
  vi.stubGlobal('VideoFrame', class { close() {} })
})
afterEach(() => vi.unstubAllGlobals())
describe('成片字幕透明层', () => {
  it('手动位置用于实际Canvas绘制和克隆，位置按画面比例缩放', async () => {
    for (const height of [540, 720]) {
      const width = height * 16 / 9
      const layer = new ProjectSubtitleClip([{ ...subtitles[0]!, position: { x: .2, y: .3 } }], width, height, 3)
      const copy = await layer.clone()
      await copy.tick(0)
      const draw = draws[draws.length - 1]!
      expect(draw.x).toBeCloseTo(width * .2 + 10)
      expect(draw.y).toBeCloseTo(height * .3 + 36 * height / 720 * .2)
      layer.destroy(); copy.destroy()
    }
  })
  it('相邻切点只显示下一句，向后定位重新显示前一句', async () => {
    const layer = new ProjectSubtitleClip([
      { ...subtitles[0]!, text: '第一句', start: 1, end: 2 },
      { ...subtitles[1]!, text: '第二句', start: 2, end: 3 },
    ], 1280, 720, 4)
    for (const [time, expected] of [[1, ['第一句']], [2, ['第二句']], [3, []], [1.5, ['第一句']]] as const) {
      draws.length = 0
      await layer.tick(time * 1e6)
      expect(draws.map(d => d.text)).toEqual(expected)
    }
    layer.destroy()
  })
  it('重叠按工程顺序向上堆叠，每条字号/颜色独立；结束点不再出现', async () => {
    const layer = new ProjectSubtitleClip(subtitles, 1280, 720, 3)
    await layer.tick(500000)
    expect(draws.map(d => [d.text, d.color, d.font])).toEqual([
      ['下层', '#00ff00', '600 48px system-ui, sans-serif'], ['上层', '#ff0000', '600 36px system-ui, sans-serif'],
    ])
    expect(draws[0]!.y).toBeGreaterThan(draws[1]!.y)
    draws.length = 0; await layer.tick(1500000)
    expect(draws.map(d => d.text)).toEqual(['上层'])
    draws.length = 0; await layer.tick(2000000); expect(draws).toHaveLength(0)
    expect(await layer.tick(3000000)).toEqual({ state: 'done' }); layer.destroy()
  })
  it('显式换行、空行和超长文本换行，不把文本解释成HTML', async () => {
    const layer = new ProjectSubtitleClip([{ ...subtitles[0]!, text: '<b>\n\nABCDEFGHIJK' }], 100, 720, 3)
    await layer.tick(0)
    expect(draws.map(d => d.text)).toEqual(['<b>', '', 'ABCDEFGH', 'IJK'])
    layer.destroy()
  })
  it('clone拥有独立画布，销毁原对象不影响其输出', async () => {
    const layer = new ProjectSubtitleClip(subtitles, 1280, 720, 3), copy = await layer.clone()
    layer.destroy(); await copy.tick(1000000)
    expect(draws).toHaveLength(2); copy.destroy()
  })
})

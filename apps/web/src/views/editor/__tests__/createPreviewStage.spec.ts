import { afterEach, expect, it, vi } from 'vitest'
import { createPreviewStage } from '../createPreviewStage'
import type { IClip } from '@webav/av-cliper'

const media = vi.hoisted(() => ({ render: vi.fn(() => ({ audio: [] })), frame: vi.fn(async () => {}), sprites: [] as { render: (...args: unknown[]) => unknown }[] }))
vi.mock('@webav/av-cliper', () => ({ VisibleSprite: class {
  ready = Promise.resolve()
  rect = { w: 0, h: 0, x: 0, y: 0 }
  time = {}
  constructor(private source: { destroy: () => void }) {}
  preFrame = vi.fn(async () => {})
  render() { return media.render() }
  destroy() { this.source.destroy() }
} }))
vi.mock('@webav/av-canvas', () => ({ AVCanvas: class {
  on() {}
  previewFrame = media.frame
  addSprite = vi.fn(async sprite => { media.sprites.push(sprite) })
  destroy = vi.fn()
} }))
afterEach(() => { media.sprites.length = 0; vi.clearAllMocks() })

it('备帧结束不等于已显示；实际render后才完成交接等待', async () => {
  const stage = createPreviewStage(document.createElement('div'), new AbortController().signal, vi.fn(), vi.fn())
  const source = { ready: Promise.resolve(), meta: { width: 10, height: 10, duration: 1e6 }, destroy: vi.fn() } as unknown as IClip
  await stage.add(source, 0, 1)
  let displayed = false
  const preparing = stage.present(100000).then(() => { displayed = true })
  await Promise.resolve(); await Promise.resolve()
  expect(displayed).toBe(false)
  media.sprites[0]!.render({}, 100000)
  await preparing
  expect(media.render).toHaveBeenCalledOnce()
  expect(displayed).toBe(true)
  stage.destroy()
})

it('离页取消结束绘制等待并按signal拒绝，不遗留悬挂的Promise', async () => {
  const controller = new AbortController()
  const stage = createPreviewStage(document.createElement('div'), controller.signal, vi.fn(), vi.fn())
  const waiting = stage.present(0)
  await Promise.resolve(); await Promise.resolve()
  controller.abort()
  await expect(waiting).rejects.toThrow()
})

import { AVCanvas } from '@webav/av-canvas'
import { VisibleSprite, type IClip } from '@webav/av-cliper'

export const PREVIEW_SIZE = { width: 960, height: 540 }
const us = (seconds: number) => Math.round(seconds * 1e6)

// previewFrame只保证备帧完成，真正绘制发生在库的下一次render。
// 用公开render方法通知交接，不猜测要等几个RAF，也不另建绘制循环。
class PreviewSprite extends VisibleSprite {
  constructor(source: IClip, private onRendered: () => void) { super(source) }
  override render(...args: Parameters<VisibleSprite['render']>) {
    const result = super.render(...args)
    this.onRendered()
    return result
  }
}

// 编辑器预览与实验共用舞台；只负责库对象的归属、布局和释放，不定义工程规则。
export function createPreviewStage(host: HTMLElement, signal: AbortSignal,
  onTime: (time: number) => void, onPaused: () => void) {
  const { width, height } = PREVIEW_SIZE
  const canvas = new AVCanvas(host, { width, height, bgColor: '#080c12' })
  const pending = new Set<{ destroy: () => void }>()
  let disposed = false
  let painted: (() => void) | null = null
  function onRendered() { const complete = painted; painted = null; complete?.() }
  function destroy() {
    if (disposed) return
    disposed = true
    signal.removeEventListener('abort', destroy)
    canvas.destroy()
    onRendered() // 取消时也结束等待，调用方再按signal丢弃结果。
    for (const source of pending) source.destroy()
    pending.clear()
  }
  signal.addEventListener('abort', destroy, { once: true })
  canvas.on('timeupdate', time => onTime(time / 1e6))
  canvas.on('paused', onPaused)

  async function add(source: IClip, offset: number, duration: number, video = false, initialTime = 0, zIndex = 0) {
    pending.add(source)
    await source.ready
    signal.throwIfAborted()
    const sprite = new PreviewSprite(source, onRendered)
    pending.delete(source); pending.add(sprite)
    await sprite.ready
    sprite.interactable = 'disabled'
    sprite.zIndex = zIndex
    sprite.time = { offset: us(offset), duration: us(duration) }
    if (video) {
      const scale = Math.min(width / source.meta.width, height / source.meta.height)
      sprite.rect.w = source.meta.width * scale
      sprite.rect.h = source.meta.height * scale
      sprite.rect.x = (width - sprite.rect.w) / 2
      sprite.rect.y = (height - sprite.rect.h) / 2
    }
    await sprite.preFrame(us(initialTime)) // 在加入舞台前验证/准备画面，不与可见渲染并发取帧。
    signal.throwIfAborted()
    await canvas.addSprite(sprite)
    pending.delete(sprite) // 从此由AVCanvas负责销毁，不再由准备队列持有。
    signal.throwIfAborted()
    return sprite
  }
  async function present(timeUs: number) {
    await canvas.previewFrame(timeUs)
    signal.throwIfAborted()
    await new Promise<void>(resolve => { painted = resolve })
    signal.throwIfAborted()
  }
  return { canvas, add, destroy, present }
}

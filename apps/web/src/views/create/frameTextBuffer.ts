// 每个文字订阅独立持有队列。事件仍逐条解析和去重，只合并对 Vue 的写入。
export function createFrameTextBuffer(append: (text: string) => void) {
  const chunks: string[] = []
  let frame: number | undefined

  function reset() {
    if (frame !== undefined) cancelAnimationFrame(frame)
    frame = undefined
    chunks.length = 0
  }

  function flush() {
    if (!chunks.length) return
    const text = chunks.join('')
    reset()
    append(text)
  }

  function push(text: string) {
    if (!text) return
    chunks.push(text)
    frame ??= requestAnimationFrame(flush)
  }

  return { push, flush, reset }
}

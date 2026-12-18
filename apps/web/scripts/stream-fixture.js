import { createApp, h, nextTick, ref } from 'vue'
import MarkdownText from '../src/components/MarkdownText.vue'
import { createFrameTextBuffer } from '../src/views/create/frameTextBuffer'

export async function measure(batched) {
  const chunks = Array.from({ length: 240 }, (_, i) =>
    ['镜头', '**向前**', '推进，', '小狗', '追球。', '\n'][i % 6])
  let updates = 0
  const content = ref('')
  const app = createApp({
    render: () => h(MarkdownText, {
      content: content.value, onVnodeUpdated: () => { updates++ },
    }),
  })
  app.mount('main')
  const append = text => { content.value += text }
  const buffer = createFrameTextBuffer(append)
  const start = performance.now()
  for (const [index, chunk] of chunks.entries()) {
    // 独立宏任务模拟 120 个增量/秒；两组使用同一时刻表。
    const due = start + (index + 1) * 1000 / 120
    await new Promise(resolve => setTimeout(resolve, Math.max(0, due - performance.now())))
    if (batched) buffer.push(chunk)
    else append(chunk)
  }
  buffer.flush()
  await nextTick()
  const elapsed = performance.now() - start
  if (content.value !== chunks.join('') || document.querySelector('main').querySelectorAll('strong').length !== 40)
    throw new Error('文字或 Markdown 渲染结果不完整')
  app.unmount()
  return { batched, chunks: chunks.length, updates, ms: Math.round(elapsed), updatesPerSec: +(updates * 1000 / elapsed).toFixed(1) }
}

import { createApp, h, nextTick, ref } from 'vue'
import MarkdownText from '../src/components/MarkdownText.vue'
import { createFrameTextBuffer } from '../src/views/create/frameTextBuffer'
import { EventSourceParserStream } from 'eventsource-parser/stream'

export async function replay({ batched, events }) {
  let updates = 0
  const marks = []
  const pending = []
  const latencies = []
  const frameTimes = []
  let monitor
  function monitorFrames(now) {
    frameTimes.push(now)
    monitor = requestAnimationFrame(monitorFrames)
  }
  const content = ref('')
  const app = createApp({
    render: () => h(MarkdownText, { content: content.value, onVnodeUpdated() {
      updates++
      const now = performance.now()
      marks.push(now)
      while (pending[0]?.committed !== undefined) {
        const item = pending.shift()
        latencies.push({ bufferMs: item.committed - item.received, domMs: now - item.received })
      }
    } }),
  })
  app.mount('main')
  const append = text => {
    const now = performance.now()
    for (const item of pending) if (item.committed === undefined) item.committed = now
    content.value += text
  }
  const buffer = createFrameTextBuffer(append)
  const offset = events[0].time
  const start = performance.now()
  monitor = requestAnimationFrame(monitorFrames)
  const wire = new ReadableStream({
    async start(controller) {
      try {
        let i = 0
        const encoder = new TextEncoder()
        while (i < events.length) {
          const due = start + events[i].time - offset
          if (due > performance.now()) await new Promise(resolve => setTimeout(resolve, due - performance.now()))
          // 同时到达的事件放进一个字节块；解析后仍按真实页面的 await reader.read() 逐条交付。
          const now = performance.now()
          let batch = ''
          do {
            batch += 'data: ' + JSON.stringify({ text: events[i].text }) + '\n\n'
            i++
          } while (i < events.length && start + events[i].time - offset <= now)
          controller.enqueue(encoder.encode(batch))
        }
        controller.close()
      } catch (error) { controller.error(error) }
    },
  })
  const reader = wire.pipeThrough(new TextDecoderStream()).pipeThrough(new EventSourceParserStream()).getReader()
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      const { text } = JSON.parse(value.data)
      pending.push({ received: performance.now(), committed: undefined })
      if (batched) buffer.push(text)
      else append(text)
    }
  } finally { reader.releaseLock() }
  buffer.flush()
  await nextTick()
  const elapsed = performance.now() - start
  if (content.value !== events.map(e => e.text).join('')) throw new Error('文字不完整')
  let peak = 0, left = 0
  for (let right = 0; right < marks.length; right++) {
    while (marks[right] - marks[left] >= 1000) left++
    peak = Math.max(peak, right - left + 1)
  }
  const html = document.querySelector('main').innerHTML
  cancelAnimationFrame(monitor)
  const quantile = (values, p) => {
    const sorted = [...values].sort((a, b) => a - b)
    return +(sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)] ?? 0).toFixed(2)
  }
  const durations = frameTimes.slice(1).map((time, i) => time - frameTimes[i])
  if (latencies.length !== events.length) throw new Error('延迟计数与文字增量数量不一致')
  if (latencies.some(x => !Number.isFinite(x.bufferMs) || !Number.isFinite(x.domMs)))
    throw new Error('延迟记录包含无效值')
  app.unmount()
  return { batched, updates, ms: Math.round(elapsed),
    updatesPerSec: +(updates * 1000 / elapsed).toFixed(2), peakOneSecondUpdates: peak,
    bufferMeanMs: +(latencies.reduce((sum, x) => sum + x.bufferMs, 0) / latencies.length).toFixed(2),
    bufferP95Ms: quantile(latencies.map(x => x.bufferMs), .95),
    domP95Ms: quantile(latencies.map(x => x.domMs), .95),
    frameIntervalMedianMs: quantile(durations, .5), html }
}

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

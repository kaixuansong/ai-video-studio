// 不调用模型。生产仅按rAF合并；固定间隔仅注入测试构建，用于复现历史对照。
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
const capture = JSON.parse(await readFile(new URL('../../../docs/measurements/real-text-stream.json', import.meta.url), 'utf8'))
const rafVs12 = process.argv.includes('--raf-vs-12')
const sequence = rafVs12 ? [0, 12, 12, 0, 0, 12] : [25, 20, 16, 20, 16, 25, 16, 25, 20]
let replaced = false
const bundle = await build({
  configFile: false, logLevel: 'error',
  plugins: [{
    name: 'test-only-stream-interval',
    enforce: 'pre',
    transform(code, id) {
      if (!id.replaceAll('\\', '/').endsWith('/views/create/frameTextBuffer.ts')) return
      if (!code.includes('requestAnimationFrame(flush)')) throw new Error('生产缓冲实现已变化，停止测试')
      replaced = true
      return code.replace('let frame: number | undefined', 'let frame: number | undefined\n  let lastWrite = -Infinity')
        .replace('function push(text: string)', `function onFrame(now: number) {
          if (now - lastWrite < globalThis.__streamMinInterval) {
            frame = requestAnimationFrame(onFrame)
            return
          }
          lastWrite = now
          flush()
        }
        function push(text: string)`)
        .replace('requestAnimationFrame(flush)', 'requestAnimationFrame(onFrame)')
    },
  }, vue()],
  define: { 'process.env.NODE_ENV': '"production"' },
  build: { write: false, lib: {
    entry: fileURLToPath(new URL('./stream-fixture.js', import.meta.url)),
    formats: ['iife'], name: 'StreamTest',
  } },
})
if (!replaced) throw new Error('未找到生产缓冲逻辑')
const output = Array.isArray(bundle) ? bundle[0].output : bundle.output
const browser = await chromium.launch({ channel: 'msedge' })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.setContent('<main></main>')
  for (const asset of output.filter(x => x.type === 'asset' && x.fileName.endsWith('.css')))
    await page.addStyleTag({ content: String(asset.source) })
  await page.addScriptTag({ content: output.find(x => x.type === 'chunk').code })
  const results = []
  let expectedHtml
  // 轮换顺序，每种间隔三轮，不按测试结果选择更好看的轮次。
  for (const intervalMs of sequence) {
    const result = await page.evaluate(async ({ intervalMs, events }) => {
      globalThis.__streamMinInterval = intervalMs
      return window.StreamTest.replay({ batched: true, events })
    }, { intervalMs, events: capture.events })
    expectedHtml ??= result.html
    if (result.html !== expectedHtml) throw new Error('最终HTML不一致')
    delete result.html
    results.push({ intervalMs, mode: intervalMs === 0 ? '仅rAF，无最小间隔' : 'rAF+' + intervalMs + 'ms', ...result })
    console.log(JSON.stringify(results.at(-1)))
  }
  const report = { model: capture.model, capturedAt: capture.capturedAt, browser: browser.version(),
    events: capture.events.length, latencyDefinition: '每个非空增量从解析交付到响应式数据提交/组件DOM更新；不是屏幕实际呈现延迟',
    productionUnchanged: true, contentAndHtmlEqual: true, results }
  const name = rafVs12 ? 'stream-raf-vs-12-results.json' : 'stream-interval-results.json'
  await writeFile(new URL('../../../docs/measurements/' + name, import.meta.url), JSON.stringify(report, null, 2))
  console.table(results)
} finally { await browser.close() }

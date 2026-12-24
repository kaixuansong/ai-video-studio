// 读取一次真实模型采样，无网络模型请求。交错回放三组，输出原始结果。
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
const capturePath = new URL('../../../docs/measurements/real-text-stream.json', import.meta.url)
const capture = JSON.parse(await readFile(capturePath, 'utf8'))
const bundle = await build({
  configFile: false, plugins: [vue()], logLevel: 'error',
  define: { 'process.env.NODE_ENV': '"production"' },
  build: { write: false, lib: {
    entry: fileURLToPath(new URL('./stream-fixture.js', import.meta.url)),
    formats: ['iife'], name: 'StreamTest',
  } },
})
const output = Array.isArray(bundle) ? bundle[0].output : bundle.output
const browser = await chromium.launch({ channel: 'msedge' })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.setContent('<main></main>')
  for (const asset of output.filter(item => item.type === 'asset' && item.fileName.endsWith('.css'))) {
    await page.addStyleTag({ content: String(asset.source) })
  }
  await page.addScriptTag({ content: output.find(item => item.type === 'chunk').code })
  const results = []
  let expectedHtml
  for (const batched of [false, true, true, false, false, true]) {
    const result = await page.evaluate(input => window.StreamTest.replay(input), { batched, events: capture.events })
    expectedHtml ??= result.html
    if (result.html !== expectedHtml) throw new Error('两种模式最终HTML不一致')
    delete result.html
    results.push(result)
    console.log(JSON.stringify(result))
  }
  const report = { model: capture.model, capturedAt: capture.capturedAt, browser: browser.version(),
    replayProtocol: 'TextDecoderStream -> EventSourceParserStream -> await reader.read()',
    strategy: 'buffer + rAF only; no minimum interval',
    sampleEvents: capture.events.length, characters: capture.content.length, results, contentAndHtmlEqual: true }
  const path = new URL('../../../docs/measurements/real-text-raf-results.json', import.meta.url)
  await writeFile(path, JSON.stringify(report, null, 2))
  console.table(results)
} finally { await browser.close() }

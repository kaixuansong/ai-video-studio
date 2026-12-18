// pnpm --filter @ai-video-studio/web perf:stream
// 隔离网络和模型延迟，使用生产编译的真实 Markdown 组件对照同一条增量序列。
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from '@playwright/test'
import { fileURLToPath } from 'node:url'

const entry = fileURLToPath(new URL('./stream-fixture.js', import.meta.url))
const bundle = await build({
  configFile: false, plugins: [vue()], logLevel: 'error',
  define: { 'process.env.NODE_ENV': '"production"' },
  build: { write: false, lib: { entry, formats: ['iife'], name: 'StreamTest' } },
})
const output = Array.isArray(bundle) ? bundle[0].output : bundle.output
const browser = await chromium.launch({ channel: 'msedge' })
try {
  const page = await browser.newPage()
  await page.setContent('<main></main>')
  await page.addScriptTag({ content: output.find(item => item.type === 'chunk').code })
  const results = []
  for (const batched of [false, true, true, false, false, true]) {
    results.push(await page.evaluate(flag => window.StreamTest.measure(flag), batched))
  }
  console.table(results)
} finally {
  await browser.close()
}

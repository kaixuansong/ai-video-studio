// 手动诊断：在apps/web启动Vite后执行 node e2e/check-webav-preview.mjs。
// 不进入默认E2E；只读本地MP4，API全部拦截，不调用模型或修改用户项目。
import { chromium, expect } from '@playwright/test'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const baseURL = process.env.PREVIEW_LAB_URL ?? 'http://127.0.0.1:5176'
const output = new URL('../node_modules/.cache/webav-preview-check/', import.meta.url)
await mkdir(output, { recursive: true })
const files = {
  a: await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url)),
  b: await readFile(new URL('../public/mock/demo916-video.mp4', import.meta.url)),
}
const browser = await chromium.launch({ channel: 'msedge', headless: true })
const results = []
try {
  for (const mode of ['mediabunny', 'webav', 'streaming']) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
    const page = await context.newPage(), errors = [], blocked = []
    page.on('pageerror', error => errors.push(error.message))
    const project = { id: 'preview-lab-check', name: '仅内存预览对照', version: 1, snapshot: {
      assetId: 'a', assets: [{ id: 'a', name: 'A', duration: 6.08 }, { id: 'b', name: 'B', duration: 6.08 }],
      clips: [{ id: 'a1', assetId: 'a', sourceStart: .4, sourceEnd: 2.4 },
        { id: 'b1', assetId: 'b', sourceStart: .6, sourceEnd: 2.6 },
        { id: 'a2', assetId: 'a', sourceStart: 2.4, sourceEnd: 4.4 }], selectedClipId: 'a1', subtitles: [], audioClips: [],
    } }
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
      const request = route.request(), path = new URL(request.url()).pathname
      if (request.method() === 'GET') {
        if (path === '/api/projects/preview-lab-check') { await route.fulfill({ json: project }); return }
        if (path === '/api/projects') { await route.fulfill({ json: [{ id: project.id, name: project.name, updatedAt: '2026-11-04T00:00:00Z' }] }); return }
        if (path === '/api/editor-agent/projects/preview-lab-check/generations') { await route.fulfill({ json: [] }); return }
        const id = /^\/api\/assets\/(a|b)\/file$/.exec(path)?.[1]
        if (id) {
          const bytes = files[id], range = /bytes=(\d+)-(\d*)/.exec(request.headers().range ?? '')
          const start = range ? Number(range[1]) : 0
          const end = range?.[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1
          await route.fulfill({ status: range ? 206 : 200, contentType: 'video/mp4', body: bytes.subarray(start, end + 1),
            headers: { 'Accept-Ranges': 'bytes', ...(range ? { 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } : {}) } })
          return
        }
      }
      blocked.push(`${request.method()} ${path}`)
      await route.abort()
    })
    await page.addInitScript(() => {
      window.__previewCheck = { draws: [], measures: [], decoders: [], contexts: [], audio: [] }
      const state = window.__previewCheck
      const Decoder = VideoDecoder
      window.VideoDecoder = class extends Decoder { constructor(config) { super(config); state.decoders.push(this) } }
      const Audio = AudioContext
      window.AudioContext = class extends Audio { constructor(options) { super(options); state.contexts.push(this) } }
      const start = AudioBufferSourceNode.prototype.start
      AudioBufferSourceNode.prototype.start = function (...args) {
        const pcm = this.buffer?.getChannelData(0)
        state.audio.push({ at: performance.now(), when: args[0] ?? 0, duration: this.buffer?.duration ?? 0,
          peak: pcm ? pcm.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0) : 0 })
        return start.apply(this, args)
      }
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) if (entry.name.startsWith('editor-switch:')) {
          state.measures.push({ name: entry.name, duration: entry.duration, detail: entry.detail })
        }
      }).observe({ type: 'measure' })
      const draw = CanvasRenderingContext2D.prototype.drawImage
      CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
        // 记录真正画到预览上的源VideoFrame，排除960×540的字幕画面。
        if (this.canvas.closest('.canvas-host') && source instanceof VideoFrame && source.displayWidth !== 960) {
          state.draws.push({ at: performance.now(), width: source.displayWidth, height: source.displayHeight, timestamp: source.timestamp })
        }
        return draw.call(this, source, ...args)
      }
    })
    try {
        await page.goto(`${baseURL}/labs/webav-preview`)
        await page.locator('.reader').selectOption(mode)
        await page.locator('.prepare').click()
        await expect(page.locator('.play')).toBeEnabled({ timeout: 30000 })
        await page.evaluate(() => { window.__previewCheck.draws = []; window.__previewCheck.audio = [] })
        await page.locator('.play').click()
        await expect.poll(async () => Number((await page.locator('.clock').textContent()).split('/')[0]), { timeout: 14000 }).toBeGreaterThan(5.8)
        // 已到片尾时按钮已变成播放，不能误点击重播污染采样。
        if ((await page.locator('.play').textContent()).trim() === '暂停') await page.locator('.play').click()
        const samples = await page.evaluate(() => ({ draws: window.__previewCheck.draws, audio: window.__previewCheck.audio }))
        const groups = []
        for (const draw of samples.draws) {
          const key = `${draw.width}x${draw.height}`
          let group = groups.at(-1)
          if (!group || group.key !== key) { group = { key, first: draw.at, last: draw.at, draws: 0, frames: 0, timestamp: -1 }; groups.push(group) }
          group.last = draw.at; group.draws++
          if (draw.timestamp !== group.timestamp) { group.frames++; group.timestamp = draw.timestamp }
        }
        expect(groups.map(g => g.key)).toEqual(['1280x720', '720x1280', '1280x720'])
        const gaps = groups.slice(1).map((group, index) => group.first - groups[index].last)
        expect(samples.audio.some(chunk => chunk.peak > 0)).toBe(true)
        await page.locator('.transport button').filter({ hasText: '定位 B 中间' }).click()
        await expect(page.locator('.play')).toBeEnabled()
        await expect.poll(async () => Number((await page.locator('.clock').textContent()).split('/')[0])).toBe(3)
        // 另查时间准确性：成片3秒应对应B源1.6秒，不因画面流畅就忽略源时间偏移。
        // 只采中上部画面，避开字幕；邻近时间对照只是诊断，不用常量修补库。
        const timeCheck = await page.evaluate(async () => {
          const target = document.querySelector('.canvas-host canvas'), ctx = target.getContext('2d')
          const points = []
          for (let y = .1; y <= .65; y += .05) for (let x = .1; x <= .9; x += .05) {
            points.push([Math.round((960 - 540 * 720 / 1280) / 2 + x * 540 * 720 / 1280), Math.round(y * 540)])
          }
          const expected = points.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data).slice(0, 3))
          const video = document.createElement('video'), canvas = document.createElement('canvas')
          canvas.width = 960; canvas.height = 540
          const draw = canvas.getContext('2d'), offsets = [-.125, -1 / 12, -1 / 24, 0, 1 / 24, 1 / 12, .125], scores = []
          video.muted = true; video.preload = 'auto'
          try {
            await new Promise((resolve, reject) => { video.onloadedmetadata = resolve; video.onerror = reject; video.src = '/mock/demo916-video.mp4' })
            for (const offset of offsets) {
              await new Promise(resolve => { video.onseeked = resolve; video.currentTime = 1.6 + offset })
              draw.fillStyle = '#080c12'; draw.fillRect(0, 0, 960, 540)
              draw.drawImage(video, (960 - 540 * 720 / 1280) / 2, 0, 540 * 720 / 1280, 540)
              let difference = 0
              points.forEach(([x, y], index) => {
                const actual = draw.getImageData(x, y, 1, 1).data
                for (let c = 0; c < 3; c++) difference += Math.abs(actual[c] - expected[index][c])
              })
              scores.push({ offset, meanRGBDifference: difference / (points.length * 3) })
            }
            return { sourceTime: 1.6, scores, best: [...scores].sort((a, b) => a.meanRGBDifference - b.meanRGBDifference)[0] }
          } finally { video.pause(); video.removeAttribute('src'); video.load() }
        })
        await page.screenshot({ path: fileURLToPath(new URL(`${mode}.png`, output)) })
        await page.locator('.release').click()
        await expect(page.locator('.canvas-host canvas')).toHaveCount(0)
        await page.waitForTimeout(100) // 只检查清理后晚到工作，不用作耗时测量。
        const resources = await page.evaluate(() => ({ decoderStates: window.__previewCheck.decoders.map(d => d.state),
          audioContextStates: window.__previewCheck.contexts.map(c => c.state) }))
        expect(resources.decoderStates.every(state => state === 'closed')).toBe(true)
        results.push({ mode, groups, gaps, audioChunks: samples.audio.length, timeCheck, resources, errors, blocked })
      expect(errors).toEqual([])
      expect(blocked).toEqual([])
    } finally { await context.close() }
  }
  await writeFile(new URL('results.json', output), JSON.stringify(results, null, 2))
  console.log(JSON.stringify(results, null, 2))
} finally { await browser.close() }

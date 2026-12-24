// 对比长对话场景下「全量 v-for 渲染」与「vue-virtual-scroller 动态高度虚拟滚动」的实际页面开销。
// 使用真实 CreatePage.vue + ConversationList.vue 生产构建，仅本地 mock API 与本地静态媒体，不访问数据库或付费模型。
import { build } from 'vite'
import vue from '@vitejs/plugin-vue'
import { chromium } from '@playwright/test'
import http from 'node:http'
import { readFile, writeFile, stat } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
const webRoot = resolve(__dirname, '..')
const cacheRoot = join(webRoot, 'node_modules', '.cache', 'virtual-scroll-perf')
const sampleVideoPath = join(webRoot, 'public', 'mock', 'demo-video.mp4')
const sampleVideoBuffer = await readFile(sampleVideoPath)

function makeSvgImage(index) {
  const hue = (index * 37) % 360
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360">` +
    `<rect width="640" height="360" fill="hsl(${hue}, 45%, 88%)"/>` +
    `<text x="320" y="185" font-size="28" text-anchor="middle" fill="#234">Reference Frame #${index}</text>` +
    `</svg>`,
  )
}

function buildConversationDetail(id, turnCount) {
  const baseTime = Date.parse('2026-12-20T08:00:00.000Z')
  const turns = []
  for (let i = 0; i < turnCount; i++) {
    const n = i + 1
    const createdAt = new Date(baseTime + i * 60_000).toISOString()
    const updatedAt = new Date(baseTime + i * 60_000 + 25_000).toISOString()
    const turnId = `turn-${n}`
    const kind = i % 5
    const hasVideo = kind === 2 || kind === 4
    const hasRefImage = kind === 1 || kind === 2 || kind === 4
    const hasUserImage = kind === 1 || kind === 4
    const ratio = kind === 4 ? '9:16' : '16:9'
    const refAssetId = hasRefImage ? `img-ref-${n}` : null
    const userImgAssetId = hasUserImage ? `img-user-${n}` : null
    const videoAssetId = hasVideo ? `video-${n}` : null
    const taskId = hasVideo ? `task-${n}` : null

    const steps = []
    if (hasRefImage) {
      steps.push({
        id: `step-img-${n}`,
        action: 'prepare_image',
        text: `第 ${n} 轮参考图已生成，突出主体光影与构图比例。`,
        status: 'succeeded',
        assetId: refAssetId,
        approvedAt: updatedAt,
      })
    }
    if (hasVideo) {
      steps.push({
        id: `step-vid-${n}`,
        action: 'generate_video',
        text: `已按第 ${n} 轮确认方案提交 4 秒 480p 视频生成并完成落盘。`,
        status: 'succeeded',
        taskId,
      })
    }

    const planMarkdown = [
      `### 第 ${n} 轮分镜方案：社区咖啡馆晨间片段`,
      '',
      `- **景别与运镜**：中近景缓慢推进，镜头沿吧台木纹轻推至咖啡杯特写。`,
      `- **光影氛围**：清晨斜射暖光穿过百叶窗，蒸汽在逆光中轻微升腾。`,
      `- **节奏说明**：前 2 秒交代环境细节，后 2 秒聚焦拉花倾倒动作，画面保持稳定。`,
      kind === 0 ? `- **补充说明**：当前先给出文字分镜确认主体和节奏，确认后再生成参考图与视频。` : '',
    ].filter(Boolean).join('\n')

    turns.push({
      id: turnId,
      prompt: `第 ${n} 轮需求：请帮我设计并调整社区咖啡馆 4 秒镜头（${ratio}），强化清晨暖光、木质吧台细节和镜头推近的层次感。`,
      mode: 'agent',
      ratio,
      createdAt,
      firstFrameAssetId: userImgAssetId,
      assistantContent: planMarkdown,
      generationPrompt: hasVideo ? `Morning sunlight in a cozy neighborhood cafe, smooth dolly-in shot, latte art pouring, warm film tone, turn ${n}` : null,
      imagePrompt: hasRefImage ? `Cozy cafe counter morning sunlight, latte cup close-up, warm cinematic still frame, turn ${n}` : null,
      referenceImage: hasRefImage
        ? { turnId, status: 'succeeded', assetId: refAssetId, errorMessage: null }
        : null,
      action: hasVideo ? 'generate_video' : hasRefImage ? 'prepare_image' : 'reply',
      executionState: hasVideo ? 'submitted' : 'idle',
      executionError: null,
      resultSummary: hasVideo ? `第 ${n} 轮成片已完成：主体构图稳定，光线和运镜节奏符合预期，可直接带入工作台二次剪辑。` : null,
      resultSummaryError: null,
      resultSummaryState: hasVideo ? 'completed' : 'idle',
      canSummarizeResult: false,
      resultReview: null,
      imageObservation: null,
      videoReference: null,
      isImageReply: false,
      run: {
        turnId,
        status: hasVideo ? 'completed' : 'needs_input',
        policy: { maxImages: 1, maxVideos: 1, maxDecisions: 4, duration: 4, resolution: '480p' },
        decisionCount: hasVideo ? 3 : hasRefImage ? 2 : 1,
        stopRequested: false,
        message: planMarkdown,
        createdAt,
        updatedAt,
        steps,
      },
      generationTasks: hasVideo
        ? [{
            id: taskId,
            status: 'succeeded',
            ratio,
            duration: 4,
            resolution: '480p',
            videoUrl: null,
            errorMessage: null,
            createdAt,
            asset: { id: videoAssetId },
          }]
        : [],
    })
  }
  return {
    id,
    title: `长对话性能测试（${turnCount} 轮）`,
    createdAt: new Date(baseTime).toISOString(),
    updatedAt: new Date(baseTime + turnCount * 60_000).toISOString(),
    turns,
  }
}

const conversations = {
  'perf-50': buildConversationDetail('perf-50', 50),
  'perf-100': buildConversationDetail('perf-100', 100),
}

const disableVirtualScrollPlugin = {
  name: 'disable-virtual-scroll-baseline',
  enforce: 'pre',
  transform(code, id) {
    if (id.replace(/\\/g, '/').endsWith('/src/views/create/ConversationList.vue')) {
      const replaced = code.replace('v-if="items.length < 20"', 'v-if="true"')
      if (replaced === code) throw new Error('未能替换 ConversationList.vue 的虚拟滚动分支')
      return replaced
    }
    return null
  },
}

async function buildBundle(mode) {
  const outDir = join(cacheRoot, mode)
  await build({
    root: webRoot,
    configFile: false,
    logLevel: 'error',
    plugins: [vue(), ...(mode === 'plain' ? [disableVirtualScrollPlugin] : [])],
    resolve: { alias: { '@': join(webRoot, 'src') } },
    build: { outDir, emptyOutDir: true },
  })
  return outDir
}

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
}

function createAppServer(distDir) {
  const stats = { imageRequests: 0, videoRequests: 0, uniqueVideoAssets: new Set(), uniqueImageAssets: new Set() }
  const resetStats = () => {
    stats.imageRequests = 0
    stats.videoRequests = 0
    stats.uniqueVideoAssets.clear()
    stats.uniqueImageAssets.clear()
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const pathname = url.pathname

    if (pathname === '/api/auth/me') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ user: { id: 'perf-user', username: 'perf-tester', role: 'user', videoCredits: 99 } }))
      return
    }
    if (pathname === '/api/conversations') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(Object.values(conversations).map(c => ({ id: c.id, title: c.title, updatedAt: c.updatedAt }))))
      return
    }
    if (pathname.startsWith('/api/conversations/')) {
      const id = decodeURIComponent(pathname.slice('/api/conversations/'.length))
      const detail = conversations[id]
      if (!detail) {
        res.writeHead(404)
        res.end('Not Found')
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(detail))
      return
    }
    if (pathname.startsWith('/api/assets/') && pathname.endsWith('/file')) {
      const assetId = pathname.slice('/api/assets/'.length, -'/file'.length)
      if (assetId.startsWith('img-')) {
        stats.imageRequests++
        stats.uniqueImageAssets.add(assetId)
        const num = Number(assetId.split('-').pop()) || 1
        const svg = makeSvgImage(num)
        res.writeHead(200, {
          'Content-Type': 'image/svg+xml',
          'Content-Length': svg.length,
          'Cache-Control': 'no-store',
        })
        res.end(svg)
        return
      }
      if (assetId.startsWith('video-')) {
        stats.videoRequests++
        stats.uniqueVideoAssets.add(assetId)
        const total = sampleVideoBuffer.length
        const range = req.headers.range
        if (range) {
          const match = /bytes=(\d+)-(\d*)/.exec(range)
          const start = match ? Number(match[1]) : 0
          const end = match && match[2] ? Math.min(Number(match[2]), total - 1) : total - 1
          const chunk = sampleVideoBuffer.subarray(start, end + 1)
          res.writeHead(206, {
            'Content-Type': 'video/mp4',
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': chunk.length,
            'Cache-Control': 'no-store',
          })
          res.end(chunk)
          return
        }
        res.writeHead(200, {
          'Content-Type': 'video/mp4',
          'Accept-Ranges': 'bytes',
          'Content-Length': total,
          'Cache-Control': 'no-store',
        })
        res.end(sampleVideoBuffer)
        return
      }
    }

    // 静态资源或 SPA 路由回退
    let filePath = join(distDir, pathname === '/' ? 'index.html' : pathname)
    try {
      const info = await stat(filePath)
      if (info.isDirectory()) filePath = join(distDir, 'index.html')
    } catch {
      filePath = join(distDir, 'index.html')
    }
    const content = await readFile(filePath)
    const ext = extname(filePath)
    res.writeHead(200, { 'Content-Type': mimeTypes[ext] ?? 'application/octet-stream' })
    res.end(content)
  })

  return new Promise(resolveServer => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolveServer({
        url: `http://127.0.0.1:${addr.port}`,
        stats,
        resetStats,
        close: () => new Promise(r => server.close(r)),
      })
    })
  })
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : +((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2)
}

function quantile(values, p) {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return +(sorted[Math.max(0, Math.ceil(sorted.length * p) - 1)]).toFixed(2)
}

async function runSingleTrial(browser, server, { mode, conversationId }) {
  server.resetStats()
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await context.newPage()
  const consoleErrors = []
  page.on('pageerror', err => consoleErrors.push(err.message))

  try {
    const navStart = performance.now()
    await page.goto(`${server.url}/create?conversationId=${conversationId}`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.conversation', { timeout: 15_000 })
    // 等待两帧渲染稳定，让 DynamicScroller 完成首屏高度测量
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120)))))
    const navToReadyMs = Math.round(performance.now() - navStart)

    const initial = await page.evaluate(convId => {
      const apiEntries = performance.getEntriesByType('resource').filter(e => e.name.includes(`/api/conversations/${convId}`))
      const apiEnd = apiEntries.length ? apiEntries[apiEntries.length - 1].responseEnd : null
      const area = document.querySelector('.generation-area')
      return {
        apiResponseEndMs: apiEnd ? Math.round(apiEnd) : null,
        domNodes: document.querySelectorAll('*').length,
        renderedTurns: document.querySelectorAll('.conversation').length,
        mountedVideos: document.querySelectorAll('video').length,
        mountedImages: document.querySelectorAll('img').length,
        scrollHeight: area ? Math.round(area.scrollHeight) : 0,
        clientHeight: area ? Math.round(area.clientHeight) : 0,
        jsHeapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(2) : null,
      }
    }, conversationId)

    const initialMediaRequests = {
      imageAssetsLoaded: server.stats.uniqueImageAssets.size,
      videoAssetsLoaded: server.stats.uniqueVideoAssets.size,
    }

    // 模拟用户从顶部连续滚到底部（分 24 步推进，每步采样帧间隔与 DOM 节点数）
    const scrollResult = await page.evaluate(async () => {
      const area = document.querySelector('.generation-area')
      if (!area) throw new Error('未找到 .generation-area')
      const frameTimes = []
      let monitoring = true
      function tick(now) {
        frameTimes.push(now)
        if (monitoring) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)

      const samples = []
      const steps = 24
      const t0 = performance.now()
      for (let step = 1; step <= steps; step++) {
        const maxTop = Math.max(0, area.scrollHeight - area.clientHeight)
        area.scrollTop = Math.round((maxTop * step) / steps)
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        samples.push({
          domNodes: document.querySelectorAll('*').length,
          renderedTurns: document.querySelectorAll('.conversation').length,
          mountedVideos: document.querySelectorAll('video').length,
          mountedImages: document.querySelectorAll('img').length,
        })
      }
      // 滚到底部后再等两帧稳定
      area.scrollTop = area.scrollHeight
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 80))))
      const elapsedMs = Math.round(performance.now() - t0)
      monitoring = false

      const durations = frameTimes.slice(1).map((t, i) => t - frameTimes[i])
      return {
        elapsedMs,
        durations,
        maxDomNodes: Math.max(...samples.map(s => s.domNodes)),
        maxRenderedTurns: Math.max(...samples.map(s => s.renderedTurns)),
        maxMountedVideos: Math.max(...samples.map(s => s.mountedVideos)),
        bottomDomNodes: document.querySelectorAll('*').length,
        bottomRenderedTurns: document.querySelectorAll('.conversation').length,
        bottomMountedVideos: document.querySelectorAll('video').length,
        bottomMountedImages: document.querySelectorAll('img').length,
        jsHeapAfterScrollMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(2) : null,
      }
    })

    // 校验 locate 跳转到历史深处目标轮次（第 45 轮）是否落入可视区域
    let locateVerified = null
    if (mode === 'virtual' && conversationId === 'perf-50') {
      const locatePage = await context.newPage()
      try {
        await locatePage.goto(`${server.url}/create?conversationId=perf-50&turnId=turn-45`, { waitUntil: 'domcontentloaded' })
        await locatePage.waitForSelector('.conversation', { timeout: 10_000 })
        await locatePage.evaluate(() => new Promise(r => setTimeout(r, 500)))
        locateVerified = await locatePage.evaluate(() => {
          const area = document.querySelector('.generation-area')
          const target = document.getElementById('turn-turn-45')
          const visibleIds = Array.from(document.querySelectorAll('.conversation')).map(el => el.id)
          if (!area || !target) return { ok: false, scrollTop: area?.scrollTop ?? -1, scrollHeight: area?.scrollHeight ?? -1, visibleIds }
          const a = area.getBoundingClientRect()
          const t = target.getBoundingClientRect()
          return { ok: t.bottom > a.top && t.top < a.bottom, scrollTop: Math.round(area.scrollTop), visibleIds }
        })
      } finally {
        await locatePage.close()
      }
    }

    if (consoleErrors.length) {
      throw new Error(`页面存在运行时错误: ${consoleErrors.join('; ')}`)
    }

    const durations = scrollResult.durations
    return {
      mode,
      conversationId,
      navToReadyMs,
      domNodesInitial: initial.domNodes,
      renderedTurnsInitial: initial.renderedTurns,
      mountedVideosInitial: initial.mountedVideos,
      mountedImagesInitial: initial.mountedImages,
      imageAssetsRequestedInitial: initialMediaRequests.imageAssetsLoaded,
      videoAssetsRequestedInitial: initialMediaRequests.videoAssetsLoaded,
      domNodesMaxDuringScroll: scrollResult.maxDomNodes,
      renderedTurnsMaxDuringScroll: scrollResult.maxRenderedTurns,
      mountedVideosMaxDuringScroll: scrollResult.maxMountedVideos,
      domNodesBottom: scrollResult.bottomDomNodes,
      renderedTurnsBottom: scrollResult.bottomRenderedTurns,
      mountedVideosBottom: scrollResult.bottomMountedVideos,
      scrollFrameMedianMs: quantile(durations, 0.5),
      scrollFrameP95Ms: quantile(durations, 0.95),
      scrollFrameMaxMs: quantile(durations, 1),
      droppedFramesOver33ms: durations.filter(d => d > 33.4).length,
      jsHeapInitialMB: initial.jsHeapMB,
      jsHeapAfterScrollMB: scrollResult.jsHeapAfterScrollMB,
      ...(locateVerified !== null ? { locateTurn45Visible: locateVerified } : {}),
    }
  } finally {
    await context.close()
  }
}

console.log('正在构建对比生产包（virtual vs plain）...')
const virtualDist = await buildBundle('virtual')
const plainDist = await buildBundle('plain')

const virtualServer = await createAppServer(virtualDist)
const plainServer = await createAppServer(plainDist)
const browser = await chromium.launch({
  channel: 'msedge',
  args: ['--enable-precise-memory-info'],
})

try {
  const allResults = []
  for (const conversationId of ['perf-50', 'perf-100']) {
    // 交错运行 3 轮，降低系统波动偏差
    for (const mode of ['plain', 'virtual', 'virtual', 'plain', 'plain', 'virtual']) {
      const server = mode === 'virtual' ? virtualServer : plainServer
      const result = await runSingleTrial(browser, server, { mode, conversationId })
      allResults.push(result)
      console.log(JSON.stringify(result))
    }
  }

  const summarize = (conversationId, mode) => {
    const rows = allResults.filter(r => r.conversationId === conversationId && r.mode === mode)
    return {
      conversationId,
      mode,
      runs: rows.length,
      navToReadyMs: median(rows.map(r => r.navToReadyMs)),
      domNodesInitial: median(rows.map(r => r.domNodesInitial)),
      renderedTurnsInitial: median(rows.map(r => r.renderedTurnsInitial)),
      mountedVideosInitial: median(rows.map(r => r.mountedVideosInitial)),
      mountedImagesInitial: median(rows.map(r => r.mountedImagesInitial)),
      videoAssetsRequestedInitial: median(rows.map(r => r.videoAssetsRequestedInitial)),
      imageAssetsRequestedInitial: median(rows.map(r => r.imageAssetsRequestedInitial)),
      domNodesMaxDuringScroll: median(rows.map(r => r.domNodesMaxDuringScroll)),
      renderedTurnsMaxDuringScroll: median(rows.map(r => r.renderedTurnsMaxDuringScroll)),
      mountedVideosMaxDuringScroll: median(rows.map(r => r.mountedVideosMaxDuringScroll)),
      scrollFrameP95Ms: median(rows.map(r => r.scrollFrameP95Ms)),
      scrollFrameMaxMs: median(rows.map(r => r.scrollFrameMaxMs)),
      droppedFramesOver33ms: median(rows.map(r => r.droppedFramesOver33ms)),
      jsHeapInitialMB: rows[0].jsHeapInitialMB === null ? null : median(rows.map(r => r.jsHeapInitialMB)),
      jsHeapAfterScrollMB: rows[0].jsHeapAfterScrollMB === null ? null : median(rows.map(r => r.jsHeapAfterScrollMB)),
    }
  }

  const summary = [
    summarize('perf-50', 'plain'),
    summarize('perf-50', 'virtual'),
    summarize('perf-100', 'plain'),
    summarize('perf-100', 'virtual'),
  ]

  console.log('\n=== 中位数汇总 ===')
  console.table(summary)

  const report = {
    measuredAt: new Date().toISOString(),
    browser: `msedge ${browser.version()}`,
    viewport: '1440x900',
    methodology: 'Production build of real CreatePage.vue + ConversationList.vue; interleaved 3 runs per mode in fresh browser contexts; local mock API & sample MP4/SVG assets; no DB or real model calls.',
    scenarios: {
      'perf-50': { turns: 50, videoTurns: 20, imageTurns: 30 },
      'perf-100': { turns: 100, videoTurns: 40, imageTurns: 60 },
    },
    summary,
    rawResults: allResults,
  }

  const outPath = resolve(webRoot, '../../docs/measurements/virtual-scroll-results.json')
  await writeFile(outPath, JSON.stringify(report, null, 2))
  console.log(`\n已写入测量结果：${outPath}`)
} finally {
  await browser.close()
  await virtualServer.close()
  await plainServer.close()
}

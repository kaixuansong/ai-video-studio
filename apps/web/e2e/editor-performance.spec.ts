import { readFile, writeFile } from 'node:fs/promises'
import { cpus, totalmem } from 'node:os'
import { test, expect } from '@playwright/test'
import type { EditorProject } from '../src/shared/api/editorProjects'

type Draw = { at: number; sourceUs: number; shape: string; batch: number }
type Sample = { frames: number[]; longTasks: number[]; mutations: Record<string, number>; elapsed: number;
  draws: Draw[]; releasedAt: number | null; settledAt: number | null }
type Probe = { begin: () => void; end: () => Sample; release: () => void; settled: () => boolean; codecs: () => string[] }
declare global { interface Window { __editorProbe: Probe } }

const fixture: EditorProject = { id: 'performance-fixture', name: '性能基线临时工程', version: 1, snapshot: {
  assetId: 'landscape', assets: [
    { id: 'landscape', name: '横屏示例.mp4', duration: 6.08 },
    { id: 'portrait', name: '竖屏示例.mp4', duration: 6.08 },
  ], selectedClipId: 'v0',
  clips: Array.from({ length: 20 }, (_, i) => ({ id: `v${i}`, assetId: i % 2 ? 'portrait' : 'landscape', sourceStart: 0, sourceEnd: 1 })),
  subtitles: Array.from({ length: 20 }, (_, i) => ({ id: `s${i}`, text: `字幕${i}`, start: i, end: i + .6, fontSize: 36, color: '#ffffff' })),
  audioClips: Array.from({ length: 10 }, (_, i) => ({ id: `a${i}`, assetId: 'music', name: '临时静音.wav', duration: 3,
    start: i * 2, sourceStart: 0, sourceEnd: 1, volume: .5 })),
} }

test('固定20视频片段/20字幕/10音频的生产运行时基线', async ({ page, browser }, info) => {
  const videos = await Promise.all(['demo-video.mp4', 'demo916-video.mp4'].map(name => readFile(new URL(`../public/mock/${name}`, import.meta.url))))
  // 测试内存WAV，不上传、保存或修改用户音频。
  const music = Buffer.alloc(44 + 8000 * 3 * 2)
  music.write('RIFF'); music.writeUInt32LE(music.length - 8, 4); music.write('WAVEfmt ', 8)
  music.writeUInt32LE(16, 16); music.writeUInt16LE(1, 20); music.writeUInt16LE(1, 22)
  music.writeUInt32LE(8000, 24); music.writeUInt32LE(16000, 28); music.writeUInt16LE(2, 32); music.writeUInt16LE(16, 34)
  music.write('data', 36); music.writeUInt32LE(music.length - 44, 40)
  let project = structuredClone(fixture)
  const blocked: string[] = [], errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (path === '/api/projects' && request.method() === 'GET') {
      await route.fulfill({ json: [{ id: project.id, name: project.name, updatedAt: '2026-11-02T00:00:00Z' }] }); return
    }
    if (path === `/api/projects/${project.id}`) {
      if (request.method() === 'GET') { await route.fulfill({ json: project }); return }
      if (request.method() === 'PUT') {
        project = { ...request.postDataJSON(), id: project.id, version: project.version + 1 }
        await route.fulfill({ json: project }); return
      }
    }
    if (path === '/api/conversations' && request.method() === 'GET') { await route.fulfill({ json: [] }); return }
    if (path === '/api/editor-agent/projects/performance-fixture/generations' && request.method() === 'GET') {
      await route.fulfill({ json: [] }); return
    }
    const files: Record<string, Buffer> = { landscape: videos[0]!, portrait: videos[1]!, music }
    const id = /^\/api\/assets\/(landscape|portrait|music)\/file$/.exec(path)?.[1]
    if (id && request.method() === 'GET') {
      const body = files[id]!, range = /bytes=(\d+)-(\d*)/.exec(request.headers().range ?? '')
      const contentType = id === 'music' ? 'audio/wav' : 'video/mp4'
      if (!range) { await route.fulfill({ body, contentType, headers: { 'Accept-Ranges': 'bytes' } }); return }
      const from = Number(range[1]), to = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1
      await route.fulfill({ status: 206, body: body.subarray(from, to + 1), contentType,
        headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${from}-${to}/${body.length}` } }); return
    }
    blocked.push(`${request.method()} ${path}`); await route.abort()
  })

  await page.addInitScript(() => {
    // 只在测量浏览器中观察WebCodecs生命周期。WeakRef不强行保活解码器。
    const decoders: WeakRef<VideoDecoder>[] = []
    const NativeDecoder = window.VideoDecoder
    window.VideoDecoder = class extends NativeDecoder {
      constructor(init: VideoDecoderInit) { super(init); decoders.push(new WeakRef(this)) }
    }
    let frame = 0, previous = 0, started = 0, observing = false
    let sample: Sample
    // 仅注入测量浏览器，观察主画布实际提交的视频帧，不改生产播放器。
    // 固定横/竖素材的尺寸不同于960×540字幕层；此筛选只适用于本夹具。
    let batch = 0
    const fill = CanvasRenderingContext2D.prototype.fillRect
    CanvasRenderingContext2D.prototype.fillRect = function(...args: Parameters<typeof fill>) {
      if (this.canvas instanceof HTMLCanvasElement && this.canvas.closest('.project-canvas-host')
        && args[0] === 0 && args[1] === 0 && args[2] === this.canvas.width && args[3] === this.canvas.height) batch++
      return Reflect.apply(fill, this, args)
    }
    const draw = CanvasRenderingContext2D.prototype.drawImage
    CanvasRenderingContext2D.prototype.drawImage = function(this: CanvasRenderingContext2D, source: CanvasImageSource, ...args: number[]) {
      const result = Reflect.apply(draw, this, [source, ...args])
      if (observing && this.canvas instanceof HTMLCanvasElement && this.canvas.closest('.project-canvas-host')
        && source instanceof VideoFrame && !(source.displayWidth === 960 && source.displayHeight === 540)) {
        // 一个清屏周期可能先画旧Sprite再画新Sprite，只记录最终覆盖在上面的视频。
        const entry = { at: performance.now() - started, sourceUs: source.timestamp, batch,
          shape: source.displayWidth > source.displayHeight ? 'landscape' : 'portrait' }
        if (sample.draws.at(-1)?.batch === batch) sample.draws[sample.draws.length - 1] = entry
        else sample.draws.push(entry)
      }
      return result
    } as typeof draw
    let observers: MutationObserver[] = []
    // 按发生时间归属，避免上一手势延迟送达的观察回调污染下一组。
    const recordTasks = (entries: PerformanceEntry[]) => sample.longTasks.push(...entries.filter(entry => entry.startTime >= started).map(entry => entry.duration))
    const tasks = new PerformanceObserver(list => recordTasks(list.getEntries()))
    const tick = (now: number) => {
      if (previous) sample.frames.push(now - previous)
      // 松手后，目标已实际绘制、播放器可用且旧图已撤才算交接完成。
      // RAF观察最多带来一个采样间隔误差；不是屏幕呈现/硬件显示延迟。
      if (sample.releasedAt !== null && sample.settledAt === null
        && sample.draws.some(d => d.at >= sample.releasedAt!)
        && document.querySelector<HTMLButtonElement>('.canvas-play')?.disabled === false
        && getComputedStyle(document.querySelector('.preview-hold')!).display === 'none') {
        sample.settledAt = now - started
      }
      previous = now; frame = requestAnimationFrame(tick)
    }
    window.__editorProbe = {
      begin() {
        sample = { frames: [], longTasks: [], mutations: {}, elapsed: 0, draws: [], releasedAt: null, settledAt: null }
        started = performance.now(); previous = started; observing = true
        for (const name of ['editor-header', 'material-panel', 'preview-panel', 'inspector-panel', 'timeline-panel']) {
          const target = document.querySelector(`.${name}`)!
          const observer = new MutationObserver(records => { sample.mutations[name] = (sample.mutations[name] ?? 0) + records.length })
          observer.observe(target, { attributes: true, characterData: true, childList: true, subtree: true }); observers.push(observer)
        }
        tasks.observe({ type: 'longtask' }); frame = requestAnimationFrame(tick)
      },
      end() {
        sample.elapsed = performance.now() - started; observing = false; cancelAnimationFrame(frame); recordTasks(tasks.takeRecords()); tasks.disconnect()
        observers.forEach(observer => observer.disconnect()); observers = []
        return sample
      },
      release() { sample.releasedAt = performance.now() - started },
      settled: () => sample.settledAt !== null,
      codecs: () => decoders.map(ref => ref.deref()?.state).filter((state): state is CodecState => state !== undefined),
    }
  })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const resources = async () => {
    await cdp.send('HeapProfiler.collectGarbage')
    const { metrics } = await cdp.send('Performance.getMetrics')
    return { heapBytes: metrics.find(m => m.name === 'JSHeapUsedSize')!.value,
      ...await cdp.send('Memory.getDOMCounters'),
      ...await page.evaluate(() => ({ codecs: window.__editorProbe.codecs(), videoNodes: document.querySelectorAll('video').length,
        audioNodes: document.querySelectorAll('audio').length })) }
  }
  const samples: Array<Sample & { kind: string; repeat: number }> = []
  const released: Awaited<ReturnType<typeof resources>>[] = []
  let cuts: Array<{ from: string; to: string; drawGapMs: number }> = []
  await page.goto('/projects/performance-fixture/editor')
  for (let repeat = 0; repeat < 3; repeat++) {
    if (repeat) {
      project = structuredClone(fixture)
      await page.locator('a[href="/editor"]').click()
      await page.locator('.saved-projects a').first().click()
    }
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 60_000 })
    await expect(page.locator('.preview-hold')).toBeHidden()
    await expect(page.locator('.thumbnail-cell')).toHaveCount(120, { timeout: 60_000 })
    if (!repeat) {
      // 单独测自然播放，不与Tracing/手势混在一起；前4个跨源切点。
      await page.evaluate(() => window.__editorProbe.begin())
      await page.locator('.canvas-play').click()
      await expect.poll(async () => parseFloat(await page.locator('.canvas-time').innerText()), { timeout: 15_000 }).toBeGreaterThan(4.2)
      await page.locator('.canvas-play').click()
      const playback = await page.evaluate(() => window.__editorProbe.end())
      // 重复绘制同一帧不是新帧，不能用它来掩盖停顿。
      const unique = playback.draws.filter((d, i, all) => !i || d.shape !== all[i - 1]!.shape || d.sourceUs !== all[i - 1]!.sourceUs)
      cuts = unique.flatMap((d, i) => i && d.shape !== unique[i - 1]!.shape
        ? [{ from: unique[i - 1]!.shape, to: d.shape, drawGapMs: d.at - unique[i - 1]!.at }] : [])
      expect(cuts.length).toBeGreaterThanOrEqual(4)
      samples.push({ ...playback, kind: 'natural-playback', repeat })
      await page.locator('.canvas-seek').fill('0')
      await page.locator('.canvas-seek').dispatchEvent('input')
      await expect(page.locator('.canvas-play')).toBeEnabled()
    }
    if (!repeat) await cdp.send('Tracing.start', { categories: 'devtools.timeline,v8', transferMode: 'ReturnAsStream' })
    for (const kind of ['video-trim', 'timeline-seek', 'subtitle-move', 'audio-move']) {
      const target = kind === 'video-trim' ? page.locator('.trim-handle-start')
        : kind === 'timeline-seek' ? page.locator('.timeline-ruler')
        : kind === 'subtitle-move' ? page.locator('.subtitle-body').nth(8) : page.locator('.audio-clip').nth(4)
      if (kind === 'subtitle-move' || kind === 'audio-move') await target.click()
      const box = (await target.boundingBox())!
      const x = box.x + box.width * (kind === 'timeline-seek' ? .2 : .5), y = box.y + box.height / 2
      const distance = kind === 'timeline-seek' ? box.width * .6 : 30
      await page.mouse.move(x, y)
      await page.evaluate(() => window.__editorProbe.begin())
      await page.mouse.down()
      for (let i = 1; i <= 30; i++) {
        await page.mouse.move(x + distance * i / 30, y); await page.waitForTimeout(16)
      }
      await page.evaluate(() => window.addEventListener('pointerup', () => window.__editorProbe.release(), { once: true }))
      await page.mouse.up()
      await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30_000 })
      await expect(page.locator('.preview-hold')).toBeHidden()
      await expect.poll(() => page.evaluate(() => window.__editorProbe.settled())).toBe(true)
      samples.push({ ...await page.evaluate(() => window.__editorProbe.end()), kind, repeat })
      if (kind === 'video-trim') {
        await page.evaluate(() => {
          window.__editorProbe.begin()
          window.addEventListener('pointerup', () => window.__editorProbe.release(), { once: true })
        })
        await page.locator('[title="撤销编辑"]').click()
        await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30_000 })
        await expect(page.locator('.preview-hold')).toBeHidden()
        await expect.poll(() => page.evaluate(() => window.__editorProbe.settled())).toBe(true)
        samples.push({ ...await page.evaluate(() => window.__editorProbe.end()), kind: 'undo-rebuild', repeat })
      }
    }
    if (!repeat) {
      const complete = new Promise<{ stream?: string }>(resolve => cdp.once('Tracing.tracingComplete', resolve))
      await cdp.send('Tracing.end'); const { stream } = await complete
      const chunks: Buffer[] = []
      if (stream) {
        while (true) {
          const part = await cdp.send('IO.read', { handle: stream })
          chunks.push(Buffer.from(part.data, part.base64Encoded ? 'base64' : 'utf8'))
          if (part.eof) break
        }
        await cdp.send('IO.close', { handle: stream })
      }
      await writeFile(info.outputPath('interaction-trace.json'), Buffer.concat(chunks))
    }
    await expect(page.locator('.save-status')).toHaveText('已保存')
    await page.locator('[title="返回创作"]').click()
    await expect(page.locator('.create-page')).toBeVisible()
    await page.waitForTimeout(1000) // 给卸载/解码取消回执一个固定观察窗口。
    released.push(await resources())
  }
  const report = { environment: { browser: browser.version(), platform: process.platform, node: process.version,
    cpu: cpus()[0]?.model, logicalCpus: cpus().length, ramBytes: totalmem(), viewport: { width: 1440, height: 900 },
    mode: 'production-preview, headless Edge, no CPU/network throttling' },
    fixture: { sources: 2, clips: 20, subtitles: 20, audioClips: 10, framesPerClip: 6 },
    protocol: 'WebAV: natural play 4 cuts; 3 repetitions trim/seek/subtitle/audio and undo. Drags 30 steps paced by 16ms; settle includes actual draw + ready + hold hidden. Local route fixtures, real MP4 and in-memory WAV',
    cuts, samples, released, blocked, errors }
  await writeFile(info.outputPath('webav-runtime-baseline.json'), JSON.stringify(report, null, 2))
  await cdp.detach() // 结束测量会话，避免其持有浏览器的调试连接。
  console.log('PERFORMANCE_RESULT=' + JSON.stringify({ cuts, samples: samples.map(s => ({ kind: s.kind, repeat: s.repeat,
    frames: s.frames.length, maxFrame: Math.max(...s.frames), settleMs: s.settledAt !== null && s.releasedAt !== null ? s.settledAt - s.releasedAt : null,
    longTasks: s.longTasks, mutations: s.mutations })), released }))
  expect(blocked).toEqual([]); expect(errors).toEqual([])
  for (const state of released) {
    expect(state.videoNodes).toBe(0); expect(state.audioNodes).toBe(0)
    expect(state.codecs.filter(state => state !== 'closed')).toHaveLength(0)
  }
})

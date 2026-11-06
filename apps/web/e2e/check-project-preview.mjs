// 真实MP4/WAV＋内存接口回显；上传/保存/Agent响应全部拦截，不读写用户数据库或调用模型。
import { chromium, expect } from '@playwright/test'
import { readFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const baseURL = process.env.PREVIEW_LAB_URL ?? 'http://127.0.0.1:5176'
const inEditor = process.argv.includes('--editor')
const output = new URL('../node_modules/.cache/webav-preview-check/', import.meta.url)
await mkdir(output, { recursive: true })
const files = {
  a: await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url)),
  b: await readFile(new URL('../public/mock/demo916-video.mp4', import.meta.url)),
}
files.c = files.b
// 原音乐300秒，但仅保留1秒和2秒，不能把源文件长度误当成片长度。
const rate = 8000, count = rate * 300, music = Buffer.alloc(44 + count * 2)
music.write('RIFF'); music.writeUInt32LE(music.length - 8, 4); music.write('WAVEfmt ', 8)
music.writeUInt32LE(16, 16); music.writeUInt16LE(1, 20); music.writeUInt16LE(1, 22)
music.writeUInt32LE(rate, 24); music.writeUInt32LE(rate * 2, 28); music.writeUInt16LE(2, 32); music.writeUInt16LE(16, 34)
music.write('data', 36); music.writeUInt32LE(count * 2, 40)
for (let i = 0; i < count; i++) music.writeInt16LE(Math.round(Math.sin(i / rate * 2 * Math.PI * 220) * 3000), 44 + i * 2)
files.music = music
const snapshot = {
  assetId: 'a', assets: [{ id: 'a', name: 'A', duration: 6.08 }, { id: 'b', name: 'B', duration: 6.08 }],
  selectedClipId: 'a1', clips: [
    { id: 'a1', assetId: 'a', sourceStart: .4, sourceEnd: 2.4, volume: 0 },
    { id: 'b1', assetId: 'b', sourceStart: .6, sourceEnd: 2.6, volume: .5 },
    { id: 'a2', assetId: 'a', sourceStart: 2.4, sourceEnd: 4.4 },
  ],
  subtitles: [{ id: 's', text: '真实三轨快照：字幕跨越视频尾部', start: .8, end: 7, fontSize: 36, color: '#ffffff' }],
  audioClips: [
    { id: 'm1', assetId: 'music', name: '长音乐', duration: 300, volume: .2, start: 1, sourceStart: 240, sourceEnd: 241 },
    { id: 'm2', assetId: 'music', name: '长音乐', duration: 300, volume: .4, start: 6, sourceStart: 250, sourceEnd: 252 },
  ],
}
const largeSnapshot = { ...snapshot, selectedClipId: 'v0', subtitles: [],
  clips: Array.from({ length: 20 }, (_, i) => ({ id: 'v' + i, assetId: i % 2 ? 'b' : 'a', sourceStart: .4, sourceEnd: 2.4, volume: 0 })),
  audioClips: [{ id: 'long-music', assetId: 'music', name: '五分钟音乐', duration: 300, volume: .2, start: 0, sourceStart: 0, sourceEnd: 300 }],
}
const browser = await chromium.launch({ channel: 'msedge', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } }), errors = [], reads = [], blocked = [], savedInputs = []
  let brokenFile = false, storedSnapshot = snapshot, uploads = 0
  const results = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (request.method() === 'GET' && (path === '/api/projects' || path.endsWith('/generations'))) {
      await route.fulfill({ json: [] }); return
    }
    if (request.method() === 'POST' && path === '/api/assets/upload-video') {
      await route.fulfill({ json: { id: uploads++ === 0 ? 'a' : 'b' } }); return
    }
    if (request.method() === 'POST' && path === '/api/assets/upload-audio') {
      await route.fulfill({ json: { id: 'music' } }); return
    }
    // 自动保存只在本浏览器内回显，不写用户数据库；下面仍断言预览不提交保存。
    if (request.method() === 'PUT' && path === '/api/projects/real-preview') {
      savedInputs.push(request.postDataJSON())
      storedSnapshot = request.postDataJSON().snapshot
      await route.fulfill({ json: { ...request.postDataJSON(), id: 'real-preview', version: 8 } }); return
    }
    if (request.method() === 'POST' && path === '/api/editor-agent/result') {
      results.push(request.postDataJSON())
      await route.fulfill({ json: { message: '建议已应用，可撤销' } }); return
    }
    if (request.method() === 'POST' && path === '/api/editor-agent/proposal') {
      const input = request.postDataJSON()
      await route.fulfill({ json: { snapshot: input.snapshot, message: '只预览建议，等待确认', proposal: {
        kind: 'trim_video', range: { start: .6, end: 1.2 }, call: { id: 'preview-only', type: 'function',
          function: { name: 'trim_video', arguments: JSON.stringify({ start: .6, end: 1.2, message: '等待确认' }) } },
      } } }); return
    }
    if (request.method() === 'GET' && path.startsWith('/api/projects/')) {
      const id = path.split('/').at(-1)
      await route.fulfill({ json: { id, name: '只读三轨工程', version: 7,
        snapshot: id === 'handoff-preview' ? { ...snapshot, assets: [...snapshot.assets, { id: 'c', name: '慢读取C', duration: 6.08 }], subtitles: [], audioClips: [], clips: Array.from({ length: 10 }, (_, i) => ({ id: i ? 'cut' + i : 'a1', assetId: i === 9 ? 'c' : i % 2 ? 'b' : 'a', sourceStart: .4, sourceEnd: .9, volume: 0 })) }
          : id === 'large-preview' ? largeSnapshot : id === 'too-long' ? { ...snapshot, subtitles: [{ ...snapshot.subtitles[0], end: 31 }] } : id === 'real-preview' ? storedSnapshot : snapshot } })
      return
    }
    const id = /^\/api\/assets\/(a|b|c|music)\/file$/.exec(path)?.[1]
    if (request.method() === 'GET' && id) {
      reads.push(id)
      if (id === 'c') await new Promise(resolve => setTimeout(resolve, 400)) // 只延迟测试文件，不改真实接口。
      if (brokenFile && id === 'a' && request.resourceType() === 'fetch') {
        await route.fulfill({ status: 503, body: '素材暂时不可用' }); return
      }
      await route.fulfill({ contentType: id === 'music' ? 'audio/wav' : 'video/mp4', body: files[id] })
      return
    }
    blocked.push(`${request.method()} ${path}`); await route.abort()
  })
  await page.addInitScript(() => {
    window.__projectPreview = { decoders: [], draws: [], audio: 0 }
    const state = window.__projectPreview, Decoder = window.VideoDecoder
    window.VideoDecoder = class extends Decoder { constructor(init) { super(init); state.decoders.push(this) } }
    const draw = CanvasRenderingContext2D.prototype.drawImage
    CanvasRenderingContext2D.prototype.drawImage = function(source, ...args) {
      if (this.canvas.closest('.canvas-host, .project-canvas-host') && source instanceof VideoFrame && source.displayWidth !== 960) {
        state.draws.push({ width: source.displayWidth, height: source.displayHeight })
      }
      return draw.call(this, source, ...args)
    }
    const start = AudioBufferSourceNode.prototype.start
    AudioBufferSourceNode.prototype.start = function(...args) {
      if (this.buffer?.getChannelData(0).some(value => Math.abs(value) > .001)) state.audio++
      return start.apply(this, args)
    }
  })
  if (process.argv.includes('--layout')) {
    const sizes = [[1280, 800], [1440, 900], [1920, 1080]]
    const geometry = []
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height })
      await page.goto(`${baseURL}/projects/real-preview/editor`)
      await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
      const panel = await page.locator('.preview-panel').boundingBox()
      const frame = await page.locator('.project-canvas-host').boundingBox()
      const canvas = await page.locator('.project-canvas-host canvas').boundingBox()
      const controls = await page.locator('.preview-controls').boundingBox()
      expect(frame.x).toBeGreaterThanOrEqual(panel.x)
      expect(frame.y + frame.height).toBeLessThanOrEqual(controls.y + 1)
      expect(canvas.width / canvas.height).toBeCloseTo(16 / 9, 2)
      expect(frame.width).toBeGreaterThan(panel.width * .8) // 防止加载壳的padding或重复信息再次挤小画面。
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      geometry.push({ width, height, frame: { width: frame.width, height: frame.height }, canvas: { width: canvas.width, height: canvas.height } })
      await page.screenshot({ path: fileURLToPath(new URL(`layout-${process.env.LAYOUT_LABEL ?? 'current'}-${width}.png`, output)) })
    }
    await page.locator('.canvas-play').click()
    await expect(page.locator('.canvas-play')).toHaveAttribute('title', '暂停 · Space')
    await page.keyboard.press('Space')
    await expect(page.locator('.canvas-play')).toHaveAttribute('title', '播放 · Space')
    const beforeResize = await page.locator('.project-canvas-host').boundingBox()
    const resizer = await page.locator('.resizer-bottom').boundingBox()
    await page.mouse.move(resizer.x + resizer.width / 2, resizer.y + resizer.height / 2)
    await page.mouse.down(); await page.mouse.move(resizer.x + resizer.width / 2, resizer.y + 50, { steps: 4 }); await page.mouse.up()
    expect((await page.locator('.project-canvas-host').boundingBox()).height).toBeGreaterThan(beforeResize.height)
    await page.locator('.asset-preview-button').nth(1).click()
    await expect.poll(() => page.locator('.source-preview-video').evaluate(v => v.readyState)).toBeGreaterThanOrEqual(2)
    const source = await page.locator('.source-preview-video').boundingBox()
    expect(source.width / source.height).toBeCloseTo(9 / 16, 2)
    await page.locator('.return-timeline').click()
    await expect(page.locator('.canvas-play')).toBeEnabled()
    await page.locator('[title="预览所选区间"]').click()
    await expect(page.locator('.stop-range-preview')).toBeVisible({ timeout: 30000 })
    await page.locator('.stop-range-preview').click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    expect(errors).toEqual([]); expect(blocked).toEqual([])
    console.log(JSON.stringify({ geometry, controlsWork: true, resizeWorks: true, portraitSource: true, rangeControls: true, errors, blocked }))
  } else if (process.argv.includes('--handoff')) {
    await page.goto(`${baseURL}/projects/handoff-preview/editor`)
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await page.evaluate(() => {
      window.__handoff = { active: true, frames: [] }
      const check = () => {
        const s = window.__handoff
        if (!s.active) return
        const cover = document.querySelector('.preview-hold:not([style*="display: none"]) canvas')
        const canvas = cover ?? document.querySelector('.project-canvas-host canvas')
        const pixel = canvas?.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data
        s.frames.push({ black: !pixel || pixel[0] + pixel[1] + pixel[2] < 50,
          notice: [...document.querySelectorAll('.preview-notice')].some(n => n.textContent.includes('正在准备')),
          time: document.querySelector('.canvas-time')?.textContent })
        requestAnimationFrame(check)
      }
      requestAnimationFrame(check)
    })
    await page.locator('.canvas-play').click()
    await expect.poll(async () => parseFloat(await page.locator('.canvas-time').innerText()), { timeout: 12000 }).toBeGreaterThan(2.3)
    await page.locator('.canvas-play').click()
    await page.locator('.canvas-seek').fill('4.7'); await page.locator('.canvas-seek').dispatchEvent('input')
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.canvas-time')).toContainText('4.70')
    const handle = await page.locator('.trim-handle-end').boundingBox()
    const ruler = await page.locator('.timeline-ruler').boundingBox()
    await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
    await page.mouse.down(); await page.mouse.move(handle.x + ruler.width / 12, handle.y + handle.height / 2, { steps: 6 })
    await page.mouse.up()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await page.locator('.video-clip').nth(1).click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await page.locator('.video-clip').nth(2).click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.preview-hold')).toBeHidden()
    expect(await page.locator('.preview-hold canvas').evaluate(canvas => canvas.width)).toBe(1)
    const samples = await page.evaluate(() => { window.__handoff.active = false; return window.__handoff.frames })
    console.log(JSON.stringify({ handoff: true, frames: samples.length, black: samples.filter(s => s.black), notices: samples.filter(s => s.notice).length, errors, blocked }))
    if (!process.argv.includes('--diagnose')) {
      expect(samples.filter(s => s.black)).toEqual([])
      expect(samples.filter(s => s.notice)).toEqual([])
      expect(errors).toEqual([]); expect(blocked).toEqual([])
    }
  } else if (inEditor) {
    await page.goto(`${baseURL}/projects/real-preview/editor`)
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.inspector-start')).toBeEnabled()
    // 改一条尚未保存的字幕，立即打开预览：验证不是重新GET数据库旧快照。
    await page.locator('.subtitle-clip').click()
    await page.locator('.subtitle-content').fill('本次未保存字幕也参与预览')
    await page.locator('.subtitle-content').dispatchEvent('change')
    const writes = []
    page.on('request', request => { if (['PUT', 'POST'].includes(request.method())) writes.push(request.url()) })
    await expect(page.locator('.open-canvas-preview, .close-preview, .preview-video')).toHaveCount(0)
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    const panelBox = await page.locator('.preview-panel').boundingBox()
    const canvasBox = await page.locator('.project-canvas-host').boundingBox()
    expect(canvasBox.x).toBeGreaterThanOrEqual(panelBox.x)
    expect(canvasBox.x + canvasBox.width).toBeLessThanOrEqual(panelBox.x + panelBox.width)
    expect(canvasBox.y + canvasBox.height).toBeLessThanOrEqual(panelBox.y + panelBox.height)
    expect(Math.abs(canvasBox.width / canvasBox.height - 16 / 9)).toBeLessThan(.01)
    await expect(page.locator('.subtitle-content')).toBeEnabled()
    await expect(page.locator('.preview-panel video')).toHaveCount(0)
    await page.evaluate(() => { window.__projectPreview.draws = [] })
    await page.locator('.canvas-play').click()
    await expect(page.locator('.subtitle-content')).toBeDisabled()
    await expect.poll(async () => parseFloat(await page.locator('.canvas-time').innerText()), { timeout: 12000 }).toBeGreaterThan(5.5)
    await page.locator('.canvas-play').click()
    const groups = await page.evaluate(() => window.__projectPreview.draws.map(d => `${d.width}x${d.height}`).filter((d, i, all) => !i || d !== all[i - 1]))
    expect(groups).toEqual(['1280x720', '720x1280', '1280x720'])
    const readCount = reads.length, pausedAt = parseFloat(await page.locator('.canvas-time').innerText())
    await page.keyboard.press('Space')
    await expect(page.locator('.canvas-play')).toHaveAttribute('title', '暂停 · Space')
    await expect.poll(async () => parseFloat(await page.locator('.canvas-time').innerText())).toBeGreaterThan(pausedAt + .1)
    await page.keyboard.press('Space')
    await expect(page.locator('.canvas-play')).toHaveAttribute('title', '播放 · Space')
    expect(reads.length).toBe(readCount) // 暂停续播沿用会话，不重新准备素材。
    const ruler = await page.locator('.timeline-ruler').boundingBox()
    // 直接点击/Pointer拖动真实时间线，而非只操作窗口里的range。
    await page.mouse.click(ruler.x + ruler.width / 8, ruler.y + 8)
    await expect(page.locator('.canvas-play')).toBeEnabled()
    await expect(page.locator('.canvas-time')).toContainText('1.00')
    await page.mouse.move(ruler.x + ruler.width / 8, ruler.y + 8)
    await page.mouse.down()
    await page.mouse.move(ruler.x + ruler.width * 6.5 / 8, ruler.y + 8, { steps: 6 })
    await page.mouse.up()
    await expect(page.locator('.canvas-play')).toBeEnabled()
    await expect(page.locator('.canvas-time')).toContainText('6.50')
    await expect(page.locator('.timeline-playhead')).toHaveAttribute('style', /81\.25%/)
    // 暂停直接编辑，正式提交后替换会话；字幕、撤销、重做都保留6.5秒位置。
    const readsBeforeEdit = reads.length
    await page.locator('.subtitle-content').fill('WebAV暂停编辑后更新的字幕')
    await page.locator('.subtitle-content').dispatchEvent('change')
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.canvas-play')).toHaveAttribute('title', '播放 · Space')
    await expect(page.locator('.canvas-time')).toContainText('6.50')
    await page.locator('[title="撤销编辑"]').click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.subtitle-content')).toHaveValue('本次未保存字幕也参与预览')
    await expect(page.locator('.canvas-time')).toContainText('6.50')
    await page.locator('[title="重做编辑"]').click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.subtitle-content')).toHaveValue('WebAV暂停编辑后更新的字幕')
    await expect(page.locator('.canvas-time')).toContainText('6.50')
    expect(reads.length).toBe(readsBeforeEdit) // 字幕修改/撤销/重做不再下载素材。
    // 暂停字幕裁剪草稿立即改画面，Esc恢复。
    const captionPixels = () => page.locator('.project-canvas-host canvas').evaluate(canvas => {
      const p = canvas.getContext('2d').getImageData(0, 400, 960, 100).data
      let white = 0
      for (let i = 0; i < p.length; i += 4) if (p[i] > 180 && p[i+1] > 180 && p[i+2] > 180) white++
      return white
    })
    await expect.poll(captionPixels).toBeGreaterThan(30)
    const captionEnd = await page.locator('.subtitle-handle-end').boundingBox()
    await page.mouse.move(captionEnd.x + captionEnd.width / 2, captionEnd.y + captionEnd.height / 2)
    await page.mouse.down()
    await page.mouse.move(captionEnd.x - ruler.width / 8, captionEnd.y + captionEnd.height / 2, { steps: 4 })
    await expect.poll(captionPixels).toBe(0)
    await page.keyboard.press('Escape'); await page.mouse.up()
    await expect.poll(captionPixels).toBeGreaterThan(30)
    // 选视频后按Canvas成片第1秒分割，应落在A源1.4秒，而不是隐藏video的旧位置。
    await page.locator('.video-clip').first().click()
    await page.mouse.click(ruler.x + ruler.width / 8, ruler.y + 8)
    await expect(page.locator('.canvas-play')).toBeEnabled()
    await page.locator('[title="分割"]').click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.video-clip')).toHaveCount(4)
    const trimHandle = await page.locator('.trim-handle-end').boundingBox()
    await page.mouse.move(trimHandle.x + trimHandle.width / 2, trimHandle.y + trimHandle.height / 2)
    await page.mouse.down()
    await page.mouse.move(trimHandle.x + trimHandle.width / 2 - ruler.width * .2 / 8,
      trimHandle.y + trimHandle.height / 2, { steps: 4 })
    await page.mouse.up()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect.poll(async () => Number(await page.locator('.inspector-end').inputValue())).toBeCloseTo(1.2, 1)
    await page.locator('[title="撤销编辑"]').click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.inspector-end')).toHaveValue('1.40')
    // 扩展手柄时查看完整源文件，不把画面夹在旧范围；取消不提交。
    const expansionHandle = await page.locator('.trim-handle-end').boundingBox()
    await page.mouse.move(expansionHandle.x + expansionHandle.width / 2, expansionHandle.y + expansionHandle.height / 2)
    await page.mouse.down()
    await page.mouse.move(expansionHandle.x + ruler.width / 8, expansionHandle.y + expansionHandle.height / 2, { steps: 4 })
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect.poll(async () => parseFloat(await page.locator('.canvas-time').innerText())).toBeGreaterThan(2.3)
    await expect(page.locator('.canvas-time')).toContainText('/ 6.08')
    await page.keyboard.press('Escape'); await page.mouse.up()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.inspector-end')).toHaveValue('1.40')
    await page.locator('.save-button').click()
    await expect.poll(() => savedInputs.length).toBeGreaterThan(0)
    const saved = savedInputs.at(-1).snapshot
    expect(saved.clips).toHaveLength(4)
    expect(saved.clips[0].sourceEnd).toBeCloseTo(1.4, 5)
    expect(saved.subtitles[0].text).toBe('WebAV暂停编辑后更新的字幕')
    await page.mouse.click(ruler.x + ruler.width * 6.5 / 8, ruler.y + 8)
    await expect(page.locator('.canvas-play')).toBeEnabled()
    await expect(page.locator('.canvas-time')).toContainText('6.50')
    // 单文件预览与Canvas模式隔离；返回时仍使用同一暂停会话和成片位置。
    await page.locator('.asset-preview-button').first().click()
    await expect(page.locator('.project-preview-inline')).toBeHidden()
    await page.locator('.return-timeline').click()
    await expect(page.locator('.project-preview-inline')).toBeVisible()
    await expect(page.locator('.canvas-time')).toContainText('6.50')
    await page.screenshot({ path: fileURLToPath(new URL('editor-preview.png', output)) })
    expect(writes.every(url => url.endsWith('/api/projects/real-preview'))).toBe(true)
    await page.locator('.subtitle-clip').click()
    await expect(page.locator('.subtitle-content')).toBeEnabled()
    await expect(page.locator('.subtitle-content')).toHaveValue('WebAV暂停编辑后更新的字幕')
    // 区间试听也必须由同一WebAV组件承担，不能复活隐藏的原生播放器。
    await page.locator('.video-clip').first().click()
    await page.locator('[title="预览所选区间"]').click()
    await expect(page.locator('.stop-range-preview')).toBeVisible({ timeout: 30000 })
    await expect(page.locator('.preview-panel video')).toHaveCount(0)
    await expect(page.locator('.stop-range-preview')).toHaveCount(0, { timeout: 10000 }) // 区间自然播完回正式成片。
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await page.locator('.panel-tabs button').filter({ hasText: 'AI 助手' }).click()
    await page.locator('#trim-instruction').fill('只保留所选素材第0.6到1.2秒，先给建议')
    await page.locator('.agent-trim-form').evaluate(form => form.requestSubmit())
    await page.getByRole('button', { name: '预览建议区间', exact: true }).click()
    await expect(page.locator('.stop-range-preview')).toBeVisible({ timeout: 30000 })
    await expect(page.locator('.preview-panel video')).toHaveCount(0)
    await page.locator('.stop-range-preview').click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.video-clip')).toHaveCount(4) // 预览没有应用建议。
    await page.getByRole('button', { name: '应用建议', exact: true }).click()
    await expect.poll(() => results.length).toBe(1)
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.inspector-start')).toHaveValue('0.60')
    await expect(page.locator('.inspector-end')).toHaveValue('1.20')
    await page.locator('[title="撤销编辑"]').click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.inspector-end')).toHaveValue('1.40')
    // 音频分割、删除及撤销沿用三轨命令。
    await page.mouse.click(ruler.x + ruler.width * 6.5 / 8, ruler.y + 8)
    await expect(page.locator('.canvas-play')).toBeEnabled()
    await page.locator('.audio-clip').nth(1).click()
    await expect(page.locator('.canvas-time')).toContainText('6.50')
    await page.locator('[title="分割音频"]').click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.audio-clip')).toHaveCount(3)
    await page.locator('[title="撤销编辑"]').click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.audio-clip')).toHaveCount(2)
    await page.locator('.audio-clip').nth(1).click({ button: 'right' })
    await page.locator('.timeline-context-menu .menu-delete').click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.audio-clip')).toHaveCount(1)
    await page.locator('[title="撤销编辑"]').click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.audio-clip')).toHaveCount(2)
    await page.reload()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.video-clip')).toHaveCount(4)
    await page.locator('.subtitle-clip').click()
    await expect(page.locator('.subtitle-content')).toHaveValue('WebAV暂停编辑后更新的字幕')
    // 实际导出仍沿原短工程范围，编码后检查MP4长度，不上传。
    await page.locator('.export-button').click()
    await page.getByRole('button', { name: '开始导出成片', exact: true }).click()
    const download = page.getByRole('link', { name: '下载成片MP4', exact: true })
    await expect(download).toBeVisible({ timeout: 90000 })
    const exported = await download.getAttribute('href')
    const result = await page.evaluate(async url => {
      const file = await (await fetch(url)).blob()
      const video = document.createElement('video')
      video.src = url
      await new Promise((resolve, reject) => { video.onloadedmetadata = resolve; video.onerror = reject })
      const duration = video.duration
      video.removeAttribute('src'); video.load()
      return { size: file.size, duration }
    }, exported)
    expect(result.size).toBeGreaterThan(1000)
    expect(Math.abs(result.duration - 8)).toBeLessThan(.12)
    await page.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(page.locator('.canvas-play')).toBeEnabled()
    await expect(page.locator('.subtitle-content')).toBeEnabled()
    await expect(page.locator('.export-button')).toBeEnabled()
    await page.screenshot({ path: fileURLToPath(new URL('editor-after-regression.png', output)) })
    await page.goto(`${baseURL}/projects/too-long/editor`)
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.canvas-time')).toContainText('/ 31.00')
    await page.goto(`${baseURL}/projects/large-preview/editor`)
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.video-clip')).toHaveCount(20)
    await expect(page.locator('.canvas-time')).toContainText('/ 300.00')
    await page.locator('.canvas-seek').fill('30'); await page.locator('.canvas-seek').dispatchEvent('input')
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.canvas-time')).toContainText('30.00')
    await page.locator('.canvas-seek').fill('240'); await page.locator('.canvas-seek').dispatchEvent('input')
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await page.locator('.canvas-play').click()
    await expect.poll(async () => parseFloat(await page.locator('.canvas-time').innerText())).toBeGreaterThan(240.2)
    await page.locator('.canvas-play').click()
    expect(await page.evaluate(() => window.__projectPreview.audio)).toBeGreaterThan(0)
    // 实际PCM验证：只保留5秒，不解码300秒；音量不污染共享的只读缓存。
    const audioRange = await page.evaluate(async () => {
      const { createPreviewResources } = await import('/src/views/editor/previewResources.ts')
      const { readPreviewAudio } = await import('/src/views/editor/previewAudio.ts')
      const resources = createPreviewResources(), signal = new AbortController().signal
      const file = await resources.readFile('music', 'audio', signal)
      const level = async volume => {
        const clip = await readPreviewAudio(resources, 'music', file, 240, 245, volume, signal)
        const { audio } = await clip.tick(100000)
        const values = audio[0], rms = Math.sqrt(values.reduce((n, v) => n + v*v, 0) / values.length)
        clip.destroy(); return rms
      }
      const full = await level(1), half = await level(.5), muted = await level(0)
      const bytes = resources.stats.pcmBytes
      resources.clear()
      return { full, half, muted, bytes }
    })
    expect(audioRange.full).toBeGreaterThan(.01)
    expect(audioRange.half / audioRange.full).toBeCloseTo(.5, 4)
    expect(audioRange.muted).toBe(0)
    expect(audioRange.bytes).toBe(5 * 48000 * 2 * 4)
    await page.locator('.canvas-seek').fill('299.96'); await page.locator('.canvas-seek').dispatchEvent('input')
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await page.locator('.canvas-play').click()
    await expect(page.locator('.canvas-play')).toHaveAttribute('title', '暂停 · Space', { timeout: 30000 })
    expect(parseFloat(await page.locator('.canvas-time').innerText())).toBeLessThan(2)
    await page.locator('.canvas-play').click()
    // 真实文件失败可编辑/保存；恢复后显式重试，不把失败结果缓存。
    brokenFile = true
    await page.goto(`${baseURL}/projects/bad-preview/editor`)
    await expect(page.locator('.preview-error')).toContainText('503', { timeout: 30000 })
    await expect(page.locator('.inspector-end')).toBeEnabled()
    await expect(page.locator('.save-button')).toBeEnabled()
    await expect(page.locator('.preview-panel video, .close-preview')).toHaveCount(0)
    brokenFile = false
    await page.locator('.retry-preview').click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    // 离页才释放唯一成片会话，不再通过“切回原生”退出。
    await page.goto(`${baseURL}/editor`)
    await expect(page.locator('.project-canvas-host canvas')).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => window.__projectPreview.decoders.every(d => d.state === 'closed'))).toBe(true)
    // 从空编辑器导入，不关联生成任务。上传接口只回显本次内存文件。
    await page.locator('.upload-video:not(.upload-audio) input').setInputFiles({ name: '横屏.mp4', mimeType: 'video/mp4', buffer: files.a })
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.video-clip')).toHaveCount(1)
    await page.locator('.upload-video:not(.upload-audio) input').setInputFiles({ name: '竖屏.mp4', mimeType: 'video/mp4', buffer: files.b })
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.video-clip')).toHaveCount(2)
    await page.locator('[title="撤销编辑"]').click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.project-asset')).toHaveCount(1)
    await page.locator('[title="重做编辑"]').click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.project-asset')).toHaveCount(2)
    await page.locator('.upload-audio input').setInputFiles({ name: '五分钟.wav', mimeType: 'audio/wav', buffer: files.music })
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.canvas-time')).toContainText('/ 300.00')
    await page.locator('.audio-source-end').fill('2'); await page.locator('.audio-source-end').dispatchEvent('change')
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await page.locator('.audio-volume').fill('50'); await page.locator('.audio-volume').dispatchEvent('change')
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.audio-volume')).toHaveValue('50')
    await page.locator('.delete-audio').click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    for (let i = 0; i < 2; i++) {
      await page.locator('.video-clip').first().click()
      await expect(page.locator('.video-volume')).toBeEnabled()
      if (i === 0) {
        await page.locator('.video-volume').fill('35'); await page.locator('.video-volume').dispatchEvent('change')
        await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
        await expect(page.locator('.video-volume')).toHaveValue('35')
      }
      await page.locator('[title="删除片段"]').click()
      if (i === 0) await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    }
    await expect(page.locator('.project-canvas-host canvas')).toHaveCount(0)
    await expect(page.locator('.project-asset')).toHaveCount(2) // 删片段不删原素材。
    await page.locator('[title="撤销编辑"]').click()
    await expect(page.locator('.canvas-play')).toBeEnabled({ timeout: 30000 })
    await expect(page.locator('.video-clip')).toHaveCount(1)
    await page.goto(`${baseURL}/editor`)
    await expect(page.locator('.project-canvas-host canvas')).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => window.__projectPreview.decoders.every(d => d.state === 'closed'))).toBe(true)
    expect(errors).toEqual([]); expect(blocked).toEqual([])
    console.log(JSON.stringify({ editorPreview: true, inlineCanvas: true, spaceResume: true, timelineClickAndDrag: true,
      groups, playheadHandoff: 6.5, unsavedContentPreserved: true,
      singleEngine: true, nativePreviewNodes: 0, selectedRangeWithWebAV: true, agentRangeWithWebAV: true,
      longTimeline: 300, twentySegments: true, subtitleEditsReuseFiles: true, failedFileRetry: true,
      subtitleDraftPixels: true, trimExpansion: true, rangeNaturalEnd: true, agentApplyUndo: true,
      audioSplitDeleteUndo: true, reloadRestored: true, exportedDuration: result.duration, audioWindowBytes: audioRange.bytes,
      importWithoutTask: true, volumeControls: true, deleteAllUndo: true,
      pausedEditingAndHistory: true, splitSourceTime: saved.clips[0].sourceEnd,
      savesInMemory: savedInputs.length, released: true, errors }))
    // 避免浏览器关闭前自动保存计时继续运行；本次只消费内存快照。
    await page.close({ runBeforeUnload: false })
  } else {
  await page.goto(`${baseURL}/labs/webav-preview?projectId=real-preview`)
  await expect(page.locator('.canvas-host canvas')).toHaveCount(0) // 链接本身不开始准备/播放。
  await page.locator('.prepare').click()
  await expect(page.locator('.play')).toBeEnabled({ timeout: 30000 })
  await expect(page.locator('.project-info')).toContainText('已保存版本 v7')
  await expect(page.locator('.clock')).toContainText('/ 8.00')
  expect(reads.sort()).toEqual(['a', 'b', 'music'])
  await page.evaluate(() => { window.__projectPreview.draws = [] })
  await page.locator('.play').click()
  await expect.poll(async () => parseFloat(await page.locator('.clock').innerText()), { timeout: 12000 }).toBeGreaterThan(5.5)
  await page.locator('.play').click()
  const groups = await page.evaluate(() => window.__projectPreview.draws.map(d => `${d.width}x${d.height}`).filter((d, i, all) => !i || d !== all[i - 1]))
  expect(groups).toEqual(['1280x720', '720x1280', '1280x720'])
  // seek输入触发change，验证没有视频覆盖的6.5秒仍保留字幕；音乐也能从这里续播。
  await page.locator('.seek').fill('6.5'); await page.locator('.seek').dispatchEvent('change')
  await expect(page.locator('.play')).toBeEnabled()
  await expect(page.locator('.clock')).toContainText('6.50')
  await expect.poll(() => page.locator('.canvas-host canvas').evaluate(canvas => {
    const ctx = canvas.getContext('2d'), center = [...ctx.getImageData(480, 270, 1, 1).data].slice(0, 3)
    const lower = ctx.getImageData(0, 400, 960, 100).data
    let white = 0
    for (let i = 0; i < lower.length; i += 4) if (lower[i] > 180 && lower[i + 1] > 180 && lower[i + 2] > 180) white++
    return center.join(',') === '8,12,18' && white > 50
  })).toBe(true)
  await page.screenshot({ path: fileURLToPath(new URL('project-tail.png', output)) })
  await page.locator('.play').click()
  await expect.poll(async () => parseFloat(await page.locator('.clock').innerText())).toBeGreaterThan(7.2)
  expect(await page.evaluate(() => window.__projectPreview.audio)).toBeGreaterThan(0)
  await page.locator('.release').click()
  await expect(page.locator('.canvas-host canvas')).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.__projectPreview.decoders.every(d => d.state === 'closed'))).toBe(true)
  await page.locator('.project-id').fill('too-long'); await page.locator('.prepare').click()
  await expect(page.locator('.play')).toBeEnabled({ timeout: 30000 })
  await expect(page.locator('.clock')).toContainText('/ 31.00')
  await page.locator('.release').click()
  expect(errors).toEqual([]); expect(blocked).toEqual([])
  console.log(JSON.stringify({ projectVersion: 7, duration: 8, sourceReads: reads, groups, tailCaptionAndAudio: true,
    longTimelineRestored: true, released: true, errors, blocked }))
  }
} finally { await browser.close() }

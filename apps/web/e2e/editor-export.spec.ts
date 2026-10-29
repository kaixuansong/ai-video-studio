import { readFile, writeFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import { BlobSource, Input, MP4 } from 'mediabunny'
import { makeDemoMusic } from '../src/views/media-lab/demoMusic'

// 固定工程响应+真实本地视频；下载并重新解析输出，不调用模型、不上传/保存用户工程。
test('工程三轨导出：裁剪顺序、重叠字幕、音乐空白/音量/尾部、取消和下载', async ({ page }, testInfo) => {
  const video = await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url))
  const portrait = await readFile(new URL('../public/mock/demo916-video.mp4', import.meta.url))
  const music = Buffer.from(await makeDemoMusic().arrayBuffer())
  const project = { id: 'export-fixture', name: '短片导出验证', version: 1, snapshot: {
    assetId: 'export-a', assets: [{ id: 'export-a', name: 'A.mp4', duration: 6.08 }, { id: 'export-b', name: 'B.mp4', duration: 6.08 }],
    clips: [{ id: 'a', assetId: 'export-a', sourceStart: 1, sourceEnd: 2.15 },
      { id: 'b', assetId: 'export-b', sourceStart: 4, sourceEnd: 4.75 }], selectedClipId: 'a',
    subtitles: [{ id: 's', text: '上方中文字幕', start: .3, end: 1.6, fontSize: 36, color: '#ffffff' },
      { id: 's2', text: '下方红色字幕', start: .7, end: 1.6, fontSize: 48, color: '#ff0000' },
      { id: 's3', text: '音乐空白处字幕仍可显示', start: 2.1, end: 2.8, fontSize: 36, color: '#00ffff' }],
    audioClips: [{ id: 'm1', assetId: 'export-music', name: '测试音', duration: 5, sourceStart: 1, sourceEnd: 2, start: .4, volume: .5 },
      { id: 'm2', assetId: 'export-music', name: '测试音', duration: 5, sourceStart: 3, sourceEnd: 4, start: 2.4, volume: .25 }],
  } }
  const blocked: string[] = [], errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (path === '/api/projects/export-fixture' && request.method() === 'GET') {
      await route.fulfill({ json: project }); return
    }
    if (['/api/assets/export-a/file', '/api/assets/export-b/file', '/api/assets/export-music/file'].includes(path) && request.method() === 'GET') {
      const body = path.includes('export-b') ? portrait : path.includes('export-music') ? music : video
      const contentType = path.includes('export-music') ? 'audio/wav' : 'video/mp4'
      const range = /bytes=(\d+)-(\d*)/.exec(request.headers().range ?? '')
      if (!range) { await route.fulfill({ body, contentType, headers: { 'Accept-Ranges': 'bytes' } }); return }
      const start = Number(range[1]), end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1
      await route.fulfill({ status: 206, body: body.subarray(start, end + 1), contentType,
        headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${body.length}` } }); return
    }
    blocked.push(`${request.method()} ${path}`); await route.abort()
  })
  await page.goto('/projects/export-fixture/editor')
  await expect(page.locator('.inspector-start')).toBeEnabled()
  await expect(page.locator('.thumbnail-cell')).toHaveCount(12)
  await page.getByRole('button', { name: '导出成片', exact: true }).click()
  await expect(page.locator('.video-export-dialog')).toContainText('中文字幕、视频原声和背景音乐')
  await page.getByRole('button', { name: '开始导出成片', exact: true }).click()
  await page.getByRole('button', { name: '取消导出', exact: true }).click()
  await expect(page.locator('.video-export-dialog')).toContainText('已取消')
  await expect(page.locator('.video-export-dialog a')).toHaveCount(0)
  await page.getByRole('button', { name: '开始导出成片', exact: true }).click()
  await expect(page.locator('.video-export-dialog')).toContainText('正在合成与封装 0%')
  await page.getByRole('button', { name: '取消导出', exact: true }).click()
  await expect(page.locator('.video-export-dialog')).toContainText('已取消')
  await expect(page.locator('.video-export-dialog a')).toHaveCount(0)
  await page.getByRole('button', { name: '开始导出成片', exact: true }).click()
  await expect(page.getByRole('link', { name: '下载成片MP4' })).toBeVisible({ timeout: 90_000 })
  const downloadPromise = page.waitForEvent('download')
  await page.getByRole('link', { name: '下载成片MP4' }).click()
  const download = await downloadPromise
  expect(download.suggestedFilename()).toBe('短片导出验证-成片.mp4')
  const file = testInfo.outputPath('project.mp4')
  await download.saveAs(file)
  const bytes = await readFile(file)
  expect(bytes.length).toBeGreaterThan(1000)
  // 独立读取下载文件的封装/轨道信息，不只信任进度或文件扩展名。
  const input = new Input({ formats: [MP4], source: new BlobSource(new Blob([new Uint8Array(bytes)])) })
  try {
    const track = (await input.getPrimaryVideoTrack())!
    expect(await input.canRead()).toBe(true)
    expect(await track.getCodec()).toBe('avc')
    expect(await track.getDisplayWidth()).toBe(1280)
    expect(await track.getDisplayHeight()).toBe(720)
    expect(Math.abs(await input.computeDuration() - 3.4)).toBeLessThan(.08)
    expect(await input.getTracks()).toHaveLength(2)
    expect(await (await input.getPrimaryAudioTrack())!.getCodec()).toBe('aac')
  } finally { input.dispose() }
  // 原生video重新解码输出；对比两个输出位置与对应源画面，检查删区间没有补回。
  const outputUrl = (await page.getByRole('link', { name: '下载成片MP4' }).getAttribute('href'))!
  const comparison = await page.evaluate(async url => {
    async function pixels(src: string, time: number) {
      const element = document.createElement('video')
      element.muted = true
      try {
        await new Promise<void>((resolve, reject) => {
          element.onloadeddata = () => resolve()
          element.onerror = () => reject(new Error(element.error?.message ?? '读取失败'))
          element.src = src
        })
        await new Promise<void>(resolve => { element.onseeked = () => resolve(); element.currentTime = time })
        const canvas = document.createElement('canvas'); canvas.width = 32; canvas.height = 18
        const context = canvas.getContext('2d')!
        context.fillStyle = '#000'; context.fillRect(0, 0, 32, 18)
        const scale = Math.min(32 / element.videoWidth, 18 / element.videoHeight)
        const width = element.videoWidth * scale, height = element.videoHeight * scale
        context.drawImage(element, (32 - width) / 2, (18 - height) / 2, width, height)
        return [...context.getImageData(0, 0, 32, 18).data]
      } finally { element.pause(); element.removeAttribute('src'); element.load() }
    }
    function difference(a: number[], b: number[]) { return a.reduce((sum, n, i) => sum + Math.abs(n - b[i]!), 0) / a.length }
    const first = await pixels(url, .2), second = await pixels(url, 1.35)
    const expectedFirst = await pixels('/api/assets/export-a/file', 1.2)
    const expectedSecond = await pixels('/api/assets/export-b/file', 4.2)
    return { firstError: difference(first, expectedFirst), secondError: difference(second, expectedSecond) }
  }, outputUrl)
  await testInfo.attach('output-frame-comparison', { body: JSON.stringify(comparison), contentType: 'application/json' })
  expect(comparison.firstError).toBeLessThan(12)
  expect(comparison.secondError).toBeLessThan(12)
  const tracks = await page.evaluate(async url => {
    let preview = ''
    async function frame(src: string, time: number) {
      const video = document.createElement('video'); video.muted = true
      try {
        await new Promise<void>((resolve, reject) => {
          video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error(video.error?.message)); video.src = src
        })
        await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = time })
        const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180
        const context = canvas.getContext('2d')!; context.drawImage(video, 0, 0, 320, 180)
        if (src === url && time === .9) {
          const full = document.createElement('canvas'); full.width = 1280; full.height = 720
          full.getContext('2d')!.drawImage(video, 0, 0, 1280, 720); preview = full.toDataURL('image/png')
        }
        return context.getImageData(0, 0, 320, 180).data
      } finally { video.pause(); video.removeAttribute('src'); video.load() }
    }
    const overlap = await frame(url, .9), original = await frame('/api/assets/export-a/file', 1.9)
    let red = 0, white = 0, redY = 0, whiteY = 0
    for (let y = 100; y < 160; y++) for (let x = 20; x < 300; x++) {
      const i = (y * 320 + x) * 4, r = overlap[i]!, g = overlap[i + 1]!, b = overlap[i + 2]!
      const difference = Math.max(Math.abs(r - original[i]!), Math.abs(g - original[i + 1]!), Math.abs(b - original[i + 2]!))
      if (difference < 75) continue
      if (r > 160 && g < 90 && b < 90) { red++; redY += y }
      if (r > 200 && g > 200 && b > 200) { white++; whiteY += y }
    }
    const tailCaption = await frame(url, 2.2), tail = await frame(url, 3.1)
    let cyan = 0
    for (let i = 0; i < tailCaption.length; i += 4) if (tailCaption[i]! < 100 && tailCaption[i + 1]! > 160 && tailCaption[i + 2]! > 160) cyan++
    const black = tail.reduce((sum, n, i) => sum + (i % 4 === 3 ? 0 : n), 0) / (320 * 180 * 3)
    const context = new OfflineAudioContext(2, 48000, 48000)
    const audio = await context.decodeAudioData(await (await fetch(url)).arrayBuffer())
    const samples = audio.getChannelData(0), rate = audio.sampleRate
    function rms(start: number, end: number) {
      const data = samples.slice(Math.round(start * rate), Math.round(end * rate))
      return Math.sqrt(data.reduce((sum, v) => sum + v * v, 0) / data.length)
    }
    let sin = 0, cos = 0; const count = Math.round(.15 * rate), from = Math.round(3 * rate)
    for (let i = 0; i < count; i++) {
      sin += samples[from + i]! * Math.sin(2 * Math.PI * 1100 * i / rate)
      cos += samples[from + i]! * Math.cos(2 * Math.PI * 1100 * i / rate)
    }
    return { preview, red, white, redY: redY / red, whiteY: whiteY / white, cyan, black,
      gapRms: rms(2.05, 2.25), originalRms: rms(.1, .3), tailTone: 2 * Math.hypot(sin, cos) / count }
  }, outputUrl)
  const { preview, ...measurements } = tracks
  await writeFile(testInfo.outputPath('project-subtitles.png'), Buffer.from(preview.split(',')[1]!, 'base64'))
  await testInfo.attach('project-three-tracks', { body: JSON.stringify(measurements), contentType: 'application/json' })
  console.log('Project output checks', JSON.stringify(measurements))
  expect(tracks.red).toBeGreaterThan(25); expect(tracks.white).toBeGreaterThan(25)
  expect(tracks.redY).toBeGreaterThan(tracks.whiteY + 4)
  expect(tracks.cyan).toBeGreaterThan(25); expect(tracks.black).toBeLessThan(3)
  expect(tracks.gapRms).toBeLessThan(.001); expect(tracks.originalRms).toBeGreaterThan(.02)
  expect(tracks.tailTone).toBeCloseTo(1600 / 32768 * .25, 2)
  await expect(page.locator('.save-status')).toHaveText('已保存')
  await expect(page.getByTitle('撤销编辑', { exact: true })).toBeDisabled()
  await page.screenshot({ path: testInfo.outputPath('video-export.png') })
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(page.locator('.video-export-dialog')).toHaveCount(0)
  expect(blocked).toEqual([])
  expect(errors).toEqual([])
})

test('整数微秒末尾：真实MP4允许舍入差异，仍拒绝一个微秒的实际越界', async ({ page, request }, testInfo) => {
  // 默认用仓库样本；指定资产时只GET原文件，不读取/修改用户工程。
  const assetId = process.env.EDITOR_EXPORT_ASSET_ID
  let video: Buffer
  if (assetId) {
    const response = await request.get(`/api/assets/${encodeURIComponent(assetId)}/file`)
    expect(response.ok()).toBe(true); video = await response.body()
  } else video = await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url))
  const input = new Input({ formats: [MP4], source: new BlobSource(new Blob([new Uint8Array(video)])) })
  let duration: number
  try { duration = await input.computeDuration() } finally { input.dispose() }
  // 用户样本5.041666666666667四舍五入为5.041667；默认6.08样本加同量级误差。
  const end = assetId ? Math.round(duration * 1e6) / 1e6 : duration + .000000333
  const blocked: string[] = []
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const path = new URL(route.request().url()).pathname
    if (route.request().method() === 'GET' && path === '/api/projects') { await route.fulfill({ json: [] }); return }
    if (route.request().method() === 'GET' && path === '/api/assets/rounding-source/file') {
      await route.fulfill({ body: video, contentType: 'video/mp4' }); return
    }
    blocked.push(`${route.request().method()} ${path}`); await route.abort()
  })
  await page.goto('/editor')
  const result = await page.evaluate(async ({ duration, end }) => {
    const exportModule = '/src/views/editor/exportProject.ts', mediaModule = '/node_modules/.vite/deps/mediabunny.js'
    const { exportProject }: typeof import('../src/views/editor/exportProject') = await import(exportModule)
    const { Input, BlobSource, MP4 }: typeof import('mediabunny') = await import(mediaModule)
    const snapshot = { assets: [{ id: 'rounding-source', name: '末尾舍入验证', duration: Math.max(duration, end) }],
      clips: [{ id: 'v', assetId: 'rounding-source', sourceStart: 0, sourceEnd: end }], subtitles: [], audioClips: [] }
    const before = JSON.stringify(snapshot), signal = new AbortController().signal
    const output = await exportProject(snapshot, signal, () => {})
    const input = new Input({ formats: [MP4], source: new BlobSource(output) })
    let outputDuration: number, codec: string | null
    try { outputDuration = await input.computeDuration(); codec = await (await input.getPrimaryVideoTrack())!.getCodec() }
    finally { input.dispose() }
    const unchanged = before === JSON.stringify(snapshot)
    snapshot.clips[0]!.sourceEnd = (Math.round(duration * 1e6) + 1) / 1e6
    let error = ''
    try { await exportProject(snapshot, signal, () => {}) }
    catch (reason) { error = (reason as Error).message }
    return { outputDuration, codec, size: output.size, unchanged, error }
  }, { duration, end })
  await testInfo.attach('rounded-end', { body: JSON.stringify({ sourceDuration: duration, keptEnd: end, ...result }), contentType: 'application/json' })
  expect(result.size).toBeGreaterThan(1000); expect(result.codec).toBe('avc')
  expect(Math.abs(result.outputDuration - end)).toBeLessThan(.08)
  expect(result.unchanged).toBe(true); expect(result.error).toContain('超出实际时长')
  expect(blocked).toEqual([])
})

for (const mode of ['完整原视频', '纯音乐', '纯字幕', '长音乐裁短']) {
  test(`成片导出边界：${mode}`, async ({ page }) => {
    const video = await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url))
    let music = Buffer.from(await makeDemoMusic().arrayBuffer())
    const whole = mode === '完整原视频', longMusic = mode === '长音乐裁短', audioOnly = mode === '纯音乐' || longMusic
    if (longMusic) {
      // 真实300秒WAV，8kHz单声道约4.8MB；不是只把工程duration改成300。
      // 每5秒重复原测试音型，源240秒是220Hz，241秒是660Hz。
      const short = music, rate = 8000, samples = rate * 300
      music = Buffer.alloc(44 + samples * 2); short.copy(music, 0, 0, 44)
      music.writeUInt32LE(music.length - 8, 4); music.writeUInt32LE(rate, 24)
      music.writeUInt32LE(rate * 2, 28); music.writeUInt32LE(samples * 2, 40)
      for (let i = 0; i < samples; i++) music.writeInt16LE(short.readInt16LE(44 + (i % (rate * 5)) * 6 * 2), 44 + i * 2)
    }
    const snapshot = { assetId: whole ? 'whole' : null, assets: whole ? [{ id: 'whole', name: '完整原视频', duration: 6.08 }] : [],
      clips: whole ? [{ id: 'v', assetId: 'whole', sourceStart: 0, sourceEnd: 6.08 }] : [], selectedClipId: whole ? 'v' : null,
      subtitles: !whole && !audioOnly ? [{ id: 's', text: '只有字幕也可以导出', start: 0, end: 2, fontSize: 36, color: '#ffffff' }] : [],
      audioClips: audioOnly ? [{ id: 'm', assetId: 'music-only', name: '音乐', duration: longMusic ? 300 : 5,
        sourceStart: longMusic ? 240 : 1, sourceEnd: longMusic ? 242.8 : 3, start: longMusic ? .2 : 0, volume: .5 }] : [],
    }
    const blocked: string[] = []
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
      const request = route.request(), path = new URL(request.url()).pathname
      if (path === '/api/projects/export-boundary' && request.method() === 'GET') {
        await route.fulfill({ json: { id: 'export-boundary', name: mode, version: 1, snapshot } }); return
      }
      if (['/api/assets/whole/file', '/api/assets/music-only/file'].includes(path) && request.method() === 'GET') {
        await route.fulfill({ body: path.includes('whole') ? video : music, contentType: path.includes('whole') ? 'video/mp4' : 'audio/wav' }); return
      }
      blocked.push(`${request.method()} ${path}`); await route.abort()
    })
    await page.goto('/projects/export-boundary/editor')
    await expect(page.getByRole('button', { name: '导出成片', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: '导出成片', exact: true }).click()
    await page.getByRole('button', { name: '开始导出成片', exact: true }).click()
    await expect(page.getByRole('link', { name: '下载成片MP4' })).toBeVisible({ timeout: 90_000 })
    const url = (await page.getByRole('link', { name: '下载成片MP4' }).getAttribute('href'))!
    const info = await page.evaluate(async url => {
      const moduleUrl = '/node_modules/.vite/deps/mediabunny.js'
      const { Input, BlobSource, MP4 }: typeof import('mediabunny') = await import(moduleUrl)
      const input = new Input({ formats: [MP4], source: new BlobSource(await (await fetch(url)).blob()) })
      try { return { duration: await input.computeDuration(), codec: await (await input.getPrimaryVideoTrack())!.getCodec() } }
      finally { input.dispose() }
    }, url)
    expect(Math.abs(info.duration - (whole ? 6.08 : longMusic ? 3 : 2))).toBeLessThan(.08)
    expect(info.codec).toBe('avc')
    if (longMusic) {
      // 再解码实际导出文件：开头0.2秒保留空白，之后是源240秒/241秒对应声音及50%音量。
      const sound = await page.evaluate(async url => {
        const context = new OfflineAudioContext(2, 48000, 48000)
        const audio = await context.decodeAudioData(await (await fetch(url)).arrayBuffer())
        const data = audio.getChannelData(0), rate = audio.sampleRate
        function tone(start: number, frequency: number) {
          let sin = 0, cos = 0; const count = Math.round(.15 * rate), from = Math.round(start * rate)
          for (let i = 0; i < count; i++) {
            sin += data[from + i]! * Math.sin(2 * Math.PI * frequency * i / rate)
            cos += data[from + i]! * Math.cos(2 * Math.PI * frequency * i / rate)
          }
          return 2 * Math.hypot(sin, cos) / count
        }
        const gap = data.slice(Math.round(.03 * rate), Math.round(.15 * rate))
        return { gap: Math.sqrt(gap.reduce((sum, v) => sum + v * v, 0) / gap.length),
          first: tone(.4, 220), second: tone(1.4, 660), wrong: tone(.4, 660) }
      }, url)
      expect(sound.gap).toBeLessThan(.001)
      expect(sound.first).toBeCloseTo(1600 / 32768 * .5, 2)
      expect(sound.second).toBeCloseTo(1600 / 32768 * .5, 2)
      expect(sound.wrong).toBeLessThan(.003)
    }
    expect(blocked).toEqual([])
    await expect(page.locator('.save-status')).toHaveText('已保存')
  })
}

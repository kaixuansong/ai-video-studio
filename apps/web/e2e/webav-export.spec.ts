import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import { BlobSource, Input, MP4 } from 'mediabunny'

// 真实浏览器合成：不用API/模型/用户工程；Mediabunny读取、WebAV合成。
test('三轨适配：相同源时间画面、字幕、音乐音量、原声与取消', async ({ page }, testInfo) => {
  const errors: string[] = [], blocked: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/api/**', route => { blocked.push(route.request().url()); return route.abort() })
  await page.goto('/labs/webav-export')
  await page.getByRole('button', { name: '开始三轨合成' }).click()
  await page.getByRole('button', { name: '取消合成' }).click()
  await expect(page.locator('.lab-status')).toContainText('已取消')
  await expect(page.getByRole('link', { name: '下载三轨MP4' })).toHaveCount(0)
  await page.getByRole('button', { name: '开始三轨合成' }).click()
  await expect(page.locator('.lab-status')).toContainText('合成 0%')
  await page.getByRole('button', { name: '取消合成' }).click()
  await expect(page.locator('.lab-status')).toContainText('已取消')
  await expect(page.getByRole('link', { name: '下载三轨MP4' })).toHaveCount(0)
  await page.getByRole('button', { name: '开始三轨合成' }).click()
  await expect(page.getByRole('link', { name: '下载三轨MP4' })).toBeVisible({ timeout: 90_000 })
  const resultUrl = (await page.getByRole('link', { name: '下载三轨MP4' }).getAttribute('href'))!
  const pendingDownload = page.waitForEvent('download')
  await page.getByRole('link', { name: '下载三轨MP4' }).click()
  const download = await pendingDownload
  expect(download.suggestedFilename()).toBe('webav-三轨验证.mp4')
  const file = testInfo.outputPath('webav-three-tracks.mp4')
  await download.saveAs(file)
  const bytes = await readFile(file)
  const input = new Input({ formats: [MP4], source: new BlobSource(new Blob([new Uint8Array(bytes)])) })
  try {
    expect(await input.canRead()).toBe(true)
    const video = (await input.getPrimaryVideoTrack())!, audio = (await input.getPrimaryAudioTrack())!
    expect(await video.getCodec()).toBe('avc')
    expect([await video.getDisplayWidth(), await video.getDisplayHeight()]).toEqual([1280, 720])
    expect(Math.abs(await input.computeDuration() - 3.6)).toBeLessThan(.08)
    expect(await audio.getCodec()).toBe('aac')
    expect(await input.getTracks()).toHaveLength(2)
  } finally { input.dispose() }

  const measurements = await page.evaluate(async url => {
    async function pixels(src: string, time: number) {
      const video = document.createElement('video'); video.muted = true
      try {
        await new Promise<void>((resolve, reject) => {
          video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error(video.error?.message))
          video.src = src
        })
        await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = time })
        const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180
        const ctx = canvas.getContext('2d')!
        ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 320, 180)
        const scale = Math.min(320 / video.videoWidth, 180 / video.videoHeight)
        const w = video.videoWidth * scale, h = video.videoHeight * scale
        ctx.drawImage(video, (320 - w) / 2, (180 - h) / 2, w, h)
        return ctx.getImageData(0, 0, 320, 180).data
      } finally { video.pause(); video.removeAttribute('src'); video.load() }
    }
    const frames = []
    for (const [outputTime, src, sourceTime] of [
      [.3, '/mock/demo-video.mp4', 1.3], [.9, '/mock/demo-video.mp4', 1.9],
      [1.5, '/mock/demo916-video.mp4', 3.3], [2.1, '/mock/demo916-video.mp4', 3.9],
    ] as const) {
      const actual = await pixels(url, outputTime)
      // 不再寻找相邻源帧“凑通过”：直接比较工程要求的相同源秒数。
      const expected = await pixels(src, sourceTime)
      let topError = 0, subtitleDifference = 0, captionPixels = 0
      for (let y = 0; y < 180; y++) for (let x = 0; x < 320; x++) {
        const i = (y * 320 + x) * 4
        const error = (Math.abs(actual[i]! - expected[i]!) + Math.abs(actual[i + 1]! - expected[i + 1]!) + Math.abs(actual[i + 2]! - expected[i + 2]!)) / 3
        if (y < 135) topError += error
        if (y >= 142 && y < 157) {
          subtitleDifference += error
          if (error > 40 && actual[i]! > 170 && actual[i + 1]! > 170 && actual[i + 2]! > 170) captionPixels++
        }
      }
      frames.push({ outputTime, topError: topError / (320 * 135), subtitleDifference: subtitleDifference / (320 * 15), captionPixels })
    }
    const tail = await pixels(url, 2.8)
    const tailBrightness = tail.reduce((sum, n, i) => sum + (i % 4 === 3 ? 0 : n), 0) / (320 * 180 * 3)
    const ctx = new OfflineAudioContext(2, 48000, 48000)
    const sound = await ctx.decodeAudioData(await (await fetch(url)).arrayBuffer())
    const source = await ctx.decodeAudioData(await (await fetch('/mock/demo-video.mp4')).arrayBuffer())
    function rms(audio: AudioBuffer, start: number, end: number) {
      const values = audio.getChannelData(0).slice(Math.round(start * audio.sampleRate), Math.round(end * audio.sampleRate))
      return Math.sqrt(values.reduce((sum, n) => sum + n * n, 0) / values.length)
    }
    function tone(start: number, frequency: number) {
      const data = sound.getChannelData(0), rate = sound.sampleRate
      let sin = 0, cos = 0; const count = Math.round(rate * .15), from = Math.round(rate * start)
      for (let i = 0; i < count; i++) {
        const phase = 2 * Math.PI * frequency * i / rate
        sin += data[from + i]! * Math.sin(phase); cos += data[from + i]! * Math.cos(phase)
      }
      return 2 * Math.hypot(sin, cos) / count
    }
    return { frames, tailBrightness, audioDuration: sound.duration,
      originalRms: rms(source, 1.1, 1.3), beforeMusicRms: rms(sound, .1, .3),
      music660: tone(.7, 660), musicWrong220: tone(.7, 220),
      tail1100: tone(2.7, 1100), tailWrong220: tone(2.7, 220), tailRms: rms(sound, 2.7, 2.9) }
  }, resultUrl)
  await testInfo.attach('three-track-measurements', { body: JSON.stringify(measurements, null, 2), contentType: 'application/json' })
  console.log('WebAV measurements', JSON.stringify(measurements))
  for (const frame of measurements.frames) expect(frame.topError).toBeLessThan(8)
  expect(measurements.frames[0]!.captionPixels).toBeLessThan(40)
  expect(measurements.frames[1]!.captionPixels).toBeGreaterThan(60)
  expect(measurements.frames[2]!.captionPixels).toBeGreaterThan(60)
  expect(measurements.frames[3]!.captionPixels).toBeLessThan(40)
  expect(measurements.tailBrightness).toBeLessThan(3)
  expect(measurements.music660).toBeGreaterThan(.012)
  // 视频原声也有220Hz成分，不能把输出220Hz当成裁剪错误；纯音乐尾部才可独立比较。
  expect(measurements.tailWrong220).toBeLessThan(.005)
  expect(measurements.tail1100).toBeCloseTo(1600 / 32768 * .5, 2)
  expect(measurements.tailRms).toBeGreaterThan(.015)
  expect(measurements.originalRms).toBeGreaterThan(.05)
  expect(measurements.beforeMusicRms).toBeGreaterThan(.05)
  expect(Math.abs(measurements.beforeMusicRms - measurements.originalRms)).toBeLessThan(.04)
  // 核验适配后的0/50%/100%音量在clone/split/addSprite链条中都不再衰减。
  const volumeProbe = await page.evaluate(async () => {
    const moduleUrl = '/node_modules/.vite/deps/@webav_av-cliper.js'
    const { AudioClip }: typeof import('@webav/av-cliper') = await import(moduleUrl)
    const sourceModule = '/src/shared/media/webavSources.ts'
    const { readAudioRange }: typeof import('../src/shared/media/webavSources') = await import(sourceModule)
    const musicModule = '/src/views/media-lab/demoMusic.ts'
    const { makeDemoMusic }: typeof import('../src/views/media-lab/demoMusic') = await import(musicModule)
    const results = []
    function rms(clip: InstanceType<typeof AudioClip>) {
      const data = clip.getPCMData()[0]!
      return Math.sqrt(data.reduce((sum, n) => sum + n * n, 0) / data.length)
    }
    for (const volume of [0, .5, 1]) {
      const original = await readAudioRange(makeDemoMusic(), { start: 1, end: 4.2 }, volume, new AbortController().signal)
      await original.ready
      const before = rms(original), clone = await original.clone(), again = await clone.clone()
      const parts = await again.split(1_000_000)
      await Promise.all(parts.map(p => p.ready))
      results.push({ volume, before, after: rms(original), cloned: rms(clone), again: rms(again), split: rms(parts[0]!) })
      original.destroy(); clone.destroy(); again.destroy(); parts.forEach(p => p.destroy())
    }
    return results
  })
  await testInfo.attach('volume-clone-probe', { body: JSON.stringify(volumeProbe), contentType: 'application/json' })
  console.log('Adapted volume probe', JSON.stringify(volumeProbe))
  for (const value of volumeProbe) {
    expect(value.after).toBeCloseTo(value.before, 5)
    expect(value.cloned).toBeCloseTo(value.before, 5)
    expect(value.again).toBeCloseTo(value.before, 5)
    expect(value.split).toBeCloseTo(value.before, 4)
  }
  expect(volumeProbe[0]!.before).toBe(0)
  expect(volumeProbe[1]!.before / volumeProbe[2]!.before).toBeCloseTo(.5, 4)
  await page.locator('.result video').evaluate((video: HTMLVideoElement) => new Promise<void>(resolve => {
    video.onseeked = () => { video.onseeked = null; resolve() }; video.currentTime = .9
  }))
  await page.screenshot({ path: testInfo.outputPath('webav-three-tracks.png') })
  // 再通过真实滑块分别导出100%和静音，检查最终AAC，而不只检查PCM准备函数。
  const exportedLevels = []
  for (const key of ['End', 'Home']) {
    await page.locator('.music-volume').focus(); await page.locator('.music-volume').press(key)
    await page.getByRole('button', { name: '开始三轨合成' }).click()
    await expect(page.getByRole('link', { name: '下载三轨MP4' })).toBeVisible({ timeout: 90_000 })
    const nextUrl = (await page.getByRole('link', { name: '下载三轨MP4' }).getAttribute('href'))!
    expect(nextUrl).not.toBe(resultUrl)
    exportedLevels.push(await page.evaluate(async url => {
      const ctx = new OfflineAudioContext(2, 48000, 48000)
      const sound = await ctx.decodeAudioData(await (await fetch(url)).arrayBuffer())
      const values = sound.getChannelData(0).slice(Math.round(sound.sampleRate * 2.7), Math.round(sound.sampleRate * 2.9))
      return Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length)
    }, nextUrl))
  }
  await testInfo.attach('exported-volume-levels', { body: JSON.stringify(exportedLevels), contentType: 'application/json' })
  expect(exportedLevels[0]! / measurements.tailRms).toBeCloseTo(2, 1)
  expect(exportedLevels[1]).toBeLessThan(.0001)
  expect(blocked).toEqual([]); expect(errors).toEqual([])
})

test('三轨适配：本地无原声MP4、非零呈现起点和旋转画面', async ({ page }, testInfo) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/api/**', route => route.abort())
  await page.goto('/labs/webav-export')
  // 仅测试中用成熟库生成确定性短样本，不写MP4解析/字节补丁，不上传文件。
  const fixtures = await page.evaluate(async () => {
    const moduleUrl = '/node_modules/.vite/deps/mediabunny.js'
    const { Output, BufferTarget, CanvasSource, Mp4OutputFormat, Input, BlobSource, MP4 }: typeof import('mediabunny') = await import(moduleUrl)
    const clips = []
    for (const [start, rotation] of [[0, 0], [.4, 90]] as const) {
      const target = new BufferTarget(), output = new Output({ target, format: new Mp4OutputFormat() })
      const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180
      const context = canvas.getContext('2d')!, source = new CanvasSource(canvas, { codec: 'avc', bitrate: 500_000 })
      output.addVideoTrack(source, { rotation })
      await output.start()
      for (let i = 0; i < 150; i++) {
        context.fillStyle = '#163d85'; context.fillRect(0, 0, 320, 180)
        context.fillStyle = '#dc7730'; context.fillRect(160, 0, 160, 180)
        context.fillStyle = '#ffffff'; context.fillRect((i * 3) % 280, 40, 40, 60)
        context.fillStyle = '#43cd77'; context.fillRect(0, 140, 80, 40)
        await source.add(start + i / 30, 1 / 30)
      }
      source.close(); await output.finalize()
      const bytes = [...new Uint8Array(target.buffer!)], input = new Input({ formats: [MP4], source: new BlobSource(new Blob([target.buffer!])) })
      const track = (await input.getPrimaryVideoTrack())!
      clips.push({ bytes, first: await track.getFirstTimestamp(), rotation: await track.getRotation(), audio: !!(await input.getPrimaryAudioTrack()) })
      input.dispose()
    }
    return clips
  })
  expect(fixtures[0]!.first).toBeCloseTo(0)
  expect(fixtures[1]!.first).toBeCloseTo(.4)
  expect(fixtures.map(f => f.audio)).toEqual([false, false])
  expect(fixtures[1]!.rotation).toBe(90)
  await page.locator('input[type=file]').nth(0).setInputFiles({ name: '零起点-无原声.mp4', mimeType: 'video/mp4', buffer: Buffer.from(fixtures[0]!.bytes) })
  await page.locator('input[type=file]').nth(1).setInputFiles({ name: '非零起点-旋转90度.mp4', mimeType: 'video/mp4', buffer: Buffer.from(fixtures[1]!.bytes) })
  await page.getByRole('button', { name: '开始三轨合成' }).click()
  await expect(page.getByRole('link', { name: '下载三轨MP4' })).toBeVisible({ timeout: 90_000 })
  const url = (await page.getByRole('link', { name: '下载三轨MP4' }).getAttribute('href'))!
  const checks = await page.evaluate(async ({ url, fixtures }) => {
    const sourceModule = '/src/shared/media/webavSources.ts'
    const { BunnyVideoClip }: typeof import('../src/shared/media/webavSources') = await import(sourceModule)
    const files = fixtures.map(f => new Blob([new Uint8Array(f.bytes)], { type: 'video/mp4' }))
    const clip = new BunnyVideoClip(files[1]!, { start: 0, end: 1 })
    await clip.ready
    const noEarlyFrame = (await clip.tick(0)).video === null
    const dimensions = [clip.meta.width, clip.meta.height]
    clip.destroy()
    const sourceUrls = files.map(f => URL.createObjectURL(f))
    async function pixels(src: string, time: number) {
      const video = document.createElement('video'); video.muted = true
      try {
        await new Promise<void>((resolve, reject) => {
          video.onloadeddata = () => resolve(); video.onerror = () => reject(new Error(video.error?.message)); video.src = src
        })
        await new Promise<void>(resolve => { video.onseeked = () => resolve(); video.currentTime = time })
        const canvas = document.createElement('canvas'); canvas.width = 320; canvas.height = 180
        const context = canvas.getContext('2d')!; context.fillStyle = '#000'; context.fillRect(0, 0, 320, 180)
        const scale = Math.min(320 / video.videoWidth, 180 / video.videoHeight)
        const w = video.videoWidth * scale, h = video.videoHeight * scale
        context.drawImage(video, (320 - w) / 2, (180 - h) / 2, w, h)
        return context.getImageData(0, 0, 320, 135).data
      } finally { video.pause(); video.removeAttribute('src'); video.load() }
    }
    const differences = []
    try {
      for (const [time, index, sourceTime] of [[.3, 0, 1.3], [1.5, 1, 3.3], [2.1, 1, 3.9]]) {
        const a = await pixels(url, time!), b = await pixels(sourceUrls[index!]!, sourceTime!)
        differences.push(a.reduce((sum, value, i) => sum + Math.abs(value - b[i]!), 0) / a.length)
      }
      return { noEarlyFrame, dimensions, differences }
    } finally { sourceUrls.forEach(u => URL.revokeObjectURL(u)) }
  }, { url, fixtures })
  expect(checks.noEarlyFrame).toBe(true)
  expect(checks.dimensions).toEqual([180, 320])
  checks.differences.forEach(value => expect(value).toBeLessThan(8))
  await testInfo.attach('nonzero-rotation-checks', { body: JSON.stringify(checks), contentType: 'application/json' })
  expect(errors).toEqual([])
})

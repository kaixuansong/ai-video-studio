import { readFile } from 'node:fs/promises'
import { test, expect, type Locator } from '@playwright/test'
import { editorProjectSchema, type EditorProject } from '../src/shared/api/editorProjects'
import { makeDemoMusic } from '../src/views/media-lab/demoMusic'

// 真实MP4/WAV与浏览器解码；工程GET/PUT仅保存在本次测试内存，不写用户数据库。
test('片段原声：同源独立设置、分割/历史/恢复、切点预览、静音仍保留音乐及实际导出音量', async ({ page }, testInfo) => {
  const video = await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url))
  const music = Buffer.from(await makeDemoMusic().arrayBuffer())
  let project: EditorProject = { id: 'volume-fixture', name: '片段原声音量', version: 1, snapshot: {
    assetId: 'video', assets: [{ id: 'video', name: '同一素材', duration: 6.08 }],
    // 三次引用相同源区间，原声波形相同，便于比较导出100%/50%/静音。
    clips: ['a', 'b', 'c'].map(id => ({ id, assetId: 'video', sourceStart: 1, sourceEnd: 2 })), selectedClipId: 'a', subtitles: [],
    audioClips: [{ id: 'm', assetId: 'music', name: '背景测试音', duration: 5,
      sourceStart: 1, sourceEnd: 4, start: 0, volume: .1 }],
  } }
  const blocked: string[] = [], errors: string[] = []
  let saves = 0
  page.on('pageerror', error => errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (path === '/api/projects/volume-fixture') {
      if (request.method() === 'GET') { await route.fulfill({ json: project }); return }
      if (request.method() === 'PUT') {
        const body = request.postDataJSON() as { name: string; snapshot: unknown; version: number }
        expect(body.version).toBe(project.version)
        project = editorProjectSchema.parse({ ...body, id: project.id, version: project.version + 1 })
        saves++; await route.fulfill({ json: project }); return
      }
    }
    if (request.method() === 'GET' && ['/api/assets/video/file', '/api/assets/music/file'].includes(path)) {
      const body = path.includes('/music/') ? music : video
      const contentType = path.includes('/music/') ? 'audio/wav' : 'video/mp4'
      const range = /bytes=(\d+)-(\d*)/.exec(request.headers().range ?? '')
      if (!range) { await route.fulfill({ body, contentType, headers: { 'Accept-Ranges': 'bytes' } }); return }
      const start = Number(range[1]), end = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1
      await route.fulfill({ status: 206, body: body.subarray(start, end + 1), contentType,
        headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${body.length}` } }); return
    }
    blocked.push(`${request.method()} ${path}`); await route.abort()
  })
  async function change(field: Locator, value: string) { await field.fill(value); await field.press('Tab') }
  const media = page.locator('.preview-video')
  const volume = page.locator('.video-volume')
  await page.goto('/projects/volume-fixture/editor')
  await expect(page.locator('.inspector-start')).toBeEnabled()
  await expect(volume).toHaveValue('100'); await expect(page.locator('.save-status')).toHaveText('已保存')
  await change(volume, '35')
  expect(await media.evaluate((v: HTMLVideoElement) => v.volume)).toBe(.35)
  await page.getByTitle('撤销编辑', { exact: true }).click(); await expect(volume).toHaveValue('100')
  await page.getByTitle('重做编辑', { exact: true }).click(); await expect(volume).toHaveValue('35')
  await page.locator('.asset-preview-button').click()
  await expect.poll(() => page.locator('.source-preview-video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(2)
  expect(await page.locator('.source-preview-video').evaluate((v: HTMLVideoElement) => v.volume)).toBe(1)
  await page.locator('.return-timeline').click(); await expect(volume).toHaveValue('35')
  await change(volume, '100')
  await page.locator('.video-clip').nth(1).click(); await change(volume, '50')
  await media.evaluate((v: HTMLVideoElement) => { v.currentTime = 1.5 })
  await expect.poll(() => media.evaluate((v: HTMLVideoElement) => v.seeking)).toBe(false)
  await page.getByTitle('分割', { exact: true }).click(); await expect(page.locator('.video-clip')).toHaveCount(4)
  await page.locator('.video-clip').nth(2).click(); await expect(volume).toHaveValue('50')
  await page.getByTitle('撤销编辑', { exact: true }).click(); await expect(page.locator('.video-clip')).toHaveCount(3)
  await page.locator('.video-clip').nth(2).click(); await page.locator('.video-mute').click()
  await expect(volume).toHaveValue('0')
  await page.locator('.save-button').click(); await expect(page.locator('.save-status')).toHaveText('已保存')
  expect(project.snapshot.clips.map(c => c.volume ?? 1)).toEqual([1, .5, 0])
  await page.reload(); await expect(page.locator('.inspector-start')).toBeEnabled()
  await expect(volume).toHaveValue('0')
  await expect(page.getByTitle('撤销编辑', { exact: true })).toBeDisabled()
  // 同源自动切段不换DOM节点，但必须在每段播放前应用自己的原声音量。
  await page.locator('.video-clip').nth(0).click(); await page.locator('.preview-play-toggle').click()
  await expect.poll(() => media.evaluate((v: HTMLVideoElement) => v.volume)).toBe(1)
  await expect.poll(() => media.evaluate((v: HTMLVideoElement) => v.volume)).toBe(.5)
  await expect.poll(() => media.evaluate((v: HTMLVideoElement) => v.volume)).toBe(0)
  await expect.poll(() => media.evaluate((v: HTMLVideoElement) => v.paused)).toBe(true)
  await page.locator('.export-button').click(); await page.getByRole('button', { name: '开始导出成片', exact: true }).click()
  await expect(page.getByRole('link', { name: '下载成片MP4' })).toBeVisible({ timeout: 90_000 })
  const url = (await page.getByRole('link', { name: '下载成片MP4' }).getAttribute('href'))!
  const sound = await page.evaluate(async url => {
    const context = new OfflineAudioContext(2, 48000, 48000)
    const output = await context.decodeAudioData(await (await fetch(url)).arrayBuffer())
    const samples = output.getChannelData(0), rate = output.sampleRate
    function rms(start: number, end: number) {
      const data = samples.slice(Math.round(start * rate), Math.round(end * rate))
      return Math.sqrt(data.reduce((sum, v) => sum + v * v, 0) / data.length)
    }
    return { full: rms(.2, .7), half: rms(1.2, 1.7), mutedWithMusic: rms(2.2, 2.7), duration: output.duration }
  }, url)
  await testInfo.attach('original-audio-volumes', { body: JSON.stringify(sound), contentType: 'application/json' })
  expect(sound.full).toBeGreaterThan(.02)
  expect(sound.half / sound.full).toBeGreaterThan(.45); expect(sound.half / sound.full).toBeLessThan(.55)
  // 第三段原声已静音，只剩0.1倍测试音乐：1600/32768 ×0.1 /sqrt(2)。
  expect(sound.mutedWithMusic).toBeCloseTo(1600 / 32768 * .1 / Math.sqrt(2), 3)
  expect(Math.abs(sound.duration - 3)).toBeLessThan(.08)
  expect(saves).toBe(1); expect(blocked).toEqual([]); expect(errors).toEqual([])
  await page.getByRole('button', { name: '关闭', exact: true }).click()
  await page.locator('.video-clip').nth(1).click()
  await page.screenshot({ path: testInfo.outputPath('video-original-volume.png') })
  await expect(page.locator('.save-status')).toHaveText('已保存')
})

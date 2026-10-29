import { test, expect, type Locator } from '@playwright/test'

// 使用截图工程的现有猫/狗素材，只允许GET。不上传、不保存、不调用模型。
// 默认Edge解码配置，不传disable-accelerated-video-decode。
async function expectPicture(locator: Locator) {
  await expect.poll(() => locator.evaluate(node => {
    const canvas = document.createElement('canvas')
    canvas.width = 32; canvas.height = 32
    const context = canvas.getContext('2d')!
    context.drawImage(node as HTMLImageElement | HTMLVideoElement, 0, 0, 32, 32)
    const pixels = context.getImageData(0, 0, 32, 32).data
    const colors = new Set<number>()
    for (let i = 0; i < pixels.length; i += 4) {
      colors.add(((pixels[i]! >> 4) << 8) | ((pixels[i + 1]! >> 4) << 4) | (pixels[i + 2]! >> 4))
    }
    // 已知猫狗画面不应是纯绿/纯黑；只作为固定素材验收，不在生产猜测画面内容。
    return colors.size
  })).toBeGreaterThan(30)
}

test('真实猫狗工程：默认解码下刷新、静态封面、素材切换与返回', async ({ page }, testInfo) => {
  const projectId = process.env.EDITOR_MEDIA_PROJECT_ID
  test.skip(!projectId, '设置EDITOR_MEDIA_PROJECT_ID，指定包含两份猫狗视频的现有只读验收工程')
  const blocked: string[] = [], errors: string[] = [], mediaErrors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.text().startsWith('媒体错误：')) mediaErrors.push(message.text()) })
  await page.addInitScript(() => document.addEventListener('error', event => {
    if (event.target instanceof HTMLVideoElement) console.log('媒体错误：', JSON.stringify({
      src: event.target.currentSrc, code: event.target.error?.code, message: event.target.error?.message,
    }))
  }, true))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    if (route.request().method() === 'GET' && /^\/api\/(projects|assets)(\/|$)/.test(new URL(route.request().url()).pathname)) {
      await route.continue(); return
    }
    blocked.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`)
    await route.abort()
  })
  await page.goto(`/projects/${encodeURIComponent(projectId!)}/editor`)
  for (let round = 0; round < 4; round++) {
    if (round) await page.reload()
    await expect(page.locator('.inspector-start')).toBeEnabled()
    await expect(page.locator('.asset-thumbnail img')).toHaveCount(2)
    expect(await page.locator('.asset-thumbnail video').count()).toBe(0)
    for (const cover of await page.locator('.asset-thumbnail img').all()) {
      await expect.poll(() => cover.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
      await expectPicture(cover)
    }
    let previous: Awaited<ReturnType<Locator['elementHandle']>> | null = null
    for (const index of [0, 1, 0, 1]) {
      await page.locator('.asset-preview-button').nth(index).click()
      if (previous) expect(await previous.evaluate(video => video.getAttribute('src'))).toBeNull()
      const source = page.locator('.source-preview-video')
      await expect.poll(() => source.evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.seeking)).toBe(true)
      await source.evaluate((v: HTMLVideoElement) => v.play())
      await expect.poll(() => source.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(.2)
      await source.evaluate((v: HTMLVideoElement) => v.pause())
      await expectPicture(source)
      previous = await source.elementHandle()
      await expect(page.locator('.timeline-playhead')).toHaveClass(/is-source-preview/)
      await expect(page.locator('.save-status')).toHaveText('已保存')
    }
    await page.locator('.return-timeline').click()
    expect(await previous!.evaluate(video => video.getAttribute('src'))).toBeNull()
    await expect(page.locator('.source-preview-video')).toHaveCount(0)
    await expect.poll(() => page.locator('.preview-video').evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.seeking)).toBe(true)
    await expectPicture(page.locator('.preview-video'))
    await expect(page.locator('.save-status')).toHaveText('已保存')
  }
  await page.screenshot({ path: testInfo.outputPath('real-assets.png') })
  expect(blocked).toEqual([]); expect(errors).toEqual([]); expect(mediaErrors).toEqual([])
})

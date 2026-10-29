import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import type { AssetSummary } from '../src/shared/api/assets'

const summary: AssetSummary = {
  id: 'v',
  name: '中文视频.mp4',
  type: 'video',
  mimeType: 'video/mp4',
  ratio: null,
  duration: null,
  createdAt: '2026-10-29T00:00:00Z',
}

test('资产库只显示视频：真实横竖屏比例、元数据与不同宽度排版', async ({ page }, testInfo) => {
  const landscape = await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url))
  const portrait = await readFile(new URL('../public/mock/demo916-video.mp4', import.meta.url))
  const assets = Array.from({ length: 6 }, (_, index) => ({
    ...summary,
    id: `v${index}`,
    name: index % 2 ? '竖屏闹钟.mp4' : '横屏视频中文名称较长时仍然不会撑开卡片.mp4',
  }))
  const blocked: string[] = [],
    errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const path = new URL(route.request().url()).pathname
      if (route.request().method() === 'GET' && path === '/api/assets') {
        await route.fulfill({ json: [...assets, { ...summary, id: 'audio', type: 'audio' }] })
        return
      }
      const match = /^\/api\/assets\/v([0-5])\/file$/.exec(path)
      if (route.request().method() === 'GET' && match) {
        await route.fulfill({
          body: Number(match[1]) % 2 ? portrait : landscape,
          contentType: 'video/mp4',
        })
        return
      }
      blocked.push(`${route.request().method()} ${path}`)
      await route.abort()
    },
  )
  await page.goto('/assets')
  await expect(page.locator('.asset-count')).toHaveText('6 个视频')
  await expect(page.locator('.asset-card')).toHaveCount(6)
  await expect(page.locator('audio')).toHaveCount(0)
  await expect
    .poll(() =>
      page
        .locator('.asset-preview video')
        .evaluateAll((videos) => videos.every((node) => (node as HTMLVideoElement).videoWidth > 0)),
    )
    .toBe(true)
  for (const width of [1280, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 })
    const sizes = await page.locator('.asset-preview video').evaluateAll((videos) =>
      videos.map((node) => {
        const video = node as HTMLVideoElement,
          box = video.getBoundingClientRect()
        return {
          ratio: box.width / box.height,
          nativeRatio: video.videoWidth / video.videoHeight,
          width: box.width,
          error: video.error?.message,
        }
      }),
    )
    for (const size of sizes) {
      expect(size.ratio).toBeCloseTo(size.nativeRatio, 2)
      expect(size.width).toBeGreaterThan(250)
      expect(size.width).toBeLessThan(400)
      expect(size.error).toBeUndefined()
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  }
  await expect(page.locator('.asset-meta').first()).toContainText('×')
  await expect(page.locator('.asset-meta').first()).not.toContainText('0秒')
  // 实际播放一次，确认不是只有样式/元数据的空壳。
  await page
    .locator('video')
    .first()
    .evaluate((video: HTMLVideoElement) => video.play())
  await expect
    .poll(() =>
      page
        .locator('video')
        .first()
        .evaluate((video: HTMLVideoElement) => video.currentTime),
    )
    .toBeGreaterThan(0.1)
  await page
    .locator('video')
    .first()
    .evaluate((video: HTMLVideoElement) => video.pause())
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.screenshot({ path: testInfo.outputPath('assets-responsive.png'), fullPage: true })
  expect(blocked).toEqual([])
  expect(errors).toEqual([])
})

test('资产列表失败可重试，只有音频时为空，不读取音频文件', async ({ page }) => {
  let count = 0
  const blocked: string[] = []
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      if (
        route.request().method() === 'GET' &&
        new URL(route.request().url()).pathname === '/api/assets'
      ) {
        count++
        await route.fulfill(
          count === 1
            ? { status: 502, body: '读取失败' }
            : { json: [{ ...summary, type: 'audio' }] },
        )
        return
      }
      blocked.push(route.request().url())
      await route.abort()
    },
  )
  await page.goto('/assets')
  await expect(page.getByText('读取失败', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '重新加载' }).click()
  await expect(page.getByText('暂无视频资产', { exact: true })).toBeVisible()
  await expect(page.locator('.asset-count')).toHaveText('0 个视频')
  expect(count).toBe(2)
  expect(blocked).toEqual([])
})

test('历史视频文件404显示不可用卡片，不一直转圈或伪造0秒', async ({ page }) => {
  await page.route('**/api/assets', (route) => route.fulfill({ json: [summary] }))
  await page.route('**/api/assets/v/file', (route) =>
    route.fulfill({ status: 404, body: 'Not Found' }),
  )
  await page.goto('/assets')
  await expect(page.locator('.asset-unavailable')).toHaveText('视频暂不可用')
  await expect(page.locator('.asset-meta')).toHaveText('文件不存在或暂时无法读取')
  await expect(page.locator('.asset-count')).toHaveText('1 个视频')
})

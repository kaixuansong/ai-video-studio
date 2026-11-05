import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import type { ConversationDetail } from '../src/shared/api/conversations'

// 只改变页面的固定GET响应，不提交模型、视频生成、删除或数据库写入。
for (const ratio of ['16:9', '9:16'] as const) {
  test(`创建页布局：${ratio}结果、输入框不遮挡、历史折叠和不同宽度`, async ({ page }, testInfo) => {
    const video = await readFile(
      new URL(
        ratio === '16:9' ? '../public/mock/demo-video.mp4' : '../public/mock/demo916-video.mp4',
        import.meta.url,
      ),
    )
    const time = '2026-10-29T00:00:00Z'
    const detail: ConversationDetail = {
      id: 'layout',
      title: '小猫在客厅玩球的温暖午后',
      createdAt: time,
      updatedAt: time,
      turns: [
        {
          id: 'turn',
          prompt: '生成一段小猫在阳光下玩球的视频',
          mode: 'agent',
          ratio,
          createdAt: time,
          assistantContent:
            '一只毛茸茸的小猫在洒满阳光的客厅木地板上玩耍，前方是一颗红色小球。小猫伸出前爪轻轻拨动球，随后低下身体，跟着小球向前跳跃。\n\n镜头以低角度缓慢推进，保留自然光线、柔软毛发和轻松的生活感。',
          generationPrompt: null,
          action: 'generate_video',
          executionState: 'submitted',
          executionError: null,
          generationTasks: [
            {
              id: 'task',
              status: 'succeeded',
              ratio,
              duration: 5,
              resolution: '720p',
              videoUrl: null,
              errorMessage: null,
              asset: { id: 'media' },
              createdAt: time,
            },
          ],
        },
      ],
    }
    const blocked: string[] = [],
      errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route(
      (url) => url.pathname.startsWith('/api/'),
      async (route) => {
        const path = new URL(route.request().url()).pathname
        if (route.request().method() === 'GET' && path === '/api/conversations') {
          await route.fulfill({ json: [{ id: detail.id, title: detail.title, updatedAt: time }] })
          return
        }
        if (route.request().method() === 'GET' && path === '/api/conversations/layout') {
          await route.fulfill({ json: detail })
          return
        }
        if (route.request().method() === 'GET' && path === '/api/assets/media/file') {
          await route.fulfill({ body: video, contentType: 'video/mp4' })
          return
        }
        blocked.push(`${route.request().method()} ${path}`)
        await route.abort()
      },
    )
    await page.goto('/create?conversationId=layout')
    await expect(page.locator('.agent-plan')).toContainText('小猫')
    await expect
      .poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.videoWidth))
      .toBeGreaterThan(0)
    await page.locator('video').evaluate((v: HTMLVideoElement) => v.play())
    await expect
      .poll(() => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime))
      .toBeGreaterThan(0.1)
    await page.locator('video').evaluate((v: HTMLVideoElement) => v.pause())
    await expect(page.locator('.task-status')).toHaveText('已完成')
    await page.locator('.prompt-input').fill('保留这个草稿')
    for (const width of [1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 900 })
      await page.locator('.task-footer').scrollIntoViewIfNeeded()
      const geometry = await page.evaluate(() => {
        const videoBox = document.querySelector('video')!.getBoundingClientRect()
        const composer = document.querySelector('.inputComposer-area')!.getBoundingClientRect()
        const footer = document.querySelector('.task-footer')!.getBoundingClientRect()
        const area = document.querySelector('.generation-area')!.getBoundingClientRect()
        return {
          ratio: videoBox.width / videoBox.height,
          composerHeight: composer.height,
          footerBottom: footer.bottom,
          composerTop: composer.top,
          areaBottom: area.bottom,
          overflow: document.documentElement.scrollWidth > innerWidth,
        }
      })
      expect(geometry.ratio).toBeCloseTo(ratio === '16:9' ? 16 / 9 : 9 / 16, 2)
      expect(geometry.composerHeight).toBeLessThan(210)
      expect(geometry.footerBottom).toBeLessThanOrEqual(geometry.composerTop + 1)
      expect(geometry.areaBottom).toBeLessThanOrEqual(geometry.composerTop + 1)
      expect(geometry.overflow).toBe(false)
    }
    await page.getByTitle('收起历史记录').click()
    await expect(page.locator('.history-panel')).toHaveClass(/history-panel-collapsed/)
    await expect(page.locator('.prompt-input')).toHaveValue('保留这个草稿')
    await page.getByTitle('展开历史记录').click()
    await expect(page.locator('.history-panel')).not.toHaveClass(/history-panel-collapsed/)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.locator('.task-footer').scrollIntoViewIfNeeded()
    await page.screenshot({
      path: testInfo.outputPath(ratio === '16:9' ? 'create-landscape.png' : 'create-portrait.png'),
    })
    expect(blocked).toEqual([])
    expect(errors).toEqual([])
  })
}

test('新对话空态与紧凑输入，图片校验和首页布局保持', async ({ page }, testInfo) => {
  const blocked: string[] = []
  await page.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      if (
        route.request().method() === 'GET' &&
        new URL(route.request().url()).pathname === '/api/conversations'
      ) {
        await route.fulfill({ json: [] })
        return
      }
      blocked.push(route.request().url())
      await route.abort()
    },
  )
  await page.goto('/create')
  await expect(page.getByRole('heading', { name: '今天，想创作什么画面？' })).toBeVisible()
  await expect(page.locator('.prompt-composer')).toHaveClass(/is-compact/)
  await expect(page.locator('.image-hint')).toContainText('可能消耗额度')
  await page
    .locator('.file-input')
    .setInputFiles({ name: '无效.txt', mimeType: 'text/plain', buffer: Buffer.from('invalid') })
  await expect(page.locator('.image-error')).toContainText('请选择 JPG、PNG 或 WebP 图片')
  await page.locator('.prompt-input').fill('先给我一个方案，不生成视频')
  await expect(page.locator('.start-button')).toBeDisabled()
  await page.locator('.remove-image').click() // 明确放弃这张无效图片，才允许纯文本提交。
  await expect(page.locator('.start-button')).toBeEnabled()
  await page.screenshot({ path: testInfo.outputPath('create-empty.png') })
  await page.goto('/')
  await expect(page.locator('.prompt-composer')).not.toHaveClass(/is-compact/)
  expect(blocked).toEqual([])
})

import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import type { ConversationTurn, ReferenceImage } from '../src/shared/api/conversations'

test('参考图错误显示具体原因、错误码和请求标识，刷新不重试', async ({ page }, testInfo) => {
  const errorMessage = '参考图生成失败（HTTP 404）\n错误码：InvalidEndpointOrModel.NotFound\n原因：The model does not exist or you do not have access to it.\n请求标识：request-for-diagnosis'
  const turn: ConversationTurn = { id: 't', prompt: '先看小狗追球参考图', mode: 'agent', ratio: '16:9',
    assistantContent: '已准备静态画面。', generationPrompt: '小狗追球，镜头缓慢推进', imagePrompt: '小狗站在草地上，球在前方',
    action: 'prepare_image', executionState: 'idle', executionError: null, createdAt: '2026-10-30T01:00:00Z', generationTasks: [],
    referenceImage: { turnId: 't', status: 'failed', assetId: null, errorMessage } }
  const unexpected: string[] = []
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (request.method() === 'GET' && path === '/api/conversations') {
      await route.fulfill({ json: [{ id: 'c', title: '生图错误诊断', updatedAt: turn.createdAt }] }); return
    }
    if (request.method() === 'GET' && path === '/api/conversations/c') {
      await route.fulfill({ json: { id: 'c', title: '生图错误诊断', createdAt: turn.createdAt, updatedAt: turn.createdAt, turns: [turn] } }); return
    }
    unexpected.push(`${request.method()} ${path}`); await route.abort()
  })
  await page.goto('/create?conversationId=c')
  const error = page.locator('.reference-image-card .reference-error')
  await expect(error).toContainText('InvalidEndpointOrModel.NotFound')
  await expect(error).toContainText('The model does not exist or you do not have access to it.')
  await expect(error).toContainText('request-for-diagnosis')
  expect(await error.evaluate(element => getComputedStyle(element).whiteSpace)).toBe('pre-wrap')
  await expect(page.getByRole('button', { name: /生成1张参考图|按此图生成视频/ })).toHaveCount(0)
  await page.reload()
  await expect(error).toContainText(errorMessage)
  await error.scrollIntoViewIfNeeded()
  await page.screenshot({ path: testInfo.outputPath('reference-image-error.png') })
  expect(unexpected).toEqual([])
})

// 真实浏览器解码PNG/MP4，业务接口均固定响应，不调用模型或写用户数据库。
for (const initial of ['fresh', 'processing'] as const) {
  test(`参考图独立授权与视频确认：${initial}`, async ({ page }, testInfo) => {
    const dataUrl = await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 640; c.height = 360
      const ctx = c.getContext('2d')!; ctx.fillStyle = '#e2c48c'; ctx.fillRect(0, 0, 640, 360)
      ctx.fillStyle = '#77bdd8'; ctx.fillRect(200, 70, 240, 220)
      return c.toDataURL('image/png')
    })
    const png = Buffer.from(dataUrl.split(',')[1]!, 'base64')
    const video = await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url))
    const time = '2026-10-29T13:00:00Z'
    const writes: string[] = [], unexpected: string[] = [], errors: string[] = []
    let image: ReferenceImage | null = initial === 'processing'
      ? { turnId: 't', status: 'processing', assetId: null, errorMessage: null } : null
    let submittedVideo = false
    const ready: ReferenceImage = { turnId: 't', status: 'succeeded', assetId: 'image-a', errorMessage: null }
    const turn = (): ConversationTurn => ({ id: 't', prompt: '先给一张小狗追球的参考首帧，不生成视频', mode: 'agent', ratio: '16:9',
      firstFrameAssetId: null, assistantContent: '先准备静态画面，再单独确认视频。', generationPrompt: '小狗向小球跑去，镜头缓慢推进',
      imagePrompt: '小狗站在阳光草地上，小球在前方，动作开始前的静态首帧', action: 'prepare_image',
      executionState: submittedVideo ? 'submitted' : 'idle', executionError: null, referenceImage: image, createdAt: time,
      generationTasks: submittedVideo ? [{ id: 'v', status: 'succeeded', ratio: '16:9', duration: 5, resolution: '720p', videoUrl: null,
        errorMessage: null, createdAt: time, asset: { id: 'video-a' } }] : [] })
    page.on('pageerror', e => errors.push(e.message))
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
      const request = route.request(), path = new URL(request.url()).pathname, method = request.method()
      if (method === 'GET' && path === '/api/conversations') { await route.fulfill({ json: [{ id: 'c', title: '参考图创作', updatedAt: time }] }); return }
      if (method === 'GET' && path === '/api/conversations/c') {
        await route.fulfill({ json: { id: 'c', title: '参考图创作', createdAt: time, updatedAt: time, turns: [turn()] } }); return
      }
      if (method === 'GET' && path === '/api/assets/image-a/file') { await route.fulfill({ body: png, contentType: 'image/png' }); return }
      if (path === '/api/conversations/c/turns/t/image') {
        if (method === 'POST') writes.push('image')
        else expect(method).toBe('GET')
        image = ready; await route.fulfill({ json: image }); return
      }
      if (method === 'POST' && path === '/api/conversations/c/turns/t/generate') {
        writes.push('video'); submittedVideo = true
        expect(image?.assetId).toBe('image-a')
        await route.fulfill({ json: { turnId: 't', assistantContent: '视频任务已提交', generationPrompt: turn().generationPrompt,
          imagePrompt: turn().imagePrompt, referenceImage: image, action: 'prepare_image', executionState: 'submitted', executionError: null,
          task: { taskId: 'v', status: 'succeeded' }, canSummarizeResult: false } }); return
      }
      if (method === 'GET' && path === '/api/video-tasks/v') { await route.fulfill({ json: { taskId: 'v', status: 'succeeded', assetId: 'video-a', videoUrl: null, duration: 5, errorMessage: null } }); return }
      if (method === 'GET' && path === '/api/assets/video-a/file') {
        await route.fulfill({ body: video, contentType: 'video/mp4' }); return
      }
      unexpected.push(`${method} ${path}`); await route.abort()
    })
    await page.goto('/create?conversationId=c')
    await expect(page.locator('.reference-image-card')).toBeVisible()
    expect(writes).toEqual([])
    await expect(page.getByRole('button', { name: /按此图生成视频/ })).toHaveCount(0)
    if (initial === 'fresh') {
      await page.getByRole('button', { name: /生成1张参考图/ }).click()
      expect(writes).toEqual(['image'])
    } else {
      await expect(page.getByRole('button', { name: /生成1张参考图/ })).toHaveCount(0)
      await page.getByRole('button', { name: /读取图片结果/ }).click()
      expect(writes).toEqual([]) // 恢复处理中结果只GET，不能付费重放。
    }
    await expect(page.locator('.reference-image-card img')).toBeVisible()
    await expect.poll(() => page.locator('.reference-image-card img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(640)
    const beforeRefresh = [...writes]
    await page.reload()
    await expect(page.locator('.reference-image-card img')).toBeVisible()
    expect(writes).toEqual(beforeRefresh)
    await expect(page.locator('.reference-button img')).toHaveAttribute('src', '/api/assets/image-a/file')
    await page.getByRole('button', { name: /按此图生成视频/ }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath(`reference-image-${initial}.png`) })
    await page.getByRole('button', { name: /按此图生成视频/ }).click()
    await expect(page.locator('.generated-video')).toBeVisible()
    expect(writes).toEqual([...beforeRefresh, 'video'])
    await expect(page.getByRole('button', { name: /按此图生成视频/ })).toHaveCount(0)
    expect(unexpected).toEqual([])
    expect(errors).toEqual([])
  })
}

import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import type { ConversationTurn, VideoReference } from '../src/shared/api/conversations'

// 页面真实渲染PNG/MP4，API仅内存夹具，不调用模型、不写用户数据。
test('引用旧视频方案：不误用最新结果，先方案后确认，新旧结果并存且来源可恢复', async ({ page }, testInfo) => {
  const video = await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url))
  const timestamp = '2026-10-30T07:00:00Z'
  const png = Buffer.from(await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 640; c.height = 360
    const ctx = c.getContext('2d')!; ctx.fillStyle = '#e2b56a'; ctx.fillRect(0, 0, 640, 360)
    return c.toDataURL('image/png').split(',')[1]!
  }), 'base64')
  const task = (id: string, assetId: string) => ({ id, status: 'succeeded' as const, ratio: '16:9' as const,
    duration: 5, resolution: '720p', videoUrl: null, errorMessage: null, createdAt: timestamp, asset: { id: assetId } })
  const reference: VideoReference = { sourceTaskId: 'old-task', sourceTurnId: 'old', prompt: '小狗在午后草地追逐橙色球，低机位远景。', ratio: '16:9', firstFrameAssetId: 'image-a' }
  const turns: ConversationTurn[] = [
    { id: 'old', prompt: '第一条小狗视频', mode: 'agent', ratio: '16:9', createdAt: timestamp,
      assistantContent: '第一条视频已经生成。', generationPrompt: reference.prompt, action: 'prepare_image', executionState: 'submitted', executionError: null,
      imagePrompt: '小狗站在球前', referenceImage: { turnId: 'old', status: 'succeeded', assetId: 'image-a', errorMessage: null },
      generationTasks: [task('old-task', 'old-video')] },
    { id: 'latest', prompt: '最后一条小猫视频，不能拿它当来源', mode: 'video', ratio: '16:9', createdAt: timestamp,
      firstFrameAssetId: 'image-b', assistantContent: null, generationPrompt: null, action: null, executionState: 'submitted', executionError: null,
      generationTasks: [task('latest-task', 'latest-video')] },
  ]
  const writes: string[] = [], unexpected: string[] = [], errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (request.method() === 'GET' && path === '/api/conversations') {
      await route.fulfill({ json: [{ id: 'c', title: '视频方案引用', updatedAt: timestamp }] }); return
    }
    if (request.method() === 'GET' && path === '/api/conversations/c') {
      await route.fulfill({ json: { id: 'c', title: '视频方案引用', createdAt: timestamp, updatedAt: timestamp, turns } }); return
    }
    if (request.method() === 'GET' && /^\/api\/assets\/image-[ab]\/file$/.test(path)) {
      await route.fulfill({ body: png, contentType: 'image/png' }); return
    }
    if (request.method() === 'GET' && /^\/api\/assets\/(old|latest|new)-video\/file$/.test(path)) {
      await route.fulfill({ body: video, contentType: 'video/mp4' }); return
    }
    if (request.method() === 'GET' && /^\/api\/video-tasks\/(old|latest|new)-task$/.test(path)) {
      const id = path.split('/').pop()!, assetId = id.replace('-task', '-video')
      await route.fulfill({ json: { taskId: id, status: 'succeeded', assetId, videoUrl: null, duration: 5, errorMessage: null } }); return
    }
    if (request.method() === 'POST' && path === '/api/conversations/c/turns') {
      writes.push('turn')
      const input = request.postDataJSON()
      expect(input).toMatchObject({ sourceTaskId: 'old-task', firstFrameAssetId: 'image-a', mode: 'agent', ratio: '16:9', prompt: '镜头再近一点，先给方案，不要生成' })
      expect(input.videoReference).toBeUndefined()
      const turn: ConversationTurn = { ...input, id: 'continued', createdAt: timestamp, videoReference: reference,
        assistantContent: '已结合第一条视频方案准备近景版本，尚未生成。', generationPrompt: '小狗追逐橙色球，低机位近景。',
        action: 'prepare_video', executionState: 'idle', executionError: null, generationTasks: [] }
      turns.push(turn)
      await route.fulfill({ json: { ...turn, conversationId: 'c', updatedAt: timestamp } }); return
    }
    if (request.method() === 'POST' && path === '/api/conversations/c/turns/continued/reply') {
      writes.push('reply')
      const turn = turns[2]!
      const reply = { turnId: turn.id, assistantContent: turn.assistantContent, generationPrompt: turn.generationPrompt,
        action: turn.action, executionState: 'idle', executionError: null, task: null }
      await route.fulfill({ contentType: 'text/event-stream', body: `event: done\ndata: ${JSON.stringify(reply)}\n\n` }); return
    }
    if (request.method() === 'POST' && path === '/api/conversations/c/turns/continued/generate') {
      writes.push('generate')
      turns[2]!.generationTasks = [task('new-task', 'new-video')]; turns[2]!.executionState = 'submitted'
      await route.fulfill({ json: { turnId: 'continued', assistantContent: turns[2]!.assistantContent,
        generationPrompt: turns[2]!.generationPrompt, action: 'prepare_video', executionState: 'submitted', executionError: null,
        task: { taskId: 'new-task', status: 'succeeded' } } }); return
    }
    if (request.method() === 'DELETE' && path === '/api/conversations/c/turns/old') {
      writes.push('delete-source'); turns.splice(0, 1)
      await route.fulfill({ status: 204 }); return
    }
    unexpected.push(`${request.method()} ${path}`); await route.abort()
  })
  await page.goto('/create?conversationId=c')
  const input = page.locator('.prompt-input'), badge = page.locator('.video-reference-input')
  await expect(page.locator('video')).toHaveCount(2)
  await input.fill('镜头再近一点，先给方案，不要生成')
  await page.locator('.ratio-select').selectOption('1:1')
  await page.locator('#turn-old .continue-video-button').click()
  await expect(badge).toContainText('第 1 轮 · 第一条小狗视频')
  await expect(badge).toContainText('不是修改原视频画面')
  await expect(page.locator('.reference-button img')).toHaveAttribute('src', '/api/assets/image-a/file')
  await expect(page.locator('.ratio-select')).toHaveValue('16:9')
  await expect(input).toHaveValue('镜头再近一点，先给方案，不要生成')
  expect(writes).toEqual([])
  await badge.getByRole('button', { name: '取消引用' }).click()
  await expect(badge).toHaveCount(0)
  await page.locator('#turn-old .continue-video-button').click()
  await page.screenshot({ path: testInfo.outputPath('video-reference-selected.png') })
  await page.locator('.start-button').click()
  await expect(page.locator('#turn-continued .agent-plan')).toContainText('近景版本')
  await expect(page.locator('#turn-continued .saved-video-reference')).toContainText(reference.prompt)
  await expect(page.locator('video')).toHaveCount(2)
  expect(writes).toEqual(['turn', 'reply'])
  await page.getByRole('button', { name: /按此描述生成/ }).click()
  await expect(page.locator('video')).toHaveCount(3)
  expect(writes).toEqual(['turn', 'reply', 'generate'])
  expect(turns[0]!.generationTasks[0]!.id).toBe('old-task')
  await page.reload()
  await expect(page.locator('video')).toHaveCount(3)
  await page.locator('.saved-video-reference summary').click()
  await expect(page.locator('.saved-video-reference p')).toBeVisible()
  expect(writes).toEqual(['turn', 'reply', 'generate'])
  // 来源被明确删除后，新轮次的快照仍然可读，不按来源ID重新取参数。
  page.once('dialog', dialog => dialog.accept())
  await page.locator('#turn-old .delete-button').click()
  await expect(page.locator('#turn-old')).toHaveCount(0)
  await expect(page.locator('.saved-video-reference')).toContainText(reference.prompt)
  await page.reload()
  await expect(page.locator('.saved-video-reference')).toContainText(reference.prompt)
  expect(writes).toEqual(['turn', 'reply', 'generate', 'delete-source'])
  expect(unexpected).toEqual([]); expect(errors).toEqual([])
})

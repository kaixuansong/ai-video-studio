import { test, expect } from '@playwright/test'
import type { ConversationTurn } from '../src/shared/api/conversations'

// 真实浏览器解码PNG；接口全部截获，不访问模型，也不写用户数据库。
test('首帧上传、两轮沿用、刷新恢复、替换、移除与上传失败', async ({ page }, testInfo) => {
  const timestamp = '2026-10-29T12:00:00Z'
  const turns: ConversationTurn[] = []
  const writes: string[] = [], unexpected: string[] = [], errors: string[] = []
  // 生成确定性测试图，不是AI生图或对用户图片的编辑。
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 640; canvas.height = 360
    const ctx = canvas.getContext('2d')!; ctx.fillStyle = '#70b9d4'; ctx.fillRect(0, 0, 640, 360)
    ctx.fillStyle = '#f3dca6'; ctx.fillRect(200, 90, 240, 180)
    return canvas.toDataURL('image/png')
  })
  const imageBytes = Buffer.from(dataUrl.split(',')[1]!, 'base64')
  let uploadCount = 0
  let rejectUpload = false
  page.on('pageerror', error => errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (request.method() === 'GET' && path === '/api/conversations') {
      await route.fulfill({ json: [{ id: 'frames', title: '首帧测试', updatedAt: timestamp }] }); return
    }
    if (request.method() === 'GET' && path === '/api/conversations/frames') {
      await route.fulfill({ json: { id: 'frames', title: '首帧测试', createdAt: timestamp, updatedAt: timestamp, turns } }); return
    }
    if (request.method() === 'GET' && /^\/api\/assets\/image-\d+\/file$/.test(path)) {
      await route.fulfill({ body: imageBytes, contentType: 'image/png' }); return
    }
    if (request.method() === 'POST' && path === '/api/assets/upload-image') {
      writes.push('upload'); uploadCount++
      expect(request.headers()['content-type']).toContain('multipart/form-data')
      expect(request.postDataBuffer()!.includes(imageBytes)).toBe(true)
      await route.fulfill(rejectUpload ? { status: 400, json: { message: '测试上传失败' } } : { json: { id: `image-${uploadCount}` } }); return
    }
    if (request.method() === 'POST' && path === '/api/conversations/frames/turns') {
      writes.push('turn')
      const input = request.postDataJSON()
      const turn: ConversationTurn = { ...input, id: `turn-${turns.length + 1}`, createdAt: timestamp,
        assistantContent: '已准备文字方案，尚未生成视频', generationPrompt: null, action: 'reply',
        executionState: 'idle', executionError: null, generationTasks: [] }
      turns.push(turn)
      await route.fulfill({ json: { ...turn, conversationId: 'frames', updatedAt: timestamp } }); return
    }
    if (request.method() === 'POST' && /\/turns\/turn-\d+\/reply$/.test(path)) {
      writes.push('reply')
      const id = path.split('/')[5], turn = turns.find(item => item.id === id)!
      const reply = { turnId: id, assistantContent: turn.assistantContent, generationPrompt: null,
        action: 'reply', executionState: 'idle', executionError: null, task: null }
      await route.fulfill({ contentType: 'text/event-stream', body: `event: done\ndata: ${JSON.stringify(reply)}\n\n` }); return
    }
    unexpected.push(`${request.method()} ${path}`); await route.abort()
  })
  await page.goto('/create?conversationId=frames')
  const file = { name: '首帧.png', mimeType: 'image/png', buffer: imageBytes }
  await page.locator('.file-input').setInputFiles(file)
  await page.locator('.prompt-input').fill('先按图片给运动方案，不生成视频')
  await page.locator('.start-button').click()
  await expect(page.locator('.user-message-image')).toHaveCount(1)
  await expect(page.locator('.reference-button img')).toHaveAttribute('src', '/api/assets/image-1/file')
  expect(turns[0]!.firstFrameAssetId).toBe('image-1')
  await page.locator('.prompt-input').fill('镜头缓慢推进，仍不生成')
  await page.locator('.start-button').click()
  await expect(page.locator('.user-message-image')).toHaveCount(2)
  expect(turns[1]!.firstFrameAssetId).toBe('image-1')
  expect(uploadCount).toBe(1)
  const beforeReload = [...writes]
  await page.reload()
  await expect(page.locator('.user-message-image')).toHaveCount(2)
  await expect(page.locator('.reference-button img')).toHaveAttribute('src', '/api/assets/image-1/file')
  expect(writes).toEqual(beforeReload)
  await page.locator('.file-input').setInputFiles(file)
  await page.locator('.prompt-input').fill('换图继续看方案')
  await page.locator('.start-button').click()
  await expect(page.locator('.user-message-image')).toHaveCount(3)
  expect(turns[2]!.firstFrameAssetId).toBe('image-2')
  await page.locator('.remove-image').click()
  await page.locator('.prompt-input').fill('移除图片，只讨论文字')
  await page.locator('.start-button').click()
  await expect.poll(() => turns.length).toBe(4)
  expect(turns[3]!.firstFrameAssetId).toBeNull()
  await expect(page.locator('.reference-button img')).toHaveCount(0)
  rejectUpload = true
  page.once('dialog', dialog => dialog.accept())
  await page.locator('.file-input').setInputFiles(file)
  await page.locator('.prompt-input').fill('这次上传会失败')
  await page.locator('.start-button').click()
  await expect(page.locator('.prompt-input')).toHaveValue('这次上传会失败')
  await expect(page.locator('.reference-button img')).toHaveAttribute('src', /^blob:/)
  expect(turns).toHaveLength(4)
  expect(writes).toEqual(['upload', 'turn', 'reply', 'turn', 'reply', 'upload', 'turn', 'reply', 'turn', 'reply', 'upload'])
  await page.screenshot({ path: testInfo.outputPath('first-frame-restored.png') })
  expect(unexpected).toEqual([])
  expect(errors).toEqual([])
})

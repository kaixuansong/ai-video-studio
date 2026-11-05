import { test, expect } from '@playwright/test'
import type { ConversationTurn } from '../src/shared/api/conversations'

// 仅内存保存轮次与固定PNG响应，不上传用户资产，不调用任何模型。
test('选旧图A而非最新B：保留草稿、取消/替换、失败恢复及提交后刷新', async ({ page }, testInfo) => {
  const timestamp = '2026-10-30T03:00:00Z'
  const pngs = await page.evaluate(() => ['#77bfd7', '#f1ca83'].map(color => {
    const c = document.createElement('canvas'); c.width = 640; c.height = 360
    const ctx = c.getContext('2d')!; ctx.fillStyle = color; ctx.fillRect(0, 0, 640, 360)
    return c.toDataURL('image/png').split(',')[1]!
  }))
  const imageTurn = (id: string, assetId: string, prompt: string): ConversationTurn => ({
    id, prompt, mode: 'agent', ratio: '16:9', assistantContent: `已准备${prompt}`, imagePrompt: prompt,
    generationPrompt: `${prompt}的视频动作`, action: 'prepare_image', executionState: 'idle', executionError: null,
    createdAt: timestamp, generationTasks: [], referenceImage: { turnId: id, status: 'succeeded', assetId, errorMessage: null },
  })
  const turns = [imageTurn('a', 'image-a', '小狗白天图A'), imageTurn('b', 'image-b', '小猫夜晚图B')]
  let rejectSave = true
  const writes: string[] = [], unexpected: string[] = [], errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (request.method() === 'GET' && path === '/api/conversations') {
      await route.fulfill({ json: [{ id: 'frames', title: '参考图选择', updatedAt: timestamp }, { id: 'other', title: '另一个对话', updatedAt: timestamp }] }); return
    }
    if (request.method() === 'GET' && /^\/api\/conversations\/(frames|other)$/.test(path)) {
      const id = path.split('/').pop()!
      await route.fulfill({ json: { id, title: id, createdAt: timestamp, updatedAt: timestamp, turns: id === 'frames' ? turns : [] } }); return
    }
    if (request.method() === 'GET' && /^\/api\/assets\/image-[ab]\/file$/.test(path)) {
      await route.fulfill({ body: Buffer.from(pngs[path.includes('image-a') ? 0 : 1]!, 'base64'), contentType: 'image/png' }); return
    }
    if (request.method() === 'POST' && path === '/api/conversations/frames/turns') {
      writes.push('turn')
      const input = request.postDataJSON()
      expect(input.firstFrameAssetId).toBe('image-a')
      expect(input.ratio).toBe('9:16')
      expect(input.prompt).toBe('先讨论镜头如何推进，不生成视频')
      if (rejectSave) { await route.fulfill({ status: 400, json: { message: '测试保存失败' } }); return }
      const turn: ConversationTurn = { ...input, id: 'continued', createdAt: timestamp,
        assistantContent: '保持选定首帧，继续讨论镜头。', action: 'reply', generationPrompt: null,
        executionState: 'idle', executionError: null, generationTasks: [] }
      turns.push(turn)
      await route.fulfill({ json: { ...turn, conversationId: 'frames', updatedAt: timestamp } }); return
    }
    if (request.method() === 'POST' && path === '/api/conversations/frames/turns/continued/reply') {
      writes.push('reply')
      const reply = { turnId: 'continued', assistantContent: turns[2]!.assistantContent,
        generationPrompt: null, action: 'reply', executionState: 'idle', executionError: null, task: null }
      await route.fulfill({ contentType: 'text/event-stream', body: `event: done\ndata: ${JSON.stringify(reply)}\n\n` }); return
    }
    unexpected.push(`${request.method()} ${path}`); await route.abort()
  })
  await page.goto('/create?conversationId=frames')
  const composerImage = page.locator('.reference-button img')
  const cards = page.locator('.reference-image-card')
  const input = page.locator('.prompt-input')
  const source = page.locator('.first-frame-source')
  await expect(composerImage).toHaveAttribute('src', '/api/assets/image-b/file')
  await input.fill('先讨论镜头如何推进，不生成视频')
  await page.locator('.ratio-select').selectOption('9:16')
  await cards.nth(0).getByRole('button', { name: '使用这张图', exact: true }).click()
  await expect(composerImage).toHaveAttribute('src', '/api/assets/image-a/file')
  await expect(source).toContainText('第 1 轮参考图 · 小狗白天图A')
  await expect(input).toHaveValue('先讨论镜头如何推进，不生成视频')
  await expect(input).toBeFocused()
  await expect(page.locator('.ratio-select')).toHaveValue('9:16')
  await page.locator('.remove-image').click()
  await expect(composerImage).toHaveCount(0)
  await expect(source).toHaveCount(0)
  await cards.nth(0).getByRole('button', { name: '使用这张图', exact: true }).click()
  await page.locator('.file-input').setInputFiles({ name: '替换.png', mimeType: 'image/png', buffer: Buffer.from(pngs[1]!, 'base64') })
  await expect(composerImage).toHaveAttribute('src', /^blob:/)
  await expect(source).toHaveCount(0)
  // 再选A时必须清掉本地File，否则上传分支会覆盖用户选择的资产A。
  await cards.nth(0).getByRole('button', { name: '使用这张图', exact: true }).click()
  await expect(composerImage).toHaveAttribute('src', '/api/assets/image-a/file')
  expect(writes).toEqual([])
  await page.screenshot({ path: testInfo.outputPath('reference-selected-a.png') })
  page.once('dialog', dialog => dialog.accept())
  await page.locator('.start-button').click()
  await expect(input).toHaveValue('先讨论镜头如何推进，不生成视频')
  await expect(composerImage).toHaveAttribute('src', '/api/assets/image-a/file')
  await expect(page.locator('.start-button')).toBeEnabled()
  expect(writes).toEqual(['turn'])
  rejectSave = false
  await page.locator('.start-button').click()
  await expect(page.locator('.user-message-image')).toHaveAttribute('src', '/api/assets/image-a/file')
  await expect(page.locator('.agent-plan').last()).toContainText('保持选定首帧')
  await expect(source).toContainText('第 1 轮参考图')
  expect(writes).toEqual(['turn', 'turn', 'reply'])
  await page.reload()
  await expect(composerImage).toHaveAttribute('src', '/api/assets/image-a/file')
  await expect(source).toContainText('第 1 轮参考图')
  // 未发送的B选择只属于当前输入，切到别的对话就应清除。
  await cards.nth(1).getByRole('button', { name: '使用这张图', exact: true }).click()
  await page.locator('.history-item[title="另一个对话"]').click()
  await expect(composerImage).toHaveCount(0)
  await expect(source).toHaveCount(0)
  await page.locator('.history-item[title="参考图选择"]').click()
  await expect(composerImage).toHaveAttribute('src', '/api/assets/image-a/file')
  expect(writes).toEqual(['turn', 'turn', 'reply'])
  expect(unexpected).toEqual([])
  expect(errors).toEqual([])
})

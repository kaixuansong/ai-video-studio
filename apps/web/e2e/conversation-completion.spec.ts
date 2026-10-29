import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import type { ConversationDetail } from '../src/shared/api/conversations'

// 固定对话/状态响应，真实MP4。不生成视频、不调用模型或写用户数据库。
for (const mode of ['conversation', 'editor', 'query-error'] as const) {
  test(`对话完成标记：${mode}，完成归属/查看清除/无独立任务中心`, async ({ page }, testInfo) => {
    const video = await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url))
    const timestamp = '2026-10-29T01:00:00.000Z'
    let status: 'running' | 'succeeded' | 'failed' = 'running'
    let taskReads = 0
    let finishTask!: () => void
    const taskGate = new Promise<void>(resolve => { finishTask = resolve })
    const blocked: string[] = [], errors: string[] = []
    function conversation(id: string): ConversationDetail {
      const isA = id === 'conversation-a'
      return { id, title: isA ? '生成对话A' : '空白对话B', createdAt: timestamp, updatedAt: timestamp, turns: [{
        id: isA ? 'turn-a' : 'turn-b', prompt: isA ? '生成猫在客厅玩球的视频' : 'B仅沟通，无视频任务',
        mode: 'agent', ratio: '16:9', createdAt: timestamp, assistantContent: '本轮已有回复',
        generationPrompt: isA ? '猫在客厅玩球' : null, action: isA ? 'generate_video' : 'reply',
        executionState: isA ? 'submitted' : 'idle', executionError: null,
        resultSummaryState: 'idle', canSummarizeResult: isA,
        generationTasks: isA ? [{ id: 'task-a', status, ratio: '16:9', duration: 5, resolution: '720p',
          videoUrl: null, errorMessage: null, createdAt: timestamp, asset: status === 'succeeded' ? { id: 'media-a' } : null }] : [],
      }] }
    }
    page.on('pageerror', error => errors.push(error.message))
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
      const request = route.request(), path = new URL(request.url()).pathname
      if (request.method() === 'GET' && path === '/api/conversations') {
        await route.fulfill({ json: ['conversation-a', 'conversation-b'].map(id => ({ id, title: conversation(id).title, updatedAt: timestamp })) }); return
      }
      if (request.method() === 'GET' && ['/api/conversations/conversation-a', '/api/conversations/conversation-b'].includes(path)) {
        await route.fulfill({ json: conversation(path.split('/').pop()!) }); return
      }
      if (request.method() === 'GET' && path === '/api/video-tasks/task-a') {
        taskReads++
        if (mode === 'query-error' && taskReads === 1) {
          await route.fulfill({ status: 502, body: '测试查询断网', contentType: 'text/plain' }); return
        }
        if (taskReads >= 2) { await taskGate; status = mode === 'query-error' ? 'failed' : 'succeeded' }
        await route.fulfill({ json: { taskId: 'task-a', status, duration: 5, videoUrl: null,
          assetId: status === 'succeeded' ? 'media-a' : null, errorMessage: status === 'failed' ? '测试视频生成失败' : null } }); return
      }
      if (request.method() === 'GET' && path === '/api/projects') { await route.fulfill({ json: [] }); return }
      if (request.method() === 'GET' && path === '/api/assets/media-a/file') {
        const range = /bytes=(\d+)-(\d*)/.exec(request.headers().range ?? '')
        if (!range) { await route.fulfill({ body: video, contentType: 'video/mp4', headers: { 'Accept-Ranges': 'bytes' } }); return }
        const from = Number(range[1]), to = range[2] ? Math.min(Number(range[2]), video.length - 1) : video.length - 1
        await route.fulfill({ status: 206, body: video.subarray(from, to + 1), contentType: 'video/mp4',
          headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${from}-${to}/${video.length}` } }); return
      }
      blocked.push(`${request.method()} ${path}`); await route.abort()
    })
    await page.goto('/create?conversationId=conversation-a')
    await expect(page.locator('#turn-turn-a')).toBeVisible()
    await expect.poll(() => taskReads).toBe(1)
    const a = page.locator('.history-item').filter({ hasText: '生成对话A' })
    const b = page.locator('.history-item').filter({ hasText: '空白对话B' })
    if (mode === 'query-error') {
      await expect(page.locator('.agent-error')).toContainText('任务查询已暂停：测试查询断网')
      await expect(page.getByText('视频任务：生成中', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: '重新查询', exact: true }).click()
      await expect.poll(() => taskReads).toBe(2)
      finishTask()
      await expect(page.getByText('视频任务：生成失败', { exact: true })).toBeVisible()
      await expect(page.locator('.conversation-complete-badge')).toHaveCount(0)
      await expect(page.getByRole('button', { name: '重新查询', exact: true })).toHaveCount(0)
    } else {
      await b.click()
      await expect(page.locator('#turn-turn-b')).toBeVisible()
      if (mode === 'editor') {
        await page.getByRole('link', { name: '编辑', exact: true }).click()
        await expect(page).toHaveURL(/\/editor$/)
        await expect(page.locator('.task-center-trigger')).toHaveCount(0)
      }
      await expect.poll(() => taskReads).toBe(2)
      finishTask()
      // 等待真实GET返回，不发第二套查询，也不依赖任务弹窗。
      await expect.poll(() => status).toBe('succeeded')
      if (mode === 'editor') await page.getByRole('button', { name: '返回创作', exact: true }).click()
      await expect(a.locator('.conversation-complete-badge')).toHaveText('已完成')
      await expect(b.locator('.conversation-complete-badge')).toHaveCount(0)
      await expect(page.locator('#turn-turn-b')).toBeVisible()
      await expect(page.locator('.generated-video')).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath('conversation-complete.png') })
      await a.click()
      await expect(page.locator('#turn-turn-a')).toBeVisible()
      await expect(a.locator('.conversation-complete-badge')).toHaveCount(0)
      await expect(page.locator('.generated-video')).toHaveAttribute('src', '/api/assets/media-a/file')
      await expect.poll(() => page.locator('.generated-video').evaluate((v: HTMLVideoElement) => v.readyState >= 2)).toBe(true)
      await page.locator('.generated-video').evaluate((v: HTMLVideoElement) => v.play())
      await expect.poll(() => page.locator('.generated-video').evaluate((v: HTMLVideoElement) => v.currentTime > .1)).toBe(true)
      await page.locator('.generated-video').evaluate((v: HTMLVideoElement) => v.pause())
      await expect(page.getByRole('button', { name: '让 Agent 总结结果', exact: true })).toBeVisible()
    }
    await expect(page.locator('.task-center-trigger, .task-notice, .el-drawer')).toHaveCount(0)
    expect(taskReads).toBe(2)
    expect(errors).toEqual([]); expect(blocked).toEqual([])
  })
}

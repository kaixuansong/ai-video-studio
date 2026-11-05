import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect } from '@playwright/test'
import type { ConversationTurn } from '../src/shared/api/conversations'

// route.fulfill会一次性给出整包响应，不能证明流式显示。
// 此本地服务在测试断言之后才发送下一段，验证真实Fetch/SSE和Vue渲染。
for (const action of ['prepare_image', 'prepare_video', 'interrupted'] as const) {
  test(`创作文字真实分段到达：${action}`, async ({ page }, testInfo) => {
    let connection: ServerResponse | undefined
    const server = createServer((_request, response) => {
      connection = response
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform', 'Access-Control-Allow-Origin': 'http://localhost:5173' })
      response.flushHeaders()
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    const turn: ConversationTurn = { id: 't', prompt: '先给小狗追球方案，暂不生成', mode: 'agent', ratio: '16:9',
      assistantContent: null, generationPrompt: null, action: null, executionState: 'idle', executionError: null,
      createdAt: '2026-10-30T02:00:00Z', generationTasks: [] }
    const unexpected: string[] = []
    try {
      await page.route(url => url.pathname.startsWith('/api/'), async route => {
        const request = route.request(), path = new URL(request.url()).pathname
        if (request.method() === 'POST' && path === '/api/conversations/c/turns/t/reply') {
          await route.continue({ url: `http://127.0.0.1:${port}/reply` }); return
        }
        if (request.method() === 'GET' && path === '/api/conversations') {
          await route.fulfill({ json: [{ id: 'c', title: '文字流专项', updatedAt: turn.createdAt }] }); return
        }
        if (request.method() === 'GET' && path === '/api/conversations/c') {
          await route.fulfill({ json: { id: 'c', title: '文字流专项', createdAt: turn.createdAt, updatedAt: turn.createdAt, turns: [turn] } }); return
        }
        unexpected.push(`${request.method()} ${path}`); await route.abort()
      })
      await page.goto('/create?conversationId=c')
      await page.getByRole('button', { name: '请求本轮回复', exact: true }).click()
      await expect.poll(() => Boolean(connection)).toBe(true)
      const event = (name: string, data: object) => connection!.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`)
      event('delta', { turnId: 't', text: '一只小狗站在草地上' })
      const draft = page.locator('.agent-reply-content.is-streaming')
      await expect(draft).toHaveText('一只小狗站在草地上')
      await expect(page.locator('.reference-image-card')).toHaveCount(0)
      await expect(page.getByRole('button', { name: /按此描述生成|生成1张参考图/ })).toHaveCount(0)
      event('delta', { turnId: 't', text: '，前方有一颗橙色球🐶' })
      await expect(draft).toHaveText('一只小狗站在草地上，前方有一颗橙色球🐶')
      await page.screenshot({ path: testInfo.outputPath(`stream-${action}.png`) })
      if (action === 'interrupted') {
        connection!.end()
        await expect(page.locator('.agent-error')).toContainText('未收到回复完成确认')
        await expect(page.getByRole('button', { name: /按此描述生成|生成1张参考图/ })).toHaveCount(0)
        await expect(page.locator('.agent-reply-content')).toHaveText('一只小狗站在草地上，前方有一颗橙色球🐶')
      } else {
        event('done', { turnId: 't', assistantContent: '请确认方案', action, executionState: 'idle', executionError: null,
          generationPrompt: '小狗向球跑去', imagePrompt: action === 'prepare_image' ? '一只小狗站在草地上，前方有一颗橙色球🐶' : null,
          referenceImage: null, task: null })
        connection!.end()
        await expect(page.locator('.is-streaming')).toHaveCount(0)
        await expect(page.locator('.agent-plan')).toContainText('请确认方案')
        await expect(page.getByRole('button', { name: action === 'prepare_image' ? /生成1张参考图/ : /按此描述生成/ })).toBeVisible()
      }
      expect(unexpected).toEqual([])
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    }
  })
}

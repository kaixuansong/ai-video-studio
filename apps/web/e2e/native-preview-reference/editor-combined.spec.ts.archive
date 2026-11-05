import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import type { EditorRequest, EditorResult, EditorCall } from '../src/shared/api/editorAgent'
import { editorProjectSchema, type EditorProject } from '../src/shared/api/editorProjects'

// 模型/工程响应固定，使用真实本地MP4/WAV验证页面命令；不调用模型或写用户数据库。
for (const mode of ['success', 'summary-failure', 'invalid-actual'] as const) {
  test(`固定两步组合：${mode}，确认/原子提交/一次撤销/跨源/保存恢复`, async ({ page }, testInfo) => {
    const invalid = mode === 'invalid-actual', start = invalid ? 0 : 6, end = invalid ? 8 : 9
    const subtitle = { text: '小猫出发了', start: invalid ? 3 : 0, end: invalid ? 4 : 2 }
    const video = await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url))
    const wav = Buffer.alloc(44 + 8000 * 20 * 2)
    wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8)
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
    wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40)
    let project: EditorProject = { id: 'combo-project', name: '组合修改验证', version: 1, snapshot: {
      assetId: 'combo-a', assets: [{ id: 'combo-a', name: 'A', duration: 6.08 }, { id: 'combo-b', name: 'B', duration: 6.08 }],
      clips: invalid ? [{ id: 'a', assetId: 'combo-a', sourceStart: 0, sourceEnd: 2, volume: .35 }] : [
        { id: 'a', assetId: 'combo-a', sourceStart: 0, sourceEnd: 5.04, volume: .35 },
        { id: 'b', assetId: 'combo-b', sourceStart: 0, sourceEnd: 5.04, volume: 0 },
      ], selectedClipId: 'a',
      subtitles: invalid ? [] : [{ id: 'old-s', text: '原字幕', start: .5, end: 8.5, fontSize: 40, color: '#ff0000' }],
      audioClips: [{ id: 'm', assetId: 'combo-music', name: '测试音乐', duration: 20, volume: .5,
        start: invalid ? 10 : 0, sourceStart: 0, sourceEnd: invalid ? 2 : 10.08 }],
    } }
    const original = structuredClone(project.snapshot)
    const results: Array<EditorRequest & { call: EditorCall; result: EditorResult }> = []
    const blocked: string[] = [], errors: string[] = []
    let saves = 0
    page.on('pageerror', error => errors.push(error.message))
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
      const request = route.request(), path = new URL(request.url()).pathname
      if (path === '/api/projects/combo-project') {
        if (request.method() === 'GET') { await route.fulfill({ json: project }); return }
        if (request.method() === 'PUT') {
          const input = request.postDataJSON() as { name: string; snapshot: unknown; version: number }
          expect(input.version).toBe(project.version)
          project = editorProjectSchema.parse({ ...input, id: project.id, version: project.version + 1 })
          saves++; await route.fulfill({ json: project }); return
        }
      }
      if (request.method() === 'GET' && ['/api/assets/combo-a/file', '/api/assets/combo-b/file', '/api/assets/combo-music/file'].includes(path)) {
        const body = path.includes('music') ? wav : video, contentType = path.includes('music') ? 'audio/wav' : 'video/mp4'
        const range = /bytes=(\d+)-(\d*)/.exec(request.headers().range ?? '')
        if (!range) { await route.fulfill({ body, contentType, headers: { 'Accept-Ranges': 'bytes' } }); return }
        const from = Number(range[1]), to = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1
        await route.fulfill({ status: 206, body: body.subarray(from, to + 1), contentType,
          headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${from}-${to}/${body.length}` } }); return
      }
      if (path === '/api/editor-agent/proposal' && request.method() === 'POST') {
        const input = request.postDataJSON() as EditorRequest
        await route.fulfill({ json: { snapshot: input.snapshot, message: '先裁成片，再在裁剪后的新成片加字幕，等待确认', proposal: {
          kind: 'trim_project_with_subtitle', range: { start, end }, subtitle,
          call: { id: 'combo-call', type: 'function', function: { name: 'trim_project_with_subtitle', arguments: JSON.stringify({ start, end, subtitle, message: '等待确认' }) } },
        } } }); return
      }
      if (path === '/api/editor-agent/result' && request.method() === 'POST') {
        results.push(request.postDataJSON())
        await route.fulfill({ status: mode === 'summary-failure' ? 502 : 200,
          json: { message: mode === 'summary-failure' ? '测试说明失败' : '两步已一起应用，一次撤销恢复。' } }); return
      }
      blocked.push(`${request.method()} ${path}`); await route.abort()
    })
    await page.goto('/projects/combo-project/editor')
    await expect(page.locator('.inspector-start')).toBeEnabled()
    await page.getByRole('button', { name: 'AI 助手', exact: true }).click()
    await page.locator('#trim-instruction').fill(`保留成片${start}～${end}秒，再在裁后新成片${subtitle.start}～${subtitle.end}秒添加字幕“小猫出发了”`)
    await page.getByRole('button', { name: '请求编辑建议', exact: true }).click()
    await expect(page.locator('.agent-combined-steps li')).toHaveCount(2)
    await expect(page.locator('.save-status')).toHaveText('已保存')
    await expect(page.getByTitle('撤销编辑', { exact: true })).toBeDisabled()
    await page.locator('.agent-combined-steps').scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('combined-proposal.png') })
    await page.getByRole('button', { name: '应用建议', exact: true }).click()
    if (invalid) {
      await expect(page.locator('.agent-trim-proposal')).toContainText('尚未应用')
      await expect(page.locator('.trim-error').first()).toContainText('组合修改未应用')
      await expect(page.locator('.save-status')).toHaveText('已保存')
      await expect(page.locator('.subtitle-clip')).toHaveCount(0)
      await expect(page.getByTitle('撤销编辑', { exact: true })).toBeDisabled()
      expect(results).toEqual([]); expect(saves).toBe(0); expect(project.snapshot).toEqual(original)
    } else {
      await expect.poll(() => results.length).toBe(1)
      await expect(page.locator('.agent-trim-proposal')).toContainText(mode === 'summary-failure' ? '组合编辑已应用，仍可撤销' : '两步已一起应用')
      await expect(page.locator('.preview-video')).toHaveAttribute('src', '/api/assets/combo-b/file')
      await expect(page.locator('.subtitle-clip')).toHaveCount(2)
      expect(results[0]!.result).toMatchObject({ status: 'applied', range: { start: 6, end: 9 }, duration: 3,
        videoClipCount: 1, subtitleCount: 2, audioClipCount: 1, subtitle: { text: '小猫出发了', start: 0, end: 2 } })
      expect(results[0]!.result.revision).toBe(results[0]!.snapshot.revision + 1)
      await page.getByTitle('撤销编辑', { exact: true }).click()
      await expect(page.locator('.video-clip')).toHaveCount(2)
      await expect(page.locator('.subtitle-clip')).toHaveCount(1)
      await expect(page.locator('.save-status')).toHaveText('已保存')
      await expect(page.getByTitle('撤销编辑', { exact: true })).toBeDisabled()
      await page.getByTitle('重做编辑', { exact: true }).click()
      await expect(page.locator('.subtitle-clip')).toHaveCount(2)
      await expect.poll(() => page.locator('.preview-video').evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.seeking)).toBe(true)
      await page.getByRole('button', { name: '保存项目', exact: true }).click()
      await expect(page.locator('.save-status')).toHaveText('已保存')
      expect(project.snapshot.clips).toHaveLength(1)
      expect(project.snapshot.clips[0]!.volume).toBe(0)
      expect(project.snapshot.clips[0]!.sourceStart).toBeCloseTo(.96)
      expect(project.snapshot.audioClips![0]).toMatchObject({ sourceStart: 6, sourceEnd: 9, volume: .5 })
      expect(project.snapshot.subtitles![1]).toMatchObject(subtitle)
      await page.reload()
      await expect(page.locator('.inspector-start')).toBeEnabled()
      await expect(page.locator('.subtitle-clip')).toHaveCount(2)
      await expect(page.getByTitle('撤销编辑', { exact: true })).toBeDisabled()
      expect(results).toHaveLength(1); expect(saves).toBe(1)
    }
    expect(blocked).toEqual([]); expect(errors).toEqual([])
  })
}

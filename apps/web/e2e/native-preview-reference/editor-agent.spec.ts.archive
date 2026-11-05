import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import type { EditorCall, EditorRequest, EditorResult } from '../src/shared/api/editorAgent'
import type { EditorProject } from '../src/shared/api/editorProjects'

// 使用浏览器默认解码配置，不能靠关闭硬件视频解码掩盖页面资源问题。

test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return
  const state = await page.locator('video').evaluateAll(nodes => nodes.map(node => {
    const v = node as HTMLVideoElement // 定位器已限定video元素。
    return { src: v.getAttribute('src'), readyState: v.readyState, networkState: v.networkState,
      seeking: v.seeking, time: v.currentTime, duration: v.duration,
      error: v.error ? { code: v.error.code, message: v.error.message } : null }
  }))
  await testInfo.attach('media-state', { body: JSON.stringify(state, null, 2), contentType: 'application/json' })
  console.log('失败时媒体状态：', JSON.stringify(state))
})

// 这里模拟的是模型提议/说明和只读工程，真实浏览器仍解码本地MP4、点击UI并执行原编辑入口。
// 真实数据库保存由editor-save.spec.ts独立覆盖；这两条测试不调用文本/视频模型或写数据库。
for (const summaryFails of [false, true]) {
  test(`Agent多轮字幕确认、撤销闭环：结果说明${summaryFails ? '失败' : '成功'}`, async ({ page }, testInfo) => {
    const project = { id: 'agent-subtitle-fixture', name: 'Agent字幕交互验证', version: 1, snapshot: {
      assetId: 'agent-video', assets: [{ id: 'agent-video', name: '本地示例.mp4', duration: 6.08 }],
      clips: [{ id: 'clip-a', assetId: 'agent-video', sourceStart: 1, sourceEnd: 4 }],
      selectedClipId: 'clip-a', subtitles: [], audioClips: [],
    } }
    const video = await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url))
    const proposals: EditorRequest[] = []
    const results: Array<EditorRequest & { call: EditorCall; result: EditorResult }> = []
    const blocked: string[] = [], errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
      const request = route.request(), path = new URL(request.url()).pathname
      if (path === '/api/projects/agent-subtitle-fixture' && request.method() === 'GET') {
        await route.fulfill({ json: project }); return
      }
      if (path === '/api/assets/agent-video/file' && request.method() === 'GET') {
        const range = /bytes=(\d+)-(\d*)/.exec(request.headers().range ?? '')
        if (!range) { await route.fulfill({ body: video, contentType: 'video/mp4', headers: { 'Accept-Ranges': 'bytes' } }); return }
        const start = Number(range[1]), end = range[2] ? Math.min(Number(range[2]), video.length - 1) : video.length - 1
        await route.fulfill({ status: 206, body: video.subarray(start, end + 1), contentType: 'video/mp4',
          headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${video.length}` } }); return
      }
      if (path === '/api/editor-agent/proposal' && request.method() === 'POST') {
        const input = request.postDataJSON() as EditorRequest
        proposals.push(input)
        if (input.instruction === '加一条字幕') {
          await route.fulfill({ json: { snapshot: input.snapshot, message: '字幕文案和成片时间是什么？', proposal: null } })
          return
        }
        await route.fulfill({ json: { snapshot: input.snapshot, message: '确认后在成片添加字幕', proposal: {
          kind: 'add_subtitle', subtitle: { text: '今天也要开心', start: 1, end: 2 },
          call: { id: 'call-subtitle-browser', type: 'function', function: { name: 'add_subtitle',
            arguments: JSON.stringify({ text: '今天也要开心', start: 1, end: 2, message: '等待确认' }) } },
        } } }); return
      }
      if (path === '/api/editor-agent/result' && request.method() === 'POST') {
        results.push(request.postDataJSON())
        await route.fulfill({ status: summaryFails ? 502 : 200,
          json: { message: summaryFails ? '测试中的说明失败' : '编辑器报告已添加字幕，可以撤销。' } }); return
      }
      blocked.push(`${request.method()} ${path}`)
      await route.abort()
    })

    await page.goto('/projects/agent-subtitle-fixture/editor')
    await expect(page.locator('.inspector-start')).toBeEnabled()
    await expect(page.locator('.save-status')).toHaveText('已保存')
    await page.getByRole('button', { name: 'AI 助手', exact: true }).click()
    await page.locator('#trim-instruction').fill('加一条字幕')
    await page.getByRole('button', { name: '请求编辑建议', exact: true }).click()
    await expect(page.locator('.agent-clarifications')).toContainText('字幕文案和成片时间是什么？')
    await expect(page.locator('#trim-instruction')).toHaveValue('')
    await expect(page.locator('.agent-trim-proposal')).toHaveCount(0)
    await expect(page.locator('.subtitle-clip')).toHaveCount(0)
    await expect(page.locator('.save-status')).toHaveText('已保存')
    await page.screenshot({ path: testInfo.outputPath('agent-clarification.png') })
    await page.locator('#trim-instruction').fill('第1到2秒，写今天也要开心')
    await page.getByRole('button', { name: '继续补充', exact: true }).click()
    await expect(page.locator('.agent-trim-proposal')).toContainText('添加字幕建议')
    const history = [{ instruction: '加一条字幕', reply: '字幕文案和成片时间是什么？' }]
    expect(proposals[1]!.history).toEqual(history)
    await expect(page.locator('.agent-clarifications')).toHaveCount(0)
    await expect(page.locator('.agent-trim-proposal')).toContainText('成片时间：1.00 ～ 2.00 秒')
    await expect(page.locator('.subtitle-clip')).toHaveCount(0)
    await expect(page.locator('.save-status')).toHaveText('已保存')
    expect(results).toHaveLength(0)
    expect(proposals[0]!.snapshot).toMatchObject({ duration: 6.08,
      range: { start: 1, end: 4 }, timeline: { duration: 3, subtitleCount: 0 }, selection: 'video' })

    await page.getByRole('button', { name: '应用建议', exact: true }).click()
    await expect(page.locator('.subtitle-clip')).toHaveCount(1)
    await expect(page.locator('.subtitle-content')).toHaveValue('今天也要开心')
    await expect(page.locator('.subtitle-start')).toHaveValue('1.00')
    await expect(page.locator('.subtitle-end')).toHaveValue('2.00')
    await expect(page.locator('.save-status')).toHaveText('未保存')
    await expect(page.locator('.agent-trim-actions')).toHaveCount(0)
    await expect(page.locator('.agent-trim-proposal')).toContainText(summaryFails ? '字幕已添加，仍可撤销' : '编辑器报告已添加字幕')
    expect(results).toHaveLength(1)
    expect(results[0]!).toMatchObject({ call: { id: 'call-subtitle-browser' }, result: {
      status: 'applied', subtitle: { id: expect.any(String), text: '今天也要开心', start: 1, end: 2, fontSize: 36, color: '#ffffff' },
    } })
    expect(results[0]!.result.revision).toBe(proposals[0]!.snapshot.revision + 1)
    expect(results[0]!.history).toEqual(history)

    await page.getByTitle('撤销编辑', { exact: true }).click()
    await expect(page.locator('.subtitle-clip')).toHaveCount(0)
    await expect(page.locator('.save-status')).toHaveText('已保存')
    await page.getByTitle('重做编辑', { exact: true }).click()
    await expect(page.locator('.subtitle-clip')).toHaveCount(1)
    expect(proposals).toHaveLength(2)
    expect(results).toHaveLength(1)
    await page.locator('.timeline-ruler').click({ position: { x: 700, y: 30 } })
    await expect.poll(() => page.locator('.preview-video').evaluate((video: HTMLVideoElement) => video.readyState >= 2 && !video.seeking)).toBe(true)
    await expect(page.locator('.subtitle-text')).toHaveText('今天也要开心')
    await expect(page.locator('.thumbnail-cell')).toHaveCount(6)
    await page.locator('.agent-trim-proposal').scrollIntoViewIfNeeded()
    await page.screenshot({ path: testInfo.outputPath('agent-subtitle.png') })
    expect(blocked).toEqual([])
    expect(errors).toEqual([])
  })
}

// 真实媒体/页面交互，固定模型和工程响应；这里不声称检验了数据库或真实模型语义。
for (const start of [1, 6, 12]) {
  test(`Agent成片截取${start}秒起：三轨、切源、撤销与恢复`, async ({ page }, testInfo) => {
    page.on('console', message => { if (message.text().startsWith('媒体错误：')) console.log(message.text()) })
    await page.addInitScript(() => document.addEventListener('error', event => {
      if (event.target instanceof HTMLVideoElement) console.log('媒体错误：', JSON.stringify({
        className: event.target.className, src: event.target.currentSrc, code: event.target.error?.code,
        message: event.target.error?.message, readyState: event.target.readyState,
      }))
    }, true))
    const end = start === 12 ? 15 : 9
    let project: EditorProject = { id: 'agent-project-trim', name: '成片裁剪验证', version: 1, snapshot: {
      assetId: 'trim-a', assets: [{ id: 'trim-a', name: 'A.mp4', duration: 6.08 }, { id: 'trim-b', name: 'B.mp4', duration: 6.08 }],
      clips: [{ id: 'a', assetId: 'trim-a', sourceStart: 0, sourceEnd: 5.04 }, { id: 'b', assetId: 'trim-b', sourceStart: 0, sourceEnd: 5.04 }],
      selectedClipId: 'a', subtitles: [{ id: 's', text: '一起出发', start: .5, end: 10, fontSize: 36, color: '#ffffff' }],
      audioClips: [{ id: 'm', assetId: 'trim-music', name: '测试音乐.wav', duration: 20, volume: .5,
        start: 0, sourceStart: 0, sourceEnd: start === 12 ? 20 : 10.08 }],
    } }
    const video = await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url))
    const wav = Buffer.alloc(44 + 8000 * 20 * 2)
    wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8)
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
    wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(16000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
    wav.write('data', 36); wav.writeUInt32LE(wav.length - 44, 40)
    const results: Array<EditorRequest & { result: EditorResult }> = []
    const unexpected: string[] = [], errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
      const request = route.request(), path = new URL(request.url()).pathname
      if (path === '/api/projects/agent-project-trim') {
        if (request.method() === 'PUT') project = { ...project, ...request.postDataJSON(), version: project.version + 1 }
        await route.fulfill({ json: project }); return
      }
      if (['/api/assets/trim-a/file', '/api/assets/trim-b/file', '/api/assets/trim-music/file'].includes(path)) {
        const body = path.includes('music') ? wav : video
        const contentType = path.includes('music') ? 'audio/wav' : 'video/mp4'
        const range = /bytes=(\d+)-(\d*)/.exec(request.headers().range ?? '')
        if (!range) { await route.fulfill({ body, contentType, headers: { 'Accept-Ranges': 'bytes' } }); return }
        const first = Number(range[1]), last = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1
        await route.fulfill({ status: 206, body: body.subarray(first, last + 1), contentType,
          headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${first}-${last}/${body.length}` } }); return
      }
      if (path === '/api/editor-agent/proposal') {
        const input = request.postDataJSON() as EditorRequest
        await route.fulfill({ json: { snapshot: input.snapshot, message: '确认后截取三轨', proposal: {
          kind: 'trim_project', range: { start, end }, call: { id: 'call-project-browser', type: 'function',
            function: { name: 'trim_project', arguments: JSON.stringify({ start, end, message: '等待确认' }) } },
        } } }); return
      }
      if (path === '/api/editor-agent/result') {
        results.push(request.postDataJSON())
        await route.fulfill({ status: start === 6 ? 502 : 200,
          json: { message: start === 6 ? '测试中的说明失败' : '编辑器报告已截取三轨，可以撤销。' } }); return
      }
      unexpected.push(`${request.method()} ${path}`); await route.abort()
    })
    await page.goto('/projects/agent-project-trim/editor')
    await expect(page.locator('.inspector-start')).toBeEnabled()
    await page.getByRole('button', { name: 'AI 助手', exact: true }).click()
    await page.locator('#trim-instruction').fill(`只保留成片第${start}到${end}秒`)
    await page.getByRole('button', { name: '请求编辑建议', exact: true }).click()
    await expect(page.locator('.agent-trim-proposal')).toContainText('成片裁剪建议')
    await expect(page.locator('.video-clip')).toHaveCount(2)
    await expect(page.locator('.save-status')).toHaveText('已保存')
    await page.getByRole('button', { name: '应用建议', exact: true }).click()
    await expect.poll(() => results.length).toBe(1)
    await expect(page.locator('.agent-trim-proposal')).toContainText(start === 6 ? '裁剪已应用，仍可撤销' : '编辑器报告已截取三轨')
    await expect(page.locator('.video-clip')).toHaveCount(start === 1 ? 2 : start === 6 ? 1 : 0)
    if (start < 12) {
      await expect.poll(() => page.locator('.preview-video').evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.seeking)).toBe(true)
      if (start === 6) await expect(page.locator('.preview-video')).toHaveAttribute('src', '/api/assets/trim-b/file')
    }
    expect(results[0]!.result).toMatchObject({ status: 'applied', duration: end - start,
      videoClipCount: start === 1 ? 2 : start === 6 ? 1 : 0, subtitleCount: start === 12 ? 0 : 1, audioClipCount: 1 })
    expect(results[0]!.result.revision).toBe(results[0]!.snapshot.revision + 1)
    await page.getByTitle('撤销编辑', { exact: true }).click()
    await expect(page.locator('.video-clip')).toHaveCount(2)
    await expect(page.locator('.save-status')).toHaveText('已保存')
    await expect(page.getByTitle('撤销编辑', { exact: true })).toBeDisabled()
    await page.getByTitle('重做编辑', { exact: true }).click()
    await expect(page.locator('.video-clip')).toHaveCount(start === 1 ? 2 : start === 6 ? 1 : 0)
    if (start < 12) await expect(page.locator('.inspector-start')).toBeEnabled()
    await page.getByRole('button', { name: '保存项目', exact: true }).click()
    await expect(page.locator('.save-status')).toHaveText('已保存')
    expect(project.snapshot.audioClips![0]).toMatchObject({ id: 'm', start: 0, sourceStart: start, sourceEnd: end, volume: .5 })
    if (start === 1) expect(project.snapshot.clips[1]!.sourceEnd).toBeCloseTo(3.96)
    await page.reload()
    await expect(page.locator('.save-status')).toHaveText('已保存')
    await expect(page.locator('.video-clip')).toHaveCount(start === 1 ? 2 : start === 6 ? 1 : 0)
    await expect(page.locator('.audio-clip')).toHaveCount(1)
    if (start < 12) await expect.poll(() => page.locator('.preview-video').evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.seeking)).toBe(true)
    if (start === 1) {
      await page.locator('.preview-play-toggle').click()
      await expect(page.locator('.preview-video')).toHaveAttribute('src', '/api/assets/trim-b/file')
      await expect.poll(() => page.locator('.preview-video').evaluate((v: HTMLVideoElement) => !v.paused && v.readyState >= 2 && !v.seeking)).toBe(true)
      await page.locator('.preview-play-toggle').click()
      await expect(page.locator('.timeline-playhead')).toHaveCount(1)
    }
    expect(results).toHaveLength(1)
    await page.screenshot({ path: testInfo.outputPath('project-trim.png') })
    expect(unexpected).toEqual([]); expect(errors).toEqual([])
  })
}

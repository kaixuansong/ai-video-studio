import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import { editorProjectSchema, type EditorProject, type ProjectInput } from '../src/shared/api/editorProjects'

// 三种真实Pointer手势；接口与保存仅在测试内存，不写用户工程或调用模型。
for (const mode of ['move', 'start', 'end'] as const) {
  test(`音频边缘滚动：${mode}，滚动位移/草稿/取消/单次历史/保存恢复`, async ({ page }, testInfo) => {
    const video = await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url))
    const music = Buffer.alloc(44 + 8000 * 120 * 2)
    music.write('RIFF'); music.writeUInt32LE(music.length - 8, 4); music.write('WAVEfmt ', 8)
    music.writeUInt32LE(16, 16); music.writeUInt16LE(1, 20); music.writeUInt16LE(1, 22)
    music.writeUInt32LE(8000, 24); music.writeUInt32LE(16000, 28); music.writeUInt16LE(2, 32); music.writeUInt16LE(16, 34)
    music.write('data', 36); music.writeUInt32LE(music.length - 44, 40)
    let project: EditorProject = { id: 'audio-scroll', name: '音频边缘滚动验证', version: 1, snapshot: {
      assetId: 'video', assets: [{ id: 'video', name: '视频素材', duration: 6.08 }],
      clips: [{ id: 'v', assetId: 'video', sourceStart: 0, sourceEnd: 5 }], selectedClipId: 'v',
      subtitles: [{ id: 'anchor', text: '尾部字幕固定完整时间轴', start: 119, end: 120, fontSize: 36, color: '#ffffff' }],
      audioClips: [{ id: 'a', assetId: 'music', name: '长音乐.wav', duration: 120, start: 20, sourceStart: 10, sourceEnd: 30, volume: .5 }],
    } }
    const original = structuredClone(project.snapshot.audioClips![0]!)
    let saves = 0
    const errors: string[] = [], blocked: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
      const request = route.request(), path = new URL(request.url()).pathname
      if (path === '/api/projects/audio-scroll') {
        if (request.method() === 'GET') { await route.fulfill({ json: project }); return }
        if (request.method() === 'PUT') {
          const input = request.postDataJSON() as ProjectInput & { version: number }
          expect(input.version).toBe(project.version)
          project = editorProjectSchema.parse({ ...input, id: project.id, version: project.version + 1 }); saves++
          await route.fulfill({ json: project }); return
        }
      }
      if (request.method() === 'GET' && ['/api/assets/video/file', '/api/assets/music/file'].includes(path)) {
        const body = path.includes('/video/') ? video : music, contentType = path.includes('/video/') ? 'video/mp4' : 'audio/wav'
        const range = /bytes=(\d+)-(\d*)/.exec(request.headers().range ?? '')
        if (!range) { await route.fulfill({ body, contentType, headers: { 'Accept-Ranges': 'bytes' } }); return }
        const from = Number(range[1]), to = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1
        await route.fulfill({ status: 206, body: body.subarray(from, to + 1), contentType,
          headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${from}-${to}/${body.length}` } }); return
      }
      blocked.push(`${request.method()} ${path}`); await route.abort()
    })
    await page.goto('/projects/audio-scroll/editor')
    await expect(page.locator('.video-volume')).toBeEnabled()
    await page.locator('.audio-clip').click()
    await page.locator('.timeline-zoom-input').evaluate((input: HTMLInputElement) => { input.value = '2'; input.dispatchEvent(new Event('input', { bubbles: true })) })
    const scroll = page.locator('.timeline-scroll')
    const body = page.locator('.timeline-body')
    await expect.poll(() => body.evaluate(e => e.getBoundingClientRect().width / e.parentElement!.clientWidth)).toBeCloseTo(4, 1)
    const initialScroll = mode === 'start' ? 650 : mode === 'end' ? 900 : 0
    await scroll.evaluate((e, left) => { e.scrollLeft = left }, initialScroll)
    const view = (await scroll.boundingBox())!, axisWidth = await body.evaluate(e => e.getBoundingClientRect().width)
    const target = mode === 'move' ? page.locator('.audio-clip') : page.locator(`.audio-handle-${mode}`)
    const targetBox = (await target.boundingBox())!
    const fromX = mode === 'move' ? targetBox.x + 80 : targetBox.x + targetBox.width / 2
    const y = targetBox.y + targetBox.height / 2
    const edgeX = mode === 'start' ? view.x + 6 : view.x + view.width - 6
    await page.mouse.move(fromX, y); await page.mouse.down()
    await page.mouse.move(edgeX, y, { steps: 5 })
    await expect.poll(() => scroll.evaluate((e, initial) => Math.abs(e.scrollLeft - initial), initialScroll)).toBeGreaterThan(40)
    // 移出可见区的垂直范围停止滚动，但不改变横坐标，不引入另一份水平位移。
    await page.mouse.move(edgeX, view.y - 8)
    const stopped = await scroll.evaluate(e => e.scrollLeft)
    await page.waitForTimeout(100)
    expect(await scroll.evaluate(e => e.scrollLeft)).toBe(stopped)
    const delta = (edgeX - fromX + stopped - initialScroll) / axisWidth * 120
    const expected = { ...original,
      start: mode === 'end' ? original.start : original.start + delta,
      sourceStart: mode === 'start' ? original.sourceStart + delta : original.sourceStart,
      sourceEnd: mode === 'end' ? original.sourceEnd + delta : original.sourceEnd,
    }
    expect(Number(await page.locator('.audio-start').inputValue())).toBeCloseTo(expected.start, 1)
    expect(Number(await page.locator('.audio-source-start').inputValue())).toBeCloseTo(expected.sourceStart, 1)
    expect(Number(await page.locator('.audio-source-end').inputValue())).toBeCloseTo(expected.sourceEnd, 1)
    expect(saves).toBe(0); expect(project.snapshot.audioClips![0]).toEqual(original)
    await page.screenshot({ path: testInfo.outputPath(`audio-scroll-${mode}.png`) })
    if (mode === 'move') {
      await page.keyboard.press('Escape'); await page.mouse.up()
      await expect(page.locator('.audio-start')).toHaveValue('20.00')
      await expect(page.locator('.save-status')).toHaveText('已保存')
      expect(saves).toBe(0)
      await expect(page.getByRole('button', { name: '撤销编辑', exact: true })).toBeDisabled()
      // 再做一次有效移动，确保取消后可以重新开始并提交。
      const clipBox = (await page.locator('.audio-clip').boundingBox())!
      await page.mouse.move(clipBox.x + 80, y); await page.mouse.down()
      await page.mouse.move(clipBox.x + 150, y); await page.mouse.up()
    } else {
      await page.mouse.up()
    }
    await expect(page.locator('.audio-start')).toBeEnabled()
    await expect(page.locator('.save-status')).toHaveText('已保存')
    expect(saves).toBe(1)
    const saved = structuredClone(project.snapshot.audioClips![0]!)
    await page.getByRole('button', { name: '撤销编辑', exact: true }).click()
    await expect(page.locator('.audio-start')).toHaveValue('20.00')
    await expect(page.locator('.audio-source-start')).toHaveValue('10.00')
    await expect(page.locator('.audio-source-end')).toHaveValue('30.00')
    await expect(page.getByRole('button', { name: '撤销编辑', exact: true })).toBeDisabled()
    await page.getByRole('button', { name: '重做编辑', exact: true }).click()
    await expect(page.locator('.save-status')).toHaveText('已保存')
    await page.reload(); await expect(page.locator('.video-volume')).toBeEnabled()
    await page.locator('.audio-clip').click()
    expect(Number(await page.locator('.audio-start').inputValue())).toBeCloseTo(saved.start, 1)
    expect(Number(await page.locator('.audio-source-start').inputValue())).toBeCloseTo(saved.sourceStart, 1)
    expect(Number(await page.locator('.audio-source-end').inputValue())).toBeCloseTo(saved.sourceEnd, 1)
    expect(errors).toEqual([]); expect(blocked).toEqual([])
  })
}

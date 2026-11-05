import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import { editorProjectSchema, type EditorProject, type ProjectInput } from '../src/shared/api/editorProjects'

// 真实MP4/WAV、固定工程和内存保存，不调用模型或写用户数据库。
test('Space与时间线右键：输入隔离、三轨目标、一次撤销、菜单边界与默认菜单范围', async ({ page }, testInfo) => {
  const video = await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url))
  const music = Buffer.alloc(44 + 8000 * 5 * 2)
  music.write('RIFF'); music.writeUInt32LE(music.length - 8, 4); music.write('WAVEfmt ', 8)
  music.writeUInt32LE(16, 16); music.writeUInt16LE(1, 20); music.writeUInt16LE(1, 22)
  music.writeUInt32LE(8000, 24); music.writeUInt32LE(16000, 28); music.writeUInt16LE(2, 32); music.writeUInt16LE(16, 34)
  music.write('data', 36); music.writeUInt32LE(music.length - 44, 40)
  for (let i = 0; i < 8000 * 5; i++) music.writeInt16LE(Math.round(Math.sin(i / 8000 * Math.PI * 880) * 1000), 44 + i * 2)
  let project: EditorProject = { id: 'menu', name: '右键交互验证', version: 1, snapshot: {
    assetId: 'video', assets: [{ id: 'video', name: '视频素材', duration: 6.08 }],
    clips: [{ id: 'a', assetId: 'video', sourceStart: 0, sourceEnd: 2 }, { id: 'b', assetId: 'video', sourceStart: 2, sourceEnd: 5 }],
    selectedClipId: 'a', subtitles: [{ id: 's', text: '可编辑字幕', start: .5, end: 4.5, fontSize: 36, color: '#ffffff' }],
    audioClips: [{ id: 'm', assetId: 'music', name: '测试音乐.wav', duration: 5, start: 0, sourceStart: 0, sourceEnd: 5, volume: .5 }],
  } }
  const errors: string[] = [], blocked: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route(url => url.pathname.startsWith('/api/'), async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    if (path === '/api/projects/menu') {
      if (request.method() === 'GET') { await route.fulfill({ json: project }); return }
      if (request.method() === 'PUT') {
        const input = request.postDataJSON() as ProjectInput & { version: number }
        expect(input.version).toBe(project.version)
        project = editorProjectSchema.parse({ ...input, id: 'menu', version: project.version + 1 })
        await route.fulfill({ json: project }); return
      }
    }
    if (request.method() === 'GET' && ['/api/assets/video/file', '/api/assets/music/file'].includes(path)) {
      const body = path.includes('/video/') ? video : music
      const contentType = path.includes('/video/') ? 'video/mp4' : 'audio/wav'
      const range = /bytes=(\d+)-(\d*)/.exec(request.headers().range ?? '')
      if (!range) { await route.fulfill({ body, contentType, headers: { 'Accept-Ranges': 'bytes' } }); return }
      const from = Number(range[1]), to = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1
      await route.fulfill({ status: 206, body: body.subarray(from, to + 1), contentType,
        headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${from}-${to}/${body.length}` } }); return
    }
    blocked.push(`${request.method()} ${path}`); await route.abort()
  })
  await page.goto('/projects/menu/editor')
  await expect(page.locator('.video-volume')).toBeEnabled()
  const timeline = page.locator('.timeline-body')
  const axis = await timeline.boundingBox()
  await page.locator('.timeline-ruler').click({ position: { x: axis!.width * .2, y: 5 } })
  await page.keyboard.press('Space')
  await expect(page.locator('.preview-play-toggle')).toHaveAttribute('title', '暂停预览')
  await expect.poll(() => page.locator('.preview-video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(1.1)
  await page.keyboard.press('Space')
  await expect(page.locator('.preview-play-toggle')).toHaveAttribute('title', '播放成片')
  const stopped = await page.locator('.preview-video').evaluate((v: HTMLVideoElement) => v.currentTime)
  await page.locator('.project-name input').fill('输入')
  await page.keyboard.press('Space')
  await expect(page.locator('.project-name input')).toHaveValue('输入 ')
  await expect(page.locator('.preview-play-toggle')).toHaveAttribute('title', '播放成片')
  expect(await page.locator('.preview-video').evaluate((v: HTMLVideoElement) => v.currentTime)).toBe(stopped)
  await page.locator('.video-clip').nth(1).click({ button: 'right' })
  const menu = page.locator('.timeline-context-menu')
  await expect(menu.locator('p')).toHaveText('视频片段')
  await expect(page.locator('.video-clip').nth(1)).toHaveClass(/is-selected/)
  await menu.getByRole('button', { name: '删除片段', exact: true }).click()
  await expect(page.locator('.video-clip')).toHaveCount(1)
  await page.getByRole('button', { name: '撤销编辑', exact: true }).click()
  await expect(page.locator('.video-clip')).toHaveCount(2)
  await page.locator('.timeline-ruler').click({ position: { x: axis!.width * .2, y: 5 } })
  await page.locator('.subtitle-clip').click({ button: 'right' })
  await expect(menu.locator('p')).toHaveText('字幕片段')
  await menu.getByRole('button', { name: '在播放头处分割', exact: true }).click()
  await expect(page.locator('.subtitle-clip')).toHaveCount(2)
  await expect(page.locator('.video-clip')).toHaveCount(2)
  await page.getByRole('button', { name: '撤销编辑', exact: true }).click()
  await expect(page.locator('.subtitle-clip')).toHaveCount(1)
  await page.locator('.audio-clip').click({ button: 'right' })
  await expect(menu.locator('p')).toHaveText('音频片段')
  await menu.getByRole('button', { name: '删除音频', exact: true }).click()
  await expect(page.locator('.audio-clip')).toHaveCount(0)
  await page.getByRole('button', { name: '撤销编辑', exact: true }).click()
  await expect(page.locator('.audio-clip')).toHaveCount(1)
  const panel = await page.locator('.timeline-panel').boundingBox()
  await page.mouse.click(panel!.x + panel!.width - 3, panel!.y + panel!.height - 3, { button: 'right' })
  await expect(menu.locator('p')).toHaveText('时间线')
  await expect(menu.getByText('删除片段', { exact: true })).toHaveCount(0)
  const box = await menu.boundingBox(), viewport = page.viewportSize()!
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width - 7)
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height - 7)
  await page.screenshot({ path: testInfo.outputPath('timeline-context-menu.png') })
  await page.keyboard.press('Escape'); await expect(menu).toHaveCount(0)
  await page.locator('.subtitle-clip').click({ button: 'right' })
  await expect(menu).toBeVisible()
  await page.locator('.preview-heading').click(); await expect(menu).toHaveCount(0)
  expect(await page.locator('.editor-header').evaluate(element => {
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    element.dispatchEvent(event); return event.defaultPrevented
  })).toBe(false)
  expect(errors).toEqual([]); expect(blocked).toEqual([])
})

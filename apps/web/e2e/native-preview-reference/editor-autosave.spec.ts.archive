import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import { editorProjectSchema, type EditorProject, type ProjectInput } from '../src/shared/api/editorProjects'

// 真实MP4和页面保存流程；工程GET/PUT仅在测试内存，不写用户数据库、不调用模型。
for (const mode of ['serial', 'offline', 'conflict'] as const) {
  test(`已有项目自动保存：${mode}，保留内容/版本/历史边界`, async ({ page }, testInfo) => {
    const video = await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url))
    let project: EditorProject = { id: 'autosave', name: '自动保存浏览器验证', version: 1, snapshot: {
      assetId: 'autosave-video', assets: [{ id: 'autosave-video', name: '本地视频', duration: 6.08 }],
      clips: [{ id: 'a', assetId: 'autosave-video', sourceStart: 0, sourceEnd: 5 }], selectedClipId: 'a',
      subtitles: [{ id: 's', text: '原字幕', start: 0, end: 2, fontSize: 36, color: '#ffffff' }], audioClips: [],
    } }
    const puts: Array<ProjectInput & { version: number }> = [], errors: string[] = [], blocked: string[] = []
    let finishFirst!: () => void
    const firstResponse = new Promise<void>(resolve => { finishFirst = resolve })
    let offline = mode === 'offline'
    page.on('pageerror', error => errors.push(error.message))
    await page.route(url => url.pathname.startsWith('/api/'), async route => {
      const request = route.request(), path = new URL(request.url()).pathname
      if (path === '/api/projects/autosave') {
        if (request.method() === 'GET') { await route.fulfill({ json: project }); return }
        if (request.method() === 'PUT') {
          const input = request.postDataJSON() as ProjectInput & { version: number }
          puts.push(input)
          if (mode === 'serial' && puts.length === 1) await firstResponse
          if (offline) { await route.fulfill({ status: 503, json: { message: '测试网络不可用' } }); return }
          // 模拟另一页面先写入了远端版本；客户端不可偷偷获取新version后覆盖。
          if (mode === 'conflict' && puts.length === 1) project = { ...project, version: 2 }
          if (input.version !== project.version) {
            await route.fulfill({ status: 409, json: { message: '项目版本冲突，请保留本地修改并检查远端版本' } }); return
          }
          project = editorProjectSchema.parse({ ...input, id: project.id, version: project.version + 1 })
          await route.fulfill({ json: project }); return
        }
      }
      if (path === '/api/assets/autosave-video/file' && request.method() === 'GET') {
        const range = /bytes=(\d+)-(\d*)/.exec(request.headers().range ?? '')
        if (!range) { await route.fulfill({ body: video, contentType: 'video/mp4', headers: { 'Accept-Ranges': 'bytes' } }); return }
        const from = Number(range[1]), to = range[2] ? Math.min(Number(range[2]), video.length - 1) : video.length - 1
        await route.fulfill({ status: 206, body: video.subarray(from, to + 1), contentType: 'video/mp4',
          headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${from}-${to}/${video.length}` } }); return
      }
      blocked.push(`${request.method()} ${path}`); await route.abort()
    })
    await page.goto('/projects/autosave/editor')
    await expect(page.locator('.video-volume')).toBeEnabled()
    expect(puts).toHaveLength(0)
    const setVolume = async (value: string) => {
      await page.locator('.video-volume').fill(value)
      await page.locator('.video-volume').press('Tab') // change提交，输入中不产生正式编辑。
    }
    await setVolume('35')
    await expect.poll(() => puts.length).toBe(1)
    if (mode === 'serial') {
      await expect(page.locator('.save-status')).toHaveText('保存中…')
      await setVolume('50'); await setVolume('75')
      await page.waitForTimeout(1200)
      expect(puts).toHaveLength(1) // 请求仍未结束，不能并发发送B/C。
      finishFirst()
      await expect(page.locator('.save-status')).toHaveText('未保存')
      await expect.poll(() => puts.length).toBe(2)
      await expect(page.locator('.save-status')).toHaveText('已保存')
      expect(puts.map(input => input.version)).toEqual([1, 2])
      expect(puts.map(input => input.snapshot.clips[0]!.volume)).toEqual([.35, .75])
      expect(project.snapshot.subtitles![0]!.text).toBe('原字幕')
      // 保存不占撤销记录，一次撤销直接回到50%；撤销后的内容也正常自动保存。
      await page.getByTitle('撤销编辑', { exact: true }).click()
      await expect(page.locator('.video-volume')).toHaveValue('50')
      await expect.poll(() => puts.length).toBe(3)
      await expect(page.locator('.save-status')).toHaveText('已保存')
      await page.reload()
      await expect(page.locator('.video-volume')).toHaveValue('50')
      await expect.poll(() => page.locator('.preview-video').evaluate((v: HTMLVideoElement) => v.readyState >= 2 && !v.seeking)).toBe(true)
      await expect(page.getByTitle('撤销编辑', { exact: true })).toBeDisabled()
      expect(puts).toHaveLength(3)
      await page.screenshot({ path: testInfo.outputPath('autosave-restored.png') })
    } else {
      await expect(page.locator('.autosave-note')).toContainText('已暂停')
      await expect(page.locator('.save-status')).toHaveText('未保存')
      await setVolume('50'); await page.waitForTimeout(1500)
      expect(puts).toHaveLength(1)
      expect(project.snapshot.clips[0]!.volume).toBeUndefined()
      await page.locator('.project-error').scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath('autosave-paused.png') })
      offline = false
      await page.getByRole('button', { name: '保存项目', exact: true }).click()
      await expect.poll(() => puts.length).toBe(2)
      if (mode === 'offline') {
        await expect(page.locator('.save-status')).toHaveText('已保存')
        await expect(page.locator('.autosave-note')).toHaveText('改动后自动保存')
        await setVolume('0')
        await expect.poll(() => puts.length).toBe(3)
        await expect(page.locator('.save-status')).toHaveText('已保存')
        expect(project.snapshot.clips[0]!.volume).toBe(0)
      } else {
        await expect(page.locator('.save-button')).toBeEnabled()
        await expect(page.locator('.autosave-note')).toContainText('已暂停')
        await expect(page.locator('.video-volume')).toHaveValue('50')
        expect(puts.map(input => input.version)).toEqual([1, 1])
        expect(project.version).toBe(2)
        expect(project.snapshot.clips[0]!.volume).toBeUndefined()
      }
    }
    expect(errors).toEqual([]); expect(blocked).toEqual([])
  })
}

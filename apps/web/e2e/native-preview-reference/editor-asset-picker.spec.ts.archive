import { readFile } from 'node:fs/promises'
import { test, expect } from '@playwright/test'
import {
  editorProjectSchema,
  type EditorProject,
  type ProjectInput,
} from '../src/shared/api/editorProjects'
import type { AssetSummary } from '../src/shared/api/assets'

// 真实媒体＋内存项目保存。拦截全部API，不上传、不调用模型、不写用户数据库。
for (const mode of ['append', 'empty', 'missing'] as const) {
  test(`资产库加入视频：${mode}，追加/一次历史/原ID保存恢复`, async ({ page }, testInfo) => {
    const a = await readFile(new URL('../public/mock/demo-video.mp4', import.meta.url))
    const b = await readFile(new URL('../public/mock/demo916-video.mp4', import.meta.url))
    const music = Buffer.alloc(44 + 8000 * 2 * 2)
    music.write('RIFF')
    music.writeUInt32LE(music.length - 8, 4)
    music.write('WAVEfmt ', 8)
    music.writeUInt32LE(16, 16)
    music.writeUInt16LE(1, 20)
    music.writeUInt16LE(1, 22)
    music.writeUInt32LE(8000, 24)
    music.writeUInt32LE(16000, 28)
    music.writeUInt16LE(2, 32)
    music.writeUInt16LE(16, 34)
    music.write('data', 36)
    music.writeUInt32LE(music.length - 44, 40)
    const timestamp = '2026-10-29T00:00:00Z'
    const asset: AssetSummary = {
      id: 'b',
      name: '小狗.mp4',
      type: 'video',
      mimeType: 'video/mp4',
      ratio: '9:16',
      duration: 5,
      createdAt: timestamp,
    }
    let project: EditorProject = {
      id: 'library-project',
      name: '资产复用验证',
      version: 1,
      snapshot: {
        assetId: 'a',
        assets: [{ id: 'a', name: '原素材A.mp4', duration: 6.08 }],
        clips: [{ id: 'a1', assetId: 'a', sourceStart: 1, sourceEnd: 3, volume: 0.5 }],
        selectedClipId: 'a1',
        subtitles: [
          { id: 's', text: '原字幕保留', start: 0.2, end: 1.8, fontSize: 36, color: '#ffffff' },
        ],
        audioClips: [
          {
            id: 'm',
            assetId: 'music',
            name: '音乐.wav',
            duration: 2,
            start: 0.3,
            sourceStart: 0.1,
            sourceEnd: 1.2,
            volume: 0.25,
          },
        ],
      },
    }
    const originalTracks = structuredClone({
      subtitles: project.snapshot.subtitles,
      audioClips: project.snapshot.audioClips,
    })
    let saves = 0
    const blocked: string[] = [],
      errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.route(
      (url) => url.pathname.startsWith('/api/'),
      async (route) => {
        const request = route.request(),
          path = new URL(request.url()).pathname
        if (path === '/api/projects' && request.method() === 'GET') {
          await route.fulfill({ json: [] })
          return
        }
        if (path === '/api/projects/library-project' && request.method() === 'GET') {
          await route.fulfill({ json: project })
          return
        }
        if (
          (path === '/api/projects/library-project' && request.method() === 'PUT') ||
          (path === '/api/projects' && request.method() === 'POST')
        ) {
          const input = request.postDataJSON() as ProjectInput & { version?: number }
          if (request.method() === 'PUT') expect(input.version).toBe(project.version)
          project = editorProjectSchema.parse({
            ...input,
            id: 'library-project',
            version: request.method() === 'POST' ? 1 : project.version + 1,
          })
          saves++
          await route.fulfill({ json: project })
          return
        }
        if (path === '/api/assets' && request.method() === 'GET') {
          await route.fulfill({
            json: [
              asset,
              { ...asset, id: 'a', name: '原素材A.mp4' },
              { ...asset, id: 'missing', name: '文件已缺失.mp4' },
              { ...asset, id: 'music', type: 'audio', name: '音乐.wav' },
            ],
          })
          return
        }
        if (path === '/api/assets/missing/file') {
          await route.fulfill({ status: 404, body: 'missing file' })
          return
        }
        const match = /^\/api\/assets\/(a|b|music)\/file$/.exec(path)
        if (request.method() === 'GET' && match) {
          const body = match[1] === 'a' ? a : match[1] === 'b' ? b : music
          const contentType = match[1] === 'music' ? 'audio/wav' : 'video/mp4'
          const range = /bytes=(\d+)-(\d*)/.exec(request.headers().range ?? '')
          if (!range) {
            await route.fulfill({ body, contentType, headers: { 'Accept-Ranges': 'bytes' } })
            return
          }
          const from = Number(range[1]),
            to = range[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1
          await route.fulfill({
            status: 206,
            body: body.subarray(from, to + 1),
            contentType,
            headers: {
              'Accept-Ranges': 'bytes',
              'Content-Range': `bytes ${from}-${to}/${body.length}`,
            },
          })
          return
        }
        blocked.push(`${request.method()} ${path}`)
        await route.abort()
      },
    )
    await page.goto(mode === 'empty' ? '/editor' : '/projects/library-project/editor')
    await expect(page.locator('.choose-library-video')).toBeEnabled()
    if (mode !== 'empty') await expect(page.locator('.video-volume')).toBeEnabled()
    await page.getByRole('button', { name: '从资产库选择', exact: true }).click()
    await expect(page.locator('.asset-picker')).toBeVisible()
    await expect(page.locator('.picker-card')).toHaveCount(mode === 'empty' ? 3 : 2)
    await expect(page.locator('.picker-grid')).not.toContainText('音乐.wav')
    if (mode === 'missing') {
      await page.locator('.picker-card[title="文件已缺失.mp4"]').click()
      await page.getByRole('button', { name: '加入当前项目', exact: true }).click()
      await expect(page.locator('.picker-error')).toContainText('读取素材失败')
      await expect(page.locator('.video-clip')).toHaveCount(1)
      expect(saves).toBe(0)
      await page.locator('.picker-cancel').click()
      await expect(page.getByTitle('撤销编辑', { exact: true })).toBeDisabled()
      await expect(page.locator('.preview-video')).toHaveAttribute('src', '/api/assets/a/file')
    } else {
      await page.locator('.picker-card[title="小狗.mp4"]').click()
      await expect(page.locator('.picker-card[title="小狗.mp4"] img')).toBeVisible()
      await page.screenshot({ path: testInfo.outputPath('asset-picker.png') })
      await page.getByRole('button', { name: '加入当前项目', exact: true }).click()
      await expect(page.locator('.asset-picker')).toHaveCount(0)
      await expect(page.locator('.video-clip')).toHaveCount(mode === 'empty' ? 1 : 2)
      await expect(page.locator('.video-volume')).toBeEnabled()
      await expect(page.locator('.preview-video')).toHaveAttribute('src', '/api/assets/b/file')
      const duration = await page
        .locator('.preview-video')
        .evaluate((v: HTMLVideoElement) => v.duration)
      expect(duration).toBeGreaterThan(12) // 列表名义5秒不能代替实际12秒文件。
      await page.getByTitle('撤销编辑', { exact: true }).click()
      await expect(page.locator('.video-clip')).toHaveCount(mode === 'empty' ? 0 : 1)
      await expect(page.locator('.project-assets li')).toHaveCount(mode === 'empty' ? 0 : 1)
      await page.getByTitle('重做编辑', { exact: true }).click()
      await expect(page.locator('.video-volume')).toBeEnabled()
      await expect(page.locator('.video-clip')).toHaveCount(mode === 'empty' ? 1 : 2)
      await page.getByRole('button', { name: '保存项目', exact: true }).click()
      await expect(page.locator('.save-status')).toHaveText('已保存')
      expect(saves).toBeGreaterThan(0)
      expect(project.snapshot.assets!.at(-1)).toMatchObject({ id: 'b', name: '小狗.mp4', duration })
      expect(project.snapshot.clips.at(-1)).toMatchObject({
        assetId: 'b',
        sourceStart: 0,
        sourceEnd: duration,
      })
      if (mode === 'append') {
        expect(project.snapshot.clips[0]).toEqual({
          id: 'a1',
          assetId: 'a',
          sourceStart: 1,
          sourceEnd: 3,
          volume: 0.5,
        })
        expect(project.snapshot.subtitles).toEqual(originalTracks.subtitles)
        expect(project.snapshot.audioClips).toEqual(originalTracks.audioClips)
      }
      await page.reload()
      await expect(page.locator('.video-volume')).toBeEnabled()
      await expect(page.locator('.video-clip')).toHaveCount(mode === 'empty' ? 1 : 2)
      await expect(page.locator('.project-assets li')).toHaveCount(mode === 'empty' ? 1 : 2)
      await expect(page.getByTitle('撤销编辑', { exact: true })).toBeDisabled()
      await page.screenshot({ path: testInfo.outputPath('library-restored.png') })
    }
    expect(blocked).toEqual([])
    expect(errors).toEqual([])
  })
}

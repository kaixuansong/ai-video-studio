import { readFile, writeFile } from 'node:fs/promises'
import { test, expect, type Locator, type Page, type Route } from '@playwright/test'
import { editorProjectSchema, type EditorProject } from '../src/shared/api/editorProjects'

// 生成12秒低音量正弦波，只作为测试输入；上传、媒体读取、保存仍全部走真实链路。
function makeWav() {
  const rate = 8000, samples = rate * 12
  const data = Buffer.alloc(44 + samples * 2)
  data.write('RIFF'); data.writeUInt32LE(data.length - 8, 4); data.write('WAVEfmt ', 8)
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22)
  data.writeUInt32LE(rate, 24); data.writeUInt32LE(rate * 2, 28)
  data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34)
  data.write('data', 36); data.writeUInt32LE(samples * 2, 40)
  for (let index = 0; index < samples; index++) {
    data.writeInt16LE(Math.round(Math.sin(index * 2 * Math.PI * 220 / rate) * 1000), 44 + index * 2)
  }
  return data
}

// 属性表单在change时提交，fill后必须失焦，才等同于用户完成一次编辑。
async function change(field: Locator, value: string) {
  await field.fill(value)
  await field.press('Tab')
}

async function videoReady(page: Page) {
  await expect(page.locator('.inspector-start')).toBeEnabled()
  await expect.poll(() => page.locator('.preview-video').evaluate((video: HTMLVideoElement) => video.readyState)).toBeGreaterThanOrEqual(2)
}

// 通过真实刻度点击定位，不直接改Vue状态或video.currentTime。
// 导入测试音乐后作品总长恒为12秒，因此这里只使用同一条12秒轴。
async function seek(page: Page, seconds: number) {
  const ruler = page.locator('.timeline-ruler')
  await ruler.scrollIntoViewIfNeeded()
  const box = (await ruler.boundingBox())!
  // 当前位置可能正好被播放头手柄覆盖；真实鼠标点击允许命中手柄，而非强迫刻度接收。
  await page.mouse.click(box.x + box.width * seconds / 12, box.y + 12)
  await expect.poll(async () => Number((await page.locator('.transport-time').innerText()).split('/')[0])).toBeCloseTo(seconds, 1)
  // 播放头先到目标不代表新源的真实画面已经就绪，还要等异步切源/seek完成。
  await expect.poll(() => page.locator('.preview-video').evaluate((video: HTMLVideoElement) => video.readyState >= 2 && !video.seeking)).toBe(true)
}

test('真实三轨编辑、统一撤销、保存退出后恢复同一作品', async ({ page, browser }, testInfo) => {
  const name = `E2E 三轨保存恢复 ${Date.now()}`
  const errors: string[] = [], blocked: string[] = []
  let projectId = ''
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.text().startsWith('E2E_MEDIA_ERROR')) console.log(message.text())
  })
  await page.addInitScript(() => document.addEventListener('error', event => {
    if (event.target instanceof HTMLMediaElement) console.error('E2E_MEDIA_ERROR', {
      src: event.target.src, code: event.target.error?.code, message: event.target.error?.message,
    })
  }, true))

  // 唯一允许的写操作是本次上传和新测试工程保存；任何模型/任务请求都阻断。
  // continue代表访问真实BFF，并没有伪造项目或资产响应。
  const realApiOnly = async (route: Route) => {
    const request = route.request(), path = new URL(request.url()).pathname
    const allowed = ['GET', 'HEAD'].includes(request.method())
      ? /^\/api\/(assets|projects)(\/|$)/.test(path)
      : request.method() === 'POST'
        ? ['/api/assets/upload-video', '/api/assets/upload-audio', '/api/projects'].includes(path)
        : request.method() === 'PUT' && !!projectId && path === `/api/projects/${projectId}`
    if (allowed) await route.continue()
    else { blocked.push(`${request.method()} ${path}`); await route.abort() }
  }
  // 只拦根路径/api，不能误拦Vite的/src/shared/api/*.ts模块请求。
  await page.context().route(url => url.pathname.startsWith('/api/'), realApiOnly)

  await test.step('检查本地服务，再从空编辑器真实上传两份视频', async () => {
    const response = await page.request.get('/api/projects')
    expect(response.ok(), '请先启动本地API与MySQL，不要用临时响应替代保存接口').toBe(true)
    await page.goto('/editor')
    await page.getByTitle('项目名称', { exact: true }).fill(name)
    for (const [index, file] of ['demo-video.mp4', 'demo916-video.mp4'].entries()) {
      const buffer = await readFile(new URL(`../public/mock/${file}`, import.meta.url))
      await page.locator('.media-library > .upload-video input').setInputFiles({
        name: `${name}-${index + 1}.mp4`, mimeType: 'video/mp4', buffer,
      })
      await expect(page.locator('.video-clip')).toHaveCount(index + 1)
      await videoReady(page)
    }
    // 横屏/竖屏两个既有本地文件都是真实可解码媒体，不调用视频生成。
    await change(page.locator('.inspector-end'), '3')
    await page.locator('.video-clip').first().click()
    await videoReady(page)
    await change(page.locator('.inspector-start'), '1')
    await change(page.locator('.inspector-end'), '4')
    await page.getByTitle('撤销编辑', { exact: true }).click()
    await expect(page.locator('.inspector-end')).not.toHaveValue('4.00')
    await page.getByTitle('重做编辑', { exact: true }).click()
    await expect(page.locator('.inspector-start')).toHaveValue('1.00')
    await expect(page.locator('.inspector-end')).toHaveValue('4.00')
  })

  await test.step('音乐分成三段，删除中段留空；撤销重做并分别调音量', async () => {
    await page.locator('.upload-audio input').setInputFiles({ name: `${name}.wav`, mimeType: 'audio/wav', buffer: makeWav() })
    await expect(page.locator('.audio-clip')).toHaveCount(1)
    await expect(page.locator('.audio-source-end')).toHaveValue('12.00')
    await seek(page, 2)
    await page.getByTitle('分割音频', { exact: true }).click()
    await expect(page.locator('.audio-clip')).toHaveCount(2)
    await page.locator('.audio-clip').last().click()
    await seek(page, 4)
    await page.getByTitle('分割音频', { exact: true }).click()
    await expect(page.locator('.audio-clip')).toHaveCount(3)
    await page.locator('.audio-clip').nth(1).click()
    await page.locator('.delete-audio').click()
    await expect(page.locator('.audio-clip')).toHaveCount(2)
    await page.getByTitle('撤销编辑', { exact: true }).click()
    await expect(page.locator('.audio-clip')).toHaveCount(3)
    await page.getByTitle('重做编辑', { exact: true }).click()
    await expect(page.locator('.audio-clip')).toHaveCount(2)
    await page.locator('.audio-clip').first().click()
    await change(page.locator('.audio-volume'), '20')
    await page.locator('.audio-clip').last().click()
    await change(page.locator('.audio-volume'), '70')
    await expect(page.locator('.audio-start')).toHaveValue('4.00')
  })

  let subtitleStart = '', subtitleEnd = ''
  await test.step('新增字幕、真实Pointer拖动；一次撤销恢复、重做复原', async () => {
    await page.getByTitle('添加字幕', { exact: true }).click()
    await change(page.locator('.subtitle-content'), '三轨保存恢复验证')
    await change(page.locator('.subtitle-start'), '1')
    await change(page.locator('.subtitle-end'), '2')
    await change(page.locator('.subtitle-size'), '28')
    await change(page.locator('.subtitle-color'), '#00aaff')
    const subtitle = (await page.locator('.subtitle-body').boundingBox())!
    const axis = (await page.locator('.timeline-body').boundingBox())!
    await page.mouse.move(subtitle.x + subtitle.width / 2, subtitle.y + subtitle.height / 2)
    await page.mouse.down()
    await page.mouse.move(subtitle.x + subtitle.width / 2 + axis.width * .75 / 12, subtitle.y + subtitle.height / 2, { steps: 8 })
    await page.mouse.up()
    subtitleStart = await page.locator('.subtitle-start').inputValue()
    subtitleEnd = await page.locator('.subtitle-end').inputValue()
    expect(Number(subtitleStart)).toBeCloseTo(1.75, 2)
    expect(Number(subtitleEnd)).toBeCloseTo(2.75, 2)
    await page.getByTitle('撤销编辑', { exact: true }).click()
    await expect(page.locator('.subtitle-start')).toHaveValue('1.00')
    await expect(page.locator('.subtitle-end')).toHaveValue('2.00')
    await page.getByTitle('重做编辑', { exact: true }).click()
    await expect(page.locator('.subtitle-start')).toHaveValue(subtitleStart)
    await expect(page.locator('.subtitle-end')).toHaveValue(subtitleEnd)
  })

  await test.step('播放跨越音乐空白、视频切点及视频末尾', async () => {
    await expect(page.locator('.thumbnail-cell')).toHaveCount(12)
    await seek(page, 1.5)
    await page.locator('.preview-play-toggle').click()
    await expect.poll(() => page.locator('.background-audio').evaluate((audio: HTMLAudioElement) => !audio.paused && audio.volume === .2)).toBe(true)
    await expect.poll(async () => {
      const time = Number((await page.locator('.transport-time').innerText()).split('/')[0])
      return time > 2.2 && time < 3.8 && await page.locator('.background-audio').evaluate((audio: HTMLAudioElement) => audio.paused)
    }).toBe(true)
    await expect.poll(() => page.locator('.background-audio').evaluate((audio: HTMLAudioElement) => !audio.paused && audio.volume === .7)).toBe(true)
    await expect.poll(() => page.locator('.preview-video').evaluate(video => getComputedStyle(video).visibility)).toBe('hidden')
    await page.locator('.preview-play-toggle').click()
    await seek(page, 1.9)
    await expect(page.locator('.subtitle-text')).toHaveText('三轨保存恢复验证')
  })

  let saved!: EditorProject
  await test.step('真实POST创建工程，再真实PUT更新，核对BFF重新读取的内容', async () => {
    const created = page.waitForResponse(response => new URL(response.url()).pathname === '/api/projects' && response.request().method() === 'POST')
    await page.getByRole('button', { name: '保存项目', exact: true }).click()
    const response = await created
    expect(response.ok()).toBe(true)
    saved = editorProjectSchema.parse(await response.json())
    projectId = saved.id
    await expect(page).toHaveURL(`/projects/${projectId}/editor`)
    await expect(page.locator('.save-status')).toHaveText('已保存')
    expect(saved.snapshot.assets).toHaveLength(2)
    expect(saved.snapshot.clips.map(clip => [clip.sourceStart, clip.sourceEnd])).toEqual([[1, 4], [0, 3]])
    expect(saved.snapshot.audioClips).toHaveLength(2)
    saved.snapshot.audioClips!.forEach((audio, index) => {
      const expected = index === 0 ? [0, 0, 2, .2] : [4, 4, 12, .7]
      ;[audio.start, audio.sourceStart, audio.sourceEnd, audio.volume].forEach((value, i) => expect(value).toBeCloseTo(expected[i]!, 5))
    })
    expect(saved.snapshot.subtitles![0]!.text).toBe('三轨保存恢复验证')
    expect(saved.snapshot.subtitles![0]!.start).toBeCloseTo(Number(subtitleStart), 2)
    expect(saved.snapshot.subtitles![0]!.end).toBeCloseTo(Number(subtitleEnd), 2)
    expect(JSON.stringify(saved.snapshot)).not.toContain('data:image')
    const version = saved.version
    await page.getByTitle('项目名称', { exact: true }).fill(`${name} 已复核`)
    const updated = page.waitForResponse(response => new URL(response.url()).pathname === `/api/projects/${projectId}` && response.request().method() === 'PUT')
    await page.getByRole('button', { name: '保存项目', exact: true }).click()
    const update = await updated
    expect(update.ok()).toBe(true)
    saved = editorProjectSchema.parse(await update.json())
    expect(saved.version).toBe(version + 1)
    await expect(page.locator('.save-status')).toHaveText('已保存')
    const fetched = await page.request.get(`/api/projects/${projectId}`)
    expect(fetched.ok()).toBe(true)
    expect(editorProjectSchema.parse(await fetched.json())).toEqual(saved)
    const artifact = testInfo.outputPath('saved-project.json')
    await writeFile(artifact, JSON.stringify(saved, null, 2))
    await testInfo.attach('真实测试工程', { path: artifact, contentType: 'application/json' })
  })

  await test.step('关闭旧页面，新浏览器上下文重新打开并恢复三轨', async () => {
    await page.close()
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    try {
      await context.route(url => url.pathname.startsWith('/api/'), realApiOnly)
      const reopened = await context.newPage()
      reopened.on('pageerror', error => errors.push(error.message))
      await reopened.goto(`http://localhost:5173/projects/${projectId}/editor`)
      await videoReady(reopened)
      await expect(reopened.locator('.save-status')).toHaveText('已保存')
      await expect(reopened.getByTitle('项目名称', { exact: true })).toHaveValue(saved.name)
      await expect(reopened.locator('.video-clip')).toHaveCount(2)
      await expect(reopened.locator('.audio-clip')).toHaveCount(2)
      await expect(reopened.locator('.subtitle-clip')).toHaveCount(1)
      for (const [index, range] of [[1, 4], [0, 3]].entries()) {
        await reopened.locator('.video-clip').nth(index).click()
        await videoReady(reopened)
        await expect(reopened.locator('.inspector-start')).toHaveValue(range[0]!.toFixed(2))
        await expect(reopened.locator('.inspector-end')).toHaveValue(range[1]!.toFixed(2))
      }
      await reopened.locator('.subtitle-body').click()
      await expect(reopened.locator('.subtitle-content')).toHaveValue('三轨保存恢复验证')
      await expect(reopened.locator('.subtitle-start')).toHaveValue(subtitleStart)
      await expect(reopened.locator('.subtitle-end')).toHaveValue(subtitleEnd)
      await expect(reopened.locator('.subtitle-size')).toHaveValue('28')
      await expect(reopened.locator('.subtitle-color')).toHaveValue('#00aaff')
      for (const [index, range] of [['0.00', '0.00', '2.00', '20'], ['4.00', '4.00', '12.00', '70']].entries()) {
        await reopened.locator('.audio-clip').nth(index).click()
        for (const [field, value] of ['.audio-start', '.audio-source-start', '.audio-source-end', '.audio-volume'].map((field, i) => [field, range[i]!])) {
          await expect(reopened.locator(field!)).toHaveValue(value!)
        }
      }
      await seek(reopened, 1.9)
      await expect(reopened.locator('.subtitle-text')).toHaveText('三轨保存恢复验证')
      await expect(reopened.locator('.save-status')).toHaveText('已保存')
      // 内容持久化，不等于撤销栈也持久化；新会话没有历史可撤销。
      await expect(reopened.getByTitle('撤销编辑', { exact: true })).toBeDisabled()
      await expect(reopened.locator('.thumbnail-cell')).toHaveCount(12)
      await reopened.screenshot({ path: testInfo.outputPath('restored-three-tracks.png') })
      const response = await reopened.request.get(`/api/projects/${projectId}`)
      expect(editorProjectSchema.parse(await response.json())).toEqual(saved)
    } finally { await context.close() }
  })
  expect(blocked).toEqual([])
  expect(errors).toEqual([])
  console.log(`保留测试工程：http://localhost:5173/projects/${projectId}/editor`)
})

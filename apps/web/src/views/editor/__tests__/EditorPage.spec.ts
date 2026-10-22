import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { getVideoTask } from '@/shared/api/videoTasks'
import EditorPage from '../EditorPage.vue'
import { requestTrimProposal, summarizeTrimResult, type EditorSnapshot, type TrimAgentReply } from '@/shared/api/editorAgent'
import { reactive } from 'vue'

// 只在自动化测试中替代网络与路由，不调用真实付费服务。
vi.mock('@/shared/api/videoTasks', () => ({ getVideoTask: vi.fn() }))
vi.mock('@/shared/api/editorAgent', async importOriginal => ({
  ...await importOriginal<typeof import('@/shared/api/editorAgent')>(),
  requestTrimProposal: vi.fn(), summarizeTrimResult: vi.fn(),
}))
const routeState = vi.hoisted(() => ({ current: null as { params: { taskId: string } } | null }))
vi.mock('vue-router', () => ({
  useRoute: () => routeState.current!,
  useRouter: () => ({ push: vi.fn() }),
}))

let wrapper: VueWrapper | undefined

beforeEach(() => {
  routeState.current = reactive({ params: { taskId: 'task-1' } })
  vi.mocked(requestTrimProposal).mockReset()
  vi.mocked(summarizeTrimResult).mockReset().mockResolvedValue('编辑器报告已应用本次裁剪，可以撤销。')
  vi.mocked(getVideoTask).mockResolvedValue({
    taskId: 'task-1',
    status: 'succeeded',
    assetId: 'asset-1',
    videoUrl: null,
    errorMessage: null,
    duration: 5,
  })
  // jsdom不播放媒体；单独模拟暂停，让测试专注于界面和范围数据。
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  // 不依赖测试机器的刷新频率；需要检查终点时，由测试手动执行帧回调。
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
})

async function selectOneToFour() {
  const result = await openEditor()
  result.video.currentTime = 1
  await clickAction(result.page, '将当前位置设为起点')
  result.video.currentTime = 4
  await clickAction(result.page, '将当前位置设为终点')
  vi.mocked(result.video.pause).mockClear()
  return result
}

describe('所选区间预览', () => {
  it('每次从裁剪起点开始播放，不修改范围、素材地址或重新请求任务', async () => {
    const { page, video } = await selectOneToFour()
    await clickAction(page, '预览所选区间')
    expect(video.currentTime).toBe(1)
    expect(video.play).toHaveBeenCalledTimes(1)
    expect(page.text()).toContain('停止区间预览')
    expectRange(page, '1.00', '4.00', '3.00')
    expect(getVideoTask).toHaveBeenCalledTimes(1)
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
  })

  it('绘制帧发现超过终点时暂停并校正播放头，之后可以再次预览', async () => {
    const { page, video } = await selectOneToFour()
    await clickAction(page, '预览所选区间')
    video.currentTime = 4.08
    const calls = vi.mocked(requestAnimationFrame).mock.calls
    const callback = calls[calls.length - 1]![0]
    callback(0)
    await flushPromises()
    expect(video.pause).toHaveBeenCalledTimes(1)
    expect(video.currentTime).toBe(4)
    expect(page.get('.timeline-playhead').attributes('style')).toContain('80%')
    expect(page.text()).toContain('预览所选区间')
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1)
    await clickAction(page, '预览所选区间')
    expect(video.currentTime).toBe(1)
    expect(video.play).toHaveBeenCalledTimes(2)
  })

  it('timeupdate也能守住终点并取消待执行的帧检查', async () => {
    const { page, video } = await selectOneToFour()
    await clickAction(page, '预览所选区间')
    video.currentTime = 4
    await page.get('video').trigger('timeupdate')
    expect(video.pause).toHaveBeenCalledTimes(1)
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1)
  })

  it('预览期间的跳转受范围约束，停止后可以查看完整素材', async () => {
    const { page, video } = await selectOneToFour()
    await clickAction(page, '预览所选区间')
    video.currentTime = 0.5
    await page.get('video').trigger('seeking')
    expect(video.currentTime).toBe(1)
    await clickAction(page, '停止区间预览')
    video.currentTime = 4.5
    await page.get('video').trigger('timeupdate')
    expect(video.currentTime).toBe(4.5)
    expectRange(page, '1.00', '4.00', '3.00')
  })

  it('区间预览时点击时间线终点之外会停在终点', async () => {
    const { page, video } = await selectOneToFour()
    const timeline = page.get('.timeline-body')
    vi.spyOn(timeline.element, 'getBoundingClientRect').mockReturnValue({
      left: 100, width: 500,
    } as DOMRect)
    await clickAction(page, '预览所选区间')
    await timeline.trigger('click', { clientX: 550 })
    expect(video.currentTime).toBe(4)
    expect(video.pause).toHaveBeenCalledTimes(1)
    expect(page.text()).not.toContain('停止区间预览')
  })

  it.each(['pause', 'ended'])('原生%s事件退出区间预览并清理检查', async (event) => {
    const { page } = await selectOneToFour()
    await clickAction(page, '预览所选区间')
    await page.get('video').trigger(event)
    expect(page.text()).not.toContain('停止区间预览')
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1)
  })

  it('修改范围会结束当前预览，下次使用新范围', async () => {
    const { page, video } = await selectOneToFour()
    await clickAction(page, '预览所选区间')
    await clickAction(page, '恢复完整范围')
    expect(video.pause).toHaveBeenCalledTimes(1)
    expectRange(page, '0.00', '5.00', '5.00')
    await clickAction(page, '预览所选区间')
    expect(video.currentTime).toBe(0)
  })

  it('play失败时显示可重试提示，不破坏裁剪范围', async () => {
    const { page, video } = await selectOneToFour()
    vi.mocked(video.play).mockRejectedValueOnce(new Error('播放被拒绝'))
    await clickAction(page, '预览所选区间')
    await flushPromises()
    expect(page.text()).toContain('区间预览未能开始')
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1)
    expectRange(page, '1.00', '4.00', '3.00')
    await clickAction(page, '预览所选区间')
    expect(page.text()).not.toContain('区间预览未能开始')
    expect(page.text()).toContain('停止区间预览')
  })

  it('停止后重新预览，旧play失败不能中断新预览', async () => {
    const { page, video } = await selectOneToFour()
    let rejectOldPlay!: (reason: Error) => void
    vi.mocked(video.play).mockReturnValueOnce(new Promise<void>((_, reject) => {
      rejectOldPlay = reject
    }))
    await clickAction(page, '预览所选区间')
    await clickAction(page, '停止区间预览')
    await clickAction(page, '预览所选区间')
    rejectOldPlay(new Error('旧播放已中断'))
    await flushPromises()
    expect(page.text()).toContain('停止区间预览')
    expect(page.text()).not.toContain('区间预览未能开始')
  })

  it('视频错误时退出预览', async () => {
    const { page, video } = await selectOneToFour()
    await clickAction(page, '预览所选区间')
    await page.get('video').trigger('error')
    expect(page.text()).toContain('视频加载失败')
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1)
    expect(video.pause).toHaveBeenCalledTimes(1)
  })

  it('卸载页面时暂停并取消帧检查，忽略尚未完成的play结果', async () => {
    const { page, video } = await selectOneToFour()
    let rejectPlay!: (reason: Error) => void
    vi.mocked(video.play).mockReturnValueOnce(new Promise<void>((_, reject) => {
      rejectPlay = reject
    }))
    await clickAction(page, '预览所选区间')
    page.unmount()
    wrapper = undefined
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1)
    expect(video.pause).toHaveBeenCalledTimes(1)
    rejectPlay(new Error('页面已卸载'))
    await flushPromises()
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

async function openEditor(duration = 5) {
  const page = mount(EditorPage)
  wrapper = page
  await flushPromises()

  const video = page.get('video').element as HTMLVideoElement
  // 这里代表浏览器读到的实际时长，可以与接口的duration不同。
  Object.defineProperty(video, 'duration', { configurable: true, value: duration })
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    writable: true,
    value: 0,
  })
  await page.get('video').trigger('loadedmetadata')
  return { page, video }
}

async function clickAction(page: VueWrapper, label: string) {
  const button = page.findAll('.trim-actions button').find((item) => item.text() === label)
  if (!button) throw new Error(`未找到按钮：${label}`)
  await button.trigger('click')
}

function expectRange(page: VueWrapper, start: string, end: string, duration: string) {
  const panel = page.get('.property-panel').text()
  expect(panel).toContain(`起点：${start} 秒`)
  expect(panel).toContain(`终点：${end} 秒`)
  expect(panel).toContain(`保留时长：${duration} 秒`)
}

// jsdom不提供真实的指针捕获和布局，测试中明确替代；不把它当作浏览器拖拽验收。
function prepareHandles(page: VueWrapper, width = 500) {
  vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({
    left: 100, width,
  } as DOMRect)
  const start = page.get('.trim-handle-start')
  const end = page.get('.trim-handle-end')
  for (const handle of [start, end]) {
    let capturedId: number | null = null
    Object.defineProperties(handle.element, {
      setPointerCapture: { configurable: true, value: vi.fn((id: number) => { capturedId = id }) },
      hasPointerCapture: { configurable: true, value: vi.fn((id: number) => capturedId === id) },
      releasePointerCapture: { configurable: true, value: vi.fn(() => { capturedId = null }) },
    })
  }
  return { start, end }
}

async function pointer(handle: { element: Element }, type: string, clientX: number,
  extra: Partial<PointerEvent> = {}) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, Object.fromEntries(Object.entries({
    pointerId: 1, isPrimary: true, button: 0, clientX, ...extra,
  }).map(([key, value]) => [key, { value }])))
  handle.element.dispatchEvent(event)
  await flushPromises()
}

describe('时间线手柄拖拽裁剪', () => {
  it('拖拽产生长小数后，媒体时间截短不能触发反复定位', async () => {
    const { page, video } = await openEditor(5.041667)
    const { start } = prepareHandles(page, 1168)
    let mediaTime = 0
    // 真实浏览器中可读回0.988477，而请求值为0.988477519...。
    // 与原来的普通可写数字不同，这里模拟媒体时间存储精度。
    const writeTime = vi.fn((time: number) => {
      mediaTime = Math.floor(time * 1_000_000) / 1_000_000
    })
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      get: () => mediaTime,
      set: writeTime,
    })
    await pointer(start, 'pointerdown', 9)
    await pointer(start, 'pointerup', 238)
    writeTime.mockClear()
    await clickAction(page, '预览所选区间')

    expect(video.currentTime).toBe(0.988477)
    expect(video.play).toHaveBeenCalledTimes(1)
    await page.get('video').trigger('seeking')
    await page.get('video').trigger('timeupdate')
    const calls = vi.mocked(requestAnimationFrame).mock.calls
    calls[calls.length - 1]![0](0)
    // 只在开始时跳到起点；事件和绘制帧不能再次定位而打断解码。
    expect(writeTime).toHaveBeenCalledTimes(1)
    mediaTime = 1.2
    await page.get('video').trigger('timeupdate')
    expect(page.get('.preview-time').text()).toContain('1.2 秒')
    expect(page.text()).toContain('停止区间预览')
  })

  it('拖动左右边缘更新草稿，松手提交，后续预览使用新范围', async () => {
    const { page, video } = await openEditor()
    const { start, end } = prepareHandles(page)
    await pointer(start, 'pointerdown', 96)
    expect((start.element as HTMLElement).setPointerCapture).toHaveBeenCalledWith(1)
    expect(video.pause).toHaveBeenCalled()
    expect(page.get('video').attributes('controls')).toBeUndefined()
    await pointer(start, 'pointermove', 196)
    expectRange(page, '1.00', '5.00', '4.00')
    expect(page.text()).toContain('松手确认')
    expect(video.currentTime).toBe(1)
    await pointer(start, 'pointerup', 196)
    expect(page.text()).not.toContain('松手确认')
    expect((start.element as HTMLElement).releasePointerCapture).toHaveBeenCalledWith(1)
    await pointer(start, 'lostpointercapture', 196)
    expectRange(page, '1.00', '5.00', '4.00')

    await pointer(end, 'pointerdown', 606)
    await pointer(end, 'pointermove', 506)
    expectRange(page, '1.00', '4.00', '3.00')
    await pointer(end, 'pointerup', 506)
    expect(page.get('.video-clip').attributes('style')).toContain('margin-left: 20%')
    expect(page.get('.video-clip').attributes('style')).toContain('width: 60%')
    await clickAction(page, '预览所选区间')
    expect(video.currentTime).toBe(1)
    video.currentTime = 4
    await page.get('video').trigger('timeupdate')
    expect(page.text()).not.toContain('停止区间预览')
    expect(getVideoTask).toHaveBeenCalledTimes(1)
  })

  it('move不累加偏移，松手时采用最后位置', async () => {
    const { page } = await openEditor()
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointermove', 150)
    await pointer(start, 'pointermove', 200)
    expectRange(page, '1.00', '5.00', '4.00')
    await pointer(start, 'pointerup', 250)
    expectRange(page, '1.50', '5.00', '3.50')
  })

  it('同样位移在不同时间线宽度下换算正确', async () => {
    const { page } = await openEditor()
    const { start } = prepareHandles(page, 1000)
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointerup', 200)
    expectRange(page, '0.50', '5.00', '4.50')
  })

  it('拖出素材边界时限制在原片范围内', async () => {
    const { page } = await selectOneToFour()
    const { start, end } = prepareHandles(page)
    await pointer(start, 'pointerdown', 200)
    await pointer(start, 'pointermove', -1000)
    await pointer(start, 'pointerup', -1000)
    expectRange(page, '0.00', '4.00', '4.00')
    await pointer(end, 'pointerdown', 500)
    await pointer(end, 'pointerup', 2000)
    expectRange(page, '0.00', '5.00', '5.00')
    expect(page.find('.trim-error').exists()).toBe(false)
  })

  it.each(['start', 'end'] as const)('拖动%s不能越过另一端，至少保留0.1秒', async (edge) => {
    const { page } = await selectOneToFour()
    const handles = prepareHandles(page)
    await pointer(handles[edge], 'pointerdown', 200)
    const target = edge === 'start' ? 2000 : -1000
    await pointer(handles[edge], 'pointerup', target)
    if (edge === 'start') expectRange(page, '3.90', '4.00', '0.10')
    else expectRange(page, '1.00', '1.10', '0.10')
    expect(page.find('.trim-error').exists()).toBe(false)
  })

  it('极短原片仍可完整保留', async () => {
    const { page } = await openEditor(0.05)
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointerup', 400)
    expectRange(page, '0.00', '0.05', '0.05')
    expect(page.find('.trim-error').exists()).toBe(false)
  })

  it.each(['pointercancel', 'lostpointercapture', 'Escape', 'blur', 'resize'])(
    '%s取消草稿并恢复拖动前的位置与范围', async (reason) => {
      const { page, video } = await selectOneToFour()
      video.currentTime = 2.5
      const { start } = prepareHandles(page)
      await pointer(start, 'pointerdown', 200)
      await pointer(start, 'pointermove', 300)
      expectRange(page, '2.00', '4.00', '2.00')
      if (reason === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      else if (reason === 'blur' || reason === 'resize') window.dispatchEvent(new Event(reason))
      else await pointer(start, reason, 300)
      await flushPromises()
      expectRange(page, '1.00', '4.00', '3.00')
      expect(video.currentTime).toBe(2.5)
      expect(page.text()).not.toContain('松手确认')
      await pointer(start, 'pointerup', 300)
      expectRange(page, '1.00', '4.00', '3.00')
    },
  )

  it('忽略其他指针，且拖动期间禁用范围按钮和区间预览', async () => {
    const { page, video } = await openEditor()
    const { start, end } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    await pointer(end, 'pointerdown', 600, { pointerId: 2 })
    await pointer(start, 'pointermove', 300, { pointerId: 2 })
    await pointer(start, 'pointerup', 300, { pointerId: 2 })
    await pointer(start, 'pointercancel', 300, { pointerId: 2 })
    expectRange(page, '0.00', '5.00', '5.00')
    expect(page.text()).toContain('松手确认')
    expect(page.findAll('.trim-actions button').every((button) => button.attributes('disabled') !== undefined)).toBe(true)
    await clickAction(page, '预览所选区间')
    expect(video.play).not.toHaveBeenCalled()
    await pointer(start, 'pointerup', 200)
    expectRange(page, '1.00', '5.00', '4.00')
  })

  it.each([{ button: 2 }, { isPrimary: false }])('忽略非主指针或非左键 %o', async (extra) => {
    const { page } = await openEditor()
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100, extra)
    expect((start.element as HTMLElement).setPointerCapture).not.toHaveBeenCalled()
    expect(page.text()).not.toContain('松手确认')
  })

  it('无有效宽度时不能开始拖动', async () => {
    const { page } = await openEditor()
    const { start } = prepareHandles(page, 0)
    await pointer(start, 'pointerdown', 100)
    expect(page.text()).not.toContain('松手确认')
  })

  it('开始拖动会停止正在进行的区间预览', async () => {
    const { page } = await selectOneToFour()
    const { start } = prepareHandles(page)
    await clickAction(page, '预览所选区间')
    await pointer(start, 'pointerdown', 200)
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1)
    expect(page.text()).not.toContain('停止区间预览')
  })

  it('手柄点击和松手补发的click不会误触定位，下一次正常点击仍可定位', async () => {
    const { page, video } = await openEditor()
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointerup', 200)
    await start.trigger('click', { clientX: 300 })
    expect(video.currentTime).toBe(1)
    const timeline = page.get('.timeline-body')
    await timeline.trigger('click', { clientX: 300 })
    expect(video.currentTime).toBe(1)
    await pointer(timeline, 'pointerdown', 400)
    await timeline.trigger('click', { clientX: 400 })
    expect(video.currentTime).toBe(3)
  })

  it('捕获失败时提示重试，不留下拖动状态', async () => {
    const { page } = await openEditor()
    const { start } = prepareHandles(page)
    vi.mocked((start.element as HTMLElement).setPointerCapture).mockImplementationOnce(() => {
      throw new Error('指针已结束')
    })
    await pointer(start, 'pointerdown', 100)
    expect(page.text()).toContain('未能开始拖动')
    expect(page.text()).not.toContain('松手确认')
    await pointer(start, 'pointerdown', 100)
    expect(page.text()).not.toContain('未能开始拖动')
  })

  it.each(['error', 'unmount'])('%s时释放捕获和窗口监听', async (reason) => {
    const { page } = await openEditor()
    const { start } = prepareHandles(page)
    const removeListener = vi.spyOn(window, 'removeEventListener')
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointermove', 200)
    if (reason === 'error') await page.get('video').trigger('error')
    else { page.unmount(); wrapper = undefined }
    expect((start.element as HTMLElement).releasePointerCapture).toHaveBeenCalledWith(1)
    for (const type of ['keydown', 'blur', 'resize']) {
      expect(removeListener).toHaveBeenCalledWith(type, expect.any(Function))
    }
  })
})

function trimReply(snapshot: EditorSnapshot, start = 1, end = 4): TrimAgentReply {
  return {
    snapshot, message: '建议保留1到4秒，确认后才会应用。',
    proposal: { range: { start, end }, call: { id: 'call-trim-1', type: 'function',
      function: { name: 'trim_video', arguments: JSON.stringify({ start, end, message: '建议保留1到4秒' }) } } },
  }
}
async function askTrim(page: VueWrapper) {
  await page.get('#trim-instruction').setValue('保留第1到第4秒，不要重新生成')
  await page.get('.agent-trim-form').trigger('submit')
  await flushPromises()
}
async function agentAction(page: VueWrapper, label: string) {
  const button = page.findAll('.agent-trim-actions button').find(item => item.text() === label)
  if (!button) throw new Error(`未找到Agent按钮：${label}`)
  await button.trigger('click')
  await flushPromises()
}
function actionButton(page: VueWrapper, label: string) {
  return page.findAll('.trim-actions button').find(item => item.text() === label)!
}

describe('Agent建议、确认与人工编辑共用历史', () => {
  beforeEach(() => {
    vi.mocked(requestTrimProposal).mockImplementation(async input => trimReply(input.snapshot))
  })

  it('建议和预览不改正式范围，预览按建议终点停止，不增加撤销记录', async () => {
    const { page, video } = await openEditor()
    await askTrim(page)
    expectRange(page, '0.00', '5.00', '5.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(summarizeTrimResult).not.toHaveBeenCalled()
    await agentAction(page, '预览建议区间')
    expect(video.currentTime).toBe(1)
    expectRange(page, '0.00', '5.00', '5.00')
    video.currentTime = 4.2
    await page.get('video').trigger('timeupdate')
    expect(video.currentTime).toBe(4)
    expect(page.text()).not.toContain('正在预览 AI 建议区间')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })

  it('确认才应用；一次应用一次撤销，重做不再请求模型，原文件不变', async () => {
    const { page } = await openEditor()
    await askTrim(page)
    await agentAction(page, '应用建议')
    expectRange(page, '1.00', '4.00', '3.00')
    expect(summarizeTrimResult).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      result: { status: 'applied', range: { start: 1, end: 4 }, revision: 2 },
      call: expect.objectContaining({ id: 'call-trim-1' }),
    }), expect.any(AbortSignal))
    expect(page.find('.agent-trim-actions').exists()).toBe(false)
    await clickAction(page, '撤销编辑')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(page.text()).toContain('可能已撤销')
    await clickAction(page, '重做编辑')
    expectRange(page, '1.00', '4.00', '3.00')
    expect(requestTrimProposal).toHaveBeenCalledTimes(1)
    expect(summarizeTrimResult).toHaveBeenCalledTimes(1)
    expect(getVideoTask).toHaveBeenCalledTimes(1)
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
  })

  it('等待建议期间手动修改又撤销，即使范围相同，旧建议仍因版本变化而过期', async () => {
    let finish!: (value: TrimAgentReply) => void
    let snapshot!: EditorSnapshot
    vi.mocked(requestTrimProposal).mockImplementation(input => {
      snapshot = input.snapshot
      return new Promise(resolve => { finish = resolve })
    })
    const { page, video } = await openEditor()
    await askTrim(page)
    video.currentTime = 0.5
    await clickAction(page, '将当前位置设为起点')
    await clickAction(page, '撤销编辑')
    finish(trimReply(snapshot))
    await flushPromises()
    expectRange(page, '0.00', '5.00', '5.00')
    expect(page.text()).toContain('旧建议已过期')
    await agentAction(page, '应用建议')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(summarizeTrimResult).not.toHaveBeenCalled()
  })

  it('建议返回后手动编辑也使它过期；放弃建议不改变范围和历史', async () => {
    const { page, video } = await openEditor()
    await askTrim(page)
    video.currentTime = 2
    await clickAction(page, '将当前位置设为起点')
    expect(page.text()).toContain('旧建议已过期')
    await agentAction(page, '放弃建议')
    expectRange(page, '2.00', '5.00', '3.00')
    await clickAction(page, '撤销编辑')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })

  it('建议无变化时不产生空历史，结果明确为unchanged', async () => {
    vi.mocked(requestTrimProposal).mockImplementation(async input => trimReply(input.snapshot, 0, 5))
    const { page } = await openEditor()
    await askTrim(page)
    await agentAction(page, '应用建议')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(summarizeTrimResult).toHaveBeenCalledWith(expect.objectContaining({
      result: { status: 'unchanged', range: { start: 0, end: 5 }, revision: 1 },
    }), expect.any(AbortSignal))
  })

  it('模型只澄清时没有应用入口；请求失败保留用户输入', async () => {
    vi.mocked(requestTrimProposal).mockImplementationOnce(async input => ({
      snapshot: input.snapshot, message: '请指定保留哪个时间段', proposal: null,
    })).mockRejectedValueOnce(new Error('文本模型暂不可用'))
    const { page } = await openEditor()
    await askTrim(page)
    expect(page.text()).toContain('请指定保留哪个时间段')
    expect(page.find('.agent-trim-actions').exists()).toBe(false)
    await askTrim(page)
    expect(page.text()).toContain('文本模型暂不可用')
    expect((page.get('#trim-instruction').element as HTMLTextAreaElement).value).toContain('保留第1到第4秒')
    expectRange(page, '0.00', '5.00', '5.00')
  })

  it('越界建议不显示可执行入口，也不改变范围', async () => {
    vi.mocked(requestTrimProposal).mockImplementation(async input => trimReply(input.snapshot, 1, 6))
    const { page } = await openEditor()
    await askTrim(page)
    expect(page.text()).toContain('区间无效')
    expect(page.find('.agent-trim-actions').exists()).toBe(false)
    expectRange(page, '0.00', '5.00', '5.00')
  })

  it('应用结果总结失败不回滚裁剪，仍可撤销，不自动重试模型', async () => {
    vi.mocked(summarizeTrimResult).mockRejectedValueOnce(new Error('总结超时'))
    const { page } = await openEditor()
    await askTrim(page)
    await agentAction(page, '应用建议')
    expect(page.text()).toContain('裁剪已应用，仍可撤销')
    expectRange(page, '1.00', '4.00', '3.00')
    await clickAction(page, '撤销编辑')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(summarizeTrimResult).toHaveBeenCalledTimes(1)
  })

  it('结果总结未返回时，重复应用不会重复记录；晚到说明不覆盖后续人工修改', async () => {
    let finish!: (text: string) => void
    vi.mocked(summarizeTrimResult).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const { page, video } = await openEditor()
    await askTrim(page)
    const applyButton = page.findAll('.agent-trim-actions button').find(button => button.text() === '应用建议')!
    await agentAction(page, '应用建议')
    // 即使复用已移除按钮的旧事件处理器，执行函数也会拒绝再次应用。
    await applyButton.trigger('click')
    expect(page.find('.agent-trim-actions').exists()).toBe(false)
    video.currentTime = 2
    await clickAction(page, '将当前位置设为起点')
    finish('那次应用保留了1到4秒')
    await flushPromises()
    expectRange(page, '2.00', '4.00', '2.00')
    expect(page.text()).toContain('只记录那次应用的结果')
    expect(summarizeTrimResult).toHaveBeenCalledTimes(1)
    await clickAction(page, '撤销编辑')
    expectRange(page, '1.00', '4.00', '3.00')
    await clickAction(page, '撤销编辑')
    expectRange(page, '0.00', '5.00', '5.00')
  })

  it('拖动期间不能应用建议；取消手势不使建议过期', async () => {
    const { page } = await openEditor()
    await askTrim(page)
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointermove', 150)
    await agentAction(page, '应用建议')
    expect(summarizeTrimResult).not.toHaveBeenCalled()
    await pointer(start, 'pointercancel', 150)
    expect(page.text()).not.toContain('旧建议已过期')
    await agentAction(page, '应用建议')
    expectRange(page, '1.00', '4.00', '3.00')
  })

  it('媒体错误后忽略晚到建议，不能隐式应用', async () => {
    let finish!: (value: TrimAgentReply) => void
    let snapshot!: EditorSnapshot
    let signal!: AbortSignal
    vi.mocked(requestTrimProposal).mockImplementation((input, currentSignal) => {
      snapshot = input.snapshot; signal = currentSignal
      return new Promise(resolve => { finish = resolve })
    })
    const { page } = await openEditor()
    await askTrim(page)
    await page.get('video').trigger('error')
    expect(signal.aborted).toBe(true)
    finish(trimReply(snapshot))
    await flushPromises()
    expect(page.find('.agent-trim-proposal').exists()).toBe(false)
    expect(summarizeTrimResult).not.toHaveBeenCalled()
    page.unmount(); wrapper = undefined
  })

  it('卸载页面后中止接收，晚到结果不会调用执行反馈', async () => {
    let finish!: (value: TrimAgentReply) => void
    let snapshot!: EditorSnapshot
    let signal!: AbortSignal
    vi.mocked(requestTrimProposal).mockImplementation((input, currentSignal) => {
      snapshot = input.snapshot; signal = currentSignal
      return new Promise(resolve => { finish = resolve })
    })
    const { page } = await openEditor()
    await askTrim(page)
    page.unmount(); wrapper = undefined
    expect(signal.aborted).toBe(true)
    finish(trimReply(snapshot))
    await flushPromises()
    expect(summarizeTrimResult).not.toHaveBeenCalled()
  })

  it('同一页面切换素材后取消旧建议，晚到响应不进入新素材', async () => {
    let finish!: (value: TrimAgentReply) => void
    let snapshot!: EditorSnapshot
    let signal!: AbortSignal
    vi.mocked(requestTrimProposal).mockImplementation((input, currentSignal) => {
      snapshot = input.snapshot; signal = currentSignal
      return new Promise(resolve => { finish = resolve })
    })
    const { page } = await openEditor()
    await askTrim(page)
    vi.mocked(getVideoTask).mockResolvedValueOnce({
      taskId: 'task-2', status: 'succeeded', assetId: 'asset-2', duration: 5, videoUrl: null, errorMessage: null,
    })
    routeState.current!.params.taskId = 'task-2'
    await flushPromises()
    expect(signal.aborted).toBe(true)
    finish(trimReply(snapshot))
    await flushPromises()
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-2/file')
    expect(page.find('.agent-trim-proposal').exists()).toBe(false)
    expect(summarizeTrimResult).not.toHaveBeenCalled()
  })

  it('请求新建议时清理旧总结，旧总结晚到不能清空或覆盖新回复', async () => {
    let finish!: (text: string) => void
    vi.mocked(summarizeTrimResult).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const { page } = await openEditor()
    await askTrim(page)
    await agentAction(page, '应用建议')
    await askTrim(page)
    expect(page.find('.agent-trim-actions').exists()).toBe(true)
    finish('旧总结不能进入新建议')
    await flushPromises()
    expect(page.text()).not.toContain('旧总结不能进入新建议')
    expect(page.find('.agent-trim-actions').exists()).toBe(true)
  })
})

describe('人工裁剪的撤销与重做专项', () => {
  it('连续撤销/重做保持顺序，恢复操作不生成新历史', async () => {
    const { page } = await selectOneToFour()
    await clickAction(page, '撤销编辑')
    expectRange(page, '1.00', '5.00', '4.00')
    await clickAction(page, '撤销编辑')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑')
    await clickAction(page, '重做编辑')
    expectRange(page, '1.00', '4.00', '3.00')
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeDefined()
  })

  it('撤销后新修改清空旧重做分支；无变化和非法范围不清空', async () => {
    const { page, video } = await selectOneToFour()
    await clickAction(page, '撤销编辑')
    video.currentTime = 1
    await clickAction(page, '将当前位置设为起点')
    video.currentTime = 0.5
    await clickAction(page, '将当前位置设为终点')
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
    video.currentTime = 3
    await clickAction(page, '将当前位置设为终点')
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeDefined()
    expectRange(page, '1.00', '3.00', '2.00')
  })

  it('一次手势只有一次历史，move/取消不记录；重新加载元数据清空历史', async () => {
    const { page } = await openEditor()
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointermove', 150)
    await pointer(start, 'pointermove', 200)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await pointer(start, 'pointerup', 200)
    await clickAction(page, '撤销编辑')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointermove', 180)
    await pointer(start, 'pointercancel', 180)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑')
    await page.get('video').trigger('loadedmetadata')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeDefined()
  })
})

// 检查用户可见的列表，不依赖组件内部的ref或手动暴露编辑状态。
function clipLabels(page: VueWrapper) {
  return page.findAll('.clip-item').map(item => item.text().replace(/\s/g, ''))
}

describe('片段分割、选择与建议目标隔离', () => {
  it('一次分割一次历史，选择不增加历史，重做不重新生成片段ID或请求媒体', async () => {
    const uuid = vi.spyOn(crypto, 'randomUUID')
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    expect(clipLabels(page)).toEqual(['片段1：0.00～2.00秒', '片段2：2.00～5.00秒'])
    expectRange(page, '0.00', '2.00', '2.00')
    expect(uuid).toHaveBeenCalledTimes(2)

    await page.findAll('.clip-item')[1]!.trigger('click')
    expectRange(page, '2.00', '5.00', '3.00')
    expect(video.currentTime).toBe(2)
    expect(page.findAll('.clip-item')[1]!.classes()).toContain('is-selected')
    await clickAction(page, '预览所选区间')
    expect(video.currentTime).toBe(2)
    video.currentTime = 5.1
    await page.get('video').trigger('timeupdate')
    expect(video.currentTime).toBe(5)
    expect(page.text()).not.toContain('停止区间预览')

    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)).toEqual(['片段1：0.00～5.00秒'])
    expectRange(page, '0.00', '5.00', '5.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑')
    expect(clipLabels(page)).toEqual(['片段1：0.00～2.00秒', '片段2：2.00～5.00秒'])
    expectRange(page, '0.00', '2.00', '2.00')
    expect(uuid).toHaveBeenCalledTimes(2)
    expect(getVideoTask).toHaveBeenCalledTimes(1)
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
    expect(requestTrimProposal).not.toHaveBeenCalled()
    expect(summarizeTrimResult).not.toHaveBeenCalled()
  })

  it('分割已裁剪范围使用原素材绝对时间，撤销先恢复裁剪范围而非完整素材', async () => {
    const { page, video } = await selectOneToFour()
    video.currentTime = 2
    await clickAction(page, '分割')
    expect(clipLabels(page)).toEqual(['片段1：1.00～2.00秒', '片段2：2.00～4.00秒'])
    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)).toEqual(['片段1：1.00～4.00秒'])
    expectRange(page, '1.00', '4.00', '3.00')
  })

  it.each([0, 5, -1, 6, 0.05, 4.95, NaN, Infinity])(
    '非法或过短分割位置%s不改变列表或新增历史', async time => {
      const { page, video } = await openEditor()
      video.currentTime = time
      await clickAction(page, '分割')
      expect(clipLabels(page)).toEqual(['片段1：0.00～5.00秒'])
      expectRange(page, '0.00', '5.00', '5.00')
      expect(page.get('.trim-error').text()).toContain('请将播放头移到选中片段内部')
      expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    },
  )

  it('选中范围外的分割不清空重做分支', async () => {
    const { page, video } = await selectOneToFour()
    video.currentTime = 2
    await clickAction(page, '分割')
    await clickAction(page, '撤销编辑')
    video.currentTime = 0.5
    await clickAction(page, '分割')
    expect(clipLabels(page)).toEqual(['片段1：1.00～4.00秒'])
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
    await clickAction(page, '重做编辑')
    expect(clipLabels(page)).toEqual(['片段1：1.00～2.00秒', '片段2：2.00～4.00秒'])
  })

  it('裁剪右片段不修改左片段，历史能依次恢复裁剪和分割', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    await page.findAll('.clip-item')[1]!.trigger('click')
    video.currentTime = 3
    await clickAction(page, '将当前位置设为起点')
    video.currentTime = 4
    await clickAction(page, '将当前位置设为终点')
    expect(clipLabels(page)).toEqual(['片段1：0.00～2.00秒', '片段2：3.00～4.00秒'])
    await clickAction(page, '撤销编辑')
    expectRange(page, '3.00', '5.00', '2.00')
    await clickAction(page, '撤销编辑')
    expectRange(page, '2.00', '5.00', '3.00')
    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)).toEqual(['片段1：0.00～5.00秒'])
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })

  it('拖拽期间禁用分割和片段选择，取消草稿不修改片段列表', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointermove', 150)
    expect(actionButton(page, '分割').attributes('disabled')).toBeDefined()
    expect(page.findAll('.clip-item').every(item => item.attributes('disabled') !== undefined)).toBe(true)
    await pointer(start, 'pointercancel', 150)
    expect(clipLabels(page)).toEqual(['片段1：0.00～2.00秒', '片段2：2.00～5.00秒'])
  })

  it('切换片段中止接收旧建议，忽略即使网络替身仍返回的迟到响应', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    let finish!: (value: TrimAgentReply) => void
    let snapshot!: EditorSnapshot
    let signal!: AbortSignal
    vi.mocked(requestTrimProposal).mockImplementationOnce((input, currentSignal) => {
      snapshot = input.snapshot
      signal = currentSignal
      return new Promise(resolve => { finish = resolve })
    })
    await askTrim(page)
    await page.findAll('.clip-item')[1]!.trigger('click')
    expect(signal.aborted).toBe(true)
    finish(trimReply(snapshot, 0.5, 1.5))
    await flushPromises()
    expectRange(page, '2.00', '5.00', '3.00')
    expect(page.find('.agent-trim-proposal').exists()).toBe(false)
    expect(page.find('.agent-trim-message').exists()).toBe(false)
    expect(summarizeTrimResult).not.toHaveBeenCalled()
  })

  it('切换片段清除已返回建议，旧按钮回调也不能应用到新片段', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    vi.mocked(requestTrimProposal).mockImplementationOnce(async input => trimReply(input.snapshot, 0.5, 1.5))
    await askTrim(page)
    const oldApply = page.findAll('.agent-trim-actions button').find(item => item.text() === '应用建议')!
    await page.findAll('.clip-item')[1]!.trigger('click')
    await oldApply.trigger('click')
    expectRange(page, '2.00', '5.00', '3.00')
    expect(clipLabels(page)).toEqual(['片段1：0.00～2.00秒', '片段2：2.00～5.00秒'])
    expect(summarizeTrimResult).not.toHaveBeenCalled()
  })

  it.each([false, true])('撤销分割移除请求目标后，不展示迟到回复（含工具：%s）', async hasTool => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    await page.findAll('.clip-item')[1]!.trigger('click')
    let finish!: (value: TrimAgentReply) => void
    let snapshot!: EditorSnapshot
    let signal!: AbortSignal
    vi.mocked(requestTrimProposal).mockImplementationOnce((input, currentSignal) => {
      snapshot = input.snapshot
      signal = currentSignal
      return new Promise(resolve => { finish = resolve })
    })
    await askTrim(page)
    await clickAction(page, '撤销编辑')
    // 撤销不是selectClip，不会自动取消请求；必须由返回后的目标检查挡住。
    expect(signal.aborted).toBe(false)
    const reply = trimReply(snapshot, 2.5, 4)
    finish({ ...reply, message: '旧右片段的迟到回复', proposal: hasTool ? reply.proposal : null })
    await flushPromises()
    expect(page.text()).not.toContain('旧右片段的迟到回复')
    expect(page.find('.agent-trim-proposal').exists()).toBe(false)
    expect(page.text()).not.toContain('正在整理建议')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(summarizeTrimResult).not.toHaveBeenCalled()
  })

  it('撤销移除请求目标后，迟到的请求错误也不进入新片段', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    await page.findAll('.clip-item')[1]!.trigger('click')
    let reject!: (reason: Error) => void
    vi.mocked(requestTrimProposal).mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
    await askTrim(page)
    await clickAction(page, '撤销编辑')
    reject(new Error('旧右片段请求失败'))
    await flushPromises()
    expect(page.text()).not.toContain('旧右片段请求失败')
    expectRange(page, '0.00', '5.00', '5.00')
  })
})

describe('编辑器裁剪范围选择', () => {
  it('媒体尚未就绪时不提供裁剪按钮', async () => {
    wrapper = mount(EditorPage)
    await flushPromises()
    expect(wrapper.find('.trim-actions').exists()).toBe(false)
    expect(wrapper.get('.property-panel').text()).toContain('视频就绪后')
  })

  it('使用保存资产与真实媒体时长初始化完整范围', async () => {
    const { page } = await openEditor(6)
    expect(getVideoTask).toHaveBeenCalledWith('task-1')
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
    expectRange(page, '0.00', '6.00', '6.00')
    expect(page.get('.video-clip').attributes('style')).toContain('width: 100%')
  })

  it('设置起终点后暂停视频，并正确更新片段位置和宽度', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 1
    await clickAction(page, '将当前位置设为起点')
    video.currentTime = 4
    await clickAction(page, '将当前位置设为终点')

    expectRange(page, '1.00', '4.00', '3.00')
    expect(video.pause).toHaveBeenCalledTimes(2)
    const style = page.get('.video-clip').attributes('style')
    expect(style).toContain('margin-left: 20%')
    expect(style).toContain('width: 60%')
    expect(video.duration).toBe(5)
    expect(getVideoTask).toHaveBeenCalledTimes(1)
  })

  it('终点不晚于起点时提示错误并保留原范围', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '将当前位置设为起点')
    video.currentTime = 1
    await clickAction(page, '将当前位置设为终点')
    expect(page.get('.trim-error').text()).toBe('起点必须早于终点')
    expectRange(page, '2.00', '5.00', '3.00')
  })

  it('起点等于终点时拒绝零长度片段', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 5
    await clickAction(page, '将当前位置设为起点')
    expect(page.get('.trim-error').text()).toBe('起点必须早于终点')
    expectRange(page, '0.00', '5.00', '5.00')
  })

  it.each([
    ['将当前位置设为起点', -1],
    ['将当前位置设为终点', 6],
  ])('拒绝超出原视频的范围：%s %s', async (label, time) => {
    const { page, video } = await openEditor()
    video.currentTime = time
    await clickAction(page, label)
    expect(page.get('.trim-error').text()).toBe('裁剪范围不能超出原视频')
    expectRange(page, '0.00', '5.00', '5.00')
  })

  it.each([NaN, Infinity])('拒绝非有限时间：%s', async (time) => {
    const { page, video } = await openEditor()
    video.currentTime = time
    await clickAction(page, '将当前位置设为终点')
    expect(page.get('.trim-error').text()).toBe('裁剪时间无效')
    expectRange(page, '0.00', '5.00', '5.00')
  })

  it('拒绝不足0.1秒的片段，但允许有浮点误差的恰好0.1秒', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 4
    await clickAction(page, '将当前位置设为起点')
    video.currentTime = 4.05
    await clickAction(page, '将当前位置设为终点')
    expect(page.get('.trim-error').text()).toContain('不能少于 0.1 秒')
    expectRange(page, '4.00', '5.00', '1.00')

    video.currentTime = 4.1
    await clickAction(page, '将当前位置设为终点')
    expect(page.find('.trim-error').exists()).toBe(false)
    expectRange(page, '4.00', '4.10', '0.10')
  })

  it('恢复完整范围同时清除错误，不重新请求任务', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '将当前位置设为起点')
    video.currentTime = 1
    await clickAction(page, '将当前位置设为终点')
    await clickAction(page, '恢复完整范围')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(page.find('.trim-error').exists()).toBe(false)
    expect(page.get('.video-clip').attributes('style')).toContain('width: 100%')
    expect(getVideoTask).toHaveBeenCalledTimes(1)
  })

  it('允许不足0.1秒的原片完整保留', async () => {
    const { page } = await openEditor(0.05)
    await clickAction(page, '恢复完整范围')
    expectRange(page, '0.00', '0.05', '0.05')
    expect(page.find('.trim-error').exists()).toBe(false)
  })
})

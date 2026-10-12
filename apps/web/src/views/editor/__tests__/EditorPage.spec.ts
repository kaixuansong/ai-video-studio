import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { getVideoTask } from '@/shared/api/videoTasks'
import EditorPage from '../EditorPage.vue'

// 只在自动化测试中替代网络与路由，不调用真实付费服务。
vi.mock('@/shared/api/videoTasks', () => ({ getVideoTask: vi.fn() }))
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { taskId: 'task-1' } }),
  useRouter: () => ({ push: vi.fn() }),
}))

let wrapper: VueWrapper | undefined

beforeEach(() => {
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

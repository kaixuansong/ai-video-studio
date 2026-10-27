import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, reactive } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { constrainPanels, useEditorLayout } from '../useEditorLayout'
import PreviewViewport from '../PreviewViewport.vue'

let page: VueWrapper | undefined
beforeEach(() => {
  vi.stubGlobal('innerWidth', 1440)
  vi.stubGlobal('innerHeight', 900)
})
afterEach(() => {
  page?.unmount()
  page = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('四区布局几何约束', () => {
  // jsdom不计算容器单位。这里只检查比例传递，实际尺寸交给真实浏览器检查。
  it.each([16 / 9, 9 / 16])('视频比例%s直接交给CSS', (ratio) => {
    page = mount(PreviewViewport, { props: { ratio }, slots: { default: '<video></video>' } })
    expect(page.get('.preview-viewport').attributes('style')).toContain(`--video-ratio: ${ratio}`)
    expect(page.get('.preview-frame').find('video').exists()).toBe(true)
  })
  it('切换比例不重建播放器节点', async () => {
    page = mount(PreviewViewport, {
      props: { ratio: 16 / 9 },
      slots: { default: '<video></video>' },
    })
    const video = page.get('video').element
    await page.setProps({ ratio: 9 / 16 })
    expect(page.get('video').element).toBe(video)
    expect(page.get('.preview-viewport').attributes('style')).toContain('--video-ratio: 0.5625')
  })
  it('侧栏和时间线有最小尺寸，也不能挤没播放器', () => {
    const size = constrainPanels({ left: 9999, right: 9999, bottom: 9999 }, 1280, 800)
    expect(1280 - 36 - size.left - size.right).toBeGreaterThanOrEqual(360)
    expect(800 - 60 - size.bottom - 6).toBeGreaterThanOrEqual(260)
    expect(constrainPanels({ left: -1, right: -1, bottom: -1 }, 1440, 900)).toEqual({
      left: 240,
      right: 260,
      bottom: 190,
    })
  })
})

function openLayout(canStart = true) {
  page = mount(
    defineComponent({
      setup() {
        const layout = reactive(useEditorLayout(() => canStart))
        return { layout }
      },
      template: `<div><button v-for="edge in ['left','right','bottom']" :class="edge" @pointerdown="layout.start($event,edge)" @dblclick="layout.reset(edge)"></button><output>{{ layout.sizes }}</output><span>{{ layout.isResizing }}</span></div>`,
    }),
  )
  // 捕获是目标浏览器的正常API；测试替身放在测试里，不给生产代码加兼容分支。
  for (const handle of page.findAll('button')) {
    let captured: number | null = null
    Object.defineProperties(handle.element, {
      setPointerCapture: {
        value: (id: number) => {
          captured = id
        },
      },
      hasPointerCapture: { value: (id: number) => captured === id },
      releasePointerCapture: {
        value: () => {
          captured = null
        },
      },
    })
  }
  return page
}
function sizes() {
  return JSON.parse(page!.get('output').text()) as { left: number; right: number; bottom: number }
}
async function pointer(
  target: Element | Window,
  type: string,
  x: number,
  y = 0,
  id = 1,
  primary = true,
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
  })
  Object.defineProperties(event, { pointerId: { value: id }, isPrimary: { value: primary } })
  target.dispatchEvent(event)
  await Promise.resolve()
}
describe('分隔条Pointer会话', () => {
  it.each(['left', 'right', 'bottom'] as const)(
    '%s拖动只改变对应区域，松手后不继续跟随',
    async (edge) => {
      const wrapper = openLayout()
      await pointer(wrapper.get(`.${edge}`).element, 'pointerdown', 100, 100)
      await pointer(window, 'pointermove', 140, 140)
      const expected = {
        left: 300,
        right: 300,
        bottom: 290,
        [edge]: edge === 'left' ? 340 : edge === 'right' ? 260 : 250,
      }
      expect(sizes()).toEqual(expected)
      await pointer(window, 'pointerup', 140, 140)
      expect(wrapper.get('span').text()).toBe('false')
      await pointer(window, 'pointermove', 180, 180)
      expect(sizes()).toEqual(expected)
    },
  )
  it('其他指针不能结束会话；Esc取消并恢复拖动前布局', async () => {
    const wrapper = openLayout()
    await pointer(wrapper.get('.left').element, 'pointerdown', 100)
    await pointer(window, 'pointermove', 150)
    await pointer(window, 'pointerup', 0, 0, 2)
    expect(wrapper.get('span').text()).toBe('true')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await Promise.resolve()
    expect(sizes().left).toBe(300)
    expect(wrapper.get('span').text()).toBe('false')
  })
  it.each(['pointercancel', 'lostpointercapture', 'blur'])(
    '%s取消，不把中间尺寸提交为结果',
    async (type) => {
      const wrapper = openLayout()
      const handle = wrapper.get('.left').element
      await pointer(handle, 'pointerdown', 100)
      await pointer(window, 'pointermove', 150)
      if (type === 'blur') {
        window.dispatchEvent(new Event(type))
        await Promise.resolve()
      } else await pointer(type === 'lostpointercapture' ? handle : window, type, 150)
      expect(sizes().left).toBe(300)
    },
  )
  it('编辑互斥或非主指针时不开始拖动', async () => {
    const wrapper = openLayout(false)
    await pointer(wrapper.get('.left').element, 'pointerdown', 100)
    await pointer(window, 'pointermove', 160)
    expect(sizes().left).toBe(300)
    expect(wrapper.get('span').text()).toBe('false')
  })
  it('非主指针即使没有其他编辑，也不能抢占分隔条', async () => {
    const wrapper = openLayout()
    await pointer(wrapper.get('.left').element, 'pointerdown', 100, 0, 1, false)
    await pointer(window, 'pointermove', 160)
    expect(sizes().left).toBe(300)
    expect(wrapper.get('span').text()).toBe('false')
  })
  it('窗口缩小时取消旧拖动，并按新尺寸约束面板', async () => {
    const wrapper = openLayout()
    await pointer(wrapper.get('.left').element, 'pointerdown', 100)
    await pointer(window, 'pointermove', 180)
    vi.stubGlobal('innerWidth', 1280)
    vi.stubGlobal('innerHeight', 620)
    window.dispatchEvent(new Event('resize'))
    await Promise.resolve()
    expect(wrapper.get('span').text()).toBe('false')
    expect(sizes().left).toBe(300)
    expect(sizes().bottom).toBe(282)
    await pointer(window, 'pointermove', 300)
    expect(sizes().left).toBe(300)
  })
  it('双击只恢复对应区域；卸载后清理窗口监听', async () => {
    const wrapper = openLayout()
    await pointer(wrapper.get('.left').element, 'pointerdown', 100)
    await pointer(window, 'pointerup', 150)
    expect(sizes().left).toBe(350)
    await wrapper.get('.left').trigger('dblclick')
    expect(sizes().left).toBe(300)
    const remove = vi.spyOn(window, 'removeEventListener')
    await pointer(wrapper.get('.left').element, 'pointerdown', 100)
    wrapper.unmount()
    page = undefined
    expect(remove.mock.calls.some(([name]) => name === 'pointermove')).toBe(true)
    expect(remove.mock.calls.some(([name]) => name === 'resize')).toBe(true)
  })
})

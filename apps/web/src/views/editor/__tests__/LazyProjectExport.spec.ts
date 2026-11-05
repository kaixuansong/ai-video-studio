import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import LazyProjectExport from '../LazyProjectExport.vue'

const loader = vi.hoisted(() => ({ load: vi.fn() }))
let page: VueWrapper | undefined
beforeEach(() => {
  vi.resetModules(); loader.load.mockReset()
  vi.doMock('../ProjectExport.vue', () => loader.load())
})
afterEach(() => page?.unmount())
const snapshot = { assets: [], clips: [], subtitles: [], audioClips: [] }

it('挂载才加载；等待可关闭，成功后传原快照及名称并转发关闭', async () => {
  let finish!: (value: unknown) => void
  loader.load.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  expect(loader.load).not.toHaveBeenCalled()
  page = mount(LazyProjectExport, { props: { snapshot, name: '小狗' } })
  expect(page.text()).toContain('尚未开始合成视频')
  await page.get('button').trigger('click')
  expect(page.emitted('close')).toHaveLength(1)
  await vi.waitFor(() => expect(loader.load).toHaveBeenCalledOnce())
  finish({ default: { name: 'ProjectExport', props: ['snapshot', 'name'], emits: ['close'], template: '<button @click="$emit(\'close\')">正式导出窗口</button>' } })
  await flushPromises()
  const child = page.getComponent({ name: 'ProjectExport' })
  expect(child.props('snapshot')).toEqual(snapshot)
  expect(child.props('name')).toBe('小狗')
  await child.get('button').trigger('click')
  expect(page.emitted('close')).toHaveLength(2)
})

it('加载失败不自动重试，显示提示且可关闭', async () => {
  loader.load.mockRejectedValueOnce(new Error('chunk unavailable'))
  page = mount(LazyProjectExport, { props: { snapshot, name: '小狗' } })
  await vi.waitFor(() => expect(page!.text()).toContain('导出功能加载失败'))
  expect(page.text()).toContain('先保存工程')
  expect(loader.load).toHaveBeenCalledOnce()
  await page.get('button').trigger('click')
  expect(page.emitted('close')).toHaveLength(1)
})

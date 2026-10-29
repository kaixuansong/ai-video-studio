import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { getAssetList, type AssetSummary } from '@/shared/api/assets'
import AssetPicker from '../AssetPicker.vue'

vi.mock('@/shared/api/assets', () => ({ getAssetList: vi.fn<typeof getAssetList>() }))
const video: AssetSummary = {
  id: 'b',
  name: '小狗.mp4',
  type: 'video',
  mimeType: 'video/mp4',
  ratio: '16:9',
  duration: 5,
  createdAt: '2026-10-29',
}
let wrapper: VueWrapper
function open(props = {}) {
  wrapper = mount(AssetPicker, {
    props: { existingIds: ['a'], adding: false, error: '', ...props },
    global: {
      stubs: {
        ElDialog: { template: '<section><slot /><slot name="footer" /></section>' },
        AssetThumbnail: true,
      },
    },
  })
  return wrapper
}
beforeEach(() => vi.resetAllMocks())
afterEach(() => wrapper.unmount())

it('仅列出项目外的视频，选择只发出原资产，不提交上传或生成', async () => {
  vi.mocked(getAssetList).mockResolvedValue([
    video,
    { ...video, id: 'a' },
    { ...video, id: 'music', type: 'audio' },
    { ...video, id: 'image', type: 'image' },
  ])
  open()
  await flushPromises()
  expect(wrapper.findAll('.picker-card')).toHaveLength(1)
  expect(wrapper.get('.picker-confirm').attributes('disabled')).toBeDefined()
  await wrapper.get('.picker-card').trigger('click')
  expect(wrapper.get('.picker-card').classes()).toContain('is-selected')
  await wrapper.get('.picker-confirm').trigger('click')
  expect(wrapper.emitted('select')).toEqual([[video]])
})

it('列表失败可重试，仅已有素材和音频时显示可解释的空态', async () => {
  vi.mocked(getAssetList)
    .mockRejectedValueOnce(new Error('列表读取失败'))
    .mockResolvedValueOnce([{ ...video, id: 'a' }])
  open()
  await flushPromises()
  expect(wrapper.text()).toContain('列表读取失败')
  await wrapper.get('.picker-state button').trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('暂无可添加的视频')
  expect(wrapper.text()).not.toContain('列表读取失败')
})

it('读取中不重复选择/提交，但允许取消，并展示来自工程的读取错误', async () => {
  vi.mocked(getAssetList).mockResolvedValue([video])
  open()
  await flushPromises()
  await wrapper.get('.picker-card').trigger('click')
  await wrapper.setProps({ adding: true, error: '素材文件不可读' })
  expect(wrapper.get('.picker-card').attributes('disabled')).toBeDefined()
  expect(wrapper.get('.picker-confirm').attributes('disabled')).toBeDefined()
  expect(wrapper.get('.picker-error').text()).toBe('素材文件不可读')
  await wrapper.get('.picker-cancel').trigger('click')
  expect(wrapper.emitted('close')).toEqual([[]])
})

it('关闭窗口会取消列表请求', async () => {
  let signal!: AbortSignal
  vi.mocked(getAssetList).mockImplementation((currentSignal) => {
    signal = currentSignal!
    return new Promise(() => {})
  })
  open()
  expect(wrapper.get('.picker-state').text()).toContain('正在读取')
  wrapper.unmount()
  expect(signal.aborted).toBe(true)
})

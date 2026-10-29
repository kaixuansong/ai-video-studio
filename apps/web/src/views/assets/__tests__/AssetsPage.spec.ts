import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { getAssetList, type AssetSummary } from '@/shared/api/assets'
import AssetsPage from '../AssetsPage.vue'

vi.mock('@/shared/api/assets', () => ({
  getAssetList: vi.fn<typeof getAssetList>(),
  getAssetFileUrl: (id: string) => `/api/assets/${id}/file`,
}))
const video: AssetSummary = {
  id: 'v',
  name: '小猫玩球.mp4',
  type: 'video',
  mimeType: 'video/mp4',
  ratio: null,
  duration: null,
  createdAt: '2026-10-29T00:00:00Z',
}
let wrapper: VueWrapper
beforeEach(() => {
  vi.resetAllMocks()
})
afterEach(() => {
  wrapper.unmount()
})
function open() {
  wrapper = mount(AssetsPage, { global: { stubs: { AppSidebar: true } } })
  return wrapper
}

describe('资产库视频展示', () => {
  it('只显示视频，计数也是视频数；不请求音频文件', async () => {
    vi.mocked(getAssetList).mockResolvedValue([
      video,
      { ...video, id: 'a', type: 'audio' },
      { ...video, id: 'i', type: 'image' },
    ])
    open()
    await flushPromises()
    expect(wrapper.findAll('.asset-card')).toHaveLength(1)
    expect(wrapper.get('.asset-count').text()).toBe('1 个视频')
    expect(wrapper.find('audio').exists()).toBe(false)
    expect(wrapper.get('video').attributes('src')).toBe('/api/assets/v/file')
    expect(wrapper.get('.asset-name').attributes('title')).toBe('小猫玩球.mp4')
  })
  it('音频资产仍存在但没有视频时显示视频空态', async () => {
    vi.mocked(getAssetList).mockResolvedValue([{ ...video, type: 'audio' }])
    open()
    await flushPromises()
    expect(wrapper.text()).toContain('暂无视频资产')
    expect(wrapper.get('.asset-count').text()).toBe('0 个视频')
  })
  it('缺元数据不能当作0秒；读取后采用真实尺寸和时长', async () => {
    vi.mocked(getAssetList).mockResolvedValue([video])
    open()
    await flushPromises()
    expect(wrapper.get('.asset-meta').text()).toBe('正在读取视频信息')
    const element = wrapper.get('video').element
    Object.defineProperties(element, {
      videoWidth: { value: 1080 },
      videoHeight: { value: 1920 },
      duration: { value: 12.345 },
    })
    await wrapper.get('video').trigger('loadedmetadata')
    expect(wrapper.get('.asset-meta').text()).toBe('1080 × 1920 · 12.35 秒')
  })
  it('生成视频加载前可显示已有比例/时长，加载后仍以媒体事实为准', async () => {
    vi.mocked(getAssetList).mockResolvedValue([{ ...video, ratio: '16:9', duration: 5 }])
    open()
    await flushPromises()
    expect(wrapper.get('.asset-meta').text()).toBe('16:9 · 5.00 秒')
    Object.defineProperties(wrapper.get('video').element, {
      videoWidth: { value: 1920 },
      videoHeight: { value: 1080 },
      duration: { value: 5.04 },
    })
    await wrapper.get('video').trigger('loadedmetadata')
    expect(wrapper.get('.asset-meta').text()).toBe('1920 × 1080 · 5.04 秒')
  })
  it('重新加载会清除上次错误，正常展示返回的视频', async () => {
    vi.mocked(getAssetList)
      .mockRejectedValueOnce(new Error('读取失败'))
      .mockResolvedValueOnce([video])
    open()
    await flushPromises()
    expect(wrapper.text()).toContain('读取失败')
    await wrapper.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.asset-card')).toHaveLength(1)
    expect(wrapper.find('.page-state').exists()).toBe(false)
  })
  it('历史文件丢失时显示明确状态，不一直提示正在读取或删除资产记录', async () => {
    vi.mocked(getAssetList).mockResolvedValue([video])
    open()
    await flushPromises()
    await wrapper.get('video').trigger('error')
    expect(wrapper.get('.asset-unavailable').text()).toBe('视频暂不可用')
    expect(wrapper.get('.asset-meta').text()).toBe('文件不存在或暂时无法读取')
    expect(wrapper.findAll('.asset-card')).toHaveLength(1)
    expect(wrapper.get('.asset-count').text()).toBe('1 个视频')
  })
})

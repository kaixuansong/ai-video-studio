import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import AssetThumbnail from '../AssetThumbnail.vue'
import { readAssetThumbnail, retryAssetThumbnails } from '../timelineThumbnails'

vi.mock('../timelineThumbnails', async importOriginal => ({
  ...await importOriginal<typeof import('../timelineThumbnails')>(),
  readAssetThumbnail: vi.fn<typeof readAssetThumbnail>(),
}))
let page: VueWrapper | undefined
beforeEach(() => {
  vi.mocked(readAssetThumbnail).mockReset().mockResolvedValue('data:image/jpeg;base64,cover')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => { page?.unmount(); page = undefined; vi.restoreAllMocks() })

describe('静态素材封面', () => {
  it('只取一张图片，页面不再为封面创建video或audio', async () => {
    page = mount(AssetThumbnail, { props: { assetId: 'a' } })
    await flushPromises()
    expect(readAssetThumbnail).toHaveBeenCalledExactlyOnceWith('a', expect.any(AbortSignal))
    expect(page.get('img').attributes('src')).toBe('data:image/jpeg;base64,cover')
    expect(page.get('img').attributes('draggable')).toBe('false')
    expect(page.find('video, audio').exists()).toBe(false)
  })
  it('失败只回退图标，不报告正式视频失败，修改素材后可以读取新封面', async () => {
    vi.mocked(readAssetThumbnail).mockRejectedValueOnce(new Error('格式不支持'))
    page = mount(AssetThumbnail, { props: { assetId: 'a' } }); await flushPromises()
    expect(page.find('img').exists()).toBe(false)
    expect(page.get('.asset-thumbnail').attributes('title')).toContain('可点击预览原视频')
    expect(page.emitted()).not.toHaveProperty('error')
    await page.setProps({ assetId: 'b' }); await flushPromises()
    expect(page.get('img').attributes('src')).toBe('data:image/jpeg;base64,cover')
  })
  it('图片显示失败时不留下损坏图片', async () => {
    page = mount(AssetThumbnail, { props: { assetId: 'a' } }); await flushPromises()
    await page.get('img').trigger('error')
    expect(page.find('img').exists()).toBe(false)
    expect(page.find('svg').exists()).toBe(true)
  })
  it('保留真实错误并报告封面失败，素材重试后恢复图片', async () => {
    const reason = new Error('网络读取失败：HTTP 503')
    vi.mocked(readAssetThumbnail).mockRejectedValueOnce(reason)
    page = mount(AssetThumbnail, { props: { assetId: 'a' } })
    await flushPromises()
    expect(page.attributes('title')).toContain(reason.message)
    expect(console.warn).toHaveBeenCalledWith('素材封面生成失败', { assetId: 'a' }, reason)
    expect(page.emitted('failure')).toContainEqual([true])
    retryAssetThumbnails('a')
    await flushPromises()
    expect(page.find('img').exists()).toBe(true)
    const failures = page.emitted('failure')!
    expect(failures[failures.length - 1]).toEqual([false])
  })
  it('切换素材会取消旧请求，迟到封面不能覆盖当前图片', async () => {
    let finish!: (image: string) => void
    vi.mocked(readAssetThumbnail).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    page = mount(AssetThumbnail, { props: { assetId: 'a' } })
    const signal = vi.mocked(readAssetThumbnail).mock.calls[0]![1]
    await page.setProps({ assetId: 'b' }); await flushPromises()
    expect(signal.aborted).toBe(true)
    finish('data:image/jpeg;base64,old'); await flushPromises()
    expect(page.get('img').attributes('src')).toBe('data:image/jpeg;base64,cover')
  })
  it('卸载取消排队或读取，不向已卸载组件更新', async () => {
    vi.mocked(readAssetThumbnail).mockImplementationOnce(() => new Promise(() => {}))
    page = mount(AssetThumbnail, { props: { assetId: 'a' } })
    const signal = vi.mocked(readAssetThumbnail).mock.calls[0]![1]
    page.unmount(); page = undefined
    expect(signal.aborted).toBe(true)
  })
})

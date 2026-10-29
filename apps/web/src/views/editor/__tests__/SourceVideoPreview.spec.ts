import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import SourceVideoPreview from '../SourceVideoPreview.vue'

let page: VueWrapper | undefined
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
})
afterEach(() => { page?.unmount(); page = undefined; vi.restoreAllMocks() })

describe('原素材播放器释放', () => {
  it('离开时暂停、移除src、load终止旧资源，不仅仅暂停', () => {
    page = mount(SourceVideoPreview, { props: { assetId: 'a' } })
    const video = page.get('video').element as HTMLVideoElement
    page.unmount(); page = undefined
    expect(video.pause).toHaveBeenCalled()
    expect(video.getAttribute('src')).toBeNull()
    expect(video.load).toHaveBeenCalled()
  })
  it('读取失败先释放媒体，再显示局部错误，不影响工程数据', async () => {
    page = mount(SourceVideoPreview, { props: { assetId: 'a' } })
    const video = page.get('video').element as HTMLVideoElement
    await page.get('video').trigger('error')
    expect(video.getAttribute('src')).toBeNull()
    expect(video.load).toHaveBeenCalledOnce()
    expect(page.get('.source-preview-error').text()).toContain('素材预览失败')
    expect(page.emitted()).not.toHaveProperty('error')
  })
})

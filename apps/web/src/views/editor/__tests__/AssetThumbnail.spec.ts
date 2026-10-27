import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import AssetThumbnail from '../AssetThumbnail.vue'

describe('素材首帧卡片', () => {
  it('只读取元数据，不播放、无控件，不冒用正式播放器的类名', async () => {
    const page = mount(AssetThumbnail, { props: { assetId: 'asset-a' } })
    const video = page.get('video')
    expect(video.attributes('src')).toBe('/api/assets/asset-a/file')
    expect(video.attributes('preload')).toBe('metadata')
    expect(video.attributes('autoplay')).toBeUndefined()
    expect(video.attributes('controls')).toBeUndefined()
    expect(video.classes()).not.toContain('preview-video')
    expect(video.classes()).not.toContain('loaded')
    await video.trigger('loadeddata')
    expect(video.classes()).toContain('loaded')
    page.unmount()
  })
  it('读取失败只回退到图标，不向页面发送编辑事件', async () => {
    const page = mount(AssetThumbnail, { props: { assetId: 'missing' } })
    await page.get('video').trigger('error')
    expect(page.find('video').exists()).toBe(false)
    expect(page.find('svg').exists()).toBe(true)
    expect(page.emitted()).not.toHaveProperty('error')
    page.unmount()
  })
  it('外层key切换素材时新建卡片，不继承旧素材的失败状态', async () => {
    const page = mount(
      defineComponent({
        components: { AssetThumbnail },
        props: { id: { type: String, required: true } },
        template: '<AssetThumbnail :key="id" :asset-id="id" />',
      }),
      { props: { id: 'old' } },
    )
    await page.get('video').trigger('error')
    await page.setProps({ id: 'new' })
    expect(page.get('video').attributes('src')).toBe('/api/assets/new/file')
    expect(page.get('video').classes()).not.toContain('loaded')
    page.unmount()
  })
})

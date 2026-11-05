import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ReferenceImageCard from '../ReferenceImageCard.vue'

describe('历史参考图选择入口', () => {
  it('有原图的方案展示修改来源，只有点击才发出生成事件', async () => {
    const wrapper = mount(ReferenceImageCard, { props: {
      imagePrompt: '把球换成足球', sourceImageUrl: '/api/assets/original/file',
      image: null, busy: false, canGenerate: true, canGenerateVideo: false,
    } });
    expect(wrapper.get('.reference-source img').attributes('src')).toBe('/api/assets/original/file');
    expect(wrapper.text()).toContain('基于原图修改');
    expect(wrapper.emitted('generate')).toBeUndefined();
    await wrapper.findAll('button').find(button => button.text().includes('生成1张修改图'))!.trigger('click');
    expect(wrapper.emitted('generate')).toEqual([[]]);
    expect(wrapper.emitted('video')).toBeUndefined();
    wrapper.unmount();
  });
  it('旧轮次成功图片即使不能原地生成视频也可以选择，事件不等于生成', async () => {
    const wrapper = mount(ReferenceImageCard, { props: { imagePrompt: '旧图', busy: false, canGenerate: false, canGenerateVideo: false,
      image: { turnId: 'old', status: 'succeeded', assetId: 'a', errorMessage: null } } })
    await wrapper.get('.select-reference-button').trigger('click')
    expect(wrapper.emitted('selectImage')).toEqual([[]])
    expect(wrapper.emitted('generate')).toBeUndefined()
    expect(wrapper.emitted('video')).toBeUndefined()
    await wrapper.setProps({ selected: true })
    expect(wrapper.get('.select-reference-button').text()).toBe('当前输入使用此图')
    expect(wrapper.get('.select-reference-button').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
  it.each(['processing', 'failed', 'unconfirmed'] as const)('%s没有可选择的图片', status => {
    const wrapper = mount(ReferenceImageCard, { props: { imagePrompt: '方案', busy: false, canGenerate: false, canGenerateVideo: false,
      image: { turnId: 't', status, assetId: null, errorMessage: null } } })
    expect(wrapper.find('.select-reference-button').exists()).toBe(false)
    wrapper.unmount()
  })
  it('页面忙碌时不能改变选择', async () => {
    const wrapper = mount(ReferenceImageCard, { props: { imagePrompt: '旧图', busy: true, canGenerate: false, canGenerateVideo: false,
      image: { turnId: 't', status: 'succeeded', assetId: 'a', errorMessage: null } } })
    await wrapper.get('.select-reference-button').trigger('click')
    expect(wrapper.emitted('selectImage')).toBeUndefined()
    wrapper.unmount()
  })
})

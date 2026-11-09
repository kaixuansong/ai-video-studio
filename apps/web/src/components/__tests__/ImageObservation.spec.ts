import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import ImageObservation from '../ImageObservation.vue'

it('图片观察以文本展示，成功不表示已改图，失败单独提示', async () => {
  const wrapper = mount(ImageObservation, { props: { observation: {
    state: 'completed', assetId: 'image-a', question: '图中有什么？', content: '<script>小狗与橙色球</script>',
  } } })
  expect(wrapper.text()).toContain('已读取参考图')
  expect(wrapper.text()).toContain('不会改图或生成视频')
  expect(wrapper.find('script').exists()).toBe(false)
  await wrapper.setProps({ observation: { ...wrapper.props('observation'), reusedFromTurnId: 'old-turn' } })
  expect(wrapper.text()).toContain('复用已有观察')
  await wrapper.setProps({ observation: { state: 'failed', assetId: 'image-a', question: '看看', error: '模型暂不可用' } })
  expect(wrapper.text()).toContain('参考图读取失败')
  expect(wrapper.text()).toContain('模型暂不可用')
})

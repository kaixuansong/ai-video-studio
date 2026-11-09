import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import MarkdownText from '../MarkdownText.vue'

it('显示常用Markdown排版，不把标记原样展示', () => {
  const wrapper = mount(MarkdownText, { props: { content: '### 素材说明\n\n这是 **拿铁**，任务 `demo-id`。\n下一行\n\n- 杯柄\n- 转动杯身\n\n| 素材 | 状态 |\n| --- | --- |\n| 拿铁 | 已完成 |' } })
  expect(wrapper.get('h3').text()).toBe('素材说明')
  expect(wrapper.get('strong').text()).toBe('拿铁')
  expect(wrapper.get('code').text()).toBe('demo-id')
  expect(wrapper.findAll('li')).toHaveLength(2)
  expect(wrapper.find('br').exists()).toBe(true)
  expect(wrapper.get('table').text()).toContain('已完成')
})

it('模型文字不能插入脚本、事件、样式或远程图片，危险链接被净化', () => {
  const wrapper = mount(MarkdownText, { props: { content: '<script>alert(1)</script>\n\n<strong onclick="alert(1)" style="color:red">正常文字</strong>\n\n![图片](https://example.test/tracker.png)\n\n[危险](javascript:alert(1))\n\n[正常链接](https://example.test/)' } })
  expect(wrapper.find('script, img, svg, iframe').exists()).toBe(false)
  expect(wrapper.get('strong').attributes()).toEqual({})
  const links = wrapper.findAll('a')
  expect(links.find(link => link.text() === '危险')?.attributes('href')).toBeUndefined()
  expect(links.find(link => link.text() === '正常链接')?.attributes('href')).toBe('https://example.test/')
})

it('流式前缀更新后重新渲染，保留原始文本而不修改消息状态', async () => {
  const wrapper = mount(MarkdownText, { props: { content: '这是 **拿' } })
  expect(wrapper.text()).toContain('拿')
  await wrapper.setProps({ content: '这是 **拿铁**，任务 `demo-id`。' })
  expect(wrapper.get('strong').text()).toBe('拿铁')
  expect(wrapper.get('code').text()).toBe('demo-id')
  expect(wrapper.emitted()).toEqual({})
})

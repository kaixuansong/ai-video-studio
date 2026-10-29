import { afterEach, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import InputComposer from '../InputComposer.vue'

let wrapper: VueWrapper
afterEach(() => wrapper.unmount())

it('默认首页布局不变，紧凑版仍明确展示生成时长/比例/额度说明', async () => {
  wrapper = mount(InputComposer)
  expect(wrapper.classes()).not.toContain('is-compact')
  expect(wrapper.findAll('.image-hint')).toHaveLength(2)
  await wrapper.setProps({ compact: true })
  expect(wrapper.classes()).toContain('is-compact')
  expect(wrapper.findAll('.image-hint')).toHaveLength(1)
  expect(wrapper.text()).toContain('5秒视频（比例16:9，可能消耗额度）')
  expect(wrapper.get('.reference-button').attributes('title')).toContain('参考图片可选')
})

it('紧凑版仍走原提交入口，禁用时不能发送', async () => {
  wrapper = mount(InputComposer, { props: { compact: true, disabled: true } })
  await wrapper.get('textarea').setValue('小猫在客厅玩球')
  await wrapper.get('textarea').trigger('keydown', { key: 'Enter' })
  expect(wrapper.emitted('submit')).toBeUndefined()
  await wrapper.setProps({ disabled: false })
  await wrapper.get('textarea').trigger('keydown', { key: 'Enter' })
  expect(wrapper.emitted('submit')).toEqual([
    [{ prompt: '小猫在客厅玩球', mode: 'agent', ratio: '16:9', image: null }],
  ])
  expect(wrapper.get('textarea').element.value).toBe('')
})

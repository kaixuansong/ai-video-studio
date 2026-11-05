import { expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import CreationProgressCard from '../CreationProgressCard.vue'

const message = {
  isReplying: false, replyError: '', assistantContent: '图片方案',
  action: 'prepare_image' as const, generationPrompt: '小狗追球',
  referenceImage: null, imageRequestError: '', isCreatingTask: false,
  executionState: 'idle' as const, requestError: '', taskId: null, status: null,
}

it('进度随真实图片状态更新，不把图片生成当成视频已执行', async () => {
  const wrapper = mount(CreationProgressCard, { props: { message } })
  expect(wrapper.text()).toContain('等待确认图片方案')
  expect(wrapper.text()).not.toContain('视频生成中')
  await wrapper.setProps({ message: { ...message,
    referenceImage: { turnId: 't', status: 'succeeded', assetId: 'a', errorMessage: null },
  } })
  expect(wrapper.text()).toContain('参考图已保存')
  expect(wrapper.text()).toContain('等待确认生成视频')
  await wrapper.setProps({ message: { ...message,
    referenceImage: { turnId: 't', status: 'failed', assetId: null, errorMessage: 'failed' },
  } })
  expect(wrapper.text()).toContain('参考图生成失败')
  expect(wrapper.text()).not.toContain('等待确认生成视频')
  wrapper.unmount()
})

it('进度以真实任务状态为准，未知结果不声称完成', async () => {
  const wrapper = mount(CreationProgressCard, { props: { message: { ...message,
    action: 'generate_video', taskId: 'task-1', status: 'succeeded', requestError: '旧请求错误',
  } } })
  expect(wrapper.text()).toContain('视频生成成功')
  expect(wrapper.text()).not.toContain('视频提交结果待确认')
  await wrapper.setProps({ message: { ...message, action: 'generate_video', executionState: 'unconfirmed' } })
  expect(wrapper.text()).toContain('视频提交结果待确认')
  expect(wrapper.text()).not.toContain('视频生成成功')
  wrapper.unmount()
})

it('流式中断不能标记已取得正式回复', () => {
  const wrapper = mount(CreationProgressCard, { props: { message: { ...message,
    action: null, generationPrompt: null, assistantContent: null, replyError: '断线',
  } } })
  expect(wrapper.text()).toContain('回复读取中断')
  expect(wrapper.text()).not.toContain('已取得正式回复')
  expect(wrapper.emitted()).toEqual({})
  wrapper.unmount()
})

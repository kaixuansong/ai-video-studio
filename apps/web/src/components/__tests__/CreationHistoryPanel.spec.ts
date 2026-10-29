import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, disposePinia, getActivePinia, setActivePinia } from 'pinia'
import { getVideoTask } from '@/shared/api/videoTasks'
import { useCreationHistoryStore } from '@/stores/creationHistory'
import { useVideoTasksStore } from '@/stores/videoTasks'
import CreationHistoryPanel from '../CreationHistoryPanel.vue'

vi.mock('@/shared/api/videoTasks', () => ({ getVideoTask: vi.fn<typeof getVideoTask>() }))
let wrapper: VueWrapper
beforeEach(() => {
  vi.resetAllMocks()
  setActivePinia(createPinia())
  useCreationHistoryStore().conversations = [
    { id: 'a', title: '这是一个较长的生成视频对话标题', updatedAt: '2026-10-29' },
    { id: 'b', title: '对话B', updatedAt: '2026-10-29' },
  ]
})
afterEach(() => { wrapper.unmount(); disposePinia(getActivePinia()!) })

it('只给成功任务的所属对话显示完成标记，标记不在标题滚动区域内', async () => {
  vi.mocked(getVideoTask).mockImplementation(async id => ({ taskId: id, status: id === 'a' ? 'succeeded' : 'failed',
    duration: 5, videoUrl: '/video.mp4', assetId: null, errorMessage: null }))
  const tasks = useVideoTasksStore()
  await tasks.track({ taskId: 'a', conversationId: 'a', turnId: 'turn-a', prompt: 'A', status: 'running', videoUrl: '', duration: 5 })
  await tasks.track({ taskId: 'b', conversationId: 'b', turnId: 'turn-b', prompt: 'B', status: 'running', videoUrl: '', duration: 5 })
  wrapper = mount(CreationHistoryPanel)
  const rows = wrapper.findAll('.history-item')
  expect(rows[0]!.get('.conversation-complete-badge').text()).toBe('已完成')
  expect(rows[0]!.find('.history-title .conversation-complete-badge').exists()).toBe(false)
  expect(rows[1]!.find('.conversation-complete-badge').exists()).toBe(false)
  await rows[0]!.trigger('click')
  expect(wrapper.emitted('select-chat')).toEqual([['a']])
  tasks.markConversationRead('a')
  await wrapper.vm.$nextTick()
  expect(wrapper.find('.conversation-complete-badge').exists()).toBe(false)
})

it('没有新完成结果时不增加任何任务入口或标记', () => {
  wrapper = mount(CreationHistoryPanel)
  expect(wrapper.findAll('.history-item')).toHaveLength(2)
  expect(wrapper.find('.conversation-complete-badge').exists()).toBe(false)
  expect(wrapper.text()).not.toContain('视频任务')
})

it('历史栏折叠/展开只改变布局，新对话继续发出原事件', async () => {
  wrapper = mount(CreationHistoryPanel)
  await wrapper.get('.collapse-btn').trigger('click')
  expect(wrapper.classes()).toContain('history-panel-collapsed')
  expect(wrapper.get('.expand-button').isVisible()).toBe(true)
  await wrapper.get('.expand-button').trigger('click')
  expect(wrapper.classes()).not.toContain('history-panel-collapsed')
  await wrapper.get('.new-chat').trigger('click')
  expect(wrapper.emitted('new-chat')).toEqual([[]])
})

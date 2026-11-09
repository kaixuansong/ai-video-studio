import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import AutonomousRunCard from './AutonomousRunCard.vue'
import { requestCreationRun } from '@/shared/api/creationRuns'

afterEach(() => vi.unstubAllGlobals())

it('引用视频观察从只读快照恢复，区别来源缺失和无观察，不冒充本轮核对', async () => {
  const sourceVideoContext = { taskId: 'old-task', source: { sourceTurnId: 'old-turn', assetId: 'old-asset', name: '原拿铁视频' },
    observations: [{ turnId: 'review-turn', mode: 'describe', source: 'result_review', question: '结尾画面是什么？', content: '结尾**手握杯柄**。' }] }
  const snapshot = { run: { turnId: 't', status: 'needs_input', policy: { maxImages: 1, maxVideos: 1, maxDecisions: 4, duration: 5 },
    steps: [], decisionCount: 1, stopRequested: false, message: '新方案', createdAt: '2026-11-08', updatedAt: '2026-11-08', sourceVideoContext },
    assistantContent: '回复', generationPrompt: null, referenceImage: null, task: null }
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(snapshot)))
  vi.stubGlobal('fetch', fetchMock)
  const result = await requestCreationRun('c', 't')
  const wrapper = mount(AutonomousRunCard, { props: { run: result.run } })
  expect(wrapper.get('.source-video-context').attributes('open')).toBeUndefined()
  expect(wrapper.get('.source-video-context').text()).toContain('生成后画面核对 · 已保存记录')
  expect(wrapper.get('.source-video-context').text()).toContain('结尾画面是什么？')
  expect(wrapper.get('.source-video-context strong').text()).toBe('手握杯柄')
  expect(wrapper.find('.video-result-review').exists()).toBe(false)
  await wrapper.setProps({ run: { ...result.run, sourceVideoContext: { ...result.run.sourceVideoContext!, observations: [] } } })
  expect(wrapper.text()).toContain('当前仅引用原生成方案')
  await wrapper.setProps({ run: { ...result.run, sourceVideoContext: { ...result.run.sourceVideoContext!, source: null, observations: [] } } })
  expect(wrapper.text()).toContain('来源当前不可用')
  expect(fetchMock).toHaveBeenCalledOnce()
  expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('GET')
  wrapper.unmount()
})

it('检索候选与依据从只读快照展示，不自动选素材、生成或播放', async () => {
  const videoSearch = { keywords: ['小狗', '追球'], totalVideos: 21, observedVideos: 2, matches: [
    { taskId: 'video-old', sourceTurnId: 'old', assetId: 'asset-old', name: '小狗.mp4',
      matchedKeywords: ['小狗'], missingKeywords: ['追球'], evidence: [{ kind: 'name', text: '小狗.mp4' }, { kind: 'result_review', text: '画面中有小狗。' }] },
  ] }
  const snapshot = { run: { turnId: 't', status: 'needs_input', policy: { maxImages: 1, maxVideos: 1, maxDecisions: 4, duration: 5 },
    steps: [], decisionCount: 2, stopRequested: false, message: '这是 **小狗素材**，编号 `demo-id`。', createdAt: '2026-11-08', updatedAt: '2026-11-08', videoSearch },
    assistantContent: '回复', generationPrompt: null, referenceImage: null, task: null }
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(snapshot)))
  vi.stubGlobal('fetch', fetchMock)
  const result = await requestCreationRun('c', 't')
  const wrapper = mount(AutonomousRunCard, { props: { run: result.run, canModify: true } })
  expect(wrapper.get('.video-search').attributes('open')).toBeUndefined()
  expect(wrapper.get('.video-search').text()).toContain('未命中：追球')
  expect(wrapper.get('.run-message strong').text()).toBe('小狗素材')
  expect(wrapper.get('.run-message code').text()).toBe('demo-id')
  expect(wrapper.get('.video-search').text()).toContain('生成后画面核对：画面中有小狗。')
  expect(wrapper.get('.video-search a').attributes('href')).toBe('/api/assets/asset-old/file')
  expect(wrapper.find('video').exists()).toBe(false)
  expect(fetchMock).toHaveBeenCalledOnce()
  expect(fetchMock.mock.calls[0]?.[1]?.method).toBe('GET')
  await wrapper.get('.reference-video-button').trigger('click')
  expect(wrapper.emitted('referenceVideo')).toEqual([[result.run.videoSearch!.matches[0]]])
  expect(fetchMock).toHaveBeenCalledOnce() // 候选选择交给父页面，不在卡片执行生成。
  await wrapper.setProps({ canModify: false })
  expect(wrapper.get('.reference-video-button').attributes('disabled')).toBeDefined()
  await wrapper.setProps({ run: { ...result.run, videoSearch: { ...videoSearch, matches: [] } } })
  expect(wrapper.text()).toContain('未找到匹配')
  expect(wrapper.emitted('confirmImage')).toBeUndefined()
  wrapper.unmount()
})

it('任务要求从只读快照恢复到原卡片，默认折叠且不触发生成', async () => {
  const brief = { version: 1, rootTurnId: 'old', revision: 2, updatedByTurnId: 't',
    goal: '新品拿铁生活感视频', goalSourceTurnId: 'old', requirements: [
      { key: 'style', text: '不要硬广告', sourceTurnId: 'old' },
      { key: 'cup', text: '白色陶瓷杯', sourceTurnId: 't' },
    ] }
  const snapshot = { run: { turnId: 't', status: 'needs_input', policy: { maxImages: 1, maxVideos: 1, maxDecisions: 4, duration: 5 },
    steps: [], decisionCount: 1, stopRequested: false, message: '已整理方案', createdAt: '2026-11-08', updatedAt: '2026-11-08', taskBrief: brief },
    assistantContent: '方案', generationPrompt: null, referenceImage: null, task: null }
  const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify(snapshot)))
  vi.stubGlobal('fetch', fetchMock)
  const first = await requestCreationRun('c', 't')
  const wrapper = mount(AutonomousRunCard, { props: { run: first.run } })
  expect(wrapper.get('.task-brief').attributes('open')).toBeUndefined()
  expect(wrapper.get('.task-brief').text()).toContain('白色陶瓷杯')
  expect(wrapper.get('.task-brief').text()).toContain('不要硬广告')
  wrapper.unmount()
  const restored = await requestCreationRun('c', 't')
  const reopened = mount(AutonomousRunCard, { props: { run: restored.run } })
  expect(reopened.get('.task-brief').text()).toContain('新品拿铁生活感视频')
  expect(restored.run.taskBrief).toEqual(brief)
  expect(fetchMock.mock.calls.every(([, options]) => options?.method === 'GET')).toBe(true)
  expect(reopened.emitted('confirmImage')).toBeUndefined()
  reopened.unmount()
})

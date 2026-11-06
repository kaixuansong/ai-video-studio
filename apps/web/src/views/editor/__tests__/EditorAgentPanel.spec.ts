import { afterEach, expect, it } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import type { UnwrapRef } from 'vue'
import type { useEditorAgent } from '../useEditorAgent'
import type { SubtitleInput } from '@/shared/api/editorAgent'
import EditorAgentPanel from '../EditorAgentPanel.vue'

type Agent = UnwrapRef<ReturnType<typeof useEditorAgent>>
let page: VueWrapper | undefined
afterEach(() => page?.unmount())

function open(patch: Partial<Agent> = {}, captions: SubtitleInput[] = []) {
  // 只提供面板会读取的状态；不启动模型、媒体或工程保存。
  const agent = { clarifications: [], clarificationLimitReached: false, generationSource: null,
    isPlanning: false, isFirstFrameBlocked: false, error: '', observation: null, message: '', pending: null,
    captionDrafts: captions, captionDraftError: '', isStale: false, canUseProposal: true,
    isPreviewingCaptions: false, isSummarizing: false, summary: '', summaryError: '', ...patch } as Agent
  page = mount(EditorAgentPanel, { props: { agent, instruction: '保留第1到3秒', captionDrafts: captions,
    canAskAgent: true, interacting: false, contextHint: '当前工程已保存' },
    slots: { 'first-frame': '<span class="frame-slot">首帧入口</span>', generations: '<span class="generations-slot">生成记录</span>' } })
  return { view: page, agent }
}

it('输入仅通知父页面，提交仅发出动作，保留两处创作插槽', async () => {
  const { view } = open()
  await view.get('#trim-instruction').setValue('加一句字幕')
  expect(view.emitted('update:instruction')?.[0]).toEqual(['加一句字幕'])
  await view.get('form').trigger('submit')
  expect(view.emitted('propose')).toHaveLength(1)
  expect(view.find('.frame-slot').exists()).toBe(true)
  expect(view.find('.generations-slot').exists()).toBe(true)
  await view.setProps({ interacting: true })
  expect(view.get('button[type="submit"]').attributes('disabled')).toBeDefined()
})

it('字幕草稿可修改，过期建议禁用预览和应用，不直接执行编辑', async () => {
  const captions = [{ text: '草稿', start: 1, end: 2 }]
  const { view, agent } = open({ pending: { status: 'pending', proposal: { kind: 'add_video_captions' } } as Agent['pending'] }, captions)
  await view.get('.agent-caption-draft textarea').setValue('修改后的草稿')
  await view.get('.agent-caption-times input').setValue('1.2')
  expect(captions[0]).toEqual({ text: '修改后的草稿', start: 1.2, end: 2 })
  await view.get('.agent-trim-actions button').trigger('click')
  expect(view.emitted('preview')).toHaveLength(1)
  await view.setProps({ agent: { ...agent, isStale: true, canUseProposal: false } })
  expect(view.get('.agent-caption-draft').attributes('disabled')).toBeDefined()
  expect(view.findAll('.agent-trim-actions button').slice(0, 2).every(button => button.attributes('disabled') !== undefined)).toBe(true)
  expect(view.emitted('apply')).toBeUndefined()
})

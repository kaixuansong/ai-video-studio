import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import {
  requestEditorProposal,
  sameSnapshot,
  summarizeEditorResult,
  MAX_CLARIFICATION_TURNS,
  type ClarificationTurn,
  type EditorSnapshot,
  type EditorAgentReply,
  type EditorResult,
  type SubtitleInput,
  type TrimRange,
  type ProjectTrimResult,
  type ProjectSubtitleResult,
} from '@/shared/api/editorAgent'
import type { Subtitle } from '@/shared/api/editorProjects'

type PendingEdit = {
  // 这条建议属于哪个前端片段，不是视频资产ID。
  clipId: string
  instruction: string
  history: ClarificationTurn[]
  snapshot: EditorSnapshot
  proposal: NonNullable<EditorAgentReply['proposal']>
  status: 'pending' | 'applied' | 'discarded'
  appliedRevision?: number
}

// 裁剪和字幕共用建议生命周期，工程数据及历史仍归EditorPage，不另建Agent执行框架。
export function useEditorAgent(editor: {
  getSelectedClipId: () => string | null
  getRevision: () => number
  getSnapshot: () => EditorSnapshot | null
  isDragging: () => boolean
  applyRange: (range: TrimRange) => boolean
  applyProjectRange: (range: TrimRange) => ProjectTrimResult | null
  applyProjectWithSubtitle: (range: TrimRange, subtitle: SubtitleInput) => ProjectSubtitleResult | null
  insertSubtitle: (input: SubtitleInput) => Subtitle | null
  previewRange: (range: TrimRange) => Promise<void>
  stopPreview: () => void
}) {
  const instruction = ref('')
  const isPlanning = ref(false)
  const clarifications = ref<ClarificationTurn[]>([])
  // 澄清属于具体片段和版本；工程数据/撤销历史仍由页面持有。
  let clarificationTarget: { clipId: string; snapshot: EditorSnapshot } | null = null
  const clarificationLimitReached = computed(() => clarifications.value.length >= MAX_CLARIFICATION_TURNS)
  const message = ref('')
  const error = ref('')
  const pending = shallowRef<PendingEdit | null>(null)
  const summary = ref('')
  const summaryError = ref('')
  const isSummarizing = ref(false)
  let requestNumber = 0
  let planController: AbortController | null = null
  let summaryController: AbortController | null = null

  const isStale = computed(() => {
    const item = pending.value
    const current = editor.getSnapshot()

    return !!item && (
      // 没有当前素材，不能应用。
      !current ||
      // 即使两段引用同一资产、范围恰好一样，也不是同一个执行目标。
      editor.getSelectedClipId() !== item.clipId ||
      // 同一片段发生过编辑或撤销，也不能继续用旧建议。
      !sameSnapshot(item.snapshot, current)
    )
  })
  const canUseProposal = computed(
    () =>
      pending.value?.status === 'pending' &&
      !isStale.value &&
      !editor.isDragging() &&
      !isPlanning.value,
  )
  const hasEditedAfterApply = computed(
    () =>
      pending.value?.status === 'applied' &&
      editor.getRevision() !== pending.value.appliedRevision,
  )

  function cancelRequests() {
    requestNumber++
    planController?.abort()
    summaryController?.abort()
    planController = null
    summaryController = null
    isPlanning.value = false
    isSummarizing.value = false
  }

  function reset() {
    cancelRequests()
    pending.value = null
    message.value = ''
    error.value = ''
    summary.value = ''
    summaryError.value = ''
    clarifications.value = []
    clarificationTarget = null
  }

  // 普通选择/编辑已有reset入口；这里也覆盖撤销以及字幕、音乐选择变化。
  // 仅清理未执行的澄清，不干扰工具应用后的回执和旧建议过期提示。
  watch(() => [editor.getRevision(), editor.getSelectedClipId(), editor.getSnapshot()?.selection], () => {
    if (clarifications.value.length) reset()
  })

  async function propose() {
    const snapshot = editor.getSnapshot()
    const clipId = editor.getSelectedClipId()
    if (
      !snapshot ||
      !clipId ||
      editor.isDragging() ||
      isPlanning.value ||
      !instruction.value.trim()
    ) {
      return
    }
    const history = clarificationTarget && clarificationTarget.clipId === clipId &&
      sameSnapshot(clarificationTarget.snapshot, snapshot)
      ? clarifications.value.map(turn => ({ ...turn })) : []
    if (history.length >= MAX_CLARIFICATION_TURNS) return
    reset()
    clarifications.value = history
    editor.stopPreview()
    const number = requestNumber
    const controller = new AbortController()
    planController = controller
    isPlanning.value = true
    // 绑定发请求时的状态。即使编辑后又撤销回相同范围，revision也不同，旧建议仍过期。
    const captured = structuredClone(snapshot)
    if (history.length) clarificationTarget = { clipId, snapshot: captured }
    const text = instruction.value.trim()
    try {
      const reply = await requestEditorProposal(
        { instruction: text, snapshot: captured, history },
        controller.signal,
      )
      if (controller.signal.aborted || number !== requestNumber) return
      // 撤销也可能改变选中片段，而且不会像主动选择那样调用reset。
      // 包括普通文字回复在内，旧目标的结果都不能进入当前片段。
      if (editor.getSelectedClipId() !== clipId) return
      // HTTP边界已验证回包和工具参数，这里只负责异步归属与执行生命周期。
      message.value = reply.message
      if (reply.proposal) {
        // 工具建议不是澄清记录，不作为下一次请求的可重放动作。
        clarifications.value = []
        clarificationTarget = null
        pending.value = {
          clipId,
          instruction: text,
          history,
          snapshot: captured,
          proposal: reply.proposal,
          status: 'pending',
        }
      } else {
        const current = editor.getSnapshot()
        if (!current || !sameSnapshot(captured, current)) {
          message.value = ''
          error.value = '编辑目标或内容已变化，请重新描述需求'
          return
        }
        clarifications.value = [...history, { instruction: text, reply: reply.message }]
        clarificationTarget = { clipId, snapshot: captured }
        // 若用户在等待期间另写了内容，不覆盖那段尚未发送的输入。
        if (instruction.value.trim() === text) instruction.value = ''
      }
    } catch (reason) {
      if (!controller.signal.aborted && number === requestNumber && editor.getSelectedClipId() === clipId) {
        error.value = reason instanceof Error ? reason.message : '编辑建议请求失败'
      }
    } finally {
      if (number === requestNumber) {
        isPlanning.value = false
        planController = null
      }
    }
  }

  async function preview() {
    if (!canUseProposal.value || pending.value?.proposal.kind !== 'trim_video') return
    await editor.previewRange(pending.value.proposal.range)
  }

  async function apply() {
    const item = pending.value
    // 忙碌按钮只是交互反馈，执行函数内也必须重新检查，不能靠disabled保障正确性。
    if (!item || !canUseProposal.value) return
    const before = editor.getSnapshot()!
    let result: EditorResult
    if (item.proposal.kind === 'trim_video') {
      if (!editor.applyRange(item.proposal.range)) {
        error.value = '未能应用建议，请检查视频是否就绪或正在拖动'
        return
      }
      const after = editor.getSnapshot()!
      result = { status: before.revision === after.revision ? 'unchanged' : 'applied',
        range: after.range, revision: after.revision }
    } else if (item.proposal.kind === 'trim_project') {
      const receipt = editor.applyProjectRange(item.proposal.range)
      if (!receipt) { error.value = '未能裁剪成片：所选范围没有可保留内容，或编辑器正在忙碌'; return }
      result = receipt
    } else if (item.proposal.kind === 'trim_project_with_subtitle') {
      const receipt = editor.applyProjectWithSubtitle(item.proposal.range, item.proposal.subtitle)
      if (!receipt) { error.value = '组合修改未应用：裁剪后实际内容或字幕范围、容量不满足要求，请调整方案'; return }
      result = receipt
    } else {
      const subtitle = editor.insertSubtitle(item.proposal.subtitle)
      if (!subtitle) { error.value = '未能添加字幕，请检查编辑器状态和字幕数量'; return }
      // 上报实际创建的字幕（包含程序生成的ID和默认样式），不是直接转发模型参数。
      result = { status: 'applied', subtitle, revision: editor.getSnapshot()!.revision }
    }
    // 先消费建议，再等待网络，连点/重复回调不能再追加一条编辑历史。
    pending.value = { ...item, status: 'applied', appliedRevision: result.revision }
    const number = requestNumber
    const controller = new AbortController()
    summaryController = controller
    isSummarizing.value = true
    summaryError.value = ''
    try {
      // 只上报实际编辑结果；总结失败不回滚编辑、不重做工具，也不创建视频。
      const text = await summarizeEditorResult(
        {
          instruction: item.instruction,
          history: item.history,
          snapshot: item.snapshot,
          call: item.proposal.call,
          result,
        },
        controller.signal,
      )
      if (!controller.signal.aborted && number === requestNumber) summary.value = text
    } catch {
      if (!controller.signal.aborted && number === requestNumber)
        summaryError.value = `结果说明暂不可用，${item.proposal.kind === 'add_subtitle' ? '字幕已添加' : item.proposal.kind === 'trim_project_with_subtitle' ? '组合编辑已应用' : '裁剪已应用'}，仍可撤销。`
    } finally {
      if (number === requestNumber) {
        isSummarizing.value = false
        summaryController = null
      }
    }
  }

  function discard() {
    if (pending.value?.status !== 'pending') return
    editor.stopPreview()
    pending.value = { ...pending.value, status: 'discarded' }
  }

  onBeforeUnmount(cancelRequests)
  return {
    instruction,
    isPlanning,
    clarifications,
    clarificationLimitReached,
    message,
    error,
    pending,
    isStale,
    canUseProposal,
    hasEditedAfterApply,
    summary,
    summaryError,
    isSummarizing,
    propose,
    preview,
    apply,
    discard,
    reset,
  }
}

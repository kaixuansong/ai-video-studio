import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import {
  isValidTrimRange,
  requestTrimProposal,
  sameSnapshot,
  summarizeTrimResult,
  type EditorSnapshot,
  type TrimAgentReply,
  type TrimRange,
} from '@/shared/api/editorAgent'

type PendingTrim = {
  // 这条建议属于哪个前端片段，不是视频资产ID。
  clipId: string
  instruction: string
  snapshot: EditorSnapshot
  proposal: NonNullable<TrimAgentReply['proposal']>
  status: 'pending' | 'applied' | 'discarded'
  appliedRevision?: number
}

// 只管理“建议的生命周期”，正式裁剪/历史仍归EditorPage所有，不复制一套编辑状态。
export function useTrimAgent(editor: {
  getSelectedClipId: () => string | null
  getSnapshot: () => EditorSnapshot | null
  isDragging: () => boolean
  applyRange: (range: TrimRange) => boolean
  previewRange: (range: TrimRange) => Promise<void>
  stopPreview: () => void
}) {
  const instruction = ref('')
  const isPlanning = ref(false)
  const message = ref('')
  const error = ref('')
  const pending = shallowRef<PendingTrim | null>(null)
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
      editor.getSnapshot()?.revision !== pending.value.appliedRevision,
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
  }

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
    reset()
    editor.stopPreview()
    const number = requestNumber
    const controller = new AbortController()
    planController = controller
    isPlanning.value = true
    // 绑定发请求时的状态。即使编辑后又撤销回相同范围，revision也不同，旧建议仍过期。
    const captured = structuredClone(snapshot)
    const text = instruction.value.trim()
    try {
      const reply = await requestTrimProposal(
        { instruction: text, snapshot: captured },
        controller.signal,
      )
      if (controller.signal.aborted || number !== requestNumber) return
      // 撤销也可能改变选中片段，而且不会像主动选择那样调用reset。
      // 包括普通文字回复在内，旧目标的结果都不能进入当前片段。
      if (editor.getSelectedClipId() !== clipId) return
      if (!sameSnapshot(reply.snapshot, captured)) throw new Error('裁剪建议与请求快照不一致')
      message.value = reply.message
      if (reply.proposal) {
        if (!isValidTrimRange(reply.proposal.range, captured.duration))
          throw new Error('裁剪建议区间无效')
        pending.value = {
          clipId,
          instruction: text,
          snapshot: captured,
          proposal: reply.proposal,
          status: 'pending',
        }
      }
    } catch (reason) {
      if (!controller.signal.aborted && number === requestNumber && editor.getSelectedClipId() === clipId) {
        error.value = reason instanceof Error ? reason.message : '裁剪建议请求失败'
      }
    } finally {
      if (number === requestNumber) {
        isPlanning.value = false
        planController = null
      }
    }
  }

  async function preview() {
    if (!canUseProposal.value || !pending.value) return
    await editor.previewRange(pending.value.proposal.range)
  }

  async function apply() {
    const item = pending.value
    // 忙碌按钮只是交互反馈，执行函数内也必须重新检查，不能靠disabled保障正确性。
    if (!item || !canUseProposal.value) return
    const before = editor.getSnapshot()!
    if (!editor.applyRange(item.proposal.range)) {
      error.value = '未能应用建议，请检查视频是否就绪或正在拖动'
      return
    }
    const after = editor.getSnapshot()!
    // 先消费建议，再等待网络，连点/重复回调不能再追加一条编辑历史。
    pending.value = { ...item, status: 'applied', appliedRevision: after.revision }
    const number = requestNumber
    const controller = new AbortController()
    summaryController = controller
    isSummarizing.value = true
    summaryError.value = ''
    try {
      // 只上报实际应用后的范围；总结失败不回滚编辑、不重做工具，也不创建视频。
      const text = await summarizeTrimResult(
        {
          instruction: item.instruction,
          snapshot: item.snapshot,
          call: item.proposal.call,
          result: {
            status: before.revision === after.revision ? 'unchanged' : 'applied',
            range: after.range,
            revision: after.revision,
          },
        },
        controller.signal,
      )
      if (!controller.signal.aborted && number === requestNumber) summary.value = text
    } catch {
      if (!controller.signal.aborted && number === requestNumber)
        summaryError.value = '结果说明暂不可用，裁剪已应用，仍可撤销。'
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

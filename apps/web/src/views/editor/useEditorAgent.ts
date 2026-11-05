import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import {
  requestEditorProposal,
  requestProjectCreationProposal,
  sameSnapshot,
  summarizeEditorResult,
  MAX_CLARIFICATION_TURNS,
  areValidCaptionDrafts,
  type ClarificationTurn,
  type EditorSnapshot,
  type EditorContext,
  type ProjectCreationSnapshot,
  type EditorAgentReply,
  type EditorResult,
  type SubtitleInput,
  type TrimRange,
  type ProjectTrimResult,
  type ProjectSubtitleResult,
} from '@/shared/api/editorAgent'
import type { Subtitle } from '@/shared/api/editorProjects'
import type { EditorGenerationSource } from '@/shared/api/editorGenerations'

type PendingEdit = {
  // 这条建议属于哪个前端片段，不是视频资产ID。
  clipId: string
  instruction: string
  history: ClarificationTurn[]
  snapshot: EditorSnapshot
  proposal: Exclude<NonNullable<EditorAgentReply['proposal']>, { kind: 'generate_video' }>
  status: 'pending' | 'applied' | 'discarded'
  appliedRevision?: number
}

// 裁剪和字幕共用建议生命周期，工程数据及历史仍归EditorPage，不另建Agent执行框架。
export function useEditorAgent(editor: {
  getSelectedClipId: () => string | null
  getRevision: () => number
  getSnapshot: () => EditorSnapshot | null
  getProjectContext: () => ProjectCreationSnapshot | null
  isDragging: () => boolean
  applyRange: (range: TrimRange) => boolean
  applyProjectRange: (range: TrimRange) => ProjectTrimResult | null
  applyProjectWithSubtitle: (range: TrimRange, subtitle: SubtitleInput) => ProjectSubtitleResult | null
  insertSubtitle: (input: SubtitleInput) => Subtitle | null
  insertSubtitles: (inputs: SubtitleInput[]) => Subtitle[] | null
  previewRange: (range: TrimRange) => Promise<void>
  stopPreview: () => void
  onGenerationPrepared: () => void
}) {
  const instruction = ref('')
  const generationSource = shallowRef<EditorGenerationSource | null>(null)
  // 输入草稿不属于工程；新建议落库后，它的首帧不会再跟随这里变化。
  const firstFrameAssetId = ref<string | null>(null)
  const isFirstFrameBlocked = ref(false)
  const isPlanning = ref(false)
  const clarifications = ref<ClarificationTurn[]>([])
  // 澄清可以属于片段，也可以属于空项目；不借用其他目标的旧问答。
  let clarificationTarget: { clipId: string | null; snapshot: EditorContext } | null = null
  const clarificationLimitReached = computed(() => clarifications.value.length >= MAX_CLARIFICATION_TURNS)
  const message = ref('')
  const observation = shallowRef<EditorAgentReply['observation'] | null>(null)
  const error = ref('')
  const pending = shallowRef<PendingEdit | null>(null)
  // 草稿独立于工程和模型原始调用，修改文字/时间不产生保存或撤销记录。
  const captionDrafts = ref<SubtitleInput[]>([])
  const isPreviewingCaptions = ref(false)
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
      (pending.value.proposal.kind !== 'add_video_captions' || areValidCaptionDrafts(captionDrafts.value, pending.value.snapshot)) &&
      !editor.isDragging() &&
      !isPlanning.value,
  )
  const captionDraftError = computed(() => pending.value?.proposal.kind === 'add_video_captions' &&
    !areValidCaptionDrafts(captionDrafts.value, pending.value.snapshot)
    ? '每句需1～200字，位于所选片段的成片范围内，时长至少0.1秒，按序且不重叠；整条字幕轨最多100条。' : '')
  const previewSubtitles = computed<Subtitle[]>(() => isPreviewingCaptions.value && canUseProposal.value
    ? captionDrafts.value.map((subtitle, index) => ({ ...subtitle, id: `caption-draft-${index}`, fontSize: 36, color: '#ffffff' })) : [])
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
    captionDrafts.value = []
    isPreviewingCaptions.value = false
    message.value = ''
    observation.value = null
    error.value = ''
    summary.value = ''
    summaryError.value = ''
    clarifications.value = []
    clarificationTarget = null
    generationSource.value = null
  }

  function beginGenerationRevision(source: EditorGenerationSource) {
    reset()
    // 只准备本地引用，保留用户尚未发送的文字；不请求模型、不生成、不修改工程。
    generationSource.value = { ...source }
    firstFrameAssetId.value = source.firstFrameAssetId ?? null
  }

  function setFirstFrame(id: string | null) {
    const source = generationSource.value
    reset() // 换图后旧澄清、待应用建议或迟到回执不能套用新输入。
    generationSource.value = source
    firstFrameAssetId.value = id
  }

  // 普通选择/编辑已有reset入口；这里也覆盖撤销以及字幕、音乐选择变化。
  // 仅清理未执行的澄清，不干扰工具应用后的回执和旧建议过期提示。
  watch(() => [editor.getRevision(), editor.getSelectedClipId(), editor.getSnapshot()?.selection, editor.getProjectContext()?.projectId], () => {
    if (clarifications.value.length) reset()
  })

  async function propose() {
    const source = generationSource.value
    // 引用方案属于项目创作，不让当前选中视频把“改生成方案”误变成“裁剪原片”。
    const snapshot: EditorContext | null = source
      ? editor.getProjectContext() : editor.getSnapshot() ?? editor.getProjectContext()
    const clipId = editor.getSelectedClipId()
    if (
      !snapshot ||
      (!('kind' in snapshot) && !clipId) ||
      editor.isDragging() ||
      isFirstFrameBlocked.value ||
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
    generationSource.value = source // 清理旧回复，但本次引用要覆盖后续澄清，直到完成/取消。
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
    const imageId = firstFrameAssetId.value
    // 引用时显式传null表示移除来源首帧；不能由服务端偷偷恢复原图。
    const imageInput = imageId || source ? { firstFrameAssetId: imageId } : {}
    try {
      // 仍是同一个HTTP入口。项目创作不需要素材；编辑则保持原来的素材快照。
      const reply = 'kind' in captured
        ? await requestProjectCreationProposal({ instruction: text, snapshot: captured, history,
          ...(source ? { sourceGenerationId: source.id } : {}), ...imageInput }, controller.signal)
        : await requestEditorProposal({ instruction: text, snapshot: captured, history, ...imageInput }, controller.signal)
      if (controller.signal.aborted || number !== requestNumber) return
      // 撤销也可能改变选中片段，而且不会像主动选择那样调用reset。
      // 包括普通文字回复在内，旧目标的结果都不能进入当前片段。
      if (editor.getSelectedClipId() !== clipId) return
      // HTTP边界已验证回包和工具参数，这里只负责异步归属与执行生命周期。
      message.value = reply.message
      // 空项目创作回包没有媒体观察字段，只有素材编辑回包可能携带观察。
      observation.value = 'observation' in reply ? reply.observation ?? null : null
      if (reply.proposal) {
        // 工具建议不是澄清记录，不作为下一次请求的可重放动作。
        clarifications.value = []
        clarificationTarget = null
        if (reply.proposal.kind === 'generate_video') {
          // 生成建议已由服务端保存；在项目创作卡片中确认，不伪装成本地编辑或增加撤销。
          editor.onGenerationPrepared()
          generationSource.value = null
          if (instruction.value.trim() === text) instruction.value = ''
          return
        }
        pending.value = {
          clipId: clipId!,
          instruction: text,
          history,
          snapshot: captured as EditorSnapshot, // 非生成建议已由HTTP入口限制为素材编辑。
          proposal: reply.proposal,
          status: 'pending',
        }
        if (reply.proposal.kind === 'add_video_captions') captionDrafts.value = reply.proposal.subtitles.map(s => ({ ...s }))
      } else {
        const current = source ? editor.getProjectContext() : editor.getSnapshot() ?? editor.getProjectContext()
        if (!current || !sameSnapshot(captured, current)) {
          message.value = ''
          observation.value = null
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
    if (!canUseProposal.value) return
    const item = pending.value!
    if (item.proposal.kind === 'trim_video') await editor.previewRange(item.proposal.range)
    else if (item.proposal.kind === 'add_video_captions') {
      isPreviewingCaptions.value = true
      await editor.previewRange(item.snapshot.range)
    }
  }

  function stopCaptionPreview() {
    isPreviewingCaptions.value = false
    editor.stopPreview()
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
    } else if (item.proposal.kind === 'add_video_captions') {
      stopCaptionPreview()
      const subtitles = editor.insertSubtitles(captionDrafts.value.map(s => ({ ...s, text: s.text.trim() })))
      if (!subtitles) { error.value = '未能批量添加字幕，请检查编辑器状态和字幕数量'; return }
      // 实际回执保留用户改稿后的内容；原生工具调用仍保留模型原稿，不篡改它。
      result = { status: 'applied', subtitles, revision: editor.getRevision() }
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
        summaryError.value = `结果说明暂不可用，${item.proposal.kind === 'add_subtitle' || item.proposal.kind === 'add_video_captions' ? '字幕已添加' : item.proposal.kind === 'trim_project_with_subtitle' ? '组合编辑已应用' : '裁剪已应用'}，仍可撤销。`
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
    isPreviewingCaptions.value = false
    pending.value = { ...pending.value, status: 'discarded' }
  }

  onBeforeUnmount(cancelRequests)
  return {
    instruction,
    generationSource,
    firstFrameAssetId,
    isFirstFrameBlocked,
    setFirstFrame,
    beginGenerationRevision,
    isPlanning,
    clarifications,
    clarificationLimitReached,
    message,
    observation,
    error,
    pending,
    captionDrafts,
    captionDraftError,
    previewSubtitles,
    isPreviewingCaptions,
    stopCaptionPreview,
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

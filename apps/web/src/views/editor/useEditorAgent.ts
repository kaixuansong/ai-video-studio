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
  instruction: string // 产生这条建议的用户原话，应用后连同实际结果回传。
  history: ClarificationTurn[] // 同一目标的澄清问答，不是工程撤销历史。
  snapshot: EditorSnapshot // 请求时的素材、范围和版本，用于判断建议是否过期。
  proposal: Exclude<NonNullable<EditorAgentReply['proposal']>, { kind: 'generate_video' }> // 已校验的本地编辑建议；新视频生成走项目创作卡片。
  status: 'pending' | 'applied' | 'discarded' // 防止同一建议被反复应用。
  appliedRevision?: number // 应用成功后的版本，用来识别用户后续又做了修改。
}

// 裁剪和字幕共用建议生命周期，工程数据及历史仍归EditorPage，不另建Agent执行框架。
export function useEditorAgent(editor: {
  getSelectedClipId: () => string | null // 当前视频片段，区分同一素材的不同引用。
  getRevision: () => number // 页面当前编辑版本，撤销也递增。
  getSnapshot: () => EditorSnapshot | null // 已选素材可编辑时的完整上下文。
  getProjectContext: () => ProjectCreationSnapshot | null // 已保存项目身份，空项目也可请求创作。
  isDragging: () => boolean // 交互未结束时，不与AI应用同时修改工程。
  applyRange: (range: TrimRange) => boolean // 当前视频片段裁剪，接页面setTrimRange。
  applyProjectRange: (range: TrimRange) => ProjectTrimResult | null // 按成片时间裁剪三轨。
  applyProjectWithSubtitle: (range: TrimRange, subtitle: SubtitleInput) => ProjectSubtitleResult | null // 裁成片并添加字幕，合为一次历史。
  insertSubtitle: (input: SubtitleInput) => Subtitle | null // 添加一条字幕并返回实际对象。
  insertSubtitles: (inputs: SubtitleInput[]) => Subtitle[] | null // 批量字幕一次提交，返回实际对象。
  previewRange: (range: TrimRange) => Promise<void> // 临时试听建议，不修改正式工程。
  stopPreview: () => void // 退出临时预览。
  onGenerationPrepared: () => void // 新生成方案已保存，通知页面刷新创作卡片。
}) {
  // 输入与澄清：只属于当前页面，不进入工程JSON或撤销栈。
  const instruction = ref('') // 输入框当前文字，等待期间的新输入不能被旧回复清空。
  const generationSource = shallowRef<EditorGenerationSource | null>(null) // 明确引用的旧生成方案，不默认取最新视频。
  // 输入草稿不属于工程；新建议落库后，它的首帧不会再跟随这里变化。
  const firstFrameAssetId = ref<string | null>(null)
  const isFirstFrameBlocked = ref(false) // 图片上传中或无效时，阻止携带未就绪首帧发送。
  const isPlanning = ref(false) // 正在等待建议，用于按钮反馈和禁止重复提交。
  const clarifications = ref<ClarificationTurn[]>([]) // 同一目标下已完成的问答。
  // 澄清可以属于片段，也可以属于空项目；不借用其他目标的旧问答。
  let clarificationTarget: { clipId: string | null; snapshot: EditorContext } | null = null
  const clarificationLimitReached = computed(() => clarifications.value.length >= MAX_CLARIFICATION_TURNS) // 澄清上限提示。
  const message = ref('') // 本次建议或追问的说明，不表示已经执行。
  const observation = shallowRef<EditorAgentReply['observation'] | null>(null) // 本次真实媒体理解的依据，可能没有。
  const error = ref('') // 请求建议或应用本地编辑的错误。
  const pending = shallowRef<PendingEdit | null>(null) // 用户确认前保留的建议及应用状态。
  // 草稿独立于工程和模型原始调用，修改文字/时间不产生保存或撤销记录。
  const captionDrafts = ref<SubtitleInput[]>([])
  const isPreviewingCaptions = ref(false) // 是否把字幕草稿临时叠到预览画面。
  const summary = ref('') // 应用后模型对真实编辑回执的说明。
  const summaryError = ref('') // 说明失败与编辑失败分开，不能因此回滚已成功的编辑。
  const isSummarizing = ref(false) // 正在生成结果说明，不是正在生成视频。
  let requestNumber = 0 // 每次清理递增，忽略旧目标的异步回包。
  let planController: AbortController | null = null // 取消建议请求的前端等待。
  let summaryController: AbortController | null = null // 取消结果说明的前端等待，不撤销已应用编辑。

  // 请求后的工程或选择已变化时，旧建议只能查看，不能再应用。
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
  // 字幕草稿校验集中在这里；按钮状态和错误展示共用结果。
  const captionDraftError = computed(() => pending.value?.proposal.kind === 'add_video_captions' &&
    !areValidCaptionDrafts(captionDrafts.value, pending.value.snapshot)
    ? '每句需1～200字，位于所选片段的成片范围内，时长至少0.1秒，按序且不重叠；整条字幕轨最多100条。' : '')
  // 预览和应用共用一个可用条件，点击函数不再重复检查相同的状态。
  const canUseProposal = computed(
    () =>
      pending.value?.status === 'pending' &&
      !isStale.value &&
      !captionDraftError.value &&
      !editor.isDragging() &&
      !isPlanning.value,
  )
  // 只构造预览用字幕；确认时才由页面生成正式字幕ID并提交历史。
  const previewSubtitles = computed<Subtitle[]>(() => isPreviewingCaptions.value && canUseProposal.value
    ? captionDrafts.value.map((subtitle, index) => ({ ...subtitle, id: `caption-draft-${index}`, fontSize: 36, color: '#ffffff' })) : [])
  const hasEditedAfterApply = computed( // 提醒结果说明对应旧版本，不代表后续编辑后的状态。
    () =>
      pending.value?.status === 'applied' &&
      editor.getRevision() !== pending.value.appliedRevision,
  )

  // 取消网络等待并作废旧回包；不会撤回供应商已发生的推理费用。
  function cancelRequests() {
    requestNumber++
    planController?.abort()
    summaryController?.abort()
    planController = null
    summaryController = null
    isPlanning.value = false
    isSummarizing.value = false
  }

  // 切换目标或重新开始时清理本次会话；保留输入文字和首帧选择。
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

  // “基于此方案修改”只准备输入引用，发送后才请求新建议。
  function beginGenerationRevision(source: EditorGenerationSource) {
    reset()
    // 只准备本地引用，保留用户尚未发送的文字；不请求模型、不生成、不修改工程。
    generationSource.value = { ...source }
    firstFrameAssetId.value = source.firstFrameAssetId ?? null
  }

  // 替换或移除首帧，保留来源方案，但旧建议不能再沿用。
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

  // 发送当前目标和冻结快照：回复要么继续澄清，要么保存待应用编辑／新生成方案。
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

  // 仅预览片段范围或字幕草稿，不提交工程、不增加历史。
  async function preview() {
    if (!canUseProposal.value) return
    const item = pending.value!
    if (item.proposal.kind === 'trim_video') await editor.previewRange(item.proposal.range)
    else if (item.proposal.kind === 'add_video_captions') {
      isPreviewingCaptions.value = true
      await editor.previewRange(item.snapshot.range)
    }
  }

  // 隐藏字幕草稿并恢复正式预览，草稿文本仍可继续修改。
  function stopCaptionPreview() {
    isPreviewingCaptions.value = false
    editor.stopPreview()
  }

  // 确认后调用页面编辑入口，再上报真实回执；结果说明失败不重做编辑。
  async function apply() {
    if (!canUseProposal.value) return
    const item = pending.value!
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
      result = { status: 'applied', subtitle, revision: editor.getRevision() }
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

  // 放弃待应用建议；原工程没有变化，不需要补一条撤销。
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

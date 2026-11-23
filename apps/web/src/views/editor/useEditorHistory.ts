import { computed, ref, type Ref } from 'vue'
import type { AudioClip, ProjectAsset, Subtitle } from '@/shared/api/editorProjects'
import type { SourceClip } from './projectTimeline'

// 已在工程读取入口补齐默认值，内部快照不再重复兼容旧JSON。
export type EditorState = {
  assets: ProjectAsset[] // 工程引用的素材信息，不包含视频文件本身。
  clips: SourceClip[] // 按成片顺序排列的视频片段，范围使用原素材秒数。
  selectedClipId: string | null // 恢复历史时一并恢复的视频片段选择。
  subtitles: Subtitle[] // 字幕内容、样式和成片时间。
  audioClips: AudioClip[] // 音乐片段的素材范围、成片位置和音量。
}

// 复制可编辑对象，防止后续修改污染保存签名、历史或待提交的副本。
export function copyEditorState(state: EditorState): EditorState {
  return {
    assets: state.assets.map(asset => ({ ...asset })),
    clips: state.clips.map(clip => ({ ...clip })),
    selectedClipId: state.selectedClipId,
    subtitles: state.subtitles.map(subtitle => ({ ...subtitle, ...(subtitle.position ? { position: { ...subtitle.position } } : {}) })),
    audioClips: state.audioClips.map(audio => ({ ...audio })),
  }
}

// 一次正式操作的前后状态；不记录鼠标移动过程或网络请求状态。
type EditorChange = { before: EditorState; after: EditorState }

// state始终是父页面的同一个ref；本模块只持有历史快照，不管理媒体或网络。
// apply负责把快照应用到页面（含复制、递增版本及媒体协调）。
export function useEditorHistory(state: Ref<EditorState>, apply: (snapshot: EditorState, preserveAgent?: boolean) => void) {
  const undoStack = ref<EditorChange[]>([]) // 已提交的操作，撤销取最后一条。
  const redoStack = ref<EditorChange[]>([]) // 已撤销的操作，重做取最后一条。
  const canUndo = computed(() => undoStack.value.length > 0) // 页面按钮的历史可用状态。
  const canRedo = computed(() => redoStack.value.length > 0)

  // 手工编辑和AI应用共用此入口；preserveAgent供需要继续上报AI回执的操作使用。
  function commit(nextState: EditorState, preserveAgent = false) {
    const before = copyEditorState(state.value), after = copyEditorState(nextState)
    apply(after, preserveAgent)
    undoStack.value.push({ before, after })
    redoStack.value = [] // 撤销后新编辑进入新分支，旧重做失效。
  }
  // 恢复上一次操作前的工程，不调用模型，也不删除原始素材。
  function undo() {
    const change = undoStack.value[undoStack.value.length - 1]
    if (!change) return
    apply(change.before)
    undoStack.value.pop() // 应用成功后才移动记录。
    redoStack.value.push(change)
  }
  // 恢复已撤销操作的结果；新的正式编辑会让此分支失效。
  function redo() {
    const change = redoStack.value[redoStack.value.length - 1]
    if (!change) return
    apply(change.after)
    redoStack.value.pop()
    undoStack.value.push(change)
  }
  // 切换工程等场景只清历史，不在这里修改工程内容。
  function clear() {
    undoStack.value = []
    redoStack.value = []
  }
  return { commit, undo, redo, clear, canUndo, canRedo }
}

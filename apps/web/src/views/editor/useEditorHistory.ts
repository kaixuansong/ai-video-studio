import { computed, ref, type Ref } from 'vue'
import type { AudioClip, ProjectAsset, Subtitle } from '@/shared/api/editorProjects'
import type { SourceClip } from './projectTimeline'

// 已在工程读取入口补齐默认值，内部快照不再重复兼容旧JSON。
export type EditorState = {
  assets: ProjectAsset[]
  clips: SourceClip[]
  selectedClipId: string | null
  subtitles: Subtitle[]
  audioClips: AudioClip[]
}

export function copyEditorState(state: EditorState): EditorState {
  return {
    assets: state.assets.map(asset => ({ ...asset })),
    clips: state.clips.map(clip => ({ ...clip })),
    selectedClipId: state.selectedClipId,
    subtitles: state.subtitles.map(subtitle => ({ ...subtitle, ...(subtitle.position ? { position: { ...subtitle.position } } : {}) })),
    audioClips: state.audioClips.map(audio => ({ ...audio })),
  }
}

type EditorChange = { before: EditorState; after: EditorState }

// state始终是父页面的同一个ref；本模块只持有历史快照，不管理媒体或网络。
// apply负责把快照应用到页面（含复制、递增版本及媒体协调）。
export function useEditorHistory(state: Ref<EditorState>, apply: (snapshot: EditorState, preserveAgent?: boolean) => void) {
  const undoStack = ref<EditorChange[]>([])
  const redoStack = ref<EditorChange[]>([])
  const canUndo = computed(() => undoStack.value.length > 0)
  const canRedo = computed(() => redoStack.value.length > 0)

  function commit(nextState: EditorState, preserveAgent = false) {
    const before = copyEditorState(state.value), after = copyEditorState(nextState)
    apply(after, preserveAgent)
    undoStack.value.push({ before, after })
    redoStack.value = [] // 撤销后新编辑进入新分支，旧重做失效。
  }
  function undo() {
    const change = undoStack.value[undoStack.value.length - 1]
    if (!change) return
    apply(change.before)
    undoStack.value.pop() // 应用成功后才移动记录。
    redoStack.value.push(change)
  }
  function redo() {
    const change = redoStack.value[redoStack.value.length - 1]
    if (!change) return
    apply(change.after)
    redoStack.value.pop()
    undoStack.value.push(change)
  }
  function clear() {
    undoStack.value = []
    redoStack.value = []
  }
  return { commit, undo, redo, clear, canUndo, canRedo }
}

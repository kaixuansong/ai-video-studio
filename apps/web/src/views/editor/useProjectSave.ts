import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRouter, type RouteLocationNormalized } from 'vue-router'
import { saveEditorProject, type EditorProject, type ProjectInput } from '@/shared/api/editorProjects'

// 只管理保存与离页提醒；工程内容、名称和项目加载仍归EditorPage。
export function useProjectSave(editor: {
  project: Ref<EditorProject | null>
  error: Ref<string>
  getInput: () => ProjectInput
  canSave: () => boolean
  isImporting: () => boolean
  getLoadNumber: () => number
}) {
  const router = useRouter()
  const isSaving = ref(false)
  const autosavePaused = ref(false)
  const savedSignature = ref('')
  const signature = computed(() => {
    const { name, snapshot } = editor.getInput()
    // 选择和元数据不是内容修改；缺省原声音量与显式100%等价。
    return JSON.stringify({ name, assets: snapshot.assets!.map(a => ({ id: a.id, name: a.name })),
      clips: snapshot.clips.map(c => ({ ...c, volume: c.volume ?? 1 })),
      subtitles: snapshot.subtitles, audioClips: snapshot.audioClips })
  })
  const isDirty = computed(() => signature.value !== savedSignature.value)
  const saveStatus = computed(() => isSaving.value ? '保存中…' : isDirty.value ? '未保存' : editor.project.value ? '已保存' : '尚未保存项目')

  function markSaved() { savedSignature.value = signature.value }
  function resetSaveState() {
    isSaving.value = false
    autosavePaused.value = false
    markSaved()
  }

  async function saveProject() {
    if (isSaving.value || !editor.canSave()) return
    editor.error.value = ''
    const input = editor.getInput()
    if (!input.name || input.name.length > 80) {
      editor.error.value = '请输入1～80字的项目名称'
      autosavePaused.value = true
      return
    }
    const number = editor.getLoadNumber(), captured = signature.value, existing = editor.project.value
    isSaving.value = true
    try {
      const saved = await saveEditorProject(input, existing ? { id: existing.id, version: existing.version } : undefined)
      // 异步期间可能已换工程；这不是对同步已知数据的重复判空。
      if (number !== editor.getLoadNumber()) return
      editor.project.value = saved
      savedSignature.value = captured // 只确认提交的A；请求期间新改的B仍未保存。
      autosavePaused.value = false
      if (!existing) await router.replace({ name: 'project-editor', params: { projectId: saved.id } })
    } catch (error) {
      if (number === editor.getLoadNumber()) {
        editor.error.value = error instanceof Error ? error.message : '保存失败，请重试'
        autosavePaused.value = true
      }
    } finally {
      if (number === editor.getLoadNumber()) isSaving.value = false
    }
  }

  watch([signature, () => editor.project.value?.id, isSaving, editor.canSave, autosavePaused],
    (_values, _previous, onCleanup) => {
      if (!editor.project.value || isSaving.value || !editor.canSave() || autosavePaused.value || !isDirty.value) return
      // A、B都未保存时，内容变化也要重置计时；保存中只等待，不排中间快照。
      const timer = window.setTimeout(() => { void saveProject() }, 1000)
      onCleanup(() => window.clearTimeout(timer))
    })

  const hasPendingWork = computed(() => isDirty.value || isSaving.value || editor.isImporting())
  function canLeave() {
    return !hasPendingWork.value || window.confirm('存在未保存的编辑或进行中的操作，确定离开？')
  }
  function confirmNavigation(to: RouteLocationNormalized) {
    // 首次保存只更新同一个项目的地址，不能把自己当作离开工程。
    const project = editor.project.value
    return project && project.id === to.params.projectId ? true : canLeave()
  }
  onBeforeRouteLeave(confirmNavigation)
  onBeforeRouteUpdate(confirmNavigation)
  function beforeUnload(event: BeforeUnloadEvent) {
    if (hasPendingWork.value) { event.preventDefault(); event.returnValue = '' }
  }
  onMounted(() => window.addEventListener('beforeunload', beforeUnload))
  onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))

  return { isSaving, autosavePaused, isDirty, saveStatus, saveProject, markSaved, resetSaveState, canLeave }
}

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { defineComponent, ref, shallowRef } from 'vue'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { saveEditorProject, type EditorProject, type ProjectInput } from '@/shared/api/editorProjects'
import { useProjectSave } from '../useProjectSave'

const navigation = vi.hoisted(() => ({
  replace: vi.fn<() => Promise<void>>(),
  guards: [] as Array<(to: { params: Record<string, string> }) => boolean>,
}))
vi.mock('vue-router', () => ({ useRouter: () => ({ replace: navigation.replace }),
  onBeforeRouteLeave: (guard: (to: { params: Record<string, string> }) => boolean) => navigation.guards.push(guard),
  onBeforeRouteUpdate: (guard: (to: { params: Record<string, string> }) => boolean) => navigation.guards.push(guard),
}))
vi.mock('@/shared/api/editorProjects', () => ({ saveEditorProject: vi.fn<typeof saveEditorProject>() }))

let page: VueWrapper | undefined
beforeEach(() => {
  vi.useFakeTimers()
  navigation.guards = []
  navigation.replace.mockResolvedValue()
  vi.mocked(saveEditorProject).mockImplementation(async (input, existing) => ({
    ...input, id: existing?.id ?? 'p', version: (existing?.version ?? 0) + 1,
  }))
})
afterEach(() => { page?.unmount(); vi.useRealTimers(); vi.restoreAllMocks(); vi.clearAllMocks() })

function open() {
  const snapshot: ProjectInput['snapshot'] = { assetId: null, assets: [], clips: [], selectedClipId: null, subtitles: [], audioClips: [] }
  const name = ref('A'), error = ref(''), project = shallowRef<EditorProject | null>({ id: 'p', name: 'A', version: 1, snapshot })
  let loadNumber = 0, save!: ReturnType<typeof useProjectSave>
  page = mount(defineComponent({ setup() {
    save = useProjectSave({ project, error, getInput: () => ({ name: name.value, snapshot }),
      canSave: () => true, isImporting: () => false, getLoadNumber: () => loadNumber })
    save.resetSaveState()
    return () => null
  } }))
  return { save, name, project, error, snapshot, switchProject: () => { loadNumber++ } }
}
function pendingSave() {
  let finish!: (project: EditorProject) => void
  vi.mocked(saveEditorProject).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  return (project: EditorProject) => finish(project)
}

it('A保存期间修改B，旧回执只确认A，再用新version自动保存最新B', async () => {
  const { save, name, project, snapshot } = open()
  const finish = pendingSave()
  const request = save.saveProject()
  name.value = 'B'
  finish({ id: 'p', name: 'A', version: 2, snapshot })
  await request
  expect(save.isDirty.value).toBe(true)
  expect(project.value?.version).toBe(2)
  await vi.advanceTimersByTimeAsync(1000)
  expect(vi.mocked(saveEditorProject).mock.calls[1]).toEqual([{ name: 'B', snapshot }, { id: 'p', version: 2 }])
  expect(save.isDirty.value).toBe(false)
})

it('切工程后忽略旧保存回执，不覆盖新工程身份和保存状态', async () => {
  const { save, project, name, snapshot, switchProject } = open()
  const finish = pendingSave()
  const request = save.saveProject()
  switchProject()
  name.value = '新工程'
  project.value = { id: 'q', name: '新工程', version: 5, snapshot }
  save.resetSaveState()
  finish({ id: 'p', name: 'A', version: 2, snapshot })
  await request
  expect(project.value.id).toBe('q')
  expect(save.isDirty.value).toBe(false)
  expect(save.isSaving.value).toBe(false)
})

it('保存冲突暂停自动提交，手动成功可恢复，未保存草稿仍有离页提醒', async () => {
  const { save, project, name, error } = open()
  vi.mocked(saveEditorProject).mockRejectedValueOnce(new Error('项目已被更新'))
  name.value = 'B'
  await save.saveProject()
  expect(error.value).toBe('项目已被更新')
  expect(save.autosavePaused.value).toBe(true)
  await vi.advanceTimersByTimeAsync(2000)
  expect(saveEditorProject).toHaveBeenCalledTimes(1)
  await save.saveProject()
  expect(save.autosavePaused.value).toBe(false)
  expect(save.isDirty.value).toBe(false)
  expect(navigation.guards[0]!({ params: { projectId: 'p' } })).toBe(true)

  project.value = null
  name.value = '未保存草稿'
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
  expect(navigation.guards[0]!({ params: {} })).toBe(false)
  expect(confirm).toHaveBeenCalledTimes(1)
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  await flushPromises()
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import EditorPage from '../EditorPage.vue'
import { readAssetMetadata } from '../assetMetadata'
import { getVideoTask } from '@/shared/api/videoTasks'
import { getEditorProject, getEditorProjectList, saveEditorProject } from '@/shared/api/editorProjects'
vi.mock('@/shared/api/videoTasks', () => ({ getVideoTask: vi.fn<typeof getVideoTask>() }))
vi.mock('../assetMetadata', () => ({ readAssetMetadata: vi.fn() }))
vi.mock('@/shared/api/editorProjects', async original => ({
  ...await original<typeof import('@/shared/api/editorProjects')>(),
  getEditorProject: vi.fn<typeof getEditorProject>(), getEditorProjectList: vi.fn<typeof getEditorProjectList>(), saveEditorProject: vi.fn<typeof saveEditorProject>(),
}))
let page: VueWrapper | undefined
beforeEach(() => {
  setActivePinia(createPinia())
  vi.resetAllMocks()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.mocked(getEditorProjectList).mockResolvedValue([])
  vi.mocked(getVideoTask).mockResolvedValue({ taskId: 'task-a', assetId: 'asset-a', status: 'succeeded', duration: 5, videoUrl: null, errorMessage: null })
  vi.mocked(readAssetMetadata).mockResolvedValue({ duration: 5, width: 1280, height: 720 })
})
afterEach(() => { page?.unmount(); page = undefined; vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function open(path: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/editor', component: EditorPage },
    { path: '/editor/:taskId', component: EditorPage },
    { path: '/projects/:projectId/editor', name: 'project-editor', component: EditorPage },
  ] })
  await router.push(path)
  page = mount(RouterView, { global: { plugins: [router], stubs: {
    AssetThumbnail: true, TimelineThumbnails: true,
    LazyProjectPreview: {
      template: '<div />',
      methods: { pause() {} },
      mounted() { this.$emit('status', { ready: true, playing: false, seeking: false, preparing: false }) },
    },
  } } })
  await flushPromises()
  return router
}
describe('真实路由下的新建与保存地址切换', () => {
  it('未保存编辑可阻止切换项目；原页面与数据保留', async () => {
    const router = await open('/editor')
    await page!.get('.project-toolbar input').setValue('尚未保存')
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await router.push('/projects/other/editor')
    expect(router.currentRoute.value.path).toBe('/editor')
    expect(confirm).toHaveBeenCalledOnce()
    expect(getEditorProject).not.toHaveBeenCalled()
  })
  it('已经在/editor时仍能新建，确认后重置名称', async () => {
    await open('/editor')
    await page!.get('.project-toolbar input').setValue('原草稿')
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await page!.findAll('button').find(b => b.text() === '新建项目')!.trigger('click')
    await flushPromises()
    expect(page!.get('.project-toolbar input').element).toHaveProperty('value', '未命名项目')
    expect(getEditorProjectList).toHaveBeenCalledTimes(2)
  })
  it('新项目离开到同样没有projectId的入口时，也必须检查未保存内容', async () => {
    const router = await open('/editor')
    await page!.get('.project-toolbar input').setValue('未保存草稿')
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    await router.push('/editor/task-b')
    expect(router.currentRoute.value.path).toBe('/editor')
    expect(getVideoTask).not.toHaveBeenCalled()
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  })
  it('首次保存切换路由记录时不阻断自己，也不丢保存期间的新编辑', async () => {
    const router = await open('/editor/task-a')
    expect(readAssetMetadata).toHaveBeenCalledWith('asset-a', expect.any(AbortSignal))
    expect(page!.findAll('.video-clip')).toHaveLength(1)
    let finish!: (value: Awaited<ReturnType<typeof saveEditorProject>>) => void
    vi.mocked(saveEditorProject).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await page!.findAll('button').find(b => b.text() === '保存项目')!.trigger('click')
    const submitted = vi.mocked(saveEditorProject).mock.calls[0]![0]
    await page!.get('.project-toolbar input').setValue('保存期间改名')
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    finish({ id: 'new', version: 1, ...submitted })
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/projects/new/editor')
    expect(page!.get('.project-toolbar input').element).toHaveProperty('value', '保存期间改名')
    expect(page!.get('.project-toolbar').text()).toContain('未保存')
    expect(confirm).not.toHaveBeenCalled()
    expect(getEditorProject).not.toHaveBeenCalled()
  })
})

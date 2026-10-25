<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue'
import { useRouter, useRoute, RouterLink, onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { getVideoTask } from '@/shared/api/videoTasks'
import { getAssetFileUrl, uploadEditorVideo } from '@/shared/api/assets'
import { getEditorProject, getEditorProjectList, saveEditorProject, getSnapshotAssets, type EditorProject, type ProjectSnapshot, type ProjectAsset } from '@/shared/api/editorProjects'
import { readAssetDuration } from './assetMetadata'
import { isValidTrimRange } from '@/shared/api/editorAgent'
import { useTrimAgent } from './useTrimAgent'
import {
  buildProjectClips,
  locateProjectTime,
  getProjectTime,
} from './projectTimeline'
import { useClipReorder } from './useClipReorder'

const router = useRouter()
const route = useRoute()

// taskId只用于兼容旧的“生成结果进入编辑”入口；独立项目不需要它。
const taskId = computed(() => typeof route.params.taskId === 'string' ? route.params.taskId : '')
const assetId = ref('')
const taskAssetId = ref('') // 只有这个素材可以沿用旧taskId校验。
const savedProject = shallowRef<EditorProject | null>(null)
const projectName = ref('未命名项目')
const isSaving = ref(false)
const isUploading = ref(false)
const projectError = ref('')
const savedSignature = ref('')
const projectList = ref<Awaited<ReturnType<typeof getEditorProjectList>>>([])
const newDraftNumber = ref(0)
let restoreSnapshot: ProjectSnapshot | null = null
let pendingSourceTime = 0
let metadataController: AbortController | null = null
// 加载/失败是运行态，不放进撤销快照或项目JSON。
const assetLoadState = ref<Record<string, 'loading' | 'ready' | 'error'>>({})
// 单调递增的编辑版本，不是撤销栈长度。撤销也增加版本，避免旧AI响应“复活”。
const editRevision = ref(0)
let loadNumber = 0

// 任务接口的加载状态
const isLoading = ref(true)
const loadError = ref('')

// 视频元素与播放地址
const videoElement = ref<HTMLVideoElement | null>(null)
const videoSrc = ref('')

// 视频文件自身的状态
const isMediaReady = ref(false)
const videoError = ref('')
const totalDuration = ref(0)
const currentTime = ref(0)

// 编辑数据：记录原素材中要保留的起止秒数，不修改视频文件或原始总时长。
// 例如原片5秒，保留1～4秒：trimStart=1，trimEnd=4，clipDuration=3。

const trimError = ref('')

type TrimRange = { start: number; end: number }

type VideoClip={
    // 片段自己的ID。同一个资产以后可以被引用多次，所以不能拿assetId代替。
  id: string

  // 引用哪个已经保存的视频资产。
  assetId: string

  // 从原视频的哪个位置开始取，单位：秒。
  sourceStart: number

  // 取到原视频的哪个位置结束，单位：秒。
  sourceEnd: number
}
// 定义类型
type EditorState = {
  assets: ProjectAsset[]
  clips: VideoClip[]
  selectedClipId: string | null
}
// 正式编辑数据只保存在这里，不再另外维护一份trimStart/trimEnd。定义响应式变量
const editorState = ref<EditorState>({
  assets: [],
  clips: [],
  selectedClipId: null,
})
function projectInput() {
  return { name: projectName.value.trim(), snapshot: {
    assetId: editorState.value.assets[0]?.id ?? null, ...copyEditorState(editorState.value),
  } }
}
function signature() {
  const input = projectInput()
  // 单纯选择片段不是内容编辑，不因此显示“未保存”。
  // 时长是媒体事实，不因首次读取旧项目元数据而误标为用户改动。
  return JSON.stringify({ name: input.name, assets: input.snapshot.assets.map(a => ({ id: a.id, name: a.name })), clips: input.snapshot.clips })
}
const isDirty = computed(() => signature() !== savedSignature.value)
const saveStatus = computed(() => isSaving.value ? '保存中…' : isDirty.value ? '未保存' : savedProject.value ? '已保存' : '尚未保存项目')

async function saveProject() {
  if (isSaving.value || isUploading.value || isLoading.value || isTimelineInteracting.value ||
    (!!assetId.value && !isMediaReady.value)) return
  projectError.value = ''
  const input = projectInput()
  if (!input.name || input.name.length > 80) { projectError.value = '请输入1～80字的项目名称'; return }
  const number = loadNumber
  const captured = signature()
  const existing = savedProject.value
  isSaving.value = true
  try {
    const saved = await saveEditorProject(input, existing ? { id: existing.id, version: existing.version } : undefined)
    if (number !== loadNumber) return
    savedProject.value = saved
    // 保存期间可以继续剪辑，只把“提交的那份内容”标为已保存。
    savedSignature.value = captured
    if (!existing) await router.replace({ name: 'project-editor', params: { projectId: saved.id } })
  } catch (error) {
    if (number === loadNumber) projectError.value = error instanceof Error ? error.message : '保存失败，请重试'
  } finally {
    if (number === loadNumber) isSaving.value = false
  }
}

async function uploadVideo(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || isUploading.value || isSaving.value || isLoading.value || isTimelineInteracting.value) return
  if (editorState.value.assets.length >= 10) { projectError.value = '当前项目最多加入10份视频素材'; return }
  if (editorState.value.clips.length >= 200) { projectError.value = '当前时间线最多200个片段'; return }
  const number = loadNumber
  isUploading.value = true
  projectError.value = ''
  loadError.value = ''
  videoError.value = ''
  try {
    const asset = await uploadEditorVideo(file)
    if (number !== loadNumber) return
    if (!editorState.value.clips.length) {
      // 首素材保持原来的初始化方式，不制造一条可撤销的“初始化”。
      editorState.value.assets = [{ id: asset.id, name: file.name.slice(0, 80) || '上传视频', duration: null }]
      activateClipSource({ id: '', assetId: asset.id, sourceStart: 0, sourceEnd: 0 }, 0)
    } else {
      assetLoadState.value[asset.id] = 'loading'
      metadataController = new AbortController()
      const duration = await readAssetDuration(asset.id, metadataController.signal)
      if (number !== loadNumber) return
      assetLoadState.value[asset.id] = 'ready'
      // 读取成功后才提交；失败不改原时间线，也不清空原来的重做记录。
      const next = copyEditorState(editorState.value)
      const clip = { id: crypto.randomUUID(), assetId: asset.id, sourceStart: 0, sourceEnd: duration }
      next.assets.push({ id: asset.id, name: file.name.slice(0, 80) || '上传视频', duration })
      next.clips.push(clip)
      next.selectedClipId = clip.id
      commitEditorChange(next)
    }
  } catch (error) {
    if (number === loadNumber) projectError.value = error instanceof Error ? error.message : '上传失败'
  } finally {
    if (number === loadNumber) { isUploading.value = false; metadataController = null }
  }
}

function assetName(id: string) {
  return editorState.value.assets.find(a => a.id === id)?.name ?? '视频素材'
}

function addAssetClip(id: string) {
  if (!isMediaReady.value || isTimelineInteracting.value || isUploading.value || editorState.value.clips.length >= 200) return
  const asset = editorState.value.assets.find(a => a.id === id)
  if (!asset?.duration) return
  const next = copyEditorState(editorState.value)
  const clip = { id: crypto.randomUUID(), assetId: id, sourceStart: 0, sourceEnd: asset.duration }
  next.clips.push(clip)
  next.selectedClipId = clip.id
  commitEditorChange(next)
}

// 选择片段只切换“当前播放器资源”，不能重建整个项目的片段数组。
function activateClipSource(clip: VideoClip, time = clip.sourceStart) {
  if (assetId.value === clip.assetId && isMediaReady.value && !videoError.value) {
    if (videoElement.value) videoElement.value.currentTime = time
    currentTime.value = time
    return
  }
  videoElement.value?.pause()
  trimAgent.reset()
  clearTrimDrag()
  clipReorder.cancel()
  pendingSourceTime = time
  isMediaReady.value = false
  currentTime.value = 0
  totalDuration.value = 0
  videoError.value = ''
  assetId.value = clip.assetId
  assetLoadState.value[clip.assetId] = 'loading'
  videoSrc.value = getAssetFileUrl(clip.assetId)
}

function canLeave() {
  return !(isDirty.value || isSaving.value || isUploading.value) || window.confirm('存在未保存的编辑或进行中的操作，确定离开？')
}
function newProject() {
  if (!taskId.value && !route.params.projectId) {
    // 已经在/editor时，导航到相同地址不会触发路由监听。
    if (canLeave()) newDraftNumber.value++
  } else {
    void router.push('/editor')
  }
}
onBeforeRouteLeave(to => {
  if (savedProject.value && to.params.projectId === savedProject.value.id) return true
  return canLeave()
})
onBeforeRouteUpdate(to => {
  // 首次保存更新地址时，不清空页面、不拦截自己。
  if (savedProject.value && to.params.projectId === savedProject.value.id) return true
  return canLeave()
})
function beforeUnload(event: BeforeUnloadEvent) {
  if (isDirty.value || isSaving.value || isUploading.value) { event.preventDefault(); event.returnValue = '' }
}
window.addEventListener('beforeunload', beforeUnload)
// 一次编辑操作，记录修改前后完整的编辑内容。用于撤销和重做。
type EditorChange = {
  before: EditorState
  after: EditorState
}
// 从片段列表中找到当前选中的片段。
// 还没加载视频时，列表为空，所以可能返回null。
const selectedClip = computed(() => {
  return (
    editorState.value.clips.find(
      clip => clip.id === editorState.value.selectedClipId,
    ) ?? null
  )
})

// 暂时保留旧变量名，作为选中片段的只读视图。
// 这样原来的预览、拖拽和Agent读取代码不需要同时全部改名。
const trimStart = computed(() => {
  return selectedClip.value?.sourceStart ?? 0
})

const trimEnd = computed(() => {
  return selectedClip.value?.sourceEnd ?? 0
})


type TrimDrag = {
  edge: 'start' | 'end'
  pointerId: number
  handle: HTMLElement
  startX: number
  timelineWidth: number
  // 按下时，这条时间轴表示多少秒。
  // 拖动过程中固定比例，避免手柄移动忽快忽慢。
  // 原视频可能5秒，但成片只剩3秒。同样移动100像素，应该按照当前成片轴换算，而不是始终按照原视频5秒换算。
  axisDuration: number
  originalRange: TrimRange
  originalTime: number
}

const timelineElement = ref<HTMLElement | null>(null)
// 正式范围仍是trimStart/trimEnd。移动指针只改草稿，松手后才统一提交。
const trimDraft = ref<TrimRange | null>(null)
// shallowRef只跟踪整个拖动记录的替换，不需要把DOM元素等内部字段变成响应式。
const trimDrag = shallowRef<TrimDrag | null>(null)
let suppressTimelineClick = false
const clipReorder = reactive(useClipReorder({
  canStart: () =>
    isMediaReady.value &&
    !!videoElement.value &&
    !trimDrag.value && !isUploading.value,

  getClips: () => projectClips.value,
  getTimeline: () => timelineElement.value,
  getRevision: () => editRevision.value,

  prepare: id => {
    // 必须在进入排序状态前选择，否则会被互斥判断拦住。
    selectClip(id)
    stopRangePreview()

    const video = videoElement.value
    video?.pause()

    if (video) {
      currentTime.value = video.currentTime
    }
  },

  onActivate: () => {
    // 拖动结束后，浏览器可能补发click。
    // 不能让这个click又触发一次时间线定位。
    suppressTimelineClick = true
  },

  commit: moveClipTo,
}))

// 导入期间也暂时锁住编辑，避免“拖拽草稿尚未结束，导入又提交了正式状态”。
const isTimelineInteracting = computed(() =>
  !!trimDrag.value || clipReorder.isPending || isUploading.value,
)
function startClipReorder(event: PointerEvent, id: string) {
  if (event.button !== 0 || !event.isPrimary) return
  const clip = editorState.value.clips.find(c => c.id === id)
  if (!clip || isTimelineInteracting.value) return
  if (clip.assetId !== assetId.value || !isMediaReady.value) {
    // 不对尚未加载的新资源启动排序：先选中并加载，再允许拖动。
    selectClip(id)
    return
  }
  clipReorder.start(event, id)
}
const displayedRange = computed(() => trimDraft.value ?? {
  start: trimStart.value,
  end: trimEnd.value,
})
const minimumClipDuration = computed(() => Math.min(0.1, totalDuration.value))

// 添加撤销和重做记录
// 撤销栈：记录每次修改的"前后状态"
const undoStack=ref<EditorChange[]>([])
//  重做栈：记录被撤销的修改
const redoStack=ref<EditorChange[]>([])
// 尚未加载视频，或者正在拖动时，不允许撤销和重做,撤销的条件
const canUndo=computed(()=>{
  return (
    isMediaReady.value &&
    !isTimelineInteracting.value &&
    undoStack.value.length > 0
  )
})
const canRedo=computed(()=>{
    return (
    isMediaReady.value &&
    !isTimelineInteracting.value &&
    redoStack.value.length > 0
  )
})

// 当前选中片段在数组中的位置。
// 没有找到时，findIndex返回-1。
const selectedClipIndex = computed(() => {
  return editorState.value.clips.findIndex(
    clip => clip.id === editorState.value.selectedClipId,
  )
})

// 不是第一段时，才可以前移。
const canMoveClipEarlier = computed(() => {
  return (
    isMediaReady.value &&
    !isTimelineInteracting.value &&
    selectedClipIndex.value > 0
  )
})

// 存在选中片段，并且不是最后一段时，才可以后移。
const canMoveClipLater = computed(() => {
  const index = selectedClipIndex.value

  return (
    isMediaReady.value &&
    !isTimelineInteracting.value &&
    index >= 0 &&
    index < editorState.value.clips.length - 1
  )
})


// 播放状态与裁剪数据分开：停止预览不会清空用户选好的范围。
const isPreviewing = ref(false)
// 播放约束与正式裁剪分离，AI建议可以试听，但不能先改正式数据再假装“只是预览”。
const activePreviewRange = shallowRef<TrimRange | null>(null)
const previewSource = ref<
  'selection' | 'agent' | 'project' | null
>(null)

// 本次播放的片段快照与当前索引。
// 这是播放状态，不是编辑内容，不进入撤销历史。
const projectPreview = shallowRef<{
  clips: VideoClip[]
  index: number
} | null>(null)
const previewError = ref('')
let previewFrameId: number | null = null
// play()是异步的；用编号避免上一次播放的失败覆盖新一次预览。
let previewRequestId = 0
// 媒体时间读回值可能比拖拽计算值少几位小数；允许1毫秒误差，避免反复seek卡住。
// 这是浏览器媒体时间的容差，不是修改裁剪数据，也不同于范围校验的浮点容差。
const mediaTimeTolerance = 0.001

const trimAgent = reactive(useTrimAgent({
  getSelectedClipId: () => selectedClip.value?.id ?? null,
  getSnapshot: () => isMediaReady.value && selectedClip.value ? {
    ...(savedProject.value && getSnapshotAssets(savedProject.value.snapshot).some(a => a.id === assetId.value)
      ? { projectId: savedProject.value.id }
      : taskId.value && taskAssetId.value === assetId.value ? { taskId: taskId.value } : {}),
    assetId: assetId.value, duration: totalDuration.value,
    revision: editRevision.value, range: { start: trimStart.value, end: trimEnd.value },
  } : null,
  isDragging: () => isTimelineInteracting.value,
  applyRange: range => {
    videoElement.value?.pause()
    return setTrimRange(range.start, range.end)
  },
  previewRange: range => playRange(range, 'agent'),
  stopPreview: stopRangePreview,
}))

const clipDuration = computed(() => displayedRange.value.end - displayedRange.value.start)

// 正式成片布局，由正式片段数据计算。
// 不保存另一份可修改的项目位置，避免两套数据不同步。
const projectClips = computed(() => {
  return buildProjectClips(editorState.value.clips)
})

// 成片总时长，等于所有保留片段的时长之和。
const projectDuration = computed(() => {
  const clips = projectClips.value
  return clips[clips.length - 1]?.projectEnd ?? 0
})
const hasMultipleSources = computed(() => new Set(editorState.value.clips.map(c => c.assetId)).size > 1)

// 拖动时使用按下瞬间的比例。
// 正常状态使用最新成片总时长。
const timelineAxisDuration = computed(() => {
  return trimDrag.value?.axisDuration ?? projectDuration.value
})
// 把片段转换为可绘制的数据
const timelineClips = computed(() => {
  const axis = timelineAxisDuration.value

  if (axis <= 0) return []

  // 当前选中 B，则：
// - A：isSelected = false。
// - B：isSelected = true。

  return projectClips.value.map(clip => {
    const isSelected =
      clip.id === editorState.value.selectedClipId
// 只有正在被操作的选中片段，才使用草稿；其他片段继续显示正式数据。
    const range =
      isSelected && trimDraft.value
        ? trimDraft.value
        : {
            start: clip.sourceStart,
            end: clip.sourceEnd,
          }

    // 正常状态：range.start等于sourceStart，
    // 所以绘制起点就是projectStart。
    //
    // 拖动状态：只移动当前片段的草稿边缘，
    // 其他片段暂时不动；松手提交后再重新紧邻排列。
    const draftStart =
      clip.projectStart + (range.start - clip.sourceStart)

    return {
      id: clip.id,
      sourceName: assetName(clip.assetId),
      isSelected,
      duration: range.end - range.start,

      style: {
        left: `${draftStart / axis * 100}%`,
        width: `${(range.end - range.start) / axis * 100}%`,
        zIndex: isSelected ? 2 : 1,
      },
    }
  })
})

// 刻度改为成片时间，不再是原素材时间。
const timelineMarks = computed(() => {
  return Array.from({ length: 5 }, (_, index) => ({
    position: index / 4 * 100,
    time: timelineAxisDuration.value * index / 4,
  }))
})

// 当前播放器位置，对应成片的哪一秒。把播放器进度转换为成片进度
const currentProjectTime = computed<number | null>(() => {
  const clip = projectClips.value.find(
    item => item.id === editorState.value.selectedClipId,
  )

  if (!isMediaReady.value || !clip || clip.assetId !== assetId.value || !Number.isFinite(currentTime.value)) {
    return null
  }
// 获取本次使用的有效范围
  const range = trimDraft.value ?? {
    start: clip.sourceStart,
    end: clip.sourceEnd,
  }

  // 原生播放器仍能查看完整素材。
  // 如果正在查看当前片段之外的素材，
  // 就不存在有效的“当前片段内成片位置”。查看片段之外的原视频时，不制造假的成片位置
  if (
    currentTime.value < range.start - mediaTimeTolerance ||
    currentTime.value > range.end + mediaTimeTolerance
  ) {
    return null
  }

  if (trimDrag.value) {
    // 拖动中沿用原位草稿的坐标，让播放头跟随裁剪边缘。
    return (
      clip.projectStart +
      currentTime.value -
      clip.sourceStart
    )
  }

  return getProjectTime(
    projectClips.value,
    clip.id,
    currentTime.value,
  )
})

// 查看片段外的源视频时，不显示一个假的成片播放头。
const showProjectPlayhead = computed(() => {
  const time = currentProjectTime.value

  return (
    time !== null &&
    time >= 0 &&
    time <= timelineAxisDuration.value
  )
})
// 把成片时间换算为播放头的屏幕位置
const playheadPercent = computed(() => {
  const axis = timelineAxisDuration.value

  if (!showProjectPlayhead.value || axis <= 0) {
    return 0
  }

  const percent =
    (currentProjectTime.value ?? 0) / axis * 100

  return Math.max(0, Math.min(100, percent))
})
// 项目入口读取编辑快照；只有兼容旧入口时，才查询生成任务。
watch(
  [() => route.params.taskId, () => route.params.projectId, newDraftNumber],
  async () => {
    const routeProjectId = typeof route.params.projectId === 'string' ? route.params.projectId : ''
    if (routeProjectId && savedProject.value?.id === routeProjectId) return
    // 每次加载使用不同编号。
    // 如果用户切换任务，旧请求即使晚回来，也不能覆盖新任务。
    const number = ++loadNumber
    metadataController?.abort()
    metadataController = null

    // 清理上一个任务的建议、预览和拖拽状态。
    trimAgent.reset()
    stopRangePreview()
    clearTrimDrag()
    // 切任务不一定卸载页面，旧排序手势也必须结束。
    clipReorder.cancel()
    videoElement.value?.pause()

    isLoading.value = true
    isMediaReady.value = false
    loadError.value = ''
    videoError.value = ''
    videoSrc.value = ''
    assetId.value = ''
    taskAssetId.value = ''
    editorState.value = { assets: [], clips: [], selectedClipId: null }
    undoStack.value = []
    redoStack.value = []
    savedProject.value = null
    projectName.value = '未命名项目'
    projectError.value = ''
    isSaving.value = false
    isUploading.value = false
    restoreSnapshot = null
    pendingSourceTime = 0
    assetLoadState.value = {}
    projectList.value = []
    savedSignature.value = signature()

    try {
      if (routeProjectId) {
        const project = await getEditorProject(routeProjectId)
        if (number !== loadNumber) return
        savedProject.value = project
        projectName.value = project.name
        restoreSnapshot = project.snapshot
        // 在媒体就绪前也保留已保存的快照，不被完整片段初始化覆盖。
        editorState.value = copyEditorState({ ...project.snapshot, assets: getSnapshotAssets(project.snapshot) })
        savedSignature.value = signature()
        const selected = editorState.value.clips.find(c => c.id === editorState.value.selectedClipId) ?? editorState.value.clips[0]
        if (selected) activateClipSource(selected)
        else if (project.snapshot.assetId) activateClipSource({ id: '', assetId: project.snapshot.assetId, sourceStart: 0, sourceEnd: 0 })
        return
      }
      if (!taskId.value) {
        try {
          const list = await getEditorProjectList()
          if (number === loadNumber) projectList.value = list
        } catch {
          if (number === loadNumber) projectError.value = '项目列表暂不可用，仍可上传视频；请确认后端及数据库迁移已就绪'
        }
        return
      }
      // 查询本地任务，取得状态与已保存的资产ID。
      const task = await getVideoTask(taskId.value)

      // 请求期间已经切换任务或离开页面，忽略本次结果。
      if (number !== loadNumber) return

      if (task.status !== 'succeeded') {
        loadError.value = '视频尚未生成成功，暂时不能进入编辑'
        return
      }

      if (!task.assetId) {
        loadError.value = '视频已生成，但尚未保存为资产，暂时不能编辑'
        return
      }

      assetId.value = task.assetId
      taskAssetId.value = task.assetId
      editorState.value.assets = [{ id: task.assetId, name: '生成视频', duration: null }]
      assetLoadState.value[task.assetId] = 'loading'

      // 使用已保存的本地视频，不使用方舟临时地址。
      // 地址赋值后，video元素才开始加载媒体。
      videoSrc.value = getAssetFileUrl(task.assetId)
    } catch (error) {
      if (number !== loadNumber) return

      loadError.value = routeProjectId ? '读取编辑项目失败，请返回后重试' : '读取视频任务失败，请返回后重试'
      console.error('读取编辑器视频失败', error)
    } finally {
      // 成功、失败或提前return，都需要结束本次加载。
      // 但旧请求不能关闭新请求的加载提示。
      if (number === loadNumber) {
        isLoading.value = false
      }
    }
  },
  {
    // watch默认只响应变化。
    // 加上immediate，首次打开页面也会执行一次。
    immediate: true,
  },
)

onBeforeUnmount(() => {
  loadNumber++
  metadataController?.abort()
  // 离开编辑器后不再检查播放位置，也不让旧play()结果修改页面状态。
  stopRangePreview()
  clearTrimDrag()
  clipReorder.cancel()
  window.removeEventListener('beforeunload', beforeUnload)
})

// 读取视频文件的真实时长
function handleLoadedMetadata(event?: Event) {
  if (event && event.currentTarget !== videoElement.value) return
  trimAgent.reset()
  stopRangePreview()
  isMediaReady.value = false
  clearTrimDrag()
  clipReorder.cancel()
  const video = videoElement.value

  if (!video) {
    return
  }

  if (!Number.isFinite(video.duration) || video.duration <= 0 || video.duration > 3600) {
    assetLoadState.value[assetId.value] = 'error'
    videoError.value = '无法读取视频时长，请检查视频文件（最长1小时）'
    return
  }

  totalDuration.value = video.duration
  currentTime.value = video.currentTime

  // 每份素材只用自己的实际时长校验，不能拿A的时长验证B。
  if (editorState.value.clips.some(c => c.assetId === assetId.value &&
    !isValidTrimRange({ start: c.sourceStart, end: c.sourceEnd }, video.duration))) {
    assetLoadState.value[assetId.value] = 'error'
    videoError.value = '保存的片段超出当前素材范围，未覆盖原项目，请检查素材'
    return
  }
  const initializing = !!restoreSnapshot || !editorState.value.clips.length
  const asset = editorState.value.assets.find(a => a.id === assetId.value)
  if (asset) asset.duration = video.duration
  assetLoadState.value[assetId.value] = 'ready'
  if (!editorState.value.clips.length) {
    // 只有首次导入素材，才建立完整片段；已保存项目走上面的恢复分支。
    const initialClip: VideoClip = {
      id: crypto.randomUUID(),
      assetId: assetId.value,
      sourceStart: 0,
      sourceEnd: video.duration,
    }
    editorState.value = {
      assets: editorState.value.assets,
      clips: [initialClip],
      selectedClipId: initialClip.id,
    }
  }
  restoreSnapshot = null

  // 新素材初始化也要让之前的编辑版本失效。
  if (initializing) editRevision.value++

  // 初始化不是用户编辑，不应该进入撤销历史。
  if (initializing) { undoStack.value = []; redoStack.value = [] }

  trimError.value = ''
  isMediaReady.value = true
  // 切源后才能定位；loadedmetadata之前写currentTime可能失败或作用于旧文件。
  if (pendingSourceTime) {
    video.currentTime = pendingSourceTime
    currentTime.value = pendingSourceTime
  }
  pendingSourceTime = 0
}

// 创建一份独立的编辑快照。
// 需要保留一份不被后续修改影响的数据时
// 这适用于裁剪、分割等操作：先准备下一份状态，再统一提交，避免修改一半就被页面读取到。场景2：保存撤销历史
function copyEditorState(state: EditorState): EditorState {
  return {
    assets: state.assets.map(asset => ({ ...asset })),
    selectedClipId: state.selectedClipId,
    clips: state.clips.map(clip => ({
      ...clip,
    })),
  }
}

// 将一份已知有效的内部快照应用到页面。
// 需要把一份已有状态恢复到页面时,场景1：用户点击撤销,场景2：用户点击重做,场景3：一次新编辑正式生效
function applyEditorState(state: EditorState) {
  stopRangePreview()

  // 再复制一次，避免正式数据与历史记录共用可修改的对象。
  editorState.value = copyEditorState(state)

  // 版本只往前走。
// 撤销虽然恢复旧内容，但也是一次新发生的状态变化，不能恢复旧版本号。
  editRevision.value++
  const selected = selectedClip.value
  if (selected && selected.assetId !== assetId.value) activateClipSource(selected)
}

// 用户完成了一次新的有效编辑时,场景1：人工裁剪提交,场景2：拖拽松手,场景3：用户确认应用 AI 建议,场景4：以后分割片段
function commitEditorChange(nextState: EditorState) {
  const before = copyEditorState(editorState.value)
  const after = copyEditorState(nextState)

  applyEditorState(after)

  undoStack.value.push({
    before,
    after,
  })

  // 撤销后又进行了新编辑，就进入了新分支，旧重做记录失效。
  redoStack.value = []
}


// 所有修改范围的入口共用这套校验，后续拖拽手柄也可以调用。
// 校验全部通过后才提交两个边界，失败时保留用户之前的有效选择。检查范围是否合法，然后提交选中片段的修改。
function setTrimRange(start: number, end: number) {
  const clip = selectedClip.value

  // 没有准备好、正在拖动，或者没有选中片段时，不接受正式修改。
  if (!isMediaReady.value || isTimelineInteracting.value || !clip) {
    return false
  }

  trimError.value = ''

  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    trimError.value = '裁剪时间无效'
    return false
  }

  if (start < 0 || end > totalDuration.value) {
    trimError.value = '裁剪范围不能超出原视频'
    return false
  }

  if (start >= end) {
    trimError.value = '起点必须早于终点'
    return false
  }

  const minimumDuration = minimumClipDuration.value

  // 保留之前的浮点容差，避免4.1 - 4略小于0.1而被误判。
  const timeTolerance =
    Number.EPSILON * Math.max(1, totalDuration.value) * 4

  if (end - start + timeTolerance < minimumDuration) {
    trimError.value = `保留时长不能少于 ${minimumDuration} 秒`
    return false
  }

  // 即使范围相同，也结束当前预览，保持原来的交互行为。
  stopRangePreview()

  // 没有真实变化就直接成功返回：
  // 不增加版本、不生成空历史，也不清空重做分支。
  if (clip.sourceStart === start && clip.sourceEnd === end) {
    return true
  }

  // 先复制，准备修改的副本，暂时不改页面正式数据。editorState 是当前版本，nextState 是准备替换它的新版本。
  // 如果先修改正式数据，再记录撤销历史，原来的 0～5秒 可能已经被覆盖，无法正确得到 before。
  const nextState = copyEditorState(editorState.value)

  const targetClip = nextState.clips.find(item => item.id === clip.id)

  if (!targetClip) {
    return false
  }

  // 只修改选中片段，其他片段以后也不会被顺带覆盖。
  targetClip.sourceStart = start
  targetClip.sourceEnd = end

  // 校验全部通过，才一次性提交正式修改和历史记录。
  commitEditorChange(nextState)

  return true
}
// 分割函数
function splitSelectedClip() {
  const video = videoElement.value
  const clip = selectedClip.value

  // 函数内部也要检查，不能只依赖按钮disabled。
  if (!video || !isMediaReady.value || isTimelineInteracting.value || !clip) {
    return
  }

  trimError.value = ''

  // 先暂停，再读取视频实际播放位置。
  // currentTime这个ref可能还停留在上一次timeupdate的值。
  video.pause()
  const splitTime = video.currentTime
  currentTime.value = splitTime

  const leftRange = {
    start: clip.sourceStart,
    end: splitTime,
  }

  const rightRange = {
    start: splitTime,
    end: clip.sourceEnd,
  }

  // 复用已有校验：
  // 两段都必须在原视频范围内，并且满足最短时长。
  // 在片段端点、片段之外分割，都会被拒绝。
  if (
    !isValidTrimRange(leftRange, totalDuration.value) ||
    !isValidTrimRange(rightRange, totalDuration.value)
  ) {
    trimError.value =
      `请将播放头移到选中片段内部，分割后每段至少保留 ${minimumClipDuration.value} 秒`
    return
  }

  // 先在副本里准备结果，不直接改正式列表。
  const nextState = copyEditorState(editorState.value)

  const index = nextState.clips.findIndex(item => item.id === clip.id)
  if (index === -1) return

  // 左片段保留原ID。
  const leftClip: VideoClip = {
    ...clip,
    sourceEnd: splitTime,
  }

  // 右片段引用同一个视频文件，但需要独立的片段ID。
  const rightClip: VideoClip = {
    ...clip,
    id: crypto.randomUUID(),
    sourceStart: splitTime,
  }

  // 从index位置删除原来的一个片段，再插入左右两个片段。
  nextState.clips.splice(index, 1, leftClip, rightClip)

  // 分割后继续选中左片段。
  nextState.selectedClipId = leftClip.id

  // 整次分割只提交一次，因此只产生一条撤销记录。
  commitEditorChange(nextState)
}

// targetIndex是移动后的最终位置。
function moveClipTo(clipId: string, targetIndex: number) {
  const video = videoElement.value

  if (
    !video ||
    !isMediaReady.value ||
    isTimelineInteracting.value
  ) {
    return
  }

  const index = editorState.value.clips.findIndex(
    clip => clip.id === clipId,
  )

  if (
    index < 0 ||
    !Number.isInteger(targetIndex) ||
    targetIndex < 0 ||
    targetIndex >= editorState.value.clips.length ||
    index === targetIndex
  ) {
    return
  }

  const nextState = copyEditorState(editorState.value)
  const clip = nextState.clips[index]

  if (!clip) return

  nextState.clips.splice(index, 1)
  nextState.clips.splice(targetIndex, 0, clip)

  video.pause()
  currentTime.value = video.currentTime

  trimError.value = ''
  previewError.value = ''

  // 按钮移动和拖拽排序，共用历史提交。
  commitEditorChange(nextState)
}

// 原按钮不变，只负责计算要移动到哪里。
function moveSelectedClip(direction: -1 | 1) {
  const id = editorState.value.selectedClipId
  if (!id) return

  moveClipTo(id, selectedClipIndex.value + direction)
}

// 片段选择函数
function selectClip(clipId: string) {
  if (isLoading.value || isTimelineInteracting.value) return

  const clip = editorState.value.clips.find(item => item.id === clipId)
  const video = videoElement.value

  if (!clip) return

  // 重复点击当前片段，不打断正在进行的预览或AI请求。
  if (clip.id === editorState.value.selectedClipId && isMediaReady.value) return

  stopRangePreview()
  video?.pause()

  // 清除上一片段的建议，并停止接收它尚未返回的响应。
  // 不能让针对A片段的建议出现在B片段上。
  trimAgent.reset()

  editorState.value.selectedClipId = clip.id

  trimError.value = ''
  previewError.value = ''

  // 选择片段后，把画面定位到它在原素材中的起点。
  activateClipSource(clip)
}

// 撤销逻辑
function undoTrim() {
  if (!canUndo.value) return

  const change = undoStack.value[undoStack.value.length - 1]
  if (!change) return

  videoElement.value?.pause()

  // 恢复整个编辑状态，而不只是两个时间值。
  applyEditorState(change.before)

  // 恢复成功后，再把记录移动到重做栈。
  undoStack.value.pop()
  redoStack.value.push(change)
}

function redoTrim() {
  if (!canRedo.value) return

  const change = redoStack.value[redoStack.value.length - 1]
  if (!change) return

  videoElement.value?.pause()

  applyEditorState(change.after)

  redoStack.value.pop()
  undoStack.value.push(change)
}

function setTrimStart() {
  const video = videoElement.value
  if (!video || !isMediaReady.value || isTimelineInteracting.value) {
    return
  }

  // 先暂停，再读视频的实际位置，避免使用上次timeupdate留下的旧时间。
  video.pause()
  currentTime.value = video.currentTime
  setTrimRange(video.currentTime, trimEnd.value)
}

function setTrimEnd() {
  const video = videoElement.value
  if (!video || !isMediaReady.value || isTimelineInteracting.value) {
    return
  }

  video.pause()
  currentTime.value = video.currentTime
  setTrimRange(trimStart.value, video.currentTime)
}

function resetTrim() {
  // 只恢复选择范围；不会重载视频、删除资产或重新发起生成请求。
  setTrimRange(0, totalDuration.value)
}

function startTrimDrag(event: PointerEvent, edge: 'start' | 'end') {
  const video = videoElement.value
  const handle = event.currentTarget//获取当前的button，会区分左还是右
  const width = timelineElement.value?.getBoundingClientRect().width ?? 0
  // 只接受主指针的左键；第二根手指不能接管正在进行的拖动。
  if (!video || !isMediaReady.value || isTimelineInteracting.value ||
    event.button !== 0 || !event.isPrimary || width <= 0 ||
    !(handle instanceof HTMLElement)) return

  try {
    // 指针捕获：即使鼠标移出手柄，后续move/up仍交给这个手柄处理。
    handle.setPointerCapture(event.pointerId)
  } catch {
    trimError.value = '未能开始拖动，请重新按住手柄'
    return
  }

  stopRangePreview()
  video.pause()
  currentTime.value = video.currentTime
  trimError.value = ''
  previewError.value = ''
  suppressTimelineClick = true
  trimDrag.value = {
    edge,
    pointerId: event.pointerId,
    handle,
    startX: event.clientX,
    timelineWidth: width,
    // 固定本次手势使用的时间比例。
    axisDuration: projectDuration.value,
    originalRange: { start: trimStart.value, end: trimEnd.value },
    originalTime: video.currentTime,
  }
  trimDraft.value = { ...trimDrag.value.originalRange }
  window.addEventListener('keydown', handleDragKeydown)
  window.addEventListener('blur', cancelDragFromWindow)
  // 缩放窗口会改变“像素与秒”的比例，取消本次拖动比沿用旧坐标更明确。
  window.addEventListener('resize', cancelDragFromWindow)
}

function updateTrimDrag(event: PointerEvent) {
  const drag = trimDrag.value
  const video = videoElement.value
  if (!drag || !video || event.pointerId !== drag.pointerId) return

  // 始终基于按下时的范围计算，避免多次move累加产生漂移。
  // 例如500px表示5秒：移动100px就对应1秒，不受按在手柄哪一点影响。
  const deltaSeconds =
  (event.clientX - drag.startX) /
  drag.timelineWidth *
  drag.axisDuration
  const range = { ...drag.originalRange }
  if (drag.edge === 'start') {
    range.start = Math.max(0, Math.min(range.end - minimumClipDuration.value,
      range.start + deltaSeconds))
  } else {
    range.end = Math.min(totalDuration.value, Math.max(range.start + minimumClipDuration.value,
      range.end + deltaSeconds))
  }
  // 拖过边界时停在合法边缘，不持续弹错，也不让两端交叉。
  trimDraft.value = range
  video.currentTime = drag.edge === 'start' ? range.start : range.end
  currentTime.value = video.currentTime
}

function finishTrimDrag(event: PointerEvent) {
  if (!trimDrag.value || event.pointerId !== trimDrag.value.pointerId) return
  // 使用松手位置再算一次，避免漏掉最后一次位移。
  updateTrimDrag(event)
  const range = trimDraft.value
  clearTrimDrag()
  // 一次手势只提交一次；后续撤销记录应放在这里的提交链路，而不是move中。
  if (range) setTrimRange(range.start, range.end)
}

function cancelTrimDrag(event?: PointerEvent) {
  const drag = trimDrag.value
  if (!drag || (event && event.pointerId !== drag.pointerId)) return
  clearTrimDrag()
  // 正式范围从未被改动，丢弃草稿即可恢复；播放位置也回到拖动前。
  const video = videoElement.value
  if (video && isMediaReady.value) {
    video.currentTime = drag.originalTime
    currentTime.value = video.currentTime
  }
}

function handleDragKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') {
    event.preventDefault()
    cancelTrimDrag()
  }
}

function cancelDragFromWindow() {
  cancelTrimDrag()
}

function clearTrimDrag() {
  const drag = trimDrag.value
  // 先清状态再释放捕获：释放引发的lostpointercapture不能撤销刚提交的范围。
  trimDrag.value = null
  trimDraft.value = null
  window.removeEventListener('keydown', handleDragKeydown)
  window.removeEventListener('blur', cancelDragFromWindow)
  window.removeEventListener('resize', cancelDragFromWindow)
  if (drag?.handle.hasPointerCapture(drag.pointerId)) {
    drag.handle.releasePointerCapture(drag.pointerId)
  }
}

function stopRangePreview() {
  const wasPreviewing = isPreviewing.value
  isPreviewing.value = false
  activePreviewRange.value = null
  previewSource.value = null
  projectPreview.value = null
  previewRequestId++

  if (previewFrameId !== null) {
    cancelAnimationFrame(previewFrameId)
    previewFrameId = null
  }

  // 原生pause事件也会调用这里，先清状态，避免重复暂停。
  if (wasPreviewing) {
    videoElement.value?.pause()
  }
}
// 每次点击都从成片开头播放，暂不做暂停后续播。
function previewProject() {
  if (!isMediaReady.value || isTimelineInteracting.value || isPreviewing.value) return
  if (hasMultipleSources.value) {
    previewError.value = '本轮支持多素材逐片段预览，跨文件自动连播将在下一步接入'
    return
  }

  const clips = editorState.value.clips.map(clip => ({ ...clip }))
  if (!clips.length) return

  // 当前只支持同一个资产拆出的多个片段。
  if (clips.some(clip =>
    clip.assetId !== assetId.value ||
    !isValidTrimRange(
      { start: clip.sourceStart, end: clip.sourceEnd },
      totalDuration.value,
    )
  )) {
    previewError.value = '当前成片包含无法预览的片段'
    return
  }

  stopRangePreview()
  previewError.value = ''
  projectPreview.value = { clips, index: 0 }
  previewSource.value = 'project'
  isPreviewing.value = true

  // playProjectClip在首次await前就会设置好播放范围。
  void playProjectClip(0)
  checkPreviewFrame()
}

// 切换到指定片段，并从它的素材起点播放。
async function playProjectClip(index: number) {
  const sequence = projectPreview.value
  const video = videoElement.value
  const clip = sequence?.clips[index]

  if (!sequence || !clip || !video || previewSource.value !== 'project') return

  // 先更新范围，再定位，避免媒体事件继续使用上一段的范围。
  projectPreview.value = { ...sequence, index }
  activePreviewRange.value = {
    start: clip.sourceStart,
    end: clip.sourceEnd,
  }

  if (editorState.value.selectedClipId !== clip.id) {
    trimAgent.reset()
    editorState.value.selectedClipId = clip.id
  }

  const requestId = ++previewRequestId

  try {
    video.currentTime = clip.sourceStart
    currentTime.value = video.currentTime
    await video.play()
  } catch {
    // 旧播放请求的失败不能中断新一次预览。
    if (requestId !== previewRequestId) return

    stopRangePreview()
    previewError.value = '成片预览未能继续，请重新点击预览'
  }
}

async function previewTrimRange() {
  if (isPreviewing.value) return
  await playRange({ start: trimStart.value, end: trimEnd.value }, 'selection')
}

async function playRange(range: TrimRange, source: 'selection' | 'agent') {
  const video = videoElement.value
  if (!video || !isMediaReady.value || isTimelineInteracting.value || !isValidTrimRange(range, totalDuration.value)) return

  stopRangePreview()
  previewError.value = ''
  const requestId = ++previewRequestId
  activePreviewRange.value = { ...range }
  previewSource.value = source
  isPreviewing.value = true
  video.currentTime = range.start
  currentTime.value = video.currentTime
  checkPreviewFrame()

  try {
    // 浏览器可能拒绝播放，不能只更新按钮就认为视频一定播放成功。
    await video.play()
  } catch {
    if (requestId !== previewRequestId) return
    stopRangePreview()
    previewError.value = '区间预览未能开始，请再次点击预览'
  }
}

function checkPreviewFrame() {
  previewFrameId = null
  handleTimeUpdate()
  const range = activePreviewRange.value
  if (isPreviewing.value && range) {
    // timeupdate频率较低；前台每个绘制帧检查一次，减小越过终点的延迟。
    // 时间始终读取video.currentTime，不自己累加，缓冲时也不会虚假前进。
    previewFrameId = requestAnimationFrame(checkPreviewFrame)
  }
}

function handleVideoPause(event?: Event) {
  if (event && event.currentTarget !== videoElement.value) return
  const video = videoElement.value

  if (
    previewSource.value === 'project' &&
    video &&
    (video.ended || !video.paused)
  ) {
    // 原文件结束产生的pause交给ended处理。
    // 已经恢复播放时，也忽略晚到的旧pause事件。
    return
  }

  stopRangePreview()
}

function handleVideoEnded(event?: Event) {
  if (event && event.currentTarget !== videoElement.value) return
  if (previewSource.value === 'project') {
    // 原文件末尾不一定是最后一个编辑片段。
    // 但晚到的旧ended事件不能再次切段。
    if (videoElement.value?.ended) {
      handleTimeUpdate()
    }
    return
  }

  stopRangePreview()
}

// 当视频播放进度变化时触发，同步当前播放位置
function handleTimeUpdate(event?: Event) {
  if (event && event.currentTarget !== videoElement.value) return
  const video = videoElement.value
  if (!video || !isMediaReady.value) return

  const range = activePreviewRange.value

  if (isPreviewing.value && range) {
    // 定位尚未完成时，不对过渡中的媒体状态重复切段。
    if (previewSource.value === 'project' && video.seeking) {
      currentTime.value = video.currentTime
      return
    }

    if (video.currentTime >= range.end) {
      const sequence = projectPreview.value
      const nextIndex = (sequence?.index ?? -1) + 1

      if (
        previewSource.value === 'project' &&
        sequence &&
        nextIndex < sequence.clips.length
      ) {
        // 例如A为源0～2，B为源3～5：
        // A结束就跳到源3，不播放裁掉的2～3秒。
        void playProjectClip(nextIndex)
        return
      }

      // 单区间预览，或成片最后一段：保持原来的停止行为。
      stopRangePreview()
      video.currentTime = range.end
    } else if (video.currentTime < range.start - mediaTimeTolerance) {
      video.currentTime = range.start
    }
  }

  currentTime.value = video.currentTime
}

// 添加点击定位函数
function handleTimelineClick(event: MouseEvent) {
  // 拖拽松手可能额外触发click，不能误执行定位。
  if (isTimelineInteracting.value || suppressTimelineClick) {
    suppressTimelineClick = false
    return
  }

  const video = videoElement.value
  const timeline = timelineElement.value

  if (
    isLoading.value ||
    !(timeline instanceof HTMLElement)
  ) {
    return
  }

  const rect = timeline.getBoundingClientRect()

  if (rect.width <= 0 || projectDuration.value <= 0) {
    return
  }

  // 浏览器坐标 → 时间线内部比例。
  const ratio = Math.max(
    0,
    Math.min(1, (event.clientX - rect.left) / rect.width),
  )

  // 先得到成片时间，再查找对应的片段和素材时间。
  const target = locateProjectTime(
    projectClips.value,
    ratio * projectDuration.value,
  )

  if (!target) {
    return
  }

  // 新定位需要退出旧区间预览。
  // 否则旧片段的预览限制可能把播放位置拉回去。
  stopRangePreview()
  video?.pause()

  if (editorState.value.selectedClipId !== target.clipId) {
    trimAgent.reset()
    editorState.value.selectedClipId = target.clipId
  }

  trimError.value = ''
  previewError.value = ''

  // 播放器接收素材时间，不是成片时间。
  const clip = editorState.value.clips.find(c => c.id === target.clipId)
  if (clip) activateClipSource(clip, target.sourceTime)
}


// 处理视频文件请求或解码失败
function handleVideoError(event?: Event) {
  if (event && event.currentTarget !== videoElement.value) return
  trimAgent.reset()
  clearTrimDrag()
  clipReorder.cancel()
  stopRangePreview()
  isMediaReady.value = false
  assetLoadState.value[assetId.value] = 'error'
  videoError.value = '视频加载失败，文件可能不存在或格式不受支持'
}

function backToCreate() {
  void router.push('/create')
}
</script>

<template>
  <div class="editor-page">
    <header class="editor-header">
      <button type="button" @click="backToCreate">
        返回创作
      </button>
      <div class="project-toolbar">
        <label>项目名称 <input v-model="projectName" maxlength="80" :disabled="isLoading" /></label>
        <span>{{ saveStatus }}</span>
        <button type="button" :disabled="isLoading || isSaving || isUploading || isTimelineInteracting || (!!assetId && !isMediaReady)" @click="saveProject">保存项目</button>
        <button type="button" @click="newProject">新建项目</button>
        <button type="button" disabled title="本轮只保存编辑工程，不导出视频文件">导出（未开放）</button>
      </div>
    </header>
    <div class="editor-workspace">
      <aside class="material-panel">
        <h3>项目素材</h3>
        <label class="upload-video">
          {{ isUploading ? '正在上传并读取素材…' : '上传视频（MP4 / WebM，最多100MB）' }}
          <input type="file" accept="video/mp4,video/webm,.mp4,.webm" :disabled="isLoading || isUploading || isSaving || isTimelineInteracting || editorState.assets.length >= 10" @change="uploadVideo" />
        </label>
        <p class="trim-note">最多10份视频。上传新素材会追加片段，不覆盖之前的剪辑；导入第二份素材只记一次撤销。</p>
        <ul class="project-assets">
          <li v-for="asset in editorState.assets" :key="asset.id" class="project-asset">
            <strong>{{ asset.name }}</strong>
            <span>{{ asset.duration?.toFixed(2) ?? '待读取' }} 秒 · {{ assetLoadState[asset.id] === 'loading' ? '读取中' : assetLoadState[asset.id] === 'error' ? '读取失败' : assetLoadState[asset.id] === 'ready' ? '元数据已读取' : '待验证' }}</span>
            <button type="button" :disabled="!asset.duration || !isMediaReady || isUploading || isTimelineInteracting || editorState.clips.length >= 200" @click="addAssetClip(asset.id)">再次加入时间线</button>
          </li>
        </ul>
        <p v-if="projectError" class="trim-error">{{ projectError }}</p>
        <section v-if="!assetId && projectList.length">
          <h4>已保存项目</h4>
          <p v-for="project in projectList" :key="project.id"><RouterLink :to="`/projects/${encodeURIComponent(project.id)}/editor`">{{ project.name }}</RouterLink></p>
        </section>
        <h3>Agent 裁剪助手</h3>
        <p class="trim-note">只调整当前视频的保留范围，不重新生成、不修改原文件。保存项目可恢复编辑结果，AI建议和撤销历史仅在本次页面保留。</p>
        <form class="agent-trim-form" @submit.prevent="trimAgent.propose">
          <label for="trim-instruction">描述裁剪要求</label>
          <textarea id="trim-instruction" v-model="trimAgent.instruction" rows="4" maxlength="1000"
            placeholder="例如：只保留第1到第4秒，不要重新生成"
            :disabled="!isMediaReady || isTimelineInteracting"></textarea>
          <button type="submit" :disabled="!isMediaReady || isTimelineInteracting || trimAgent.isPlanning || !trimAgent.instruction.trim()">
            {{ trimAgent.isPlanning ? '正在整理建议……' : '请求裁剪建议' }}
          </button>
          <p class="trim-note">请求会调用文本模型；只有点击“应用建议”才修改范围。</p>
        </form>
        <p v-if="trimAgent.error" class="trim-error">{{ trimAgent.error }}</p>
        <p v-if="trimAgent.message" class="agent-trim-message">{{ trimAgent.message }}</p>
        <section v-if="trimAgent.pending" class="agent-trim-proposal">
          <h4>裁剪建议</h4>
          <p>原范围：{{ trimAgent.pending.snapshot.range.start.toFixed(2) }} ～ {{ trimAgent.pending.snapshot.range.end.toFixed(2) }} 秒</p>
          <p>建议范围：{{ trimAgent.pending.proposal.range.start.toFixed(2) }} ～ {{ trimAgent.pending.proposal.range.end.toFixed(2) }} 秒</p>
          <template v-if="trimAgent.pending.status === 'pending'">
            <p v-if="trimAgent.isStale" class="trim-error">编辑状态已变化，旧建议已过期，请重新请求。</p>
            <p v-else class="trim-note">尚未应用，预览不会改正式范围或增加撤销记录。</p>
            <div class="agent-trim-actions">
              <button type="button" :disabled="!trimAgent.canUseProposal" @click="trimAgent.preview">预览建议区间</button>
              <button type="button" :disabled="!trimAgent.canUseProposal" @click="trimAgent.apply">应用建议</button>
              <button type="button" @click="trimAgent.discard">放弃建议</button>
            </div>
          </template>
          <p v-else-if="trimAgent.pending.status === 'discarded'" class="trim-note">已放弃，正式范围未因这条建议改变。</p>
          <template v-else>
            <p class="trim-note">这条建议已处理；如范围发生改变，可通过“撤销编辑”恢复。</p>
            <p v-if="trimAgent.hasEditedAfterApply" class="trim-note">此后范围已发生变化（可能已撤销）；以下只记录那次应用的结果。</p>
          </template>
          <p v-if="trimAgent.isSummarizing" class="trim-note">正在根据本次执行回执整理说明……</p>
          <p v-if="trimAgent.summary" class="agent-trim-message">{{ trimAgent.summary }}</p>
          <p v-if="trimAgent.summaryError" class="trim-error">{{ trimAgent.summaryError }}</p>
        </section>
      </aside>
      <main class="preview-panel">
        <p v-if="isLoading">
          正在读取视频信息...
        </p>

        <p v-else-if="loadError">
          {{ loadError }}
        </p>

        <p v-else-if="videoError">
          {{ videoError }}
        </p>

        <p v-else-if="!videoSrc">这是一个空项目，请先在左侧上传视频，或打开已保存项目。</p>

        <template v-else-if="videoSrc">
          <video
            :key="assetId"
            ref="videoElement"
            :src="videoSrc"
            class="preview-video"
            preload="metadata"
            :controls="isMediaReady && !isTimelineInteracting && previewSource !== 'project'"
            @loadedmetadata="handleLoadedMetadata"
            @timeupdate="handleTimeUpdate"
            @seeking="handleTimeUpdate"
            @pause="handleVideoPause"
            @ended="handleVideoEnded"
            @error="handleVideoError"
          ></video>

          <p v-if="!isMediaReady" class="preview-time">
            正在读取视频时长...
          </p>

          <p v-else class="preview-time">
            素材：
            {{ currentTime.toFixed(1) }}
            /
            {{ totalDuration.toFixed(1) }} 秒；

            成片定位：
            {{ showProjectPlayhead ? currentProjectTime?.toFixed(1) : '—' }}
            /
            {{ projectDuration.toFixed(1) }} 秒
          </p>
        </template>

        <p v-else>
          暂未找到可播放的视频
        </p>
      </main>
      <aside class="property-panel">
        <h3>裁剪范围</h3>

        <template v-if="isMediaReady">
          <p>起点：{{ displayedRange.start.toFixed(2) }} 秒</p>
          <p>终点：{{ displayedRange.end.toFixed(2) }} 秒</p>
          <p>保留时长：{{ clipDuration.toFixed(2) }} 秒</p>

          <div class="trim-actions">

            <button type="button" :disabled="isTimelineInteracting" @click="setTrimStart">
              将当前位置设为起点
            </button>
            <button type="button" :disabled="isTimelineInteracting" @click="setTrimEnd">
              将当前位置设为终点
            </button>
            <button type="button" :disabled="isTimelineInteracting" @click="resetTrim">
              恢复完整范围
            </button>
            <button
              type="button"
              :disabled="isTimelineInteracting || !selectedClip"
              @click="splitSelectedClip"
            >
              分割
            </button>
            <button
              type="button"
              :disabled="!canMoveClipEarlier"
              @click="moveSelectedClip(-1)"
            >
              前移
            </button>

            <button
              type="button"
              :disabled="!canMoveClipLater"
              @click="moveSelectedClip(1)"
            >
              后移
            </button>
            <button type="button" :disabled="!canUndo" @click="undoTrim">撤销编辑</button>
            <button type="button" :disabled="!canRedo" @click="redoTrim">重做编辑</button>
            <template v-if="!isPreviewing">
              <button
                type="button"
                :disabled="isTimelineInteracting"
                @click="previewTrimRange"
              >
                预览所选区间
              </button>

              <button
                type="button"
                :disabled="isTimelineInteracting || !editorState.clips.length || hasMultipleSources"
                @click="previewProject"
              >
                预览成片
              </button>
            </template>

            <button v-else type="button" @click="stopRangePreview">
              {{ previewSource === 'project' ? '停止成片预览' : '停止区间预览' }}
            </button>
          </div>

          <p v-if="trimError" class="trim-error">{{ trimError }}</p>
          <p v-if="previewError" class="trim-error">{{ previewError }}</p>
          <p v-if="clipReorder.error" class="trim-error">{{ clipReorder.error }}</p>
          <p v-if="hasMultipleSources" class="trim-note">本轮支持点击片段、预览所选区间；跨文件自动连播将在下一步接入。</p>
          <p v-if="isPreviewing && previewSource === 'agent'" class="trim-note">正在预览 AI 建议区间，正式裁剪范围未改变。</p>
          <p v-if="trimDrag" class="trim-note">正在预览调整，松手确认，按 Esc 取消。</p>
          <p class="trim-note">
            区间预览从起点播放，到终点自动停止。停止后可查看完整素材；保存项目后刷新可恢复，原文件不变。
          </p>
        </template>

        <p v-else>视频就绪后可以设置裁剪范围</p>
      </aside>
    </div>
    <section class="timeline-panel">
      <div class="timeline-header">
        <span>成片时间线</span>
        <span>片段按顺序拼接；列表中的范围仍为原素材时间</span>
      </div>
      <div v-if="editorState.clips.length && !isLoading" class="clip-list">
        <button
          v-for="(clip, index) in editorState.clips"
          :key="clip.id"
          type="button"
          class="clip-item"
          :title="assetName(clip.assetId)"
          :class="{ 'is-selected': clip.id === editorState.selectedClipId }"
          :disabled="isTimelineInteracting"
          @click="selectClip(clip.id)"
        >
          片段 {{ index + 1 }}：
          {{ clip.sourceStart.toFixed(2) }}～
          {{ clip.sourceEnd.toFixed(2) }} 秒
        </button>
      </div>
      <div
        v-if="editorState.clips.length && !isLoading"
        ref="timelineElement"
        class="timeline-body"
        @pointerdown="suppressTimelineClick = false"
        @click="handleTimelineClick"
      >
        <!-- 时间刻度 -->
        <div class="timeline-ruler">
          <span
            v-for="mark in timelineMarks"
            :key="mark.position"
            class="timeline-mark"
            :style="{ left: mark.position + '%' }"
          >
            {{ mark.time.toFixed(1) }}s
          </span>
        </div>

        <!-- 按成片时间绘制；源范围仍保留在片段数据中，不修改原文件。 -->
        <div class="video-track">
          <div
            v-for="(clip, index) in timelineClips"
            :key="clip.id"
            class="video-clip"
            :class="{
              'is-selected': clip.isSelected,
              'is-reordering': clipReorder.draggedClipId === clip.id,
            }"
            :style="clip.style"
            @pointerdown="startClipReorder($event, clip.id)"
          >
            <!--
              外层对应完整的时间范围。
              内层稍微向两侧缩进，只产生视觉缝隙，不改变时间数据。
            -->
            <div class="clip-surface">
              <!-- 只给选中片段显示手柄，避免相邻切点堆叠多个手柄。 -->
              <button
                v-if="clip.isSelected"
                class="trim-handle trim-handle-start"
                type="button"
                title="拖动起点"
                @pointerdown.stop.prevent="startTrimDrag($event, 'start')"
                @pointermove="updateTrimDrag"
                @pointerup="finishTrimDrag"
                @pointercancel="cancelTrimDrag"
                @lostpointercapture="cancelTrimDrag"
                @click.stop
              >│</button>

              <span class="clip-label">
                <template v-if="hasMultipleSources">{{ clip.sourceName }} · </template>
                片段 {{ index + 1 }} · {{ clip.duration.toFixed(2) }} 秒
              </span>

              <button
                v-if="clip.isSelected"
                class="trim-handle trim-handle-end"
                type="button"
                title="拖动终点"
                @pointerdown.stop.prevent="startTrimDrag($event, 'end')"
                @pointermove="updateTrimDrag"
                @pointerup="finishTrimDrag"
                @pointercancel="cancelTrimDrag"
                @lostpointercapture="cancelTrimDrag"
                @click.stop
              >│</button>
            </div>
          </div>
          <!-- 插入线不占时间，拖动中不改变正式片段顺序。 -->
          <div
            v-if="clipReorder.markerPercent !== null"
            class="clip-insert-marker"
            :style="{ left: clipReorder.markerPercent + '%' }"
          ></div>
        </div>

        <!-- 播放头 -->
        <div
          v-if="showProjectPlayhead"
          class="timeline-playhead"
          :style="{ left: playheadPercent + '%' }"
        ></div>
      </div>

      <p v-else class="timeline-empty">
        视频就绪后显示时间线
      </p>
    </section>
  </div>
</template>

<style scoped>
.project-toolbar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.project-toolbar input { width: 160px; }
.upload-video { display: block; font-size: 13px; margin-bottom: 16px; }
.upload-video input { max-width: 100%; margin-top: 8px; }
.project-assets { list-style: none; padding: 0; }
.project-asset { display: flex; flex-direction: column; gap: 6px; margin: 10px 0; padding: 10px; border: 1px solid #e2e8f0; border-radius: 6px; font-size: 12px; overflow-wrap: anywhere; }
.editor-page{
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: #f4f5f7;
}
.editor-header{
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 56px;
  padding: 0 20px;
  background: white;
  border-bottom: 1px solid #e5e7eb;
  flex-shrink: 0;
}
.editor-workspace{
  display: flex;
  flex: 1;
  min-height: 0;
}
.material-panel{
  width: 300px;
  flex-shrink: 0;
  box-sizing: border-box;
  overflow-y: auto;
  padding: 16px;
  background: white;
  border-right: 1px solid #e5e7eb;
}
.preview-panel {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 32px;
  background: #9da0a5;
}

.preview-video {
  max-width: 100%;
  max-height: 100%;
  min-height: 0;
  object-fit: contain;
  border-radius: 8px;
}

.preview-time {
  margin: 0;
  flex-shrink: 0;
  color: #333;
  font-size: 14px;
}
.property-panel{
  width: 260px;
  padding: 16px;
  background: white;
  border-left: 1px solid #e5e7eb;
  overflow-y: auto;
}
.agent-trim-form, .agent-trim-actions { display: flex; flex-direction: column; gap: 8px; }
.agent-trim-form textarea { width: 100%; box-sizing: border-box; resize: vertical; }
.agent-trim-proposal { margin-top: 16px; padding: 12px; background: #f0f7ff; border: 1px solid #c6ddfa; border-radius: 8px; }
.agent-trim-proposal p, .agent-trim-message { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; line-height: 1.6; }
.trim-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.trim-error {
  color: #dc2626;
  font-size: 13px;
}

.trim-note {
  color: #667085;
  font-size: 13px;
  line-height: 1.6;
}
.timeline-panel{
  height:220px;
  padding: 16px;
  background: white;
  border-top: 1px solid #e5e7eb;
  flex-shrink: 0;
}
.timeline-header {
  display: flex;
  justify-content: space-between;
  margin-bottom: 16px;
  font-size: 14px;
  color: #5f6672;
}

.timeline-body {
  position: relative;
  cursor: pointer;
  user-select: none;
}

.timeline-ruler {
  position: relative;
  height: 28px;
  border-bottom: 1px solid #e5e7eb;
}

.timeline-mark {
  position: absolute;
  top: 0;
  font-size: 12px;
  color: #667085;
  transform: translateX(-50%);
}

/* 首尾文字向容器内侧显示，避免超出边界 */
.timeline-mark:first-child {
  transform: none;
}

.timeline-mark:last-child {
  transform: translateX(-100%);
}

.video-track {
  position: relative;
  height: 72px;
  padding: 0;
    /* 原有样式保留，只增加这一行。 */
  overflow: hidden;
}

/* 外层：严格对应时间范围，不用margin或gap挤动位置。 */
.video-clip {
  position: absolute;
  top: 12px;
  height: 48px;
  box-sizing: border-box;
  padding: 0;
  background: transparent;
  cursor: pointer;
  touch-action: none;
}
/* 内层：负责绘制背景，左右留出视觉缝隙。 */
.clip-surface {
  position: absolute;
  inset: 0 min(2px, 10%);
  display: flex;
  align-items: center;
  box-sizing: border-box;
  border-radius: 6px;
  background: #e2e8f0;
  color: #475569;
  cursor: grab;
}
.video-clip.is-reordering .clip-surface {
  opacity: 0.55;
  cursor: grabbing;
}

.clip-insert-marker {
  position: absolute;
  top: 8px;
  bottom: 8px;
  width: 3px;
  background: #10b981;
  transform: translateX(-50%);
  pointer-events: none;
  z-index: 5;
}
.video-clip.is-selected .clip-surface {
  background: #dbeafe;
  color: #1d4ed8;
  box-shadow: inset 0 0 0 2px #3b82f6;
}

.clip-label {
  flex: 1;
  min-width: 0;
  padding: 0 10px;
  overflow: hidden;
  white-space: nowrap;
}

.trim-handle {
  position: absolute;
  top: 0;
  width: 8px;
  height: 100%;
  padding: 0;
  border: 0;
  background: #3b82f6;
  color: white;
  cursor: ew-resize;
  touch-action: none;
  z-index: 1;
}

/* 手柄放在片段内部，不再伸到相邻片段上。 */
.trim-handle-start {
  left: 0;
  right: auto;
  border-radius: 4px 0 0 4px;
}

.trim-handle-end {
  right: 0;
  left: auto;
  border-radius: 0 4px 4px 0;
}

.timeline-playhead {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: #ef4444;
  transform: translateX(-50%);
  pointer-events: none;
  z-index: 3;
}

.timeline-empty {
  color: #98a2b3;
  font-size: 14px;
}
.clip-list {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
  padding: 2px;
  overflow-x: auto;
}

.clip-item {
  flex: 0 0 auto;
  padding: 6px 10px;
  border: 1px solid #d0d5dd;
  border-radius: 6px;
  background: white;
  color: #344054;
  cursor: pointer;
}

.clip-item.is-selected {
  border-color: #3b82f6;
  background: #eff6ff;
  color: #1d4ed8;
}

.clip-item:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

</style>

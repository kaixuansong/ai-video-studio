<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { useRouter, useRoute, onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { getVideoTask } from '@/shared/api/videoTasks'
import { getAssetFileUrl, uploadEditorVideo, uploadEditorAudio, type AssetSummary } from '@/shared/api/assets'
import { getEditorProject, getEditorProjectList, saveEditorProject, getSnapshotAssets, getSnapshotAudioClips, audioClipSchema, audioClipEnd, hasAudioOverlap, subtitleSchema, type Subtitle, type EditorProject, type ProjectSnapshot, type ProjectAsset, type AudioClip } from '@/shared/api/editorProjects'
import { readAssetDuration, readAssetMetadata } from './assetMetadata'
import { isValidTrimRange, type SubtitleInput, type ProjectTrimResult, type ProjectSubtitleResult, type ProjectCreationSnapshot } from '@/shared/api/editorAgent'
import { useEditorAgent } from './useEditorAgent'
import type { EditorGenerationSource } from '@/shared/api/editorGenerations'
import { trimProjectTracks, trimProjectWithSubtitle } from './trimProject'
import {
  buildProjectClips,
  locateProjectTime,
  getProjectTime,
} from './projectTimeline'
import { useClipReorder } from './useClipReorder'
import EditorIcon from './EditorIcon.vue'
import EditorMediaPanel from './EditorMediaPanel.vue'
import AssetPicker from './AssetPicker.vue'
import EditorGenerations from './EditorGenerations.vue'
import EditorFirstFrame from './EditorFirstFrame.vue'
import TimelineThumbnails from './TimelineThumbnails.vue'
import PreviewViewport from './PreviewViewport.vue'
import SourceVideoPreview from './SourceVideoPreview.vue'
import { useEditorLayout } from './useEditorLayout'
import { useSubtitleDrag } from './useSubtitleDrag'
import { useAudioDrag } from './useAudioDrag'
import LazyProjectExport from './LazyProjectExport.vue'
import LazyProjectPreview from './LazyProjectPreview.vue'
import { createPreviewResources } from './previewResources'
import EditorInspector from './EditorInspector.vue'
import type { ExportSnapshot } from './exportProject'

const router = useRouter()
const route = useRoute()

// 页签只决定左侧显示哪个面板，不修改工程快照、AI会话或撤销历史。
// 用 v-show 保留输入草稿，切回 AI 助手时不丢失尚未提交的需求。
const activePanel = ref<'media' | 'agent' | 'subtitles'>('media')
const previewAspectRatio = ref(16 / 9)
// 素材预览是界面状态，不是选中片段，也不放进保存/撤销快照。
const assetPreview = shallowRef<{ asset: ProjectAsset; playhead: number } | null>(null)
// 对象选择只控制属性面板，不属于作品内容，也不额外制造一条撤销。
const selectedSubtitleId = ref<string | null>(null)
const subtitleError = ref('')
const selectedAudioId = ref<string | null>(null)
const timelineZoom = ref(0)
const timelineScroll = ref<HTMLElement | null>(null)
// 只记录视口几何，不属于工程内容，也不进入撤销和保存。
const timelineViewport = shallowRef({ left: 0, width: 0 })
watch([timelineScroll, timelineZoom], ([container], _, onCleanup) => {
  if (!container) { timelineViewport.value = { left: 0, width: 0 }; return }
  const measure = () => {
    timelineViewport.value = { left: container.scrollLeft, width: container.clientWidth }
  }
  // post保证缩放后的DOM宽度和浏览器收敛后的scrollLeft已生效。
  measure()
  const observer = new ResizeObserver(measure)
  observer.observe(container)
  container.addEventListener('scroll', measure, { passive: true })
  onCleanup(() => {
    observer.disconnect()
    container.removeEventListener('scroll', measure)
  })
}, { flush: 'post' })
const audioError = ref('')
const exportSnapshot = shallowRef<ExportSnapshot | null>(null)
// 编辑器只有WebAV成片预览。临时区间/AI建议也是同一引擎，不保存到工程。
const canvasPreview = shallowRef<{
  snapshot: ProjectSnapshot; start: number; number: number
  kind: 'project' | 'selection' | 'agent' | 'trim'; offset: number; autoplay: boolean
} | null>(null)
const canvasPreviewTime = ref(0)
const canvasPreviewPlayer = ref<{ toggle: () => void; pause: () => void; seek: (time: number) => void } | null>(null)
const canvasPreviewStatus = ref({ ready: false, playing: false, seeking: false, preparing: false })
const previewStageElement = ref<HTMLElement | null>(null)
const previewHoldCanvas = ref<HTMLCanvasElement | null>(null)
const holdingPreviewFrame = ref(false)
const previewResources = createPreviewResources()
let previewNumber = 0
let selectedMetadataController: AbortController | null = null
// 只缓存已读元数据，不持有video元素或解码器；同一素材重复选择不重新探测。
const sourceMetadata = new Map<string, { duration: number; width: number; height: number }>()
// 右键菜单只是本次界面状态，不进入工程快照、保存签名或撤销历史。
const timelineMenu = ref<{ x: number; y: number; kind: 'video' | 'subtitle' | 'audio' | null } | null>(null)
const timelineMenuElement = ref<HTMLElement | null>(null)

// taskId只用于兼容旧的“生成结果进入编辑”入口；独立项目不需要它。
const taskId = computed(() => typeof route.params.taskId === 'string' ? route.params.taskId : '')
const assetId = ref('')
const taskAssetId = ref('') // 只有这个素材可以沿用旧taskId校验。
const savedProject = shallowRef<EditorProject | null>(null)
const projectName = ref('未命名项目')
const isSaving = ref(false)
// 失败后暂停自动提交；只有手动保存成功才恢复，避免断网/冲突时循环请求。
const autosavePaused = ref(false)
const isUploading = ref(false)
const isAddingAsset = ref(false)
const assetPickerOpen = ref(false)
const assetPickerError = ref('')
const generationRefreshKey = ref(0)
const agentInstructionElement = ref<HTMLTextAreaElement | null>(null)
// 只有明确的首次导入才允许元数据创建完整片段；空数组本身不是初始化指令。
const initialAssetId = ref('')
const projectError = ref('')
const savedSignature = ref('')
const projectList = ref<{ id: string; name: string }[]>([])
const projectListError = ref('')
// 剪辑记录是项目导航，不属于当前视频的空态；保存成功后当前项目也立即出现在这里。
const availableProjects = computed(() => {
  const current = savedProject.value
  return current
    ? [{ id: current.id, name: current.name }, ...projectList.value.filter(p => p.id !== current.id)]
    : projectList.value
})
const newDraftNumber = ref(0)
let metadataController: AbortController | null = null
// 加载/失败是运行态，不放进撤销快照或项目JSON。
const assetLoadState = ref<Record<string, 'loading' | 'ready' | 'error'>>({})
// 单调递增的编辑版本，不是撤销栈长度。撤销也增加版本，避免旧AI响应“复活”。
const editRevision = ref(0)
let loadNumber = 0

// 任务接口的加载状态
const isLoading = ref(true)
const loadError = ref('')

// 视频文件自身的状态
const isMediaReady = ref(false)
const videoError = ref('')
const totalDuration = ref(0)
// 视频编辑使用选中片段的源时间，播放头始终以成片秒数为准。
const currentTime = computed(() => {
  const clip = projectClips.value.find(c => c.id === editorState.value.selectedClipId)
  return clip ? clip.sourceStart + canvasPreviewTime.value - clip.projectStart : 0
})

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
  // 每个片段独立控制原声；旧工程没有该字段时按1播放，0就是静音。
  volume?: number
}
// 定义类型
type EditorState = {
  assets: ProjectAsset[]
  clips: VideoClip[]
  selectedClipId: string | null
  subtitles: Subtitle[]
  audioClips: AudioClip[]
}
// 正式编辑数据只保存在这里，不再另外维护一份trimStart/trimEnd。定义响应式变量
const editorState = ref<EditorState>({
  assets: [],
  clips: [],
  selectedClipId: null,
  subtitles: [],
  audioClips: [],
})
function projectInput() {
  return { name: projectName.value.trim(), snapshot: {
    assetId: editorState.value.assets[0]?.id ?? null, ...copyEditorState(editorState.value),
  } }
}
function openVideoExport() {
  if (isLoading.value || isSaving.value || isTimelineInteracting.value || projectDuration.value <= 0) return
  stopRangePreview()
  assetPreview.value = null
  exportSnapshot.value = copyEditorState(editorState.value)
}
// 正式内容变化后重建唯一预览；保留成片位置，准备后不自动播放。
function showProjectPreview(time = canvasPreviewTime.value) {
  if (projectDuration.value > 0) retainPreviewFrame()
  else clearPreviewFrame()
  const start = Math.max(0, Math.min(time, projectDuration.value))
  canvasPreviewTime.value = start
  canvasPreviewStatus.value = { ready: false, playing: false, seeking: false, preparing: projectDuration.value > 0 }
  canvasPreview.value = projectDuration.value > 0 ? {
    snapshot: projectInput().snapshot, start, number: ++previewNumber,
    kind: 'project', offset: 0, autoplay: false,
  } : null
}
function retainPreviewFrame() {
  if (holdingPreviewFrame.value || !canvasPreviewStatus.value.ready) return
  const source = previewStageElement.value?.querySelector<HTMLCanvasElement>('.project-canvas-host canvas')
  if (!source) return // 首次打开或预览模块未就绪，没有可交接的旧画面。
  const target = previewHoldCanvas.value!
  target.width = source.width; target.height = source.height
  target.getContext('2d')!.drawImage(source, 0, 0)
  holdingPreviewFrame.value = true
}
function clearPreviewFrame() {
  if (!holdingPreviewFrame.value) return
  holdingPreviewFrame.value = false
  if (previewHoldCanvas.value) { previewHoldCanvas.value.width = 1; previewHoldCanvas.value.height = 1 }
}
function handlePreviewStatus(status: typeof canvasPreviewStatus.value) {
  canvasPreviewStatus.value = status
  // ready在实际绘制后才报告；失败也撤掉旧帧，让错误可以看见。
  if (status.ready || !status.preparing) clearPreviewFrame()
}
function handlePreviewTime(time: number) {
  const preview = canvasPreview.value
  // 裁剪临时查看的是完整源文件，播放头仍收敛在正式成片轴内。
  canvasPreviewTime.value = Math.max(0, Math.min(projectDuration.value, time + (preview?.offset ?? 0)))
}
function signature() {
  const input = projectInput()
  // 单纯选择片段不是内容编辑，不因此显示“未保存”。
  // 时长是媒体事实，不因首次读取旧项目元数据而误标为用户改动。
  // 老工程缺省音量和显式100%是同一内容；调低后再改回100%不应误标未保存。
  return JSON.stringify({ name: input.name, assets: input.snapshot.assets.map(a => ({ id: a.id, name: a.name })),
    clips: input.snapshot.clips.map(clip => ({ ...clip, volume: clip.volume ?? 1 })),
    subtitles: input.snapshot.subtitles, audioClips: input.snapshot.audioClips })
}
const isDirty = computed(() => signature() !== savedSignature.value)
const saveStatus = computed(() => isSaving.value ? '保存中…' : isDirty.value ? '未保存' : savedProject.value ? '已保存' : '尚未保存项目')

async function saveProject() {
  if (isSaving.value || !canSaveProject.value) return
  projectError.value = ''
  const input = projectInput()
  if (!input.name || input.name.length > 80) {
    projectError.value = '请输入1～80字的项目名称'
    autosavePaused.value = true
    return
  }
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
    autosavePaused.value = false
    if (!existing) await router.replace({ name: 'project-editor', params: { projectId: saved.id } })
  } catch (error) {
    if (number === loadNumber) {
      projectError.value = error instanceof Error ? error.message : '保存失败，请重试'
      autosavePaused.value = true
    }
  } finally {
    if (number === loadNumber) isSaving.value = false
  }
}

async function uploadVideo(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || isUploading.value || isSaving.value || isLoading.value || isTimelineInteracting.value ||
    (initialAssetId.value && !videoError.value)) return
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
    if (!editorState.value.assets.length) {
      // 首素材保持原来的初始化方式，不制造一条可撤销的“初始化”。
      initialAssetId.value = asset.id
      editorState.value.assets = [{ id: asset.id, name: file.name.slice(0, 80) || '上传视频', duration: null }]
      void loadSelectedAsset(asset.id)
    } else {
      assetLoadState.value[asset.id] = 'loading'
      metadataController = new AbortController()
      const duration = await readAssetDuration(asset.id, metadataController.signal)
      if (number !== loadNumber) return
      assetLoadState.value[asset.id] = 'ready'
      // 读取成功后才提交；失败不改原时间线，也不清空原来的重做记录。
      appendVideoAsset({ id: asset.id, name: file.name.slice(0, 80) || '上传视频', duration })
    }
  } catch (error) {
    if (number === loadNumber) projectError.value = error instanceof Error ? error.message : '上传失败'
  } finally {
    if (number === loadNumber) { isUploading.value = false; metadataController = null }
  }
}

// 上传第二份视频与资产库加入，共用同一个“素材＋片段”提交入口。
function appendVideoAsset(asset: ProjectAsset & { duration: number }) {
  const next = copyEditorState(editorState.value)
  const clip = { id: crypto.randomUUID(), assetId: asset.id, sourceStart: 0, sourceEnd: asset.duration }
  next.assets.push(asset)
  next.clips.push(clip)
  next.selectedClipId = clip.id
  commitEditorChange(next) // 两个数组一起提交，一次撤销就能同时恢复。
}

function openAssetPicker() {
  if (isLoading.value || isSaving.value || isTimelineInteracting.value ||
    (initialAssetId.value && !videoError.value) || editorState.value.assets.length >= 10 ||
    editorState.value.clips.length >= 200) return
  stopRangePreview()
  assetPreview.value = null
  assetPickerError.value = ''
  assetPickerOpen.value = true
}

function closeAssetPicker() {
  assetPickerOpen.value = false
  metadataController?.abort()
  metadataController = null
  isAddingAsset.value = false
}

async function addLibraryVideo(asset: AssetSummary) {
  if (!assetPickerOpen.value || isAddingAsset.value) return
  // 加入入口集中检查容量；列表展示不能代替项目自己的约束。
  if (editorState.value.assets.length >= 10 || editorState.value.clips.length >= 200) {
    assetPickerError.value = '当前项目最多10份视频素材、200个片段'
    return
  }
  if (editorState.value.assets.some(item => item.id === asset.id)) {
    assetPickerError.value = '该素材已在当前项目，请使用素材卡片上的＋再次入轨'
    return
  }
  const number = loadNumber
  const controller = new AbortController()
  metadataController = controller
  isAddingAsset.value = true
  assetPickerError.value = ''
  try {
    // 不相信列表中的名义时长；独立读取，不先替换正在编辑的播放器。
    const duration = await readAssetDuration(asset.id, controller.signal)
    if (controller.signal.aborted || number !== loadNumber) return
    assetLoadState.value[asset.id] = 'ready'
    appendVideoAsset({ id: asset.id, name: asset.name.slice(0, 80) || '视频素材', duration })
    assetPickerOpen.value = false
  } catch (error) {
    if (!controller.signal.aborted && number === loadNumber)
      assetPickerError.value = error instanceof Error ? error.message : '读取视频失败，原有时间线未改变'
  } finally {
    // 关闭后可以重新打开；旧读取的回执不能关闭新一轮读取的忙碌状态。
    if (metadataController === controller) {
      isAddingAsset.value = false
      metadataController = null
    }
  }
}

async function appendGeneratedVideo(item: { id: string; assetId: string }) {
  const projectId = savedProject.value?.id
  if (!projectId || isLoading.value || isSaving.value || isTimelineInteracting.value) return
  if (editorState.value.assets.some(asset => asset.id === item.assetId)) return
  if (editorState.value.assets.length >= 10 || editorState.value.clips.length >= 200) {
    projectError.value = '当前项目最多10份视频素材、200个片段；新视频仍保留在创作记录中'
    return
  }
  const number = loadNumber
  const controller = new AbortController()
  metadataController = controller
  isAddingAsset.value = true
  projectError.value = ''
  stopRangePreview()
  assetPreview.value = null
  try {
    const duration = await readAssetDuration(item.assetId, controller.signal)
    if (controller.signal.aborted || number !== loadNumber || savedProject.value?.id !== projectId) return
    assetLoadState.value[item.assetId] = 'ready'
    // 此刻才复制最新工程，不恢复生成前的快照；字幕、音乐和已有片段全部保留。
    appendVideoAsset({ id: item.assetId, name: 'AI生成片段', duration })
  } catch (reason) {
    if (!controller.signal.aborted && number === loadNumber)
      projectError.value = reason instanceof Error ? reason.message : '追加失败，原工程未改变'
  } finally {
    if (metadataController === controller) { isAddingAsset.value = false; metadataController = null }
  }
}

function assetName(id: string) {
  return editorState.value.assets.find(a => a.id === id)?.name ?? '视频素材'
}

async function uploadAudio(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || isLoading.value || isSaving.value || isTimelineInteracting.value || !isMediaReady.value ||
    editorState.value.audioClips.length || !editorState.value.clips.length) return
  const number = loadNumber
  stopRangePreview()
  isUploading.value = true
  projectError.value = ''
  try {
    const asset = await uploadEditorAudio(file)
    if (number !== loadNumber) return
    metadataController = new AbortController()
    const duration = await readAssetDuration(asset.id, metadataController.signal, 'audio')
    if (number !== loadNumber) return
    const next = copyEditorState(editorState.value)
    const audio: AudioClip = { id: crypto.randomUUID(), assetId: asset.id,
      name: file.name.slice(0, 80) || '背景音乐', duration, volume: 1,
      start: 0, sourceStart: 0, sourceEnd: duration }
    next.audioClips.push(audio)
    commitEditorChange(next)
    selectedSubtitleId.value = null
    selectedAudioId.value = audio.id
  } catch (error) {
    if (number === loadNumber) projectError.value = error instanceof Error ? error.message : '音频导入失败'
  } finally {
    if (number === loadNumber) { isUploading.value = false; metadataController = null }
  }
}

function selectAudio(id: string) {
  if (isLoading.value || isTimelineInteracting.value) return
  assetPreview.value = null
  stopRangePreview()
  editorAgent.reset()
  selectedSubtitleId.value = null
  selectedAudioId.value = id
  audioError.value = ''
}

function commitAudioClips(clips: AudioClip[]) {
  // 音频和视频共用工程提交，预览重建保留成片位置。
  const next = copyEditorState(editorState.value)
  next.audioClips = clips
  commitEditorChange(next)
}

function changeAudioVolume(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  const track = selectedAudio.value
  if (!track || isTimelineInteracting.value) return
  const volume = input.valueAsNumber / 100
  if (!Number.isFinite(volume) || volume < 0 || volume > 1) {
    input.value = String(Math.round(track.volume * 100))
    return
  }
  if (volume === track.volume) return
  commitAudioClips(editorState.value.audioClips.map(a => a.id === track.id ? { ...a, volume } : a))
}

function updateAudioRange(event: Event, field: 'start' | 'sourceStart' | 'sourceEnd') {
  const input = event.currentTarget as HTMLInputElement
  const track = selectedAudio.value
  if (!track || isTimelineInteracting.value) return
  const next = { ...track, [field]: input.valueAsNumber }
  const parsed = audioClipSchema.safeParse(next)
  const clips = editorState.value.audioClips.map(a => a.id === track.id ? next : a)
  if (!parsed.success || hasAudioOverlap(clips)) {
    audioError.value = '音频范围无效或与其他片段重叠；请检查位置、入点和出点'
    input.value = track[field].toFixed(2)
    return
  }
  if (next[field] === track[field]) return
  commitAudioClips(clips)
}

function deleteAudio() {
  if (!selectedAudio.value || isLoading.value || isTimelineInteracting.value) return
  // 不做波纹删除：后面的音频位置和视频轨都不变，删除处自然留下空白。
  commitAudioClips(editorState.value.audioClips.filter(a => a.id !== selectedAudioId.value))
}

function splitSelectedAudio() {
  const clip = selectedAudio.value
  if (!clip || isTimelineInteracting.value || isLoading.value || assetPreview.value) return
  stopRangePreview()
  const time = currentProjectTime.value
  if (time === null) return
  if (editorState.value.audioClips.length >= 100) { audioError.value = '音频轨最多100个片段'; return }
  // 播放头是成片秒数，先换算到原音乐；切口两侧至少各保留0.1秒。
  const sourceTime = clip.sourceStart + time - clip.start
  const tolerance = Number.EPSILON * Math.max(1, clip.sourceEnd) * 4
  if (sourceTime - clip.sourceStart + tolerance < 0.1 || clip.sourceEnd - sourceTime + tolerance < 0.1) {
    audioError.value = '请把播放头放在选中音频内部，切口两侧至少各保留0.1秒'
    return
  }
  const left = { ...clip, sourceEnd: sourceTime }
  const right = { ...clip, id: crypto.randomUUID(), start: audioClipEnd(left), sourceStart: sourceTime }
  // 两段一次性提交，所以一次撤销就能恢复分割前的整段。
  commitAudioClips(editorState.value.audioClips.flatMap(a => a.id === clip.id ? [left, right] : [a]))
  // 左段保留ID和选择，撤销/重做也不会因为新右段消失而丢失当前对象。
}

function previewAsset(asset: ProjectAsset) {
  if (isLoading.value || isTimelineInteracting.value) return
  stopRangePreview()
  editorAgent.reset()
  selectedSubtitleId.value = null
  selectedAudioId.value = null
  // 只冻结成片播放头，不改变selectedClipId、片段范围或正式播放器的来源。
  assetPreview.value = { asset, playhead: assetPreview.value?.playhead ?? playheadPercent.value }
}

async function addAssetClip(id: string) {
  // 加片段是编辑数据，不要求当前播放器有内容；删空后仍可从素材列表重新入轨。
  if (isLoading.value || isTimelineInteracting.value || editorState.value.clips.length >= 200 ||
    (initialAssetId.value && !videoError.value)) return
  const asset = editorState.value.assets.find(a => a.id === id)
  if (!asset) return
  const number = loadNumber
  projectError.value = ''
  try {
    if (asset.duration === null) {
      // 旧项目可能只存了assetId：按需读时长，不为了读取素材而自动制造片段。
      isAddingAsset.value = true
      metadataController = new AbortController()
      assetLoadState.value[id] = 'loading'
      const duration = await readAssetDuration(id, metadataController.signal)
      if (number !== loadNumber) return
      asset.duration = duration
      assetLoadState.value[id] = 'ready'
    }
    const next = copyEditorState(editorState.value)
    const clip = { id: crypto.randomUUID(), assetId: id, sourceStart: 0, sourceEnd: asset.duration }
    next.clips.push(clip)
    next.selectedClipId = clip.id
    commitEditorChange(next)
  } catch (error) {
    if (number === loadNumber) {
      assetLoadState.value[id] = 'error'
      projectError.value = error instanceof Error ? error.message : '读取素材失败'
    }
  } finally {
    if (number === loadNumber) { isAddingAsset.value = false; metadataController = null }
  }
}

// 选择只更新素材事实，不再切换一个隐藏的原生成片播放器。
async function loadSelectedAsset(id: string, preserveAgent = false) {
  if (assetId.value === id && isMediaReady.value) return
  selectedMetadataController?.abort()
  const controller = new AbortController()
  selectedMetadataController = controller
  const number = loadNumber
  if (!preserveAgent) editorAgent.reset()
  assetId.value = id
  isMediaReady.value = false
  videoError.value = ''
  assetLoadState.value[id] = 'loading'
  try {
    const metadata = sourceMetadata.get(id) ?? await readAssetMetadata(id, controller.signal)
    if (controller.signal.aborted || number !== loadNumber) return
    if (editorState.value.clips.some(c => c.assetId === id &&
      !isValidTrimRange({ start: c.sourceStart, end: c.sourceEnd }, metadata.duration, 0))) {
      throw new Error('保存的片段超出当前素材范围，未覆盖原项目')
    }
    sourceMetadata.set(id, metadata)
    totalDuration.value = metadata.duration
    previewAspectRatio.value = metadata.height > 0 ? metadata.width / metadata.height : 16 / 9
    const asset = editorState.value.assets.find(a => a.id === id)!
    asset.duration = metadata.duration
    assetLoadState.value[id] = 'ready'
    isMediaReady.value = true
    if (initialAssetId.value === id && !editorState.value.clips.length) {
      // 仅首次导入初始化整段；已有项目和删空项目都不走这里。
      const initial = { id: crypto.randomUUID(), assetId: id, sourceStart: 0, sourceEnd: metadata.duration }
      editorState.value.clips = [initial]
      editorState.value.selectedClipId = initial.id
      initialAssetId.value = ''
      editRevision.value++
    }
  } catch (error) {
    if (!controller.signal.aborted && number === loadNumber) {
      videoError.value = error instanceof Error ? error.message : '读取素材失败'
      assetLoadState.value[id] = 'error'
    }
  }
}

function canLeave() {
  return !(isDirty.value || isSaving.value || isUploading.value || isAddingAsset.value) || window.confirm('存在未保存的编辑或进行中的操作，确定离开？')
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
  if (isDirty.value || isSaving.value || isUploading.value || isAddingAsset.value) { event.preventDefault(); event.returnValue = '' }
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
const selectedSubtitle = computed(() => editorState.value.subtitles.find(t => t.id === selectedSubtitleId.value) ?? null)
const selectedAudio = computed(() => editorState.value.audioClips.find(a => a.id === selectedAudioId.value) ?? null)
const selectedVideoVolume = computed(() => selectedClip.value?.volume ?? 1)

// 人工修改原声也走同一个工程提交入口，不直接改素材或另存一份播放器音量。
function setVideoVolume(volume: number) {
  const clip = selectedClip.value
  if (!clip || isLoading.value || isTimelineInteracting.value || assetPreview.value || selectedSubtitle.value || selectedAudio.value) return false
  if (!Number.isFinite(volume) || volume < 0 || volume > 1) {
    trimError.value = '原声音量须在0～100%之间'
    return false
  }
  trimError.value = ''
  if (volume === selectedVideoVolume.value) return true // 无变化不记历史，也不清空重做。
  const next = copyEditorState(editorState.value)
  next.clips[selectedClipIndex.value]!.volume = volume
  editorAgent.reset() // 原声音量是内容编辑，旧AI建议不能覆盖本次修改。
  commitEditorChange(next)
  return true
}

function updateVideoVolume(event: Event) {
  const input = event.currentTarget as HTMLInputElement
  if (!setVideoVolume(input.valueAsNumber / 100)) input.value = String(Math.round(selectedVideoVolume.value * 100))
}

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
  originalProjectTime: number
}

const timelineElement = ref<HTMLElement | null>(null)
// 正式范围仍是trimStart/trimEnd。移动指针只改草稿，松手后才统一提交。
const trimDraft = ref<TrimRange | null>(null)
// shallowRef只跟踪整个拖动记录的替换，不需要把DOM元素等内部字段变成响应式。
const trimDrag = shallowRef<TrimDrag | null>(null)
// 只属于当前手势；结束时移除计时器和seeked监听，不进入工程/历史。
let trimPreview: { request: (time: number) => void; stop: () => void } | null = null
// 播放头定位是界面状态，不写进工程或撤销栈。切源等待时仍显示本次拖动的位置。
const scrubTime = ref<number | null>(null)
let cancelTimelineScrub: (() => void) | null = null
let suppressTimelineClick = false
const clipReorder = reactive(useClipReorder({
  canStart: () =>
    isMediaReady.value &&
    !trimDrag.value && !isUploading.value,

  getClips: () => projectClips.value,
  getDuration: () => timelineAxisDuration.value,
  getTimeline: () => timelineElement.value,
  getRevision: () => editRevision.value,

  prepare: id => {
    // 必须在进入排序状态前选择，否则会被互斥判断拦住。
    selectClip(id)
    stopRangePreview()

  },

  onActivate: () => {
    // 拖动结束后，浏览器可能补发click。
    // 不能让这个click又触发一次时间线定位。
    suppressTimelineClick = true
  },

  commit: moveClipTo,
}))
const subtitleDrag = reactive(useSubtitleDrag({
  canStart: (): boolean => !isLoading.value && !isTimelineInteracting.value,
  getTimeline: () => timelineElement.value,
  getDuration: () => projectDuration.value,
  getSnapTargets: id => {
    // 全部使用成片时间，不把视频源入点/出点混进字幕轴；排除自身，防止吸回原位。
    const time = currentProjectTime.value
    const targets = [
      ...(time === null ? [] : [time]),
      ...projectClips.value.flatMap(c => [c.projectStart, c.projectEnd]),
      ...editorState.value.subtitles.filter(t => t.id !== id).flatMap(t => [t.start, t.end]),
    ]
    return [...new Set(targets)].filter(t => t >= 0 && t <= projectDuration.value).sort((a, b) => a - b)
  },
  prepare: id => {
    // 先提交右侧还在输入的内容，再捕获正式范围，避免拖动锁把失焦修改丢掉。
    const focused = document.activeElement
    if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) focused.blur()
    assetPreview.value = null
    stopRangePreview()
    editorAgent.reset()
    selectedSubtitleId.value = id
    selectedAudioId.value = null
    subtitleError.value = ''
    // id来自已渲染字幕。选择不必seek，拖动时保留当前画面和播放头。
    return selectedSubtitle.value!
  },
  commit: (id, range) => {
    const next = copyEditorState(editorState.value)
    next.subtitles = next.subtitles.map(t => t.id === id ? { ...t, ...range } : t)
    commitEditorChange(next)
  },
}))
// 草稿供轨道、属性和预览共用；正式工程在松手前保持不变。
const displayedSubtitles = computed(() => editorState.value.subtitles.map(t =>
  t.id === subtitleDrag.draft?.id ? { ...t, start: subtitleDrag.draft.start, end: subtitleDrag.draft.end } : t,
))
const displayedSubtitle = computed(() => {
  const subtitle = selectedSubtitle.value
  const draft = subtitleDrag.draft
  return subtitle && draft?.id === subtitle.id ? { ...subtitle, start: draft.start, end: draft.end } : subtitle
})
const audioDrag = reactive(useAudioDrag({
  canStart: (): boolean => !isLoading.value && !isTimelineInteracting.value,
  getTimeline: () => timelineElement.value,
  getScrollContainer: () => timelineScroll.value,
  getDuration: () => timelineAxisDuration.value,
  getClips: () => editorState.value.audioClips,
  prepare: id => {
    const focused = document.activeElement
    if (focused instanceof HTMLInputElement) focused.blur()
    selectAudio(id)
    return selectedAudio.value!
  },
  commit: audio => {
    commitAudioClips(editorState.value.audioClips.map(a => a.id === audio.id ? audio : a))
  },
}))
const displayedAudioClips = computed(() => editorState.value.audioClips.map(a =>
  a.id === audioDrag.draft?.id ? audioDrag.draft : a))
const displayedAudio = computed(() => displayedAudioClips.value.find(a => a.id === selectedAudioId.value) ?? null)

// 准备和播放锁定内容，失败不锁编辑：用户仍可修正/删除素材并保存工程。
const isEditingBusy = computed(() => !!exportSnapshot.value || assetPickerOpen.value || !!trimDrag.value ||
  clipReorder.isPending || subtitleDrag.isPending || audioDrag.isPending || isUploading.value || isAddingAsset.value)
const isContentBusy = computed(() => isEditingBusy.value || scrubTime.value !== null ||
  (canvasPreviewStatus.value.preparing && canvasPreview.value?.kind !== 'trim') || canvasPreviewStatus.value.playing)
const layout = reactive(useEditorLayout(() => !isContentBusy.value))
const isTimelineInteracting = computed(() => isContentBusy.value || layout.isResizing)
const canSaveProject = computed(() => !isUploading.value && !isLoading.value && !isTimelineInteracting.value &&
  (!assetId.value || isMediaReady.value))
const canTogglePlayback = computed(() => !assetPreview.value && canvasPreviewStatus.value.ready &&
  !canvasPreviewStatus.value.seeking && !isEditingBusy.value && scrubTime.value === null && !layout.isResizing)
const canSeekTimeline = computed(() => !!canvasPreview.value && canvasPreviewStatus.value.ready && !isEditingBusy.value && !layout.isResizing)
watch([editRevision, isLoading], () => {
  if (!isLoading.value) showProjectPreview()
}, { flush: 'post' })
watch(
  [signature, () => savedProject.value?.id, isSaving, canSaveProject, autosavePaused],
  (_values, _previous, onCleanup) => {
    if (!savedProject.value || isSaving.value || !canSaveProject.value || autosavePaused.value || !isDirty.value) return
    // 监听签名而非isDirty：A、B都未保存时，继续编辑仍需重置这1秒。
    // 保存中不排中间快照；请求完成后重新检查，最多补存最新内容。
    const timer = window.setTimeout(() => { void saveProject() }, 1000)
    // 内容/忙碌状态变化、切项目和卸载时，Vue会清掉上一轮尚未触发的定时器。
    onCleanup(() => window.clearTimeout(timer))
  },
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
// 历史恢复的是工程数据，不依赖视频已就绪；删空后或媒体加载期间也能撤销。
const canUndo=computed(()=>{
  return (
    !isLoading.value &&
    !isTimelineInteracting.value &&
    undoStack.value.length > 0
  )
})
const canRedo=computed(()=>{
    return (
    !isLoading.value &&
    !isTimelineInteracting.value &&
    redoStack.value.length > 0
  )
})
const canDeleteClip = computed(() =>
  !isLoading.value && !isTimelineInteracting.value && !!selectedClip.value,
)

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


// 播放态只消费WebAV报告，不另建原生队列、RAF时钟或音频同步状态。
const isPreviewing = computed(() => canvasPreviewStatus.value.playing)
const previewSource = computed(() => canvasPreview.value?.kind ?? null)
const previewError = ref('')
// 项目创作与当前选中视频独立；空项目或引用旧生成方案时，不填假的媒体参数。
const projectCreationContext = computed<ProjectCreationSnapshot | null>(() =>
  savedProject.value && !isLoading.value && !assetPreview.value
    ? { kind: 'project', projectId: savedProject.value.id, revision: editRevision.value }
    : null,
)
const canAskAgent = computed(() => !!projectCreationContext.value ||
  (!assetPreview.value && isMediaReady.value && !!selectedClip.value))

const editorAgent = reactive(useEditorAgent({
  getSelectedClipId: () => selectedClip.value?.id ?? null,
  getRevision: () => editRevision.value,
  getSnapshot: () => !assetPreview.value && isMediaReady.value && selectedClip.value ? {
    ...(savedProject.value && getSnapshotAssets(savedProject.value.snapshot).some(a => a.id === assetId.value)
      ? { projectId: savedProject.value.id }
      : taskId.value && taskAssetId.value === assetId.value ? { taskId: taskId.value } : {}),
    assetId: assetId.value, duration: totalDuration.value,
    revision: editRevision.value, range: { start: trimStart.value, end: trimEnd.value },
    timeline: { duration: projectDuration.value, subtitleCount: editorState.value.subtitles.length,
      clipStart: projectClips.value.find(clip => clip.id === selectedClip.value!.id)!.projectStart },
    selection: selectedAudio.value ? 'audio' : selectedSubtitle.value ? 'subtitle' : 'video',
  } : null,
  getProjectContext: () => projectCreationContext.value,
  isDragging: () => isTimelineInteracting.value,
  applyRange: range => {
    return setTrimRange(range.start, range.end)
  },
  insertSubtitle,
  insertSubtitles,
  applyProjectRange,
  applyProjectWithSubtitle,
  previewRange: range => playRange(range, 'agent'),
  stopPreview: stopRangePreview,
  onGenerationPrepared: () => { generationRefreshKey.value++ },
}))

// 只有显式预览时才叠加AI草稿；不把它写入字幕轨、保存JSON或撤销栈。
const previewSubtitles = computed(() => [...displayedSubtitles.value, ...editorAgent.previewSubtitles])

function reviseGeneratedVideo(source: EditorGenerationSource) {
  if (isLoading.value || isTimelineInteracting.value || !savedProject.value) return
  stopRangePreview()
  assetPreview.value = null
  activePanel.value = 'agent'
  editorAgent.beginGenerationRevision(source)
  void nextTick(() => agentInstructionElement.value?.focus())
}

const clipDuration = computed(() => displayedRange.value.end - displayedRange.value.start)

// 正式成片布局，由正式片段数据计算。
// 不保存另一份可修改的项目位置，避免两套数据不同步。
const projectClips = computed(() => {
  return buildProjectClips(editorState.value.clips)
})
const hasMultipleSources = computed(() => new Set(editorState.value.clips.map(c => c.assetId)).size > 1)

// 视频轨仍顺序拼接；它的长度不再等于整个成片长度。
const videoDuration = computed(() => {
  const clips = projectClips.value
  return clips[clips.length - 1]?.projectEnd ?? 0
})
// 轨道上的保留范围决定成片长度，不能用视频长度截掉完整音频。
const projectDuration = computed(() => {
  return Math.max(videoDuration.value,
    ...editorState.value.audioClips.map(audioClipEnd),
    ...editorState.value.subtitles.map(t => t.end))
})
// 字幕固定在成片时间轴。裁剪/重排视频不擅自移动或删除字幕。
// 字幕也参与成片时长，不再因为视频删短而隐藏尾部字幕。
const timelineSubtitles = computed(() => displayedSubtitles.value
  .filter(t => t.start < timelineAxisDuration.value)
  .map(t => ({ ...t, style: {
    left: `${t.start / timelineAxisDuration.value * 100}%`,
    width: `${(Math.min(t.end, timelineAxisDuration.value) - t.start) / timelineAxisDuration.value * 100}%`,
  } })))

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

  return projectClips.value.map((clip, index) => {
    const isSelected =
      !selectedSubtitle.value && !selectedAudio.value && clip.id === editorState.value.selectedClipId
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
      // 图片只按正式范围读取；拖动草稿仍只控制外层几何和长度。
      assetId: clip.assetId,
      sourceStart: clip.sourceStart,
      sourceEnd: clip.sourceEnd,
      title: `片段 ${index + 1}： ${clip.sourceStart.toFixed(2)}～${clip.sourceEnd.toFixed(2)} 秒`,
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
  const scale = 2 ** timelineZoom.value
  const divisions = 4 * scale
  const { left, width } = timelineViewport.value
  // 时间线宽度仍为视口的scale倍，每个视口仍显示4个刻度间隔。
  // 缩小时先收敛旧滚动值，未测到宽度时从起点渲染，不生成整轴1025个节点。
  const start = width > 0 ? Math.min(left / (width * scale), 1 - 1 / scale) : 0
  const first = Math.max(0, Math.floor(start * divisions) - 1)
  const last = Math.min(divisions, Math.ceil((start + 1 / scale) * divisions) + 1)
  return Array.from({ length: last - first + 1 }, (_, offset) => {
    const index = first + offset
    // index是整轴序号，不是可见列表序号；滚动不能改变刻度的时间或位置。
    return { position: index / divisions * 100, time: timelineAxisDuration.value * index / divisions }
  })
})
function formatTimelineTime(time: number) {
  if (timelineAxisDuration.value < 60) return `${time.toFixed(1)}s`
  const seconds = Math.floor(time)
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

// 手柄定位仍以源时间输入，统一换算给WebAV，不操作任何隐藏video。
function seekSelectedSourceTime(time: number) {
  const projectTime = getProjectTime(projectClips.value, editorState.value.selectedClipId!, time)!
  if (trimDrag.value && canvasPreview.value?.kind === 'trim') {
    canvasPreviewTime.value = projectTime
    if (canvasPreviewStatus.value.ready) canvasPreviewPlayer.value!.seek(time)
    else canvasPreview.value = { ...canvasPreview.value, start: time }
    return
  }
  seekProjectTime(projectTime)
}
function zoomTimeline(event?: Event) {
  if (isTimelineInteracting.value) return
  timelineZoom.value = event ? (event.currentTarget as HTMLInputElement).valueAsNumber : 0
  if (!event && timelineScroll.value) timelineScroll.value.scrollLeft = 0
}
const currentProjectTime = computed(() => canvasPreviewTime.value)

// 查看片段外的源视频时，不显示一个假的成片播放头。
const showProjectPlayhead = computed(() => {
  const time = scrubTime.value ?? currentProjectTime.value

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
    (scrubTime.value ?? currentProjectTime.value ?? 0) / axis * 100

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
    closeTimelineMenu()
    assetPickerOpen.value = false // 路由复用时卸载选择器，取消旧列表和元数据读取。
    exportSnapshot.value = null // 路由复用页面时也卸载导出窗口，取消旧工程的任务。
    canvasPreview.value = null
    clearPreviewFrame()
    canvasPreviewTime.value = 0
    metadataController?.abort()
    metadataController = null
    selectedMetadataController?.abort()
    sourceMetadata.clear()
    previewResources.clear()

    // 清理上一个任务的建议、预览和拖拽状态。
    editorAgent.reset()
    editorAgent.firstFrameAssetId = null
    editorAgent.isFirstFrameBlocked = false
    stopRangePreview()
    clearTrimDrag()
    // 切任务不一定卸载页面，旧排序手势也必须结束。
    clipReorder.cancel()
    subtitleDrag.cancel()
    audioDrag.cancel()
    cancelTimelineScrub?.()

    assetPreview.value = null
    isLoading.value = true
    isMediaReady.value = false
    loadError.value = ''
    videoError.value = ''
    assetId.value = ''
    taskAssetId.value = ''
    editorState.value = { assets: [], clips: [], selectedClipId: null, subtitles: [], audioClips: [] }
    selectedSubtitleId.value = null
    selectedAudioId.value = null
    timelineZoom.value = 0
    audioError.value = ''
    subtitleError.value = ''
    undoStack.value = []
    redoStack.value = []
    savedProject.value = null
    projectName.value = '未命名项目'
    projectError.value = ''
    isSaving.value = false
    autosavePaused.value = false
    isUploading.value = false
    isAddingAsset.value = false
    initialAssetId.value = ''
    assetLoadState.value = {}
    projectListError.value = ''
    savedSignature.value = signature()

    // 所有编辑器入口都读取记录，且不等待列表再加载视频；列表失败不能阻断当前工程。
    void getEditorProjectList().then(list => {
      if (number === loadNumber) projectList.value = list
    }).catch(() => {
      if (number === loadNumber) projectListError.value = '项目列表暂不可用，仍可上传视频或继续编辑当前项目'
    })

    try {
      if (routeProjectId) {
        const project = await getEditorProject(routeProjectId)
        if (number !== loadNumber) return
        savedProject.value = project
        projectName.value = project.name
        // 在媒体就绪前也保留已保存的快照，不被完整片段初始化覆盖。
        editorState.value = copyEditorState({ ...project.snapshot, assets: getSnapshotAssets(project.snapshot), subtitles: project.snapshot.subtitles ?? [], audioClips: getSnapshotAudioClips(project.snapshot) })
        savedSignature.value = signature()
        const selected = editorState.value.clips.find(c => c.id === editorState.value.selectedClipId) ?? editorState.value.clips[0]
        if (selected) {
          editorState.value.selectedClipId = selected.id
          void loadSelectedAsset(selected.assetId)
        }
        return
      }
      if (!taskId.value) return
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
      initialAssetId.value = task.assetId
      taskAssetId.value = task.assetId
      editorState.value.assets = [{ id: task.assetId, name: '生成视频', duration: null }]
      assetLoadState.value[task.assetId] = 'loading'

      void loadSelectedAsset(task.assetId)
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
  clearPreviewFrame()
  loadNumber++
  metadataController?.abort()
  selectedMetadataController?.abort()
  previewResources.clear()
  // 离页只释放，不走“返回正式预览”，否则临时区间会在卸载时又创建一次快照。
  canvasPreviewPlayer.value?.pause()
  canvasPreview.value = null
  clearTrimDrag()
  clipReorder.cancel()
  cancelTimelineScrub?.()
  window.removeEventListener('beforeunload', beforeUnload)
  window.removeEventListener('keydown', handleEditorKeydown)
})

// 创建一份独立的编辑快照。
// 需要保留一份不被后续修改影响的数据时
// 这适用于裁剪、分割等操作：先准备下一份状态，再统一提交，避免修改一半就被页面读取到。场景2：保存撤销历史
function copyEditorState(state: EditorState): EditorState {
  return {
    assets: state.assets.map(asset => ({ ...asset })),
    subtitles: state.subtitles.map(subtitle => ({ ...subtitle })),
    audioClips: state.audioClips.map(audio => ({ ...audio })),
    selectedClipId: state.selectedClipId,
    clips: state.clips.map(clip => ({
      ...clip,
    })),
  }
}

// 将一份已知有效的内部快照应用到页面。
// 需要把一份已有状态恢复到页面时,场景1：用户点击撤销,场景2：用户点击重做,场景3：一次新编辑正式生效
function applyEditorState(state: EditorState, preserveAgent = false) {
  cancelTimelineScrub?.()
  subtitleDrag.cancel()
  audioDrag.cancel()
  assetPreview.value = null
  stopRangePreview()
  audioError.value = ''
  // 用户已经提交编辑或恢复历史，后续元数据只能验证，不能再执行初始化。
  initialAssetId.value = ''

  // 再复制一次，避免正式数据与历史记录共用可修改的对象。
  editorState.value = copyEditorState(state)
  // 撤销新增/删除后，选择不能继续指向不存在的字幕。
  if (!selectedSubtitle.value) selectedSubtitleId.value = null
  if (!selectedAudio.value) selectedAudioId.value = null
  subtitleError.value = ''

  // 版本只往前走。
// 撤销虽然恢复旧内容，但也是一次新发生的状态变化，不能恢复旧版本号。
  editRevision.value++
  const selected = selectedClip.value
  if (selected) {
    if (selected.assetId !== assetId.value || !isMediaReady.value || videoError.value) void loadSelectedAsset(selected.assetId, preserveAgent)
  } else {
    clearClipPreview(preserveAgent)
  }
}

// 清的是播放器会话，不是素材集合、撤销栈或数据库里的资产文件。
function clearClipPreview(preserveAgent = false) {
  selectedMetadataController?.abort()
  if (!preserveAgent) editorAgent.reset()
  clearTrimDrag()
  clipReorder.cancel()
  if (assetLoadState.value[assetId.value] === 'loading') delete assetLoadState.value[assetId.value]
  assetId.value = ''
  isMediaReady.value = false
  totalDuration.value = 0
  videoError.value = ''
  trimError.value = ''
  previewError.value = ''
}

function deleteSelectedClip() {
  if (!canDeleteClip.value) return
  const index = selectedClipIndex.value
  const next = copyEditorState(editorState.value)
  next.clips.splice(index, 1)
  // 删除中间段选后一个；删尾段选前一个；删到零段则不再有选择。
  const following = next.clips[index] ?? next.clips[next.clips.length - 1]
  next.selectedClipId = following?.id ?? null
  editorAgent.reset()
  trimError.value = ''
  previewError.value = ''
  // 整次删除只提交一次，资产集合保持原样，不调用任何删除API。
  commitEditorChange(next)
}

// 用户完成了一次新的有效编辑时,场景1：人工裁剪提交,场景2：拖拽松手,场景3：用户确认应用 AI 建议,场景4：以后分割片段
function commitEditorChange(nextState: EditorState, preserveAgent = false) {
  const before = copyEditorState(editorState.value)
  const after = copyEditorState(nextState)

  applyEditorState(after, preserveAgent)

  undoStack.value.push({
    before,
    after,
  })

  // 撤销后又进行了新编辑，就进入了新分支，旧重做记录失效。
  redoStack.value = []
}

function applyProjectRange(range: TrimRange): ProjectTrimResult | null {
  if (isLoading.value || isTimelineInteracting.value || assetPreview.value ||
    !isValidTrimRange(range, projectDuration.value)) return null

  const unchanged = range.start === 0 && range.end === projectDuration.value
  const tracks = unchanged
    ? { ...editorState.value, duration: projectDuration.value }
    : trimProjectTracks(editorState.value, range)
  // 纯空白没有可保存对象；不要删空工程后才告诉用户失败。
  if (tracks.duration <= 0) return null
  if (!unchanged) {
    commitProjectTracks(tracks)
  }
  return { status: unchanged ? 'unchanged' : 'applied', range: { ...range },
    duration: tracks.duration, videoClipCount: tracks.clips.length,
    subtitleCount: tracks.subtitles.length, audioClipCount: tracks.audioClips.length,
    revision: editRevision.value }
}

// 两种成片操作共用同一提交点：只提交最终三轨，不先裁剪提交、再加字幕提交。
function commitProjectTracks(tracks: Pick<EditorState, 'clips' | 'subtitles' | 'audioClips'>) {
  const next = copyEditorState(editorState.value)
  next.clips = tracks.clips; next.subtitles = tracks.subtitles; next.audioClips = tracks.audioClips
  next.selectedClipId = tracks.clips.some(clip => clip.id === next.selectedClipId)
    ? next.selectedClipId : tracks.clips[0]?.id ?? null
  commitEditorChange(next, true)
}

function applyProjectWithSubtitle(range: TrimRange, input: SubtitleInput): ProjectSubtitleResult | null {
  if (isLoading.value || isTimelineInteracting.value || assetPreview.value || !isValidTrimRange(range, projectDuration.value)) return null
  const result = trimProjectWithSubtitle(editorState.value, range, input, crypto.randomUUID())
  if ('error' in result) { trimError.value = result.error; return null }
  commitProjectTracks(result)
  selectedSubtitleId.value = result.subtitle.id
  selectedAudioId.value = null
  return { status: 'applied', range: { ...range }, subtitle: { ...result.subtitle }, duration: result.duration,
    videoClipCount: result.clips.length, subtitleCount: result.subtitles.length,
    audioClipCount: result.audioClips.length, revision: editRevision.value }
}

function addSubtitle() {
  // 手工按钮只负责默认文案和位置；AI与手工共用下面的实际插入入口。
  const time = currentProjectTime.value ?? 0
  const start = time < projectDuration.value ? time : 0
  if (insertSubtitle({ text: '请输入字幕', start, end: Math.min(start + 3, projectDuration.value) })) editorAgent.reset()
}

function insertSubtitle(input: SubtitleInput): Subtitle | null {
  return insertSubtitles([input])?.[0] ?? null
}

function insertSubtitles(inputs: SubtitleInput[]): Subtitle[] | null {
  if (isLoading.value || isTimelineInteracting.value || assetPreview.value ||
    projectDuration.value <= 0 || editorState.value.subtitles.length + inputs.length > 100) return null
  // 模型不能指定ID或样式；字幕范围已在HTTP入口校验，内部不重复解析。
  const subtitles: Subtitle[] = inputs.map(input => ({ id: crypto.randomUUID(), ...input, fontSize: 36, color: '#ffffff' }))
  const next = copyEditorState(editorState.value)
  next.subtitles.push(...subtitles)
  // 不在此reset Agent，否则AI应用自己时会清掉待确认记录和结果回传会话。
  // 整组只提交一次；撤销/重做保存的是整组快照和原ID，不重新调用模型。
  commitEditorChange(next)
  selectedSubtitleId.value = subtitles[0]!.id
  selectedAudioId.value = null
  return subtitles
}

function selectSubtitle(subtitle: Subtitle) {
  if (isLoading.value || isTimelineInteracting.value) return
  assetPreview.value = null
  editorAgent.reset()
  // 选中对象与定位播放头分开：点击字幕只暂停，不跳到字幕起点。
  stopRangePreview()
  selectedSubtitleId.value = subtitle.id
  selectedAudioId.value = null
  subtitleError.value = ''
}

function handleSubtitleClick(subtitle: Subtitle) {
  if (!subtitleDrag.consumeClick()) selectSubtitle(subtitle)
}

function updateSubtitle(event: Event, field: 'text' | 'start' | 'end' | 'fontSize' | 'color') {
  const subtitle = selectedSubtitle.value
  if (!subtitle || isLoading.value || isTimelineInteracting.value) return
  const input = event.currentTarget as HTMLInputElement | HTMLTextAreaElement
  const value = field === 'text' || field === 'color' ? input.value : Number(input.value)
  const parsed = subtitleSchema.safeParse({ ...subtitle, [field]: value })
  if (!parsed.success) {
    subtitleError.value = '字幕需包含1～200字；时间须满足 0 ≤ 开始 < 结束，字号为12～72的整数'
    // 非法输入不进入正式状态，不清空历史；恢复这个表单控件的正式值。
    input.value = field === 'start' || field === 'end' ? subtitle[field].toFixed(2) : String(subtitle[field])
    return
  }
  subtitleError.value = ''
  if (parsed.data[field] === subtitle[field]) { input.value = String(subtitle[field]); return }
  const next = copyEditorState(editorState.value)
  next.subtitles = next.subtitles.map(t => t.id === subtitle.id ? parsed.data : t)
  commitEditorChange(next)
}

function deleteSubtitle() {
  const subtitle = selectedSubtitle.value
  if (!subtitle || isLoading.value || isTimelineInteracting.value) return
  const next = copyEditorState(editorState.value)
  next.subtitles = next.subtitles.filter(t => t.id !== subtitle.id)
  commitEditorChange(next)
}

function splitSelectedSubtitle() {
  const subtitle = selectedSubtitle.value
  if (!subtitle || isLoading.value || isTimelineInteracting.value || assetPreview.value ||
    projectDuration.value <= 0) return
  subtitleError.value = ''
  if (editorState.value.subtitles.length >= 100) {
    subtitleError.value = '当前项目最多100条字幕，请先删除不需要的字幕再分割'
    return
  }

  stopRangePreview()
  // 字幕直接读取唯一的成片时间。
  // 字幕使用成片时间：原素材第3秒并不一定等于作品第3秒。
  const time = currentProjectTime.value
  const tolerance = Number.EPSILON * Math.max(1, subtitle.end) * 4
  if (time === null || time - subtitle.start + tolerance < 0.1 || subtitle.end - time + tolerance < 0.1) {
    subtitleError.value = '请将播放头移到选中字幕内部，分割后每段至少保留0.1秒'
    return
  }

  // 左段保留原ID和选择，右段使用新ID。两段复制完整文字和样式，不自动拆句。
  const next = copyEditorState(editorState.value)
  next.subtitles = next.subtitles.flatMap(t => t.id === subtitle.id ? [
    { ...t, end: time },
    { ...t, id: crypto.randomUUID(), start: time },
  ] : [t])
  // 同时替换两段才算一次编辑，复用原撤销/重做和项目保存。
  commitEditorChange(next)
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

  // 只修改选中片段，其他片段以后也不会被顺带覆盖。
  nextState.clips = nextState.clips.map(item => item.id === clip.id
    ? { ...item, sourceStart: start, sourceEnd: end }
    : item)

  // 校验全部通过，才一次性提交正式修改和历史记录。
  commitEditorChange(nextState)

  return true
}
// 分割函数
function splitSelectedClip() {
  const clip = selectedClip.value

  // 函数内部也要检查，不能只依赖按钮disabled。
  if (!isMediaReady.value || isTimelineInteracting.value || !clip) {
    return
  }

  trimError.value = ''

  // 统一读取成片播放头换算出的源时间，不再依赖原生timeupdate。
  const splitTime = currentTime.value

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

  const index = selectedClipIndex.value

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

  if (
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

  if (!clip) return

  assetPreview.value = null

  selectedSubtitleId.value = null
  selectedAudioId.value = null

  // 重复点击当前片段，不打断正在进行的预览或AI请求。
  if (clip.id === editorState.value.selectedClipId && isMediaReady.value) return

  stopRangePreview()

  // 清除上一片段的建议，并停止接收它尚未返回的响应。
  // 不能让针对A片段的建议出现在B片段上。
  editorAgent.reset()

  editorState.value.selectedClipId = clip.id

  trimError.value = ''
  previewError.value = ''

  // 选择片段后，把画面定位到它在原素材中的起点。
  void loadSelectedAsset(clip.assetId)
  seekProjectTime(projectClips.value.find(c => c.id === clip.id)!.projectStart)
}

// 撤销逻辑
function undoTrim() {
  const change = undoStack.value[undoStack.value.length - 1]
  if (isLoading.value || isTimelineInteracting.value || !change) return

  // 恢复整个编辑状态，而不只是两个时间值。
  applyEditorState(change.before)

  // 恢复成功后，再把记录移动到重做栈。
  undoStack.value.pop()
  redoStack.value.push(change)
}

function redoTrim() {
  const change = redoStack.value[redoStack.value.length - 1]
  if (isLoading.value || isTimelineInteracting.value || !change) return

  applyEditorState(change.after)

  redoStack.value.pop()
  undoStack.value.push(change)
}

function setTrimStart() {
  if (!isMediaReady.value || isTimelineInteracting.value) {
    return
  }

  const time = currentTime.value
  setTrimRange(time, trimEnd.value)
}

function setTrimEnd() {
  if (!isMediaReady.value || isTimelineInteracting.value) {
    return
  }
  const time = currentTime.value
  setTrimRange(trimStart.value, time)
}

function resetTrim() {
  // 只恢复选择范围；不会重载视频、删除资产或重新发起生成请求。
  setTrimRange(0, totalDuration.value)
}

function startTrimDrag(event: PointerEvent, edge: 'start' | 'end') {
  const handle = event.currentTarget//获取当前的button，会区分左还是右
  const width = timelineElement.value?.getBoundingClientRect().width ?? 0
  // 只接受主指针的左键；第二根手指不能接管正在进行的拖动。
  if (!isMediaReady.value || isTimelineInteracting.value ||
    event.button !== 0 || !event.isPrimary || width <= 0 ||
    !(handle instanceof HTMLElement)) return

  try {
    // 指针捕获：即使鼠标移出手柄，后续move/up仍交给这个手柄处理。
    handle.setPointerCapture(event.pointerId)
  } catch {
    trimError.value = '未能开始拖动，请重新按住手柄'
    return
  }

  assetPreview.value = null
  stopRangePreview()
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
    originalProjectTime: canvasPreviewTime.value,
  }
  trimDraft.value = { ...trimDrag.value.originalRange }
  // 手柄可能扩展到原保留范围之外。用同一WebAV引擎查看完整源文件，
  // 而不是把源时间强行夹在旧成片范围；临时快照不进历史/保存，也不播放原声。
  const clip = selectedClip.value!
  const projectStart = projectClips.value.find(c => c.id === clip.id)!.projectStart
  const sourceTime = edge === 'start' ? clip.sourceStart : clip.sourceEnd
  retainPreviewFrame()
  canvasPreviewStatus.value = { ready: false, playing: false, seeking: false, preparing: true }
  canvasPreview.value = {
    snapshot: { ...projectInput().snapshot, clips: [{ ...clip, sourceStart: 0, sourceEnd: totalDuration.value, volume: 0 }], subtitles: [], audioClips: [] },
    start: sourceTime, number: ++previewNumber, kind: 'trim', offset: projectStart - clip.sourceStart, autoplay: false,
  }
  // 草稿每次move更新，画面最多约80ms定位一次；实际异步串行由预览组件负责。
  let latestTime: number | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  function flushPreview() {
    timer = null
    if (latestTime === null) return
    const time = latestTime
    latestTime = null
    seekSelectedSourceTime(time)
    timer = setTimeout(flushPreview, 80)
  }
  trimPreview = {
    request(time) { latestTime = time; if (timer === null) flushPreview() },
    stop() { if (timer !== null) clearTimeout(timer) },
  }
  window.addEventListener('keydown', handleDragKeydown)
  window.addEventListener('blur', cancelDragFromWindow)
  // 缩放窗口会改变“像素与秒”的比例，取消本次拖动比沿用旧坐标更明确。
  window.addEventListener('resize', cancelDragFromWindow)
}

function updateTrimDrag(event: PointerEvent) {
  const drag = trimDrag.value
  if (!drag || event.pointerId !== drag.pointerId) return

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
  trimPreview!.request(drag.edge === 'start' ? range.start : range.end)
}

function finishTrimDrag(event: PointerEvent) {
  if (!trimDrag.value || event.pointerId !== trimDrag.value.pointerId) return
  const edge = trimDrag.value.edge
  // 使用松手位置再算一次，避免漏掉最后一次位移。
  updateTrimDrag(event)
  const range = trimDraft.value
  clearTrimDrag()
  // 一次手势只提交一次；后续撤销记录应放在这里的提交链路，而不是move中。
  if (range && setTrimRange(range.start, range.end)) {
    // 松手不受预览节流限制；清理旧调度后精确定位，不能让旧目标稍后覆盖它。
    seekSelectedSourceTime(edge === 'start' ? range.start : range.end)
  } else showProjectPreview()
}

function cancelTrimDrag(event?: PointerEvent) {
  const drag = trimDrag.value
  if (!drag || (event && event.pointerId !== drag.pointerId)) return
  clearTrimDrag()
  // 草稿从未入历史；恢复按下时的成片位置，包括选中片段外的位置。
  seekProjectTime(drag.originalProjectTime)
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
  trimPreview?.stop()
  trimPreview = null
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

// 临时试听或裁剪预览结束后恢复正式快照；不改变历史记录。
function stopRangePreview() {
  canvasPreviewPlayer.value?.pause()
  if (canvasPreview.value && canvasPreview.value.kind !== 'project') showProjectPreview()
}
function previewProject() {
  if (canTogglePlayback.value) toggleProjectPlayback()
}
function toggleProjectPlayback() {
  canvasPreviewPlayer.value!.toggle()
}
async function previewTrimRange() {
  await playRange({ start: trimStart.value, end: trimEnd.value }, 'selection')
}
async function playRange(range: TrimRange, kind: 'selection' | 'agent') {
  const clip = selectedClip.value
  if (!clip || !isMediaReady.value || isTimelineInteracting.value || !isValidTrimRange(range, totalDuration.value)) return
  stopRangePreview()
  assetPreview.value = null
  const projectStart = projectClips.value.find(c => c.id === clip.id)!.projectStart
  const offset = projectStart + range.start - clip.sourceStart
  const duration = range.end - range.start
  // 临时预览只引用所选源范围，不提交工程/历史。字幕和音乐取同一成片窗口的交集。
  const subtitles = previewSubtitles.value
    .filter(s => s.end > offset && s.start < offset + duration)
    .map(s => ({ ...s, start: Math.max(0, s.start - offset), end: Math.min(duration, s.end - offset) }))
  const audioClips = editorState.value.audioClips
    .filter(a => audioClipEnd(a) > offset && a.start < offset + duration)
    .map(a => {
      const start = Math.max(offset, a.start), end = Math.min(offset + duration, audioClipEnd(a))
      return { ...a, start: start - offset, sourceStart: a.sourceStart + start - a.start,
        sourceEnd: a.sourceStart + end - a.start }
    })
  canvasPreviewTime.value = offset
  retainPreviewFrame()
  canvasPreviewStatus.value = { ready: false, playing: false, seeking: false, preparing: true }
  canvasPreview.value = {
    snapshot: { ...projectInput().snapshot, clips: [{ ...clip, sourceStart: range.start, sourceEnd: range.end }], subtitles, audioClips },
    start: 0, number: ++previewNumber, kind, offset, autoplay: true,
  }
}
function handleEditorKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') { closeTimelineMenu(); return }
  if (event.code !== 'Space' || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || event.isComposing) return
  const target = event.target
  // 文本输入、原素材播放器及菜单按钮保留各自的键盘行为，不抢空格。
  if (target instanceof Element && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), video, audio, .timeline-context-menu')) return
  if (event.defaultPrevented || !canTogglePlayback.value) return
  event.preventDefault() // 同时阻止页面滚动、聚焦按钮在keyup时额外触发click。
  if (event.repeat) return // 按住Space不能连续切换播放状态。
  closeTimelineMenu()
  toggleProjectPlayback()
}
onMounted(() => window.addEventListener('keydown', handleEditorKeydown))

function closeTimelineMenu() { timelineMenu.value = null }

function openTimelineMenu(event: MouseEvent, kind: 'video' | 'subtitle' | 'audio' | null = null, id?: string) {
  if (isLoading.value || isTimelineInteracting.value) return
  // 先提交失焦表单，再选择右键对象，避免菜单命令操作到之前选中的对象。
  const focused = document.activeElement
  if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) focused.blur()
  if (kind === 'video') {
    // 连播会自动切换selectedClip；打开对象菜单先暂停，防止命令落到下一片段。
    stopRangePreview()
    selectClip(id!)
  }
  else if (kind === 'subtitle') selectSubtitle(editorState.value.subtitles.find(t => t.id === id)!)
  else if (kind === 'audio') selectAudio(id!)
  timelineMenu.value = { x: event.clientX, y: event.clientY, kind }
}

watch(timelineMenu, async (menu, _previous, onCleanup) => {
  if (!menu) return
  await nextTick()
  if (timelineMenu.value !== menu) return
  // 固定定位使用浏览器坐标，按真实菜单尺寸收回屏幕内，不受时间线横向缩放影响。
  const rect = timelineMenuElement.value!.getBoundingClientRect()
  menu.x = Math.max(8, Math.min(menu.x, window.innerWidth - rect.width - 8))
  menu.y = Math.max(8, Math.min(menu.y, window.innerHeight - rect.height - 8))
  function outside(event: PointerEvent) {
    if (!timelineMenuElement.value!.contains(event.target as Node)) closeTimelineMenu()
  }
  // 只在打开菜单时监听；关闭、换工程或卸载由watch清理，不留全局监听器。
  window.addEventListener('pointerdown', outside)
  window.addEventListener('scroll', closeTimelineMenu, true)
  window.addEventListener('resize', closeTimelineMenu)
  window.addEventListener('blur', closeTimelineMenu)
  onCleanup(() => {
    window.removeEventListener('pointerdown', outside)
    window.removeEventListener('scroll', closeTimelineMenu, true)
    window.removeEventListener('resize', closeTimelineMenu)
    window.removeEventListener('blur', closeTimelineMenu)
  })
})
watch([isLoading, isTimelineInteracting], ([loading, busy]) => {
  if (loading || busy) closeTimelineMenu()
})

function runTimelineMenuAction(action: 'split' | 'delete' | 'undo' | 'redo' | 'subtitle' | 'play') {
  const kind = timelineMenu.value!.kind
  closeTimelineMenu() // 先关闭再修改，菜单不持有修改前的对象。
  if (action === 'split') {
    if (kind === 'subtitle') splitSelectedSubtitle()
    else if (kind === 'audio') splitSelectedAudio()
    else splitSelectedClip()
  } else if (action === 'delete') {
    if (kind === 'subtitle') deleteSubtitle()
    else if (kind === 'audio') deleteAudio()
    else deleteSelectedClip()
  } else if (action === 'undo') undoTrim()
  else if (action === 'redo') redoTrim()
  else if (action === 'subtitle') addSubtitle()
  else toggleProjectPlayback()
}

// 刻度、空白和播放头都能拖动定位；片段/字幕本体仍使用各自的编辑手势。
function startTimelineScrub(event: PointerEvent) {
  suppressTimelineClick = false
  if (event.target instanceof Element && event.target.closest('.video-clip, .subtitle-clip, .audio-clip')) return
  if (isLoading.value || !canSeekTimeline.value || event.button !== 0 || !event.isPrimary) return
  const timeline = event.currentTarget as HTMLElement
  const { left, width } = timeline.getBoundingClientRect()
  const duration = projectDuration.value
  if (width <= 0 || duration <= 0) return

  event.preventDefault()
  const focused = document.activeElement
  if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) focused.blur()
  const { pointerId } = event
  timeline.setPointerCapture(pointerId)
  cancelTimelineScrub = cleanup
  // 手势结束后浏览器补发的click不能再次定位，也不能切走字幕选择。
  suppressTimelineClick = true

  function move(pointer: PointerEvent) {
    if (pointer.pointerId !== pointerId) return
    // 固定本次手势的几何比例；拖出时间线也只定位到0或片尾。
    const ratio = Math.max(0, Math.min(1, (pointer.clientX - left) / width))
    scrubTime.value = ratio * duration
    seekProjectTime(scrubTime.value)
  }
  function finish(pointer: PointerEvent) {
    if (pointer.pointerId !== pointerId) return
    move(pointer) // 松手位置也要处理，避免遗漏最后一次位移。
    cleanup()
  }
  function cancelPointer(pointer: PointerEvent) {
    if (pointer.pointerId === pointerId) cleanup()
  }
  function keydown(key: KeyboardEvent) {
    if (key.key === 'Escape') { key.preventDefault(); cleanup() }
  }
  function cleanup() {
    cancelTimelineScrub = null
    scrubTime.value = null
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', finish)
    window.removeEventListener('pointercancel', cancelPointer)
    timeline.removeEventListener('lostpointercapture', cancelPointer)
    window.removeEventListener('keydown', keydown)
    window.removeEventListener('blur', cleanup)
    window.removeEventListener('resize', cleanup)
    window.removeEventListener('scroll', cleanup, true)
    if (timeline.hasPointerCapture(pointerId)) timeline.releasePointerCapture(pointerId)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', finish)
  window.addEventListener('pointercancel', cancelPointer)
  timeline.addEventListener('lostpointercapture', cancelPointer)
  window.addEventListener('keydown', keydown)
  window.addEventListener('blur', cleanup)
  window.addEventListener('resize', cleanup)
  window.addEventListener('scroll', cleanup, true)
  move(event)
}

// 保留普通click定位，也供视频片段点击使用；拖动产生的click在这里消费。
function handleTimelineClick(event: MouseEvent) {
  // 拖拽松手可能额外触发click，不能误执行定位。
  if (!canSeekTimeline.value || suppressTimelineClick) {
    suppressTimelineClick = false
    return
  }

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

  // 定位播放头不等于切换编辑对象；只有点到视频片段才退出字幕选择。
  if (event.target instanceof Element && event.target.closest('.video-clip')) {
    selectedSubtitleId.value = null
    selectedAudioId.value = null
  }
  seekProjectTime(ratio * projectDuration.value)
}

// 成片秒数直接传给唯一WebAV预览；临时建议预览定位时先回正式工程。
function seekProjectTime(time: number) {
  assetPreview.value = null
  if (canvasPreview.value?.kind !== 'project') { showProjectPreview(time); return }
  const target = Math.max(0, Math.min(projectDuration.value, time))
  canvasPreviewTime.value = target
  if (canvasPreviewStatus.value.ready) canvasPreviewPlayer.value!.seek(target)
  else canvasPreview.value = { ...canvasPreview.value, start: target }
}

// 素材面板只显示操作许可；实际操作仍经原入口校验、提交与记录历史。
const mediaPanelControls = computed(() => {
  const available = !isLoading.value && !isTimelineInteracting.value
  const initialAssetPending = !!initialAssetId.value && !videoError.value
  const canImportVideo = available && !isSaving.value && !initialAssetPending && editorState.value.assets.length < 10
  return {
    uploadVideo: canImportVideo && !isUploading.value,
    chooseAsset: canImportVideo && editorState.value.clips.length < 200,
    previewAsset: available,
    addAsset: available && !initialAssetPending && editorState.value.clips.length < 200,
    uploadAudio: available && !isSaving.value && isMediaReady.value && !editorState.value.audioClips.length,
    selectAudio: !isTimelineInteracting.value,
  }
})

// 只整理视频属性面板需要的展示值，不复制或修改正式工程。
const inspectorVideo = computed(() => selectedClip.value ? {
  name: assetName(selectedClip.value.assetId),
  index: selectedClipIndex.value + 1,
  duration: isMediaReady.value ? totalDuration.value : editorState.value.assets.find(a => a.id === selectedClip.value!.assetId)?.duration ?? 0,
  range: displayedRange.value,
  keptDuration: clipDuration.value,
  volume: selectedVideoVolume.value,
  ready: isMediaReady.value,
  transitioning: false,
  hasError: Boolean(videoError.value),
  aspectRatio: previewAspectRatio.value,
} : null)

function backToCreate() {
  void router.push('/create')
}

function updateInspectorRange(event: Event, edge: 'start' | 'end') {
  const input = event.currentTarget as HTMLInputElement
  const value = input.valueAsNumber
  // 右侧表单也是人工编辑入口：复用校验与历史，不直接改clips数组。
  setTrimRange(edge === 'start' ? value : trimStart.value, edge === 'end' ? value : trimEnd.value)
  // 非法输入不保留成另一份假状态，显示仍与正式工程一致，错误在时间线提示。
  input.value = (edge === 'start' ? trimStart.value : trimEnd.value).toFixed(2)
}
</script>

<template>
  <div class="editor-page" :class="{ 'is-panel-resizing': layout.isResizing }">
    <header class="editor-header">
      <div class="editor-brand">
        <button type="button" class="back-button" title="返回创作" @click="backToCreate">
          <EditorIcon name="back" />
        </button>
        <span class="brand-mark"><EditorIcon name="film" /></span>
        <span>创作工作台</span><span class="editor-badge">视频编辑</span>
      </div>
      <div class="project-toolbar">
        <label class="project-name"
          ><input
            v-model="projectName"
            maxlength="80"
            placeholder="项目名称"
            title="项目名称"
            :disabled="isLoading"
        /></label>
        <span class="save-status" :class="{ 'is-dirty': isDirty }"><i></i>{{ saveStatus }}</span>
        <span class="autosave-note" :class="{ 'is-paused': autosavePaused }">
          {{ savedProject ? autosavePaused ? '自动保存已暂停，请手动重试' : '改动后自动保存' : '首次需手动保存' }}
        </span>
        <span class="header-divider"></span>
        <button type="button" class="text-button" @click="newProject">新建项目</button>
        <button
          type="button"
          class="save-button"
          :disabled="isSaving || !canSaveProject"
          @click="saveProject"
        >
          保存项目
        </button>
        <button
          type="button"
          class="export-button"
          :disabled="isLoading || isSaving || isTimelineInteracting || projectDuration <= 0"
          title="导出视频、字幕、原声和背景音乐；短工程≤30秒"
          @click="openVideoExport"
        >
          <EditorIcon name="upload" />导出成片
        </button>
      </div>
    </header>

    <div class="editor-workspace" :style="layout.workspaceStyle">
      <aside class="material-panel">
        <!-- 页签只切换视图；v-show 不销毁 AI 表单或未提交的输入。 -->
        <div class="panel-tabs">
          <button
            type="button"
            :class="{ active: activePanel === 'media' }"
            @click="activePanel = 'media'"
          >
            <EditorIcon name="film" />项目素材<span class="count-badge">{{
              editorState.assets.length
            }}</span>
          </button>
          <button
            type="button"
            :class="{ active: activePanel === 'agent' }"
            @click="activePanel = 'agent'"
          >
            <EditorIcon name="sparkles" />AI 助手<span
              v-if="editorAgent.pending?.status === 'pending'"
              class="notification-dot"
            ></span>
          </button>
          <button type="button" :class="{ active: activePanel === 'subtitles' }" @click="activePanel = 'subtitles'">
            <EditorIcon name="text" />字幕
          </button>
        </div>
        <div class="panel-scroll">
          <section v-show="activePanel === 'subtitles'" class="subtitle-library">
            <div class="library-heading"><strong>全部字幕</strong><span>{{ editorState.subtitles.length }} / 100</span></div>
            <p class="library-hint">在时间线工具栏点击 T 添加，可在此选择重叠或片长之外的字幕。</p>
            <button v-for="subtitle in editorState.subtitles" :key="subtitle.id" type="button"
              class="subtitle-list-item" :class="{ active: subtitle.id === selectedSubtitleId }"
              :disabled="isTimelineInteracting" @click="selectSubtitle(subtitle)"
            ><EditorIcon name="text" /><span><strong>{{ subtitle.text }}</strong>
              <small>{{ subtitle.start.toFixed(2) }} ～ {{ subtitle.end.toFixed(2) }} 秒</small></span></button>
          </section>
          <EditorMediaPanel
            v-show="activePanel === 'media'"
            :assets="editorState.assets" :audio-clips="editorState.audioClips"
            :projects="availableProjects" :asset-load-state="assetLoadState"
            :current-asset-id="assetPreview?.asset.id ?? assetId"
            :selected-audio-id="selectedAudioId" :current-project-id="savedProject?.id ?? null"
            :project-list-error="projectListError" :uploading="isUploading"
            :controls="mediaPanelControls" :silent-loading="canvasPreviewStatus.preparing"
            @upload-video="uploadVideo" @upload-audio="uploadAudio"
            @choose-asset="openAssetPicker" @preview-asset="previewAsset"
            @add-asset="addAssetClip" @select-audio="selectAudio"
          />
          <section v-show="activePanel === 'agent'" class="agent-panel">
            <div class="agent-intro-icon"><EditorIcon name="sparkles" /></div>
            <h3>Agent 编辑助手</h3>
            <p class="trim-note">
              可裁剪片段或成片、添加字幕，也可为已保存项目生成一个新的5秒片段。空项目无需先上传视频。创作需要单独确认，成功后再追加到视频轨末尾；原文件不变，追加可撤销，保存可恢复。
            </p>
            <section v-if="editorAgent.clarifications.length" class="agent-clarifications">
              <div v-for="(turn, index) in editorAgent.clarifications" :key="index">
                <p class="trim-note">你：{{ turn.instruction }}</p>
                <p class="agent-trim-message">{{ turn.reply }}</p>
              </div>
              <p class="trim-note">{{ editorAgent.clarificationLimitReached ? '已达到4轮澄清，请重新开始并合并描述需求。' : '可在下方直接补充，已保留上面的问答。' }}切换编辑目标或修改工程会结束本次澄清；刷新不保留。</p>
              <button type="button" @click="editorAgent.reset(); editorAgent.instruction = ''">重新开始</button>
            </section>
            <section v-if="editorAgent.generationSource" class="agent-generation-reference">
              <strong>基于指定生成方案重新创作</strong>
              <p>来源：记录 {{ editorAgent.generationSource.id.slice(-6) }} · {{ editorAgent.generationSource.ratio }}</p>
              <details><summary>查看原生成方案</summary><p>{{ editorAgent.generationSource.prompt }}</p></details>
              <p>请在下方填写修改要求。引用的是文字方案，不是视频画面；新结果不会覆盖原视频或时间线。</p>
              <button type="button" @click="editorAgent.reset()">取消引用</button>
            </section>
            <form class="agent-trim-form" @submit.prevent="editorAgent.propose">
              <EditorFirstFrame :key="`${savedProject?.id ?? 'draft'}:${editorAgent.generationSource?.id ?? ''}`" :model-value="editorAgent.firstFrameAssetId"
                :disabled="!savedProject || isLoading || isTimelineInteracting"
                @update:model-value="editorAgent.setFirstFrame" @blocked="editorAgent.isFirstFrameBlocked = $event" />
              <label for="trim-instruction">描述编辑要求</label>
              <textarea
                id="trim-instruction"
                ref="agentInstructionElement"
                v-model="editorAgent.instruction"
                rows="4"
                maxlength="1000"
                :placeholder="editorAgent.generationSource ? '例如：动作改成慢跑，风格改成动画，先给方案' : '例如：生成一个5秒的小狗追球结尾，原有内容不要动'"
                :disabled="!canAskAgent || isTimelineInteracting"
              ></textarea>
              <button
                type="submit"
                :disabled="
                  !canAskAgent ||
                  isTimelineInteracting ||
                  editorAgent.isPlanning ||
                  editorAgent.isFirstFrameBlocked ||
                  editorAgent.clarificationLimitReached ||
                  !editorAgent.instruction.trim()
                "
              >
                {{ editorAgent.isPlanning ? '正在整理建议……' : editorAgent.clarifications.length ? '继续补充' : '请求编辑建议' }}
              </button>
              <p class="trim-note">请求会调用文本模型；按内容裁剪或画面配文时 Agent 可按需读取所选视频（MP4，最大20MB），可能消耗理解额度。每次最多读取一次，失败不自动重试。画面配文不是逐字语音字幕。编辑建议点击应用才修改工程，新片段点击确认才生成。{{ editorAgent.generationSource ? '当前只修改指定生成方案，取消引用后可请求编辑原工程。' : !isMediaReady && projectCreationContext ? '当前没有可操作的视频，只能创作新视频或补充需求。' : savedProject ? '' : '生成新片段前，请先保存项目，空项目也可以保存。' }}</p>
            </form>
            <p v-if="editorAgent.error" class="trim-error">{{ editorAgent.error }}</p>
            <details v-if="editorAgent.observation" class="agent-video-observation">
              <summary>Agent 已读取所选视频 · 查看判断依据</summary>
              <p>分析范围：原素材 {{ editorAgent.observation.range.start.toFixed(2) }} ～ {{ editorAgent.observation.range.end.toFixed(2) }} 秒</p>
              <p class="agent-trim-message">{{ editorAgent.observation.content }}</p>
              <p class="trim-note">时间为 AI 估计，请先预览核对。读取视频本身不修改工程；只有应用建议才提交编辑，之后仍可撤销或微调。</p>
            </details>
            <p v-if="editorAgent.message && !editorAgent.clarifications.length" class="agent-trim-message">{{ editorAgent.message }}</p>
            <section v-if="editorAgent.pending" class="agent-trim-proposal">
              <h4>{{ editorAgent.pending.proposal.kind === 'trim_video' ? '裁剪建议' : editorAgent.pending.proposal.kind === 'trim_project' ? '成片裁剪建议' : editorAgent.pending.proposal.kind === 'trim_project_with_subtitle' ? '组合编辑建议' : editorAgent.pending.proposal.kind === 'add_video_captions' ? '画面配文草稿' : '添加字幕建议' }}</h4>
              <template v-if="editorAgent.pending.proposal.kind === 'trim_video'">
              <p>
                原范围：{{ editorAgent.pending.snapshot.range.start.toFixed(2) }} ～
                {{ editorAgent.pending.snapshot.range.end.toFixed(2) }} 秒
              </p>
              <p>
                建议范围：{{ editorAgent.pending.proposal.range.start.toFixed(2) }} ～
                {{ editorAgent.pending.proposal.range.end.toFixed(2) }} 秒
              </p>
              </template>
              <template v-else-if="editorAgent.pending.proposal.kind === 'trim_project_with_subtitle'">
                <ol class="agent-combined-steps">
                  <li>先保留原成片 {{ editorAgent.pending.proposal.range.start.toFixed(2) }} ～ {{ editorAgent.pending.proposal.range.end.toFixed(2) }} 秒，三轨一起截取并前移。</li>
                  <li>再在裁剪后新成片 {{ editorAgent.pending.proposal.subtitle.start.toFixed(2) }} ～ {{ editorAgent.pending.proposal.subtitle.end.toFixed(2) }} 秒添加字幕：{{ editorAgent.pending.proposal.subtitle.text }}</li>
                </ol>
                <p class="trim-note">字幕使用裁剪后的新时间；两步全部合法才一次提交，一次撤销恢复。范围内没有实际内容或字幕越界/满额，整组不执行。</p>
              </template>
              <template v-else-if="editorAgent.pending.proposal.kind === 'trim_project'">
                <p>原成片时长：{{ editorAgent.pending.snapshot.timeline.duration.toFixed(2) }} 秒</p>
                <p>保留成片范围：{{ editorAgent.pending.proposal.range.start.toFixed(2) }} ～ {{ editorAgent.pending.proposal.range.end.toFixed(2) }} 秒</p>
                <p class="trim-note">视频、字幕和音乐一起截取并前移，保留区间起点变为0；一次撤销恢复三轨。不保留末尾纯空白。</p>
              </template>
              <template v-else-if="editorAgent.pending.proposal.kind === 'add_video_captions'">
                <p class="trim-note">下方均为成片时间。可修改文字和时间，预览不入轨；应用后整组只需一次撤销。已有字幕保留，重叠时会一起显示。</p>
                <fieldset v-for="(draft, index) in editorAgent.captionDrafts" :key="index" class="agent-caption-draft"
                  :disabled="editorAgent.pending.status !== 'pending' || editorAgent.isStale || isTimelineInteracting">
                  <legend>字幕 {{ index + 1 }}</legend>
                  <label>文案<textarea v-model="draft.text" rows="2" maxlength="200"></textarea></label>
                  <div class="agent-caption-times">
                    <label>开始（秒）<input v-model.number="draft.start" type="number" min="0" step="0.1"></label>
                    <label>结束（秒）<input v-model.number="draft.end" type="number" min="0" step="0.1"></label>
                  </div>
                </fieldset>
                <p v-if="editorAgent.captionDraftError" class="trim-error">{{ editorAgent.captionDraftError }}</p>
              </template>
              <template v-else>
                <p>字幕文案：{{ editorAgent.pending.proposal.subtitle.text }}</p>
                <p>成片时间：{{ editorAgent.pending.proposal.subtitle.start.toFixed(2) }} ～ {{ editorAgent.pending.proposal.subtitle.end.toFixed(2) }} 秒</p>
                <p class="trim-note">新增一条独立字幕，默认白色36号，不覆盖已有字幕。</p>
              </template>
              <template v-if="editorAgent.pending.status === 'pending'">
                <p v-if="editorAgent.isStale" class="trim-error">
                  编辑状态已变化，旧建议已过期，请重新请求。
                </p>
                <p v-else class="trim-note">尚未应用，不改变正式内容或增加撤销记录。</p>
                <div class="agent-trim-actions">
                  <button
                    v-if="editorAgent.pending.proposal.kind === 'trim_video' || editorAgent.pending.proposal.kind === 'add_video_captions'"
                    type="button"
                    :disabled="!editorAgent.canUseProposal"
                    @click="editorAgent.preview"
                  >
                    {{ editorAgent.pending.proposal.kind === 'add_video_captions' ? '预览字幕' : '预览建议区间' }}
                  </button>
                  <button v-if="editorAgent.isPreviewingCaptions" type="button" @click="editorAgent.stopCaptionPreview">结束字幕预览</button>
                  <button
                    type="button"
                    :disabled="!editorAgent.canUseProposal"
                    @click="editorAgent.apply"
                  >
                    {{ editorAgent.pending.proposal.kind === 'add_video_captions' ? '应用全部字幕' : '应用建议' }}
                  </button>
                  <button type="button" @click="editorAgent.discard">放弃建议</button>
                </div>
              </template>
              <p v-else-if="editorAgent.pending.status === 'discarded'" class="trim-note">
                已放弃，正式内容未因这条建议改变。
              </p>
              <template v-else>
                <p class="trim-note">这条建议已处理；可通过“撤销编辑”恢复修改，保存项目后可再次打开。</p>
                <p v-if="editorAgent.hasEditedAfterApply" class="trim-note">
                  此后编辑状态已发生变化（可能已撤销）；以下只记录那次应用的结果。
                </p>
              </template>
              <p v-if="editorAgent.isSummarizing" class="trim-note">正在根据本次执行回执整理说明……</p>
              <p v-if="editorAgent.summary" class="agent-trim-message">{{ editorAgent.summary }}</p>
              <p v-if="editorAgent.summaryError" class="trim-error">{{ editorAgent.summaryError }}</p>
            </section>
            <EditorGenerations v-if="savedProject && !isLoading" :key="savedProject.id"
              :project-id="savedProject.id" :refresh-key="generationRefreshKey"
              :existing-ids="editorState.assets.map(asset => asset.id)"
              :disabled="isLoading || isSaving || isTimelineInteracting || editorState.assets.length >= 10 || editorState.clips.length >= 200"
              @append="appendGeneratedVideo" @preview="previewAsset" @revise="reviseGeneratedVideo" />
          </section>
          <!-- 保存/上传错误不属于某个页签，切到 AI 助手后也仍然可见。 -->
          <p v-if="projectError" class="trim-error project-error">{{ projectError }}</p>
        </div>
        <div class="panel-footer">
          <span class="safety-dot"></span>非破坏性编辑<span>原始素材始终保留</span>
        </div>
      </aside>

      <button
        type="button"
        class="panel-resizer resizer-left"
        title="拖动调整素材区宽度，双击恢复"
        @pointerdown="layout.start($event, 'left')"
        @dblclick="layout.reset('left')"
      ></button>
      <main class="preview-panel">
        <div class="preview-heading">
          <span>播放器</span
          ><span class="preview-source">{{
            assetPreview
              ? assetPreview.asset.name
              : selectedClip
                ? assetName(selectedClip.assetId)
                : '等待添加素材'
          }}</span
          ><span class="preview-mode">{{ assetPreview ? '原始画面' : '成片画面' }}</span>
        </div>
        <div ref="previewStageElement" class="preview-stage">
          <LazyProjectPreview v-if="canvasPreview" v-show="!assetPreview" :key="canvasPreview.number" ref="canvasPreviewPlayer"
            :snapshot="canvasPreview.snapshot" :start="canvasPreview.start" :autoplay="canvasPreview.autoplay" :resources="previewResources"
            :subtitles="canvasPreview.kind === 'project' ? displayedSubtitles : canvasPreview.snapshot.subtitles"
            :silent-preparing="holdingPreviewFrame"
            @time="handlePreviewTime" @status="handlePreviewStatus" @retry="showProjectPreview()"
            @finish-range="stopRangePreview" :temporary="canvasPreview.kind === 'selection' || canvasPreview.kind === 'agent'" @stop-range="stopRangePreview" />
          <!-- 只有一张旧画面，不是第二个播放器；新帧真正绘制后立即清空像素。 -->
          <div v-show="holdingPreviewFrame && !assetPreview" class="preview-hold">
            <PreviewViewport :ratio="16 / 9"><canvas ref="previewHoldCanvas"></canvas></PreviewViewport>
          </div>
          <SourceVideoPreview v-if="assetPreview" :key="assetPreview.asset.id" :asset-id="assetPreview.asset.id" />
          <p v-if="isLoading">正在读取工程信息...</p>
          <p v-else-if="loadError">{{ loadError }}</p>
          <p v-else-if="!canvasPreview && !assetPreview">时间线为空，可导入素材或打开已有工程。</p>
          <p v-if="videoError" class="trim-error">{{ videoError }}</p>
        </div>
        <div v-if="assetPreview || !canvasPreview" class="preview-footer">
          <span
            ><i></i
            >{{
              assetPreview ? '原素材预览' : canvasPreview ? (canvasPreviewStatus.playing ? '成片预览中' : '时间线预览')
                : '时间线预览'
            }}</span
          ><span>{{
            assetPreview ? '时间线位置已保留，点击轨道可继续编辑' : canvasPreview ? '暂停后可直接编辑；提交或撤销后更新预览，保留播放位置' : '在下方时间线选择片段或定位画面'
          }}</span>
          <button
            v-if="assetPreview"
            type="button"
            class="return-timeline"
            @click="assetPreview = null"
          >
            返回时间线
          </button>
          <span v-else class="preview-quality">原画</span>
        </div>
      </main>
      <button
        type="button"
        class="panel-resizer resizer-right"
        title="拖动调整属性区宽度，双击恢复"
        @pointerdown="layout.start($event, 'right')"
        @dblclick="layout.reset('right')"
      ></button>
      <!-- 根据当前选中对象切换属性，不维护另一套可修改的工程数据。 -->
      <EditorInspector
        :preview-asset="assetPreview?.asset ?? null"
        :selected-audio="selectedAudio" :displayed-audio="displayedAudio"
        :displayed-subtitle="displayedSubtitle" :video="inspectorVideo"
        :interacting="isTimelineInteracting" :loading="isLoading"
        :audio-error="audioError" :subtitle-error="subtitleError"
        :asset-count="editorState.assets.length" :clip-count="editorState.clips.length"
        @audio-volume="changeAudioVolume" @audio-range="updateAudioRange" @delete-audio="deleteAudio"
        @subtitle-change="updateSubtitle" @video-range="updateInspectorRange" @reset-video="resetTrim"
        @video-volume="updateVideoVolume" @set-video-volume="setVideoVolume"
      />
    </div>

    <button
      type="button"
      class="panel-resizer resizer-bottom"
      title="拖动调整时间线高度，双击恢复"
      @pointerdown="layout.start($event, 'bottom')"
      @dblclick="layout.reset('bottom')"
    ></button>
    <section class="timeline-panel" :style="layout.timelineStyle" @contextmenu.prevent="openTimelineMenu($event)">
      <!-- 工具从右侧调试面板收拢到时间线：复用原处理函数和禁用条件，不另建编辑状态。 -->
      <div class="timeline-toolbar">
        <div class="trim-actions editor-history-actions">
          <button
            type="button"
            class="icon-button"
            title="撤销编辑"
            :disabled="!canUndo"
            @click="undoTrim"
          >
            <EditorIcon name="undo" /><span class="tool-caption">撤销编辑</span>
          </button>
          <button
            type="button"
            class="icon-button"
            title="重做编辑"
            :disabled="!canRedo"
            @click="redoTrim"
          >
            <EditorIcon name="redo" /><span class="tool-caption">重做编辑</span>
          </button>
          <span class="tool-divider"></span>
          <button
            type="button"
            class="icon-button"
            :title="selectedAudio ? '删除音乐' : selectedSubtitle ? '删除字幕' : '删除片段'"
            :disabled="selectedSubtitle || selectedAudio ? isLoading || isTimelineInteracting : !canDeleteClip"
            @click="selectedAudio ? deleteAudio() : selectedSubtitle ? deleteSubtitle() : deleteSelectedClip()"
          >
            <EditorIcon name="trash" /><span class="tool-caption">{{ selectedAudio ? '删除音乐' : selectedSubtitle ? '删除字幕' : '删除片段' }}</span>
          </button>
          <span class="tool-divider"></span>
          <button type="button" class="icon-button add-subtitle" title="添加字幕"
            :disabled="isLoading || isTimelineInteracting || !!assetPreview || projectDuration <= 0 || editorState.subtitles.length >= 100"
            @click="addSubtitle"
          >
            <EditorIcon name="text" /><span class="tool-caption">添加字幕</span>
          </button>
        </div>
        <div v-if="(selectedClip || projectDuration > 0 && !editorState.clips.length) && !assetPreview" class="trim-actions">
          <span class="tool-divider"></span>
          <button
            type="button"
            class="icon-button"
            :title="selectedAudio ? '分割音频' : selectedSubtitle ? '分割字幕' : '分割'"
            :disabled="isTimelineInteracting || (!selectedAudio && !selectedSubtitle && (!selectedClip || !isMediaReady))"
            @click="selectedAudio ? splitSelectedAudio() : selectedSubtitle ? splitSelectedSubtitle() : splitSelectedClip()"
          >
            <EditorIcon name="split" /><span class="tool-caption">{{ selectedAudio ? '分割音频' : selectedSubtitle ? '分割字幕' : '分割' }}</span>
          </button>
          <template v-if="!selectedSubtitle && !selectedAudio && selectedClip">
          <button
            type="button"
            class="icon-button"
            title="将当前位置设为起点"
            :disabled="isTimelineInteracting || !isMediaReady"
            @click="setTrimStart"
          >
            <EditorIcon name="start" /><span class="tool-caption">将当前位置设为起点</span>
          </button>
          <button
            type="button"
            class="icon-button"
            title="将当前位置设为终点"
            :disabled="isTimelineInteracting || !isMediaReady"
            @click="setTrimEnd"
          >
            <EditorIcon name="end" /><span class="tool-caption">将当前位置设为终点</span>
          </button>
          <button
            type="button"
            class="icon-button"
            title="恢复完整范围"
            :disabled="isTimelineInteracting || !isMediaReady"
            @click="resetTrim"
          >
            <EditorIcon name="reset" /><span class="tool-caption">恢复完整范围</span>
          </button>
          <span class="tool-divider"></span>
          <button
            type="button"
            class="icon-button"
            title="前移"
            :disabled="!canMoveClipEarlier"
            @click="moveSelectedClip(-1)"
          >
            <EditorIcon name="earlier" /><span class="tool-caption">前移</span>
          </button>
          <button
            type="button"
            class="icon-button"
            title="后移"
            :disabled="!canMoveClipLater"
            @click="moveSelectedClip(1)"
          >
            <EditorIcon name="later" /><span class="tool-caption">后移</span>
          </button>
          </template>
          <span class="tool-divider"></span>
          <template v-if="!isPreviewing">
            <button
              v-if="!selectedSubtitle && !selectedAudio && selectedClip"
              type="button"
              class="icon-button"
              title="预览所选区间"
              :disabled="isTimelineInteracting || !isMediaReady"
              @click="previewTrimRange"
            >
              <EditorIcon name="range" /><span class="tool-caption">预览所选区间</span>
            </button>
            <button
              type="button"
              class="icon-button"
              title="预览成片"
              :disabled="!canTogglePlayback"
              @click="previewProject()"
            >
              <EditorIcon name="play" /><span class="tool-caption">预览成片</span>
            </button>
          </template>
          <button
            v-else
            type="button"
            class="icon-button is-playing"
            :title="previewSource === 'project' ? '停止成片预览' : '停止区间预览'"
            @click="stopRangePreview"
          >
            <EditorIcon name="stop" /><span class="tool-caption">{{
              previewSource === 'project' ? '停止成片预览' : '停止区间预览'
            }}</span>
          </button>
        </div>
        <div class="property-panel">
          <template v-if="selectedAudio && !assetPreview"><span>背景音乐：<b>{{ selectedAudio.name }}</b> · {{ Math.round(selectedAudio.volume * 100) }}%</span></template>
          <template v-else-if="displayedSubtitle && !assetPreview">
            <span>字幕：<b>{{ displayedSubtitle.start.toFixed(2) }} ～ {{ displayedSubtitle.end.toFixed(2) }} 秒</b></span>
          </template>
          <template v-else-if="selectedClip && !assetPreview"
            ><span
              >起点：<b>{{ displayedRange.start.toFixed(2) }} 秒</b></span
            ><span
              >终点：<b>{{ displayedRange.end.toFixed(2) }} 秒</b></span
            ><span
              >保留时长：<b>{{ clipDuration.toFixed(2) }} 秒</b></span
            ></template
          >
          <span v-else class="range-placeholder">{{
            assetPreview ? '正在预览原素材 · 时间线播放头已暂停' : '视频就绪后可以设置裁剪范围'
          }}</span>
        </div>
        <div class="timeline-zoom">
          <button type="button" title="适配全部素材" :disabled="isTimelineInteracting" @click="zoomTimeline()">适配</button>
          <span>－</span><input class="timeline-zoom-input" type="range" min="0" max="8" step="1" title="缩放时间线"
            :value="timelineZoom" :disabled="isTimelineInteracting" @input="zoomTimeline" /><span>＋</span>
        </div>
      </div>
      <!-- 切源加载期间依旧可以停止；错误不能被 isMediaReady 条件隐藏。 -->
      <div v-if="previewError || trimError || clipReorder.error" class="timeline-feedback">
        <p v-if="previewError" class="trim-error">{{ previewError }}</p>
        <p v-if="trimError" class="trim-error">{{ trimError }}</p>
        <p v-if="clipReorder.error" class="trim-error">{{ clipReorder.error }}</p>
      </div>
      <div v-if="isPreviewing && previewSource === 'agent'" class="timeline-feedback">
        正在预览 AI 建议区间，正式裁剪范围未改变。
      </div>
      <div v-if="trimDrag" class="timeline-feedback">正在预览调整，松手确认，按 Esc 取消。</div>
      <div v-if="subtitleDrag.draft" class="timeline-feedback">正在调整字幕时间<span v-if="subtitleDrag.snapTime !== null"> · 已对齐 {{ subtitleDrag.snapTime.toFixed(2) }} 秒</span>，松手确认，按 Esc 取消。</div>
      <div v-if="audioDrag.draft" class="timeline-feedback">正在调整音频，松手确认，按 Esc 取消。</div>
      <div v-if="projectDuration > 0 && !isLoading" ref="timelineScroll" class="timeline-scroll">
      <div
        ref="timelineElement"
        class="timeline-body"
        :style="{ width: 2 ** timelineZoom * 100 + '%' }"
        @pointerdown="startTimelineScrub"
        @click="handleTimelineClick"
      >
        <!-- 时间刻度 -->
        <div class="timeline-ruler">
          <span
            v-for="mark in timelineMarks"
            :key="mark.position"
            class="timeline-mark"
            :class="{ 'is-start': mark.position === 0, 'is-end': mark.position === 100 }"
            :style="{ left: mark.position + '%' }"
          >
            {{ formatTimelineTime(mark.time) }}
          </span>
        </div>

        <div class="subtitle-track">
          <span v-if="!timelineSubtitles.length" class="subtitle-track-placeholder">T · 字幕轨道，点击工具栏 T 添加</span>
          <div v-for="subtitle in timelineSubtitles" :key="subtitle.id"
            class="subtitle-clip" :class="{ 'is-selected': subtitle.id === selectedSubtitleId, 'is-dragging': subtitle.id === subtitleDrag.draft?.id }"
            :style="subtitle.style" :title="`${subtitle.text} · ${subtitle.start.toFixed(2)}～${subtitle.end.toFixed(2)} 秒`"
            @contextmenu.stop.prevent="openTimelineMenu($event, 'subtitle', subtitle.id)"
            @click.stop="handleSubtitleClick(subtitle)"
          >
            <button type="button" class="subtitle-body"
              :disabled="isTimelineInteracting && !subtitleDrag.isPending"
              @pointerdown.stop="subtitleDrag.start($event, subtitle.id, 'move')"
            >{{ subtitle.text }}</button>
            <template v-if="subtitle.id === selectedSubtitleId">
              <button type="button" class="subtitle-handle subtitle-handle-start" title="拖动字幕起点"
                :disabled="isTimelineInteracting && !subtitleDrag.isPending"
                @pointerdown.stop="subtitleDrag.start($event, subtitle.id, 'start')" @click.stop
              >│</button>
              <button type="button" class="subtitle-handle subtitle-handle-end" title="拖动字幕终点"
                :disabled="isTimelineInteracting && !subtitleDrag.isPending"
                @pointerdown.stop="subtitleDrag.start($event, subtitle.id, 'end')" @click.stop
              >│</button>
            </template>
          </div>
        </div>

        <!-- 按成片时间绘制；源范围仍保留在片段数据中，不修改原文件。 -->
        <div class="video-track">
          <div
            v-for="(clip, index) in timelineClips"
            :key="clip.id"
            class="video-clip"
            :title="clip.title"
            :class="{
              'is-selected': clip.isSelected,
              'is-reordering': clipReorder.draggedClipId === clip.id,
            }"
            :style="clip.style"
            @pointerdown="startClipReorder($event, clip.id)"
            @contextmenu.stop.prevent="openTimelineMenu($event, 'video', clip.id)"
          >
            <!--
              外层对应完整的时间范围。
              内层稍微向两侧缩进，只产生视觉缝隙，不改变时间数据。
            -->
            <div class="clip-surface">
              <TimelineThumbnails :asset-id="clip.assetId" :source-start="clip.sourceStart" :source-end="clip.sourceEnd" />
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
              >
                │
              </button>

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
              >
                │
              </button>
            </div>
          </div>
          <!-- 插入线不占时间，拖动中不改变正式片段顺序。 -->
          <div
            v-if="clipReorder.markerPercent !== null"
            class="clip-insert-marker"
            :style="{ left: clipReorder.markerPercent + '%' }"
          ></div>
        </div>

        <div class="audio-track">
          <div v-for="(audio, index) in displayedAudioClips" :key="audio.id" class="audio-clip"
            @contextmenu.stop.prevent="openTimelineMenu($event, 'audio', audio.id)"
            :class="{ 'is-selected': audio.id === selectedAudioId }"
            :style="{ left: audio.start / timelineAxisDuration * 100 + '%', width: (audio.sourceEnd - audio.sourceStart) / timelineAxisDuration * 100 + '%' }"
            @pointerdown.stop="audioDrag.start($event, 'move', audio.id)" @click.stop="!audioDrag.consumeClick() && selectAudio(audio.id)">
            <button v-if="audio.id === selectedAudioId" type="button" class="audio-handle audio-handle-start" title="拖动音频入点"
              @pointerdown.stop.prevent="audioDrag.start($event, 'start', audio.id)" @click.stop></button>
            <EditorIcon name="music" /><span>{{ audio.name }} · {{ index + 1 }}</span>
            <button v-if="audio.id === selectedAudioId" type="button" class="audio-handle audio-handle-end" title="拖动音频出点"
              @pointerdown.stop.prevent="audioDrag.start($event, 'end', audio.id)" @click.stop></button>
          </div>
          <span v-if="!displayedAudioClips.length" class="audio-track-placeholder">♫ · 在项目素材中导入背景音乐</span>
        </div>

        <!-- 只提示字幕当前吸附位置，不接收指针，也不移动播放头。 -->
        <div v-if="subtitleDrag.snapTime !== null" class="timeline-snap-line"
          :style="{ left: subtitleDrag.snapTime / timelineAxisDuration * 100 + '%' }"
        ></div>

        <!-- 播放头 -->
        <div
          v-if="showProjectPlayhead || assetPreview"
          class="timeline-playhead"
          :class="{ 'is-source-preview': !!assetPreview }"
          :style="{ left: (assetPreview ? assetPreview.playhead : playheadPercent) + '%' }"
        ><button type="button" class="playhead-handle" title="拖动播放头"></button></div>
      </div>
      </div>

      <p v-else class="timeline-empty">
        {{
          editorState.assets.length && !isLoading
            ? '时间线为空，可从项目素材再次加入片段'
            : '视频就绪后显示时间线'
        }}
      </p>


      <div class="timeline-footer">
        <span class="track-tag"><EditorIcon name="film" />视频轨道</span
        ><span>{{
          '拖动片段调整顺序 · 拖动边缘调整范围'
        }}</span
        ><span>删除仅移除片段引用，可撤销</span>
      </div>
    </section>
    <div v-if="timelineMenu" ref="timelineMenuElement" class="timeline-context-menu"
      :style="{ left: timelineMenu.x + 'px', top: timelineMenu.y + 'px' }" @contextmenu.prevent>
      <p>{{ timelineMenu.kind === 'video' ? '视频片段' : timelineMenu.kind === 'subtitle' ? '字幕片段' : timelineMenu.kind === 'audio' ? '音频片段' : '时间线' }}</p>
      <template v-if="timelineMenu.kind">
        <button type="button" :disabled="isLoading || isTimelineInteracting || !!assetPreview"
          @click="runTimelineMenuAction('split')"><EditorIcon name="split" />在播放头处分割</button>
        <button type="button" class="menu-delete" :disabled="isLoading || isTimelineInteracting"
          @click="runTimelineMenuAction('delete')"><EditorIcon name="trash" />删除{{ timelineMenu.kind === 'video' ? '片段' : timelineMenu.kind === 'subtitle' ? '字幕' : '音频' }}</button>
        <hr />
      </template>
      <button type="button" :disabled="!canUndo" @click="runTimelineMenuAction('undo')"><EditorIcon name="undo" />撤销编辑</button>
      <button type="button" :disabled="!canRedo" @click="runTimelineMenuAction('redo')"><EditorIcon name="redo" />重做编辑</button>
      <template v-if="!timelineMenu.kind">
        <hr />
        <button type="button" :disabled="isLoading || isTimelineInteracting || !!assetPreview || projectDuration <= 0 || editorState.subtitles.length >= 100"
          @click="runTimelineMenuAction('subtitle')"><EditorIcon name="text" />添加字幕</button>
        <button type="button" :disabled="!canTogglePlayback" @click="runTimelineMenuAction('play')"><EditorIcon :name="isPreviewing ? 'pause' : 'play'" />{{ isPreviewing ? '暂停预览' : '播放成片' }}<span>Space</span></button>
      </template>
    </div>
  </div>
  <AssetPicker v-if="assetPickerOpen" :existing-ids="editorState.assets.map(asset => asset.id)"
    :adding="isAddingAsset" :error="assetPickerError" @select="addLibraryVideo" @close="closeAssetPicker" />
  <LazyProjectExport v-if="exportSnapshot" :snapshot="exportSnapshot" :name="projectName" @close="exportSnapshot = null" />
</template>

<style scoped>
.timeline-context-menu { position: fixed; z-index: 1000; width: 196px; max-width: calc(100vw - 16px); padding: 6px; border: 1px solid #e0e8ef; border-radius: 9px; background: #fff; box-shadow: 0 8px 30px #1b39452b; }
.timeline-context-menu p { margin: 3px 8px 6px; color: #84909f; font-size: 11px; }
.timeline-context-menu button { display: flex; align-items: center; gap: 9px; width: 100%; padding: 9px 8px; border: 0; border-radius: 5px; background: transparent; color: #344b60; text-align: left; font-size: 12px; cursor: pointer; }
.timeline-context-menu button:hover:not(:disabled) { background: #edf8fc; color: #089fc1; }
.timeline-context-menu button:disabled { color: #b7c1cb; cursor: default; }
.timeline-context-menu .menu-delete:not(:disabled) { color: #cf5353; }
.timeline-context-menu button span { margin-left: auto; color: #9aa7b3; font-size: 10px; }
.timeline-context-menu hr { border: 0; border-top: 1px solid #edf1f5; margin: 4px 3px; }
/* 工作台沿用全站浅色主题；只有媒体舞台用深色，突出画面而非模拟整套专业软件。 */
.editor-page {
  --editor-accent: #089fc1;
  --editor-line: #e7ecf1;
  --editor-muted: #84909f;
  display: flex;
  flex-direction: column;
  height: 100dvh;
  min-width: 1200px;
  overflow: hidden;
  background: #f2f4f7;
  color: #263343;
  font-family: Inter, 'PingFang SC', 'Microsoft YaHei', sans-serif;
  font-size: 12px;
}
.editor-page :deep(*) {
  box-sizing: border-box;
}
button,
input,
textarea {
  font: inherit;
}
button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition:
    background 0.15s,
    color 0.15s,
    border-color 0.15s;
}
button:disabled {
  cursor: not-allowed;
  opacity: 0.38;
}
button:focus-visible,
input:focus-visible,
textarea:focus-visible {
  outline: 2px solid #40bad2;
  outline-offset: 3px;
}
.editor-header {
  height: 60px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  padding: 0 22px 0 14px;
  background: #fff;
  border-bottom: 1px solid var(--editor-line);
}
.editor-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 14px;
  font-weight: 650;
  white-space: nowrap;
}
.back-button {
  width: 28px;
  height: 30px;
  border: 0;
  background: transparent;
  color: #687583;
  border-radius: 6px;
}
.back-button:hover {
  background: #f0f4f7;
}
.brand-mark {
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  background: #e7f7fb;
  color: #089fc1;
  border-radius: 9px;
}
.editor-badge {
  font-size: 10px;
  font-weight: 500;
  color: #8994a1;
  border: 1px solid var(--editor-line);
  border-radius: 4px;
  padding: 3px 5px;
  margin-left: 4px;
}
.project-toolbar {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
}
.project-name input {
  width: 175px;
  padding: 7px 10px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  text-align: right;
  color: #253142;
  font-weight: 600;
}
.project-name input:hover,
.project-name input:focus {
  background: #f7f9fb;
  border-color: var(--editor-line);
}
.save-status {
  display: flex;
  align-items: center;
  gap: 5px;
  color: #8a95a1;
  font-size: 11px;
  white-space: nowrap;
}
.autosave-note { color: #8a95a1; font-size: 10px; white-space: nowrap; }
.autosave-note.is-paused { color: #c65d4b; }
.save-status i,
.safety-dot,
.preview-footer i {
  width: 5px;
  height: 5px;
  display: inline-block;
  background: #31b99b;
  border-radius: 50%;
  flex-shrink: 0;
}
.save-status.is-dirty i {
  background: #e7b154;
}
.header-divider,
.tool-divider {
  width: 1px;
  height: 18px;
  background: var(--editor-line);
  flex-shrink: 0;
  margin: 0 5px;
}
.text-button,
.save-button,
.export-button {
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--editor-line);
  border-radius: 6px;
  background: #fff;
  color: #455465;
  white-space: nowrap;
}
.text-button {
  border-color: transparent;
}
.text-button:hover,
.save-button:hover {
  background: #f5f8fa;
  border-color: #cad5df;
}
.export-button {
  background: var(--editor-accent);
  border-color: transparent;
  color: #fff;
}
.export-button:disabled {
  opacity: 1;
  background: #edf2f5;
  color: #9aa6b2;
}

.editor-workspace {
  display: grid;
  flex: 1;
  min-height: 0;
  padding: 10px 12px 0;
  gap: 0;
}
.material-panel {
  min-width: 0;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: #fff;
  border: 1px solid var(--editor-line);
  border-radius: 10px;
  overflow: hidden;
}
.panel-tabs {
  display: flex;
  height: 51px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--editor-line);
  padding: 0 16px;
  gap: 22px;
}
.panel-tabs button {
  position: relative;
  padding: 0;
  border: 0;
  background: transparent;
  color: #8993a1;
  font-weight: 550;
}
.panel-tabs button.active {
  color: #158dab;
}
.panel-tabs button.active::after {
  content: '';
  position: absolute;
  bottom: -1px;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--editor-accent);
}
.count-badge {
  font-size: 10px;
  font-weight: 500;
  padding: 1px 5px;
  border-radius: 4px;
  background: #eef3f6;
  color: #7c8b98;
}
.notification-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #0ba8c5;
}
.panel-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 16px;
  scrollbar-width: thin;
  scrollbar-color: #dce3e9 transparent;
}
.library-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 15px;
}
.library-heading strong {
  font-size: 13px;
  font-weight: 600;
}
.library-heading > span {
  color: #97a1ad;
  font-size: 10px;
}
.library-hint {
  font-size: 10px;
  color: #9aa4af;
  margin: 9px 0 19px;
  text-align: center;
}
.panel-footer {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 13px 16px;
  border-top: 1px solid var(--editor-line);
  color: #82909e;
  font-size: 10px;
}
.panel-footer > span:last-child {
  margin-left: auto;
  color: #abb4bd;
}
.safety-dot {
  width: 4px;
  height: 4px;
}

.agent-intro-icon {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  background: #ecf8fc;
  color: #169eb9;
  border-radius: 10px;
  margin-bottom: 14px;
}
.agent-panel h3 {
  font-size: 15px;
  font-weight: 600;
  margin: 0 0 10px;
}
.agent-video-observation { margin: 14px 0; padding: 12px; border: 1px solid #dbeaf0; border-radius: 9px; background: #f7fcfe; }
.agent-video-observation summary { color: #168da7; cursor: pointer; font-size: 12px; }
.agent-video-observation > p { font-size: 12px; line-height: 1.8; overflow-wrap: anywhere; }
.agent-generation-reference {
  margin: 14px 0;
  padding: 12px;
  border: 1px solid #cbe6ef;
  border-radius: 8px;
  background: #f2fafc;
  color: #44657b;
  font-size: 12px;
  line-height: 1.8;
}
.agent-generation-reference p { margin: 6px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.agent-generation-reference summary { cursor: pointer; }
.agent-generation-reference button { border: 0; background: transparent; color: #168daa; padding: 0; cursor: pointer; }
.agent-caption-draft { margin: 12px 0; padding: 10px; border: 1px solid #dbeaf0; border-radius: 8px; }
.agent-caption-draft legend { color: #168da7; font-size: 12px; }
.agent-caption-draft label { display: flex; flex-direction: column; gap: 5px; font-size: 12px; color: #64748b; }
.agent-caption-draft textarea, .agent-caption-draft input { box-sizing: border-box; width: 100%; min-width: 0; padding: 7px; border: 1px solid #dbe3ec; border-radius: 5px; font: inherit; color: #243b53; background: white; }
.agent-caption-times { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 8px; }
.agent-trim-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 22px;
}
.agent-trim-form > label {
  font-size: 11px;
  color: #63758a;
}
.agent-trim-form textarea {
  width: 100%;
  min-height: 110px;
  padding: 12px;
  border: 1px solid #dfe7ee;
  border-radius: 8px;
  background: #f9fbfc;
  color: #33485c;
  resize: vertical;
  line-height: 1.8;
}
.agent-trim-form textarea::placeholder {
  color: #a1adb9;
}
.agent-trim-form > button {
  height: 35px;
  background: #119ebc;
  border: 0;
  border-radius: 6px;
  color: #fff;
}
.agent-clarifications {
  margin: 14px 0;
  padding-bottom: 14px;
  border-bottom: 1px solid #e5eef3;
}
.agent-trim-proposal {
  margin-top: 18px;
  padding: 13px;
  background: #f0f9fc;
  border: 1px solid #d7edf3;
  border-radius: 8px;
}
.agent-trim-proposal h4 {
  margin: 0 0 10px;
  font-size: 12px;
}
.agent-trim-proposal p,
.agent-trim-message {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 11px;
  line-height: 1.8;
}
.agent-trim-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 12px;
}
.agent-trim-actions button,
.agent-clarifications > button {
  padding: 6px 8px;
  border: 1px solid #c8e2ec;
  color: #20849e;
  background: #fff;
  border-radius: 5px;
  font-size: 11px;
}
.agent-trim-actions button:nth-child(2) {
  background: #149db7;
  color: #fff;
  border-color: #149db7;
}
.trim-note {
  color: #94a0ad;
  font-size: 11px;
  line-height: 1.9;
  margin: 8px 0;
}
.trim-error {
  color: #ca5961;
  font-size: 11px;
  line-height: 1.7;
  margin: 0;
}
.project-error {
  padding: 10px;
  margin-top: 12px;
  background: #fff2f3;
  border: 1px solid #f6dce0;
  border-radius: 6px;
}

.preview-panel {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: #fff;
  border: 1px solid var(--editor-line);
  border-radius: 10px;
}
.preview-heading {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  height: 34px;
  padding: 0 14px;
  gap: 16px;
  border-bottom: 1px solid var(--editor-line);
  color: #53677b;
  font-size: 11px;
}
.preview-source {
  color: #99a5b1;
  max-width: 50%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.preview-mode {
  margin-left: auto;
  color: #99a5b1;
  font-size: 10px;
}
.preview-stage {
  position: relative;
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0;
  padding: 0;
  overflow: hidden;
  /* 外层只做浅色留白，深色背景仅保留在实际视频画面内。 */
  background: #f3f5f7;
}
.preview-hold { position: absolute; inset: 10px 12px 58px; z-index: 2; display: flex; pointer-events: none; }
.preview-hold canvas { display: block; width: 100%; height: 100%; }
.timeline-preview-content {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  width: 100%;
  align-items: center;
  justify-content: center;
  gap: 8px;
}
.timeline-preview-content > p:not(.preview-time) {
  color: #8493a3;
  font-size: 12px;
  text-align: center;
  line-height: 1.8;
  max-width: 460px;
}
.preview-time {
  color: #8091a3;
  margin: 0;
  font-size: 10px;
  letter-spacing: 0.3px;
  flex-shrink: 0;
  font-variant-numeric: tabular-nums;
}
.preview-footer {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 16px;
  height: 28px;
  padding: 0 14px;
  color: #98a4b0;
  font-size: 10px;
  border-top: 1px solid var(--editor-line);
}
.preview-footer > span:first-child {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #74889a;
}
.preview-footer i {
  width: 4px;
  height: 4px;
  background: #22b4c7;
}
.preview-quality {
  margin-left: auto;
  border: 1px solid #dce4eb;
  padding: 2px 5px;
  border-radius: 3px;
}
.return-timeline {
  margin-left: auto;
  padding: 2px 7px;
  border: 1px solid #c8e5ed;
  border-radius: 4px;
  background: #edf8fb;
  color: #21869e;
  font-size: 10px;
}

.timeline-panel {
  position: relative;
  flex: 0 0 270px;
  min-height: 0;
  padding: 0 22px;
  background: #fff;
  border-top: 1px solid #dfe6ed;
  overflow-y: auto;
  scrollbar-width: thin;
}
.timeline-toolbar {
  display: flex;
  align-items: center;
  gap: 0;
  min-height: 43px;
  padding: 4px 0 8px;
  border-bottom: 1px solid #edf1f5;
}
.trim-actions {
  display: flex;
  align-items: center;
  gap: 3px;
  flex-shrink: 0;
}
.icon-button {
  position: relative;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  background: transparent;
  color: #68798a;
  border-radius: 5px;
}
.icon-button:hover:not(:disabled) {
  color: #0d91af;
  background: #eaf6fa;
}
.icon-button.is-playing {
  color: #109ab5;
  background: #e9f7fa;
}
.icon-button[title='删除片段']:hover:not(:disabled) {
  color: #d35f69;
  background: #fff0f1;
}
/* 说明只在悬停/键盘聚焦时出现，默认保持图标工具栏紧凑；不是一排缩小的文字按钮。 */
.tool-caption {
  position: absolute;
  left: 50%;
  bottom: calc(100% + 9px);
  transform: translateX(-50%);
  padding: 6px 9px;
  border-radius: 5px;
  color: #f7fafc;
  background: #293748;
  box-shadow: 0 3px 12px #17273320;
  font-size: 10px;
  font-weight: 400;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  visibility: hidden;
  z-index: 10;
}
.icon-button:hover .tool-caption,
.icon-button:focus-visible .tool-caption {
  opacity: 1;
  visibility: visible;
}
.property-panel {
  margin-left: auto;
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px 18px;
  padding-left: 20px;
  color: #9aa5b2;
  font-size: 10px;
}
.property-panel b {
  color: #53687f;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  margin-left: 4px;
}
.range-placeholder {
  color: #a7b0ba;
}
.timeline-feedback {
  display: flex;
  align-items: center;
  gap: 12px;
  color: #8c9aaa;
  font-size: 10px;
  padding: 5px 0;
}
.timeline-body {
  position: relative;
  cursor: pointer;
  user-select: none;
  touch-action: none;
}
.project-transport { flex-shrink: 0; width: 100%; display: flex; align-items: center; justify-content: space-between; min-height: 32px; color: #8091a3; font-size: 10px; }
.transport-time, .transport-hint { flex: 1; font-variant-numeric: tabular-nums; }
.transport-hint { text-align: right; }
.preview-play-toggle { display: grid; place-items: center; width: 32px; height: 28px; padding: 0; border: 0; border-radius: 5px; background: #ecf6fa; color: #168ca6; }
.preview-play-toggle:hover { background: #dceff5; }
.timeline-scroll { overflow-x: auto; overflow-y: hidden; padding-top: 5px; scrollbar-width: thin; }
.timeline-zoom { display: flex; align-items: center; gap: 7px; margin-left: 12px; flex-shrink: 0; color: #8b9aa7; }
.timeline-zoom input { width: 85px; accent-color: #149fb6; }
.timeline-zoom button { border: 0; background: #f2f6f8; color: #63818e; padding: 3px 6px; border-radius: 3px; font-size: 10px; }
.empty-frame-caption { position: absolute; inset: 0; display: grid; place-items: center; color: #52616d; font-size: 12px; pointer-events: none; }
.audio-handle { position: absolute; top: 0; bottom: 0; width: 8px; padding: 0; border: 0; background: #438e70; cursor: ew-resize; touch-action: none; }
.audio-handle::after { content: ''; position: absolute; top: 7px; bottom: 7px; left: 3px; width: 1px; background: #fff; }
.audio-handle-start { left: 0; border-radius: 3px 0 0 3px; }
.audio-handle-end { right: 0; border-radius: 0 3px 3px 0; }
.audio-clip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.audio-track { position: relative; height: 38px; margin-top: 6px; background: #f6faf8; }
.audio-clip { display: flex; align-items: center; gap: 6px; position: absolute; top: 4px; left: 0; height: 30px; box-sizing: border-box; padding: 0 9px; border: 1px solid #bedbcd; border-radius: 4px; background: #e1f0e8; color: #397c63; text-align: left; font-size: 11px; }
.audio-clip.is-selected { border-color: #3a9b78; box-shadow: inset 0 0 0 1px #3a9b78; }
.audio-track-placeholder { padding-left: 10px; font-size: 10px; line-height: 38px; color: #9eaea5; }
.timeline-ruler {
  position: relative;
  height: 38px;
  border-bottom: 1px solid #e5ebf1;
  background: repeating-linear-gradient(90deg, #dfe6ee 0 1px, transparent 1px 2.5%) left bottom /
    100% 4px no-repeat;
}
.timeline-mark {
  position: absolute;
  top: 0;
  font-size: 10px;
  color: #93a0ae;
  font-variant-numeric: tabular-nums;
  transform: translateX(-50%);
}
.timeline-mark.is-start {
  transform: none;
}
.timeline-mark.is-end {
  transform: translateX(-100%);
}
.subtitle-track {
  position: relative;
  height: 38px;
  background: #fcfaf7;
  border-bottom: 1px solid #eee9e1;
}
.subtitle-list-item {
  width: 100%;
  justify-content: flex-start;
  padding: 12px;
  margin-bottom: 8px;
  border: 1px solid #e9e1d6;
  border-radius: 7px;
  color: #96764d;
  background: #fffcf7;
  text-align: left;
}
.subtitle-list-item.active {
  border-color: #b88d58;
  background: #fbf1e3;
}
.subtitle-list-item > span {
  min-width: 0;
}
.subtitle-list-item strong {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-bottom: 5px;
  font-weight: 500;
}
.subtitle-list-item small {
  color: #a89c8d;
  font-size: 10px;
}
.subtitle-track-placeholder {
  padding-left: 10px;
  font-size: 10px;
  line-height: 38px;
  color: #b4a28c;
}
.subtitle-clip {
  position: absolute;
  top: 7px;
  height: 24px;
  padding: 0;
  display: block;
  border: 1px solid #e2c9a7;
  border-radius: 4px;
  background: #f4e6d4;
  color: #916d43;
  font-size: 11px;
}
.subtitle-body {
  display: block;
  width: 100%;
  height: 100%;
  padding: 0 10px;
  border: 0;
  border-radius: inherit;
  color: inherit;
  background: transparent;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
  cursor: grab;
  touch-action: none;
}
.subtitle-clip.is-dragging .subtitle-body { cursor: grabbing; }
.subtitle-handle {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 7px;
  padding: 0;
  border: 0;
  border-radius: 2px;
  background: #bb8a4e;
  color: #fff;
  font-size: 9px;
  cursor: ew-resize;
  touch-action: none;
}
.subtitle-handle-start { left: 0; }
.subtitle-handle-end { right: 0; }
.subtitle-clip.is-selected {
  z-index: 1;
  border: 2px solid #bb8a4e;
  background: #f0dbbf;
}
.video-track {
  position: relative;
  height: 78px;
  padding: 0;
  overflow: hidden;
  background: #f8fafc;
  border-bottom: 1px solid #f0f3f6;
}
/* 外层依旧严格对应成片时间。视觉圆角和空隙只放内层，不能用 gap 改变坐标。 */
.video-clip {
  position: absolute;
  top: 13px;
  height: 50px;
  box-sizing: border-box;
  padding: 0;
  background: transparent;
  cursor: pointer;
  touch-action: none;
}
.clip-surface {
  position: absolute;
  inset: 0 min(2px, 10%);
  display: flex;
  align-items: center;
  border-radius: 5px;
  background: linear-gradient(180deg, #e7eef5, #e0e9f2);
  color: #648099;
  cursor: grab;
  box-shadow: inset 0 0 0 1px #dbe5ee;
}
.video-clip.is-selected .clip-surface {
  background: linear-gradient(180deg, #dcf4f8, #d2edf3);
  color: #237e98;
  box-shadow: inset 0 0 0 2px #27aac3;
}
.video-clip.is-reordering .clip-surface {
  opacity: 0.55;
  cursor: grabbing;
}
.clip-label {
  position: absolute;
  top: 4px;
  left: 10px;
  right: 10px;
  min-width: 0;
  padding: 2px 4px;
  border-radius: 3px;
  background: rgb(20 42 61 / 68%);
  color: #fff;
  pointer-events: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
}
.trim-handle {
  position: absolute;
  top: 0;
  width: 7px;
  height: 100%;
  padding: 0;
  border: 0;
  background: #27aac3;
  color: white;
  font-size: 10px;
  cursor: ew-resize;
  touch-action: none;
  z-index: 1;
}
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
.timeline-playhead {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: #20a8c1;
  transform: translateX(-50%);
  pointer-events: none;
  z-index: 3;
}
.timeline-snap-line {
  position: absolute;
  top: 0;
  bottom: 0;
  border-left: 1px dashed #b2659b;
  transform: translateX(-50%);
  pointer-events: none;
  z-index: 5;
}
.playhead-handle {
  position: absolute;
  top: -2px;
  left: -8px;
  width: 17px;
  height: 20px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: ew-resize;
  pointer-events: auto;
  touch-action: none;
}
.playhead-handle::before {
  content: '';
  position: absolute;
  top: 1px;
  left: 4px;
  width: 9px;
  height: 10px;
  background: #20a8c1;
  clip-path: polygon(0 0, 100% 0, 100% 60%, 50% 100%, 0 60%);
}
.timeline-playhead.is-source-preview,
.timeline-playhead.is-source-preview .playhead-handle::before {
  background: #a2acb8;
}
.timeline-empty {
  height: 103px;
  margin: 12px 0 0;
  display: grid;
  place-items: center;
  border: 1px dashed #e2e8ee;
  border-radius: 6px;
  color: #a0adba;
  font-size: 11px;
  background: #fafcfd;
}
.timeline-footer {
  display: flex;
  align-items: center;
  gap: 14px;
  height: 22px;
  font-size: 9px;
  color: #a4afba;
}
.track-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: #8092a4;
}
.track-tag .editor-icon {
  width: 12px;
  height: 12px;
}
.timeline-footer > span:last-child {
  margin-left: auto;
}
@media (max-width: 1360px) {
  .editor-header {
    padding-right: 16px;
  }
  .editor-brand {
    gap: 7px;
  }
  .editor-badge {
    display: none;
  }
  .project-toolbar {
    gap: 6px;
  }
  .project-name input {
    width: 145px;
  }
  .property-panel {
    gap: 7px;
    font-size: 9px;
    padding-left: 8px;
  }
  .timeline-panel {
    padding: 0 18px;
  }
}
/* 四区布局的三条分隔线：点击区域有6px，视觉线只在悬停/拖动时强调。 */
.panel-resizer {
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  touch-action: none;
  position: relative;
  z-index: 6;
}
.resizer-left,
.resizer-right {
  cursor: col-resize;
  min-height: 0;
}
.resizer-bottom {
  cursor: row-resize;
  height: 8px;
  flex: 0 0 8px;
  margin: 0 12px;
}
.panel-resizer::after {
  content: '';
  position: absolute;
  background: transparent;
  border-radius: 2px;
  transition: background 0.15s;
}
.resizer-left::after,
.resizer-right::after {
  width: 2px;
  top: 12px;
  bottom: 12px;
  left: 2px;
}
.resizer-bottom::after {
  height: 2px;
  left: 12px;
  right: 12px;
  top: 3px;
}
.panel-resizer:hover::after,
.panel-resizer:active::after {
  background: #56b7ca;
}
.editor-page.is-panel-resizing :deep(*) {
  user-select: none;
}
</style>

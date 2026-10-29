<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { useRouter, useRoute, RouterLink, onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { getVideoTask } from '@/shared/api/videoTasks'
import { getAssetFileUrl, uploadEditorVideo, uploadEditorAudio, type AssetSummary } from '@/shared/api/assets'
import { getEditorProject, getEditorProjectList, saveEditorProject, getSnapshotAssets, getSnapshotAudioClips, audioClipSchema, audioClipEnd, hasAudioOverlap, subtitleSchema, type Subtitle, type EditorProject, type ProjectSnapshot, type ProjectAsset, type AudioClip } from '@/shared/api/editorProjects'
import { readAssetDuration } from './assetMetadata'
import { waitForMetadata, seekVideo, playVideo } from './mediaPlayback'
import { isValidTrimRange, type SubtitleInput, type ProjectTrimResult, type ProjectSubtitleResult } from '@/shared/api/editorAgent'
import { useEditorAgent } from './useEditorAgent'
import { trimProjectTracks, trimProjectWithSubtitle } from './trimProject'
import { releaseMedia } from '@/shared/media/releaseMedia'
import {
  buildProjectClips,
  locateProjectTime,
  getProjectTime,
} from './projectTimeline'
import { useClipReorder } from './useClipReorder'
import EditorIcon from './EditorIcon.vue'
import AssetThumbnail from './AssetThumbnail.vue'
import AssetPicker from './AssetPicker.vue'
import TimelineThumbnails from './TimelineThumbnails.vue'
import PreviewViewport from './PreviewViewport.vue'
import SourceVideoPreview from './SourceVideoPreview.vue'
import SubtitleOverlay from './SubtitleOverlay.vue'
import { useEditorLayout } from './useEditorLayout'
import { useSubtitleDrag } from './useSubtitleDrag'
import BackgroundAudio from './BackgroundAudio.vue'
import { useAudioDrag } from './useAudioDrag'
import ProjectExport from './ProjectExport.vue'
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
const isVideoPlaying = ref(false)
// 无视频覆盖的位置仍是合法成片位置，不再夹回最后一帧。
const emptyFrameTime = ref<number | null>(null)
// 切源/异步seek期间视频时间尚不可信，先保留目标成片位置；暂停等待也不能丢失它。
const pendingProjectTime = ref<number | null>(null)
const timelineZoom = ref(0)
const timelineScroll = ref<HTMLElement | null>(null)
const audioError = ref('')
const exportSnapshot = shallowRef<ExportSnapshot | null>(null)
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
// 只有明确的首次导入才允许元数据创建完整片段；空数组本身不是初始化指令。
const initialAssetId = ref('')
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
  videoElement.value?.pause()
  assetPreview.value = null
  exportSnapshot.value = copyEditorState(editorState.value)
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
      activateClipSource({ id: '', assetId: asset.id, sourceStart: 0, sourceEnd: 0 }, 0)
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
  videoElement.value?.pause()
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
  videoElement.value?.pause()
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
  videoElement.value?.pause()
  editorAgent.reset()
  selectedSubtitleId.value = null
  selectedAudioId.value = id
  audioError.value = ''
}

function commitAudioClips(clips: AudioClip[]) {
  // 音频编辑不改变视频映射。保留纯音频区域的播放头，不能被通用状态恢复重置到视频末尾。
  const position = emptyFrameTime.value
  const next = copyEditorState(editorState.value)
  next.audioClips = clips
  commitEditorChange(next)
  if (position !== null && projectDuration.value > videoDuration.value) {
    emptyFrameTime.value = Math.max(videoDuration.value, Math.min(position, projectDuration.value))
  }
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
  videoElement.value?.pause()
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
  videoElement.value?.pause()
  commitAudioClips(clips)
}

function deleteAudio() {
  if (!selectedAudio.value || isLoading.value || isTimelineInteracting.value) return
  // 不做波纹删除：后面的音频位置和视频轨都不变，删除处自然留下空白。
  videoElement.value?.pause()
  commitAudioClips(editorState.value.audioClips.filter(a => a.id !== selectedAudioId.value))
}

function splitSelectedAudio() {
  const clip = selectedAudio.value
  const video = videoElement.value
  if (!clip || isTimelineInteracting.value || isLoading.value || assetPreview.value) return
  stopRangePreview()
  video?.pause()
  if (video && emptyFrameTime.value === null) currentTime.value = video.currentTime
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
  videoElement.value?.pause()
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

// 选择片段只切换“当前播放器资源”，不能重建整个项目的片段数组。
function activateClipSource(clip: VideoClip, time = clip.sourceStart, preserveAgent = false) {
  if (assetId.value === clip.assetId && isMediaReady.value && !videoError.value) {
    if (videoElement.value) videoElement.value.currentTime = time
    currentTime.value = time
    return
  }
  // 旧video带:key会被替换，先终止旧文件读取，不能只等待DOM回收解码资源。
  const previous = videoElement.value
  if (previous && assetId.value !== clip.assetId) releaseMedia(previous)
  else previous?.pause()
  if (!preserveAgent) editorAgent.reset()
  clearTrimDrag()
  clipReorder.cancel()
  // 旧资源已不再由播放器读取，素材列表不能永远显示“读取中”。
  if (assetLoadState.value[assetId.value] === 'loading') delete assetLoadState.value[assetId.value]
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
  originalTime: number
}

const timelineElement = ref<HTMLElement | null>(null)
// 正式范围仍是trimStart/trimEnd。移动指针只改草稿，松手后才统一提交。
const trimDraft = ref<TrimRange | null>(null)
// shallowRef只跟踪整个拖动记录的替换，不需要把DOM元素等内部字段变成响应式。
const trimDrag = shallowRef<TrimDrag | null>(null)
// 播放头定位是界面状态，不写进工程或撤销栈。切源等待时仍显示本次拖动的位置。
const scrubTime = ref<number | null>(null)
let cancelTimelineScrub: (() => void) | null = null
let suppressTimelineClick = false
const clipReorder = reactive(useClipReorder({
  canStart: () =>
    isMediaReady.value &&
    !!videoElement.value &&
    !trimDrag.value && !isUploading.value,

  getClips: () => projectClips.value,
  getDuration: () => timelineAxisDuration.value,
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
    const video = videoElement.value
    if (video) { video.pause(); currentTime.value = video.currentTime }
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

// 内容操作忙碌时，不接受另一次内容编辑或布局拖动。
const isContentBusy = computed(() =>
  !!exportSnapshot.value || assetPickerOpen.value || !!trimDrag.value || clipReorder.isPending || subtitleDrag.isPending || audioDrag.isPending || scrubTime.value !== null || isUploading.value || isAddingAsset.value,
)
const layout = reactive(useEditorLayout(() => !isContentBusy.value))
const isTimelineInteracting = computed(() => isContentBusy.value || layout.isResizing)
// 手动和自动保存使用相同入口条件；只保存正式内容，不保存拖拽中的临时草稿。
const canSaveProject = computed(() => !isUploading.value && !isLoading.value && !isTimelineInteracting.value &&
  (!assetId.value || isMediaReady.value))
// 按钮、Space和右键菜单共用条件，避免某个入口绕过导出/拖拽/加载状态。
const canTogglePlayback = computed(() => !assetPreview.value && projectDuration.value > 0 && !loadError.value && !videoError.value &&
  !isLoading.value && !isTimelineInteracting.value && (isPreviewing.value || !editorState.value.clips.length || isMediaReady.value))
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
// 切文件和seek尚未完成时，不能让timeupdate/ended再次推进片段。
const projectPreviewPhase = ref<'loading' | 'seeking' | 'playing' | 'tail' | null>(null)
let previewController: AbortController | null = null
const previewError = ref('')
let previewFrameId: number | null = null
// play()是异步的；用编号避免上一次播放的失败覆盖新一次预览。
let previewRequestId = 0
// 媒体时间读回值可能比拖拽计算值少几位小数；允许1毫秒误差，避免反复seek卡住。
// 这是浏览器媒体时间的容差，不是修改裁剪数据，也不同于范围校验的浮点容差。
const mediaTimeTolerance = 0.001

const editorAgent = reactive(useEditorAgent({
  getSelectedClipId: () => selectedClip.value?.id ?? null,
  getRevision: () => editRevision.value,
  getSnapshot: () => !assetPreview.value && isMediaReady.value && selectedClip.value ? {
    ...(savedProject.value && getSnapshotAssets(savedProject.value.snapshot).some(a => a.id === assetId.value)
      ? { projectId: savedProject.value.id }
      : taskId.value && taskAssetId.value === assetId.value ? { taskId: taskId.value } : {}),
    assetId: assetId.value, duration: totalDuration.value,
    revision: editRevision.value, range: { start: trimStart.value, end: trimEnd.value },
    timeline: { duration: projectDuration.value, subtitleCount: editorState.value.subtitles.length },
    selection: selectedAudio.value ? 'audio' : selectedSubtitle.value ? 'subtitle' : 'video',
  } : null,
  isDragging: () => isTimelineInteracting.value,
  applyRange: range => {
    videoElement.value?.pause()
    return setTrimRange(range.start, range.end)
  },
  insertSubtitle,
  applyProjectRange,
  applyProjectWithSubtitle,
  previewRange: range => playRange(range, 'agent'),
  stopPreview: stopRangePreview,
}))

const clipDuration = computed(() => displayedRange.value.end - displayedRange.value.start)

// 正式成片布局，由正式片段数据计算。
// 不保存另一份可修改的项目位置，避免两套数据不同步。
const projectClips = computed(() => {
  return buildProjectClips(editorState.value.clips)
})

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
  const divisions = 4 * 2 ** timelineZoom.value
  return Array.from({ length: divisions + 1 }, (_, index) => ({
    position: index / divisions * 100,
    time: timelineAxisDuration.value * index / divisions,
  }))
})
function formatTimelineTime(time: number) {
  if (timelineAxisDuration.value < 60) return `${time.toFixed(1)}s`
  const seconds = Math.floor(time)
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}
function zoomTimeline(event?: Event) {
  if (isTimelineInteracting.value) return
  timelineZoom.value = event ? (event.currentTarget as HTMLInputElement).valueAsNumber : 0
  // 缩放只是视图，不写工程、撤销或未保存签名。
  if (!event && timelineScroll.value) timelineScroll.value.scrollLeft = 0
}

// 当前播放器位置，对应成片的哪一秒。把播放器进度转换为成片进度
const currentProjectTime = computed<number | null>(() => {
  if (emptyFrameTime.value !== null) return emptyFrameTime.value
  if (pendingProjectTime.value !== null) return pendingProjectTime.value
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
// 原素材预览、裁剪草稿或切源等待时不显示可能属于旧画面的字幕。
const subtitlePreviewTime = computed(() => assetPreview.value || trimDrag.value ||
  (previewSource.value === 'project' && projectPreviewPhase.value !== 'playing' && projectPreviewPhase.value !== 'tail')
  ? null : currentProjectTime.value)
const backgroundAudioPlaying = computed(() => (projectPreviewPhase.value === 'tail' || (isVideoPlaying.value && isMediaReady.value)) &&
  !assetPreview.value && !isTimelineInteracting.value &&
  (previewSource.value !== 'project' || projectPreviewPhase.value === 'playing' || projectPreviewPhase.value === 'tail'))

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
    metadataController?.abort()
    metadataController = null

    // 清理上一个任务的建议、预览和拖拽状态。
    editorAgent.reset()
    stopRangePreview()
    clearTrimDrag()
    // 切任务不一定卸载页面，旧排序手势也必须结束。
    clipReorder.cancel()
    subtitleDrag.cancel()
    audioDrag.cancel()
    cancelTimelineScrub?.()
    if (videoElement.value) releaseMedia(videoElement.value)

    assetPreview.value = null
    isLoading.value = true
    isMediaReady.value = false
    loadError.value = ''
    videoError.value = ''
    videoSrc.value = ''
    assetId.value = ''
    taskAssetId.value = ''
    editorState.value = { assets: [], clips: [], selectedClipId: null, subtitles: [], audioClips: [] }
    selectedSubtitleId.value = null
    selectedAudioId.value = null
    isVideoPlaying.value = false
    emptyFrameTime.value = null
    pendingProjectTime.value = null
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
        editorState.value = copyEditorState({ ...project.snapshot, assets: getSnapshotAssets(project.snapshot), subtitles: project.snapshot.subtitles ?? [], audioClips: getSnapshotAudioClips(project.snapshot) })
        savedSignature.value = signature()
        const selected = editorState.value.clips.find(c => c.id === editorState.value.selectedClipId) ?? editorState.value.clips[0]
        if (selected) {
          editorState.value.selectedClipId = selected.id
          activateClipSource(selected)
        } else {
          // 有素材、无片段也是完整工程。不能因root assetId存在就加载并重新初始化。
          restoreSnapshot = null
          if (projectDuration.value > 0) emptyFrameTime.value = 0
        }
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
      initialAssetId.value = task.assetId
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
  if (videoElement.value) releaseMedia(videoElement.value)
  clearTrimDrag()
  clipReorder.cancel()
  cancelTimelineScrub?.()
  window.removeEventListener('beforeunload', beforeUnload)
  window.removeEventListener('keydown', handleEditorKeydown)
})

// 读取视频文件的真实时长
function handleLoadedMetadata(event?: Event) {
  if (event && (event.currentTarget !== videoElement.value ||
    videoElement.value?.getAttribute('src') !== videoSrc.value)) return
  // 删除最后一段后、DOM尚未卸载时，旧节点也可能送来事件。
  if (!assetId.value || !videoSrc.value) return
  const continuingProjectPreview = previewSource.value === 'project'
  // 成片裁剪可能自动切换到另一个素材，不能让自己的元数据回调清掉应用回执。
  if (!(editorAgent.pending?.status === 'applied' &&
    (editorAgent.pending.proposal.kind === 'trim_project' || editorAgent.pending.proposal.kind === 'trim_project_with_subtitle'))) editorAgent.reset()
  // 自动连播切源也会触发这个事件，不能把自己的播放队列停止。
  if (!continuingProjectPreview) stopRangePreview()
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
    if (continuingProjectPreview) {
      stopRangePreview()
      previewError.value = '成片预览中断：无法读取素材时长'
    }
    return
  }

  totalDuration.value = video.duration
  // 以真实像素尺寸适配预览，不把横屏/竖屏视频都强行塞进固定宽度盒子。
  previewAspectRatio.value = video.videoWidth > 0 && video.videoHeight > 0
    ? video.videoWidth / video.videoHeight : 16 / 9
  currentTime.value = video.currentTime

  // 每份素材只用自己的实际时长校验，不能拿A的时长验证B。
  if (editorState.value.clips.some(c => c.assetId === assetId.value &&
    !isValidTrimRange({ start: c.sourceStart, end: c.sourceEnd }, video.duration, 0))) {
    assetLoadState.value[assetId.value] = 'error'
    videoError.value = '保存的片段超出当前素材范围，未覆盖原项目，请检查素材'
    if (continuingProjectPreview) {
      stopRangePreview()
      previewError.value = '成片预览中断：片段超出当前素材范围'
    }
    return
  }
  const createInitialClip = initialAssetId.value === assetId.value && !editorState.value.clips.length
  const initializing = !!restoreSnapshot || createInitialClip
  const asset = editorState.value.assets.find(a => a.id === assetId.value)
  if (asset) asset.duration = video.duration
  assetLoadState.value[assetId.value] = 'ready'
  if (createInitialClip) {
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
      subtitles: editorState.value.subtitles,
      audioClips: editorState.value.audioClips,
    }
  }
  restoreSnapshot = null
  initialAssetId.value = ''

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
  emptyFrameTime.value = null
  pendingProjectTime.value = null
  audioError.value = ''
  // 用户已经提交编辑或恢复历史，后续元数据只能验证，不能再执行初始化。
  restoreSnapshot = null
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
    if (selected.assetId !== assetId.value || !videoSrc.value || videoError.value) activateClipSource(selected, selected.sourceStart, preserveAgent)
  } else {
    clearClipPreview(preserveAgent)
    if (projectDuration.value > 0) emptyFrameTime.value = 0
  }
}

// 清的是播放器会话，不是素材集合、撤销栈或数据库里的资产文件。
function clearClipPreview(preserveAgent = false) {
  pendingProjectTime.value = null
  if (!preserveAgent) editorAgent.reset()
  if (videoElement.value) releaseMedia(videoElement.value)
  clearTrimDrag()
  clipReorder.cancel()
  if (assetLoadState.value[assetId.value] === 'loading') delete assetLoadState.value[assetId.value]
  pendingSourceTime = 0
  assetId.value = ''
  videoSrc.value = ''
  isMediaReady.value = false
  totalDuration.value = 0
  currentTime.value = 0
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
  // 原生controls播放不一定属于区间预览，也必须暂停被删除片段的播放。
  videoElement.value?.pause()
  trimError.value = ''
  previewError.value = ''
  // 整次删除只提交一次，资产集合保持原样，不调用任何删除API。
  commitEditorChange(next)
  if (following && following.assetId === assetId.value && isMediaReady.value) activateClipSource(following)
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
  videoElement.value?.pause()
  commitEditorChange(next, true)
  if (selectedClip.value && isMediaReady.value) activateClipSource(selectedClip.value, selectedClip.value.sourceStart, true)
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
  if (isLoading.value || isTimelineInteracting.value || assetPreview.value ||
    (!isMediaReady.value && emptyFrameTime.value === null) || projectDuration.value <= 0 || editorState.value.subtitles.length >= 100) return null
  // 模型不能指定ID或样式；字幕范围已在HTTP入口校验，内部不重复解析。
  const subtitle: Subtitle = { id: crypto.randomUUID(), ...input, fontSize: 36, color: '#ffffff' }
  const next = copyEditorState(editorState.value)
  next.subtitles.push(subtitle)
  videoElement.value?.pause()
  // 不在此reset Agent，否则AI应用自己时会清掉待确认记录和结果回传会话。
  commitEditorChange(next)
  selectedSubtitleId.value = subtitle.id
  selectedAudioId.value = null
  return subtitle
}

function selectSubtitle(subtitle: Subtitle) {
  if (isLoading.value || isTimelineInteracting.value) return
  assetPreview.value = null
  editorAgent.reset()
  // 选中对象与定位播放头分开：点击字幕只暂停，不跳到字幕起点。
  stopRangePreview()
  const video = videoElement.value
  if (video) { video.pause(); currentTime.value = video.currentTime }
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
  videoElement.value?.pause()
  commitEditorChange(next)
}

function deleteSubtitle() {
  const subtitle = selectedSubtitle.value
  if (!subtitle || isLoading.value || isTimelineInteracting.value) return
  const next = copyEditorState(editorState.value)
  next.subtitles = next.subtitles.filter(t => t.id !== subtitle.id)
  videoElement.value?.pause()
  commitEditorChange(next)
}

function splitSelectedSubtitle() {
  const subtitle = selectedSubtitle.value
  const video = videoElement.value
  if (!subtitle || isLoading.value || isTimelineInteracting.value || assetPreview.value ||
    (emptyFrameTime.value === null && (!video || !isMediaReady.value))) return
  subtitleError.value = ''
  if (editorState.value.subtitles.length >= 100) {
    subtitleError.value = '当前项目最多100条字幕，请先删除不需要的字幕再分割'
    return
  }

  stopRangePreview()
  video?.pause()
  // 读取最新媒体位置，而不是只依赖较低频的timeupdate。
  // 字幕使用成片时间：原素材第3秒并不一定等于作品第3秒。
  if (video && emptyFrameTime.value === null) currentTime.value = video.currentTime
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

  assetPreview.value = null

  selectedSubtitleId.value = null
  selectedAudioId.value = null

  // 重复点击当前片段，不打断正在进行的预览或AI请求。
  if (clip.id === editorState.value.selectedClipId && isMediaReady.value && emptyFrameTime.value === null && pendingProjectTime.value === null) return
  emptyFrameTime.value = null
  pendingProjectTime.value = null

  stopRangePreview()
  video?.pause()

  // 清除上一片段的建议，并停止接收它尚未返回的响应。
  // 不能让针对A片段的建议出现在B片段上。
  editorAgent.reset()

  editorState.value.selectedClipId = clip.id

  trimError.value = ''
  previewError.value = ''

  // 选择片段后，把画面定位到它在原素材中的起点。
  activateClipSource(clip)
}

// 撤销逻辑
function undoTrim() {
  const change = undoStack.value[undoStack.value.length - 1]
  if (isLoading.value || isTimelineInteracting.value || !change) return

  videoElement.value?.pause()

  // 恢复整个编辑状态，而不只是两个时间值。
  applyEditorState(change.before)

  // 恢复成功后，再把记录移动到重做栈。
  undoStack.value.pop()
  redoStack.value.push(change)
}

function redoTrim() {
  const change = redoStack.value[redoStack.value.length - 1]
  if (isLoading.value || isTimelineInteracting.value || !change) return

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

  assetPreview.value = null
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
  // 暂停时读取实际播放位置，而不是只记住较低频timeupdate的上一次值。
  if (previewSource.value === 'project' && projectPreviewPhase.value === 'playing' && videoElement.value) {
    currentTime.value = videoElement.value.currentTime
  }
  isVideoPlaying.value = false
  const wasPreviewing = isPreviewing.value
  isPreviewing.value = false
  activePreviewRange.value = null
  previewSource.value = null
  projectPreview.value = null
  projectPreviewPhase.value = null
  previewRequestId++
  // 先使编号失效，再取消等待；被取消的旧异步函数不能回写当前预览。
  previewController?.abort()
  previewController = null

  if (previewFrameId !== null) {
    cancelAnimationFrame(previewFrameId)
    previewFrameId = null
  }

  // 原生pause事件也会调用这里，先清状态，避免重复暂停。
  if (wasPreviewing) {
    videoElement.value?.pause()
  }
}
// 时间线“预览成片”默认从头；预览区按钮传入当前成片时间，复用同一队列继续播放。
function previewProject(fromTime?: number) {
  if ((editorState.value.clips.length && !isMediaReady.value) || isTimelineInteracting.value || isPreviewing.value || projectDuration.value <= 0) return

  const clips = editorState.value.clips.map(clip => ({ ...clip }))

  // 用各自的素材时长预检；播放到该文件时还会按真实元数据再次检查。
  if (clips.some(clip => {
    const asset = editorState.value.assets.find(a => a.id === clip.assetId)
    return !asset || (asset.duration !== null && !isValidTrimRange(
      { start: clip.sourceStart, end: clip.sourceEnd }, asset.duration, 0,
    ))
  })) {
    previewError.value = '当前成片包含无法预览的片段'
    return
  }

  const requested = fromTime ?? (emptyFrameTime.value !== null ? emptyFrameTime.value : 0)
  const time = requested >= projectDuration.value ? 0 : Math.max(0, requested)
  const target = locateProjectTime(projectClips.value, time)
  assetPreview.value = null
  stopRangePreview()
  pendingProjectTime.value = null
  previewError.value = ''
  projectPreview.value = { clips, index: 0 }
  previewSource.value = 'project'
  isPreviewing.value = true

  if (!clips.length || time >= videoDuration.value) {
    startProjectTail(time)
    return
  }
  emptyFrameTime.value = null

  // 这里只建立本次队列。真正就绪后，playProjectClip再启动播放检查。
  void playProjectClip(clips.findIndex(clip => clip.id === target!.clipId), target!.sourceTime)
}

function toggleProjectPlayback() {
  if (isPreviewing.value) { stopRangePreview(); return }
  // 空画面和等待位置已有独立成片坐标；正常视频则先读最新原生时间再映射。
  if (emptyFrameTime.value === null && pendingProjectTime.value === null && videoElement.value && isMediaReady.value) {
    currentTime.value = videoElement.value.currentTime
  }
  previewProject(currentProjectTime.value ?? 0)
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
    videoElement.value?.pause()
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

// 视频覆盖之外仍有音频/字幕：不再用video.currentTime夹回5秒。
// 此阶段用单调时钟推进成片位置；音乐组件仍按成片时间映射到素材并纠偏。
function startProjectTail(time: number) {
  if (previewFrameId !== null) cancelAnimationFrame(previewFrameId)
  projectPreviewPhase.value = 'tail'
  activePreviewRange.value = null
  emptyFrameTime.value = time
  videoElement.value?.pause()
  isVideoPlaying.value = false
  const started = performance.now()
  function tick() {
    emptyFrameTime.value = Math.min(projectDuration.value, time + (performance.now() - started) / 1000)
    if (emptyFrameTime.value >= projectDuration.value) { stopRangePreview(); return }
    previewFrameId = requestAnimationFrame(tick)
  }
  previewFrameId = requestAnimationFrame(tick)
}

// 切换到指定片段；首次可从片段中途继续，后续片段默认从素材入点播放。
async function playProjectClip(index: number, fromSourceTime?: number) {
  const sequence = projectPreview.value
  const clip = sequence?.clips[index]

  if (!sequence || !clip || previewSource.value !== 'project') return
  const sourceTime = fromSourceTime ?? clip.sourceStart
  pendingProjectTime.value = getProjectTime(buildProjectClips(sequence.clips), clip.id, sourceTime)

  previewController?.abort()
  // 同一片段的metadata/seek/play共用信号；停止时整条等待链一起失效。
  const controller = new AbortController()
  previewController = controller
  // 即使旧Promise已经完成，编号也能阻止它在await之后接管新一次预览。
  const requestId = ++previewRequestId
  const isCurrent = () => requestId === previewRequestId && previewSource.value === 'project' && !controller.signal.aborted
  const needsSource = clip.assetId !== assetId.value || !isMediaReady.value || !!videoError.value
  projectPreviewPhase.value = needsSource ? 'loading' : 'seeking'
  if (previewFrameId !== null) cancelAnimationFrame(previewFrameId)
  previewFrameId = null
  // 先标记过渡阶段，再暂停；自己的pause事件不能被误判成用户停止。
  videoElement.value?.pause()

  // 先更新范围，再定位，避免媒体事件继续使用上一段的范围。
  projectPreview.value = { ...sequence, index }
  activePreviewRange.value = {
    start: clip.sourceStart,
    end: clip.sourceEnd,
  }

  if (editorState.value.selectedClipId !== clip.id) {
    editorAgent.reset()
    editorState.value.selectedClipId = clip.id
  }

  try {
    if (needsSource) {
      // 不用selectClip：它表示用户手动选择，会停止当前预览。
      // 记录目标位置，仍等元数据校验通过后才seek；等待中暂停也应显示正确目标画面。
      activateClipSource(clip, sourceTime)
      await nextTick() // keyed video要等Vue完成DOM替换。
      if (!isCurrent()) return
      const loadingVideo = videoElement.value
      if (!loadingVideo) throw new Error('播放器尚未创建')
      await waitForMetadata(loadingVideo, controller.signal)
      if (!isCurrent() || loadingVideo !== videoElement.value) return
      // 缓存命中时readyState可能先于事件回调就绪；仍走同一份实际范围校验。
      if (!isMediaReady.value) handleLoadedMetadata()
    }
    const video = videoElement.value
    if (!video || !isMediaReady.value || !isValidTrimRange(
      { start: clip.sourceStart, end: clip.sourceEnd }, totalDuration.value, 0,
    )) throw new Error('片段超出素材实际时长')

    projectPreviewPhase.value = 'seeking'
    await seekVideo(video, sourceTime, controller.signal)
    if (!isCurrent() || video !== videoElement.value) return
    currentTime.value = video.currentTime
    pendingProjectTime.value = null // 真实媒体已经定位，之后重新使用源→成片映射。
    projectPreviewPhase.value = 'playing'
    // 同源片段共用video节点；也要在play前应用这一段音量，不能沿用上一段。
    video.volume = clip.volume ?? 1
    const playing = playVideo(video, controller.signal)
    checkPreviewFrame()
    await playing
    // play的晚到回执不修改新会话，停止时pause已阻断旧播放。
  } catch (error) {
    if (!isCurrent()) return
    const failedWhileLoading = !isMediaReady.value
    stopRangePreview()
    const reason = error instanceof Error ? error.message : '媒体操作失败'
    previewError.value = `成片预览未能继续：${reason}，${failedWhileLoading ? '请重新选择片段后重试' : '请重新点击预览'}`
    if (failedWhileLoading) {
      // 移除失败节点，后续重新选择该片段时可真正重建并重试加载。
      assetLoadState.value[assetId.value] = 'error'
      videoError.value = reason
    }
  }
}

async function previewTrimRange() {
  if (isPreviewing.value) return
  await playRange({ start: trimStart.value, end: trimEnd.value }, 'selection')
}

async function playRange(range: TrimRange, source: 'selection' | 'agent') {
  const video = videoElement.value
  if (!video || !isMediaReady.value || isTimelineInteracting.value || !isValidTrimRange(range, totalDuration.value)) return

  assetPreview.value = null
  stopRangePreview()
  previewError.value = ''
  pendingProjectTime.value = null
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
  if (isPreviewing.value && range && (previewSource.value !== 'project' || projectPreviewPhase.value === 'playing')) {
    // timeupdate频率较低；前台每个绘制帧检查一次，减小越过终点的延迟。
    // 时间始终读取video.currentTime，不自己累加，缓冲时也不会虚假前进。
    previewFrameId = requestAnimationFrame(checkPreviewFrame)
  }
}

function handleVideoPause(event?: Event) {
  if (event && event.currentTarget !== videoElement.value) return
  const video = videoElement.value

  if (previewSource.value === 'project' && projectPreviewPhase.value !== 'playing') return

  if (
    previewSource.value === 'project' &&
    video &&
    (video.ended || !video.paused)
  ) {
    // 原文件结束产生的pause交给ended处理。
    // 已经恢复播放时，也忽略晚到的旧pause事件。
    return
  }

  isVideoPlaying.value = false
  stopRangePreview()
}

function handleVideoEnded(event?: Event) {
  if (event && event.currentTarget !== videoElement.value) return
  isVideoPlaying.value = false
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

  // 加载、定位期间的currentTime不是正在播放的进度，不能再次切段。
  if (previewSource.value === 'project' && projectPreviewPhase.value !== 'playing') return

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

      if (previewSource.value === 'project' && projectDuration.value > videoDuration.value) {
        currentTime.value = range.end
        video.currentTime = range.end
        startProjectTail(videoDuration.value)
        return
      }
      // 单区间预览，或成片确实已经结束。
      stopRangePreview()
      video.currentTime = range.end
    } else if (video.currentTime < range.start - mediaTimeTolerance) {
      video.currentTime = range.start
    }
  }

  currentTime.value = video.currentTime
}

function handleVideoPlaying(event: Event) {
  if (event.currentTarget !== videoElement.value) return
  if (videoElement.value!.paused || videoElement.value!.seeking) return
  currentTime.value = videoElement.value!.currentTime
  isVideoPlaying.value = true
}
function handleVideoWaiting(event: Event) {
  if (event.currentTarget !== videoElement.value) return
  isVideoPlaying.value = false // seek/缓冲期间音乐也暂停，恢复playing后按成片时间重新对齐。
  handleTimeUpdate(event)
}

// 刻度、空白和播放头都能拖动定位；片段/字幕本体仍使用各自的编辑手势。
function startTimelineScrub(event: PointerEvent) {
  suppressTimelineClick = false
  if (event.target instanceof Element && event.target.closest('.video-clip, .subtitle-clip, .audio-clip')) return
  if (isLoading.value || isTimelineInteracting.value || event.button !== 0 || !event.isPrimary) return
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
  if (isTimelineInteracting.value || suppressTimelineClick) {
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

// 点击和拖动播放头都复用“成片秒数→素材位置”的映射。
function seekProjectTime(time: number) {
  pendingProjectTime.value = null
  const bounded = Math.max(0, Math.min(projectDuration.value, time))
  if (bounded >= videoDuration.value && projectDuration.value > videoDuration.value) {
    assetPreview.value = null
    stopRangePreview()
    videoElement.value?.pause()
    emptyFrameTime.value = bounded
    return
  }
  const target = locateProjectTime(
    projectClips.value,
    time,
  )

  if (!target) {
    return
  }

  emptyFrameTime.value = null

  assetPreview.value = null
  // 新定位需要退出旧区间预览。
  // 否则旧片段的预览限制可能把播放位置拉回去。
  stopRangePreview()
  videoElement.value?.pause()

  if (editorState.value.selectedClipId !== target.clipId) {
    editorAgent.reset()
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
  if (!assetId.value || !videoSrc.value) return
  if (event && (event.currentTarget !== videoElement.value ||
    videoElement.value?.getAttribute('src') !== videoSrc.value)) return
  const wasProjectPreview = previewSource.value === 'project'
  cancelTimelineScrub?.()
  editorAgent.reset()
  clearTrimDrag()
  clipReorder.cancel()
  stopRangePreview()
  isMediaReady.value = false
  assetLoadState.value[assetId.value] = 'error'
  if (videoElement.value) releaseMedia(videoElement.value)
  videoError.value = '视频加载失败，文件可能不存在或格式不受支持'
  if (wasProjectPreview) previewError.value = '成片预览中断：视频文件读取或解码失败，未修改工程内容'
}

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
          <section v-show="activePanel === 'media'" class="media-library">
            <div class="library-heading">
              <strong>我的素材</strong><span>{{ editorState.assets.length }} / 10</span>
            </div>
            <label
              class="upload-video"
              :class="{
                'is-disabled':
                  isLoading ||
                  isUploading ||
                  isSaving ||
                  isTimelineInteracting ||
                  (!!initialAssetId && !videoError) ||
                  editorState.assets.length >= 10,
              }"
            >
              <EditorIcon name="plus" />{{ isUploading ? '正在上传并读取素材…' : '导入视频' }}
              <input
                type="file"
                accept="video/mp4,video/webm,.mp4,.webm"
                :disabled="
                  isLoading ||
                  isUploading ||
                  isSaving ||
                  isTimelineInteracting ||
                  (!!initialAssetId && !videoError) ||
                  editorState.assets.length >= 10
                "
                @change="uploadVideo"
              />
            </label>
            <button type="button" class="choose-library-video" title="复用已有视频，当前项目最多10份素材、200个片段"
              :disabled="isLoading || isSaving || isTimelineInteracting || (!!initialAssetId && !videoError) || editorState.assets.length >= 10 || editorState.clips.length >= 200"
              @click="openAssetPicker"><EditorIcon name="film" />从资产库选择</button>
            <p class="library-hint">MP4 / WebM · 单个文件不超过 100 MB</p>
            <ul class="project-assets">
              <li
                v-for="asset in editorState.assets"
                :key="asset.id"
                class="project-asset"
                :class="{ 'is-current': asset.id === (assetPreview?.asset.id ?? assetId) }"
              >
                <div class="asset-cover">
                  <button
                    type="button"
                    class="asset-preview-button"
                    :title="`预览素材：${asset.name}`"
                    :disabled="isLoading || isTimelineInteracting"
                    @click="previewAsset(asset)"
                  >
                    <AssetThumbnail :asset-id="asset.id" />
                    <span class="asset-type">视频</span>
                    <span class="asset-duration">{{ asset.duration?.toFixed(2) ?? '—' }}s</span>
                  </button>
                  <button
                    type="button"
                    class="asset-add"
                    title="再次加入时间线"
                    :disabled="
                      isLoading ||
                      isTimelineInteracting ||
                      (!!initialAssetId && !videoError) ||
                      editorState.clips.length >= 200
                    "
                    @click="addAssetClip(asset.id)"
                  >
                    <EditorIcon name="plus" /><span class="tool-caption">再次加入时间线</span>
                  </button>
                </div>
                <button
                  type="button"
                  class="asset-name"
                  :title="asset.name"
                  :disabled="isLoading || isTimelineInteracting"
                  @click="previewAsset(asset)"
                >
                  {{ asset.name }}
                </button>
                <span class="asset-state" :class="assetLoadState[asset.id]"
                  ><i></i
                  >{{
                    assetLoadState[asset.id] === 'loading'
                      ? '读取中'
                      : assetLoadState[asset.id] === 'error'
                        ? '读取失败'
                        : assetLoadState[asset.id] === 'ready'
                          ? '已就绪'
                          : '待验证'
                  }}</span
                >
              </li>
            </ul>
            <div v-if="!editorState.assets.length" class="library-empty">
              <span><EditorIcon name="film" /></span><strong>从一份素材开始</strong>
              <p>上传视频或从资产库选择，在时间线中继续剪辑</p>
            </div>
            <p class="library-tip">
              <EditorIcon name="plus" /><span
                >导入会追加新片段，不覆盖已有剪辑。点击素材上的 + 可再次入轨。</span
              >
            </p>
            <section class="music-library">
              <div class="library-heading"><strong>背景音乐</strong><span>一首音乐 · 可分割</span></div>
              <label class="upload-video upload-audio" :class="{ 'is-disabled': isLoading || isSaving || isTimelineInteracting || !isMediaReady || !!editorState.audioClips.length }">
                <EditorIcon name="music" />{{ editorState.audioClips.length ? '已有背景音乐' : '导入音乐' }}
                <input type="file" accept="audio/mpeg,audio/wav,.mp3,.wav"
                  :disabled="isLoading || isSaving || isTimelineInteracting || !isMediaReady || !!editorState.audioClips.length"
                  @change="uploadAudio" />
              </label>
              <p class="library-hint">MP3 / WAV · 最多20 MB、1小时；先导入视频</p>
              <button v-for="(audio, index) in editorState.audioClips" :key="audio.id" type="button" class="audio-list-item"
                :class="{ 'is-selected': audio.id === selectedAudioId }" :disabled="isTimelineInteracting" @click="selectAudio(audio.id)">
                <EditorIcon name="music" /><span>{{ audio.name }} · 片段{{ index + 1 }}</span>
              </button>
            </section>
            <section v-if="!assetId && projectList.length" class="saved-projects">
              <h4>继续编辑</h4>
              <RouterLink
                v-for="project in projectList"
                :key="project.id"
                :to="`/projects/${encodeURIComponent(project.id)}/editor`"
                ><EditorIcon name="film" /><span>{{ project.name }}</span
                ><EditorIcon name="chevron"
              /></RouterLink>
            </section>
          </section>
          <section v-show="activePanel === 'agent'" class="agent-panel">
            <div class="agent-intro-icon"><EditorIcon name="sparkles" /></div>
            <h3>Agent 编辑助手</h3>
            <p class="trim-note">
              可裁剪当前视频片段、保留整条成片的指定范围，或添加一条字幕；也支持“先裁成片，再在新成片加一条字幕”的固定组合，一次确认和撤销。成片裁剪同步截取字幕和音乐并前移。不重新生成、不修改原文件。保存项目可恢复编辑结果，AI建议和撤销历史仅在本次页面保留。
            </p>
            <section v-if="editorAgent.clarifications.length" class="agent-clarifications">
              <div v-for="(turn, index) in editorAgent.clarifications" :key="index">
                <p class="trim-note">你：{{ turn.instruction }}</p>
                <p class="agent-trim-message">{{ turn.reply }}</p>
              </div>
              <p class="trim-note">{{ editorAgent.clarificationLimitReached ? '已达到4轮澄清，请重新开始并合并描述需求。' : '可在下方直接补充，已保留上面的问答。' }}切换编辑目标或修改工程会结束本次澄清；刷新不保留。</p>
              <button type="button" @click="editorAgent.reset(); editorAgent.instruction = ''">重新开始</button>
            </section>
            <form class="agent-trim-form" @submit.prevent="editorAgent.propose">
              <label for="trim-instruction">描述编辑要求</label>
              <textarea
                id="trim-instruction"
                v-model="editorAgent.instruction"
                rows="4"
                maxlength="1000"
                placeholder="例如：在成片第1到3秒添加字幕：今天也要开心"
                :disabled="!isMediaReady || isTimelineInteracting || !!assetPreview"
              ></textarea>
              <button
                type="submit"
                :disabled="
                  !isMediaReady ||
                  !!assetPreview ||
                  isTimelineInteracting ||
                  editorAgent.isPlanning ||
                  editorAgent.clarificationLimitReached ||
                  !editorAgent.instruction.trim()
                "
              >
                {{ editorAgent.isPlanning ? '正在整理建议……' : editorAgent.clarifications.length ? '继续补充' : '请求编辑建议' }}
              </button>
              <p class="trim-note">请求会调用文本模型；只有点击“应用建议”才修改工程。每轮一个单动作或一个固定两步组合，不执行任意动作列表。</p>
            </form>
            <p v-if="editorAgent.error" class="trim-error">{{ editorAgent.error }}</p>
            <p v-if="editorAgent.message && !editorAgent.clarifications.length" class="agent-trim-message">{{ editorAgent.message }}</p>
            <section v-if="editorAgent.pending" class="agent-trim-proposal">
              <h4>{{ editorAgent.pending.proposal.kind === 'trim_video' ? '裁剪建议' : editorAgent.pending.proposal.kind === 'trim_project' ? '成片裁剪建议' : editorAgent.pending.proposal.kind === 'trim_project_with_subtitle' ? '组合编辑建议' : '添加字幕建议' }}</h4>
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
                    v-if="editorAgent.pending.proposal.kind === 'trim_video'"
                    type="button"
                    :disabled="!editorAgent.canUseProposal"
                    @click="editorAgent.preview"
                  >
                    预览建议区间
                  </button>
                  <button
                    type="button"
                    :disabled="!editorAgent.canUseProposal"
                    @click="editorAgent.apply"
                  >
                    应用建议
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
        <div class="preview-stage">
          <SourceVideoPreview
            v-if="assetPreview"
            :key="assetPreview.asset.id"
            :asset-id="assetPreview.asset.id"
          />
          <!-- 隐藏而不销毁，保留成片原来的播放位置与已加载资源。 -->
          <div v-show="!assetPreview" class="timeline-preview-content">
            <p v-if="isLoading">正在读取视频信息...</p>

            <p v-else-if="loadError">
              {{ loadError }}
            </p>

            <p v-else-if="videoError">
              {{ videoError }}
            </p>

            <template v-else-if="!videoSrc && projectDuration > 0">
              <PreviewViewport :ratio="previewAspectRatio">
                <span class="empty-frame-caption">此处无视频画面</span>
                <SubtitleOverlay :subtitles="displayedSubtitles" :time="subtitlePreviewTime" />
              </PreviewViewport>
              <p class="preview-time">成片定位：{{ (currentProjectTime ?? 0).toFixed(1) }} / {{ projectDuration.toFixed(1) }} 秒</p>
            </template>

            <p v-else-if="!videoSrc && editorState.assets.length">
              时间线暂无片段，素材仍保留，可从左侧再次加入。
            </p>
            <p v-else-if="!videoSrc">这是一个空项目，可以上传视频、从资产库选择，或打开已保存项目。</p>

            <template v-else-if="videoSrc">
              <PreviewViewport :ratio="previewAspectRatio">
                <video
                  :key="assetId"
                  ref="videoElement"
                  :src="videoSrc"
                  :volume="selectedVideoVolume"
                  class="preview-video"
                  :style="{ visibility: emptyFrameTime !== null ? 'hidden' : undefined }"
                  preload="metadata"
                  @loadedmetadata="handleLoadedMetadata"
                  @timeupdate="handleTimeUpdate"
                  @seeking="handleVideoWaiting"
                  @waiting="handleVideoWaiting"
                  @playing="handleVideoPlaying"
                  @pause="handleVideoPause"
                  @ended="handleVideoEnded"
                  @error="handleVideoError"
                ></video>
                <span v-if="emptyFrameTime !== null" class="empty-frame-caption">此处无视频画面</span>
                <SubtitleOverlay :subtitles="displayedSubtitles" :time="subtitlePreviewTime" />
              </PreviewViewport>

              <p v-if="!isMediaReady" class="preview-time">正在读取视频时长...</p>

              <p v-else class="preview-time">
                素材：
                {{ currentTime.toFixed(1) }}
                /
                {{ totalDuration.toFixed(1) }} 秒； 成片定位：
                {{ showProjectPlayhead ? currentProjectTime?.toFixed(1) : '—' }}
                /
                {{ projectDuration.toFixed(1) }} 秒
              </p>
            </template>

            <p v-else>暂未找到可播放的视频</p>
            <!-- 主预览只操作成片，不能暴露绕过片段队列的原生素材控件。 -->
            <div v-if="projectDuration > 0 && !loadError && !videoError" class="project-transport">
              <span class="transport-time">{{ (currentProjectTime ?? 0).toFixed(1) }} / {{ projectDuration.toFixed(1) }} 秒</span>
              <button type="button" class="preview-play-toggle" :title="isPreviewing ? '暂停预览' : '播放成片'"
                :disabled="!canTogglePlayback"
                @click="toggleProjectPlayback">
                <EditorIcon :name="isPreviewing ? 'pause' : 'play'" />
              </button>
              <span class="transport-hint">从播放头继续</span>
            </div>
          </div>
        </div>
        <div class="preview-footer">
          <span
            ><i></i
            >{{
              assetPreview
                ? '原素材预览'
                : isPreviewing
                  ? previewSource === 'project'
                    ? '成片预览中'
                    : '区间预览中'
                  : '时间线预览'
            }}</span
          ><span>{{
            assetPreview ? '时间线位置已保留，点击轨道可继续编辑' : '在下方时间线选择片段或定位画面'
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
      <aside class="inspector-panel">
        <div class="inspector-heading">
          <strong>{{ assetPreview ? '素材信息' : selectedAudio ? '音频属性' : selectedSubtitle ? '字幕属性' : selectedClip ? '视频属性' : '项目属性' }}</strong
          ><span>{{
            assetPreview ? '原始文件' : selectedAudio ? '当前音频片段' : selectedSubtitle ? '当前选中字幕' : selectedClip ? '当前选中片段' : '未选中片段'
          }}</span>
        </div>
        <div v-if="assetPreview" class="inspector-content">
          <div class="inspector-object">
            <span class="inspector-object-icon"><EditorIcon name="film" /></span>
            <div>
              <strong>{{ assetPreview.asset.name }}</strong
              ><span>视频素材</span>
            </div>
          </div>
          <div class="inspector-stat">
            <span>原始时长</span><b>{{ assetPreview.asset.duration === null ? '—' : assetPreview.asset.duration.toFixed(2) + ' 秒' }}</b>
          </div>
          <p class="inspector-note">
            正在查看原始素材，不修改时间线片段。点击素材上的 + 可加入时间线。
          </p>
        </div>
        <div v-else-if="selectedAudio" class="inspector-content audio-inspector">
          <div class="inspector-object">
            <span class="inspector-object-icon"><EditorIcon name="music" /></span>
            <div><strong>{{ selectedAudio.name }}</strong><span>独立音频轨 · 成片时间</span></div>
          </div>
          <section class="inspector-section">
            <h4>音频设置</h4>
            <label>音量<div><input class="audio-volume" type="number" min="0" max="100" step="1"
              :value="Math.round(selectedAudio.volume * 100)" :disabled="isTimelineInteracting"
              @change="changeAudioVolume" /><span>%</span></div></label>
          </section>
          <section v-if="displayedAudio" class="inspector-section">
            <h4>位置与保留范围 <span>失焦后提交，可撤销</span></h4>
            <label>成片位置<div><input class="audio-start" type="number" min="0" max="720000" step="0.1"
              :value="displayedAudio.start.toFixed(2)" :disabled="isTimelineInteracting" @change="updateAudioRange($event, 'start')" /><span>秒</span></div></label>
            <label>素材入点<div><input class="audio-source-start" type="number" min="0" :max="selectedAudio.duration" step="0.1"
              :value="displayedAudio.sourceStart.toFixed(2)" :disabled="isTimelineInteracting" @change="updateAudioRange($event, 'sourceStart')" /><span>秒</span></div></label>
            <label>素材出点<div><input class="audio-source-end" type="number" min="0" :max="selectedAudio.duration" step="0.1"
              :value="displayedAudio.sourceEnd.toFixed(2)" :disabled="isTimelineInteracting" @change="updateAudioRange($event, 'sourceEnd')" /><span>秒</span></div></label>
          </section>
          <div class="inspector-stat"><span>音乐时长</span><b>{{ selectedAudio.duration.toFixed(2) }} 秒</b></div>
          <div v-if="displayedAudio" class="inspector-stat"><span>保留时长</span><b>{{ (displayedAudio.sourceEnd - displayedAudio.sourceStart).toFixed(2) }} 秒</b></div>
          <p v-if="audioError" class="trim-error">{{ audioError }}</p>
          <p class="inspector-note">工具栏按播放头分割。拖动主体移动、两侧裁剪，不能跨过相邻音频。删除仅移除本段、保留空白；原始文件不变。</p>
          <button type="button" class="delete-audio" :disabled="isTimelineInteracting" @click="deleteAudio">删除音频片段</button>
        </div>
        <div v-else-if="displayedSubtitle" class="inspector-content subtitle-inspector">
          <div class="inspector-object">
            <span class="inspector-object-icon"><EditorIcon name="text" /></span>
            <div><strong>文字字幕</strong><span>独立字幕轨 · 成片时间</span></div>
          </div>
          <section class="inspector-section">
            <h4>字幕内容 <span>失焦后提交，可撤销</span></h4>
            <textarea class="subtitle-content" :value="displayedSubtitle.text" maxlength="200"
              :disabled="isTimelineInteracting" @change="updateSubtitle($event, 'text')"></textarea>
            <label>开始<div><input class="subtitle-start" type="number" min="0" max="720000" step="0.1"
              :value="displayedSubtitle.start.toFixed(2)" :disabled="isTimelineInteracting"
              @change="updateSubtitle($event, 'start')" /><span>秒</span></div></label>
            <label>结束<div><input class="subtitle-end" type="number" min="0" max="720000" step="0.1"
              :value="displayedSubtitle.end.toFixed(2)" :disabled="isTimelineInteracting"
              @change="updateSubtitle($event, 'end')" /><span>秒</span></div></label>
          </section>
          <section class="inspector-section">
            <h4>文字样式 <span>720高画面基准字号</span></h4>
            <label>字号<div><input class="subtitle-size" type="number" min="12" max="72" step="1"
              :value="displayedSubtitle.fontSize" :disabled="isTimelineInteracting"
              @change="updateSubtitle($event, 'fontSize')" /></div></label>
            <label>颜色<div><input class="subtitle-color" type="color" :value="displayedSubtitle.color"
              :disabled="isTimelineInteracting" @change="updateSubtitle($event, 'color')" /></div></label>
          </section>
          <p v-if="subtitleError" class="trim-error">{{ subtitleError }}</p>
          <p class="inspector-note">字幕固定在成片时间，不随视频重排自动移动；当前仅预览，不烧录进原文件。</p>
        </div>
        <div v-else-if="selectedClip" class="inspector-content">
          <div class="inspector-object">
            <span class="inspector-object-icon"><EditorIcon name="film" /></span>
            <div>
              <strong>{{ assetName(selectedClip.assetId) }}</strong
              ><span>视频 · 片段 {{ selectedClipIndex + 1 }}</span>
            </div>
          </div>
          <section class="inspector-section">
            <h4>片段范围 <span>原素材时间</span></h4>
            <label
              >入点
              <div>
                <input
                  type="number"
                  class="inspector-start"
                  min="0"
                  :max="totalDuration"
                  step="0.1"
                  :value="displayedRange.start.toFixed(2)"
                  :disabled="!isMediaReady || isTimelineInteracting"
                  @change="updateInspectorRange($event, 'start')"
                /><span>秒</span>
              </div></label
            >
            <label
              >出点
              <div>
                <input
                  type="number"
                  class="inspector-end"
                  min="0"
                  :max="totalDuration"
                  step="0.1"
                  :value="displayedRange.end.toFixed(2)"
                  :disabled="!isMediaReady || isTimelineInteracting"
                  @change="updateInspectorRange($event, 'end')"
                /><span>秒</span>
              </div></label
            >
            <div class="inspector-stat">
              <span>片段时长</span><b>{{ clipDuration.toFixed(2) }} s</b>
            </div>
            <button
              type="button"
              class="inspector-reset"
              :disabled="!isMediaReady || isTimelineInteracting"
              @click="resetTrim"
            >
              <EditorIcon name="reset" />恢复完整素材范围
            </button>
          </section>
          <section class="inspector-section">
            <h4>原声音量 <span>仅当前视频片段</span></h4>
            <label>音量<div><input class="video-volume" type="number" min="0" max="100" step="1"
              :value="Math.round(selectedVideoVolume * 100)" :disabled="isLoading || isTimelineInteracting"
              @change="updateVideoVolume" /><span>%</span></div></label>
            <button type="button" class="inspector-reset video-mute" :disabled="isLoading || isTimelineInteracting"
              @click="setVideoVolume(selectedVideoVolume === 0 ? 1 : 0)">
              {{ selectedVideoVolume === 0 ? '恢复原声100%' : '静音原声' }}
            </button>
            <p class="inspector-note">只改变当前片段原声，不影响背景音乐或原素材。提交后暂停预览，可撤销；预览和导出使用相同设置。</p>
          </section>
          <section v-if="isMediaReady" class="inspector-section">
            <h4>素材信息</h4>
            <div class="inspector-stat">
              <span>原始时长</span><b>{{ totalDuration.toFixed(2) }} s</b>
            </div>
            <div class="inspector-stat">
              <span>画面比例</span><b>{{ previewAspectRatio.toFixed(2) }} : 1</b>
            </div>
            <div class="inspector-stat"><span>编辑方式</span><b>非破坏性裁剪</b></div>
          </section>
          <p v-else class="inspector-note">
            {{ videoError ? '素材读取失败，请检查文件。' : '正在读取所选素材信息…' }}
          </p>
          <p class="inspector-note">
            修改范围会同步更新预览和时间线，可通过撤销恢复。原素材文件不变。
          </p>
        </div>
        <div v-else class="inspector-empty">
          <EditorIcon name="film" /><strong>选择一个片段</strong>
          <p>在时间线上选中视频后，<br />在这里查看并调整它的属性。</p>
          <span
            >{{ editorState.assets.length }} 份素材 · {{ editorState.clips.length }} 个片段</span
          >
        </div>
      </aside>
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
            :disabled="isLoading || isTimelineInteracting || !!assetPreview || (!isMediaReady && emptyFrameTime === null) || projectDuration <= 0 || editorState.subtitles.length >= 100"
            @click="addSubtitle"
          >
            <EditorIcon name="text" /><span class="tool-caption">添加字幕</span>
          </button>
        </div>
        <div v-if="(isMediaReady || projectDuration > 0 && !editorState.clips.length) && !assetPreview" class="trim-actions">
          <span class="tool-divider"></span>
          <button
            type="button"
            class="icon-button"
            :title="selectedAudio ? '分割音频' : selectedSubtitle ? '分割字幕' : '分割'"
            :disabled="isTimelineInteracting || (!selectedAudio && !selectedSubtitle && !selectedClip)"
            @click="selectedAudio ? splitSelectedAudio() : selectedSubtitle ? splitSelectedSubtitle() : splitSelectedClip()"
          >
            <EditorIcon name="split" /><span class="tool-caption">{{ selectedAudio ? '分割音频' : selectedSubtitle ? '分割字幕' : '分割' }}</span>
          </button>
          <template v-if="!selectedSubtitle && !selectedAudio && isMediaReady">
          <button
            type="button"
            class="icon-button"
            title="将当前位置设为起点"
            :disabled="isTimelineInteracting"
            @click="setTrimStart"
          >
            <EditorIcon name="start" /><span class="tool-caption">将当前位置设为起点</span>
          </button>
          <button
            type="button"
            class="icon-button"
            title="将当前位置设为终点"
            :disabled="isTimelineInteracting"
            @click="setTrimEnd"
          >
            <EditorIcon name="end" /><span class="tool-caption">将当前位置设为终点</span>
          </button>
          <button
            type="button"
            class="icon-button"
            title="恢复完整范围"
            :disabled="isTimelineInteracting"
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
              v-if="!selectedSubtitle && !selectedAudio && isMediaReady"
              type="button"
              class="icon-button"
              title="预览所选区间"
              :disabled="isTimelineInteracting"
              @click="previewTrimRange"
            >
              <EditorIcon name="range" /><span class="tool-caption">预览所选区间</span>
            </button>
            <button
              type="button"
              class="icon-button"
              title="预览成片"
              :disabled="isTimelineInteracting || projectDuration <= 0"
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
          <template v-else-if="isMediaReady && !assetPreview"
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
      <BackgroundAudio v-if="editorState.audioClips.length" :key="editorState.audioClips[0]!.assetId"
        :clips="editorState.audioClips" :time="currentProjectTime" :playing="backgroundAudioPlaying"
        :project-duration="projectDuration" />
      <div v-if="isPreviewing && !isMediaReady && projectPreviewPhase !== 'tail'" class="preview-wait-controls">
        <span>正在加载下一个片段…</span
        ><button type="button" @click="stopRangePreview">停止成片预览</button>
      </div>
      <div v-if="previewError || trimError || clipReorder.error" class="timeline-feedback">
        <p v-if="previewError" class="trim-error">{{ previewError }}</p>
        <p v-if="trimError" class="trim-error">{{ trimError }}</p>
        <p v-if="clipReorder.error" class="trim-error">{{ clipReorder.error }}</p>
      </div>
      <div v-if="isPreviewing && projectPreviewPhase === 'seeking'" class="timeline-feedback">
        正在定位片段起点…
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
          hasMultipleSources
            ? '跨素材切换可能短暂等待；尚非无缝播放'
            : '拖动片段调整顺序 · 拖动边缘调整范围'
        }}</span
        ><span>删除仅移除片段引用，可撤销</span>
      </div>
    </section>
    <div v-if="timelineMenu" ref="timelineMenuElement" class="timeline-context-menu"
      :style="{ left: timelineMenu.x + 'px', top: timelineMenu.y + 'px' }" @contextmenu.prevent>
      <p>{{ timelineMenu.kind === 'video' ? '视频片段' : timelineMenu.kind === 'subtitle' ? '字幕片段' : timelineMenu.kind === 'audio' ? '音频片段' : '时间线' }}</p>
      <template v-if="timelineMenu.kind">
        <button type="button" :disabled="isLoading || isTimelineInteracting || !!assetPreview || (!isMediaReady && emptyFrameTime === null)"
          @click="runTimelineMenuAction('split')"><EditorIcon name="split" />在播放头处分割</button>
        <button type="button" class="menu-delete" :disabled="isLoading || isTimelineInteracting"
          @click="runTimelineMenuAction('delete')"><EditorIcon name="trash" />删除{{ timelineMenu.kind === 'video' ? '片段' : timelineMenu.kind === 'subtitle' ? '字幕' : '音频' }}</button>
        <hr />
      </template>
      <button type="button" :disabled="!canUndo" @click="runTimelineMenuAction('undo')"><EditorIcon name="undo" />撤销编辑</button>
      <button type="button" :disabled="!canRedo" @click="runTimelineMenuAction('redo')"><EditorIcon name="redo" />重做编辑</button>
      <template v-if="!timelineMenu.kind">
        <hr />
        <button type="button" :disabled="isLoading || isTimelineInteracting || !!assetPreview || (!isMediaReady && emptyFrameTime === null) || projectDuration <= 0 || editorState.subtitles.length >= 100"
          @click="runTimelineMenuAction('subtitle')"><EditorIcon name="text" />添加字幕</button>
        <button type="button" :disabled="!canTogglePlayback" @click="runTimelineMenuAction('play')"><EditorIcon :name="isPreviewing ? 'pause' : 'play'" />{{ isPreviewing ? '暂停预览' : '播放成片' }}<span>Space</span></button>
      </template>
    </div>
  </div>
  <AssetPicker v-if="assetPickerOpen" :existing-ids="editorState.assets.map(asset => asset.id)"
    :adding="isAddingAsset" :error="assetPickerError" @select="addLibraryVideo" @close="closeAssetPicker" />
  <ProjectExport v-if="exportSnapshot" :snapshot="exportSnapshot" :name="projectName" @close="exportSnapshot = null" />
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
textarea:focus-visible,
.upload-video:focus-within {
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
.asset-state i,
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
.upload-video {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 36px;
  border: 1px dashed #b7dce5;
  border-radius: 6px;
  background: #f1fafc;
  color: #188aa5;
  font-weight: 550;
  cursor: pointer;
  overflow: hidden;
}
.upload-video:hover {
  background: #e8f6fa;
}
.upload-video.is-disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.upload-video input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  opacity: 0;
  cursor: inherit;
}
.choose-library-video { display: flex; align-items: center; justify-content: center; gap: 6px; width: 100%; height: 34px; margin-top: 8px; border: 1px solid #dce8ee; border-radius: 6px; background: #fff; color: #608096; font-size: 11px; }
.choose-library-video:hover:not(:disabled) { border-color: #98d5e4; color: #188aa5; background: #f5fbfd; }
.choose-library-video:disabled { opacity: .5; cursor: not-allowed; }
.library-hint {
  font-size: 10px;
  color: #9aa4af;
  margin: 9px 0 19px;
  text-align: center;
}
.project-assets {
  display: grid;
  /* 固定卡片宽度；面板变宽只增加列数，不把素材越拉越大。 */
  grid-template-columns: repeat(auto-fill, 124px);
  gap: 18px 12px;
  list-style: none;
  padding: 0;
  margin: 0;
}
.project-asset {
  min-width: 0;
  font-size: 11px;
}
.asset-cover {
  position: relative;
  border: 2px solid transparent;
  border-radius: 7px;
  overflow: hidden;
  margin-bottom: 7px;
  background: #e5edf3;
}
.asset-preview-button {
  display: block;
  width: 100%;
  padding: 0;
  border: 0;
  background: transparent;
  text-align: left;
}
.asset-preview-button:disabled,
.asset-name:disabled {
  opacity: 1;
}
.project-asset.is-current .asset-cover {
  border-color: #21adc5;
}
.asset-type,
.asset-duration {
  position: absolute;
  color: #fff;
  background: #172632a6;
  font-size: 9px;
  border-radius: 3px;
  padding: 2px 4px;
  pointer-events: none;
}
.asset-type {
  top: 5px;
  left: 5px;
}
.asset-duration {
  bottom: 5px;
  right: 5px;
  font-variant-numeric: tabular-nums;
}
.asset-add {
  position: absolute;
  right: 5px;
  top: 5px;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: #fff;
  color: #198aa1;
  box-shadow: 0 2px 6px #1c405327;
}
.asset-add:hover {
  background: #dcf5fa;
}
.asset-add .editor-icon {
  width: 15px;
  height: 15px;
}
.asset-add .tool-caption {
  display: none;
}
.asset-name {
  display: block;
  width: 100%;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 2px;
}
.asset-state {
  display: flex;
  align-items: center;
  gap: 4px;
  color: #96a0ab;
  font-size: 10px;
  margin: 5px 2px 0;
}
.asset-state i {
  width: 4px;
  height: 4px;
  background: #b4bfcb;
}
.asset-state.ready i {
  background: #38b6a0;
}
.asset-state.error i {
  background: #e97e7e;
}
.library-tip {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin: 24px 0 0;
  padding-top: 13px;
  border-top: 1px solid #f0f3f6;
  color: #9ba5b1;
  font-size: 10px;
  line-height: 1.8;
}
.library-tip .editor-icon {
  width: 13px;
  height: 13px;
  margin-top: 3px;
}
.library-empty {
  min-height: 166px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  color: #9aa7b5;
}
.library-empty > span {
  display: grid;
  place-items: center;
  width: 46px;
  height: 46px;
  border-radius: 12px;
  background: #f1f6f9;
  color: #8fa7b9;
  margin-bottom: 12px;
}
.library-empty > strong {
  font-size: 12px;
  font-weight: 500;
  color: #7c8b9b;
}
.library-empty p {
  font-size: 10px;
  margin-top: 7px;
}
.saved-projects {
  margin-top: 24px;
}
.saved-projects h4 {
  font-size: 11px;
  font-weight: 500;
  color: #8c98a5;
}
.saved-projects a {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 8px;
  border: 1px solid #edf1f4;
  margin-top: 6px;
  border-radius: 6px;
  color: #556578;
  text-decoration: none;
}
.saved-projects a:hover {
  background: #f4f9fb;
}
.saved-projects a span {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.saved-projects a .editor-icon {
  width: 14px;
  height: 14px;
  color: #92a2b0;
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
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 10px 12px 6px;
  overflow: hidden;
  /* 外层只做浅色留白，深色背景仅保留在实际视频画面内。 */
  background: #f3f5f7;
}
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
.preview-video {
  display: block;
  min-height: 0;
  min-width: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
  border-radius: 2px;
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
  flex: 0 0 282px;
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
.timeline-feedback,
.preview-wait-controls {
  display: flex;
  align-items: center;
  gap: 12px;
  color: #8c9aaa;
  font-size: 10px;
  padding: 5px 0;
}
.preview-wait-controls button {
  background: #edf8fb;
  border: 1px solid #d0eaf2;
  color: #1c8ba2;
  padding: 3px 8px;
  border-radius: 4px;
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
.music-library { margin-top: 20px; border-top: 1px solid #e8edf2; padding-top: 14px; }
.audio-list-item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 10px; border: 1px solid #cfe6dd; border-radius: 6px; background: #f4fbf7; color: #39816a; text-align: left; }
.audio-list-item span, .audio-clip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.audio-list-item.is-selected { border-color: #55a78c; }
.audio-track { position: relative; height: 38px; margin-top: 6px; background: #f6faf8; }
.audio-clip { display: flex; align-items: center; gap: 6px; position: absolute; top: 4px; left: 0; height: 30px; box-sizing: border-box; padding: 0 9px; border: 1px solid #bedbcd; border-radius: 4px; background: #e1f0e8; color: #397c63; text-align: left; font-size: 11px; }
.audio-clip.is-selected { border-color: #3a9b78; box-shadow: inset 0 0 0 1px #3a9b78; }
.audio-track-placeholder { padding-left: 10px; font-size: 10px; line-height: 38px; color: #9eaea5; }
.delete-audio { margin-top: 12px; padding: 7px 12px; border: 1px solid #ecd6d2; border-radius: 5px; color: #b46a59; background: #fff9f7; font-size: 12px; }
.timeline-ruler {
  position: relative;
  height: 55px;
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
.timeline-mark:first-child {
  transform: none;
}
.timeline-mark:last-child {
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
.subtitle-content {
  width: 100%;
  min-height: 100px;
  padding: 10px;
  resize: vertical;
  border: 1px solid var(--editor-line);
  border-radius: 6px;
  color: #344456;
  background: #fafbfd;
  line-height: 1.7;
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
  height: 28px;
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
@media (max-height: 780px) {
  .preview-stage {
    padding: 8px 12px 6px;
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
.inspector-panel {
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: #fff;
  border: 1px solid var(--editor-line);
  border-radius: 9px;
  overflow: hidden;
}
.inspector-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 18px;
  height: 44px;
  flex-shrink: 0;
  border-bottom: 1px solid var(--editor-line);
}
.inspector-heading strong {
  font-size: 12px;
  font-weight: 600;
  color: #34475c;
}
.inspector-heading > span {
  font-size: 10px;
  color: #94a2b0;
}
.inspector-content {
  padding: 18px;
  overflow-y: auto;
  scrollbar-width: thin;
}
.inspector-object {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 22px;
}
.inspector-object-icon {
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border-radius: 7px;
  background: #eaf6fa;
  color: #209bb5;
  flex-shrink: 0;
}
.inspector-object > div {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}
.inspector-object strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  font-weight: 500;
}
.inspector-object div > span {
  color: #97a3af;
  font-size: 10px;
}
.inspector-section {
  border-top: 1px solid #edf1f5;
  padding-top: 16px;
  margin-top: 18px;
}
.inspector-section h4 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 0 0 16px;
  font-size: 11px;
  font-weight: 600;
  color: #536a7f;
}
.inspector-section h4 span {
  font-weight: 400;
  font-size: 9px;
  color: #a2aeba;
}
.inspector-section label,
.inspector-stat {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 12px 0;
  color: #8a98a7;
  font-size: 12px;
}
.inspector-section label > div {
  display: flex;
  align-items: center;
  width: 132px;
  border: 1px solid #e1e8ee;
  border-radius: 5px;
  background: #f7f9fb;
  padding-right: 9px;
}
.inspector-section input {
  width: 100%;
  min-width: 0;
  padding: 8px 9px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: #445e75;
  font-variant-numeric: tabular-nums;
}
.inspector-section input.subtitle-color {
  height: 32px;
  padding: 5px 8px;
  cursor: pointer;
}
.inspector-section label > div > span {
  font-size: 10px;
  color: #a6b1bb;
}
.inspector-stat b {
  font-weight: 500;
  color: #617990;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.inspector-reset {
  width: 100%;
  height: 31px;
  margin-top: 8px;
  font-size: 10px;
  color: #59839a;
  background: #f3f8fa;
  border: 1px solid #e0edf2;
  border-radius: 5px;
}
.inspector-reset .editor-icon {
  width: 13px;
  height: 13px;
}
.inspector-note {
  margin-top: 24px;
  padding: 12px;
  background: #f8fafc;
  border-radius: 6px;
  font-size: 10px;
  color: #9da9b5;
  line-height: 1.9;
}
.inspector-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  padding: 24px;
  text-align: center;
  color: #a1aebb;
}
.inspector-empty > .editor-icon {
  width: 32px;
  height: 32px;
  margin-bottom: 18px;
  color: #b2c0cc;
}
.inspector-empty strong {
  font-size: 12px;
  font-weight: 500;
  color: #7d91a4;
}
.inspector-empty p {
  line-height: 1.9;
  font-size: 11px;
}
.inspector-empty > span {
  font-size: 10px;
  margin-top: 14px;
}
</style>

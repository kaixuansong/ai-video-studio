<template>
  <div class="editor-page">
    <header class="editor-header">
      <button type="button" @click="backToCreate">
        返回创作
      </button>
      <span>未命名项目</span>
      <button type="button">
        导出
      </button>
    </header>
    <div class="editor-workspace">
      <aside class="material-panel">
        素材区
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

        <template v-else-if="videoSrc">
          <video
            ref="videoElement"
            :src="videoSrc"
            class="preview-video"
            preload="metadata"
            :controls="!trimDrag"
            @loadedmetadata="handleLoadedMetadata"
            @timeupdate="handleTimeUpdate"
            @seeking="handleTimeUpdate"
            @pause="stopRangePreview"
            @ended="stopRangePreview"
            @error="handleVideoError"
          ></video>

          <p v-if="!isMediaReady" class="preview-time">
            正在读取视频时长...
          </p>

          <p v-else class="preview-time">
            {{ currentTime.toFixed(1) }} 秒
            /
            {{ totalDuration.toFixed(1) }} 秒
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
            <button type="button" :disabled="!!trimDrag" @click="setTrimStart">
              将当前位置设为起点
            </button>
            <button type="button" :disabled="!!trimDrag" @click="setTrimEnd">
              将当前位置设为终点
            </button>
            <button type="button" :disabled="!!trimDrag" @click="resetTrim">
              恢复完整范围
            </button>
            <button type="button" :disabled="!canUndo" @click="undoTrim">撤销裁剪</button>
            <button type="button" :disabled="!canRedo" @click="redoTrim">重做裁剪裁剪</button>
            <button v-if="!isPreviewing" type="button" :disabled="!!trimDrag" @click="previewTrimRange">
              预览所选区间
            </button>
            <button v-else type="button" @click="stopRangePreview">
              停止区间预览
            </button>
          </div>

          <p v-if="trimError" class="trim-error">{{ trimError }}</p>
          <p v-if="previewError" class="trim-error">{{ previewError }}</p>
          <p v-if="trimDrag" class="trim-note">正在预览调整，松手确认，按 Esc 取消。</p>
          <p class="trim-note">
            区间预览从起点播放，到终点自动停止。停止后可用原生播放器查看完整素材；刷新后范围会重置，原文件不变。
          </p>
        </template>

        <p v-else>视频就绪后可以设置裁剪范围</p>
      </aside>
    </div>
    <section class="timeline-panel">
      <div class="timeline-header">
        <span>视频轨道</span>
        <span>点击时间线定位；拖动片段两端裁剪</span>
      </div>

      <div
        v-if="isMediaReady"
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

        <!-- 刻度仍对应原素材时间；蓝色部分表示要保留的区间，不改变原文件。 -->
        <div class="video-track">
          <div class="video-clip" :style="clipStyle">
            <button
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
            <span class="clip-label">保留片段 · {{ clipDuration.toFixed(2) }} 秒</span>
            <button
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

        <!-- 播放头 -->
        <div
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

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { getVideoTask } from '@/shared/api/videoTasks'
import { getAssetFileUrl } from '@/shared/api/assets'

const router = useRouter()
const route = useRoute()

const taskId = String(route.params.taskId)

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
const trimStart = ref(0)
const trimEnd = ref(0)
const trimError = ref('')

type TrimRange = { start: number; end: number }

type TrimChange={
  before:TrimRange
  after:TrimRange
}

type TrimDrag = {
  edge: 'start' | 'end'
  pointerId: number
  handle: HTMLElement
  startX: number
  timelineWidth: number
  originalRange: TrimRange
  originalTime: number
}

const timelineElement = ref<HTMLElement | null>(null)
// 正式范围仍是trimStart/trimEnd。移动指针只改草稿，松手后才统一提交。
const trimDraft = ref<TrimRange | null>(null)
// shallowRef只跟踪整个拖动记录的替换，不需要把DOM元素等内部字段变成响应式。
const trimDrag = shallowRef<TrimDrag | null>(null)
let suppressTimelineClick = false
const displayedRange = computed(() => trimDraft.value ?? {
  start: trimStart.value,
  end: trimEnd.value,
})
const minimumClipDuration = computed(() => Math.min(0.1, totalDuration.value))

// 添加撤销和重做记录
// 撤销栈：记录每次修改的"前后状态"
const undoStack=ref<TrimChange[]>([])
//  重做栈：记录被撤销的修改
const redoStack=ref<TrimChange[]>([])
// 尚未加载视频，或者正在拖动时，不允许撤销和重做,撤销的条件
const canUndo=computed(()=>{
  return (
    isMediaReady.value &&
    !trimDrag.value &&
    undoStack.value.length > 0
  )
})
const canRedo=computed(()=>{
    return (
    isMediaReady.value &&
    !trimDrag.value &&
    redoStack.value.length > 0
  )
})




// 播放状态与裁剪数据分开：停止预览不会清空用户选好的范围。
const isPreviewing = ref(false)
const previewError = ref('')
let previewFrameId: number | null = null
// play()是异步的；用编号避免上一次播放的失败覆盖新一次预览。
let previewRequestId = 0
// 媒体时间读回值可能比拖拽计算值少几位小数；允许1毫秒误差，避免反复seek卡住。
// 这是浏览器媒体时间的容差，不是修改裁剪数据，也不同于范围校验的浮点容差。
const mediaTimeTolerance = 0.001

const clipDuration = computed(() => displayedRange.value.end - displayedRange.value.start)

// 将素材中的时间范围换算为容器百分比；浏览器改变宽度后仍能对齐刻度。
const clipStyle = computed(() => {
  if (totalDuration.value <= 0) {
    return { marginLeft: '0%', width: '0%' }
  }

  return {
    marginLeft: (displayedRange.value.start / totalDuration.value) * 100 + '%',
    width: (clipDuration.value / totalDuration.value) * 100 + '%',
  }
})

// 将时间线分为4段，显示5个刻度
const timelineMarks = computed(() => {
  const marks = []

  for (let index = 0; index <= 4; index++) {
    const ratio = index / 4

    marks.push({
      position: ratio * 100,
      time: totalDuration.value * ratio,
    })
  }

  return marks
})

// 播放头在时间线上的百分比位置
const playheadPercent = computed(() => {
  if (totalDuration.value <= 0) {
    return 0
  }

  const percent =
    (currentTime.value / totalDuration.value) * 100

  // 限制在0%到100%，避免播放头跑出时间线
  return Math.max(0, Math.min(100, percent))
})

onMounted(async () => {
  try {
    const task = await getVideoTask(taskId)//加载后获得这个video的信息

    if (task.status !== 'succeeded') {
      loadError.value = '视频尚未生成成功，暂时不能进入编辑'
      return
    }

    // 生成成功不一定意味着文件已经保存成功
    if (!task.assetId) {
      loadError.value = '视频已生成，但尚未保存为资产，暂时不能编辑'
      return
    }

    // 只播放本系统保存的视频，不使用临时地址兜底
    videoSrc.value = getAssetFileUrl(task.assetId)
  } catch (error) {
    loadError.value = '读取视频任务失败，请返回后重试'
    console.error('读取编辑器视频失败', error)
  } finally {
    // 即使上面提前 return，也会执行 finally
    isLoading.value = false
  }
})

onBeforeUnmount(() => {
  // 离开编辑器后不再检查播放位置，也不让旧play()结果修改页面状态。
  stopRangePreview()
  clearTrimDrag()
})

// 读取视频文件的真实时长
function handleLoadedMetadata() {
  clearTrimDrag()
  const video = videoElement.value

  if (!video) {
    return
  }

  if (!Number.isFinite(video.duration) || video.duration <= 0) {
    videoError.value = '无法读取视频时长，请检查视频文件'
    return
  }

  totalDuration.value = video.duration
  currentTime.value = video.currentTime

  // 只有读到真实时长后才能初始化，不能用生成请求中填写的时长代替。
  trimStart.value = 0
  trimEnd.value = video.duration
  // 初始化媒体时，从完整范围开始，不沿用之前的裁剪历史
  undoStack.value = []
  redoStack.value = []
  trimError.value = ''
  isMediaReady.value = true
}

// 所有修改范围的入口共用这套校验，后续拖拽手柄也可以调用。
// 校验全部通过后才提交两个边界，失败时保留用户之前的有效选择。
function setTrimRange(start: number, end: number,recordHistory = true,) {
  if (!isMediaReady.value || trimDrag.value) {
    return
  }

  trimError.value = ''
 // 校验时间是否有效
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    trimError.value = '裁剪时间无效'
    return
  }
  // 校验范围是否超出视频
  if (start < 0 || end > totalDuration.value) {
    trimError.value = '裁剪范围不能超出原视频'
    return
  }

  if (start >= end) {
    trimError.value = '起点必须早于终点'
    return
  }

  // 普通视频至少保留0.1秒；不足0.1秒的原片允许完整保留。
  const minimumDuration = minimumClipDuration.value
  // 小数减法可能有极微小误差，例如4.1-4略小于0.1。
  // 仅容忍机器计算误差，不将用户选择的秒数四舍五入。
  const timeTolerance = Number.EPSILON * Math.max(1, totalDuration.value) * 4
  if (end - start + timeTolerance < minimumDuration) {
    trimError.value = `保留时长不能少于 ${minimumDuration} 秒`
    return
  }

   // 修改前的正式范围，先记录下来
   const before:TrimRange={
    start:trimStart.value,
    end:trimEnd.value
   }
  //若之前的范围和现在新设的start或end不相等，说明修改了
  const hasChanged=before.start!==start||before.end!==end

// 修改正式范围
  trimStart.value = start
  trimEnd.value = end
  stopRangePreview()//关闭预览
  // 如果明确了要记录历史并且传入的数据和上一次的不一样，推入撤销栈
  if(recordHistory&&hasChanged){
    undoStack.value.push({
      before,
      after:{start,end}
    })
    // // 撤销后又进行了新修改，就不能重做旧分支了
    redoStack.value = []
  }
  return true
}

// 撤销逻辑
function undoTrim(){
  if(!canUndo.value)return
  // 先读取最后一次修改，不急着删除记录
  const change =undoStack.value[undoStack.value.length - 1]
  if (!change) return
  videoElement.value?.pause()

  // 恢复修改前的范围，不产生新的历史记录
  const success = setTrimRange(
    change.before.start,
    change.before.end,
    false,
  )
  if (!success) return
  // 应用成功后，把记录从撤销列表移到重做列表
  undoStack.value.pop()
  redoStack.value.push(change)
}

// 重做逻辑
function redoTrim(){
  if(!canRedo.value)return
  const change=redoStack.value[redoStack.value.length-1]
   if (!change) return
   videoElement.value?.pause()
    // 恢复修改后的范围，不产生新的历史记录
  const success = setTrimRange(
    change.after.start,
    change.after.end,
    false,
  )
  if (!success) return
  redoStack.value.pop()
  undoStack.value.push(change)
}

function setTrimStart() {
  const video = videoElement.value
  if (!video || !isMediaReady.value || trimDrag.value) {
    return
  }

  // 先暂停，再读视频的实际位置，避免使用上次timeupdate留下的旧时间。
  video.pause()
  currentTime.value = video.currentTime
  setTrimRange(video.currentTime, trimEnd.value)
}

function setTrimEnd() {
  const video = videoElement.value
  if (!video || !isMediaReady.value || trimDrag.value) {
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
  if (!video || !isMediaReady.value || trimDrag.value ||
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
  const deltaSeconds = (event.clientX - drag.startX) / drag.timelineWidth * totalDuration.value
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

async function previewTrimRange() {
  const video = videoElement.value
  if (!video || !isMediaReady.value || isPreviewing.value || trimDrag.value) return

  previewError.value = ''
  const requestId = ++previewRequestId
  isPreviewing.value = true
  video.currentTime = trimStart.value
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
  if (isPreviewing.value) {
    // timeupdate频率较低；前台每个绘制帧检查一次，减小越过终点的延迟。
    // 时间始终读取video.currentTime，不自己累加，缓冲时也不会虚假前进。
    previewFrameId = requestAnimationFrame(checkPreviewFrame)
  }
}

// 当视频播放进度变化时触发，同步当前播放位置
function handleTimeUpdate() {
  const video = videoElement.value

  if (!video) {
    return
  }

  // 如果打开了预览模式，播放进度每次变化都会
  if (isPreviewing.value) {
    // 如果video的当前的时间超出了裁剪区域的终点，
    if (video.currentTime >= trimEnd.value) {
      stopRangePreview()
      // 媒体事件可能稍晚才触发，将画面和播放头校正回选定终点。
      video.currentTime = trimEnd.value
    } else if (video.currentTime < trimStart.value - mediaTimeTolerance) {
      // 区间预览中拖动原生进度条时，也不能跑到起点之前。
      // 仅在明显越界时重新定位；微小精度差不能再次触发seeking形成循环。
      video.currentTime = trimStart.value
    }
  }
  currentTime.value = video.currentTime
}

// 添加点击定位函数
function handleTimelineClick(event: MouseEvent) {
  // 手势结束后浏览器可能再派发click，不能把裁剪松手误当成定位播放。
  // 下一次真正按下时间线时，模板中的pointerdown会解除这次抑制。
  if (trimDrag.value || suppressTimelineClick) {
    suppressTimelineClick = false
    return
  }
  const video = videoElement.value
  const timeline = timelineElement.value
  // 视频还没准备好，或点击容器不可用时，不执行跳转
  if (
    !video ||
    !isMediaReady.value ||
    !(timeline instanceof HTMLElement)
  ) {
    return
  }

  // 获取时间线在浏览器窗口中的位置和宽度
  const rect = timeline.getBoundingClientRect()

  if (rect.width <= 0) {
    return
  }

  // 鼠标距离时间线左边缘的距离
  const offsetX = event.clientX - rect.left

  // 将点击位置换算为0到1之间的比例
  const ratio = Math.max(
    0,
    Math.min(1, offsetX / rect.width),
  )

  const targetTime = ratio * totalDuration.value

  // 修改真实视频的播放位置
  video.currentTime = targetTime

  // 立即更新界面，不必等待下一次timeupdate事件
  handleTimeUpdate()
}


// 处理视频文件请求或解码失败
function handleVideoError() {
  clearTrimDrag()
  stopRangePreview()
  isMediaReady.value = false
  videoError.value = '视频加载失败，文件可能不存在或格式不受支持'
}

function backToCreate() {
  void router.push('/create')
}
</script>

<style scoped>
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
  width: 220px;
  padding: 16px;
  background: wheat;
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
}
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
  padding: 12px 0;
}

.video-clip {
  position: relative;
  display: flex;
  align-items: center;
  box-sizing: border-box;
  height: 48px;
  /* 短片段不能被固定左右内边距撑宽，否则与实际裁剪范围不一致。 */
  padding: 0;
  white-space: nowrap;
  background: #dbeafe;
  color: #1d4ed8;
  border-radius: 6px;
}

.clip-label {
  overflow: hidden;
  white-space: nowrap;
}

.trim-handle {
  position: absolute;
  top: 0;
  width: 12px;
  height: 100%;
  padding: 0;
  border: 0;
  background: #3b82f6;
  color: white;
  cursor: ew-resize;
  touch-action: none;
  z-index: 1;
}

/* 手柄放在区间两侧外缘，不撑宽片段，极短片段的两个手柄也不会重叠。 */
.trim-handle-start {
  right: 100%;
  border-radius: 4px 0 0 4px;
}

.trim-handle-end {
  left: 100%;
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
}

.timeline-empty {
  color: #98a2b3;
  font-size: 14px;
}
</style>

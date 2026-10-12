<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { getAssetFileUrl, getAssetList, type AssetSummary } from '@/shared/api/assets'
import { createFrameReader, type FrameMetadata, type FrameReader } from './frameReader'

const canvas = ref<HTMLCanvasElement | null>(null)
const assets = ref<AssetSummary[]>([])
const selectedAssetId = ref('')
const assetError = ref('')
const assetsLoading = ref(false)
const sourceName = ref('')
const metadata = ref<FrameMetadata | null>(null)
const targetTime = ref(0)
const renderedTime = ref<number | null>(null)
const isLoading = ref(false)
const isSeeking = ref(false)
const errorMessage = ref('')

type FrameRequest = { id: number; time: number }
type Session = {
  reader: FrameReader
  pending: FrameRequest | null
  reading: boolean
}

// 库对象不放入 ref/Pinia；它们属于本页生命周期，不是可保存的项目数据。
let activeSession: Session | null = null
let latestRequestId = 0
let listController: AbortController | null = null

function clearCanvas() {
  const element = canvas.value
  if (element) element.getContext('2d')?.clearRect(0, 0, element.width, element.height)
  renderedTime.value = null
}

function closeSource() {
  // 先使旧会话失效，再释放。旧 Promise 返回后不得写入新素材的状态。
  const oldSession = activeSession
  activeSession = null
  latestRequestId++
  if (oldSession) {
    oldSession.pending = null
    oldSession.reader.dispose()
  }
  metadata.value = null
  sourceName.value = ''
  targetTime.value = 0
  isLoading.value = false
  isSeeking.value = false
  errorMessage.value = ''
  clearCanvas()
}

async function openSource(source: string | File, name: string) {
  closeSource()
  sourceName.value = name
  if (!window.isSecureContext || !('VideoDecoder' in window)) {
    errorMessage.value = '需要支持 WebCodecs 的桌面浏览器，并通过 localhost 或 HTTPS 打开。'
    return
  }
  isLoading.value = true
  let session: Session | null = null
  try {
    session = {
      reader: createFrameReader(source, (error) => {
        // 库可能在预读取时遇到错误，此时没有外层 await 接住它。
        // 将这种错误也呈现到界面；已切换的旧素材不得影响当前页。
        if (!session || activeSession !== session) return
        closeSource()
        sourceName.value = name
        errorMessage.value = error instanceof Error ? error.message : '素材读取失败，请重新选择。'
      }),
      pending: null,
      reading: false,
    }
    activeSession = session
    const info = await session.reader.readMetadata()
    if (activeSession !== session) return
    metadata.value = info
    isLoading.value = false
    requestFrame(0)
  } catch (error) {
    if (session && activeSession !== session) return
    activeSession = null
    session?.reader.dispose()
    isLoading.value = false
    errorMessage.value = error instanceof Error ? error.message : '视频读取失败。'
  }
}

function requestFrame(time: number) {
  const session = activeSession
  const info = metadata.value
  if (!session || !info || !Number.isFinite(time)) return
  targetTime.value = Math.max(0, Math.min(time, info.duration))
  // 每个会话最多一个进行中的解码、一个待处理目标。
  // 连续拖动产生 1、2、3 秒时，不积压整条队列，只保留最新的 3 秒。
  session.pending = { id: ++latestRequestId, time: targetTime.value }
  isSeeking.value = true
  errorMessage.value = ''
  if (!session.reading) void readPendingFrames(session)
}

async function readPendingFrames(session: Session) {
  session.reading = true
  while (activeSession === session && session.pending) {
    const request = session.pending
    session.pending = null
    let sample: Awaited<ReturnType<FrameReader['getSample']>> = null
    try {
      sample = await session.reader.getSample(request.time)
      // 异步期间可能切换素材或再次拖动。旧结果只释放，不绘制。
      if (activeSession !== session || request.id !== latestRequestId) continue
      if (!sample) throw new Error('此时间没有可显示的视频帧。')
      const element = canvas.value
      const context = element?.getContext('2d')
      const info = metadata.value
      if (!element || !context || !info) throw new Error('无法创建 Canvas 2D 画布。')
      // 仅限制预览画布尺寸，不修改源素材。库的 draw 会处理帧的旋转等信息。
      const scale = Math.min(1, 960 / Math.max(info.width, info.height))
      element.width = Math.max(1, Math.round(info.width * scale))
      element.height = Math.max(1, Math.round(info.height * scale))
      sample.draw(context, 0, 0, element.width, element.height)
      renderedTime.value = sample.timestamp - info.startTimestamp
    } catch (error) {
      if (activeSession !== session || request.id !== latestRequestId) continue
      clearCanvas()
      errorMessage.value = error instanceof Error ? error.message : '取帧失败，请重试或更换素材。'
    } finally {
      // 正常显示、旧结果、绘制失败三条路径都必须释放帧资源。
      sample?.close()
    }
  }
  session.reading = false
  if (activeSession === session) isSeeking.value = false
}

function changeTime(event: Event) {
  requestFrame((event.target as HTMLInputElement).valueAsNumber)
}

function selectAsset() {
  const asset = assets.value.find((item) => item.id === selectedAssetId.value)
  if (asset) void openSource(getAssetFileUrl(asset.id), asset.name)
  else closeSource()
}

function closeSelectedSource() {
  selectedAssetId.value = '' // 关闭后仍可以再次选择同一资产。
  closeSource()
}

function selectFile(event: Event) {
  const element = event.target as HTMLInputElement
  const file = element.files?.[0]
  element.value = '' // 允许选同一文件重试。
  if (!file) return
  selectedAssetId.value = ''
  if (file.size > 50 * 1024 * 1024) {
    closeSource()
    errorMessage.value = '本实验的本地文件限制为 50 MB，请选择短 MP4。'
    return
  }
  void openSource(file, file.name)
}

async function loadAssets() {
  listController?.abort()
  const controller = new AbortController()
  listController = controller
  assetsLoading.value = true
  assetError.value = ''
  try {
    const list = await getAssetList(controller.signal)
    if (controller.signal.aborted) return
    assets.value = list.filter((asset) => asset.type === 'video')
  } catch (error) {
    if (!controller.signal.aborted) {
      assetError.value = error instanceof Error ? error.message : '读取资产失败。'
    }
  } finally {
    if (!controller.signal.aborted) assetsLoading.value = false
  }
}

onMounted(() => {
  void loadAssets()
})
onBeforeUnmount(() => {
  listController?.abort()
  closeSource()
})
</script>

<template>
  <main class="media-lab">
    <header>
      <div>
        <h1>Mediabunny 取帧验证</h1>
        <p>独立实验，不修改正式编辑器、不生成新视频、不保存编辑结果。</p>
      </div>
      <RouterLink to="/assets">返回资产库</RouterLink>
    </header>

    <section class="source-panel">
      <label for="lab-asset">选择已保存的视频</label>
      <select id="lab-asset" v-model="selectedAssetId" @change="selectAsset">
        <option value="">请选择素材</option>
        <option v-for="asset in assets" :key="asset.id" :value="asset.id">{{ asset.name }}</option>
      </select>
      <button type="button" :disabled="assetsLoading" @click="loadAssets">
        {{ assetsLoading ? '读取列表中…' : '刷新资产列表' }}
      </button>
      <p v-if="assetError" class="error">资产列表读取失败：{{ assetError }}；也可使用本地文件。</p>
      <p v-else-if="!assetsLoading && !assets.length">暂无视频资产，可以选择本地 MP4。</p>
      <label for="lab-file">或选择本地 MP4（仅在浏览器读取，不上传；最大 50 MB）</label>
      <input id="lab-file" type="file" accept="video/mp4,.mp4" @change="selectFile" />
      <button type="button" @click="closeSelectedSource">关闭素材 / 取消读取</button>
    </section>

    <section class="preview-panel">
      <h2>{{ sourceName || '尚未选择素材' }}</h2>
      <p v-if="isLoading">正在读取媒体信息，可更换或关闭素材…</p>
      <p v-if="errorMessage" class="error">{{ errorMessage }}</p>
      <p v-if="metadata" class="metadata">
        {{ metadata.width }} × {{ metadata.height }} · {{ metadata.duration.toFixed(3) }} 秒 ·
        编码：{{ metadata.codec }} · 原始起点：{{ metadata.startTimestamp.toFixed(3) }} 秒
      </p>
      <!-- 始终挂载，读取完成时可以立即绘制，无需依赖 nextTick。 -->
      <div class="canvas-stage"><canvas ref="canvas" width="960" height="540" /></div>
      <div v-if="metadata" class="time-controls">
        <label for="lab-time">目标时间：{{ targetTime.toFixed(3) }} 秒</label>
        <input
          id="lab-time"
          type="range"
          min="0"
          :max="metadata.duration"
          step="0.01"
          :value="targetTime"
          @input="changeTime"
        />
        <label for="lab-seconds">输入秒数</label>
        <input
          id="lab-seconds"
          type="number"
          min="0"
          :max="metadata.duration"
          step="0.01"
          :value="targetTime"
          @change="changeTime"
        />
        <button type="button" @click="requestFrame(targetTime)">重新取帧</button>
        <p class="frame-result">
          {{ isSeeking ? '正在取帧，旧画面仅供参考…' : '取帧已结束' }}
          · 已绘制帧时间：{{ renderedTime === null ? '暂无' : renderedTime.toFixed(3) + ' 秒' }}
        </p>
      </div>
      <p class="hint">
        这不是连续播放器。目标时间落在一帧内部时，帧时间与目标时间不同是正常的；终点显示末帧。
      </p>
    </section>
  </main>
</template>

<style scoped>
.media-lab {
  max-width: 1100px;
  margin: 0 auto;
  padding: 32px;
  color: #1f2937;
}
header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 24px;
}
h1 {
  font-size: 26px;
}
h2 {
  font-size: 18px;
  overflow-wrap: anywhere;
}
p {
  line-height: 1.6;
}
.source-panel,
.preview-panel {
  margin-top: 24px;
  padding: 24px;
  background: white;
  border: 1px solid #e5e7eb;
  border-radius: 12px;
}
.source-panel label {
  display: block;
  margin: 12px 0;
}
button,
select,
input[type='number'] {
  padding: 8px 12px;
  margin-right: 12px;
  border: 1px solid #cbd5e1;
  border-radius: 6px;
}
select {
  max-width: 520px;
}
button {
  cursor: pointer;
  background: #f1f5f9;
}
.canvas-stage {
  display: flex;
  justify-content: center;
  align-items: center;
  min-height: 240px;
  background: #111827;
}
canvas {
  display: block;
  max-width: 100%;
  max-height: 540px;
  width: auto;
  height: auto;
}
.time-controls {
  margin-top: 20px;
}
input[type='range'] {
  display: block;
  width: 100%;
  margin: 16px 0;
}
input[type='number'] {
  width: 110px;
  margin-left: 12px;
}
.error {
  color: #b91c1c;
  overflow-wrap: anywhere;
}
.metadata,
.hint {
  color: #64748b;
  font-size: 14px;
}
</style>

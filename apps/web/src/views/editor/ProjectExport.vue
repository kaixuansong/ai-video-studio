<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { exportProject, type ExportSnapshot, type ExportProgress } from './exportProject'

const props = defineProps<{ snapshot: ExportSnapshot; name: string }>()
defineEmits<{ close: [] }>()
const running = ref(false)
const error = ref('')
const canceled = ref(false)
const progress = ref<ExportProgress>({ percent: 0, phase: 'preparing' })
const url = ref('')
const filename = `${props.name.replace(/[<>:"/\\|?*]/g, '_').trim() || '未命名项目'}-成片.mp4`
let controller: AbortController | null = null
function cancel() { controller?.abort() }

async function start() {
  if (running.value) return
  if (url.value) URL.revokeObjectURL(url.value)
  url.value = ''
  error.value = ''
  canceled.value = false
  running.value = true
  progress.value = { percent: 0, phase: 'preparing' }
  controller = new AbortController()
  const signal = controller.signal
  try {
    const blob = await exportProject(props.snapshot, signal, value => { progress.value = value })
    if (!signal.aborted) url.value = URL.createObjectURL(blob)
  } catch (reason) {
    if (signal.aborted) canceled.value = true
    else error.value = reason instanceof Error ? reason.message : '成片导出失败'
  } finally {
    running.value = false
    controller = null
  }
}
onBeforeUnmount(() => {
  controller?.abort()
  if (url.value) URL.revokeObjectURL(url.value)
})
</script>

<template>
  <div class="video-export-backdrop">
    <section class="video-export-dialog">
      <h3>导出成片 · 短工程版</h3>
      <p>合成当前视频、中文字幕、视频原声和背景音乐；音乐的裁剪、位置、音量以及空白均保留。字幕/音乐在视频之后的尾部也会输出，视频空白显示黑色。</p>
      <p>MP4 / H.264 + AAC · 1280 × 720 · 目标30fps。成片≤30秒、视频≤10段；源视频须为≤60秒/100MB/4096边长的可解码MP4，音乐文件≤20MB，全部读取文件合计≤150MB。音乐按实际保留区间导出，不按整首时长限制。超限会停止，不自动截短。</p>
      <p>音乐仍需先解码整首文件，长音乐准备可能较慢、占用更多内存。</p>
      <p>字幕按文字、字号、颜色和时间绘入画面；Canvas换行、字体和阴影可能与页面不同，不保证像素级一致。切点与末尾存在帧和AAC采样块量化误差，不保证逐帧或逐采样精确。</p>
      <p>使用打开窗口时的编辑快照，不修改原素材、工程或撤销记录。请保持页面打开，离页会取消。</p>
      <template v-if="running">
        <progress :value="progress.percent" max="100"></progress>
        <p>{{ progress.phase === 'preparing' ? '正在读取素材和准备三轨……' : `正在合成与封装 ${progress.percent}%` }}</p>
      </template>
      <p v-if="error" class="export-error">{{ error }}。工程仍保留，可关闭后继续编辑。</p>
      <p v-if="canceled">已取消，没有生成可下载文件。</p>
      <p v-if="url">成片已导出，请下载后检查画面与声音；文件尚未上传或保存为项目资产。</p>
      <div class="export-actions">
        <button v-if="!running && !url" type="button" @click="start">开始导出成片</button>
        <button v-if="running" type="button" @click="cancel">取消导出</button>
        <a v-if="url" :href="url" :download="filename">下载成片MP4</a>
        <button v-if="!running" type="button" @click="$emit('close')">关闭</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.video-export-backdrop { position: fixed; inset: 0; z-index: 100; display: grid; place-items: center; background: #15263866; }
.video-export-dialog { width: min(520px, calc(100vw - 48px)); padding: 24px; border: 1px solid #dce8ee; border-radius: 12px; background: #fff; box-shadow: 0 20px 70px #132d4526; color: #263b4d; }
h3 { margin: 0 0 16px; font-size: 17px; }
p { font-size: 13px; line-height: 1.8; }
progress { width: 100%; accent-color: #119ebc; }
.export-error { color: #c53939; }
.export-actions { display: flex; gap: 10px; margin-top: 20px; }
button, a { border: 1px solid #c8e2ec; border-radius: 6px; padding: 8px 12px; background: #f0f9fc; color: #187c95; font-size: 13px; cursor: pointer; text-decoration: none; }
</style>

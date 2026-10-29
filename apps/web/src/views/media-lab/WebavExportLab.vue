<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef } from 'vue'
import { RouterLink } from 'vue-router'
import { composeWebavDemo, type DemoProgress } from './composeWebavDemo'
import { makeDemoMusic } from './demoMusic'
import { releaseMedia } from '@/shared/media/releaseMedia'

const videoA = shallowRef<File | null>(null), videoB = shallowRef<File | null>(null), music = shallowRef<File | null>(null)
const text = ref('三轨合成：这是后期叠加的中文字幕')
const musicVolume = ref(.5)
const running = ref(false), status = ref('尚未开始'), error = ref(''), url = ref('')
const progress = ref<DemoProgress>({ phase: 'preparing', percent: 0 })
const preview = ref<HTMLVideoElement | null>(null)
let controller: AbortController | null = null
function cancel() { controller?.abort(); status.value = '正在取消，等待当前媒体操作释放……' }
function clearResult() {
  if (preview.value) releaseMedia(preview.value)
  if (url.value) URL.revokeObjectURL(url.value)
  url.value = ''
}
async function start() {
  if (running.value) return
  clearResult()
  running.value = true; error.value = ''; status.value = '处理中'
  progress.value = { phase: 'preparing', percent: 0 }
  controller = new AbortController()
  const signal = controller.signal
  try {
    // 文件只在浏览器使用；默认样本也是静态GET，不上传、不读写用户工程。
    async function video(file: File | null, path: string) {
      if (file) return file
      const response = await fetch(path, { signal })
      if (!response.ok) throw new Error(`示例视频加载失败：${response.status}`)
      return response.blob()
    }
    const first = await video(videoA.value, '/mock/demo-video.mp4')
    const second = await video(videoB.value, '/mock/demo916-video.mp4')
    const result = await composeWebavDemo({ videos: [first, second], music: music.value ?? makeDemoMusic(), musicVolume: musicVolume.value, text: text.value },
      signal, value => { progress.value = value })
    if (!signal.aborted) { url.value = URL.createObjectURL(result); status.value = '合成完成' }
  } catch (reason) {
    status.value = signal.aborted ? '已取消，没有可下载文件' : '合成失败'
    if (!signal.aborted) error.value = reason instanceof Error ? reason.message : '无法完成三轨合成'
  } finally {
    running.value = false; controller = null
  }
}
onBeforeUnmount(() => { controller?.abort(); clearResult() })
</script>

<template>
  <main class="webav-lab">
    <header><RouterLink to="/editor">← 返回编辑器</RouterLink><span>独立开发验证 · WebAV 1.2.8</span></header>
    <h1>视频 + 字幕 + 音频，合成一个 MP4</h1>
    <p class="intro">只验证媒体合成，不替换正式导出，不改变时间线、保存、撤销或 Agent。默认示例可直接运行，也可选择短素材。</p>
    <p class="warning">当前验证：Mediabunny按源时间读取画面，WebAV负责合成；音乐截取后仅缩放一次音量。仍为短素材实验，不保证任意格式或帧级音画同步。</p>
    <div class="lab-grid">
      <section class="settings">
        <h2>输入素材</h2>
        <fieldset :disabled="running">
          <label>视频 A · 默认横屏示例<input type="file" accept="video/mp4" @change="videoA = ($event.target as HTMLInputElement).files?.[0] ?? null"></label>
          <label>视频 B · 默认竖屏示例<input type="file" accept="video/mp4" @change="videoB = ($event.target as HTMLInputElement).files?.[0] ?? null"></label>
          <label>背景音乐 · 默认低音量测试音<input type="file" accept="audio/wav,audio/mpeg" @change="music = ($event.target as HTMLInputElement).files?.[0] ?? null"></label>
          <label>音乐音量 · {{ Math.round(musicVolume * 100) }}%<input v-model.number="musicVolume" class="music-volume" type="range" min="0" max="1" step="0.1"></label>
          <label>中文字幕<textarea v-model="text" maxlength="80" rows="2"></textarea></label>
        </fieldset>
        <p class="hint">每个文件≤20MB / 15秒。A须覆盖2.2秒，B和音乐须覆盖4.2秒。音频完整解码到内存，不测试长文件。</p>
        <h2>固定验证方案</h2>
        <table><thead><tr><th>轨道</th><th>原素材范围</th><th>成片位置</th></tr></thead>
          <tbody><tr><td>视频 A</td><td>1～2.2秒</td><td>0～1.2秒</td></tr>
            <tr><td>视频 B</td><td>3～4.2秒</td><td>1.2～2.4秒</td></tr>
            <tr><td>中文字幕</td><td>后期烧录</td><td>0.6～1.8秒</td></tr>
            <tr><td>音乐</td><td>1～4.2秒</td><td>0.4～3.6秒</td></tr></tbody>
        </table>
        <p class="hint">保留视频原声，与音乐合成；2.4秒后为黑画面，音乐继续。可调整音乐音量，原声保持1倍。720p / 目标30fps / H.264 + AAC。</p>
        <div class="actions"><button :disabled="running" @click="start">开始三轨合成</button><button v-if="running" @click="cancel">取消合成</button><a v-if="url" :href="url" download="webav-三轨验证.mp4">下载三轨MP4</a></div>
        <p class="lab-status">{{ status }}<span v-if="running"> · {{ progress.phase === 'preparing' ? '准备素材' : `合成 ${progress.percent}%` }}</span></p>
        <progress v-if="running" :value="progress.percent" max="100"></progress>
        <p v-if="error" class="error">{{ error }}</p>
      </section>
      <section class="result"><h2>导出结果 · 不是实时预览录屏</h2>
        <video v-if="url" ref="preview" :src="url" controls></video>
        <div v-else class="empty">合成成功后在这里播放包含字幕和声音的 MP4</div>
        <p class="hint">请检查切点、中文字幕、原声与音乐、黑画面尾部。仅本地下载，不会上传为资产。页面关闭会取消；当前不使用WebAV的MP4Clip输入临时文件，不测试长素材或连续批量输出。</p>
      </section>
    </div>
  </main>
</template>

<style scoped>
.webav-lab { max-width: 1360px; margin: auto; padding: 26px; color: #263b4d; font-family: system-ui, sans-serif; }
header { display: flex; justify-content: space-between; color: #78909f; font-size: 13px; }
a { color: #078da8; text-decoration: none; }
h1 { margin: 26px 0 8px; font-size: 26px; } h2 { margin: 0 0 18px; font-size: 15px; }
.intro, .hint { color: #718495; font-size: 12px; line-height: 1.8; }
.warning { padding: 11px 14px; background: #fff7e8; color: #946322; border: 1px solid #f2dfbc; border-radius: 8px; font-size: 12px; line-height: 1.7; }
.lab-grid { display: grid; grid-template-columns: 440px 1fr; gap: 20px; margin-top: 24px; }
section { background: white; padding: 22px; border: 1px solid #e0e9ef; border-radius: 12px; }
fieldset { border: 0; margin: 0; padding: 0; } label { display: block; font-size: 13px; margin-bottom: 14px; }
input, textarea { display: block; width: 100%; margin-top: 7px; font: inherit; } textarea { box-sizing: border-box; padding: 9px; border: 1px solid #cfdee6; border-radius: 6px; }
table { width: 100%; border-collapse: collapse; font-size: 12px; } th,td { text-align: left; padding: 9px 4px; border-bottom: 1px solid #e8eff3; }
.actions { display: flex; align-items: center; gap: 12px; margin-top: 18px; font-size: 13px; }
button { padding: 9px 13px; background: #e9f8fc; color: #067f99; border: 1px solid #b8e3ec; border-radius: 6px; cursor: pointer; } button:disabled { opacity: .5; }
.lab-status { font-size: 13px; } progress { width: 100%; accent-color: #0ca5bd; }
.error { color: #bb3535; font-size: 13px; } video, .empty { width: 100%; aspect-ratio: 16/9; background: #18212c; border-radius: 8px; }
.empty { display: grid; place-items: center; color: #99b0bf; font-size: 13px; } video { display: block; object-fit: contain; }
@media (max-width: 1100px) { .lab-grid { grid-template-columns: 1fr; } }
</style>

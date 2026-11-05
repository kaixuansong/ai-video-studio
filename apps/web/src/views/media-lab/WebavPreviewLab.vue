<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { getEditorProject } from '@/shared/api/editorProjects'
import { createWebavPreview, PREVIEW_DURATION, PREVIEW_SEGMENTS } from './createWebavPreview'
import { createProjectPreview, type buildPreviewPlan } from '../editor/createProjectPreview'

const host = ref<HTMLElement | null>(null)
const videoA = shallowRef<File | null>(null), videoB = shallowRef<File | null>(null), music = shallowRef<File | null>(null)
const text = ref('跨素材切换时，字幕与背景音乐继续播放')
const reader = ref<'webav' | 'mediabunny' | 'streaming'>('streaming')
const route = useRoute()
const projectId = ref(typeof route.query.projectId === 'string' ? route.query.projectId : '')
const sourceMode = ref<'sample' | 'project'>(projectId.value ? 'project' : 'sample')
const projectInfo = ref('')
const projectPlan = shallowRef<ReturnType<typeof buildPreviewPlan> | null>(null)
const duration = ref(sourceMode.value === 'sample' ? PREVIEW_DURATION : 0)
const segments = computed(() => sourceMode.value === 'sample'
  ? PREVIEW_SEGMENTS.map(s => ({ label: s.label, start: s.start, end: s.end, offset: s.offset }))
  : (projectPlan.value?.videos ?? []).map((s, i) => ({ label: `片段${i + 1}`, start: s.sourceStart, end: s.sourceEnd, offset: s.projectStart })))
const preparing = ref(false), seeking = ref(false), ready = ref(false), playing = ref(false)
const time = ref(0), error = ref(''), preparedMs = ref(0)
let controller: AbortController | null = null
let session: Awaited<ReturnType<typeof createWebavPreview>> | null = null
let projectSeek: ((time: number) => Promise<void>) | null = null

function release() {
  controller?.abort()
  controller = null
  session?.destroy()
  session = null
  projectSeek = null
  ready.value = false
  playing.value = false
}
async function prepare() {
  if (preparing.value) return
  release()
  preparing.value = true
  error.value = ''
  time.value = 0
  controller = new AbortController()
  const signal = controller.signal, started = performance.now()
  try {
    async function read(file: File | null, path: string) {
      if (file) return file
      const response = await fetch(path, { signal })
      if (!response.ok) throw new Error(`示例读取失败：${response.status}`)
      return response.blob()
    }
    const onTime = (value: number) => { time.value = value }
    const onPaused = () => { playing.value = false }
    projectInfo.value = ''
    projectPlan.value = null
    if (sourceMode.value === 'project') {
      if (!projectId.value.trim()) throw new Error('请填写已保存工程的ID')
      // 只读打开时的已保存版本，不保存、不读取另一个标签尚未保存的草稿。
      const project = await getEditorProject(projectId.value.trim(), signal)
      signal.throwIfAborted()
      const preview = await createProjectPreview(host.value!, project.snapshot, signal, onTime, onPaused, {
        onError: reason => { error.value = reason instanceof Error ? reason.message : '预览失败'; release() },
      })
      session = preview
      projectSeek = preview.seek
      projectPlan.value = preview.plan
      duration.value = preview.plan.duration
      projectInfo.value = `${project.name} · 已保存版本 v${project.version}`
    } else {
      const videos = await Promise.all([read(videoA.value, '/mock/demo-video.mp4'), read(videoB.value, '/mock/demo916-video.mp4')])
      session = await createWebavPreview(host.value!, { videos: [videos[0]!, videos[1]!], music: music.value, text: text.value, reader: reader.value },
        signal, onTime, onPaused)
      duration.value = PREVIEW_DURATION
    }
    preparedMs.value = Math.round(performance.now() - started)
    ready.value = true
  } catch (reason) {
    if (!signal.aborted) error.value = reason instanceof Error ? reason.message : '预览准备失败'
  } finally { preparing.value = false }
}
async function toggle() {
  if (playing.value) { session!.canvas.pause(); playing.value = false; return }
  const start = time.value >= duration.value - .04 ? 0 : time.value
  if (projectSeek && start !== time.value) await seek(start)
  if (!session) return
  session!.canvas.play({ start: Math.round(start * 1e6), end: Math.round(duration.value * 1e6) })
  playing.value = true
}
async function seek(value: number) {
  if (!session || seeking.value) return
  playing.value = false
  seeking.value = true
  try {
    if (projectSeek) await projectSeek(value)
    else await session.canvas.previewFrame(Math.round(value * 1e6))
  }
  catch (reason) { error.value = reason instanceof Error ? reason.message : '定位失败' }
  finally { seeking.value = false }
}
onBeforeUnmount(release)
</script>

<template>
  <main class="preview-lab">
    <header><RouterLink to="/editor">← 返回编辑器</RouterLink><span>仅开发环境 · 工程只读 / 不上传 / 不调用模型</span></header>
    <h1>WebAV 实时预览验证</h1>
    <p class="intro">样例用于读取方案对照；已保存工程使用与正式编辑器相同的WebAV预览。AVCanvas负责备帧、绘制和音频调度。</p>
    <div class="lab-grid">
      <section class="settings">
        <h2>实验素材</h2>
        <fieldset :disabled="preparing || ready">
          <label>预览来源<select v-model="sourceMode" class="source-mode" @change="time = 0; duration = sourceMode === 'sample' ? PREVIEW_DURATION : 0; projectInfo = ''; projectPlan = null; error = ''"><option value="sample">固定样例 A → B → A</option><option value="project">已保存的真实工程（只读）</option></select></label>
          <template v-if="sourceMode === 'project'">
            <label>工程 ID<input v-model="projectId" class="project-id" placeholder="编辑器地址 /projects/这里的ID/editor"></label>
            <p class="hint">先在编辑器保存，再复制地址中的工程ID。点击准备才读取工程和实际素材，不自动播放；未保存草稿不会带入。真实工程固定使用连续取帧，不走有偏移的MP4Clip对照。</p>
          </template>
          <template v-else>
            <label>素材读取对照<select v-model="reader" class="reader"><option value="streaming">Mediabunny连续取帧 + WebAV调度（默认）</option><option value="webav">WebAV原生MP4Clip（时间偏移对照）</option><option value="mediabunny">原逐次取帧（重复解码对照）</option></select></label>
            <label>视频 A（默认横屏）<input type="file" accept="video/mp4" @change="videoA = ($event.target as HTMLInputElement).files?.[0] ?? null"></label>
            <label>视频 B（默认竖屏）<input type="file" accept="video/mp4" @change="videoB = ($event.target as HTMLInputElement).files?.[0] ?? null"></label>
            <label>音乐（默认低音量测试音）<input type="file" accept="audio/wav,audio/mpeg" @change="music = ($event.target as HTMLInputElement).files?.[0] ?? null"></label>
            <label>字幕<textarea v-model="text" rows="2" maxlength="80"></textarea></label>
          </template>
        </fieldset>
        <p v-if="sourceMode === 'sample'" class="hint">短MP4，每文件≤20MB/15秒。A须覆盖4.4秒，B覆盖2.6秒，音乐覆盖5秒。</p>
        <p v-else class="hint">沿工程模型支持200视频/100音频片段；单源MP4/WebM≤1小时/100MB/4096边长，音乐≤20MB。文件缓存150MB、PCM缓存32MB，非整页内存上限。仅准备当前位置和后续少量片段，音乐按5秒窗口读取；保留裁剪、音量、空白和尾部。</p>
        <p class="hint">准备阶段会读取素材；切换期间不插入加载提示。释放后才能更换来源或重新读取工程。</p>
        <p v-if="projectInfo" class="project-info">{{ projectInfo }}</p>
        <table><thead><tr><th>素材</th><th>源时间</th><th>成片时间</th></tr></thead><tbody>
          <tr v-for="segment in segments" :key="segment.offset"><td>{{ segment.label }}</td><td>{{ segment.start.toFixed(2) }}～{{ segment.end.toFixed(2) }}秒</td><td>{{ segment.offset.toFixed(2) }}～{{ (segment.offset + segment.end - segment.start).toFixed(2) }}秒</td></tr>
        </tbody></table>
        <p v-if="sourceMode === 'sample'" class="hint">字幕：1～5秒；音乐：0.5～5.5秒；各段原声50%。所有视频等比显示，不拉伸。</p>
        <p v-else-if="projectPlan" class="hint">视频{{ projectPlan.videos.length }}段 · 字幕{{ projectPlan.subtitles.length }}条 · 音频{{ projectPlan.audio.length }}段。固定16:9舞台、视频等比显示；Canvas字幕与编辑器DOM不保证像素级相同。</p>
        <button class="prepare" :disabled="preparing || ready" @click="prepare">{{ preparing ? '准备素材…' : '准备预览' }}</button>
        <button v-if="preparing || ready" class="release" @click="release">取消 / 释放</button>
        <p v-if="ready" class="hint">本次准备：{{ preparedMs }}ms（包含文件读取，不代表切点等待）</p>
        <p class="warning">本页保留方案对照，不代表逐帧或逐采样精确。控制按钮和进度条属于实验，不引入WebAV的时间线。</p>
      </section>
      <section class="preview">
        <div ref="host" class="canvas-host"></div>
        <div class="transport">
          <button class="play" :disabled="!ready || seeking" @click="toggle">{{ playing ? '暂停' : '播放' }}</button>
          <span class="clock">{{ time.toFixed(2) }} / {{ duration.toFixed(2) }} 秒</span>
          <button :disabled="!ready || seeking" @click="seek(0)">回到起点</button>
          <button v-if="sourceMode === 'sample'" :disabled="!ready || seeking" @click="seek(1.8)">定位切点前</button>
          <button v-if="sourceMode === 'sample'" :disabled="!ready || seeking" @click="seek(3)">定位 B 中间</button>
          <button v-for="segment in sourceMode === 'project' ? segments : []" :key="segment.offset" :disabled="!ready || seeking" @click="seek(segment.offset)">到{{ segment.label }}</button>
        </div>
        <input class="seek" type="range" min="0" :max="Math.max(0, duration - .04)" step="0.01" :value="time" :disabled="!ready || seeking" @change="seek(Number(($event.target as HTMLInputElement).value))">
        <p v-if="error" class="error">{{ error }}</p>
      </section>
    </div>
  </main>
</template>

<style scoped>
.preview-lab { max-width: 1320px; margin: auto; padding: 24px; color: #263b4d; font-family: system-ui, sans-serif; }
header, .transport { display: flex; align-items: center; gap: 14px; }
header { justify-content: space-between; color: #78909f; font-size: 12px; }
a { color: #078da8; text-decoration: none; }
h1 { margin: 24px 0 10px; font-size: 25px; } h2 { margin: 0 0 20px; font-size: 16px; }
.intro, .hint, .warning { font-size: 12px; line-height: 1.8; color: #718495; }
.lab-grid { display: grid; grid-template-columns: 350px minmax(0, 1fr); gap: 20px; margin-top: 20px; }
section { background: #fff; padding: 20px; border: 1px solid #e0e9ef; border-radius: 12px; }
fieldset { border: 0; margin: 0; padding: 0; } label { display: block; margin-bottom: 14px; font-size: 13px; }
input, textarea, select { display: block; margin-top: 8px; width: 100%; box-sizing: border-box; font: inherit; }
textarea { padding: 8px; border: 1px solid #cfdee6; border-radius: 6px; }
table { border-collapse: collapse; width: 100%; margin-bottom: 14px; font-size: 12px; } th, td { text-align: left; padding: 8px 4px; border-bottom: 1px solid #e8eff3; }
button { padding: 8px 12px; border: 1px solid #b8e3ec; border-radius: 6px; color: #067f99; background: #e9f8fc; cursor: pointer; } button:disabled { opacity: .5; cursor: default; }
.release { margin-left: 8px; } .canvas-host { width: 100%; aspect-ratio: 16/9; background: #080c12; overflow: hidden; }
.transport { flex-wrap: wrap; margin-top: 18px; } .clock { min-width: 95px; font-variant-numeric: tabular-nums; font-size: 13px; }
.seek { accent-color: #0ca5bd; margin-top: 18px; } .error { color: #bb3535; font-size: 13px; white-space: pre-wrap; }
.warning { color: #946322; padding-top: 10px; border-top: 1px solid #edf0f3; }
.project-info { color: #078da8; font-size: 13px; } .project-id { padding: 8px; border: 1px solid #cfdee6; border-radius: 6px; }
@media (max-width: 1050px) { .lab-grid { grid-template-columns: 1fr; } }
</style>

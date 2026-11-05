<script setup lang="ts">
import type { AudioClip, ProjectAsset, Subtitle } from '@/shared/api/editorProjects'
import EditorIcon from './EditorIcon.vue'

// 都是展示输入；正式工程、拖拽草稿、校验和撤销仍由EditorPage管理。
defineProps<{
  previewAsset: ProjectAsset | null
  selectedAudio: AudioClip | null
  displayedAudio: AudioClip | null
  displayedSubtitle: Subtitle | null
  video: {
    name: string; index: number; duration: number; range: { start: number; end: number }
    keptDuration: number; volume: number; ready: boolean; transitioning: boolean; hasError: boolean; aspectRatio: number
  } | null
  interacting: boolean
  loading: boolean
  audioError: string
  subtitleError: string
  assetCount: number
  clipCount: number
}>()

// 同步转发原DOM事件，父级仍能读取currentTarget并在校验失败后恢复控件。
defineEmits<{
  'audio-volume': [event: Event]
  'audio-range': [event: Event, field: 'start' | 'sourceStart' | 'sourceEnd']
  'delete-audio': []
  'subtitle-change': [event: Event, field: 'text' | 'start' | 'end' | 'fontSize' | 'color']
  'video-range': [event: Event, edge: 'start' | 'end']
  'reset-video': []
  'video-volume': [event: Event]
  'set-video-volume': [volume: number]
}>()
</script>

<template>
<aside class="inspector-panel">
  <div class="inspector-heading">
    <strong>{{ previewAsset ? '素材信息' : selectedAudio ? '音频属性' : displayedSubtitle ? '字幕属性' : video ? '视频属性' : '项目属性' }}</strong
    ><span>{{
      previewAsset ? '原始文件' : selectedAudio ? '当前音频片段' : displayedSubtitle ? '当前选中字幕' : video ? '当前选中片段' : '未选中片段'
    }}</span>
  </div>
  <div v-if="previewAsset" class="inspector-content">
    <div class="inspector-object">
      <span class="inspector-object-icon"><EditorIcon name="film" /></span>
      <div>
        <strong>{{ previewAsset.name }}</strong
        ><span>视频素材</span>
      </div>
    </div>
    <div class="inspector-stat">
      <span>原始时长</span><b>{{ previewAsset.duration === null ? '—' : previewAsset.duration.toFixed(2) + ' 秒' }}</b>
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
        :value="Math.round(selectedAudio.volume * 100)" :disabled="interacting"
        @change="$emit('audio-volume', $event)" /><span>%</span></div></label>
    </section>
    <section v-if="displayedAudio" class="inspector-section">
      <h4>位置与保留范围 <span>失焦后提交，可撤销</span></h4>
      <label>成片位置<div><input class="audio-start" type="number" min="0" max="720000" step="0.1"
        :value="displayedAudio.start.toFixed(2)" :disabled="interacting" @change="$emit('audio-range', $event, 'start')" /><span>秒</span></div></label>
      <label>素材入点<div><input class="audio-source-start" type="number" min="0" :max="selectedAudio.duration" step="0.1"
        :value="displayedAudio.sourceStart.toFixed(2)" :disabled="interacting" @change="$emit('audio-range', $event, 'sourceStart')" /><span>秒</span></div></label>
      <label>素材出点<div><input class="audio-source-end" type="number" min="0" :max="selectedAudio.duration" step="0.1"
        :value="displayedAudio.sourceEnd.toFixed(2)" :disabled="interacting" @change="$emit('audio-range', $event, 'sourceEnd')" /><span>秒</span></div></label>
    </section>
    <div class="inspector-stat"><span>音乐时长</span><b>{{ selectedAudio.duration.toFixed(2) }} 秒</b></div>
    <div v-if="displayedAudio" class="inspector-stat"><span>保留时长</span><b>{{ (displayedAudio.sourceEnd - displayedAudio.sourceStart).toFixed(2) }} 秒</b></div>
    <p v-if="audioError" class="trim-error">{{ audioError }}</p>
    <p class="inspector-note">工具栏按播放头分割。拖动主体移动、两侧裁剪，不能跨过相邻音频。删除仅移除本段、保留空白；原始文件不变。</p>
    <button type="button" class="delete-audio" :disabled="interacting" @click="$emit('delete-audio')">删除音频片段</button>
  </div>
  <div v-else-if="displayedSubtitle" class="inspector-content subtitle-inspector">
    <div class="inspector-object">
      <span class="inspector-object-icon"><EditorIcon name="text" /></span>
      <div><strong>文字字幕</strong><span>独立字幕轨 · 成片时间</span></div>
    </div>
    <section class="inspector-section">
      <h4>字幕内容 <span>失焦后提交，可撤销</span></h4>
      <textarea class="subtitle-content" :value="displayedSubtitle.text" maxlength="200"
        :disabled="interacting" @change="$emit('subtitle-change', $event, 'text')"></textarea>
      <label>开始<div><input class="subtitle-start" type="number" min="0" max="720000" step="0.1"
        :value="displayedSubtitle.start.toFixed(2)" :disabled="interacting"
        @change="$emit('subtitle-change', $event, 'start')" /><span>秒</span></div></label>
      <label>结束<div><input class="subtitle-end" type="number" min="0" max="720000" step="0.1"
        :value="displayedSubtitle.end.toFixed(2)" :disabled="interacting"
        @change="$emit('subtitle-change', $event, 'end')" /><span>秒</span></div></label>
    </section>
    <section class="inspector-section">
      <h4>文字样式 <span>720高画面基准字号</span></h4>
      <label>字号<div><input class="subtitle-size" type="number" min="12" max="72" step="1"
        :value="displayedSubtitle.fontSize" :disabled="interacting"
        @change="$emit('subtitle-change', $event, 'fontSize')" /></div></label>
      <label>颜色<div><input class="subtitle-color" type="color" :value="displayedSubtitle.color"
        :disabled="interacting" @change="$emit('subtitle-change', $event, 'color')" /></div></label>
    </section>
    <p v-if="subtitleError" class="trim-error">{{ subtitleError }}</p>
    <p class="inspector-note">字幕固定在成片时间，不随视频重排自动移动；当前仅预览，不烧录进原文件。</p>
  </div>
  <div v-else-if="video" class="inspector-content">
    <div class="inspector-object">
      <span class="inspector-object-icon"><EditorIcon name="film" /></span>
      <div>
        <strong>{{ video.name }}</strong
        ><span>视频 · 片段 {{ video.index }}</span>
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
            :max="video.duration"
            step="0.1"
            :value="video.range.start.toFixed(2)"
            :disabled="!video.ready || interacting"
            @change="$emit('video-range', $event, 'start')"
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
            :max="video.duration"
            step="0.1"
            :value="video.range.end.toFixed(2)"
            :disabled="!video.ready || interacting"
            @change="$emit('video-range', $event, 'end')"
          /><span>秒</span>
        </div></label
      >
      <div class="inspector-stat">
        <span>片段时长</span><b>{{ video.keptDuration.toFixed(2) }} s</b>
      </div>
      <button
        type="button"
        class="inspector-reset"
        :disabled="!video.ready || interacting"
        @click="$emit('reset-video')"
      >
        <EditorIcon name="reset" />恢复完整素材范围
      </button>
    </section>
    <section class="inspector-section">
      <h4>原声音量 <span>仅当前视频片段</span></h4>
      <label>音量<div><input class="video-volume" type="number" min="0" max="100" step="1"
        :value="Math.round(video.volume * 100)" :disabled="loading || interacting"
        @change="$emit('video-volume', $event)" /><span>%</span></div></label>
      <button type="button" class="inspector-reset video-mute" :disabled="loading || interacting"
        @click="$emit('set-video-volume', video.volume === 0 ? 1 : 0)">
        {{ video.volume === 0 ? '恢复原声100%' : '静音原声' }}
      </button>
      <p class="inspector-note">只改变当前片段原声，不影响背景音乐或原素材。提交后暂停预览，可撤销；预览和导出使用相同设置。</p>
    </section>
    <section v-if="video.ready || video.transitioning" class="inspector-section">
      <h4>素材信息</h4>
      <div class="inspector-stat">
        <span>原始时长</span><b>{{ video.duration.toFixed(2) }} s</b>
      </div>
      <div class="inspector-stat">
        <span>画面比例</span><b>{{ video.ready ? video.aspectRatio.toFixed(2) + ' : 1' : '—' }}</b>
      </div>
      <div class="inspector-stat"><span>编辑方式</span><b>非破坏性裁剪</b></div>
    </section>
    <p v-else class="inspector-note">
      {{ video.hasError ? '素材读取失败，请检查文件。' : '正在读取所选素材信息…' }}
    </p>
    <p class="inspector-note">
      修改范围会同步更新预览和时间线，可通过撤销恢复。原素材文件不变。
    </p>
  </div>
  <div v-else class="inspector-empty">
    <EditorIcon name="film" /><strong>选择一个片段</strong>
    <p>在时间线上选中视频后，<br />在这里查看并调整它的属性。</p>
    <span
      >{{ assetCount }} 份素材 · {{ clipCount }} 个片段</span
    >
  </div>
</aside>
</template>

<style scoped>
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
.trim-error {
  color: #ca5961;
  font-size: 11px;
  line-height: 1.7;
  margin: 0;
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

.delete-audio { margin-top: 12px; padding: 7px 12px; border: 1px solid #ecd6d2; border-radius: 5px; color: #b46a59; background: #fff9f7; font-size: 12px; }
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


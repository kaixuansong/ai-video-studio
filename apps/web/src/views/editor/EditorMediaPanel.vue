<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { reactive } from 'vue'
import type { ProjectAsset, AudioClip } from '@/shared/api/editorProjects'
import EditorIcon from './EditorIcon.vue'
import AssetThumbnail from './AssetThumbnail.vue'
import { retryAssetThumbnails } from './timelineThumbnails'

const thumbnailFailures = reactive(new Set<string>())
function setThumbnailFailure(assetId: string, failed: boolean) {
  if (failed) thumbnailFailures.add(assetId)
  else thumbnailFailures.delete(assetId)
}

// 只消费展示数据，不复制工程、不发请求。操作许可由父页面统一派生。
defineProps<{
  assets: ProjectAsset[]
  audioClips: AudioClip[]
  projects: { id: string; name: string }[]
  assetLoadState: Record<string, 'loading' | 'ready' | 'error'>
  currentAssetId: string
  selectedAudioId: string | null
  currentProjectId: string | null
  projectListError: string
  uploading: boolean
  silentLoading?: boolean // 自动切段只保留状态位置，不插入“读取中”提示。
  controls: {
    uploadVideo: boolean
    chooseAsset: boolean
    previewAsset: boolean
    addAsset: boolean
    removeAsset: boolean
    deleteProject: boolean
    uploadAudio: boolean
    selectAudio: boolean
  }
}>()

// 文件选择事件同步交回父级，原上传入口仍能读取/清空currentTarget。
const emit = defineEmits<{
  'upload-video': [event: Event]
  'upload-audio': [event: Event]
  'choose-asset': []
  'preview-asset': [asset: ProjectAsset]
  'add-asset': [assetId: string]
  'remove-asset': [assetId: string]
  'delete-project': [projectId: string]
  'select-audio': [clipId: string]
}>()
</script>

<template>
  <section class="media-library">
    <div class="library-heading">
      <strong>我的素材</strong><span>{{ assets.length }} / 10</span>
    </div>
    <label class="upload-video" :class="{ 'is-disabled': !controls.uploadVideo }">
      <EditorIcon name="plus" />{{ uploading ? '正在上传并读取素材…' : '导入视频' }}
      <input
        type="file"
        accept="video/mp4,video/webm,.mp4,.webm"
        :disabled="!controls.uploadVideo"
        @change="emit('upload-video', $event)"
      />
    </label>
    <button
      type="button"
      class="choose-library-video"
      title="复用已有视频，当前项目最多10份视频素材"
      :disabled="!controls.chooseAsset"
      @click="emit('choose-asset')"
    >
      <EditorIcon name="film" />从资产库选择
    </button>
    <p class="library-hint">MP4 / WebM · 单个文件不超过 100 MB</p>
    <ul class="project-assets">
      <li
        v-for="asset in assets"
        :key="asset.id"
        class="project-asset"
        :class="{ 'is-current': asset.id === currentAssetId }"
      >
        <div class="asset-cover">
          <button
            type="button"
            class="asset-preview-button"
            :title="`预览素材：${asset.name}`"
            :disabled="!controls.previewAsset"
            @click="emit('preview-asset', asset)"
          >
            <AssetThumbnail :asset-id="asset.id" @failure="setThumbnailFailure(asset.id, $event)" />
            <span class="asset-type">视频</span>
            <span class="asset-duration">{{ asset.duration?.toFixed(2) ?? '—' }}s</span>
          </button>
          <button
            type="button"
            class="asset-add"
            title="加入时间线"
            :disabled="!controls.addAsset"
            @click="emit('add-asset', asset.id)"
          >
            <EditorIcon name="plus" /><span class="tool-caption">加入时间线</span>
          </button>
          <button v-if="thumbnailFailures.has(asset.id)" type="button" class="asset-thumbnail-retry"
            title="重试该素材的封面及时间线缩略图" @click="retryAssetThumbnails(asset.id)">重试封面</button>
        </div>
        <button
          type="button"
          class="asset-name"
          :title="asset.name"
          :disabled="!controls.previewAsset"
          @click="emit('preview-asset', asset)"
        >
          {{ asset.name }}
        </button>
        <span class="asset-state" :class="assetLoadState[asset.id]"
          ><i></i
          >{{
            assetLoadState[asset.id] === 'loading'
            ? silentLoading ? '' : '读取中'
              : assetLoadState[asset.id] === 'error'
                ? '读取失败'
                : assetLoadState[asset.id] === 'ready'
                  ? '已就绪'
                  : '待验证'
          }}
          <button type="button" class="asset-remove" title="从项目移除素材"
            :aria-label="`从项目移除素材：${asset.name}`" :disabled="!controls.removeAsset"
            @click="emit('remove-asset', asset.id)">
            <EditorIcon name="trash" />
          </button>
        </span>
      </li>
    </ul>
    <div v-if="!assets.length" class="library-empty">
      <span><EditorIcon name="film" /></span><strong>从一份素材开始</strong>
      <p>导入视频后，点击素材上的「＋」加入时间线</p>
    </div>
    <section class="music-library">
      <div class="library-heading"><strong>背景音乐</strong><span>一首音乐 · 可分割</span></div>
      <label class="upload-video upload-audio" :class="{ 'is-disabled': !controls.uploadAudio }">
        <EditorIcon name="music" />{{ audioClips.length ? '已有背景音乐' : '导入音乐' }}
        <input
          type="file"
          accept="audio/mpeg,audio/wav,.mp3,.wav"
          :disabled="!controls.uploadAudio"
          @change="emit('upload-audio', $event)"
        />
      </label>
      <p class="library-hint">MP3 / WAV · 最多20 MB、1小时；先导入视频</p>
      <button
        v-for="(audio, index) in audioClips"
        :key="audio.id"
        type="button"
        class="audio-list-item"
        :class="{ 'is-selected': audio.id === selectedAudioId }"
        :disabled="!controls.selectAudio"
        @click="emit('select-audio', audio.id)"
      >
        <EditorIcon name="music" /><span>{{ audio.name }} · 片段{{ index + 1 }}</span>
      </button>
    </section>
    <section v-if="projects.length || projectListError" class="saved-projects">
      <h4>继续编辑</h4>
      <p v-if="projectListError" class="trim-error">{{ projectListError }}</p>
      <div v-for="project in projects" :key="project.id" class="project-row">
        <RouterLink
        :to="`/projects/${encodeURIComponent(project.id)}/editor`"
        :title="project.name"
        :class="{ 'is-current': project.id === currentProjectId }"
        ><EditorIcon name="film" /><span>{{ project.name }}</span
        ><small v-if="project.id === currentProjectId">当前</small><EditorIcon name="chevron"
      /></RouterLink>
        <button type="button" class="asset-remove" title="删除项目" :aria-label="`删除项目：${project.name}`"
          :disabled="!controls.deleteProject" @click="emit('delete-project', project.id)">
          <EditorIcon name="trash" />
        </button>
      </div>
    </section>
  </section>
</template>

<style scoped>
button,
input {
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
.upload-video:focus-within {
  outline: 2px solid #40bad2;
  outline-offset: 3px;
}
.trim-error {
  color: #ca5961;
  font-size: 11px;
  line-height: 1.7;
  margin: 0;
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
.choose-library-video {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  height: 34px;
  margin-top: 8px;
  border: 1px solid #dce8ee;
  border-radius: 6px;
  background: #fff;
  color: #608096;
  font-size: 11px;
}
.choose-library-video:hover:not(:disabled) {
  border-color: #98d5e4;
  color: #188aa5;
  background: #f5fbfd;
}
.choose-library-video:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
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
.asset-thumbnail-retry {
  position: absolute;
  left: 5px;
  bottom: 5px;
  padding: 3px 5px;
  border: 1px solid #b9dce5;
  border-radius: 4px;
  background: #f4fbfd;
  color: #247c91;
  font-size: 10px;
  cursor: pointer;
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
  min-height: 12px;
  display: flex;
  align-items: center;
  gap: 4px;
  color: #96a0ab;
  font-size: 10px;
  margin: 5px 2px 0;
}
.asset-remove {
  display: grid;
  place-items: center;
  margin-left: auto;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  color: #687f91;
  background: transparent;
}
.asset-remove .editor-icon {
  width: 15px;
  height: 15px;
}
.asset-remove:enabled:is(:hover, :focus-visible) {
  color: #bb3545;
  background: #fff0f1;
}
.asset-state i {
  display: inline-block;
  border-radius: 50%;
  flex-shrink: 0;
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
.project-row { display: flex; gap: 4px; align-items: center; }
.saved-projects a {
  min-width: 0;
  flex: 1;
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
.saved-projects a.is-current {
  border-color: #bde5ef;
  background: #f1fbfd;
  color: #168da7;
}
.saved-projects a small {
  flex-shrink: 0;
  font-size: 10px;
  color: #168da7;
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

.music-library {
  margin-top: 20px;
  border-top: 1px solid #e8edf2;
  padding-top: 14px;
}
.audio-list-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 10px;
  border: 1px solid #cfe6dd;
  border-radius: 6px;
  background: #f4fbf7;
  color: #39816a;
  text-align: left;
}
.audio-list-item span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.audio-list-item.is-selected {
  border-color: #55a78c;
}
</style>

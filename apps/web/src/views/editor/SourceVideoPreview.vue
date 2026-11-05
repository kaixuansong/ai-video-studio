<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { getAssetFileUrl } from '@/shared/api/assets'
import { releaseMedia } from '@/shared/media/releaseMedia'
import PreviewViewport from './PreviewViewport.vue'

defineProps<{ assetId: string }>()
const ratio = ref(16 / 9)
const duration = ref(0)
const currentTime = ref(0)
const failed = ref(false)
const videoElement = ref<HTMLVideoElement | null>(null)
// 返回时间线或切换素材时，停止这份原素材，不让它在隐藏后继续播放声音。
onBeforeUnmount(() => {
  if (videoElement.value) releaseMedia(videoElement.value)
})

function fail(event: Event) {
  releaseMedia(event.currentTarget as HTMLVideoElement)
  failed.value = true
}

function readMetadata(event: Event) {
  const video = event.currentTarget as HTMLVideoElement
  ratio.value = video.videoWidth / video.videoHeight
  duration.value = video.duration
}
</script>

<template>
  <!-- 独立播放原素材，不把播放事件传给时间线，也不修改任何片段。 -->
  <div class="source-preview">
    <p v-if="failed" class="source-preview-error">素材预览失败：读取或解码异常，请返回后重新选择素材</p>
    <PreviewViewport v-else :ratio="ratio">
      <video
        ref="videoElement"
        class="source-preview-video"
        :src="getAssetFileUrl(assetId)"
        controls
        preload="metadata"
        @loadedmetadata="readMetadata"
        @timeupdate="currentTime = ($event.currentTarget as HTMLVideoElement).currentTime"
        @error="fail"
      ></video>
    </PreviewViewport>
    <p class="source-preview-time">
      原素材：{{ currentTime.toFixed(1) }} / {{ duration.toFixed(1) }} 秒 · 不联动时间线
    </p>
  </div>
</template>

<style scoped>
.source-preview {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  width: 100%;
  padding: 10px 12px 6px;
  gap: 8px;
  align-items: center;
}
.source-preview-video {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
  border-radius: 2px;
}
.source-preview-time {
  flex-shrink: 0;
  margin: 0;
  color: #8091a3;
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.source-preview-error {
  margin: auto;
  color: #ca5961;
  font-size: 12px;
}
</style>

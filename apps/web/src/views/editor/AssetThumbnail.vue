<script setup lang="ts">
import { ref, watch } from 'vue'
import { readAssetThumbnail } from './timelineThumbnails'
import EditorIcon from './EditorIcon.vue'

const props = defineProps<{ assetId: string }>()
const src = ref('')
const error = ref('')
// 取完一帧就释放reader，页面仅保留小图片。失败只影响封面，不影响原生视频播放。
watch(() => props.assetId, async (assetId, _, onCleanup) => {
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  src.value = ''
  error.value = ''
  try {
    const image = await readAssetThumbnail(assetId, controller.signal)
    if (!controller.signal.aborted) src.value = image
  } catch {
    if (!controller.signal.aborted) error.value = '封面暂不可用，可点击预览原视频'
  }
}, { immediate: true })
</script>

<template>
  <div class="asset-thumbnail" :title="error || undefined">
    <EditorIcon name="film" />
    <img v-if="src" :src="src" alt="视频封面" draggable="false"
      @error="src = ''; error = '封面暂不可用，可点击预览原视频'" />
  </div>
</template>

<style scoped>
.asset-thumbnail {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 10;
  display: grid;
  place-items: center;
  overflow: hidden;
  background: linear-gradient(145deg, #e5edf3, #cddde7);
  color: #8296a8;
}
.asset-thumbnail > .editor-icon {
  width: 30px;
  height: 30px;
}
.asset-thumbnail img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  pointer-events: none;
}
</style>

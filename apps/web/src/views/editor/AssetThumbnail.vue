<script setup lang="ts">
import { ref, watch } from 'vue'
import { getThumbnailRetryVersion, readAssetThumbnail } from './timelineThumbnails'
import EditorIcon from './EditorIcon.vue'

const props = defineProps<{ assetId: string }>()
const emit = defineEmits<{ failure: [failed: boolean] }>()
const src = ref('')
const error = ref('')

function showError(reason: unknown) {
  src.value = ''
  error.value = `封面暂不可用：${reason instanceof Error ? reason.message : String(reason)}；可点击预览原视频`
  console.warn('素材封面生成失败', { assetId: props.assetId }, reason)
  emit('failure', true)
}
// 取完一帧就释放reader，页面仅保留小图片。失败只影响封面，不影响原生视频播放。
watch(() => [props.assetId, getThumbnailRetryVersion(props.assetId)] as const, async ([assetId], _, onCleanup) => {
  const controller = new AbortController()
  onCleanup(() => controller.abort())
  src.value = ''
  error.value = ''
  emit('failure', false)
  try {
    const image = await readAssetThumbnail(assetId, controller.signal)
    if (!controller.signal.aborted) src.value = image
  } catch (reason) {
    if (!controller.signal.aborted) showError(reason)
  }
}, { immediate: true })
</script>

<template>
  <div class="asset-thumbnail" :title="error || undefined">
    <EditorIcon name="film" />
    <img v-if="src" :src="src" alt="视频封面" draggable="false"
      @error="showError(new Error('封面图片无法显示'))" />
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

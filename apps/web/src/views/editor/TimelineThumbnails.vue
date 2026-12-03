<script setup lang="ts">
import { ref, watch } from 'vue'
import { getThumbnailRetryVersion, readTimelineThumbnails, retryAssetThumbnails } from './timelineThumbnails'

const props = defineProps<{ assetId: string; sourceStart: number; sourceEnd: number }>()
const images = ref<string[]>([])
const error = ref('')

// 只观察正式源范围。选择、播放头、缩放和裁剪草稿不会触发重新解码。
watch(() => [props.assetId, props.sourceStart, props.sourceEnd, getThumbnailRetryVersion(props.assetId)] as const, async ([assetId, start, end], _, onCleanup) => {
  const controller = new AbortController()
  onCleanup(() => controller.abort()) // 切换范围、删除片段或离页时取消旧任务。
  images.value = []
  error.value = ''
  try {
    const result = await readTimelineThumbnails(assetId, start, end, controller.signal)
    // 等待期间可能已变成另一个片段范围；旧图不能覆盖新图。
    if (!controller.signal.aborted) images.value = result
  } catch (reason) {
    if (!controller.signal.aborted) {
      error.value = `缩略图暂不可用：${reason instanceof Error ? reason.message : String(reason)}`
      console.warn('时间线缩略图生成失败', { assetId, sourceStart: start, sourceEnd: end }, reason)
    }
  }
}, { immediate: true })
</script>

<template>
  <div class="timeline-thumbnails" :title="error || undefined">
    <div v-for="(src, index) in images" :key="index" class="thumbnail-cell"
      :style="{ backgroundImage: `url(${src})` }" />
    <button v-if="error" type="button" class="thumbnail-status thumbnail-retry"
      @pointerdown.stop @click.stop="retryAssetThumbnails(assetId)">重试缩略图</button>
  </div>
</template>

<style scoped>
.timeline-thumbnails {
  position: absolute;
  inset: 2px;
  display: flex;
  overflow: hidden;
  border-radius: 3px;
  pointer-events: none; /* 图片不抢占原片段的选择、排序和裁剪手柄。 */
}
.thumbnail-cell {
  flex: 1;
  min-width: 0;
  height: 100%;
  /* 每格仍代表一个时段。图像只随轨道高度等比缩放，时间线变宽时在格内平铺，不横向撑图。 */
  background-size: auto 100%;
  background-repeat: repeat-x;
  background-position: left center;
}
.thumbnail-status { align-self: flex-end; margin: 3px 6px; font-size: 10px; white-space: nowrap; }
.thumbnail-retry {
  pointer-events: auto;
  padding: 3px 6px;
  border: 1px solid #b9dce5;
  border-radius: 4px;
  color: #247c91;
  background: #f4fbfd;
  cursor: pointer;
}
</style>

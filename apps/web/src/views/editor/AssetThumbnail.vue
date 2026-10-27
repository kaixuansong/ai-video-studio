<script setup lang="ts">
import { ref } from 'vue'
import { getAssetFileUrl } from '@/shared/api/assets'
import EditorIcon from './EditorIcon.vue'

defineProps<{ assetId: string }>()
const loaded = ref(false)
const failed = ref(false)
// 外层素材列表以asset.id为key，不同素材会新建组件，无需再watch并重置一遍。
// 素材卡片只展示浏览器读取的首帧，不播放，也不接入正式播放器的事件。
// 缩略图失败只回退到图标，不能把工程或当前视频标记成失败。
</script>

<template>
  <div class="asset-thumbnail">
    <EditorIcon name="film" />
    <video
      v-if="!failed"
      :src="getAssetFileUrl(assetId)"
      muted
      playsinline
      preload="metadata"
      :class="{ loaded }"
      @loadeddata="loaded = true"
      @error="failed = true"
    ></video>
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
.asset-thumbnail video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0;
  pointer-events: none;
}
.asset-thumbnail video.loaded {
  opacity: 1;
}
</style>

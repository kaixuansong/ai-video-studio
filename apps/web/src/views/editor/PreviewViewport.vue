<script setup lang="ts">
defineProps<{ ratio: number }>()
</script>

<template>
  <!-- CSS按容器宽高适配视频比例，不需要JS测量、监听或维护另一份尺寸状态。 -->
  <div class="preview-viewport" :style="{ '--video-ratio': ratio }">
    <div class="preview-frame"><slot /></div>
  </div>
</template>

<style scoped>
.preview-viewport {
  container-type: size;
  width: 100%;
  flex: 1;
  min-height: 0;
  display: grid;
  place-items: center;
}
.preview-frame {
  /* cqw/cqh分别是容器宽/高的1%，取能放进容器的最大等比尺寸。 */
  width: min(100cqw, calc(100cqh * var(--video-ratio)));
  aspect-ratio: var(--video-ratio);
  position: relative;
  flex-shrink: 0;
  background: #080c12;
  box-shadow: 0 3px 12px #26354716;
}
</style>

<script setup lang="ts">
import { computed } from 'vue'
import type { Subtitle } from '@/shared/api/editorProjects'

const props = defineProps<{ subtitles: Subtitle[]; time: number | null }>()
// 左闭右开：[start,end)。相邻两条字幕在切点不会同时出现。
// 只消费播放器映射出的成片时间，不另外跑定时器累加时间。
const visible = computed(() => {
  const time = props.time
  return time === null ? [] : props.subtitles.filter(t => t.start <= time && time < t.end)
})
</script>

<template>
  <!-- 在画面盒子内叠加，不挡住原生播放器控件；重叠字幕按工程顺序向上排列。 -->
  <div class="subtitle-overlay">
    <div class="subtitle-lines">
      <span v-for="subtitle in visible" :key="subtitle.id" class="subtitle-text"
        :style="{ '--subtitle-size': subtitle.fontSize, color: subtitle.color }"
      >{{ subtitle.text }}</span>
    </div>
  </div>
</template>

<style scoped>
.subtitle-overlay {
  position: absolute;
  inset: 0;
  container-type: size;
  pointer-events: none;
  overflow: hidden;
}
.subtitle-lines {
  position: absolute;
  left: 6%;
  right: 6%;
  bottom: 15%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
}
.subtitle-text {
  /* 字号以720高画面为基准，拖动面板时文字随画面等比缩放。 */
  font-size: calc(var(--subtitle-size) * 100cqh / 720);
  font-weight: 600;
  line-height: 1.4;
  text-align: center;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  text-shadow: 0 1px 3px #000, 0 0 2px #000;
}
</style>

<script setup lang="ts">
import type { ImageObservation } from '@/shared/api/imageObservation'
defineProps<{ observation: ImageObservation }>()
</script>

<template>
  <details class="image-observation">
    <summary>{{ observation.state === 'completed' ? '已读取参考图 · 规划依据' : observation.state === 'failed' ? '参考图读取失败' : '正在读取参考图' }}<span v-if="observation.reusedFromTurnId"> · 复用已有观察</span></summary>
    <p>{{ observation.content || observation.error || '正在等待实际图片观察结果……' }}</p>
    <small>这是对所选参考图的 AI 观察，可能有误；读取本身不会改图或生成视频。</small>
  </details>
</template>

<style scoped>
.image-observation { margin: 12px 0; padding: 12px; border-radius: 8px; background: #f4f8fb; color: #52667b; font-size: 12px; }
summary { cursor: pointer; color: #2199b6; }
p { white-space: pre-wrap; line-height: 1.8; }
small { color: #8a98a8; }
</style>

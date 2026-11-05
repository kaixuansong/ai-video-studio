<script setup lang="ts">
import type { VideoResultReview } from '@/shared/api/videoResultReview'
defineProps<{ review: VideoResultReview }>()
</script>

<template>
  <section class="video-result-review">
    <strong>{{ review.state === 'processing' ? '正在核对生成画面' : review.state === 'completed' ? '已读取实际视频 · 核对依据' : review.state === 'failed' ? '画面核对未完成' : '本次未核对画面' }}</strong>
    <p v-if="review.state === 'processing'">正在读取本次生成的视频，不会自动再次生成。</p>
    <details v-if="review.content"><summary>查看实际观察</summary><p>{{ review.content }}</p></details>
    <p v-if="review.error">{{ review.error }}</p>
    <p v-if="review.reason">{{ review.reason }}</p>
    <small>视频生成状态与画面核对独立。观察和符合性判断均可能有误，请结合视频确认；不会自动重新生成。</small>
  </section>
</template>

<style scoped>
.video-result-review { padding: 12px 14px; margin-top: 12px; border: 1px solid #dcebf1; border-radius: 8px; background: #f6fbfd; color: #37566b; }
strong { font-size: 12px; color: #188aa5; }
p { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px; line-height: 1.8; }
summary { margin-top: 9px; cursor: pointer; font-size: 12px; }
small { display: block; margin-top: 8px; font-size: 11px; color: #8193a1; line-height: 1.6; }
</style>

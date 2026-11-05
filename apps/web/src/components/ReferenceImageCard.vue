<script setup lang="ts">
import { getAssetFileUrl } from '@/shared/api/assets'
import type { ReferenceImage } from '@/shared/api/conversations'

defineProps<{
  imagePrompt: string
  sourceImageUrl?: string // 本轮固定的输入原图，与生成结果image.assetId分开显示。
  image: ReferenceImage | null
  busy: boolean
  canGenerate: boolean
  canGenerateVideo: boolean
  selected?: boolean // 是否正被输入框作为首帧使用，与本轮是否已生成视频无关。
  error?: string
}>()
defineEmits<{ generate: []; read: []; video: []; modify: []; selectImage: [] }>()
</script>

<template>
  <section class="reference-image-card">
    <header><strong>参考首帧</strong><span>{{ sourceImageUrl ? '基于原图修改 · 一次1张' : 'AI 生成 · 一次1张' }}</span></header>
    <div v-if="sourceImageUrl" class="reference-source">
      <img :src="sourceImageUrl" alt="本轮修改使用的原图" />
      <span>输入原图 · 修改后另存新图，不覆盖原图；未修改部分也可能有变化，请检查结果。</span>
    </div>
    <p class="reference-image-prompt">{{ imagePrompt }}</p>
    <img v-if="image?.status === 'succeeded' && image.assetId" :src="getAssetFileUrl(image.assetId)" alt="AI生成的视频参考首帧" />
    <p v-if="!image" class="reference-note">此处只准备画面方案；点击下方按钮才会调用生图模型，可能消耗额度，不会自动生成视频。</p>
    <p v-else-if="image.status === 'processing'" class="reference-note">已提交生图，等待结果。关闭页面后可从历史恢复，不会重新生成。</p>
    <p v-else-if="image.status === 'succeeded'" class="reference-note">参考图已保存。喜欢这张图不等于生成视频，点击“按此图生成视频”才会提交一个5秒视频并可能消耗额度。</p>
    <p v-else class="reference-error">{{ image.errorMessage }}。本轮不会再次发起生图；如需重新生成，请修改要求并发送新消息。</p>
    <p v-if="error" class="reference-error">{{ error }}</p>
    <div class="reference-actions">
      <!-- 旧轮次也能复用已保存图片；这里只选择，不提交任何生成请求。 -->
      <button v-if="image?.status === 'succeeded' && image.assetId" class="select-reference-button" :class="{ 'is-selected': selected }" :disabled="busy || selected" @click="$emit('selectImage')">{{ selected ? '当前输入使用此图' : '使用这张图' }}</button>
      <button v-if="!image && canGenerate && !error" :disabled="busy" @click="$emit('generate')">{{ sourceImageUrl ? '生成1张修改图' : '生成1张参考图' }} · 可能消耗额度</button>
      <button v-if="image?.status === 'processing' || image?.status === 'unconfirmed' || error" :disabled="busy" @click="$emit('read')">读取图片结果（不重新生成）</button>
      <button v-if="canGenerateVideo" :disabled="busy" @click="$emit('video')">按此图生成视频 · 5秒 · 可能消耗额度</button>
      <button :disabled="busy" @click="$emit('modify')">修改画面要求</button>
    </div>
  </section>
</template>

<style scoped>
.reference-image-card { margin-top: 20px; padding-top: 18px; border-top: 1px solid #e5edf3; }
header, .reference-actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
header { justify-content: space-between; }
header span, .reference-note { color: #7d8da0; font-size: 12px; }
.reference-image-prompt { white-space: pre-wrap; line-height: 1.8; font-size: 13px; }
img { display: block; max-width: 100%; max-height: 360px; border-radius: 10px; object-fit: contain; background: #f1f5f9; }
.reference-source { display: flex; align-items: center; gap: 12px; margin-top: 12px; color: #7d8da0; font-size: 12px; line-height: 1.8; }
.reference-source img { width: 88px; height: 66px; flex-shrink: 0; }
.reference-note { line-height: 1.8; }
.reference-error { color: #c45e52; font-size: 12px; line-height: 1.8; white-space: pre-wrap; overflow-wrap: anywhere; }
button { padding: 9px 12px; border: 1px solid #c8e5f0; border-radius: 8px; background: #f2fbff; color: #1583a6; cursor: pointer; }
button:disabled { opacity: .5; cursor: not-allowed; }
.select-reference-button.is-selected { opacity: 1; border-color: #9bd8ca; color: #277b67; background: #eff9f5; }
</style>

<script setup lang="ts">
import { onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { getAssetFileUrl, uploadCreationImage } from '@/shared/api/assets'

const props = defineProps<{ modelValue: string | null; disabled: boolean }>()
const emit = defineEmits<{
  'update:modelValue': [id: string | null]
  blocked: [value: boolean]
}>()
const input = ref<HTMLInputElement | null>(null)
const local = shallowRef<{ file: File; url: string } | null>(null)
const error = ref('')
const uploading = ref(false)
let controller: AbortController | null = null
// 区分本组件上传的回显与外部选择的旧方案，避免回显触发后取消自己的上传。
let uploadedId = props.modelValue

function clearLocal() {
  controller?.abort()
  controller = null
  if (local.value) URL.revokeObjectURL(local.value.url)
  local.value = null
  uploading.value = false
  error.value = ''
}
function remove() {
  clearLocal()
  uploadedId = null
  emit('update:modelValue', null)
  emit('blocked', false)
}
function select(event: Event) {
  const target = event.currentTarget as HTMLInputElement
  const file = target.files?.[0]
  target.value = ''
  if (!file) return
  remove()
  // 新图未就绪时禁止提交，不能悄悄退回纯文本生成或沿用旧图。
  emit('blocked', true)
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || !file.size || file.size > 10 * 1024 * 1024) {
    error.value = '请选择不超过10MB的 JPG、PNG 或 WebP 图片'
    return
  }
  local.value = { file, url: URL.createObjectURL(file) }
}
async function loaded(event: Event) {
  if (!local.value || controller) return // 已保存图片的展示不重复上传。
  const image = event.currentTarget as HTMLImageElement
  const { naturalWidth: width, naturalHeight: height } = image
  if (Math.min(width, height) < 300 || Math.max(width, height) > 6000 || width / height < 0.4 || width / height > 2.5) {
    error.value = '图片宽高须在300～6000px之间，宽高比在0.4～2.5之间'
    return
  }
  const current = new AbortController()
  controller = current
  uploading.value = true
  try {
    const asset = await uploadCreationImage(local.value.file, current.signal)
    if (current.signal.aborted) return
    uploadedId = asset.id
    emit('update:modelValue', asset.id)
    emit('blocked', false)
  } catch (reason) {
    if (!current.signal.aborted) error.value = reason instanceof Error ? reason.message : '首帧上传失败，请重新选择'
  } finally {
    if (controller === current) uploading.value = false
  }
}
function failed() {
  controller?.abort()
  uploading.value = false
  error.value = '首帧图片无法读取，请替换或移除后再提交'
  emit('blocked', true)
}
watch(() => props.modelValue, id => {
  if (id === uploadedId) return
  clearLocal()
  uploadedId = id
  emit('blocked', false)
})
onBeforeUnmount(clearLocal)
</script>

<template>
  <section class="editor-first-frame">
    <input ref="input" type="file" accept="image/jpeg,image/png,image/webp" hidden :disabled="disabled" @change="select" />
    <div class="frame-row">
      <img v-if="local || modelValue" :src="local?.url || getAssetFileUrl(modelValue!)" alt="本次生成首帧" @load="loaded" @error="failed" />
      <div>
        <strong>生成首帧 · 可选</strong>
        <p>{{ uploading ? '正在上传图片…' : modelValue ? '已保存，生成建议会固定使用这张图' : '无图时使用文生视频' }}</p>
        <button type="button" :disabled="disabled" @click="input?.click()">{{ local || modelValue ? '替换图片' : '上传参考图' }}</button>
        <button v-if="local || modelValue || error" type="button" :disabled="disabled" @click="remove">移除</button>
      </div>
    </div>
    <p class="frame-note">JPG / PNG / WebP · 最大10MB。仅用于新视频首帧，不改变现有片段；按生成比例适配，可能裁切。选图不会生成视频。</p>
    <p v-if="error" class="frame-error">{{ error }}</p>
  </section>
</template>

<style scoped>
.editor-first-frame { margin-bottom: 12px; padding: 12px; border: 1px solid #deebf2; border-radius: 10px; background: #f8fcfd; }
.frame-row { display: flex; align-items: center; gap: 10px; }
img { width: 70px; height: 70px; object-fit: contain; background: #edf3f6; border-radius: 7px; }
strong { font-size: 12px; color: #36536a; }
p { font-size: 11px; line-height: 1.7; margin: 5px 0; color: #8295a7; }
button { padding: 4px 8px; margin-right: 6px; background: #fff; border: 1px solid #c8e6ef; border-radius: 5px; color: #168daa; cursor: pointer; font-size: 11px; }
button:disabled { opacity: .5; cursor: default; }
.frame-note { margin-top: 9px; }
.frame-error { color: #c55252; overflow-wrap: anywhere; }
</style>

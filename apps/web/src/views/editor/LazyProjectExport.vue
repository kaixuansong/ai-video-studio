<script setup lang="ts">
import { onMounted, ref, shallowRef, type Component } from 'vue'
import type { ExportSnapshot } from './exportProject'

defineProps<{ snapshot: ExportSnapshot; name: string }>()
defineEmits<{ close: [] }>()
const exportComponent = shallowRef<Component | null>(null)
const loadFailed = ref(false)

// 只有打开窗口、挂载本组件后才下载合成代码。type导入不产生运行时依赖。
onMounted(async () => {
  try {
    exportComponent.value = (await import('./ProjectExport.vue')).default
  } catch {
    loadFailed.value = true
  }
})
// 关闭/切工程会卸载本组件。import不能撤回，但晚到模块不会重新挂载窗口，
// 更不会开始编码；实际编码仍由ProjectExport内的“开始导出成片”触发。
</script>

<template>
  <component v-if="exportComponent" :is="exportComponent" :snapshot="snapshot" :name="name" @close="$emit('close')" />
  <div v-else class="export-load-backdrop">
    <section class="export-load-dialog">
      <h3>导出成片</h3>
      <p v-if="loadFailed">导出功能加载失败，请关闭后检查网络。若需要刷新页面，请先保存工程再重试。</p>
      <p v-else>正在加载导出功能，尚未开始合成视频……</p>
      <button type="button" @click="$emit('close')">关闭</button>
    </section>
  </div>
</template>

<style scoped>
.export-load-backdrop { position: fixed; inset: 0; z-index: 100; display: grid; place-items: center; background: #15263866; }
.export-load-dialog { width: min(520px, calc(100vw - 48px)); padding: 24px; border: 1px solid #dce8ee; border-radius: 12px; background: #fff; box-shadow: 0 20px 70px #132d4526; color: #263b4d; }
h3 { margin: 0 0 16px; font-size: 17px; }
p { font-size: 13px; line-height: 1.8; }
button { margin-top: 12px; border: 1px solid #c8e2ec; border-radius: 6px; padding: 8px 12px; background: #f0f9fc; color: #187c95; font-size: 13px; cursor: pointer; }
</style>

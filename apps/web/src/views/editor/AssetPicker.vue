<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElDialog } from 'element-plus'
// Dialog样式入口也包含它所依赖的遮罩和基础样式。
import 'element-plus/es/components/dialog/style/css'
import { getAssetList, type AssetSummary } from '@/shared/api/assets'
import AssetThumbnail from './AssetThumbnail.vue'

const props = defineProps<{ existingIds: string[]; adding: boolean; error: string }>()
const emit = defineEmits<{ select: [asset: AssetSummary]; close: [] }>()
const assets = ref<AssetSummary[]>([])
const selected = ref<AssetSummary | null>(null)
const loading = ref(true)
const listError = ref('')
const controller = new AbortController()
// 当前项目已有素材继续使用卡片上的“＋”，这里不重复加入同一个素材对象。
const availableAssets = computed(() =>
  assets.value.filter((asset) => asset.type === 'video' && !props.existingIds.includes(asset.id)),
)

async function loadAssets() {
  loading.value = true
  listError.value = ''
  try {
    assets.value = await getAssetList(controller.signal)
  } catch (reason) {
    listError.value = reason instanceof Error ? reason.message : '读取资产库失败'
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void loadAssets()
})
onBeforeUnmount(() => controller.abort())
</script>

<template>
  <ElDialog
    :model-value="true"
    title="从资产库选择视频"
    width="740px"
    append-to-body
    class="asset-picker"
    @close="emit('close')"
  >
    <p class="picker-description">
      复用已经保存的视频。加入项目后，点击素材卡片上的「＋」才会加入时间线。
    </p>
    <div v-if="loading" class="picker-state">正在读取视频资产…</div>
    <div v-else-if="listError" class="picker-state">
      <p>{{ listError }}</p>
      <button type="button" @click="loadAssets">重新加载</button>
    </div>
    <div v-else-if="availableAssets.length === 0" class="picker-state">
      暂无可添加的视频。当前项目已有的素材，可通过素材卡片上的「＋」加入时间线。
    </div>
    <div v-else class="picker-grid">
      <button
        v-for="asset in availableAssets"
        :key="asset.id"
        class="picker-card"
        type="button"
        :class="{ 'is-selected': selected?.id === asset.id }"
        :disabled="adding"
        :title="asset.name"
        @click="selected = asset"
      >
        <AssetThumbnail :asset-id="asset.id" />
        <span class="picker-name">{{ asset.name }}</span>
        <span class="picker-meta">{{ asset.ratio || '视频素材' }} · 加入时读取实际时长</span>
      </button>
    </div>
    <p v-if="error" class="picker-error">{{ error }}</p>
    <template #footer>
      <div class="picker-footer">
        <span>仅添加素材引用，一次撤销即可还原本次加入。</span>
        <button type="button" class="picker-cancel" @click="emit('close')">
          {{ adding ? '取消读取' : '取消' }}
        </button>
        <button
          type="button"
          class="picker-confirm"
          :disabled="!selected || loading || adding"
          @click="selected && emit('select', selected)"
        >
          {{ adding ? '正在读取视频…' : '加入当前项目' }}
        </button>
      </div>
    </template>
  </ElDialog>
</template>

<style scoped>
.picker-description {
  margin: 0 0 20px;
  color: #8491a3;
  font-size: 13px;
  line-height: 1.7;
}
.picker-state {
  display: grid;
  min-height: 180px;
  place-content: center;
  color: #8491a3;
  text-align: center;
  font-size: 13px;
  line-height: 1.8;
}
.picker-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
  max-height: 48vh;
  overflow-y: auto;
  padding: 2px;
}
.picker-card {
  min-width: 0;
  padding: 0 0 12px;
  overflow: hidden;
  color: #43576b;
  text-align: left;
  background: #fff;
  border: 1px solid #e3eaf1;
  border-radius: 10px;
}
.picker-card:hover {
  border-color: #9bd9e9;
}
.picker-card.is-selected {
  border-color: #16a5c8;
  box-shadow: 0 0 0 1px #16a5c8;
  background: #f0fafd;
}
.picker-name {
  display: block;
  padding: 10px 10px 0;
  overflow: hidden;
  font-size: 12px;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.picker-meta {
  display: block;
  padding: 6px 10px 0;
  color: #8b99aa;
  font-size: 10px;
}
.picker-footer {
  display: flex;
  align-items: center;
  gap: 10px;
  text-align: left;
}
.picker-footer > span {
  margin-right: auto;
  color: #8b99aa;
  font-size: 11px;
}
.picker-footer button,
.picker-state button {
  padding: 8px 12px;
  border: 1px solid #dce8ee;
  border-radius: 7px;
  color: #60798b;
  background: white;
  font-size: 12px;
  white-space: nowrap;
}
.picker-footer .picker-confirm {
  color: white;
  background: #13a5c9;
  border-color: #13a5c9;
}
button:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}
.picker-error {
  margin: 16px 0 0;
  color: #c65151;
  font-size: 13px;
  line-height: 1.7;
}
</style>

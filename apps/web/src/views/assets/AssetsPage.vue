<script setup lang="ts">
import { onMounted, ref } from 'vue'
import AppSidebar from '@/components/AppSidebar.vue'
import { deleteVideoAsset, getAssetFileUrl, getAssetList, type AssetSummary } from '@/shared/api/assets'

const assets = ref<AssetSummary[]>([])
const deleting = ref('')
async function removeVideo(asset: AssetSummary) {
  if (deleting.value || !window.confirm(`永久删除「${asset.name}」及其视频文件？此操作无法撤销。`)) return
  deleting.value = asset.id
  try {
    const warning = await deleteVideoAsset(asset.id)
    assets.value = assets.value.filter(item => item.id !== asset.id)
    if (warning) window.alert(warning)
  } catch (error) {
    window.alert(error instanceof Error ? error.message : '视频删除失败')
  } finally {
    deleting.value = ''
  }
}
const errorMessage = ref('')
const isLoading = ref(true)
const mediaInfo = ref<Record<string, { width: number; height: number; duration: number }>>({})
const failedAssets = ref<Record<string, boolean>>({})

async function loadAssets() {
  isLoading.value = true
  errorMessage.value = ''
  failedAssets.value = {}
  try {
    // 这里只改变资产库的展示范围，不删除音频，也不改变编辑器的音乐资产。
    assets.value = (await getAssetList()).filter((asset) => asset.type === 'video')
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '读取资产失败'
  } finally {
    isLoading.value = false
  }
}

function handleMetadata(assetId: string, event: Event) {
  const video = event.currentTarget as HTMLVideoElement
  // 上传资产没有持久化宽高/时长；展示以浏览器实际读到的媒体元数据为准。
  mediaInfo.value[assetId] = {
    width: video.videoWidth,
    height: video.videoHeight,
    duration: video.duration,
  }
}

function describeVideo(asset: AssetSummary) {
  if (failedAssets.value[asset.id]) return '文件不存在或暂时无法读取'
  const info = mediaInfo.value[asset.id]
  const size = info?.width && info.height ? `${info.width} × ${info.height}` : asset.ratio
  const duration = info?.duration ?? asset.duration
  return (
    [size, duration && Number.isFinite(duration) ? `${duration.toFixed(2)} 秒` : null]
      .filter(Boolean)
      .join(' · ') || '正在读取视频信息'
  )
}

onMounted(() => {
  void loadAssets()
})
</script>

<template>
  <div class="assets-layout">
    <AppSidebar />
    <main class="assets-page">
      <header class="assets-header">
        <div>
          <h1>资产库</h1>
          <p>你的生成视频与上传素材</p>
        </div>
        <span class="asset-count">{{ assets.length }} 个视频</span>
      </header>

      <div v-if="isLoading" class="page-state">正在读取资产</div>
      <div v-else-if="errorMessage" class="page-state">
        <p>{{ errorMessage }}</p>
        <button type="button" @click="loadAssets">重新加载</button>
      </div>
      <div v-else-if="assets.length === 0" class="page-state">暂无视频资产</div>

      <div v-else class="asset-grid">
        <article v-for="asset in assets" :key="asset.id" class="asset-card">
          <div class="asset-preview">
            <div v-if="failedAssets[asset.id]" class="asset-unavailable">视频暂不可用</div>
            <video
              v-else
              :src="getAssetFileUrl(asset.id)"
              preload="metadata"
              controls
              playsinline
              @loadedmetadata="handleMetadata(asset.id, $event)"
              @error="failedAssets[asset.id] = true"
            ></video>
          </div>
          <div class="asset-info">
            <button type="button" class="delete-video" :aria-label="`删除视频：${asset.name}`"
              :disabled="!!deleting" @click="removeVideo(asset)">{{ deleting === asset.id ? '删除中…' : '删除' }}</button>
            <div class="asset-name" :title="asset.name">{{ asset.name }}</div>
            <div class="asset-meta">{{ describeVideo(asset) }}</div>
          </div>
        </article>
      </div>
    </main>
  </div>
</template>

<style scoped>
.delete-video { float: right; padding: 4px 8px; color: #b53646; font-size: 12px; background: transparent; border: 0; border-radius: 5px; cursor: pointer; }
.delete-video:hover { background: #fff0f1; }
.delete-video:disabled { opacity: .5; cursor: wait; }
.assets-layout {
  display: flex;
  min-height: 100vh;
}
.assets-page {
  flex: 1;
  min-width: 0;
  padding: 32px;
  background: var(--color-bg-page);
}
.assets-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 28px;
}
.assets-header h1 {
  margin: 0 0 10px;
  font-size: 28px;
}
.assets-header p {
  margin: 0;
  color: var(--color-text-secondary);
  font-size: 14px;
}
.asset-count {
  flex-shrink: 0;
  color: var(--color-text-secondary);
  font-size: 13px;
}
/* 不同高度的卡片按列排布，竖屏不再被锁进横屏盒子，也不留下整行空白。 */
.asset-grid {
  columns: 280px;
  column-gap: 18px;
}
.asset-card {
  display: inline-block;
  width: 100%;
  margin-bottom: 18px;
  overflow: hidden;
  break-inside: avoid;
  background: var(--color-bg-panel);
  border: 1px solid var(--color-border);
  border-radius: 12px;
}
.asset-preview {
  overflow: hidden;
  background: #111;
}
.asset-unavailable {
  display: grid;
  aspect-ratio: 16 / 9;
  place-items: center;
  color: #8996a5;
  background: #e9eef3;
  font-size: 13px;
}
/* auto 保留视频真实比例，16/9 只在元数据尚未加载时占位。 */
.asset-preview video {
  display: block;
  width: 100%;
  height: auto;
  aspect-ratio: auto 16 / 9;
}
.asset-info {
  padding: 14px;
}
.asset-name {
  overflow: hidden;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.5;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.asset-meta {
  margin-top: 6px;
  color: var(--color-text-secondary);
  font-size: 12px;
}
.page-state {
  padding: 80px 20px;
  color: var(--color-text-secondary);
  text-align: center;
}
.page-state button {
  padding: 8px 16px;
  cursor: pointer;
  color: var(--color-primary);
  background: var(--color-bg-panel);
  border: 1px solid var(--color-border);
  border-radius: 8px;
}
@media (max-width: 720px) {
  .assets-page {
    padding: 24px 16px;
  }
}
</style>

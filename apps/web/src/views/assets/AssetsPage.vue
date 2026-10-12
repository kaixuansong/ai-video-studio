<script setup lang="ts">
import { onMounted,ref } from 'vue';
import AppSidebar from '@/components/AppSidebar.vue';
import {getAssetFileUrl, getAssetList, type AssetSummary} from '@/shared/api/assets'

const assets=ref<AssetSummary[]>([])
const errorMessage=ref('')//失败原因
const isLoading=ref(true)
// 获得资产
async function loadAssets(){
  try{
    assets.value=await getAssetList()
  }catch(error){
    // 如果 error 是 null 或字符串，这里会直接导致程序崩溃（白屏）
    errorMessage.value=error instanceof Error?error.message:'读取资产失败'
  }finally{
    isLoading.value=false
  }
}

// async function getFiel(id:string){
//   await getAssetFileUrl(id)
// }


onMounted(()=>{
  void loadAssets()//不加await，要不然页面加载时可能会卡住，加void可以没有eslint警告
})

</script>

<template>
  <div class="assets-layout">
    <AppSidebar/>
    <main class="assets-page">
      <header class="assets-header">
        <div>
          <h1>资产库</h1>
          <p>管理你的资产</p>
        </div>
        <span>{{ assets.length }}个资产</span>
      </header>
<!-- 当首页还没有获得数据时，显示加载中 -->
      <div v-if="isLoading" class="page-state">
        正在读取资产
      </div>
      <div v-else-if="errorMessage" class="page-state">
        <p>{{ errorMessage }}</p>
        <button @click="loadAssets" type="button">重新加载</button>
      </div>
      <div v-else-if="assets.length===0" class="page-state">
        暂无资产
      </div>

      <div v-else class="asset-grid">
        <article
          v-for="asset in assets"
          :key="asset.id"
          class="asset-card"
        >
          <div class="asset-preview">
            <video v-if="asset.type==='video'" :src="getAssetFileUrl(asset.id)" preload="metadata" controls ></video>
          </div>
          <div class="asset-info">
            <div class="asset-name">{{ asset.name }}</div>
          </div>
          <div class="asset-meta">
            {{ asset.ratio||'未知比例' }}
            ·
            {{ asset.duration??0 }}秒
          </div>
        </article>
      </div>
    </main>
  </div>
  
</template>

<style scoped>
.assets-layout{
  display: flex;
  min-height: 100vh;
}
.assets-page{
  flex: 1;
  padding: 32px;
  background: var(--color-bg-page);
}
.assets-header{
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 24px;
}
.asset-grid{
  display: grid;
  grid-template-columns: repeat(3,1fr);
  gap: 20px;
}
.asset-card{
  overflow: hidden;
  background: white;
  border:1px solid var(--color-border);
  border-radius: 12px;
}
.asset-preview{
  height: 220px;
  background: #111;

}
.asset-preview video{
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.asset-info{
  padding: 14px;
}
.asset-name{
  overflow: hidden;
  font-weight: 600;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.asset-meta{
  margin-top: 8px;
  color: var(--color-text-secondary);
  font-size: 13px;
}
.page-state{
  padding: 80px 20px;
  color: var(--color-text-secondary);
  text-align: center;
}
</style>

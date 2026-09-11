<template>
  <div class="create-page">
    <AppSidebar/>
    <CreationHistoryPanel></CreationHistoryPanel>
    <main class="create-content">
      <section class="generation-area">
        <div class="generation-stream">
          111
        </div>
      </section>
      <div class="inputComposer-area">
        <InputComposer></InputComposer>
      </div>

    </main>
  </div>
  
</template>

<script setup lang="ts">
import AppSidebar from '@/components/AppSidebar.vue';
import CreationHistoryPanel from '@/components/CreationHistoryPanel.vue';
import InputComposer from '@/components/InputComposer.vue';


</script>

<style scoped>
.create-page{
  display: flex;
  min-height: 100vh;
  overflow: hidden;
}
.create-content{
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  background: #f7f8fa;
  height: 100vh;
}
.generation-area{
  flex:1;
  min-height: 0;
  overflow-y: auto;/**当内容高度超过容器高度时，自动显示垂直滚动条 */
}
.generation-stream{
  width: 100%;
  max-width: 1010px;
  min-height: 100%;
  margin: 0 auto;
  padding: 32px 0 20px;
}
.inputComposer-area{
  width: 100%;
  max-width: 1010px;
  margin: 0 auto;
  padding-bottom: 20px;
  flex-shrink: 0;/* 用于控制元素在空间不足时是否缩小。*/
}
</style>

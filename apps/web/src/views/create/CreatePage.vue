<template>
  <div class="create-page">
    <AppSidebar/>
    <CreationHistoryPanel></CreationHistoryPanel>
    <main class="create-content">
      <section class="generation-area">
        <div class=""></div>
      </section>
    </main>
  </div>
  
</template>

<script setup lang="ts">
import AppSidebar from '@/components/AppSidebar.vue';
import CreationHistoryPanel from '@/components/CreationHistoryPanel.vue';



</script>

<style scoped>
.create-page{
  display: flex;
  min-height: 100vh;
}
.create-content{
  flex: 1;
  min-width: 0;
}
</style>

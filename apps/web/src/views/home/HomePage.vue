<script setup lang="ts">
import { useRouter } from 'vue-router'
import AppSidebar from '@/components/AppSidebar.vue'
import InputComposer from '@/components/InputComposer.vue'

const router = useRouter()

type ComposerSubmitData={
  prompt:string
  mode:'agent'|'video'
  image:File|null
  ratio: '16:9' | '9:16' | '1:1'
}

function startCreation(data:ComposerSubmitData) {
  sessionStorage.setItem(
    'create-draft',
    JSON.stringify({
      prompt:data.prompt,
      mode:data.mode,
      hasImage:Boolean(data.image),
      imageName:data.image?.name ?? '',
      ratio: data.ratio
    })
  )
  void router.push('/create')
}


</script>

<template>
  <div class="home-page">
    
    <AppSidebar></AppSidebar>

    <div class="workspace">
      <main class="home-content">
        <section class="creation-hero">
          <h1 id="creation-title" class="hero-title">
            用<span>创作</span
            >，让创意动起来
          </h1>
          <InputComposer @submit="startCreation"></InputComposer>
        </section>
      </main>
    </div>
  </div>
</template>

<style scoped>
.home-page {
  display: flex;
  min-height: 100vh;
}



.workspace {
  flex: 1;
  min-width: 0;
}

.home-content {
  width: 100%;
  max-width: 1360px;
  padding: 96px 48px 64px;
  margin: 0 auto;
}

.creation-hero {
  width: 100%;
  text-align: center;
}

.hero-title {
  margin: 0;
  font-size: 24px;
  font-weight: 600;
  line-height: 1.5;
  margin-bottom: 42px;
}

.hero-title span {
  margin: 0 6px;
  color: var(--color-primary);
}


</style>

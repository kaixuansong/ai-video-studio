<script setup lang="ts">
import type { VideoSettings } from '@/shared/api/videoTasks'
const settings = defineModel<VideoSettings>({ required: true })
</script>

<template>
  <span class="video-settings">
    <select aria-label="视频时长" title="视频时长" :value="settings.duration"
      @change="settings = { ...settings, duration: Number(($event.target as HTMLSelectElement).value) }">
      <option v-for="n in 12" :key="n" :value="n + 3">{{ n + 3 }} 秒</option>
    </select>
    <select aria-label="视频分辨率" title="视频分辨率" :value="settings.resolution"
      @change="settings = { ...settings, resolution: ($event.target as HTMLSelectElement).value as VideoSettings['resolution'] }">
      <option>480p</option>
      <option>720p</option>
    </select>
  </span>
</template>

<style scoped>
.video-settings { display: inline-flex; gap: 6px; }
select { color: #425b70; background: #f1f6f9; border: 0; border-radius: 7px; padding: 0 6px; font-size: 12px; height: 32px; cursor: pointer; }
</style>

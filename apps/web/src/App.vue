<script setup lang="ts">
import { RouterView } from 'vue-router'
import { onBeforeUnmount } from 'vue'
import { useVideoTasksStore } from '@/stores/videoTasks'
const videoTasks = useVideoTasksStore()
// 只在整个应用卸载时停止跟踪，路由页面卸载不会影响任务。
onBeforeUnmount(videoTasks.stopAll)
//根据当前URL,把对应的页面组件渲染在这里
</script>

<template>
  <RouterView></RouterView>
</template>

<style scoped></style>

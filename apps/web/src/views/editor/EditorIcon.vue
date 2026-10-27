<script setup lang="ts">
// 沿用项目现有的描边 SVG 风格，只集中复用编辑器真正用到的图标。
// 图标不负责业务行为，按钮的禁用条件与点击处理仍在 EditorPage 中。
const paths = {
  back: 'm14 6-6 6 6 6',
  film: 'M4 4h16v16H4zM8 4v16M16 4v16M4 9h4M4 15h4M16 9h4M16 15h4',
  text: 'M4 5h16M12 5v15M8 20h8M4 5v3M20 5v3',
  music: 'M9 18V5l11-2v13M9 8l11-2M9 18a3 3 0 1 1-3-3c2 0 3 1 3 3M20 16a3 3 0 1 1-3-3c2 0 3 1 3 3',
  plus: 'M12 5v14M5 12h14',
  upload: 'M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4',
  save: 'M4 4h13l3 3v13H4zM8 4v6h8V4M8 20v-6h8v6',
  sparkles: 'm12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5zM20 2v4M18 4h4',
  undo: 'm8 4-5 5 5 5M3 9h10a6 6 0 0 1 0 12',
  redo: 'm16 4 5 5-5 5M21 9H11a6 6 0 0 0 0 12',
  split: 'M12 3v18M4 6h4v12H4M20 6h-4v12h4',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
  start: 'M6 4v16M6 12h14m-5-5 5 5-5 5',
  end: 'M18 4v16M4 12h14m-9-5-5 5 5 5',
  reset: 'M4 10a8 8 0 1 1 1 8M4 4v6h6',
  earlier: 'm11 5-7 7 7 7M20 5v14',
  later: 'm13 5 7 7-7 7M4 5v14',
  play: 'm8 4 12 8-12 8z',
  pause: 'M8 4v16M16 4v16',
  range: 'M5 4H3v16h2M19 4h2v16h-2m-10 3 7-7-7-7z',
  stop: 'M5 5h14v14H5z',
  chevron: 'm9 5 7 7-7 7',
} as const
defineProps<{ name: keyof typeof paths }>()
</script>

<template>
  <svg
    class="editor-icon"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
    focusable="false"
  >
    <path :d="paths[name]" />
  </svg>
</template>

<style scoped>
.editor-icon {
  width: 18px;
  height: 18px;
  flex: 0 0 auto;
  vertical-align: middle;
  pointer-events: none;
}
</style>

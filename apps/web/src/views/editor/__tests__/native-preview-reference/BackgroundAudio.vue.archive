<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { getAssetFileUrl } from '@/shared/api/assets'
import { audioClipEnd, type AudioClip } from '@/shared/api/editorProjects'

// 只消费成片时间与真实播放状态，不自己推进时间，也不修改工程。
const props = defineProps<{ clips: AudioClip[]; time: number | null; playing: boolean; projectDuration: number }>()
// 选择只控制属性面板；真正发声的是成片播放头覆盖的片段。切口采用左闭右开区间。
const clip = computed(() => props.time === null ? null : props.clips.find(a =>
  props.time! >= a.start && props.time! < audioClipEnd(a)) ?? null)
const audio = ref<HTMLAudioElement | null>(null)
const ready = ref(false)
const error = ref('')
let request = 0
let starting = false

function stop() {
  request++ // 旧play()即使晚到，也不能回写已经暂停/卸载的会话。
  starting = false
  audio.value?.pause()
}

function sync() {
  const media = audio.value
  if (!media || !ready.value) return
  const range = clip.value
  const projectTime = props.time
  // 成片秒数→音频素材秒数。片段开始前/结束后应静音，不能夹到起点继续播放。
  if (!range || projectTime === null || projectTime >= props.projectDuration ||
    projectTime >= range.start + Math.min(range.sourceEnd, media.duration) - range.sourceStart || error.value) { stop(); return }
  media.volume = range.volume
  const time = range.sourceStart + projectTime - range.start

  if (!props.playing) stop()
  // 定位是异步的，等待seeked再处理最新目标，不能连续覆盖尚未完成的定位。
  if (media.seeking) return
  // 暂停时精确定位；播放中留少量容差，避免等待seeked期间视频已推进又再次seek。
  const tolerance = props.playing ? 0.15 : 0.001
  if (Math.abs(media.currentTime - time) > tolerance) {
    media.currentTime = time
    if (media.seeking) return
  }
  if (!props.playing) return
  if (media.paused && !starting) {
    const number = ++request
    starting = true
    void media.play().then(() => {
      if (number === request) starting = false
    }, () => {
      if (number !== request) return
      starting = false
      error.value = '背景音乐播放失败；视频仍可预览，请停止后重新预览音乐'
      media.pause()
    })
  }
}

function loaded() {
  const media = audio.value!
  if (!Number.isFinite(media.duration) || media.duration <= 0 || media.duration > 3600) { failed(); return }
  ready.value = true
  error.value = ''
  sync()
}
function failed() {
  ready.value = false
  error.value = '背景音乐读取失败，工程内容仍保留；可删除后重新导入'
  stop()
}
watch(() => [props.time, props.playing, props.clips, props.projectDuration] as const, (next, previous) => {
  // 视频重新进入播放阶段才重试play拒绝，不在每次timeupdate中反复重试。
  if (next[1] && !previous[1] && ready.value) error.value = ''
  sync()
}, { flush: 'post' })
onBeforeUnmount(stop)
</script>

<template>
  <audio ref="audio" class="background-audio" :src="getAssetFileUrl(clips[0]!.assetId)" preload="auto" hidden
    @loadedmetadata="loaded" @canplay="sync" @seeked="sync" @error="failed"></audio>
  <p v-if="error" class="audio-playback-error">{{ error }}</p>
</template>

<style scoped>
.audio-playback-error { margin: 6px 0; font-size: 11px; color: #b85b40; }
</style>

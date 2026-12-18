<script setup lang="ts" generic="T extends { turnId: string }">
import { onBeforeUnmount, ref } from 'vue'
import { DynamicScroller, DynamicScrollerItem } from 'vue-virtual-scroller'
import 'vue-virtual-scroller/index.css'

const props = defineProps<{ items: T[] }>()
defineSlots<{ default(props: { message: T }): unknown }>()
const scroller = ref<{ scrollToItem(index: number, options: { align: 'center' | 'end' }): void }>()

let correction: number | undefined
function stopCorrection() {
  if (correction !== undefined) cancelAnimationFrame(correction)
  correction = undefined
}
onBeforeUnmount(stopCorrection)

function locate(id: string, align: 'center' | 'end') {
  stopCorrection()
  const index = props.items.findIndex(item => item.turnId === id)
  if (!scroller.value || index < 0) return false
  // 初次跳转依据估算高度，等可见卡片测量完成后校准；用户主动滚动立即停止。
  let remaining = 8
  function position() {
    if (!scroller.value || props.items[index]?.turnId !== id) return
    scroller.value.scrollToItem(index, { align })
    if (--remaining) correction = requestAnimationFrame(position)
  }
  position()
  return true
}
defineExpose({ locate })
</script>

<template>
  <template v-if="items.length < 20">
    <template v-for="item in items" :key="item.turnId">
      <slot :message="item" />
    </template>
  </template>
  <DynamicScroller v-else ref="scroller" :items="items" key-field="turnId"
    :min-item-size="220" page-mode v-slot="{ item, index, active }"
    @wheel.passive="stopCorrection" @touchstart.passive="stopCorrection" @pointerdown="stopCorrection">
    <DynamicScrollerItem :item="item" :index="index" :active="active">
      <div v-if="active" :key="item.turnId" class="virtual-turn">
        <slot :message="item" />
      </div>
    </DynamicScrollerItem>
  </DynamicScroller>
</template>

<style scoped>
.virtual-turn { padding-bottom: 36px; }
</style>

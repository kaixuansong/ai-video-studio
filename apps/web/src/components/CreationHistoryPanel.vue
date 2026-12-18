<script setup lang="ts">
import {ref} from 'vue'
import { useCreationHistoryStore } from '@/stores/creationHistory';
import { useVideoTasksStore } from '@/stores/videoTasks'
const creationHistoryStore=useCreationHistoryStore()
const videoTasks = useVideoTasksStore()

const isCollapsed=ref(false)
defineProps<{ deletingId?: string | null }>()
const emit=defineEmits(['new-chat','select-chat','delete-chat'])

</script>

<template>
  <aside
    class="history-panel"
    :class="{ 'history-panel-collapsed': isCollapsed }"
  >
    <!-- 当折叠状态时，显示展开按钮 -->
    <button
      v-show="isCollapsed"
      class="expand-button"
      type="button"
      title="展开历史记录"
      @click="isCollapsed = false"
    >
      <svg viewBox="0 0 24 24">
        <path d="M4 5h16v14H4zM9 5v14m4-10 3 3-3 3" />
      </svg>
    </button>
    <!-- 展开状态 -->
    <div v-show="!isCollapsed" class="history-expanded">
      <div class="history-header">
        <span>创作记录</span>
        <button
          class="collapse-btn"
          type="button"
          title="收起历史记录"
          @click="isCollapsed = true"
        >
          <svg viewBox="0 0 24 24">
            <path d="M4 5h16v14H4zM9 5v14m7-10-3 3 3 3" />
          </svg>
        </button>
      </div>
      <div class="history-content">
        <button class="new-chat" type="button" @click="emit('new-chat')">
          <span class="new-chat-icon">＋</span>新对话
        </button>
        <p class="history-label">最近的创作</p>
        <div v-for="item in creationHistoryStore.conversations" :key="item.id" class="history-row">
        <button
          class="history-item"
          :class="{
            'history-item-active':
              item.id === creationHistoryStore.activeConversationId,
          }"
          :title="item.title"
          type="button"
          @click="emit('select-chat', item.id)"
        >
          <span class="history-title">
            <!-- 标题可以滚动，但完成标记留在右边，不跟着标题移动。 -->
            <span v-if="item.title.length > 12" class="history-title-track">
              <span class="history-title-text">
                {{ item.title }}
              </span>
              <span class="history-title-text">
                {{ item.title }}
              </span>
            </span>

            <span v-else>
              {{ item.title }}
            </span>
          </span>
          <span
            v-if="videoTasks.conversationNotices[item.id]"
            class="conversation-complete-badge"
            :class="videoTasks.conversationNotices[item.id]!.tone"
            >{{ videoTasks.conversationNotices[item.id]!.text }}</span
          >
        </button>
        <button type="button" class="history-delete" title="删除创作记录"
          :aria-label="`删除创作记录：${item.title}`" :disabled="!!deletingId"
          @click="emit('delete-chat', item.id)">
          <span v-if="deletingId === item.id">…</span>
          <svg v-else viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />
          </svg>
        </button>
        </div>
        <p
          v-if="creationHistoryStore.conversations.length === 0"
          class="history-empty"
        >
          开始新对话后，创作记录会保留在这里。
        </p>
      </div>
    </div>
  </aside>
</template>

<style scoped>
.history-panel {
  display: flex;
  flex-shrink: 0;
  width: 232px;
  height: 100dvh;
  padding: 24px 14px;
  background: #fff;
  border-right: 1px solid #e7edf3;
  transition: width 180ms ease;
}
.history-panel-collapsed {
  width: 52px;
  padding: 22px 8px;
}
.history-expanded {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
}
.history-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 24px;
  padding: 0 6px;
  color: #34475f;
  font-size: 14px;
  font-weight: 600;
}
.collapse-btn,
.expand-button {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 6px;
  color: #8b99a9;
  background: transparent;
  border: 0;
  border-radius: 7px;
}
.collapse-btn:hover,
.expand-button:hover {
  color: #348eae;
  background: #f0f7fa;
}
.collapse-btn svg,
.expand-button svg {
  width: 18px;
  height: 18px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.history-content {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: #dce4ed transparent;
}
.new-chat {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  width: 100%;
  height: 42px;
  margin-bottom: 28px;
  color: #168eb1;
  background: #eff9fd;
  border: 1px solid #d8edf6;
  border-radius: 10px;
  font-size: 13px;
  font-weight: 500;
}
.new-chat:hover {
  background: #e4f5fc;
  border-color: #bce1ef;
}
.new-chat-icon {
  font-size: 20px;
  font-weight: 400;
}
.history-label {
  margin: 0 0 10px;
  padding: 0 10px;
  color: #9aa7b6;
  font-size: 11px;
}
.history-row { position: relative; margin-bottom: 6px; }
.history-delete {
  position: absolute;
  right: 5px;
  top: 50%;
  transform: translateY(-50%);
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #8092a7;
  cursor: pointer;
}
.history-delete svg { width: 16px; fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
.history-delete:hover, .history-delete:focus-visible { color: #bd3948; background: #ffedef; }
.history-delete:disabled { cursor: wait; }
.history-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 42px;
  padding: 10px 36px 10px 12px;
  overflow: hidden;
  color: #64758a;
  background: transparent;
  border: 1px solid transparent;
  border-radius: 9px;
  font-size: 12px;
  line-height: 1.5;
  text-align: left;
  white-space: nowrap;
  transition: background-color 150ms ease;
}
.history-item:hover {
  background: #f4f7fa;
}
.history-item-active,
.history-item-active:hover {
  color: #148eb3;
  background: #eaf6fc;
  border-color: #dbedf6;
}
.history-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}
.conversation-complete-badge {
  flex-shrink: 0;
  padding: 2px 5px;
  border-radius: 5px;
  color: #27916b;
  background: #e8f7ef;
  font-size: 10px;
  line-height: 16px;
}
.conversation-complete-badge.attention { color: #9b6a16; background: #fff4dc; }
.conversation-complete-badge.error { color: #b94b54; background: #ffedef; }
.history-title-track {
  display: inline-flex;
  width: max-content;
}
.history-title-text {
  flex-shrink: 0;
  padding-right: 32px;
}
.history-item:hover .history-title-track {
  animation: history-title-scroll 6s linear infinite;
}
.history-empty {
  padding: 0 10px;
  color: #9aa7b6;
  font-size: 12px;
  line-height: 1.8;
}
@keyframes history-title-scroll {
  from {
    transform: translateX(0);
  }
  to {
    transform: translateX(-50%);
  }
}
</style>

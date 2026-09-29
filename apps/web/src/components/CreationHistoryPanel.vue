<script setup lang="ts">
import {ref} from 'vue'
import { useCreationHistoryStore } from '@/stores/creationHistory';
const creationHistoryStore=useCreationHistoryStore()

const isCollapsed=ref(false)
// const histories=[
//     {id:1,title:'生成噜噜视频'},
//     {id:2,title:'生成噜噜视频2'},
//     {id:3,title:'生成15秒喵喵视频'}
// ]
// const activeHistoryId = ref(3)

const emit=defineEmits(['new-chat','select-chat'])

</script>

<template>
  <aside class="history-panel" :class="{'history-panel-collapsed' : isCollapsed}" >
    <!-- 当折叠状态时，显示展开按钮 -->
    <button v-show="isCollapsed" class="expand-button" @click="isCollapsed=false">
      >
    </button>
    <!-- 展开状态 -->
      <div v-show="!isCollapsed">
        <div class="history-header">
          <span>开启创作</span>
          <button class="collapse-btn" @click="isCollapsed=true">
            &lt;
          </button>
        </div>
        <div class="history-content">
          <button class="new-chat" @click="emit('new-chat')">
          新对话
          </button>
          <p class="history-label">最近</p>
          <button class="history-item" 
            v-for="item in creationHistoryStore.conversations" 
            :key="item.id" 
            :class="{'history-item-active':item.id===creationHistoryStore.activeConversationId}"
            @click="emit('select-chat',item.id)"
          >
          <!-- 如果标题长度大于12个字符就要滚动样式，如果小于12个字符则直接显示,也就是跑马灯效果 -->
            <span v-if="item.title.length>12" class="history-title-track">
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
          </button>
        </div>
    </div>
  </aside>
</template>

<style scoped>
.history-panel{
  position: relative;
  width: 240px;
  height: 100vh;
  flex-shrink: 0; /*常用于需要保持特定尺寸的元素，父容器空间不足时，该元素保持原始尺寸，不会被压缩，0不压缩1压缩 */
  padding: 20px 16px;
  background-color: white;
  border-left: 1px solid rgb(218, 215, 215);
  border-right: 1px solid rgb(218, 215, 215);
  transition: width 0.2s ease;
}
.history-panel-collapsed{
  width: 0;
  padding: 0;
  
}
.history-header{
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 10px;
  padding-left: 6px;
}
.new-chat{
  padding-left: 6px ;
  border: 1px solid white;
  width: 200px;
  text-align: left;
  margin-bottom: 5px;
}
.expand-button{
  position:absolute;
  top: 42%;
  left: 0;
  width: 24px;
  height: 44px;
  padding: 0;
  background-color: white;
  border: 1px solid rgb(218, 215, 215);
  border-radius: 0 8px 8px 0;
  font-size: 22px;
}
.history-label{
  padding: 1px 6px;
  margin-block: 6px;
  color: rgb(184, 181, 181);
}
.history-item{
  margin-bottom: 5px;
  border: none;
  width: 200px;
  text-align: left;
  height: 30px;
  transition: all 0.2s ease;
  overflow: hidden;
  white-space: nowrap;
  padding: 0 8px;
  box-sizing: border-box;

  /* 控制title的字数，超出的部分显示省略号 */
  /* white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis; */
}
.history-title-track{
  display: inline-flex;
  width: max-content;
}
.history-title-text{
  flex-shrink: 0;
  padding-right: 32px;
}

.history-item:hover .history-title-track{
  /* margin-bottom: 5px; */
  /* border: 1px solid rgb(218, 215, 215); */
  background-color: rgb(236, 234, 234);
  animation: history-title-scroll 6s linear infinite;
}
@keyframes history-title-scroll{
  from{transform: translateX(0);}
  to{transform: translateX(-50%);}
}
.collapse-btn{
  width: 32px;
  height: 32px;
  padding: 0;
  background: var(--color-bg-hover);
  border: 0;
  border-radius: 8px;
  font-size: 22px;
}
.history-item-active {
  color: var(--color-primary);
  background-color: #eaf7fc;
}
</style>
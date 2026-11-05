<script setup lang="ts">
import { computed } from 'vue'
import type { AgentAction, AgentExecutionState, ReferenceImage } from '@/shared/api/conversations'

const props = defineProps<{
  message: {
    isReplying: boolean
    replyError: string
    assistantContent: string | null
    action: AgentAction | null
    generationPrompt: string | null
    referenceImage?: ReferenceImage | null
    imageRequestError?: string
    isCreatingTask: boolean
    executionState: AgentExecutionState
    requestError: string
    taskId: string | null
    status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | null
  }
}>()

type Step = { text: string; state: 'done' | 'active' | 'waiting' | 'error' }

// 只是已有事实的只读展示，不保存另一套进度，不根据时间猜测工具已经完成。
const steps = computed<Step[]>(() => {
  const m = props.message
  const result: Step[] = [{ text: '需求已保存', state: 'done' }]
  if (m.isReplying) result.push({ text: '理解需求与准备回复', state: 'active' })
  else if (m.replyError) result.push({ text: '回复读取中断，需重新读取', state: 'error' })
  else if (m.assistantContent === null) result.push({ text: '等待请求回复', state: 'waiting' })
  else result.push({ text: '已取得正式回复', state: 'done' })

  if (m.action === 'prepare_image') {
    const image = m.referenceImage
    if (m.imageRequestError) result.push({ text: '图片请求结果待确认', state: 'waiting' })
    else if (!image) result.push({ text: '等待确认图片方案', state: 'waiting' })
    else if (image.status === 'processing') result.push({ text: '参考图生成中', state: 'active' })
    else if (image.status === 'succeeded') result.push({ text: '参考图已保存', state: 'done' })
    else if (image.status === 'failed') result.push({ text: '参考图生成失败', state: 'error' })
    else result.push({ text: '图片结果待确认', state: 'waiting' })
  }

  // 有任务ID后，以真实任务状态为准；文字总结失败不能把成功视频改成失败。
  if (m.taskId) {
    if (m.status === 'succeeded') result.push({ text: '视频生成成功', state: 'done' })
    else if (m.status === 'failed') result.push({ text: '视频生成失败', state: 'error' })
    else if (m.status === 'cancelled') result.push({ text: '视频任务已取消', state: 'waiting' })
    else if (m.status === 'queued') result.push({ text: '视频排队中', state: 'active' })
    else if (m.status === 'running') result.push({ text: '视频生成中', state: 'active' })
    else result.push({ text: '视频已提交，等待查询结果', state: 'waiting' })
  } else if (m.executionState === 'unconfirmed' || m.requestError) {
    result.push({ text: '视频提交结果待确认', state: 'waiting' })
  } else if (m.isCreatingTask) {
    result.push({ text: '正在提交视频', state: 'active' })
  } else if (m.generationPrompt && (m.action === 'prepare_video' || m.action === 'generate_video' || m.referenceImage?.status === 'succeeded')) {
    result.push({ text: '等待确认生成视频', state: 'waiting' })
  } else if (m.action === 'reply' && !m.isReplying && !m.replyError) {
    result.push({ text: '可继续沟通需求', state: 'waiting' })
  }
  return result
})
</script>

<template>
  <section class="creation-progress-card">
    <header><strong>本轮进度</strong><span>当前流程 · 按实际状态展示</span></header>
    <ol>
      <li v-for="(step, index) in steps" :key="index" :class="step.state">
        <i>{{ step.state === 'done' ? '✓' : step.state === 'error' ? '!' : '·' }}</i>{{ step.text }}
      </li>
    </ol>
  </section>
</template>

<style scoped>
.creation-progress-card { margin: 0 0 12px; padding: 12px 16px; border: 1px solid #e2ebf1; border-radius: 12px; background: #fff; }
header { display: flex; justify-content: space-between; align-items: center; gap: 12px; font-size: 12px; color: #3e5970; }
header span { color: #95a3b2; font-size: 11px; }
ol { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 16px; padding: 0; margin: 10px 0 0; list-style: none; }
li { display: flex; align-items: center; gap: 5px; color: #8c9baa; font-size: 11px; line-height: 1.6; }
i { display: inline-flex; align-items: center; justify-content: center; width: 15px; height: 15px; border-radius: 50%; background: #f0f4f7; font-style: normal; }
.done { color: #428d7d; }
.done i { background: #eef8f4; }
.active { color: #1583a6; }
.active i { background: #e9f7fc; }
.error { color: #bb675a; }
.error i { background: #fff1ed; }
</style>

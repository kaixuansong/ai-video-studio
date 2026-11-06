<script setup lang="ts">
import { ref, type UnwrapRef } from 'vue'
import type { useEditorAgent } from './useEditorAgent'
import type { SubtitleInput } from '@/shared/api/editorAgent'
import EditorIcon from './EditorIcon.vue'

// 只负责AI面板展示；请求、建议版本、正式编辑和撤销仍由原逻辑管理。
defineProps<{
  agent: UnwrapRef<ReturnType<typeof useEditorAgent>>
  canAskAgent: boolean
  interacting: boolean
  contextHint: string
}>()
// 仅双向编辑尚未应用的输入/字幕草稿，不直接修改正式工程。
const instruction = defineModel<string>('instruction', { required: true })
const captionDrafts = defineModel<SubtitleInput[]>('captionDrafts', { required: true })
const emit = defineEmits<{
  propose: []; restart: []; reset: []; preview: []; 'stop-caption-preview': []; apply: []; discard: []
}>()
const instructionElement = ref<HTMLTextAreaElement | null>(null)
// 从生成记录切入修改方案时，由父页面切换页签后调用。
defineExpose({ focusInstruction: () => instructionElement.value?.focus() })
</script>

<template>
<section class="agent-panel">
  <div class="agent-intro-icon"><EditorIcon name="sparkles" /></div>
  <h3>Agent 编辑助手</h3>
  <p class="trim-note">
    可裁剪片段或成片、添加字幕，也可为已保存项目生成一个新的5秒片段。空项目无需先上传视频。创作需要单独确认，成功后再追加到视频轨末尾；原文件不变，追加可撤销，保存可恢复。
  </p>
  <section v-if="agent.clarifications.length" class="agent-clarifications">
    <div v-for="(turn, index) in agent.clarifications" :key="index">
      <p class="trim-note">你：{{ turn.instruction }}</p>
      <p class="agent-trim-message">{{ turn.reply }}</p>
    </div>
    <p class="trim-note">{{ agent.clarificationLimitReached ? '已达到4轮澄清，请重新开始并合并描述需求。' : '可在下方直接补充，已保留上面的问答。' }}切换编辑目标或修改工程会结束本次澄清；刷新不保留。</p>
    <button type="button" @click="emit('restart')">重新开始</button>
  </section>
  <section v-if="agent.generationSource" class="agent-generation-reference">
    <strong>基于指定生成方案重新创作</strong>
    <p>来源：记录 {{ agent.generationSource.id.slice(-6) }} · {{ agent.generationSource.ratio }}</p>
    <details><summary>查看原生成方案</summary><p>{{ agent.generationSource.prompt }}</p></details>
    <p>请在下方填写修改要求。引用的是文字方案，不是视频画面；新结果不会覆盖原视频或时间线。</p>
    <button type="button" @click="emit('reset')">取消引用</button>
  </section>
  <form class="agent-trim-form" @submit.prevent="emit('propose')">
    <slot name="first-frame" />
    <label for="trim-instruction">描述编辑要求</label>
    <textarea
      id="trim-instruction"
      ref="instructionElement"
      v-model="instruction"
      rows="4"
      maxlength="1000"
      :placeholder="agent.generationSource ? '例如：动作改成慢跑，风格改成动画，先给方案' : '例如：生成一个5秒的小狗追球结尾，原有内容不要动'"
      :disabled="!canAskAgent || interacting"
    ></textarea>
    <button
      type="submit"
      :disabled="
        !canAskAgent ||
        interacting ||
        agent.isPlanning ||
        agent.isFirstFrameBlocked ||
        agent.clarificationLimitReached ||
        !instruction.trim()
      "
    >
      {{ agent.isPlanning ? '正在整理建议……' : agent.clarifications.length ? '继续补充' : '请求编辑建议' }}
    </button>
    <p class="trim-note">请求会调用文本模型；按内容裁剪或画面配文时 Agent 可按需读取所选视频（MP4，最大20MB），可能消耗理解额度。每次最多读取一次，失败不自动重试。画面配文不是逐字语音字幕。编辑建议点击应用才修改工程，新片段点击确认才生成。{{ contextHint }}</p>
  </form>
  <p v-if="agent.error" class="trim-error">{{ agent.error }}</p>
  <details v-if="agent.observation" class="agent-video-observation">
    <summary>Agent 已读取所选视频 · 查看判断依据</summary>
    <p>分析范围：原素材 {{ agent.observation.range.start.toFixed(2) }} ～ {{ agent.observation.range.end.toFixed(2) }} 秒</p>
    <p class="agent-trim-message">{{ agent.observation.content }}</p>
    <p class="trim-note">时间为 AI 估计，请先预览核对。读取视频本身不修改工程；只有应用建议才提交编辑，之后仍可撤销或微调。</p>
  </details>
  <p v-if="agent.message && !agent.clarifications.length" class="agent-trim-message">{{ agent.message }}</p>
  <section v-if="agent.pending" class="agent-trim-proposal">
    <h4>{{ agent.pending.proposal.kind === 'trim_video' ? '裁剪建议' : agent.pending.proposal.kind === 'trim_project' ? '成片裁剪建议' : agent.pending.proposal.kind === 'trim_project_with_subtitle' ? '组合编辑建议' : agent.pending.proposal.kind === 'add_video_captions' ? '画面配文草稿' : '添加字幕建议' }}</h4>
    <template v-if="agent.pending.proposal.kind === 'trim_video'">
    <p>
      原范围：{{ agent.pending.snapshot.range.start.toFixed(2) }} ～
      {{ agent.pending.snapshot.range.end.toFixed(2) }} 秒
    </p>
    <p>
      建议范围：{{ agent.pending.proposal.range.start.toFixed(2) }} ～
      {{ agent.pending.proposal.range.end.toFixed(2) }} 秒
    </p>
    </template>
    <template v-else-if="agent.pending.proposal.kind === 'trim_project_with_subtitle'">
      <ol class="agent-combined-steps">
        <li>先保留原成片 {{ agent.pending.proposal.range.start.toFixed(2) }} ～ {{ agent.pending.proposal.range.end.toFixed(2) }} 秒，三轨一起截取并前移。</li>
        <li>再在裁剪后新成片 {{ agent.pending.proposal.subtitle.start.toFixed(2) }} ～ {{ agent.pending.proposal.subtitle.end.toFixed(2) }} 秒添加字幕：{{ agent.pending.proposal.subtitle.text }}</li>
      </ol>
      <p class="trim-note">字幕使用裁剪后的新时间；两步全部合法才一次提交，一次撤销恢复。范围内没有实际内容或字幕越界/满额，整组不执行。</p>
    </template>
    <template v-else-if="agent.pending.proposal.kind === 'trim_project'">
      <p>原成片时长：{{ agent.pending.snapshot.timeline.duration.toFixed(2) }} 秒</p>
      <p>保留成片范围：{{ agent.pending.proposal.range.start.toFixed(2) }} ～ {{ agent.pending.proposal.range.end.toFixed(2) }} 秒</p>
      <p class="trim-note">视频、字幕和音乐一起截取并前移，保留区间起点变为0；一次撤销恢复三轨。不保留末尾纯空白。</p>
    </template>
    <template v-else-if="agent.pending.proposal.kind === 'add_video_captions'">
      <p class="trim-note">下方均为成片时间。可修改文字和时间，预览不入轨；应用后整组只需一次撤销。已有字幕保留，重叠时会一起显示。</p>
      <fieldset v-for="(draft, index) in captionDrafts" :key="index" class="agent-caption-draft"
        :disabled="agent.pending.status !== 'pending' || agent.isStale || interacting">
        <legend>字幕 {{ index + 1 }}</legend>
        <label>文案<textarea v-model="draft.text" rows="2" maxlength="200"></textarea></label>
        <div class="agent-caption-times">
          <label>开始（秒）<input v-model.number="draft.start" type="number" min="0" step="0.1"></label>
          <label>结束（秒）<input v-model.number="draft.end" type="number" min="0" step="0.1"></label>
        </div>
      </fieldset>
      <p v-if="agent.captionDraftError" class="trim-error">{{ agent.captionDraftError }}</p>
    </template>
    <template v-else>
      <p>字幕文案：{{ agent.pending.proposal.subtitle.text }}</p>
      <p>成片时间：{{ agent.pending.proposal.subtitle.start.toFixed(2) }} ～ {{ agent.pending.proposal.subtitle.end.toFixed(2) }} 秒</p>
      <p class="trim-note">新增一条独立字幕，默认白色36号，不覆盖已有字幕。</p>
    </template>
    <template v-if="agent.pending.status === 'pending'">
      <p v-if="agent.isStale" class="trim-error">
        编辑状态已变化，旧建议已过期，请重新请求。
      </p>
      <p v-else class="trim-note">尚未应用，不改变正式内容或增加撤销记录。</p>
      <div class="agent-trim-actions">
        <button
          v-if="agent.pending.proposal.kind === 'trim_video' || agent.pending.proposal.kind === 'add_video_captions'"
          type="button"
          :disabled="!agent.canUseProposal"
          @click="emit('preview')"
        >
          {{ agent.pending.proposal.kind === 'add_video_captions' ? '预览字幕' : '预览建议区间' }}
        </button>
        <button v-if="agent.isPreviewingCaptions" type="button" @click="emit('stop-caption-preview')">结束字幕预览</button>
        <button
          type="button"
          :disabled="!agent.canUseProposal"
          @click="emit('apply')"
        >
          {{ agent.pending.proposal.kind === 'add_video_captions' ? '应用全部字幕' : '应用建议' }}
        </button>
        <button type="button" @click="emit('discard')">放弃建议</button>
      </div>
    </template>
    <p v-else-if="agent.pending.status === 'discarded'" class="trim-note">
      已放弃，正式内容未因这条建议改变。
    </p>
    <template v-else>
      <p class="trim-note">这条建议已处理；可通过“撤销编辑”恢复修改，保存项目后可再次打开。</p>
      <p v-if="agent.hasEditedAfterApply" class="trim-note">
        此后编辑状态已发生变化（可能已撤销）；以下只记录那次应用的结果。
      </p>
    </template>
    <p v-if="agent.isSummarizing" class="trim-note">正在根据本次执行回执整理说明……</p>
    <p v-if="agent.summary" class="agent-trim-message">{{ agent.summary }}</p>
    <p v-if="agent.summaryError" class="trim-error">{{ agent.summaryError }}</p>
  </section>
  <slot name="generations" />
</section>
</template>

<style scoped>
button,
input,
textarea {
  font: inherit;
}
button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  cursor: pointer;
  transition:
    background 0.15s,
    color 0.15s,
    border-color 0.15s;
}
button:disabled {
  cursor: not-allowed;
  opacity: 0.38;
}
button:focus-visible,
input:focus-visible,
textarea:focus-visible {
  outline: 2px solid #40bad2;
  outline-offset: 3px;
}
.agent-intro-icon {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  background: #ecf8fc;
  color: #169eb9;
  border-radius: 10px;
  margin-bottom: 14px;
}
.agent-panel h3 {
  font-size: 15px;
  font-weight: 600;
  margin: 0 0 10px;
}
.agent-video-observation { margin: 14px 0; padding: 12px; border: 1px solid #dbeaf0; border-radius: 9px; background: #f7fcfe; }
.agent-video-observation summary { color: #168da7; cursor: pointer; font-size: 12px; }
.agent-video-observation > p { font-size: 12px; line-height: 1.8; overflow-wrap: anywhere; }
.agent-generation-reference {
  margin: 14px 0;
  padding: 12px;
  border: 1px solid #cbe6ef;
  border-radius: 8px;
  background: #f2fafc;
  color: #44657b;
  font-size: 12px;
  line-height: 1.8;
}
.agent-generation-reference p { margin: 6px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.agent-generation-reference summary { cursor: pointer; }
.agent-generation-reference button { border: 0; background: transparent; color: #168daa; padding: 0; cursor: pointer; }
.agent-caption-draft { margin: 12px 0; padding: 10px; border: 1px solid #dbeaf0; border-radius: 8px; }
.agent-caption-draft legend { color: #168da7; font-size: 12px; }
.agent-caption-draft label { display: flex; flex-direction: column; gap: 5px; font-size: 12px; color: #64748b; }
.agent-caption-draft textarea, .agent-caption-draft input { box-sizing: border-box; width: 100%; min-width: 0; padding: 7px; border: 1px solid #dbe3ec; border-radius: 5px; font: inherit; color: #243b53; background: white; }
.agent-caption-times { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 8px; }
.agent-trim-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 22px;
}
.agent-trim-form > label {
  font-size: 11px;
  color: #63758a;
}
.agent-trim-form textarea {
  width: 100%;
  min-height: 110px;
  padding: 12px;
  border: 1px solid #dfe7ee;
  border-radius: 8px;
  background: #f9fbfc;
  color: #33485c;
  resize: vertical;
  line-height: 1.8;
}
.agent-trim-form textarea::placeholder {
  color: #a1adb9;
}
.agent-trim-form > button {
  height: 35px;
  background: #119ebc;
  border: 0;
  border-radius: 6px;
  color: #fff;
}
.agent-clarifications {
  margin: 14px 0;
  padding-bottom: 14px;
  border-bottom: 1px solid #e5eef3;
}
.agent-trim-proposal {
  margin-top: 18px;
  padding: 13px;
  background: #f0f9fc;
  border: 1px solid #d7edf3;
  border-radius: 8px;
}
.agent-trim-proposal h4 {
  margin: 0 0 10px;
  font-size: 12px;
}
.agent-trim-proposal p,
.agent-trim-message {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 11px;
  line-height: 1.8;
}
.agent-trim-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 12px;
}
.agent-trim-actions button,
.agent-clarifications > button {
  padding: 6px 8px;
  border: 1px solid #c8e2ec;
  color: #20849e;
  background: #fff;
  border-radius: 5px;
  font-size: 11px;
}
.agent-trim-actions button:nth-child(2) {
  background: #149db7;
  color: #fff;
  border-color: #149db7;
}
.trim-note {
  color: #94a0ad;
  font-size: 11px;
  line-height: 1.9;
  margin: 8px 0;
}
.trim-error {
  color: #ca5961;
  font-size: 11px;
  line-height: 1.7;
  margin: 0;
}
</style>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ElDropdown, ElDropdownMenu, ElDropdownItem } from 'element-plus'
// 只加载输入框实际使用的组件样式，不在应用入口引入整套主题。
import 'element-plus/es/components/dropdown/style/css'
import 'element-plus/es/components/dropdown-menu/style/css'
import 'element-plus/es/components/dropdown-item/style/css'
const props = defineProps<{
  disabled?: boolean
  compact?: boolean // 创建页用紧凑布局；首页仍保留原来的大输入框。
  firstFrameUrl?: string // 已保存的本对话首帧；新选文件优先于它。
  firstFrameSource?: string // 父页面根据资产ID找到的参考图来源，不在输入框复制图片状态。
  videoReferenceLabel?: string // 引用方案不是视频编辑或参考视频输入。
  imageRevisionLabel?: string // 明确修改哪张参考图；点击入口本身不生成。
  imageReplyOptions?: { turnId: string; label: string }[] // 待采用任务列表，选择只是上下文，不是确认。
  showExecutionOptions?: boolean // 只在创建页展示，首页保持原输入框。
}>()
const prompt = ref('')
const promptInput = ref<HTMLTextAreaElement | null>(null)
const creationMode = ref<'agent' | 'video'>('agent')//创作模式，默认 Agent 模式
const executionMode = ref<'stepwise' | 'autonomous'>('stepwise')
const imageReplyTarget = ref('')
const isImageReply = computed(() => creationMode.value === 'agent' && Boolean(props.imageReplyOptions?.length))
watch(() => props.imageReplyOptions, options => {
    if (!options?.some(option => option.turnId === imageReplyTarget.value)) imageReplyTarget.value = ''
})
const isAutonomous = computed(() => props.showExecutionOptions && creationMode.value === 'agent' && executionMode.value === 'autonomous')
const autonomyAccepted = ref(false)
const selectedImage=ref<File|null>(null)//提交给后端的文件
const imageInput = ref<HTMLInputElement | null>(null)
const imageUrl = ref('')//浏览器中的预览地址
const imageName = ref('')//页面显示的文件名
const imageError = ref('')
const imageReady = ref(false)
const canSubmit = computed(
    // 文本必填；选了图片就必须可读取且尺寸合法，不能带着错误退回纯文本生成。
    () => !props.disabled && Boolean(prompt.value.trim()) && (isImageReply.value ||
        ((!isAutonomous.value || autonomyAccepted.value) && !imageError.value && (!selectedImage.value || imageReady.value)))
)

type VideoRatio='16:9'| '9:16' | '1:1'
const videoRatio=ref<VideoRatio>('16:9')
// 改了目标或输入图后，不能把之前勾选的授权套到新内容上。
watch([prompt, videoRatio, selectedImage, executionMode, () => props.firstFrameUrl, () => props.videoReferenceLabel, () => props.imageRevisionLabel], () => { autonomyAccepted.value = false })

function removeImage() {
    if (imageUrl.value) URL.revokeObjectURL(imageUrl.value)
    imageUrl.value = ''
    imageName.value = ''
    imageError.value = ''
    selectedImage.value=null
    imageReady.value = false
}

function selectImage(event: Event) {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    input.value = ''
    if (!file) return
    imageError.value = ''
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
        imageError.value = '请选择 JPG、PNG 或 WebP 图片。'
        return
    }
    if (file.size > 10 * 1024 * 1024) {
        imageError.value = '图片不能超过 10 MB。'
        return
    }
    removeImage()
    // 本地新文件替换之前保存的首帧；取消文件后也不悄悄恢复旧图。
    emit('removeFirstFrame')
    selectedImage.value=file
    imageUrl.value = URL.createObjectURL(file)
    imageName.value = file.name
}

function handleImageError() {
    removeImage()
    imageError.value = '图片无法读取，请重新选择。'
}

function checkImageSize(event: Event) {
    const image = event.target as HTMLImageElement
    const { naturalWidth: width, naturalHeight: height } = image
    if (Math.min(width, height) < 300 || Math.max(width, height) > 6000 || width / height < 0.4 || width / height > 2.5) {
        imageError.value = '图片宽高须在300～6000px之间，宽高比在0.4～2.5之间。'
        imageReady.value = false
        return
    }
    imageError.value = ''
    imageReady.value = true
}

// 上传或轮次保存失败时让用户修正后再发；不会自动重试视频生成。
function restoreInput(data: { prompt: string; image: File | null; mode: 'agent' | 'video'; ratio: VideoRatio; executionMode?: 'stepwise' | 'autonomous' }) {
    autonomyAccepted.value = false
    prompt.value = data.prompt
    creationMode.value = data.mode
    videoRatio.value = data.ratio
    executionMode.value = data.executionMode ?? 'stepwise'
    removeImage()
    if (data.image) {
        selectedImage.value = data.image
        imageName.value = data.image.name
        imageUrl.value = URL.createObjectURL(data.image)
    }
}
// 从历史卡片选图时只清本地文件，不清文字、模式或比例，也不触发提交。
function useSavedFirstFrame() {
    removeImage()
    promptInput.value?.focus()
}
// 通过Agent合并“原方案＋用户反馈”；不把反馈单独当作直接生成提示词。
function beginVideoReference(ratio: VideoRatio) {
    useSavedFirstFrame()
    creationMode.value = 'agent'
    videoRatio.value = ratio
}
function beginImageReply(turnId: string) {
    useSavedFirstFrame()
    creationMode.value = 'agent'
    imageReplyTarget.value = turnId
}
defineExpose({ restoreInput, useSavedFirstFrame, beginVideoReference, beginImageReply })

const modeLabel = computed(() => (creationMode.value === 'agent' ? 'Agent 模式' : '视频生成'))
const placeholder = computed(() =>
    isImageReply.value
        ? '例如：就用这张图，按原方案生成视频。单纯评价不会执行……'
        : props.imageRevisionLabel
        ? '只需填写修改意见，例如：球换成足球，小狗和背景尽量保持不变……'
        : creationMode.value === 'agent'
        ? '描述想生成的视频，或说明“先给方案、暂不生成”……'
        : '描述你希望图片如何动起来，例如：镜头缓慢推进，微风吹动树叶，阳光穿过树梢……'
)

function selectMode(mode: 'agent' | 'video') {
    if ((props.videoReferenceLabel || props.imageRevisionLabel) && mode === 'video') return
    creationMode.value = mode
}
function handlePromptKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault()
        submitCreation()
    }
}

const emit=defineEmits<{
    removeFirstFrame: []
    removeVideoReference: []
    removeImageRevision: []
    dismissImageReply: []
    submit:[
        data:{
            prompt:string
            mode:'agent'|'video'
            image:File | null
            ratio:VideoRatio
            executionMode?: 'autonomous'
            autonomyConsent?: 'one_image_one_video_5s'
            imageReply?: true
            replyImageTurnId?: string
        }
    ]
}>()

function submitCreation(){
    if(!canSubmit.value) return  //当false时不能提交

    emit('submit',{
        prompt:prompt.value.trim(),
        mode:creationMode.value,
        image:isImageReply.value ? null : selectedImage.value,
        ratio:videoRatio.value,
        ...(isImageReply.value ? { imageReply: true as const,
            replyImageTurnId: props.imageReplyOptions!.length === 1 ? props.imageReplyOptions![0]!.turnId : imageReplyTarget.value || undefined }
            : isAutonomous.value ? { executionMode: 'autonomous' as const, autonomyConsent: 'one_image_one_video_5s' as const } : {}),
    })
    prompt.value=''
    removeImage()
}

//这样传在组件销毁时执行
onBeforeUnmount(removeImage)
</script>

<template>
  <div class="prompt-composer" :class="{ 'is-compact': compact }">
    <div v-if="isImageReply" class="video-reference-input image-reply-input">
      <div><strong>回复待采用参考图</strong><span>只继续原任务，不开启新创作；意图识别计入原任务4次上限。单纯评价不会执行。</span>
        <span v-if="imageReplyOptions!.length === 1">{{ imageReplyOptions![0]!.label }}</span>
        <select v-else v-model="imageReplyTarget" :disabled="disabled" class="image-reply-select">
          <option value="">有多张图片，请明确选择</option>
          <option v-for="option in imageReplyOptions" :key="option.turnId" :value="option.turnId">{{ option.label }}</option>
        </select>
      </div>
      <button type="button" :disabled="disabled" @click="emit('dismissImageReply')">退出回复，开始新创作</button>
    </div>
    <div v-if="imageRevisionLabel" class="video-reference-input image-revision-input">
      <div><strong>修改参考图：{{ imageRevisionLabel }}</strong><span>只需填写修改意见，沿用原视频要求和默认比例。发送后停止旧待确认流程，并按本次授权开启新一轮；新图仍需确认采用。</span></div>
      <button type="button" :disabled="disabled" @click="emit('removeImageRevision')">取消修改</button>
    </div>
    <div v-if="videoReferenceLabel" class="video-reference-input">
      <div><strong>引用视频方案：{{ videoReferenceLabel }}</strong><span>结合原生成要求继续创作，不是修改原视频画面。取消引用后可切换直接生成。</span></div>
      <button type="button" :disabled="disabled" title="只取消方案引用；首帧图片可单独移除" @click="emit('removeVideoReference')">取消引用</button>
    </div>
    <div class="composer-body">
      <div v-if="!isImageReply" class="reference-area">
        <input
          ref="imageInput"
          class="file-input"
          type="file"
          accept="image/jpeg,image/png,image/webp"
          :disabled="disabled"
          @change="selectImage"
        />
        <button
          class="reference-button"
          type="button"
          title="参考图片可选 · JPG / PNG / WebP · 最大10MB"
          :disabled="disabled"
          @click="imageInput?.click()"
        >
          <img v-if="imageUrl" :src="imageUrl" @load="checkImageSize" @error="handleImageError" />
          <img v-else-if="firstFrameUrl" :src="firstFrameUrl" alt="当前沿用的首帧图片" />
          <template v-else
            ><span class="reference-plus">＋</span
            ><span>参考图片</span></template
          >
        </button>
        <button
          v-if="imageUrl || firstFrameUrl || imageError"
          class="remove-image"
          type="button"
          :disabled="disabled"
          @click="removeImage(); emit('removeFirstFrame')"
        >
          ×
        </button>
        <span v-if="imageName" class="reference-name">{{ imageName }}</span>
      </div>
      <textarea
        ref="promptInput"
        v-model="prompt"
        class="prompt-input"
        maxlength="500"
        :placeholder="placeholder"
        @keydown="handlePromptKeydown"
      ></textarea>
    </div>
    <p v-if="!isImageReply && !imageUrl && firstFrameUrl && firstFrameSource" class="first-frame-source">
      首帧来源：{{ firstFrameSource }}。选择图片不会生成，发送后才按本次需求处理。
    </p>
    <p v-if="!isImageReply && (!compact || imageUrl || firstFrameUrl)" class="image-hint">
      {{
        imageUrl || firstFrameUrl
          ? "当前首帧 · 后续消息沿用，可替换或移除 · 按所选比例适配，可能裁切"
          : "请选择 1 张参考图片 · JPG / PNG / WebP · 最大 10 MB"
      }}
    </p>
    <p v-if="imageError && !isImageReply" class="image-error">{{ imageError }}</p>
    <div v-if="!isImageReply && showExecutionOptions && creationMode === 'agent'" class="execution-options">
      <span>执行方式</span>
      <button type="button" :class="{ 'is-active': executionMode === 'stepwise' }" :disabled="disabled || Boolean(imageRevisionLabel)" @click="executionMode = 'stepwise'">逐步确认</button>
      <button type="button" :class="{ 'is-active': executionMode === 'autonomous' }" :disabled="disabled" @click="executionMode = 'autonomous'">自主执行</button>
    </div>
    <div v-if="isAutonomous && !isImageReply" class="autonomy-preview">
      <strong>自主执行 · 本次授权范围</strong>
      <div class="autonomy-limits"><span>按需生成至多1张图</span><span>1个5秒视频 · {{ videoRatio }}</span><span>不自动付费重试</span></div>
      <p>需要新参考图时直接生图，不再单独询问；图生成后等你确认采用再生成视频。不需要新图则直接生成视频，含按需图片/视频理解和收尾最多4次模型调用。</p>
      <label class="autonomy-consent"><input v-model="autonomyAccepted" type="checkbox" :disabled="disabled" />我授权本次范围内自动执行，图片、视频及模型调用可能消耗额度。</label>
    </div>
    <p v-if="creationMode === 'agent' && !isImageReply" class="image-hint">Agent可按需读取当前参考图或本对话视频，沟通阶段每类最多一次；普通模式本轮只选择一类读取。生成后可再核对视频一次，可能消耗额度。普通结果交付至多3次文本/理解调用，自主决策/理解/收尾合计最多4次，图/视频生成另按授权计费；预算不足跳过核对，不自动重新生成。</p>
    <p v-if="creationMode === 'agent' && !isImageReply && !isAutonomous" class="image-hint">
      明确要求生成视频时，将直接生成1个5秒视频（比例{{
        videoRatio
      }}，可能消耗额度）；仅看方案请说明。
    </p>

    <div class="composer-toolbar">
      <div class="creation-settings">
        <ElDropdown
          trigger="click"
          placement="bottom-start"
          @command="selectMode"
        >
          <button class="mode-trigger" type="button">
            <svg viewBox="0 0 24 24">
              <rect x="3" y="5" width="14" height="14" rx="4" />
              <path d="m17 10 4-3v10l-4-3M8 9l5 3-5 3z" />
            </svg>
            {{ modeLabel }}
            <svg class="mode-chevron" viewBox="0 0 24 24">
              <path d="m7 10 5 5 5-5" />
            </svg>
          </button>
          <template #dropdown>
            <ElDropdownMenu>
              <li class="mode-menu-heading">创作类型</li>
              <ElDropdownItem command="agent">
                <span class="mode-option"
                  >Agent 模式
                  <span v-if="creationMode === 'agent'">✓</span></span
                >
              </ElDropdownItem>
              <ElDropdownItem command="video" :disabled="Boolean(videoReferenceLabel || imageRevisionLabel)">
                <span class="mode-option"
                  >视频生成 <span v-if="creationMode === 'video'">✓</span></span
                >
              </ElDropdownItem>
            </ElDropdownMenu>
          </template>
        </ElDropdown>
        <select v-if="!isImageReply" v-model="videoRatio" class="ratio-select">
          <option value="16:9">16:9</option>
          <option value="9:16">9:16</option>
          <option value="1:1">1:1</option>
        </select>
        <span v-if="creationMode === 'agent'" class="setting-chip"
          >{{ isImageReply ? '继续原任务' : '按需规划与生成' }}</span
        >
      </div>

      <div class="composer-actions">
        <span class="character-count">{{ prompt.length }}/500</span>
        <button
          class="start-button"
          type="button"
          :title="isImageReply ? '回复待确认参考图' : isAutonomous ? '按本次授权范围开始创作' : '发送'"
          :disabled="!canSubmit"
          @click="submitCreation"
        >
          <svg viewBox="0 0 24 24">
            <path d="m6 12 6-6 6 6m-6-6v12" />
          </svg>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.prompt-composer {
  width: min(100%, 1200px);
  min-height: 176px;
  padding: 20px 16px 14px;
  margin: 0;
  background: var(--color-bg-panel);
  border: 1px solid var(--color-border);
  border-radius: 24px;
  box-shadow: 0 5px 24px rgb(30 45 70 / 4%);
  transition:
    border-color 160ms ease,
    box-shadow 160ms ease;
}

.prompt-composer:focus-within {
  border-color: rgb(18 168 232 / 55%);
  box-shadow:
    0 12px 36px rgb(30 45 70 / 8%),
    0 0 0 3px rgb(18 168 232 / 8%);
}

.prompt-input {
  display: block;
  width: 100%;
  min-height: 104px;
  padding: 0 8px;
  font-size: 14px;
  color: var(--color-text-primary);
  line-height: 1.7;
  resize: none;
  background: transparent;
  border: 0;
  outline: none;
}
.video-reference-input { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; padding: 10px 12px; background: #f0f9fc; border: 1px solid #d5edf4; border-radius: 10px; color: #287a92; font-size: 12px; }
.video-reference-input div { min-width: 0; }
.video-reference-input strong, .video-reference-input span { display: block; overflow-wrap: anywhere; line-height: 1.6; }
.video-reference-input span { margin-top: 3px; color: #8296a3; }
.video-reference-input button { flex-shrink: 0; background: transparent; border: 0; color: #37829a; cursor: pointer; }
.execution-options { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin: 0 0 12px 8px; color: #8291a2; font-size: 12px; }
.execution-options > span { margin-right: 4px; }
.execution-options button { padding: 6px 10px; border: 1px solid #e3eaf0; border-radius: 7px; background: #fff; color: #73859a; cursor: pointer; }
.execution-options button.is-active { border-color: #bce3ed; background: #f0fafc; color: #1583a6; }
.execution-options button:disabled { opacity: .5; cursor: not-allowed; }
.execution-options small { margin-left: 3px; color: #8998a9; font-size: 10px; }
.autonomy-preview { margin: 0 0 12px 8px; padding: 11px 13px; border: 1px solid #d8eaf1; border-radius: 9px; background: #f5fafc; color: #32758c; font-size: 12px; }
.autonomy-limits { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
.autonomy-limits span { padding: 3px 7px; border-radius: 5px; background: #e9f3f7; }
.autonomy-preview p { margin: 8px 0 0; color: #7c8fa1; line-height: 1.7; }
.autonomy-consent { display: flex; align-items: flex-start; gap: 7px; margin-top: 9px; line-height: 1.7; cursor: pointer; }
.autonomy-consent input { margin-top: 4px; accent-color: #1583a6; }

.composer-body {
  display: flex;
  gap: 16px;
  text-align: left;
}

.composer-body .prompt-input {
  flex: 1;
  min-width: 0;
}

.reference-area {
  position: relative;
  width: 76px;
  flex: 0 0 76px;
  margin: 0 4px 12px;
}

.file-input {
  display: none;
}

.reference-button {
  display: flex;
  width: 76px;
  height: 80px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 0;
  color: #727d89;
  background: #f6f7f9;
  border: 1px dashed #d7dce3;
  border-radius: 10px;
  overflow: hidden;
  font-size: 11px;
}

.reference-button:hover {
  border-color: var(--color-primary);
  background: #effaff;
}
.reference-plus {
  font-size: 24px;
}
.reference-button img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.reference-name {
  display: block;
  margin-top: 5px;
  font-size: 10px;
  color: #727d89;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.remove-image {
  position: absolute;
  top: -7px;
  right: -7px;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 2px solid white;
  border-radius: 50%;
  background: #374151;
  color: white;
}
.image-hint,
.image-error {
  margin: 0 0 12px 8px;
  text-align: left;
  font-size: 12px;
  color: #727d89;
}
.image-error {
  color: #b42318;
}
.first-frame-source {
  margin: 0 0 10px 8px;
  color: #1583a6;
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.prompt-input::placeholder {
  color: #a3a9b3;
}

.composer-toolbar,
.composer-actions,
.creation-settings {
  display: flex;
  align-items: center;
}

.composer-toolbar {
  justify-content: space-between;
  gap: 16px;
}

.creation-settings {
  gap: 8px;
}

.setting-chip {
  padding: 7px 11px;
  color: var(--color-text-secondary);
  font-size: 12px;
  line-height: 1;
  background: #fafafa;
  border: 1px solid var(--color-border);
  border-radius: 8px;
}

.mode-trigger {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 36px;
  padding: 0 12px;
  font-size: 13px;
  color: #078ec8;
  background: #f0f3f5;
  border: 0;
  border-radius: 8px;
}

.mode-trigger:hover {
  background: #e8f4fa;
}

.mode-trigger svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.5;
  stroke-linejoin: round;
}

.mode-trigger .mode-chevron {
  width: 12px;
}

.mode-menu-heading {
  padding: 8px 16px;
  color: #8a9099;
  font-size: 12px;
  list-style: none;
}

.mode-option {
  display: flex;
  justify-content: space-between;
  width: 160px;
  padding: 7px 0;
}

.composer-actions {
  gap: 12px;
}

.character-count {
  color: #9aa1ac;
  font-size: 12px;
}

.start-button {
  display: flex;
  width: 36px;
  height: 36px;
  align-items: center;
  justify-content: center;
  color: white;
  background: var(--color-primary);
  border: 0;
  border-radius: 50%;
  transition:
    transform 160ms ease,
    background-color 160ms ease;
}

.start-button:not(:disabled):hover {
  background: #0798d5;
  transform: translateY(-1px);
}

.start-button:disabled {
  color: #afb4bc;
  cursor: not-allowed;
  background: #e7e9ed;
}

.start-button svg {
  width: 21px;
  height: 21px;
  fill: none;
  stroke: currentcolor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.ratio-select {
  height: 36px;
  padding: 0 10px;
  color: #4b5563;
  font-size: 13px;
  background: #f0f3f5;
  border: 0;
  border-radius: 8px;
  outline: none;
}

/* 只收紧创建页的视觉尺寸，不改变提交、图片校验或付费授权规则。 */
.is-compact {
  width: 100%;
  min-height: 0;
  padding: 16px;
  border-radius: 18px;
  box-shadow: 0 6px 24px rgb(30 45 70 / 5%);
}
.is-compact .composer-body {
  gap: 12px;
}
.is-compact .prompt-input {
  min-height: 62px;
  padding: 1px 0;
  font-size: 14px;
}
.is-compact .reference-area {
  width: 58px;
  flex-basis: 58px;
  margin: 0 2px 8px 0;
}
.is-compact .reference-button {
  width: 58px;
  height: 58px;
  gap: 1px;
  font-size: 10px;
  background: #f7fafc;
}
.is-compact .reference-plus {
  font-size: 21px;
}
.is-compact .image-hint {
  margin: 3px 0 10px;
  font-size: 11px;
  line-height: 1.6;
}
.is-compact .image-error {
  margin-left: 0;
}
.is-compact .mode-trigger,
.is-compact .ratio-select {
  min-height: 32px;
  height: 32px;
  background: #f1f6f9;
}
.is-compact .start-button {
  width: 34px;
  height: 34px;
  border-radius: 10px;
}
.is-compact .setting-chip {
  background: transparent;
  border: 0;
  padding-left: 3px;
}
</style>

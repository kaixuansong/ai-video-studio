<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { ElDropdown, ElDropdownMenu, ElDropdownItem } from 'element-plus'
import { useRouter } from 'vue-router'
import AppSidebar from '@/components/AppSidebar.vue'


const router = useRouter()
const prompt = ref('')
const creationMode = ref<'agent' | 'video'>('agent')//创作模式，默认 Agent 模式
const videoMode = ref<'text' | 'image'>('text')//选择文生视频还是图生视频
const imageInput = ref<HTMLInputElement | null>(null)
const imageUrl = ref('')
const imageName = ref('')
const imageError = ref('')
const needsImage = computed(() => creationMode.value === 'video' && videoMode.value === 'image')
const canSubmit = computed(
  //有文本且有图片 或者 有文本且是文生视频
  () => Boolean(prompt.value.trim()) && (!needsImage.value || Boolean(imageUrl.value)),
)

function removeImage() {
  if (imageUrl.value) URL.revokeObjectURL(imageUrl.value)
  imageUrl.value = ''
  imageName.value = ''
  imageError.value = ''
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
  imageUrl.value = URL.createObjectURL(file)
  imageName.value = file.name
}

function handleImageError() {
  removeImage()
  imageError.value = '图片无法读取，请重新选择。'
}

const modeLabel = computed(() => (creationMode.value === 'agent' ? 'Agent 模式' : '视频生成'))
const placeholder = computed(() =>
  creationMode.value === 'agent'
    ? '描述你的创意和成片目标，让 Agent 帮你规划分镜、生成视频与配乐……'
    : needsImage.value
      ? '描述你希望图片如何动起来，例如：镜头缓慢推进，微风吹动树叶，阳光穿过树梢……'
      : '描述视频中的主体、场景和镜头运动，例如：一辆银色跑车驶过雨后的城市街道……',
)

function selectMode(mode: 'agent' | 'video') {
  creationMode.value = mode
}

function startCreation() {
  const normalizedPrompt = prompt.value.trim()

  if (!canSubmit.value) return

  sessionStorage.setItem(
    'creation-draft',
    JSON.stringify({
      prompt: normalizedPrompt,
      mode: creationMode.value === 'agent' ? 'agent' : videoMode.value,
    }),
  )

  void router.push('/create')
}

function handlePromptKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    startCreation()
  }
}
//这样传在组件销毁时执行
onBeforeUnmount(removeImage)
</script>

<template>
  <div class="home-page">
    
    <AppSidebar></AppSidebar>

    <div class="workspace">
      <main class="home-content">
        <section class="creation-hero">
          <h1 id="creation-title" class="hero-title">
            用<span>{{ modeLabel }}</span
            >，让创意动起来
          </h1>

          <div class="prompt-composer">
            <div class="composer-body">
              <div v-if="needsImage" class="reference-area">
                <input
                  ref="imageInput"
                  class="file-input"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  @change="selectImage"
                />
                <button
                  class="reference-button"
                  type="button"
                  @click="imageInput?.click()"
                >
                  <img
                    v-if="imageUrl"
                    :src="imageUrl"
                    @error="handleImageError"
                  />
                  <template v-else
                    ><span class="reference-plus">＋</span><span>参考图片</span></template
                  >
                </button>
                <button
                  v-if="imageUrl"
                  class="remove-image"
                  type="button"
                  @click="removeImage"
                >
                  ×
                </button>
                <span v-if="imageName" class="reference-name">{{
                  imageName
                }}</span>
              </div>
              <textarea
                v-model="prompt"
                class="prompt-input"
                maxlength="500"
                :placeholder="placeholder"
                @keydown="handlePromptKeydown"
              ></textarea>
            </div>
            <p v-if="needsImage" class="image-hint">
              {{
                imageUrl
                  ? '点击缩略图可替换 · 仅本地预览'
                  : '请选择 1 张参考图片 · JPG / PNG / WebP · 最大 10 MB'
              }}
            </p>
            <p v-if="needsImage && imageError" class="image-error">{{ imageError }}</p>

            <div class="composer-toolbar">
              <div class="creation-settings">
                <ElDropdown trigger="click" placement="bottom-start" @command="selectMode">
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
                          >Agent 模式 <span v-if="creationMode === 'agent'">✓</span></span
                        >
                      </ElDropdownItem>
                      <ElDropdownItem command="video">
                        <span class="mode-option"
                          >视频生成 <span v-if="creationMode === 'video'">✓</span></span
                        >
                      </ElDropdownItem>
                    </ElDropdownMenu>
                  </template>
                </ElDropdown>
                <label v-if="creationMode === 'video'" class="video-mode-select">
                  <select v-model="videoMode">
                    <option value="text">文生视频</option>
                    <option value="image">图生视频</option>
                  </select>
                </label>
                <span v-else class="setting-chip">自动规划分镜</span>
              </div>

              <div class="composer-actions">
                <span class="character-count">{{ prompt.length }}/500</span>
                <button
                  class="start-button"
                  type="button"
                  :disabled="!canSubmit"
                  @click="startCreation"
                >
                  <svg viewBox="0 0 24 24">
                    <path d="m6 12 6-6 6 6m-6-6v12" />
                  </svg>
                </button>
              </div>
            </div>
          </div>
        </section>
      </main>
    </div>
  </div>
</template>

<style scoped>
.home-page {
  display: flex;
  min-height: 100vh;
}



.workspace {
  flex: 1;
  min-width: 0;
}

.home-content {
  width: 100%;
  max-width: 1360px;
  padding: 96px 48px 64px;
  margin: 0 auto;
}

.creation-hero {
  width: 100%;
  text-align: center;
}

.hero-title {
  margin: 0;
  font-size: 24px;
  font-weight: 600;
  line-height: 1.5;
}

.hero-title span {
  margin: 0 6px;
  color: var(--color-primary);
}

.prompt-composer {
  width: min(100%, 1200px);
  min-height: 176px;
  padding: 20px 16px 14px;
  margin: 42px auto 0;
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
.video-mode-select select {
  min-height: 36px;
  padding: 0 10px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  color: var(--color-text-primary);
  background: white;
  cursor: pointer;
  font-size: 13px;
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

.mode-trigger:focus-visible,
.start-button:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 3px;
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
</style>

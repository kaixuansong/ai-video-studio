<template>
  <div class="login-page">
    <div class="login-card">
      <div class="login-header">
        <RouterLink class="brand-mark" to="/">✦</RouterLink>
        <h1>AI 视频创作工作台</h1>
        <p>{{ mode === 'login' ? '登录后继续创作、管理素材与三轨剪辑' : '创建账号，开启你的视频创作工作台' }}</p>
      </div>

      <div v-if="auth.registrationAllowed" class="mode-tabs" role="tablist">
        <button
          type="button"
          class="mode-tab"
          :class="{ 'mode-tab--active': mode === 'login' }"
          @click="switchMode('login')"
        >
          登录
        </button>
        <button
          type="button"
          class="mode-tab"
          :class="{ 'mode-tab--active': mode === 'register' }"
          @click="switchMode('register')"
        >
          注册
        </button>
      </div>

      <form class="login-form" @submit.prevent="submit">
        <label class="field">
          <span>用户名</span>
          <input
            v-model.trim="username"
            type="text"
            autocomplete="username"
            placeholder="3～24 位中英文、数字或下划线"
            :disabled="submitting"
            required
          />
        </label>

        <label class="field">
          <span>密码</span>
          <input
            v-model="password"
            type="password"
            :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
            placeholder="请输入 6～64 位密码"
            :disabled="submitting"
            required
          />
        </label>

        <label v-if="mode === 'register'" class="field">
          <span>确认密码</span>
          <input
            v-model="confirmPassword"
            type="password"
            autocomplete="new-password"
            placeholder="请再次输入密码"
            :disabled="submitting"
            required
          />
        </label>

        <p v-if="errorMessage" class="error-banner" role="alert">{{ errorMessage }}</p>

        <button class="submit-button" type="submit" :disabled="submitting">
          {{ submitting ? '处理中…' : mode === 'login' ? '登录' : '注册并登录' }}
        </button>
      </form>

      <div class="login-footer">
        <p v-if="auth.registrationAllowed">普通账号限体验生成 1 个视频；提交失败、超时或取消不自动返还机会。</p>
        <p v-else>当前暂未开放自主注册，请使用已分配账号登录。</p>
        <RouterLink class="back-link" to="/">返回首页</RouterLink>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

const mode = ref<'login' | 'register'>('login')
const username = ref('')
const password = ref('')
const confirmPassword = ref('')
const errorMessage = ref('')
const submitting = ref(false)

watch(
  () => auth.registrationAllowed,
  allowed => {
    if (!allowed && mode.value === 'register') {
      switchMode('login')
    }
  },
  { immediate: true },
)

onMounted(() => {
  void auth.ensureInitialized()
})

function switchMode(next: 'login' | 'register') {
  mode.value = next
  errorMessage.value = ''
  confirmPassword.value = ''
}

function getSafeRedirect(): string {
  const raw = route.query.redirect
  if (typeof raw === 'string' && raw.startsWith('/') && !raw.startsWith('//') && raw !== '/login') {
    return raw
  }
  return '/create'
}

async function submit() {
  errorMessage.value = ''
  if (username.value.length < 3 || username.value.length > 24) {
    errorMessage.value = '用户名须为 3～24 位'
    return
  }
  if (password.value.length < 6 || password.value.length > 64) {
    errorMessage.value = '密码长度须为 6～64 位'
    return
  }
  if (mode.value === 'register' && password.value !== confirmPassword.value) {
    errorMessage.value = '两次输入的密码不一致'
    return
  }

  submitting.value = true
  try {
    if (mode.value === 'login') {
      await auth.login(username.value, password.value)
    } else {
      await auth.register(username.value, password.value)
    }
    await router.replace(getSafeRedirect())
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '操作失败，请重试'
  } finally {
    submitting.value = false
  }
}
</script>

<style scoped>
.login-page {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: radial-gradient(circle at top left, #eef9ff 0%, #f6f8fb 48%, #f1f4fb 100%);
}

.login-card {
  width: 100%;
  max-width: 400px;
  padding: 32px 28px 24px;
  background: #ffffff;
  border: 1px solid #e6ecf2;
  border-radius: 18px;
  box-shadow: 0 18px 40px rgb(24 39 75 / 8%);
}

.login-header {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  margin-bottom: 22px;
}

.brand-mark {
  display: flex;
  width: 44px;
  height: 44px;
  align-items: center;
  justify-content: center;
  margin-bottom: 12px;
  color: #ffffff;
  font-size: 22px;
  text-decoration: none;
  background: linear-gradient(135deg, #39d4ff, #5677ff);
  border-radius: 14px;
  box-shadow: 0 8px 18px rgb(57 166 255 / 26%);
}

.login-header h1 {
  margin: 0 0 6px;
  font-size: 20px;
  font-weight: 700;
  color: #182334;
}

.login-header p {
  margin: 0;
  font-size: 13px;
  color: #6b7b8f;
}

.mode-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  padding: 4px;
  margin-bottom: 18px;
  background: #f2f5f9;
  border-radius: 10px;
}

.mode-tab {
  height: 34px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: #5b6b7f;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.mode-tab--active {
  background: #ffffff;
  color: #1677ff;
  box-shadow: 0 2px 6px rgb(20 35 60 / 8%);
}

.login-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field span {
  font-size: 13px;
  font-weight: 500;
  color: #334357;
}

.field input {
  height: 40px;
  padding: 0 12px;
  border: 1px solid #d7e0ea;
  border-radius: 10px;
  font-size: 14px;
  color: #182334;
  background: #fbfcfe;
  outline: none;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.field input:focus {
  border-color: #39a7ff;
  background: #ffffff;
  box-shadow: 0 0 0 3px rgb(57 167 255 / 14%);
}

.error-banner {
  margin: 0;
  padding: 9px 12px;
  border-radius: 8px;
  background: #fff2f0;
  border: 1px solid #ffccc7;
  color: #cf1322;
  font-size: 12px;
  line-height: 1.5;
}

.submit-button {
  height: 42px;
  margin-top: 4px;
  border: 0;
  border-radius: 10px;
  background: linear-gradient(135deg, #27b8ff, #4c74ff);
  color: #ffffff;
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  transition: opacity 0.15s ease;
}

.submit-button:disabled {
  opacity: 0.65;
  cursor: not-allowed;
}

.login-footer {
  margin-top: 18px;
  text-align: center;
}

.back-link {
  font-size: 13px;
  color: #6b7b8f;
  text-decoration: none;
}

.back-link:hover {
  color: #1677ff;
}
</style>

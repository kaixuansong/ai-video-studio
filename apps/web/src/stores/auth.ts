import { computed, ref, onScopeDispose } from 'vue'
import { defineStore } from 'pinia'
import {
  fetchAuthSession,
  loginAccount,
  logoutAccount,
  registerAccount,
  notifyUnauthorized,
  type AuthUser,
} from '@/shared/api/auth'
import { useCreationDraftStore } from './creationDraft'
import { useCreationHistoryStore } from './creationHistory'
import { useVideoTasksStore } from './videoTasks'

export const useAuthStore = defineStore('auth', () => {
  const logoutKey = 'ai-video-studio:logout'
  const onOtherTabLogout = (event: StorageEvent) => {
    if (event.key === logoutKey) notifyUnauthorized()
  }
  window.addEventListener('storage', onOtherTabLogout)
  onScopeDispose(() => window.removeEventListener('storage', onOtherTabLogout))
  const user = ref<AuthUser | null>(null)
  const initialized = ref(false)
  const registrationAllowed = ref(true)
  let initPromise: Promise<AuthUser | null> | null = null

  const isAuthenticated = computed(() => user.value !== null)

  function clearSessionState() {
    user.value = null
    useVideoTasksStore().reset()
    const history = useCreationHistoryStore()
    history.conversations = []
    history.activeConversationId = null
    useCreationDraftStore().takeDraft()
  }

  async function ensureInitialized(): Promise<AuthUser | null> {
    if (initialized.value) return user.value
    if (!initPromise) {
      initPromise = fetchAuthSession()
        .then(session => {
          user.value = session.user
          registrationAllowed.value = session.registrationAllowed
          initialized.value = true
          return session.user
        })
        .catch(() => {
          user.value = null
          initialized.value = true
          return null
        })
        .finally(() => {
          initPromise = null
        })
    }
    return initPromise
  }

  async function login(username: string, password: string): Promise<AuthUser> {
    const loggedIn = await loginAccount(username, password)
    user.value = loggedIn
    initialized.value = true
    return loggedIn
  }

  async function register(username: string, password: string): Promise<AuthUser> {
    const created = await registerAccount(username, password)
    user.value = created
    initialized.value = true
    return created
  }

  async function logout(): Promise<void> {
    await logoutAccount()
    clearSessionState()
    initialized.value = true
    try { localStorage.setItem(logoutKey, String(Date.now())) } catch { /* 浏览器禁用存储不影响服务端退出 */ }
  }

  function handleUnauthorized() {
    clearSessionState()
    initialized.value = true
  }

  return {
    user,
    initialized,
    registrationAllowed,
    isAuthenticated,
    ensureInitialized,
    login,
    register,
    logout,
    handleUnauthorized,
  }
})

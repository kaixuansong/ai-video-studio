<template>
  <aside class="sidebar">
      <RouterLink class="brand" to="/">
        ✦
      </RouterLink>

      <nav class="navigation">
        <RouterLink class="nav-link" exact-active-class="nav-link--active" to="/">
          <svg class="nav-icon" viewBox="0 0 24 24">
            <path d="M4 10.5 12 4l8 6.5V20h-6v-6h-4v6H4z" />
          </svg>
          <span>首页</span>
        </RouterLink>

        <RouterLink class="nav-link" exact-active-class="nav-link--active" to="/create">
          <svg class="nav-icon" viewBox="0 0 24 24">
            <path d="M12 3 9.8 9.8 3 12l6.8 2.2L12 21l2.2-6.8L21 12l-6.8-2.2z" />
          </svg>
          <span>生成</span>
        </RouterLink>

        <RouterLink class="nav-link" exact-active-class="nav-link--active" to="/assets">
          <svg class="nav-icon" viewBox="0 0 24 24">
            <path d="M4 7.5h6l1.5 2H20V19H4z" />
            <path d="M4 7.5V5h6l1.5 2H20v2.5" />
          </svg>
          <span>资产</span>
        </RouterLink>

        <RouterLink class="nav-link" exact-active-class="nav-link--active" to="/editor">
          <svg class="nav-icon" viewBox="0 0 24 24"><path d="M4 5h16v14H4zM4 14h16M9 14v5" /></svg>
          <span>编辑</span>
        </RouterLink>
      </nav>

      <div class="sidebar-footer">
        <div v-if="menuOpen && auth.user" class="account-popover">
          <div class="account-name" :title="auth.user.username">{{ auth.user.username }}</div>
          <button class="logout-button" type="button" @click="handleLogout">退出登录</button>
        </div>
        <button
          class="avatar-button"
          type="button"
          :title="auth.user ? `${auth.user.username}（点击展开菜单）` : '点击登录'"
          @click="handleAvatarClick"
        >
          <span class="avatar">{{ avatarLabel }}</span>
        </button>
      </div>
    </aside>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

const auth = useAuthStore()
const router = useRouter()
const route = useRoute()
const menuOpen = ref(false)

const avatarLabel = computed(() => {
  const name = auth.user?.username.trim()
  return name ? name.slice(0, 1).toUpperCase() : '登'
})

function handleAvatarClick() {
  if (!auth.user) {
    void router.push({ name: 'login', query: route.fullPath !== '/' ? { redirect: route.fullPath } : undefined })
    return
  }
  menuOpen.value = !menuOpen.value
}

async function handleLogout() {
  menuOpen.value = false
  try {
    await auth.logout()
  } catch {
    window.alert('退出登录失败，请检查网络后重试')
    return
  }
  if (route.meta.requiresAuth) {
    await router.replace({ name: 'login' })
  }
}

function closeMenuOnOutsideClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null
  if (!target?.closest('.sidebar-footer')) {
    menuOpen.value = false
  }
}

onMounted(() => {
  void auth.ensureInitialized()
  window.addEventListener('click', closeMenuOnOutsideClick)
})

onBeforeUnmount(() => {
  window.removeEventListener('click', closeMenuOnOutsideClick)
})
</script>

<style scoped>
.sidebar {
  display: flex;
  width: 80px;
  height: 100vh;
  flex: 0 0 80px;
  flex-direction: column;
  align-items: center;
  padding: 20px 10px 16px;
  background: var(--color-bg-panel);
  border-right: 1px solid var(--color-border);
  position: sticky;
  top: 0;
}

.brand {
  display: flex;
  width: 36px;
  height: 36px;
  align-items: center;
  justify-content: center;
  color: white;
  font-size: 20px;
  text-decoration: none;
  background: linear-gradient(135deg, #39d4ff, #5677ff);
  border-radius: 12px;
  box-shadow: 0 6px 16px rgb(18 168 232 / 18%);
}

.navigation {
  display: flex;
  width: 100%;
  flex-direction: column;
  margin-top: 112px;
  gap: 8px;
}

.nav-link {
  display: flex;
  min-height: 56px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 7px 4px;
  color: var(--color-text-secondary);
  font-size: 11px;
  text-decoration: none;
  text-align: center;
  border-radius: var(--radius-medium);
}

.nav-icon {
  width: 20px;
  height: 20px;
  fill: none;
  stroke: currentcolor;
  stroke-width: 1.7;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.nav-link:first-child .nav-icon,
.nav-link:nth-child(3) .nav-icon {
  fill: currentcolor;
  stroke-width: 0;
}

.nav-link:hover {
  color: var(--color-text-primary);
  background: var(--color-bg-hover);
}

.nav-link--active {
  color: var(--color-primary);
  background: #eaf8fe;
}

.sidebar-footer {
  position: relative;
  display: flex;
  flex: 1;
  align-items: flex-end;
}

.account-popover {
  position: absolute;
  left: 62px;
  bottom: 0;
  z-index: 30;
  min-width: 136px;
  padding: 10px 12px;
  background: #ffffff;
  border: 1px solid #e3eaf2;
  border-radius: 12px;
  box-shadow: 0 10px 24px rgb(20 35 60 / 12%);
}

.account-name {
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 600;
  color: #182334;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.logout-button {
  width: 100%;
  height: 30px;
  border: 1px solid #e4e9f0;
  border-radius: 8px;
  background: #f8fafc;
  color: #cf1322;
  font-size: 12px;
  cursor: pointer;
}

.logout-button:hover {
  background: #fff2f0;
  border-color: #ffccc7;
}

.avatar-button {
  display: flex;
  padding: 3px;
  background: transparent;
  border: 0;
  border-radius: 50%;
  cursor: pointer;
}

.avatar-button:hover {
  background: var(--color-bg-hover);
}

.avatar {
  display: flex;
  width: 34px;
  height: 34px;
  align-items: center;
  justify-content: center;
  color: white;
  font-size: 13px;
  font-weight: 600;
  background: linear-gradient(135deg, #68c7f0, #7a79e8);
  border: 2px solid white;
  border-radius: 50%;
  box-shadow: 0 2px 8px rgb(23 25 31 / 14%);
}
</style>

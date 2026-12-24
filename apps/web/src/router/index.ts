import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from '@/stores/auth'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    // 独立实验仅在开发环境开放，不改变正式编辑器和侧栏。
    ...(import.meta.env.DEV ? [{
      path: '/labs/media-frame',
      name: 'media-frame-lab',
      component: () => import('@/views/media-lab/MediaFrameLab.vue'),
    }, {
      path: '/labs/webav-export',
      name: 'webav-export-lab',
      component: () => import('@/views/media-lab/WebavExportLab.vue'),
    }, {
      path: '/labs/webav-preview',
      name: 'webav-preview-lab',
      component: () => import('@/views/media-lab/WebavPreviewLab.vue'),
    }] : []),
    {
      path: '/',
      name: 'home',
      component: () => import('@/views/home/HomePage.vue'), //路由懒加载方式
    },
    {
      path: '/login',
      name: 'login',
      meta: { guestOnly: true },
      component: () => import('@/views/login/LoginPage.vue'),
    },
    {
      path: '/create',
      name: 'create',
      meta: { requiresAuth: true },
      component: () => import('@/views/create/CreatePage.vue'),
    },
    {
      path: '/assets',
      name: 'assets',
      meta: { requiresAuth: true },
      component: () => import('@/views/assets/AssetsPage.vue'),
    },
    {
      path: '/editor',
      name: 'new-editor',
      meta: { requiresAuth: true },
      component: () => import('@/views/editor/EditorPage.vue'),
    },
    {
      path: '/projects/:projectId/editor',
      name: 'project-editor',
      meta: { requiresAuth: true },
      component: () => import('@/views/editor/EditorPage.vue'),
    },
    {
      path: '/editor/:taskId',
      name: 'video-editor',
      meta: { requiresAuth: true },
      component: () => import('@/views/editor/EditorPage.vue'),
    },
    {
      path: '/:pathMatch(.*)*',
      redirect: '/',
    },
  ],
})

router.beforeEach(async to => {
  if (!to.meta.requiresAuth && !to.meta.guestOnly) return true
  const auth = useAuthStore()
  await auth.ensureInitialized()
  if (to.meta.requiresAuth && !auth.isAuthenticated) {
    return { name: 'login', query: { redirect: to.fullPath } }
  }
  if (to.meta.guestOnly && auth.isAuthenticated) {
    const redirect = to.query.redirect
    if (typeof redirect === 'string' && redirect.startsWith('/') && !redirect.startsWith('//') && redirect !== '/login') {
      return redirect
    }
    return { name: 'home' }
  }
  return true
})

export default router

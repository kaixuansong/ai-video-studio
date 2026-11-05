import { createRouter, createWebHistory } from 'vue-router'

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
      path: '/create',
      name: 'create',
      component: () => import('@/views/create/CreatePage.vue'),
    },
    {
      path: '/assets',
      name: 'assets',
      component: () => import('@/views/assets/AssetsPage.vue'),
    },
    {
      path: '/editor',
      name: 'new-editor',
      component: () => import('@/views/editor/EditorPage.vue'),
    },
    {
      path: '/projects/:projectId/editor',
      name: 'project-editor',
      component: () => import('@/views/editor/EditorPage.vue'),
    },
    {
      path: '/editor/:taskId',
      name: 'video-editor',
      component: () => import('@/views/editor/EditorPage.vue'),
    },
    {
      path: '/explore',
      name: 'explore',
      component: () => import('@/views/explore/ExplorePage.vue'),
    },
  ],
})

export default router

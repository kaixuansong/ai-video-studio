import { createRouter, createWebHistory } from 'vue-router'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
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
      path: '/projects/:projectId/editor',
      name: 'project-editor',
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

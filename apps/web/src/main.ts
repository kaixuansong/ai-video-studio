import { createApp } from 'vue'
import { createPinia } from 'pinia'
import './shared/styles/global.css' //可以放后面,优先级更高
import App from './App.vue'
import router from './router'
import { setUnauthorizedHandler } from './shared/api/auth'
import { useAuthStore } from './stores/auth'

const app = createApp(App)
const pinia = createPinia()

app.use(pinia)
app.use(router)

setUnauthorizedHandler(() => {
  const auth = useAuthStore(pinia)
  auth.handleUnauthorized()
  const current = router.currentRoute.value
  if (current.meta.requiresAuth) {
    void router.replace({ name: 'login', query: { redirect: current.fullPath } })
  }
})

app.mount('#app')

import { createApp } from 'vue'
import { createPinia } from 'pinia'
import './shared/styles/global.css' //可以放后面,优先级更高
import App from './App.vue'
import router from './router'

const app = createApp(App)

app.use(createPinia())
app.use(router)

app.mount('#app')

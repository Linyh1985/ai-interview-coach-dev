import { createApp } from 'vue'
import router from './router'
import 'vant/lib/index.css'
import './style.css'
import App from './App.vue'
import { warmUpBackend } from './utils/ai'

// 页面一打开就静默唤醒后端容器：用户看首页、填表的时间正好覆盖冷启动，
// 等他点注册/开考时容器基本已经起来了，不用干等一分钟。
warmUpBackend()

createApp(App).use(router).mount('#app')

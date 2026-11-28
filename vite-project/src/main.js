import { createApp } from 'vue'
import router from './router'
import 'vant/lib/index.css'
import './style.css'
import App from './App.vue'

// Vant 组件由 unplugin-vue-components 按需自动引入，
// 这里只保留全局函数式组件所需的基础样式
createApp(App).use(router).mount('#app')

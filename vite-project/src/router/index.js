import { createRouter, createWebHistory } from 'vue-router'
import { isLogin } from '../utils/auth'

// 页面路由：
//   /login   登录 / 注册（公开）
//   /        开考页：目标岗位 + JD + 简历 + 模式，一并生成题库（阶段五合并原 /upload）
//   /ai      任务2：多轮模拟面试
//   /report  任务3：评估与提升报告
const routes = [
  {
    path: '/login',
    name: 'Login',
    component: () => import('../views/Login.vue'),
    meta: { public: true },
  },
  {
    path: '/',
    name: 'Home',
    component: () => import('../views/Home.vue'),
  },
  {
    // 阶段五：开考入口合并进首页，旧链接与收藏保留可用
    path: '/upload',
    redirect: '/',
  },
  {
    path: '/ai',
    name: 'AiChat',
    component: () => import('../views/AiChat.vue'),
  },
  {
    path: '/report',
    name: 'Report',
    component: () => import('../views/Report.vue'),
  },
  {
    path: '/history',
    name: 'History',
    component: () => import('../views/History.vue'),
  },
]

const router = createRouter({
  history: createWebHistory(),
  routes,
})

// 登录守卫：除登录页外均需登录
router.beforeEach((to) => {
  if (to.meta.public) {
    if (isLogin()) return '/'
    return true
  }
  if (!isLogin()) return '/login'
  return true
})

export default router

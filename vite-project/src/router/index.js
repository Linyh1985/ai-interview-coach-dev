import { createRouter, createWebHistory } from 'vue-router'
import { isLogin } from '../utils/auth'

// 页面路由：
//   /login   登录 / 注册（公开）
//   /        任务1：简历解析与题库构建
//   /upload  PDF 上传 + 岗位推荐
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
    path: '/upload',
    name: 'ResumeUpload',
    component: () => import('../views/ResumeUpload.vue'),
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

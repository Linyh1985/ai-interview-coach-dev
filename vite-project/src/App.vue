<script setup>
import { useRoute } from 'vue-router'

// App.vue —— 根组件：渲染路由页面 + 底部导航（登录页不显示导航）
const route = useRoute()
</script>

<template>
  <div class="app-container" :class="{ 'no-tabbar': route.path === '/login' }">
    <router-view />

    <van-tabbar v-if="route.path !== '/login'" route>
      <van-tabbar-item to="/" icon="notes-o">简历解析</van-tabbar-item>
      <van-tabbar-item to="/upload" icon="down">岗位推荐</van-tabbar-item>
      <van-tabbar-item to="/ai" icon="chat-o">模拟面试</van-tabbar-item>
      <van-tabbar-item to="/report" icon="chart-trending-o">评估报告</van-tabbar-item>
    </van-tabbar>
  </div>
</template>

<style>
.app-container {
  min-height: 100vh;
  padding-bottom: 50px;
  box-sizing: border-box;
}

.app-container.no-tabbar {
  padding-bottom: 0;
}
</style>

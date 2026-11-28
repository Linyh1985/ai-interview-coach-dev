<script setup>
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast } from 'vant'
import { login, register, wechatLogin } from '../utils/ai'
import { setLogin } from '../utils/auth'

const router = useRouter()
const route = useRoute()

const mode = ref('login') // login | register
const form = ref({ username: '', password: '', nickname: '' })
const loading = ref(false)

const switchMode = () => {
  mode.value = mode.value === 'login' ? 'register' : 'login'
}

const submit = async () => {
  const username = form.value.username.trim()
  const password = form.value.password
  if (username.length < 3) return showToast('用户名长度需 3-32 位')
  if (password.length < 6) return showToast('密码长度需至少 6 位')

  loading.value = true
  try {
    const payload =
      mode.value === 'register'
        ? { username, password, nickname: form.value.nickname.trim() }
        : { username, password }
    const res = mode.value === 'register' ? await register(payload) : await login(payload)
    setLogin(res.token, res.user)
    showToast(mode.value === 'register' ? '注册成功' : '登录成功')
    router.replace(route.query.redirect || '/')
  } catch (error) {
    showToast(error.message || '操作失败，请重试')
  } finally {
    loading.value = false
  }
}

// 微信登录：小程序端由 wx.login 拿 code 后调用；H5 暂未开放
const onWechatLogin = async () => {
  // 阶段 4 接入小程序时：wx.login 获取 code → wechatLogin({ code })
  showToast('微信登录将在小程序版本开放')
}
</script>

<template>
  <div class="login-page">
    <div class="login-header">
      <div class="login-badge">
        <van-icon name="chat-o" />
      </div>
      <div class="login-title">AI 模拟面试教练</div>
      <div class="login-sub">{{ mode === 'login' ? '登录后开始你的模拟面试' : '注册一个新账号' }}</div>
    </div>

    <div class="login-card">
      <van-field
        v-model="form.username"
        label="用户名"
        placeholder="请输入用户名"
        clearable
        :rules="[{ required: true, message: '请输入用户名' }]"
      />
      <van-field
        v-if="mode === 'register'"
        v-model="form.nickname"
        label="昵称"
        placeholder="选填，默认为用户名"
        clearable
      />
      <van-field
        v-model="form.password"
        type="password"
        label="密码"
        placeholder="请输入密码（至少 6 位）"
        clearable
      />

      <van-button
        block
        type="primary"
        class="submit-btn"
        :loading="loading"
        @click="submit"
      >
        {{ mode === 'login' ? '登录' : '注册' }}
      </van-button>

      <div class="switch-line" @click="switchMode">
        {{ mode === 'login' ? '没有账号？去注册' : '已有账号？去登录' }}
      </div>

      <van-button
        block
        plain
        class="wechat-btn"
        icon="wechat"
        @click="onWechatLogin"
      >
        微信登录（小程序端）
      </van-button>
    </div>
  </div>
</template>

<style scoped>
.login-page {
  min-height: 100vh;
  background: linear-gradient(180deg, #eaf3ff 0%, #f7f8fa 320px);
  padding: 48px 16px 16px;
}

.login-header {
  text-align: center;
  margin-bottom: 24px;
}

.login-badge {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 56px;
  height: 56px;
  margin: 0 auto 14px;
  font-size: 28px;
  color: #fff;
  background: linear-gradient(135deg, #1989fa, #5fb8f5);
  border-radius: 16px;
  box-shadow: 0 6px 16px rgba(25, 137, 250, 0.28);
}

.login-title {
  font-size: 22px;
  font-weight: 600;
  color: #323233;
}

.login-sub {
  margin-top: 8px;
  font-size: 13px;
  color: #969799;
}

.login-card {
  background: #fff;
  border-radius: 12px;
  padding: 16px 0;
  box-shadow: 0 4px 16px rgba(25, 137, 250, 0.06);
}

.submit-btn {
  margin: 20px 16px 0;
  border-radius: 10px;
}

.switch-line {
  margin-top: 16px;
  text-align: center;
  font-size: 13px;
  color: #1989fa;
}

.wechat-btn {
  margin: 20px 16px 0;
  border-radius: 10px;
  color: #07c160;
  border-color: #07c160;
}
</style>

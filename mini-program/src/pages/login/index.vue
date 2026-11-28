<script setup>
import { ref } from 'vue'
import { onShow } from '@dcloudio/uni-app'
import { login as apiLogin, register as apiRegister, wechatLogin } from '../../utils/api'
import { setLogin, isLogin } from '../../utils/auth'

const mode = ref('login') // login | register
const form = ref({ username: '', password: '', nickname: '' })
const loading = ref(false)

const goHome = () => {
  uni.switchTab({ url: '/pages/home/index' })
}

onShow(() => {
  if (isLogin()) goHome()
})

const switchMode = () => {
  mode.value = mode.value === 'login' ? 'register' : 'login'
  form.value.password = ''
}

// 微信静默登录：uni.login 拿 code，后端换 openid 后签发自有 JWT
const onWechatLogin = () => {
  loading.value = true
  uni.login({
    success: async (res) => {
      if (!res.code) {
        uni.showToast({ title: '微信登录失败，请重试', icon: 'none' })
        loading.value = false
        return
      }
      try {
        const result = await wechatLogin(res.code)
        setLogin(result.token, result.user)
        uni.showToast({ title: '登录成功', icon: 'success' })
        goHome()
      } catch (e) {
        uni.showToast({ title: e.message || '登录失败', icon: 'none' })
      } finally {
        loading.value = false
      }
    },
    fail: () => {
      uni.showToast({ title: '无法调起微信登录', icon: 'none' })
      loading.value = false
    },
  })
}

// 账号密码登录 / 注册
const onSubmit = async () => {
  const username = form.value.username.trim()
  const password = form.value.password
  if (username.length < 3) return uni.showToast({ title: '用户名长度需 3-32 位', icon: 'none' })
  if (password.length < 6) return uni.showToast({ title: '密码至少 6 位', icon: 'none' })

  loading.value = true
  try {
    const payload =
      mode.value === 'register'
        ? { username, password, nickname: form.value.nickname.trim() }
        : { username, password }
    const result = mode.value === 'register' ? await apiRegister(payload) : await apiLogin(payload)
    setLogin(result.token, result.user)
    uni.showToast({ title: mode.value === 'register' ? '注册成功' : '登录成功', icon: 'success' })
    goHome()
  } catch (e) {
    uni.showToast({ title: e.message || '操作失败，请重试', icon: 'none' })
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <view class="login-page">
    <view class="login-header">
      <view class="login-title">AI 模拟面试教练</view>
      <view class="login-sub">{{ mode === 'login' ? '登录后开始你的模拟面试' : '注册一个新账号' }}</view>
    </view>

    <view class="login-card">
      <input
        v-model="form.username"
        class="field"
        placeholder="请输入用户名"
        maxlength="32"
      />
      <input
        v-if="mode === 'register'"
        v-model="form.nickname"
        class="field"
        placeholder="昵称（选填，默认为用户名）"
        maxlength="20"
      />
      <input
        v-model="form.password"
        class="field"
        type="password"
        placeholder="请输入密码（至少 6 位）"
        maxlength="32"
      />

      <button class="btn-primary" :loading="loading" :disabled="loading" @click="onSubmit">
        {{ mode === 'login' ? '账号密码登录' : '注册账号' }}
      </button>

      <view class="switch-line" @click="switchMode">
        {{ mode === 'login' ? '没有账号？去注册' : '已有账号？去登录' }}
      </view>

      <view class="divider">或</view>

      <button class="btn-wechat" :loading="loading" @click="onWechatLogin">
        微信一键登录
      </button>
    </view>
  </view>
</template>

<style scoped>
.login-page {
  min-height: 100vh;
  background: #f7f8fa;
  padding: 96rpx 32rpx 32rpx;
  box-sizing: border-box;
}

.login-header {
  text-align: center;
  margin-bottom: 48rpx;
}

.login-title {
  font-size: 44rpx;
  font-weight: 600;
  color: #323233;
}

.login-sub {
  margin-top: 16rpx;
  font-size: 26rpx;
  color: #969799;
}

.login-card {
  background: #fff;
  border-radius: 24rpx;
  padding: 32rpx 0;
}

.field {
  margin: 0 32rpx 24rpx;
  padding: 20rpx 24rpx;
  background: #f7f8fa;
  border-radius: 16rpx;
  font-size: 28rpx;
}

.btn-primary {
  margin: 20rpx 32rpx 0;
  border-radius: 16rpx;
  background: #1989fa;
  color: #fff;
  font-size: 30rpx;
  height: 88rpx;
  line-height: 88rpx;
}

.switch-line {
  margin-top: 28rpx;
  text-align: center;
  font-size: 26rpx;
  color: #1989fa;
}

.divider {
  margin: 28rpx 0;
  text-align: center;
  font-size: 24rpx;
  color: #c8c9cc;
}

.btn-wechat {
  margin: 0 32rpx;
  border-radius: 16rpx;
  background: #07c160;
  color: #fff;
  font-size: 30rpx;
  height: 88rpx;
  line-height: 88rpx;
}
</style>

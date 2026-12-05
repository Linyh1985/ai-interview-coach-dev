// ----------------------------------------------------------------------
// 语音转写客户端（可选增强通道）
//
// 约定：任何异常都不抛出，统一返回 { text: '', degraded: true, reason }，
// 由前端回退到浏览器识别结果或文字输入。语音只是增强通道，不能成为答题的前置依赖。
//
// 兼容 OpenAI 的 /audio/transcriptions（whisper 一类模型）。未配置 ASR_BASE_URL /
// ASR_API_KEY 时 isConfigured() 为 false，接口直接返回空文本，不发起网络请求。
// ----------------------------------------------------------------------

const config = require('./config')

const isConfigured = () => Boolean(config.asr.baseUrl && config.asr.apiKey)

// 拼接转写地址：允许配置成 https://xxx/v1 或 https://xxx/v1/audio/transcriptions
const endpoint = () => {
  const base = String(config.asr.baseUrl || '').replace(/\/+$/, '')
  if (/\/audio\/transcriptions$/.test(base)) return base
  return `${base}/audio/transcriptions`
}

/**
 * 把一段录音转成文字
 * @param {Buffer} buffer 音频字节
 * @param {string} mimetype 音频 MIME，缺省按 webm 处理
 * @returns {Promise<{text:string, degraded:boolean, reason?:string}>}
 */
async function transcribe(buffer, mimetype = 'audio/webm') {
  if (!isConfigured()) {
    return { text: '', degraded: true, reason: 'not_configured' }
  }
  if (!buffer || !buffer.length) {
    return { text: '', degraded: true, reason: 'empty_audio' }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), config.asr.timeoutMs)
  try {
    const form = new FormData()
    const ext = /mp4|m4a/.test(mimetype) ? 'm4a' : /mpeg|mp3/.test(mimetype) ? 'mp3' : 'webm'
    form.append('file', new Blob([buffer], { type: mimetype }), `answer.${ext}`)
    form.append('model', config.asr.model)
    form.append('language', 'zh')

    const resp = await fetch(endpoint(), {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.asr.apiKey}` },
      body: form,
      signal: controller.signal,
    })
    if (!resp.ok) {
      const detail = await resp.text().catch(() => '')
      console.warn('[ASR] 转写接口返回异常：', resp.status, detail.slice(0, 200))
      return { text: '', degraded: true, reason: `http_${resp.status}` }
    }
    const data = await resp.json().catch(() => ({}))
    const text = String(data.text || data.result || '').trim()
    if (!text) {
      return { text: '', degraded: true, reason: 'empty_result' }
    }
    return { text, degraded: false }
  } catch (e) {
    const reason = e.name === 'AbortError' ? 'timeout' : 'request_failed'
    console.warn('[ASR] 转写失败，前端将回退：', e.message)
    return { text: '', degraded: true, reason }
  } finally {
    clearTimeout(timer)
  }
}

module.exports = { transcribe, isConfigured, endpoint }
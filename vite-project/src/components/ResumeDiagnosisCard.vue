<script setup>
import { computed, ref } from 'vue'

// 简历诊断结果卡：四维分数 + 总评 + 建议 + 可展开的证据
// 分数一律来自后端规则引擎，前端只负责呈现，不做二次计算
const props = defineProps({
  result: { type: Object, default: null },
  loading: { type: Boolean, default: false },
})

const activeEvidence = ref([])

const dims = computed(() => props.result?.dimensions || [])

const bandType = computed(() => {
  const map = { 优秀: 'success', 良好: 'primary', 中等: 'warning', 待提升: 'danger' }
  return map[props.result?.band] || 'primary'
})

const scoreColor = (s) => {
  if (s >= 80) return '#07c160'
  if (s >= 60) return '#1989fa'
  if (s >= 40) return '#ff976a'
  return '#ee0a24'
}

const totalColor = computed(() => scoreColor(Number(props.result?.total) || 0))
</script>

<template>
  <div class="card diag-card">
    <div class="card-title">
      <span class="title-bar"></span>
      <span class="title-text">简历诊断</span>
      <span class="title-bar"></span>
    </div>

    <div v-if="loading" class="diag-loading">
      <van-loading size="20" vertical>正在按四个维度诊断简历…</van-loading>
    </div>

    <template v-else-if="result">
      <div class="diag-head">
        <div class="diag-total" :style="{ color: totalColor }">
          {{ result.total }}<span class="diag-total-unit">分</span>
        </div>
        <div class="diag-head-right">
          <van-tag :type="bandType" size="medium">{{ result.band }}</van-tag>
          <div class="diag-position">
            {{ result.position || '通用诊断' }}{{ result.jdUsed ? ' · 已按 JD 比对' : ' · 按岗位技能词比对' }}
          </div>
        </div>
      </div>

      <div class="diag-dims">
        <div v-for="d in dims" :key="d.key" class="diag-dim">
          <div class="diag-dim-head">
            <span class="diag-dim-label">{{ d.label }}</span>
            <span class="diag-dim-score" :style="{ color: scoreColor(d.score) }">{{ d.score }}</span>
          </div>
          <van-progress
            :percentage="d.score"
            :show-pivot="false"
            :color="scoreColor(d.score)"
            track-color="#f2f3f5"
            stroke-width="6"
          />
          <div class="diag-dim-detail">{{ d.detail }}</div>
        </div>
      </div>

      <div class="diag-summary">{{ result.summary }}</div>

      <div v-if="result.advice && result.advice.length" class="diag-advice">
        <div class="diag-sub">优先改这 {{ result.advice.length }} 处</div>
        <div v-for="(a, i) in result.advice" :key="'a' + i" class="diag-advice-item">
          <span class="diag-advice-num">{{ i + 1 }}</span>
          <span class="diag-advice-text">{{ a }}</span>
        </div>
      </div>

      <van-collapse v-model="activeEvidence" class="diag-collapse">
        <van-collapse-item name="evidence" title="诊断证据（每条扣分都能追溯）">
          <div v-for="d in dims" :key="'e' + d.key" class="diag-evidence-block">
            <div class="diag-evidence-title">{{ d.label }} · {{ d.score }} 分</div>
            <div v-if="d.evidence && d.evidence.length">
              <div v-for="(e, i) in d.evidence" :key="'ee' + i" class="diag-evidence-item">· {{ e }}</div>
            </div>
            <div v-else class="diag-evidence-empty">该维度未发现明显扣分项</div>
          </div>
        </van-collapse-item>
      </van-collapse>

      <div class="diag-note">
        分数由规则计算，同一份简历同一份 JD 结果恒定；文字建议由模型生成，模型不可用时回退模板。
        <span v-if="result.degraded">（本次为模板文案）</span>
      </div>
    </template>

    <div v-else class="diag-empty">填好简历后点「先诊断简历」，可看到四维得分与逐条证据。</div>
  </div>
</template>

<style scoped>
.diag-card {
  margin: 12px;
  padding: 16px;
  background: #fff;
  border-radius: 12px;
  box-shadow: 0 2px 8px rgba(25, 137, 250, 0.04);
  text-align: left;
}

.card-title {
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 12px;
}

.title-bar {
  width: 40px;
  height: 1px;
  background: #ddd;
}

.title-text {
  margin: 0 12px;
  font-size: 15px;
  font-weight: 600;
  color: #323233;
}

.diag-loading {
  padding: 24px 0;
  text-align: center;
}

.diag-head {
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 4px 0 12px;
}

.diag-total {
  font-size: 40px;
  font-weight: 700;
  line-height: 1;
}

.diag-total-unit {
  font-size: 14px;
  font-weight: 500;
  margin-left: 2px;
}

.diag-head-right {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}

.diag-position {
  font-size: 12px;
  color: #969799;
}

.diag-dims {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 4px 0 8px;
}

.diag-dim-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}

.diag-dim-label {
  font-size: 13px;
  color: #323233;
  font-weight: 600;
}

.diag-dim-score {
  font-size: 15px;
  font-weight: 700;
}

.diag-dim-detail {
  margin-top: 4px;
  font-size: 12px;
  color: #969799;
  line-height: 1.5;
}

.diag-summary {
  margin-top: 8px;
  padding: 10px 12px;
  background: #f7f8fa;
  border-radius: 8px;
  font-size: 13px;
  line-height: 1.7;
  color: #323233;
}

.diag-advice {
  margin-top: 12px;
}

.diag-sub {
  font-size: 13px;
  font-weight: 600;
  color: #323233;
  margin-bottom: 6px;
}

.diag-advice-item {
  display: flex;
  gap: 8px;
  margin-top: 6px;
  font-size: 13px;
  line-height: 1.6;
  color: #646566;
}

.diag-advice-num {
  flex: none;
  width: 18px;
  height: 18px;
  line-height: 18px;
  text-align: center;
  border-radius: 50%;
  background: #1989fa;
  color: #fff;
  font-size: 11px;
  margin-top: 2px;
}

.diag-advice-text {
  flex: 1;
}

.diag-collapse {
  margin-top: 12px;
}

.diag-evidence-block {
  margin-bottom: 10px;
}

.diag-evidence-title {
  font-size: 12px;
  font-weight: 600;
  color: #323233;
  margin-bottom: 4px;
}

.diag-evidence-item {
  font-size: 12px;
  line-height: 1.7;
  color: #646566;
  word-break: break-all;
}

.diag-evidence-empty {
  font-size: 12px;
  color: #c8c9cc;
}

.diag-note {
  margin-top: 10px;
  font-size: 11px;
  line-height: 1.6;
  color: #c8c9cc;
}

.diag-empty {
  font-size: 13px;
  color: #969799;
  text-align: center;
  padding: 12px 0;
}
</style>

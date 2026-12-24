<script setup>
// 设置页：照片切换排序偏好 + 缺陷判定阈值（由原阈值设置弹窗迁移）
import { computed, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { useSettingsStore } from '../stores/settings.js'
import { PHOTO_SORT_OPTIONS } from '../utils/photoSort.js'

const settings = useSettingsStore()
const form = ref({ joint_temp: 70, delta_t: 10, phase_delta_t: 5 })
const saving = ref(false)

const photoSort = computed({
  get: () => settings.photoSort,
  set: (value) => settings.setPhotoSort(value)
})

onMounted(async () => {
  await settings.load()
  form.value = { ...settings.thresholds }
})

async function onSaveThresholds() {
  saving.value = true
  try {
    await settings.save({ ...form.value })
    ElMessage.success('阈值已保存')
  } catch (e) {
    ElMessage.error(typeof e === 'string' ? e : e?.message || '保存失败')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="settings-panel">
    <div class="settings-head">
      <h2>设置</h2>
      <p>以下设置仅保存在本机，不会上传网络。</p>
    </div>

    <section class="settings-card">
      <h3>照片切换排序</h3>
      <p class="section-desc">
        控制「图像分析」页上一张 / 下一张的切换顺序，修改后立即生效。
      </p>
      <el-radio-group v-model="photoSort">
        <el-radio v-for="opt in PHOTO_SORT_OPTIONS" :key="opt.value" :value="opt.value">
          {{ opt.label }}
        </el-radio>
      </el-radio-group>
    </section>

    <section class="settings-card">
      <h3>缺陷判定阈值</h3>
      <p class="section-desc">用于 ROI 统计的缺陷等级判定，修改后请重新查看 ROI 统计与报告内容。</p>
      <el-form label-width="120px" label-position="left">
        <el-form-item label="接头温度阈值">
          <el-input-number v-model="form.joint_temp" :min="0" :max="500" :step="5" style="width: 160px" />
          <span class="unit">℃</span>
        </el-form-item>
        <el-form-item label="温差阈值 ΔT">
          <el-input-number v-model="form.delta_t" :min="0" :max="200" :step="1" style="width: 160px" />
          <span class="unit">℃</span>
        </el-form-item>
        <el-form-item label="相间温差阈值">
          <el-input-number v-model="form.phase_delta_t" :min="0" :max="200" :step="1" style="width: 160px" />
          <span class="unit">℃</span>
        </el-form-item>
      </el-form>
      <div class="level-legend">
        <div class="legend-row"><span class="dot other" />其他：未超阈值</div>
        <div class="legend-row"><span class="dot minor" />一般：最高温 ≥ 接头阈值 或 ΔT ≥ 温差阈值</div>
        <div class="legend-row"><span class="dot major" />重大：超过 1.5 倍接头阈值 或 2 倍温差</div>
        <div class="legend-row"><span class="dot critical" />紧急：超过 2 倍接头阈值 或 3 倍温差</div>
      </div>
      <div class="card-actions">
        <el-button type="primary" :loading="saving" @click="onSaveThresholds">保存阈值</el-button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.settings-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: 100%;
  padding: 16px;
  overflow-y: auto;
}

.settings-head h2 {
  margin: 0 0 4px;
  font-size: 18px;
}

.settings-head p {
  margin: 0;
  color: var(--ip-text-secondary);
  font-size: 12px;
}

.settings-card {
  padding: 16px;
  background: var(--ip-bg);
  border: 1px solid var(--ip-border);
  border-radius: var(--ip-radius);
}

.settings-card h3 {
  margin: 0 0 6px;
  font-size: 14px;
}

.section-desc {
  margin: 0 0 12px;
  color: var(--ip-text-secondary);
  font-size: 12px;
}

.unit {
  margin-left: 8px;
  color: var(--ip-text-secondary);
  font-size: 12px;
}

.level-legend {
  margin-top: 4px;
  padding: 10px 12px;
  background: var(--ip-surface);
  border-radius: 6px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.legend-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--ip-text-secondary);
}

.dot {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  flex: none;
}

.dot.other { background: #8b98a9; }
.dot.minor { background: #f2b705; }
.dot.major { background: #f57c00; }
.dot.critical { background: #e02020; }

.card-actions {
  margin-top: 14px;
  display: flex;
  justify-content: flex-end;
}
</style>

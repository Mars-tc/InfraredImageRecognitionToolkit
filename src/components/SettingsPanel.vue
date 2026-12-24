<script setup>
// 设置页：照片切换排序、显示与标注偏好、测量默认值、缺陷判定阈值、帮助与关于
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import pkg from '../../package.json'
import { useSettingsStore } from '../stores/settings.js'
import { PHOTO_SORT_OPTIONS } from '../utils/photoSort.js'
import { PALETTE_OPTIONS } from '../utils/palettes.js'

const emit = defineEmits(['open-help', 'restart-guide'])

const settings = useSettingsStore()
const form = ref({ joint_temp: 70, delta_t: 10, phase_delta_t: 5 })
const saving = ref(false)
const appVersion = pkg.version

// 与帮助中心快捷键页保持一致的核心操作
const SHORTCUTS = [
  { key: '鼠标滚轮', action: '以鼠标位置为中心缩放画布' },
  { key: '按住空格 + 拖拽', action: '平移画布' },
  { key: '双击 / Enter', action: '完成多边形或线段绘制' },
  { key: 'Delete / Backspace', action: '删除当前选中的 ROI（输入框聚焦时不触发）' },
  { key: '← / →', action: '切换当前照片所在文件夹的上一张 / 下一张' }
]

const photoSort = computed({
  get: () => settings.photoSort,
  set: (value) => settings.setPhotoSort(value)
})

// 显示与标注偏好：每次修改都归一化并写入本机 localStorage
const displayPalette = computed({
  get: () => settings.display.palette,
  set: (value) => settings.setDisplay({ palette: value })
})
const displayTempMarks = computed({
  get: () => settings.display.showTempMarks,
  set: (value) => settings.setDisplay({ showTempMarks: value })
})
const displayIsotherm = computed({
  get: () => settings.display.isothermOn,
  set: (value) => settings.setDisplay({ isothermOn: value })
})
const displayIsothermThreshold = computed({
  get: () => settings.display.isothermThreshold,
  set: (value) => settings.setDisplay({ isothermThreshold: value })
})

// 测量默认值
const measureEmissivity = computed({
  get: () => settings.measure.emissivity,
  set: (value) => settings.setMeasure({ emissivity: value })
})
const measureDistance = computed({
  get: () => settings.measure.distance,
  set: (value) => settings.setMeasure({ distance: value })
})
const measureApplyOnLoad = computed({
  get: () => settings.measure.applyOnLoad,
  set: (value) => settings.setMeasure({ applyOnLoad: value })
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

async function onResetPreferences() {
  try {
    await ElMessageBox.confirm(
      '将把显示与标注偏好、测量默认值恢复为默认设置；不会影响缺陷阈值、巡检台账与使用日志。',
      '恢复默认偏好',
      { type: 'warning', confirmButtonText: '确认恢复', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  settings.resetPreferences()
  ElMessage.success('已恢复默认偏好')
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
      <h3>显示与标注</h3>
      <p class="section-desc">
        修改后立即作用于当前画布，并作为之后加载图片的默认状态。
      </p>
      <el-form label-width="150px" label-position="left">
        <el-form-item label="默认调色板">
          <el-select v-model="displayPalette" style="width: 160px">
            <el-option v-for="p in PALETTE_OPTIONS" :key="p.value" :label="p.label" :value="p.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="温度极值标注">
          <el-switch v-model="displayTempMarks" />
          <span class="field-tip">显示全图与选中 ROI 的最高 / 最低温标注</span>
        </el-form-item>
        <el-form-item label="超温高亮">
          <el-switch v-model="displayIsotherm" />
          <span class="field-tip">超温区域在画布上叠加红色高亮（不进入导出图）</span>
        </el-form-item>
        <el-form-item label="超温高亮阈值">
          <el-input-number
            v-model="displayIsothermThreshold"
            :min="-50"
            :max="500"
            :step="1"
            :precision="1"
            :disabled="!displayIsotherm"
            style="width: 160px"
          />
          <span class="unit">℃</span>
        </el-form-item>
      </el-form>
    </section>

    <section class="settings-card">
      <h3>测量默认值</h3>
      <p class="section-desc">
        照片自带有效元数据时以其为准；字段缺失时回退这里的默认值。开启「导入时套用」后将强制使用默认发射率与距离重算计温。
      </p>
      <el-form label-width="150px" label-position="left">
        <el-form-item label="默认发射率">
          <el-input-number
            v-model="measureEmissivity"
            :min="0.05"
            :max="1"
            :step="0.01"
            :precision="2"
            style="width: 160px"
          />
        </el-form-item>
        <el-form-item label="默认测量距离">
          <el-input-number
            v-model="measureDistance"
            :min="0.1"
            :max="10000"
            :step="1"
            :precision="1"
            style="width: 160px"
          />
          <span class="unit">米</span>
        </el-form-item>
        <el-form-item label="导入时套用">
          <el-switch v-model="measureApplyOnLoad" />
          <span class="field-tip">启用后导入新图片会忽略照片自带参数，按上面默认值重算</span>
        </el-form-item>
      </el-form>
    </section>

    <section class="settings-card">
      <h3>缺陷判定阈值</h3>
      <p class="section-desc">用于 ROI 统计的缺陷等级判定，修改后请重新查看 ROI 统计与报告内容。</p>
      <el-form label-width="150px" label-position="left">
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

    <section class="settings-card">
      <h3>帮助与关于</h3>
      <p class="section-desc">帮助内容随应用打包，完全离线可用。</p>
      <div class="about-actions">
        <el-button @click="emit('restart-guide')">重新播放新手引导</el-button>
        <el-button @click="emit('open-help')">打开使用帮助</el-button>
      </div>
      <div class="shortcut-block">
        <h4>常用快捷键</h4>
        <div v-for="item in SHORTCUTS" :key="item.key" class="shortcut-row">
          <kbd>{{ item.key }}</kbd>
          <span>{{ item.action }}</span>
        </div>
        <p class="field-tip">完整快捷键与常见问题请查看「使用帮助」。</p>
      </div>
      <div class="about-foot">
        <div class="version-line">
          <strong>红外照片分析工具</strong>
          <span>v{{ appVersion }}</span>
        </div>
        <p class="field-tip">
          纯本地离线运行：照片解析、温度计算、台账与报告均在本机完成，不上传数据。
        </p>
        <el-button plain @click="onResetPreferences">恢复默认偏好设置</el-button>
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

.field-tip {
  margin: 0 0 0 10px;
  color: var(--ip-text-muted);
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

.about-actions {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
}

.shortcut-block {
  margin-top: 14px;
  padding: 12px 14px;
  background: var(--ip-surface);
  border-radius: 6px;
}

.shortcut-block h4 {
  margin: 0 0 8px;
  font-size: 13px;
}

.shortcut-row {
  display: flex;
  align-items: baseline;
  gap: 12px;
  padding: 3px 0;
  font-size: 12px;
  color: var(--ip-text-secondary);
}

.shortcut-row kbd {
  flex: none;
  min-width: 130px;
  padding: 1px 6px;
  border: 1px solid var(--ip-border);
  border-radius: 4px;
  background: var(--ip-bg);
  color: var(--ip-text);
  font-family: inherit;
  font-size: 12px;
  text-align: center;
}

.about-foot {
  margin-top: 14px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}

.version-line {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.version-line strong {
  font-size: 13px;
}

.version-line span {
  color: var(--ip-text-muted);
  font-size: 12px;
}

.about-foot .field-tip {
  margin: 0;
}
</style>

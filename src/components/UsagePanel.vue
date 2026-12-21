<script setup>
// 本机使用情况：只展示关键操作，不区分使用人，不提供人员排名。
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useUsageStore } from '../stores/usage.js'
import {
  USAGE_CATEGORIES,
  categoryLabel,
  eventLabel,
  formatUsedAt
} from '../utils/usage.js'

const usage = useUsageStore()
const categoryInput = ref(usage.category)
const daysInput = ref(usage.days)

onMounted(() => usage.refresh())

const metricCards = computed(() => [
  { key: 'app_starts', label: '启动次数', unit: '次' },
  { key: 'images_imported', label: '图片导入', unit: '次' },
  { key: 'batch_images', label: '批量解析成功', unit: '张' },
  { key: 'analysis_actions', label: 'ROI / 测点', unit: '次' },
  { key: 'ledger_records', label: '新增 / 导入台账', unit: '条' },
  { key: 'exports', label: '文件导出', unit: '次' },
  { key: 'reports', label: '缺陷报告', unit: '份' },
  { key: 'active_days', label: '使用天数', unit: '天' }
])

const trendMax = computed(() =>
  Math.max(1, ...usage.summary.daily.map((day) => day.count))
)

const pageCount = computed(() => Math.max(1, Math.ceil(usage.total / usage.pageSize)))

async function applyFilter() {
  await usage.setFilter(categoryInput.value, daysInput.value)
}

async function resetFilter() {
  categoryInput.value = ''
  daysInput.value = null
  await usage.setFilter('', null)
}

async function onPageChange(page) {
  await usage.setPage(page)
}

async function onClear() {
  try {
    await ElMessageBox.confirm(
      '确定清空全部本机使用记录吗？此操作只删除操作日志，不会删除巡检台账、原始照片、CSV 或 Word 报告，且无法恢复。',
      '清空使用记录',
      { type: 'warning', confirmButtonText: '确认清空', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  try {
    const removed = await usage.clear()
    ElMessage.success(`已清空 ${removed} 条使用记录`)
  } catch (e) {
    ElMessage.error(typeof e === 'string' ? e : e?.message || '清空失败')
  }
}

function barHeight(count) {
  return `${Math.max(count ? 8 : 2, Math.round((count / trendMax.value) * 100))}%`
}

function shortDate(date) {
  return date?.slice(5) || ''
}
</script>

<template>
  <div class="usage-panel">
    <div class="usage-head">
      <div>
        <h2>使用情况</h2>
        <p>统计本机关键操作，不区分使用人、不上传网络；最近使用：{{ formatUsedAt(usage.summary.last_used_at) }}</p>
      </div>
      <div class="head-actions">
        <el-button :loading="usage.loading" @click="usage.refresh()">刷新</el-button>
        <el-button type="danger" plain :loading="usage.clearing" @click="onClear">
          清空使用记录
        </el-button>
      </div>
    </div>

    <el-alert
      v-if="usage.error"
      :title="usage.error"
      type="error"
      show-icon
      :closable="false"
      class="usage-error"
    />

    <div class="metric-grid">
      <div v-for="card in metricCards" :key="card.key" class="metric-card">
        <b>{{ usage.summary[card.key] }}</b>
        <span>{{ card.label }}</span>
        <em>{{ card.unit }}</em>
      </div>
    </div>

    <section class="trend-card">
      <div class="section-title">
        <h3>近 14 天操作趋势</h3>
        <span>按事件条数统计</span>
      </div>
      <div class="trend-chart" role="img" aria-label="近 14 天操作数量柱状图">
        <div v-for="day in usage.summary.daily" :key="day.date" class="trend-column">
          <span class="bar-value">{{ day.count || '' }}</span>
          <div class="bar-track">
            <div
              class="bar-fill"
              :class="{ empty: !day.count }"
              :style="{ height: barHeight(day.count) }"
              :title="`${day.date}：${day.count} 次操作`"
            />
          </div>
          <span class="bar-date">{{ shortDate(day.date) }}</span>
        </div>
      </div>
    </section>

    <section class="log-card">
      <div class="log-toolbar">
        <h3>操作日志 <span>共 {{ usage.total }} 条</span></h3>
        <div class="log-filters">
          <el-select v-model="categoryInput" placeholder="全部分类" clearable style="width: 130px" @change="applyFilter">
            <el-option v-for="item in USAGE_CATEGORIES" :key="item.value" :label="item.label" :value="item.value" />
          </el-select>
          <el-select v-model="daysInput" placeholder="全部时间" clearable style="width: 120px" @change="applyFilter">
            <el-option label="最近 7 天" :value="7" />
            <el-option label="最近 30 天" :value="30" />
          </el-select>
          <el-button @click="applyFilter">查询</el-button>
          <el-button text @click="resetFilter">重置</el-button>
        </div>
      </div>

      <el-table v-loading="usage.loading" :data="usage.records" size="small" stripe height="100%">
        <el-table-column prop="created_at" label="时间" width="170">
          <template #default="{ row }">{{ formatUsedAt(row.created_at) }}</template>
        </el-table-column>
        <el-table-column label="分类" width="110">
          <template #default="{ row }">
            <el-tag size="small" effect="plain">{{ categoryLabel(row.category) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="190">
          <template #default="{ row }">{{ eventLabel(row.event_type) }}</template>
        </el-table-column>
        <el-table-column prop="detail" label="摘要" min-width="240" show-overflow-tooltip />
        <el-table-column prop="quantity" label="数量" width="90" align="right" />
      </el-table>

      <div class="log-pagination">
        <el-pagination
          :current-page="usage.page"
          :page-size="usage.pageSize"
          :total="usage.total"
          :page-count="pageCount"
          layout="total, prev, pager, next"
          background
          small
          @current-change="onPageChange"
        />
      </div>
    </section>
  </div>
</template>

<style scoped>
.usage-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: 100%;
  padding: 16px;
  overflow: hidden;
}

.usage-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.usage-head h2 {
  margin: 0 0 4px;
  font-size: 18px;
}

.usage-head p {
  margin: 0;
  color: var(--ip-text-secondary);
  font-size: 12px;
}

.head-actions {
  display: flex;
  gap: 8px;
  flex: none;
}

.usage-error {
  flex: none;
}

.metric-grid {
  display: grid;
  grid-template-columns: repeat(8, minmax(90px, 1fr));
  gap: 10px;
  flex: none;
}

.metric-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 12px;
  border: 1px solid var(--ip-border);
  border-radius: 8px;
  background: var(--ip-bg);
}

.metric-card b {
  font-size: 22px;
  line-height: 1.25;
  color: var(--ip-primary);
  font-variant-numeric: tabular-nums;
}

.metric-card span {
  font-size: 12px;
  color: var(--ip-text-secondary);
}

.metric-card em {
  position: absolute;
  right: 10px;
  top: 12px;
  font-style: normal;
  font-size: 11px;
  color: var(--ip-text-muted);
}

.trend-card,
.log-card {
  border: 1px solid var(--ip-border);
  border-radius: 8px;
  padding: 12px 14px;
  background: var(--ip-surface);
}

.trend-card {
  flex: none;
}

.section-title,
.log-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.section-title h3,
.log-toolbar h3 {
  margin: 0;
  font-size: 13px;
}

.section-title span,
.log-toolbar h3 span {
  margin-left: 8px;
  font-size: 11px;
  font-weight: 400;
  color: var(--ip-text-muted);
}

.trend-chart {
  display: grid;
  grid-template-columns: repeat(14, 1fr);
  gap: 10px;
  height: 116px;
  margin-top: 8px;
}

.trend-column {
  display: flex;
  flex-direction: column;
  align-items: center;
  min-width: 0;
}

.bar-value {
  height: 16px;
  font-size: 10px;
  color: var(--ip-text-secondary);
  font-variant-numeric: tabular-nums;
}

.bar-track {
  display: flex;
  align-items: flex-end;
  width: 100%;
  max-width: 34px;
  flex: 1;
  border-radius: 4px 4px 0 0;
  background: linear-gradient(to top, rgba(0, 91, 172, 0.04), rgba(0, 91, 172, 0.09));
  overflow: hidden;
}

.bar-fill {
  width: 100%;
  min-height: 2px;
  border-radius: 4px 4px 0 0;
  background: linear-gradient(to top, var(--ip-primary), #5b8def);
  transition: height 0.25s ease;
}

.bar-fill.empty {
  background: var(--ip-border);
}

.bar-date {
  margin-top: 5px;
  font-size: 10px;
  color: var(--ip-text-muted);
  white-space: nowrap;
}

.log-card {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 180px;
  gap: 10px;
}

.log-filters {
  display: flex;
  align-items: center;
  gap: 8px;
}

.log-pagination {
  display: flex;
  justify-content: flex-end;
  flex: none;
}

@media (max-width: 1180px) {
  .metric-grid {
    grid-template-columns: repeat(4, minmax(110px, 1fr));
  }
}
</style>

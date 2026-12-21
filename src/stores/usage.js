// 本机使用记录状态：概览、趋势、日志筛选与分页。
import { defineStore } from 'pinia'
import { ref } from 'vue'
import * as api from '../api/tauri.js'
import { errorText, normalizeSummary } from '../utils/usage.js'

export const useUsageStore = defineStore('usage', () => {
  const summary = ref(normalizeSummary(null))
  const records = ref([])
  const total = ref(0)
  const page = ref(1)
  const pageSize = ref(50)
  const category = ref('')
  const days = ref(null)
  const loading = ref(false)
  const error = ref('')
  const clearing = ref(false)

  async function refresh() {
    loading.value = true
    error.value = ''
    const offset = (page.value - 1) * pageSize.value
    // Promise.resolve().then 同时把 IPC 桥缺失时的同步异常转成 rejected Promise，
    // 保证浏览器预览或后端失联时也能结束 loading 并展示可读错误。
    const [summaryResult, pageResult] = await Promise.allSettled([
      Promise.resolve().then(() => api.usageSummary()),
      Promise.resolve().then(() => api.usageQuery(category.value, days.value, pageSize.value, offset))
    ])
    if (summaryResult.status === 'fulfilled') {
      summary.value = normalizeSummary(summaryResult.value)
    } else {
      error.value = errorText(summaryResult.reason)
    }
    if (pageResult.status === 'fulfilled') {
      records.value = Array.isArray(pageResult.value?.items) ? pageResult.value.items : []
      total.value = Number(pageResult.value?.total) || 0
    } else {
      error.value = errorText(pageResult.reason)
    }
    loading.value = false
  }

  async function setFilter(nextCategory = '', nextDays = null) {
    // Element Plus 清空选择器时可能给 null、undefined 或 ''；
    // 统一转成后端接受的“空分类 / null 天数”。
    category.value = nextCategory || ''
    const parsedDays = Number(nextDays)
    days.value = Number.isFinite(parsedDays) && parsedDays > 0 ? Math.floor(parsedDays) : null
    page.value = 1
    await refresh()
  }

  async function setPage(nextPage) {
    page.value = Math.max(1, Number(nextPage) || 1)
    await refresh()
  }

  async function clear() {
    clearing.value = true
    try {
      const removed = await api.usageClear()
      page.value = 1
      await refresh()
      return removed
    } finally {
      clearing.value = false
    }
  }

  return {
    summary, records, total, page, pageSize, category, days,
    loading, error, clearing,
    refresh, setFilter, setPage, clear
  }
})

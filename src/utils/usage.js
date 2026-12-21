// 使用记录展示工具：事件中文名、分类、概览兜底和连续日期处理。

export const USAGE_CATEGORIES = [
  { value: 'system', label: '系统启动' },
  { value: 'analysis', label: '图像分析' },
  { value: 'batch', label: '批量处理' },
  { value: 'ledger', label: '巡检台账' },
  { value: 'export', label: '文件导出' },
  { value: 'report', label: '缺陷报告' },
  { value: 'settings', label: '阈值设置' },
  { value: 'help', label: '帮助引导' }
]

export const USAGE_EVENT_LABELS = {
  app_started: '启动应用',
  image_import: '导入辐射原图',
  batch_parse: '批量解析',
  roi_create: '新增 ROI',
  spot_add: '添加点测温',
  ledger_add: '新增台账',
  ledger_add_many: '批量入库',
  ledger_import: '导入台账 CSV',
  ledger_update: '更新台账',
  ledger_delete: '删除台账',
  export_csv: '导出温度矩阵 CSV',
  export_annotated: '导出标注 PNG',
  export_batch_csv: '导出批量结果 CSV',
  export_ledger_csv: '导出台账 CSV',
  report_export: '生成 Word 报告',
  settings_save: '保存阈值',
  help_open: '打开帮助中心',
  guide_complete: '完成新手引导'
}

const EMPTY_METRICS = {
  total_events: 0,
  app_starts: 0,
  images_imported: 0,
  batch_runs: 0,
  batch_images: 0,
  analysis_actions: 0,
  ledger_writes: 0,
  ledger_records: 0,
  exports: 0,
  reports: 0,
  guide_completed: 0,
  active_days: 0,
  last_used_at: null
}

function count(value) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

/** 本地日期 YYYY-MM-DD（不能用 toISOString，否则东八区凌晨会算到前一天） */
export function localDateKey(date = new Date()) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** 生成截至 today 的连续 14 个本地日期，并把后端计数填入，缺失日期补 0 */
export function normalizeDaily(daily, today = new Date()) {
  const counts = new Map()
  for (const item of Array.isArray(daily) ? daily : []) {
    if (item && /^\d{4}-\d{2}-\d{2}$/.test(String(item.date))) {
      counts.set(item.date, count(item.count))
    }
  }
  const out = []
  for (let offset = 13; offset >= 0; offset--) {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate())
    date.setDate(date.getDate() - offset)
    const key = localDateKey(date)
    out.push({ date: key, count: counts.get(key) || 0 })
  }
  return out
}

/** 兼容后端字段缺失/空响应，避免统计页因旧数据或 mock 缺字段而显示 NaN */
export function normalizeSummary(raw, today = new Date()) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const metrics = { ...EMPTY_METRICS }
  for (const key of Object.keys(EMPTY_METRICS)) {
    if (key === 'last_used_at') {
      metrics[key] = source[key] || null
    } else {
      metrics[key] = count(source[key])
    }
  }
  return { ...metrics, daily: normalizeDaily(source.daily, today) }
}

export function eventLabel(eventType) {
  return USAGE_EVENT_LABELS[eventType] || eventType || '未知操作'
}

export function categoryLabel(category) {
  return USAGE_CATEGORIES.find((item) => item.value === category)?.label || category || '其他'
}

export function formatUsedAt(value) {
  if (!value) return '暂无记录'
  return String(value).replace('T', ' ').slice(0, 19)
}

export function errorText(e) {
  return typeof e === 'string' ? e : e?.message || String(e)
}

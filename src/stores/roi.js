// ROI 状态：绘制工具、ROI 列表、后端统计与定级结果、三相比对告警
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import * as api from '../api/tauri.js'

let seq = 0
const nextId = () => `roi_${Date.now().toString(36)}_${seq++}`

// 使用统计是辅助功能：记录失败只写控制台，不得影响 ROI 绘制与测温。
function recordAction(eventType, detail) {
  Promise.resolve()
    .then(() => api.usageRecord(eventType, detail, 1))
    .catch((e) => {
      console.warn('使用记录写入失败', e)
    })
}

export const ROI_COLORS = ['#00A650', '#5B8DEF', '#F2B705', '#E02020', '#9B59B6', '#00BCD4']

export const useRoiStore = defineStore('roi', () => {
  const rois = ref([])
  const activeTool = ref('select') // select | rect | poly | line | pan
  const selectedId = ref(null)
  const drawing = ref(false) // 是否正在绘制（poly/line 未完成）
  const phaseAlert = ref(null) // F11 三相比对告警
  const spots = ref([]) // 点测温标记：{ id, x, y }，温度展示时实时计算

  const selectedRoi = computed(
    () => rois.value.find((r) => r.id === selectedId.value) || null
  )

  let spotSeq = 0
  function addSpot(x, y) {
    const spot = {
      id: `spot_${Date.now().toString(36)}_${spotSeq++}`,
      x: Math.floor(x),
      y: Math.floor(y)
    }
    spots.value.push(spot)
    recordAction('spot_add', `(${spot.x}, ${spot.y})`)
    return spot
  }

  function removeSpot(id) {
    const i = spots.value.findIndex((s) => s.id === id)
    if (i >= 0) spots.value.splice(i, 1)
  }

  function clearSpots() {
    spots.value = []
  }

  function setTool(tool) {
    activeTool.value = tool
    drawing.value = false
  }

  function addRoi(kind, shape, color) {
    const roi = {
      id: nextId(),
      kind,
      shape,
      label: `ROI-${rois.value.length + 1}`,
      phase: '', // 相别标记（A/B/C/N），三相比对用
      color: color || ROI_COLORS[rois.value.length % ROI_COLORS.length],
      stats: null, // { max, min, avg, delta_t, count }
      verdict: null, // { level, reason, exceeded }
      error: ''
    }
    rois.value.push(roi)
    selectedId.value = roi.id
    recordAction('roi_create', `${kind}:${roi.label}`)
    refreshStats(roi.id)
    return roi
  }

  function removeRoi(id) {
    const i = rois.value.findIndex((r) => r.id === id)
    if (i >= 0) rois.value.splice(i, 1)
    if (selectedId.value === id) selectedId.value = null
    comparePhases()
  }

  function clearAll() {
    rois.value = []
    selectedId.value = null
    drawing.value = false
    phaseAlert.value = null
    clearSpots()
  }

  function selectRoi(id) {
    selectedId.value = id
  }

  function updateShape(id, shape) {
    const roi = rois.value.find((r) => r.id === id)
    if (roi) {
      roi.shape = shape
      refreshStats(id)
    }
  }

  function setPhase(id, phase) {
    const roi = rois.value.find((r) => r.id === id)
    if (roi) {
      roi.phase = phase
      comparePhases()
    }
  }

  // 拖动 ROI 时会连续发起统计请求，用序号保证只回填最新一次的结果
  const statsSeq = new Map()

  async function refreshStats(id) {
    const roi = rois.value.find((r) => r.id === id)
    if (!roi) return
    const seq = (statsSeq.get(id) || 0) + 1
    statsSeq.set(id, seq)
    // 过期结果或 ROI 已被删除时直接丢弃，避免异步回调乱序覆盖面板
    const isLatest = () => statsSeq.get(id) === seq && rois.value.some((r) => r.id === id)
    try {
      const r = await api.roiStats(roi.shape)
      if (!isLatest()) return
      const stats = { max: r.max, min: r.min, avg: r.avg, delta_t: r.delta_t, count: r.count }
      // 后端随统计返回极值像素坐标；旧响应缺少该字段时不附加，保持兼容
      if (r.extrema?.max_pos) stats.max_pos = r.extrema.max_pos
      if (r.extrema?.min_pos) stats.min_pos = r.extrema.min_pos
      roi.stats = stats
      roi.verdict = r.verdict || null
      roi.histogram = r.histogram || null
      roi.error = ''
      // 线段额外拉取沿路径的温度剖面
      if (roi.kind === 'line') {
        try {
          const profile = await api.lineProfile(roi.shape)
          if (isLatest()) roi.profile = profile
        } catch (e) {
          if (isLatest()) roi.profile = null
        }
      }
    } catch (e) {
      if (!isLatest()) return
      roi.stats = null
      roi.verdict = null
      roi.histogram = null
      roi.profile = null
      roi.error = typeof e === 'string' ? e : e?.message || String(e)
    }
    comparePhases()
  }

  async function refreshAll() {
    await Promise.all(rois.value.map((r) => refreshStats(r.id)))
  }

  /// F11：A/B/C 相间最大温差比对（阈值由后端配置）
  async function comparePhases() {
    const entries = rois.value
      .filter((r) => r.phase && r.stats)
      .map((r) => [r.phase, r.stats.max])
    if (entries.length < 2) {
      phaseAlert.value = null
      return
    }
    try {
      phaseAlert.value = await api.phaseCompare(entries)
    } catch (e) {
      console.error('三相比对失败', e)
    }
  }

  return {
    rois, activeTool, selectedId, drawing, phaseAlert, spots, selectedRoi,
    setTool, addRoi, removeRoi, clearAll, selectRoi, updateShape, setPhase,
    addSpot, removeSpot, clearSpots,
    refreshStats, refreshAll, comparePhases
  }
})

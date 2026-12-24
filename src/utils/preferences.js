// 界面显示与测量默认值偏好：只保存在当前 WebView 的 localStorage，不上传、不跨机器同步。
// 与 photoSort.js 一致：storage 可注入，存储不可用或数据损坏时一律回退默认值。

import { PALETTE_OPTIONS } from './palettes.js'

export const DISPLAY_PREFS_KEY = 'ir-inspection-tool:display-prefs:v1'
export const MEASURE_PREFS_KEY = 'ir-inspection-tool:measure-prefs:v1'

/** 显示与标注默认偏好（新加载图片时套用） */
export const DISPLAY_DEFAULTS = {
  palette: 'iron',
  showTempMarks: true,
  isothermOn: false,
  isothermThreshold: 70
}

/** 测量默认值（工具栏初始值 / 可选强制套用） */
export const MEASURE_DEFAULTS = {
  emissivity: 0.95,
  distance: 5,
  applyOnLoad: false
}

const PALETTE_VALUES = new Set(PALETTE_OPTIONS.map((opt) => opt.value))

// 超温高亮阈值（℃）与后端温度阈值保持同一可调范围
const ISOTHERM_MIN = -50
const ISOTHERM_MAX = 500
const EMISSIVITY_MIN = 0.05
const EMISSIVITY_MAX = 1
const DISTANCE_MIN = 0.1
const DISTANCE_MAX = 10000

function defaultStorage() {
  try {
    return globalThis.localStorage
  } catch {
    return null
  }
}

/** 限制到指定范围的有限数；非法值返回 fallback */
function clampNumber(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/** 保留指定小数位，避免浮点尾差写入存储 */
function round(value, digits) {
  const base = 10 ** digits
  return Math.round(value * base) / base
}

/** 归一化显示偏好：调色板白名单、开关布尔化、阈值钳制 */
export function normalizeDisplayPrefs(value) {
  const source = value && typeof value === 'object' ? value : {}
  return {
    palette: PALETTE_VALUES.has(source.palette) ? source.palette : DISPLAY_DEFAULTS.palette,
    showTempMarks:
      typeof source.showTempMarks === 'boolean'
        ? source.showTempMarks
        : DISPLAY_DEFAULTS.showTempMarks,
    isothermOn:
      typeof source.isothermOn === 'boolean' ? source.isothermOn : DISPLAY_DEFAULTS.isothermOn,
    isothermThreshold: round(
      clampNumber(source.isothermThreshold, ISOTHERM_MIN, ISOTHERM_MAX, DISPLAY_DEFAULTS.isothermThreshold),
      1
    )
  }
}

/** 归一化测量默认值：发射率 0.05~1、距离 0.1~10000 米、套用开关布尔化 */
export function normalizeMeasurePrefs(value) {
  const source = value && typeof value === 'object' ? value : {}
  return {
    emissivity: round(
      clampNumber(source.emissivity, EMISSIVITY_MIN, EMISSIVITY_MAX, MEASURE_DEFAULTS.emissivity),
      2
    ),
    distance: round(
      clampNumber(source.distance, DISTANCE_MIN, DISTANCE_MAX, MEASURE_DEFAULTS.distance),
      1
    ),
    applyOnLoad:
      typeof source.applyOnLoad === 'boolean' ? source.applyOnLoad : MEASURE_DEFAULTS.applyOnLoad
  }
}

/** 通用读取：缺失/损坏/存储不可用都回退默认值 */
function readPrefs(key, normalize, defaults, storage) {
  if (!storage) return { ...defaults }
  try {
    const text = storage.getItem(key)
    if (!text) return { ...defaults }
    return normalize(JSON.parse(text))
  } catch {
    return { ...defaults }
  }
}

/** 通用写入：失败返回 false，不影响应用使用 */
function savePrefs(key, value, storage) {
  if (!storage) return false
  try {
    storage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

export function readDisplayPrefs(storage = defaultStorage()) {
  return readPrefs(DISPLAY_PREFS_KEY, normalizeDisplayPrefs, DISPLAY_DEFAULTS, storage)
}

export function saveDisplayPrefs(value, storage = defaultStorage()) {
  return savePrefs(DISPLAY_PREFS_KEY, normalizeDisplayPrefs(value), storage)
}

export function readMeasurePrefs(storage = defaultStorage()) {
  return readPrefs(MEASURE_PREFS_KEY, normalizeMeasurePrefs, MEASURE_DEFAULTS, storage)
}

export function saveMeasurePrefs(value, storage = defaultStorage()) {
  return savePrefs(MEASURE_PREFS_KEY, normalizeMeasurePrefs(value), storage)
}

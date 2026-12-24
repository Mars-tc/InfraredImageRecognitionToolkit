import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DISPLAY_DEFAULTS,
  DISPLAY_PREFS_KEY,
  MEASURE_DEFAULTS,
  MEASURE_PREFS_KEY,
  normalizeDisplayPrefs,
  normalizeMeasurePrefs,
  readDisplayPrefs,
  readMeasurePrefs,
  saveDisplayPrefs,
  saveMeasurePrefs
} from '../src/utils/preferences.js'

/** 内存版 localStorage：支持读取/写入/损坏数据注入 */
function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null
    },
    setItem(key, value) {
      map.set(key, String(value))
    },
    get raw() {
      return map
    }
  }
}

test('显示偏好：非法值归一化与阈值钳制', () => {
  const prefs = normalizeDisplayPrefs({
    palette: 'unknown',
    showTempMarks: 'no',
    isothermOn: 1,
    isothermThreshold: 9999
  })
  assert.equal(prefs.palette, DISPLAY_DEFAULTS.palette)
  assert.equal(prefs.showTempMarks, DISPLAY_DEFAULTS.showTempMarks)
  assert.equal(prefs.isothermOn, DISPLAY_DEFAULTS.isothermOn)
  assert.equal(prefs.isothermThreshold, 500)

  assert.equal(normalizeDisplayPrefs({ isothermThreshold: -100 }).isothermThreshold, -50)
  assert.equal(normalizeDisplayPrefs({ isothermThreshold: NaN }).isothermThreshold, 70)
  assert.equal(normalizeDisplayPrefs(null).palette, 'iron')
  assert.equal(normalizeDisplayPrefs({ palette: 'gray' }).palette, 'gray')
})

test('测量默认值：发射率/距离越界钳制与精度', () => {
  const high = normalizeMeasurePrefs({ emissivity: 5, distance: 999999 })
  assert.equal(high.emissivity, 1)
  assert.equal(high.distance, 10000)

  const low = normalizeMeasurePrefs({ emissivity: -1, distance: 0 })
  assert.equal(low.emissivity, 0.05)
  assert.equal(low.distance, 0.1)

  const rounded = normalizeMeasurePrefs({ emissivity: 0.9123, distance: 3.456 })
  assert.equal(rounded.emissivity, 0.91)
  assert.equal(rounded.distance, 3.5)

  assert.equal(normalizeMeasurePrefs(null).applyOnLoad, false)
  assert.equal(normalizeMeasurePrefs({ applyOnLoad: 'yes' }).applyOnLoad, false)
  assert.equal(normalizeMeasurePrefs({ applyOnLoad: true }).applyOnLoad, true)
})

test('偏好读写：往返、空存储、损坏 JSON 与不可用存储', () => {
  const storage = memoryStorage()

  assert.equal(saveDisplayPrefs({ palette: 'rainbow', isothermThreshold: 88 }, storage), true)
  assert.deepEqual(readDisplayPrefs(storage).palette, 'rainbow')
  assert.equal(readDisplayPrefs(storage).isothermThreshold, 88)
  assert.ok(storage.raw.get(DISPLAY_PREFS_KEY))

  assert.equal(saveMeasurePrefs({ emissivity: 0.88, distance: 12 }, storage), true)
  assert.equal(readMeasurePrefs(storage).emissivity, 0.88)
  assert.equal(readMeasurePrefs(storage).distance, 12)
  assert.ok(storage.raw.get(MEASURE_PREFS_KEY))

  // 空存储与损坏 JSON 一律回退默认值
  assert.deepEqual(readDisplayPrefs(memoryStorage()), DISPLAY_DEFAULTS)
  assert.deepEqual(readMeasurePrefs(memoryStorage()), MEASURE_DEFAULTS)
  assert.deepEqual(readDisplayPrefs(memoryStorage({ [DISPLAY_PREFS_KEY]: '{bad json' })), DISPLAY_DEFAULTS)
  assert.deepEqual(readMeasurePrefs(memoryStorage({ [MEASURE_PREFS_KEY]: 'not-json' })), MEASURE_DEFAULTS)

  // 存储不可用时不抛错，读取回退默认、写入返回 false
  assert.deepEqual(readDisplayPrefs(null), DISPLAY_DEFAULTS)
  assert.deepEqual(readMeasurePrefs(null), MEASURE_DEFAULTS)
  assert.equal(saveDisplayPrefs(DISPLAY_DEFAULTS, null), false)
  assert.equal(saveMeasurePrefs(MEASURE_DEFAULTS, null), false)
})

// 应用设置：缺陷阈值（F12）、照片切换排序、显示/测量默认偏好
import { defineStore } from 'pinia'
import { ref } from 'vue'
import * as api from '../api/tauri.js'
import { normalizePhotoSort, readPhotoSort, savePhotoSort } from '../utils/photoSort.js'
import {
  DISPLAY_DEFAULTS,
  MEASURE_DEFAULTS,
  normalizeDisplayPrefs,
  normalizeMeasurePrefs,
  readDisplayPrefs,
  readMeasurePrefs,
  saveDisplayPrefs,
  saveMeasurePrefs
} from '../utils/preferences.js'

export const useSettingsStore = defineStore('settings', () => {
  const thresholds = ref({ joint_temp: 70, delta_t: 10, phase_delta_t: 5 })
  const loaded = ref(false)
  const photoSort = ref(readPhotoSort())
  // 显示与标注默认偏好（localStorage）
  const display = ref(readDisplayPrefs())
  // 测量默认值（localStorage）
  const measure = ref(readMeasurePrefs())

  async function load() {
    if (loaded.value) return
    try {
      thresholds.value = await api.getSettings()
      loaded.value = true
    } catch (e) {
      console.error('读取阈值失败', e)
    }
  }

  async function save(next) {
    thresholds.value = await api.setSettings(next)
    return thresholds.value
  }

  /** 切换照片排序偏好：立即更新内存并写入本机 localStorage */
  function setPhotoSort(value) {
    photoSort.value = normalizePhotoSort(value)
    savePhotoSort(photoSort.value)
  }

  /** 合并修改显示偏好：归一化后立即落盘，供画布与新加载图片使用 */
  function setDisplay(patch) {
    display.value = normalizeDisplayPrefs({ ...display.value, ...patch })
    saveDisplayPrefs(display.value)
    return display.value
  }

  /** 合并修改测量默认值：归一化后立即落盘 */
  function setMeasure(patch) {
    measure.value = normalizeMeasurePrefs({ ...measure.value, ...patch })
    saveMeasurePrefs(measure.value)
    return measure.value
  }

  /** 恢复默认偏好：只重置显示/测量偏好，不动阈值与照片排序 */
  function resetPreferences() {
    display.value = { ...DISPLAY_DEFAULTS }
    measure.value = { ...MEASURE_DEFAULTS }
    saveDisplayPrefs(display.value)
    saveMeasurePrefs(measure.value)
  }

  return {
    thresholds,
    loaded,
    load,
    save,
    photoSort,
    setPhotoSort,
    display,
    measure,
    setDisplay,
    setMeasure,
    resetPreferences
  }
})

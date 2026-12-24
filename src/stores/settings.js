// 应用设置：缺陷阈值（F12）与照片切换排序偏好
import { defineStore } from 'pinia'
import { ref } from 'vue'
import * as api from '../api/tauri.js'
import { normalizePhotoSort, readPhotoSort, savePhotoSort } from '../utils/photoSort.js'

export const useSettingsStore = defineStore('settings', () => {
  const thresholds = ref({ joint_temp: 70, delta_t: 10, phase_delta_t: 5 })
  const loaded = ref(false)
  const photoSort = ref(readPhotoSort())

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

  return { thresholds, loaded, load, save, photoSort, setPhotoSort }
})

// 当前图片状态：温度矩阵、元数据、调色板与色标、缩放平移、同文件夹切换
import { defineStore } from 'pinia'
import { ref, computed, watch } from 'vue'
import * as api from '../api/tauri.js'
import { buildLut } from '../utils/palettes.js'
import { useSettingsStore } from './settings.js'

export const useImageStore = defineStore('image', () => {
  const settings = useSettingsStore()
  const meta = ref(null)
  const temps = ref(null) // Float32Array（行主序 w×h）
  const width = ref(0)
  const height = ref(0)
  const currentPath = ref('') // 最近一次尝试加载的路径
  const folderImages = ref([]) // 同文件夹 JPG 列表 [{ path, file_name }]
  const folderIndex = ref(-1) // 当前照片在列表中的下标（-1 表示未定位）

  // 会话内可临时切换；初始值取设置页的显示默认偏好
  const palette = ref(settings.display.palette)
  const scaleMin = ref(null) // null = 自动（用矩阵实际范围）
  const scaleMax = ref(null)
  const zoom = ref(1)
  const panX = ref(0)
  const panY = ref(0)

  const loading = ref(false)
  const error = ref('')
  const hover = ref(null) // { x, y, temp }
  const extrema = ref(null) // 全图极值 { max, min, max_pos, min_pos }
  const showTempMarks = ref(settings.display.showTempMarks) // 画布温度标注总开关
  const isothermOn = ref(settings.display.isothermOn) // 超温区域高亮开关
  const isothermThreshold = ref(settings.display.isothermThreshold) // 超温高亮阈值（℃）

  // 设置页修改显示偏好后立即作用于当前画布，并作为后续加载的默认值
  watch(
    () => settings.display,
    (prefs) => {
      palette.value = prefs.palette
      showTempMarks.value = prefs.showTempMarks
      isothermOn.value = prefs.isothermOn
      isothermThreshold.value = prefs.isothermThreshold
    },
    { deep: true }
  )

  const lut = computed(() => buildLut(palette.value))

  const hasImage = computed(() => !!temps.value)

  const effectiveMin = computed(() =>
    scaleMin.value !== null ? scaleMin.value : meta.value?.temp_min ?? 0
  )
  const effectiveMax = computed(() =>
    scaleMax.value !== null ? scaleMax.value : meta.value?.temp_max ?? 1
  )

  const folderPosition = computed(() =>
    folderIndex.value >= 0 ? `${folderIndex.value + 1}/${folderImages.value.length}` : ''
  )
  const canPrev = computed(() => folderIndex.value > 0)
  const canNext = computed(
    () => folderIndex.value >= 0 && folderIndex.value < folderImages.value.length - 1
  )

  function tempAt(x, y) {
    if (!temps.value) return null
    const ix = Math.floor(x)
    const iy = Math.floor(y)
    if (ix < 0 || iy < 0 || ix >= width.value || iy >= height.value) return null
    return temps.value[iy * width.value + ix]
  }

  // 全图极值由后端一次扫描产出并缓存；失败时静默降级为「无全图标注」
  async function refreshExtrema() {
    try {
      extrema.value = await api.imageExtrema()
    } catch (e) {
      extrema.value = null
      console.error('读取全图极值失败', e)
    }
  }

  function toggleTempMarks() {
    showTempMarks.value = !showTempMarks.value
  }

  function setIsotherm(on, threshold) {
    isothermOn.value = !!on
    if (Number.isFinite(threshold)) isothermThreshold.value = threshold
  }

  function toggleIsotherm() {
    isothermOn.value = !isothermOn.value
  }

  // 路径末段（兼容 Windows 反斜杠与 POSIX 斜杠）
  function baseName(path) {
    return String(path || '').split(/[\\/]/).pop() || ''
  }

  // 在当前文件夹列表中定位照片：优先精确路径，找不到时按文件名忽略大小写兜底
  function locateFolderIndex(path) {
    const exact = folderImages.value.findIndex((it) => it.path === path)
    if (exact >= 0) return exact
    const name = baseName(path).toLowerCase()
    return folderImages.value.findIndex(
      (it) => String(it.file_name || baseName(it.path)).toLowerCase() === name
    )
  }

  // 刷新同文件夹列表；失败时静默降级，不阻断图片加载
  async function refreshFolder(path) {
    try {
      const list = await api.listFolderImages(path, settings.photoSort)
      folderImages.value = Array.isArray(list) ? list : []
    } catch (e) {
      folderImages.value = []
      console.error('读取同文件夹照片失败', e)
    }
    folderIndex.value = locateFolderIndex(path)
  }

  async function load(path, distance = null) {
    loading.value = true
    error.value = ''
    currentPath.value = path
    try {
      // 「导入时套用默认测量参数」：距离在解析阶段直接覆盖，发射率随后重算一次，
      // 温度矩阵仍只取一次，避免重复计算。
      const applyMeasure = settings.measure.applyOnLoad
      const useDistance = applyMeasure ? settings.measure.distance : distance
      let m = await api.loadImage(path, useDistance)
      if (applyMeasure && Number.isFinite(settings.measure.emissivity)) {
        m = await api.setEmissivity(settings.measure.emissivity)
      }
      meta.value = m
      width.value = m.width
      height.value = m.height
      // 套用显示默认偏好：调色板 / 温度标注 / 超温高亮
      palette.value = settings.display.palette
      showTempMarks.value = settings.display.showTempMarks
      isothermOn.value = settings.display.isothermOn
      isothermThreshold.value = settings.display.isothermThreshold
      const t = await api.getTemps()
      temps.value = t
      await refreshExtrema()
      // 新图片重置色标与视图
      scaleMin.value = null
      scaleMax.value = null
      zoom.value = 1
      panX.value = 0
      panY.value = 0
    } catch (e) {
      error.value = typeof e === 'string' ? e : e?.message || String(e)
      meta.value = null
      temps.value = null
      extrema.value = null
    } finally {
      // 无论加载成功与否都刷新列表：切到非辐射图时仍可继续切走
      await refreshFolder(path)
      loading.value = false
    }
  }

  // 按当前文件夹顺序切换照片：delta = -1 上一张，+1 下一张
  async function stepPhoto(delta) {
    if (loading.value) return false
    const target = folderIndex.value + delta
    if (folderIndex.value < 0 || target < 0 || target >= folderImages.value.length) return false
    await load(folderImages.value[target].path)
    return true
  }

  async function prevPhoto() {
    return stepPhoto(-1)
  }

  async function nextPhoto() {
    return stepPhoto(1)
  }

  // 开发/自验钩子：URL 带 ?img=绝对路径 或 vite 环境变量 VITE_AUTO_LOAD_IMG 时自动加载
  function autoLoadFromUrl() {
    const params = new URLSearchParams(window.location.search)
    const img = params.get('img') || import.meta.env.VITE_AUTO_LOAD_IMG || ''
    if (img) load(img)
  }

  async function setPalette(name) {
    palette.value = name
  }

  function setScale(min, max) {
    scaleMin.value = min
    scaleMax.value = max
  }

  function autoScale() {
    scaleMin.value = null
    scaleMax.value = null
  }

  async function changeEmissivity(value) {
    try {
      meta.value = await api.setEmissivity(value)
      temps.value = await api.getTemps()
      await refreshExtrema()
    } catch (e) {
      error.value = typeof e === 'string' ? e : e?.message || String(e)
    }
  }

  async function changeDistance(value) {
    try {
      meta.value = await api.setDistance(value)
      temps.value = await api.getTemps()
      await refreshExtrema()
    } catch (e) {
      error.value = typeof e === 'string' ? e : e?.message || String(e)
    }
  }

  function setHover(x, y) {
    const t = tempAt(x, y)
    hover.value = { x, y, temp: t }
  }

  function clearHover() {
    hover.value = null
  }

  function reset() {
    meta.value = null
    temps.value = null
    width.value = 0
    height.value = 0
    error.value = ''
    hover.value = null
    extrema.value = null
    currentPath.value = ''
    folderImages.value = []
    folderIndex.value = -1
  }

  return {
    meta, temps, width, height,
    currentPath, folderImages, folderIndex, folderPosition, canPrev, canNext,
    palette, scaleMin, scaleMax, zoom, panX, panY,
    loading, error, hover, extrema, showTempMarks,
    isothermOn, isothermThreshold, lut, hasImage, effectiveMin, effectiveMax,
    tempAt, load, setPalette, setScale, autoScale,
    changeEmissivity, changeDistance, setHover, clearHover, reset, autoLoadFromUrl,
    refreshExtrema, toggleTempMarks, setIsotherm, toggleIsotherm,
    refreshFolder, stepPhoto, prevPhoto, nextPhoto
  }
})

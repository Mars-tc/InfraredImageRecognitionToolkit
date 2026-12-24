<script setup>
import { computed, ref, onMounted, onBeforeUnmount, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { useImageStore } from '../stores/image.js'
import { useRoiStore } from '../stores/roi.js'
import { useViewStore } from '../stores/view.js'
import { useSettingsStore } from '../stores/settings.js'
import { pickImage, pickSave, exportCsv, exportAnnotated, onFileDrop } from '../api/tauri.js'
import { fmtTemp } from '../utils/format.js'
import { buildSpotMarks, buildTempMarks } from '../utils/tempMarks.js'
import { buildLedgerDraft } from '../utils/ledgerDraft.js'
import CanvasView from './CanvasView.vue'
import ColorScale from './ColorScale.vue'
import RoiPanel from './RoiPanel.vue'
import MetaPanel from './MetaPanel.vue'
import LedgerSaveDialog from './LedgerSaveDialog.vue'

const store = useImageStore()
const roiStore = useRoiStore()
const view = useViewStore()
const settings = useSettingsStore()
const dragging = ref(false)
const ledgerOpen = ref(false)
const emissivityInput = ref(settings.measure.emissivity)
const distanceInput = ref(settings.measure.distance)
const IMAGE_FILE_RE = /\.jpe?g$/i
let stopFileDrop = null
const ledgerDraft = computed(() =>
  buildLedgerDraft({
    meta: store.meta,
    roi: roiStore.selectedRoi,
    extrema: store.extrema
  })
)

onMounted(() => {
  store.autoLoadFromUrl()
  // Windows 下原生拖放由 Tauri 接管，页面内 HTML5 drop 不会触发，
  // 需监听窗口级文件拖放事件拿到真实路径后切到分析页打开。
  stopFileDrop = onFileDrop({
    onHover: () => {
      dragging.value = true
    },
    onDrop: (paths) => {
      dragging.value = false
      openDroppedPaths(paths)
    },
    onCancel: () => {
      dragging.value = false
    }
  })
  window.addEventListener('keydown', onPhotoKeyDown)
})

onBeforeUnmount(() => {
  if (stopFileDrop) stopFileDrop()
  window.removeEventListener('keydown', onPhotoKeyDown)
})

// 排序方式变化后立即刷新当前文件夹顺序并重新定位当前照片
watch(
  () => settings.photoSort,
  () => {
    if (store.currentPath) store.refreshFolder(store.currentPath)
  }
)

// 键盘 ← / → 切换同文件夹照片；输入框、弹窗与引导遮罩打开时不触发
function onPhotoKeyDown(e) {
  if (view.activeView !== 'analysis') return
  if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return
  const tag = e.target?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return
  if (e.target?.closest?.('.el-dialog, .el-overlay, .el-message-box, .el-tour, [role="dialog"]')) return
  if (e.key === 'ArrowLeft' && store.canPrev && !store.loading) {
    e.preventDefault()
    store.prevPhoto()
  } else if (e.key === 'ArrowRight' && store.canNext && !store.loading) {
    e.preventDefault()
    store.nextPhoto()
  }
}

// meta 更新后同步工具栏输入框；字段缺失时回退设置页的测量默认值
watch(
  () => store.meta,
  (m) => {
    if (!m) return
    emissivityInput.value = Number.isFinite(m.emissivity)
      ? Number(m.emissivity.toFixed(2))
      : settings.measure.emissivity
    distanceInput.value =
      Number.isFinite(m.distance) && m.distance > 0
        ? Number(m.distance.toFixed(1))
        : settings.measure.distance
  }
)

const statusText = computed(() => {
  if (store.loading) return '解析中…'
  if (store.error) return store.error
  if (!store.hasImage) return '拖拽或点击导入辐射原图（R-JPEG）'
  return store.meta?.file_name || ''
})

const hoverText = computed(() => {
  const h = store.hover
  if (!h || h.temp === null) return '--'
  return `(${h.x}, ${h.y})  ${fmtTemp(h.temp)}`
})

async function onImport() {
  try {
    const path = await pickImage()
    if (path) await store.load(path)
  } catch (e) {
    ElMessage.error(e?.message || '导入失败')
  }
}

// 从拖入的路径中挑出第一张 R-JPEG 原图并打开（原生拖放与 HTML5 拖放共用）
function openDroppedPaths(paths) {
  const path = (paths || []).find((p) => IMAGE_FILE_RE.test(p))
  if (!path) {
    ElMessage.warning('仅支持拖入 R-JPEG 红外辐射原图（.jpg / .jpeg）')
    return
  }
  view.openInAnalysis(path)
}

function onDrop(e) {
  dragging.value = false
  const file = e.dataTransfer?.files?.[0]
  const path = file?.path || file?.rawPath
  if (!path) {
    ElMessage.warning('请直接拖入文件（从文件管理器拖入）')
    return
  }
  openDroppedPaths([path])
}

async function applyEmissivity() {
  await store.changeEmissivity(Number(emissivityInput.value))
}

async function applyDistance() {
  await store.changeDistance(Number(distanceInput.value))
}

// F8：导出温度矩阵 CSV
async function onExportCsv() {
  const base = (store.meta?.file_name || 'image').replace(/\.jpe?g$/i, '')
  try {
    const path = await pickSave(`${base}_温度矩阵.csv`, ['csv'])
    if (!path) return
    const n = await exportCsv(path)
    ElMessage.success(`已导出 ${n} 个像素的温度矩阵`)
  } catch (e) {
    ElMessage.error(typeof e === 'string' ? e : e?.message || '导出失败')
  }
}

// F8：导出带 ROI 标注的红外 PNG
async function onExportPng() {
  const base = (store.meta?.file_name || 'image').replace(/\.jpe?g$/i, '')
  try {
    const path = await pickSave(`${base}_标注图.png`, ['png'])
    if (!path) return
    // 与画布所见一致：开关关闭时不带极值标注，导出侧用 ASCII 标签 + RGB 颜色
    const marks = store.showTempMarks
      ? buildTempMarks({
          extrema: store.extrema,
          rois: roiStore.rois,
          selectedId: roiStore.selectedId
        }).map((m) => ({ x: m.x, y: m.y, label: m.ascii, color: m.rgb }))
      : []
    // 点测温是用户显式标记，不受极值标注开关影响
    const spotMarks = buildSpotMarks({
      spots: roiStore.spots,
      tempAt: (x, y) => store.tempAt(x, y)
    }).map((m) => ({ x: m.x, y: m.y, label: m.ascii, color: m.rgb }))
    await exportAnnotated(path, roiStore.rois.map((r) => r.shape), [...marks, ...spotMarks])
    ElMessage.success('标注图已导出')
  } catch (e) {
    ElMessage.error(typeof e === 'string' ? e : e?.message || '导出失败')
  }
}
</script>

<template>
  <div class="analysis-view">
    <div class="toolbar">
      <el-button type="primary" :icon="'FolderOpened'" data-guide="import-image" @click="onImport">导入辐射原图</el-button>
      <div class="photo-nav">
        <el-button
          :icon="'ArrowLeft'"
          :disabled="!store.canPrev || store.loading"
          title="上一张（←）"
          @click="store.prevPhoto()"
        >上一张</el-button>
        <span class="photo-pos" :title="store.currentPath || ''">{{ store.folderPosition || '--' }}</span>
        <el-button
          :icon="'ArrowRight'"
          :disabled="!store.canNext || store.loading"
          title="下一张（→）"
          @click="store.nextPhoto()"
        >下一张</el-button>
      </div>
      <el-button :icon="'Download'" :disabled="!store.hasImage" @click="onExportCsv">导出 CSV</el-button>
      <el-button :icon="'Picture'" :disabled="!store.hasImage" @click="onExportPng">导出标注图</el-button>
      <el-button :icon="'Notebook'" :disabled="!store.hasImage" @click="ledgerOpen = true">存入台账</el-button>
      <div class="toolbar-spacer" />
      <div class="toolbar-field">
        <span class="field-label">发射率</span>
        <el-input-number v-model="emissivityInput" :min="0.05" :max="1" :step="0.01" :precision="2" size="small" :controls="false" style="width: 80px" @change="applyEmissivity" />
      </div>
      <div class="toolbar-field">
        <span class="field-label">距离(m)</span>
        <el-input-number v-model="distanceInput" :min="0.1" :max="10000" :step="1" size="small" :controls="false" style="width: 80px" @change="applyDistance" />
      </div>
    </div>

    <div class="analysis-body">
      <div
        class="canvas-area"
        data-guide="canvas-tools"
        :class="{ dragging }"
        @dragover.prevent="dragging = true"
        @dragleave.prevent="dragging = false"
        @drop.prevent="onDrop"
      >
        <div v-if="!store.hasImage" class="canvas-placeholder">
          <el-icon :size="52" color="#5E6D82"><Camera /></el-icon>
          <p class="ph-title">拖拽红外辐射原图到此处</p>
          <p class="ph-sub">支持御 3T / Mavic 2 行业进阶版 / FLIR 的 R-JPEG（需在相机端开启保存原图）</p>
        </div>
        <CanvasView v-else class="canvas-mounted" />
      </div>

      <aside class="roi-column">
        <section class="panel-card roi-card">
          <RoiPanel />
        </section>
      </aside>

      <aside class="side-panel">
        <section class="panel-card color-card">
          <ColorScale />
        </section>

        <MetaPanel class="meta-holder" />
      </aside>
    </div>

    <footer class="status-bar">
      <span class="status-file">{{ statusText }}</span>
      <span class="status-hover">{{ hoverText }}</span>
    </footer>

    <LedgerSaveDialog v-model="ledgerOpen" :draft="ledgerDraft" />
  </div>
</template>

<style scoped>
.analysis-view {
  display: flex;
  flex-direction: column;
  height: 100%;
  gap: 12px;
}

.toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  background: var(--ip-surface);
  border: 1px solid var(--ip-border);
  border-radius: var(--ip-radius);
  box-shadow: var(--ip-shadow);
}

.toolbar-spacer {
  flex: 1;
}

.photo-nav {
  display: flex;
  align-items: center;
  gap: 6px;
}

.photo-pos {
  min-width: 42px;
  text-align: center;
  font-size: 12px;
  color: var(--ip-text-secondary);
  font-variant-numeric: tabular-nums;
}

.toolbar-field {
  display: flex;
  align-items: center;
  gap: 6px;
}

.field-label {
  font-size: 12px;
  color: var(--ip-text-secondary);
}

.analysis-body {
  display: flex;
  flex: 1;
  min-height: 0;
  gap: 12px;
}

.canvas-area {
  position: relative;
  flex: 1;
  min-width: 0;
  background: var(--ip-canvas-bg);
  border: 1px solid var(--ip-border);
  border-radius: var(--ip-radius);
  overflow: hidden;
}

.canvas-area.dragging {
  outline: 2px dashed var(--ip-primary);
  outline-offset: -8px;
}

/* 占位符自行撑满并居中（不能用 grid 容器居中，否则子项百分比高度塌陷） */
.canvas-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
}

.canvas-mounted {
  width: 100%;
  height: 100%;
}

.ph-title {
  margin: 0;
  font-size: 15px;
  color: #c9d2dd;
}

.ph-sub,
.dim-text {
  margin: 0;
  font-size: 12px;
  color: #6b7a8d;
}

/* ROI 独立成列，整列高度都留给列表；右侧只放色标与元数据 */
.roi-column {
  display: flex;
  flex-direction: column;
  flex: none;
  width: 340px;
  min-height: 0;
}

.side-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: none;
  width: 300px;
  min-height: 0;
  overflow-y: auto;
}

.panel-card {
  padding: 12px 14px;
  background: var(--ip-surface);
  border: 1px solid var(--ip-border);
  border-radius: var(--ip-radius);
  box-shadow: var(--ip-shadow);
}

.color-card,
.meta-holder {
  flex: none;
}

.roi-card {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.status-bar {
  display: flex;
  justify-content: space-between;
  padding: 6px 14px;
  background: var(--ip-surface);
  border: 1px solid var(--ip-border);
  border-radius: var(--ip-radius);
  font-size: 12px;
  color: var(--ip-text-secondary);
}

.status-hover {
  font-variant-numeric: tabular-nums;
}
</style>

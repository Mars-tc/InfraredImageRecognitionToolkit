<script setup>
import { ref, computed, onMounted, nextTick } from 'vue'
import { ElMessage } from 'element-plus'
import { Setting, QuestionFilled, DataLine } from '@element-plus/icons-vue'
import AnalysisView from './components/AnalysisView.vue'
import BatchPanel from './components/BatchPanel.vue'
import LedgerPanel from './components/LedgerPanel.vue'
import UsagePanel from './components/UsagePanel.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import HelpCenter from './components/HelpCenter.vue'
import GuideTour from './components/GuideTour.vue'
import { useViewStore } from './stores/view.js'
import { probeBackend, usageRecord } from './api/tauri.js'
import { markGuideCompleted, shouldShowGuideAutomatically } from './utils/helpProgress.js'

const view = useViewStore()
const settingsOpen = ref(false)
const helpOpen = ref(false)
const guideOpen = ref(false)

onMounted(async () => {
  // 启动探活：窗口与后端失联（旧窗口残留）时立即明确提示，而不是按钮点了没反应
  try {
    await probeBackend()
  } catch (e) {
    ElMessage.error({ message: e?.message || '后端未连接', duration: 8000, showClose: true })
  }
  // 等主界面与三个视图完成挂载后再定位引导目标。
  if (shouldShowGuideAutomatically()) {
    await nextTick()
    guideOpen.value = true
  }
})

async function restartGuide() {
  // 引导前两步位于分析页，先切回并等待 DOM 更新。
  view.activeView = 'analysis'
  await nextTick()
  guideOpen.value = true
}

function finishGuide(detail) {
  markGuideCompleted()
  guideOpen.value = false
  Promise.resolve()
    .then(() => usageRecord('guide_complete', detail || '完成新手引导', 1))
    .catch(() => {})
}

function onGuideClose() {
  // 跳过、关闭、Esc 都视为已读，避免每次启动重复打扰；手动重播仍可使用。
  markGuideCompleted()
  guideOpen.value = false
}

const views = [
  { key: 'analysis', label: '图像分析', icon: 'Picture', guide: '' },
  { key: 'batch', label: '批量处理', icon: 'Files', guide: 'batch-view' },
  { key: 'ledger', label: '巡检台账', icon: 'Notebook', guide: 'ledger-view' },
  { key: 'usage', label: '使用情况', icon: 'DataLine', guide: '' }
]

const viewTitle = computed(() => views.find((v) => v.key === view.activeView)?.label ?? '')
</script>

<template>
  <div class="app-shell">
    <header class="app-header">
      <div class="brand" data-guide="app-brand">
        <div class="brand-logo">IR</div>
        <div class="brand-text">
          <span class="brand-name">红外照片分析工具</span>
          <span class="brand-sub">@Mars-GTC</span>
        </div>
      </div>
      <nav class="app-nav">
        <button
          v-for="v in views"
          :key="v.key"
          type="button"
          class="nav-btn"
          :class="{ active: view.activeView === v.key }"
          :data-guide="v.guide || undefined"
          @click="view.activeView = v.key"
        >
          <el-icon><component :is="v.icon" /></el-icon>
          <span>{{ v.label }}</span>
        </button>
      </nav>
      <div class="app-header-right">
        <button type="button" class="nav-btn" @click="settingsOpen = true">
          <el-icon><Setting /></el-icon>
          <span>阈值设置</span>
        </button>
        <button type="button" class="nav-btn" data-guide="help-button" @click="helpOpen = true">
          <el-icon><QuestionFilled /></el-icon>
          <span>使用帮助</span>
        </button>
        <span class="env-badge">离线环境可用</span>
      </div>
    </header>
    <SettingsDialog v-model="settingsOpen" />
    <HelpCenter v-model="helpOpen" @restart-guide="restartGuide" />
    <GuideTour
      v-model="guideOpen"
      @finish="finishGuide"
      @close="onGuideClose"
      @update:model-value="(open) => { if (!open) onGuideClose() }"
    />

    <main class="app-main">
      <AnalysisView v-show="view.activeView === 'analysis'" class="view-pane" />
      <BatchPanel v-show="view.activeView === 'batch'" class="view-pane" />
      <LedgerPanel v-show="view.activeView === 'ledger'" class="view-pane" />
      <UsagePanel v-if="view.activeView === 'usage'" class="view-pane" />
    </main>

    <footer class="app-status">
      <span>{{ viewTitle }}</span>
      <span class="status-dot" /> 就绪
    </footer>
  </div>
</template>

<style scoped>
.app-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
}

.app-header {
  display: flex;
  align-items: center;
  gap: 24px;
  height: 56px;
  padding: 0 20px;
  background: var(--ip-surface);
  border-bottom: 1px solid var(--ip-border);
  box-shadow: var(--ip-shadow);
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
}

.brand-logo {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 8px;
  background: linear-gradient(135deg, var(--ip-primary), var(--ip-accent));
  color: #fff;
  font-weight: 700;
  font-size: 13px;
  letter-spacing: 0.5px;
}

.brand-text {
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}

.brand-name {
  font-size: 15px;
  font-weight: 600;
}

.brand-sub {
  font-size: 11px;
  color: var(--ip-text-muted);
}

.app-nav {
  display: flex;
  gap: 4px;
  margin-left: 8px;
}

.nav-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 16px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--ip-text-secondary);
  font-size: 13px;
  cursor: pointer;
  transition: all 0.2s ease;
}

.nav-btn:hover {
  background: #eef2f7;
  color: var(--ip-primary);
}

.nav-btn.active {
  background: rgba(0, 91, 172, 0.1);
  color: var(--ip-primary);
  font-weight: 600;
}

.app-header-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 12px;
}

.env-badge {
  padding: 4px 12px;
  border-radius: 999px;
  background: rgba(0, 166, 80, 0.1);
  color: var(--ip-accent);
  font-size: 12px;
  font-weight: 500;
}

.app-main {
  flex: 1;
  min-height: 0;
  padding: 16px;
}

.view-pane {
  height: 100%;
  background: var(--ip-surface);
  border: 1px solid var(--ip-border);
  border-radius: var(--ip-radius);
  box-shadow: var(--ip-shadow);
}

.pane-placeholder {
  display: grid;
  place-items: center;
  gap: 12px;
  height: 100%;
  color: var(--ip-text-muted);
}

.app-status {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  padding: 0 16px;
  background: var(--ip-surface);
  border-top: 1px solid var(--ip-border);
  color: var(--ip-text-secondary);
  font-size: 12px;
}

.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--ip-accent);
}
</style>

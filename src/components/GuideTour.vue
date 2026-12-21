<script setup>
// 首次启动分步引导；关闭、跳过和完成都由 App 写入已读标记。
import { nextTick, ref, watch } from 'vue'
import { useViewStore } from '../stores/view.js'

const props = defineProps({ modelValue: Boolean })
const emit = defineEmits(['update:modelValue', 'finish', 'close'])
const current = ref(0)
const view = useViewStore()

watch(
  () => props.modelValue,
  (open) => {
    if (open) current.value = 0
  }
)

// 步骤目标可能在其他主视图中；跟随步骤切换视图，避免定位到 display:none 的元素。
watch(
  [() => props.modelValue, current],
  async ([open, index]) => {
    if (!open) return
    const targetView = steps[index]?.view
    if (targetView && view.activeView !== targetView) {
      view.activeView = targetView
      await nextTick()
      // 目标从 display:none 变为可见后，Tour 不会自动重算位置；
      // 触发一次 resize，让其已注册的定位监听重新读取 getBoundingClientRect。
      window.dispatchEvent(new Event('resize'))
    }
  },
  { flush: 'post' }
)

const steps = [
  {
    target: '[data-guide="app-brand"]',
    title: '欢迎使用红外照片分析工具',
    description: '本工具完全离线运行。请使用相机导出的辐射 R-JPEG 原图，普通预览图或截图无法测温。',
    placement: 'bottom',
    view: 'analysis'
  },
  {
    target: '[data-guide="import-image"]',
    title: '第一步：导入辐射原图',
    description: '点击这里选择文件，也可以直接把照片拖入图像分析页的深色画布。御 3T 文件名通常以 _T.JPG 结尾。',
    placement: 'bottom',
    view: 'analysis'
  },
  {
    target: '[data-guide="canvas-tools"]',
    title: '第二步：标记测温区域',
    description: '选择矩形、多边形、线段或点测温，在画布上绘制。新增 ROI 后会自动统计最高/最低/平均温度并判定缺陷等级。未导入图片时可先浏览此区域。',
    placement: 'right',
    view: 'analysis'
  },
  {
    target: '[data-guide="batch-panel"]',
    title: '批量处理与离线地图',
    description: '批量解析整个文件夹，自动忽略非红外照片；结果可查看表格、GPS 点位地图、导出 CSV 或批量入库。',
    placement: 'bottom',
    view: 'batch'
  },
  {
    target: '[data-guide="ledger-panel"]',
    title: '巡检台账与报告',
    description: '分析结果可存入台账。在台账页勾选记录后，可生成带缺陷图片的 Word 报告，也支持 CSV 导入导出。',
    placement: 'bottom',
    view: 'ledger'
  },
  {
    target: '[data-guide="help-button"]',
    title: '随时查看帮助',
    description: '这里可以重新打开完整使用手册、快捷键和常见问题；“使用情况”页可查看本机操作统计。现在开始分析吧。',
    placement: 'bottom',
    view: 'analysis'
  }
]

function onUpdate(value) {
  emit('update:modelValue', value)
}

function onClose(current) {
  emit('close', current)
}

function onFinish() {
  emit('finish')
}
</script>

<template>
  <el-tour
    v-model:current="current"
    :model-value="modelValue"
    :show-arrow="true"
    :close-on-press-escape="true"
    target-area-clickable
    @update:model-value="onUpdate"
    @close="onClose"
    @finish="onFinish"
  >
    <el-tour-step
      v-for="step in steps"
      :key="step.title"
      :target="step.target"
      :title="step.title"
      :description="step.description"
      :placement="step.placement"
    />
  </el-tour>
</template>

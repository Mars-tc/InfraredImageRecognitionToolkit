<script setup>
// 内置帮助中心：所有文案随应用打包，离线可用。
import { watch } from 'vue'
import * as api from '../api/tauri.js'

const props = defineProps({ modelValue: Boolean })
const emit = defineEmits(['update:modelValue', 'restart-guide'])

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    // 帮助使用情况属于辅助统计，失败不影响阅读；同步 IPC 异常也转为 Promise 拒绝。
    Promise.resolve()
      .then(() => api.usageRecord('help_open', '帮助中心', 1))
      .catch(() => {})
  }
)

function restartGuide() {
  emit('update:modelValue', false)
  emit('restart-guide')
}
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    title="使用帮助"
    width="760px"
    top="6vh"
    class="help-dialog"
    @update:model-value="(v) => emit('update:modelValue', v)"
  >
    <el-tabs tab-position="left" class="help-tabs">
      <el-tab-pane label="快速开始">
        <section class="help-section">
          <h3>1. 先准备辐射原图</h3>
          <p>只支持内嵌辐射温度数据的 R-JPEG，不是普通红外预览图。</p>
          <ul>
            <li>御 3T：拍照前在红外相机设置中开启“保存原图 / 辐射点温度数据”，文件名通常以 <code>_T.JPG</code> 结尾。</li>
            <li>FLIR：使用相机直接导出的原始 R-JPEG，需包含 FFF 热数据段。</li>
            <li>普通截图、微信转发图、调色后的预览图无法测温，导入时会明确报错。</li>
          </ul>

          <h3>2. 导入并查看温度</h3>
          <p>在“图像分析”页点击“导入辐射原图”，或把文件从文件管理器拖入深色画布。移动鼠标可查看像素坐标和温度；右侧可切换伪彩、调整色标、修改发射率与测距。可通过工具栏“上一张 / 下一张”或 ← / → 切换当前照片所在文件夹的 JPG 照片，排序方式在“设置”页调整。</p>

          <h3>3. 标记 ROI 并判定缺陷</h3>
          <p>在画布工具栏选择矩形、多边形、线段或点测温。新增 ROI 后会自动计算最高温、最低温、平均温和温差，并按“设置”页中的缺陷判定阈值给出等级。给 ROI 标记 A/B/C 相别后，可进行三相同部位温差比较。</p>

          <h3>4. 入库与导出</h3>
          <p>点击“存入台账”保存当前分析结果。需要正式报告时，在“巡检台账”勾选记录并点击“生成缺陷报告”；原图存在时可选择附上缺陷图片。</p>

          <el-button type="primary" plain @click="restartGuide">重新播放新手引导</el-button>
        </section>
      </el-tab-pane>

      <el-tab-pane label="批量与台账">
        <section class="help-section">
          <h3>批量处理</h3>
          <ul>
            <li>选择“批量处理”→“选择文件夹批量解析”，可按需勾选“包含子文件夹”。</li>
            <li>仅扫描 JPG/JPEG；非红外照片会被自动忽略并计入“已忽略”数量。</li>
            <li>结果支持表格、离线 GPS 点位地图、批量 CSV 导出和批量入库。</li>
            <li>地图没有外部底图和网络瓦片，仅展示带有效 GPS 的照片点位。</li>
          </ul>

          <h3>巡检台账</h3>
          <ul>
            <li>支持按杆塔号、设备、备注关键字及缺陷等级筛选。</li>
            <li>可直接在表格中修改备注等字段并点击“保存”，也可删除记录。</li>
            <li>CSV 可用于 Excel 编辑后重新导入；导入会新增记录，不会按编号覆盖旧记录。</li>
            <li>Word 报告的检测人、单位和日期可在报告对话框中修改。</li>
          </ul>

          <h3>使用情况</h3>
          <p>顶栏“使用情况”汇总本机的启动、导入、分析、入库、导出等关键操作，并保留可筛选的操作日志。该统计不区分使用人，也不用于人员排名。</p>
        </section>
      </el-tab-pane>

      <el-tab-pane label="快捷键">
        <section class="help-section">
          <h3>画布操作</h3>
          <el-table :data="[
            { key: '鼠标滚轮', action: '以鼠标位置为中心缩放' },
            { key: '按住空格 + 拖拽', action: '平移画布；也可选择“平移”工具' },
            { key: '双击 / Enter / 点击起点', action: '完成多边形或线段绘制' },
            { key: 'Esc', action: '取消当前多边形或线段绘制' },
            { key: '绘制中 Backspace', action: '撤销上一个顶点' },
            { key: 'Delete / Backspace', action: '删除当前选中的 ROI（输入框聚焦时不触发）' },
            { key: '← / →', action: '切换到当前照片所在文件夹的上一张 / 下一张（输入框聚焦时不触发）' }
          ]" size="small" border>
            <el-table-column prop="key" label="操作" width="220" />
            <el-table-column prop="action" label="功能" min-width="320" />
          </el-table>
          <p class="help-note">提示：色标、发射率、距离和阈值修改后，请重新查看 ROI 统计与报告内容。</p>
        </section>
      </el-tab-pane>

      <el-tab-pane label="常见问题">
        <section class="help-section">
          <h3>为什么提示“不是辐射原图”？</h3>
          <p>文件可能是普通照片、已调色预览图、截图或经过压缩/转发后丢失热数据。请回到相机，重新开启辐射原图保存，并直接拷贝原始 JPG。</p>

          <h3>为什么温度与现场测温枪不同？</h3>
          <p>发射率、测量距离、反射背景温度、大气与目标材质都会影响结果。请在右栏元数据和顶部参数中核对发射率与距离；表面光亮或反射强的目标尤其需要现场修正。</p>

          <h3>批量解析为什么有些照片被忽略？</h3>
          <p>“已忽略”通常是非红外 JPG 或不含有效辐射数据的照片；无法解析的红外文件会在结果中标记失败并给出原因。</p>

          <h3>删除使用记录会删除台账吗？</h3>
          <p>不会。“使用情况”中的清空只删除操作日志，不删除巡检台账、原始照片、CSV 或 Word 报告。</p>

          <h3>换电脑后数据还在吗？</h3>
          <p>台账和使用日志保存在当前电脑的应用数据目录，不会自动跨设备同步。请使用台账 CSV 导出/导入迁移业务记录；使用日志无需迁移。</p>
        </section>
      </el-tab-pane>

      <el-tab-pane label="数据与隐私">
        <section class="help-section">
          <h3>完全离线</h3>
          <p>图像解析、温度计算、地图、台账、报告和使用统计均在本机完成，不连接统计服务器，不上传照片或操作记录。</p>
          <h3>记录范围</h3>
          <p>仅记录关键操作类型、数量、时间和文件名/杆塔号等简短摘要，不记录鼠标移动、悬停取温、ROI 拖动、普通查询，也不主动保存完整图片或报告路径。</p>
          <h3>保存位置</h3>
          <ul>
            <li>Windows：<code>%APPDATA%\com.ir-inspection.tool\ledger.db</code>。</li>
            <li>统信 UOS / Linux：<code>~/.local/share/com.ir-inspection.tool/ledger.db</code>。</li>
            <li>缺陷阈值保存在应用配置目录的 <code>thresholds.json</code>。</li>
            <li>照片切换排序、界面显示与测量默认偏好保存在当前 WebView 的 <code>localStorage</code>。</li>
          </ul>
          <p>多人共用同一台电脑时，台账与使用日志由本机使用者共同查看，不区分账号或自然人。</p>
        </section>
      </el-tab-pane>
    </el-tabs>

    <template #footer>
      <el-button @click="emit('update:modelValue', false)">关闭</el-button>
      <el-button type="primary" @click="restartGuide">新手引导</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.help-tabs {
  min-height: 430px;
}

.help-section {
  padding: 0 8px 8px 4px;
  line-height: 1.75;
}

.help-section h3 {
  margin: 18px 0 6px;
  font-size: 14px;
  color: var(--ip-text);
}

.help-section h3:first-child {
  margin-top: 0;
}

.help-section p,
.help-section li {
  color: var(--ip-text-secondary);
  font-size: 13px;
}

.help-section ul {
  margin: 6px 0 12px;
  padding-left: 22px;
}

.help-section code {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--ip-bg);
  color: var(--ip-primary);
  word-break: break-all;
}

.help-note {
  padding: 10px 12px;
  border-radius: 6px;
  background: rgba(0, 91, 172, 0.06);
}
</style>

import test, { beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { setActivePinia, createPinia } from 'pinia'
import { installMock } from '../scripts/fixtures/tauri-ipc-mock.js'

const mock = installMock()
const { useRoiStore, ROI_COLORS } = await import('../src/stores/roi.js')
const { useSettingsStore } = await import('../src/stores/settings.js')
const { useImageStore } = await import('../src/stores/image.js')
const { useLedgerStore } = await import('../src/stores/ledger.js')
const { useUsageStore } = await import('../src/stores/usage.js')

const flush = () => new Promise((r) => setTimeout(r, 0))

beforeEach(() => {
  setActivePinia(createPinia())
  mock.reset()
})
after(() => mock.uninstall())

test('ROI：新增后回填统计与定级', async () => {
  mock.setHandler((msg) => {
    if (msg.cmd === 'roi_stats') {
      return {
        max: 75, min: 70, avg: 72.5, delta_t: 5, count: 10,
        verdict: { level: 1, reason: '超阈值', exceeded: true }
      }
    }
    return null
  })
  const store = useRoiStore()
  const roi = store.addRoi('rect', { kind: 'rect', x: 0, y: 0, w: 10, h: 10 })
  await flush()

  assert.equal(store.rois.length, 1)
  assert.equal(store.selectedId, roi.id)
  assert.equal(roi.label, 'ROI-1')
  assert.equal(roi.color, ROI_COLORS[0])
  assert.deepEqual(roi.stats, { max: 75, min: 70, avg: 72.5, delta_t: 5, count: 10 })
  assert.equal(roi.verdict.level, 1)
  assert.equal(roi.error, '')
  const statsCall = mock.calls.find((c) => c.cmd === 'roi_stats')
  assert.deepEqual(statsCall.shape, { kind: 'rect', x: 0, y: 0, w: 10, h: 10 })
  const usageCall = mock.calls.find((c) => c.cmd === 'usage_record')
  assert.equal(usageCall.eventType, 'roi_create')
  assert.equal(usageCall.quantity, 1)
})

test('ROI：统计失败时记录错误并清空旧结果', async () => {
  mock.setHandler(() => {
    throw 'ROI 不含有效像素'
  })
  const store = useRoiStore()
  const roi = store.addRoi('rect', { kind: 'rect' })
  await flush()
  assert.equal(roi.stats, null)
  assert.equal(roi.verdict, null)
  assert.equal(roi.error, 'ROI 不含有效像素')
})

test('ROI：相别标记触发三相比对，清空后复位', async () => {
  mock.setHandler((msg) => {
    if (msg.cmd === 'roi_stats') return { max: 50, min: 40, avg: 45, delta_t: 10, count: 5, verdict: null }
    if (msg.cmd === 'phase_compare') return { level: 1, reason: '相间温差超限', exceeded: true }
    return null
  })
  const store = useRoiStore()
  const a = store.addRoi('rect', { kind: 'rect' })
  const b = store.addRoi('rect', { kind: 'rect' })
  await flush()

  store.setPhase(a.id, 'A')
  store.setPhase(b.id, 'B')
  await flush()
  assert.equal(store.phaseAlert.level, 1)
  assert.equal(store.phaseAlert.exceeded, true)
  assert.ok(mock.calls.some((c) => c.cmd === 'phase_compare'))

  store.clearAll()
  assert.equal(store.rois.length, 0)
  assert.equal(store.selectedId, null)
  assert.equal(store.phaseAlert, null)
})

test('ROI：删除与形状更新', async () => {
  mock.setHandler((msg) =>
    msg.cmd === 'roi_stats' ? { max: 1, min: 0, avg: 0.5, delta_t: 1, count: 1, verdict: null } : null
  )
  const store = useRoiStore()
  const roi = store.addRoi('rect', { kind: 'rect' })
  await flush()
  store.updateShape(roi.id, { kind: 'rect', x: 5 })
  await flush()
  assert.equal(roi.shape.x, 5)
  store.removeRoi(roi.id)
  assert.equal(store.rois.length, 0)
  assert.equal(store.selectedId, null)
})

test('阈值 store：load 幂等、save 回填', async () => {
  let getCalls = 0
  mock.setHandler((msg) => {
    if (msg.cmd === 'get_settings') {
      getCalls++
      return { joint_temp: 80, delta_t: 12, phase_delta_t: 6 }
    }
    if (msg.cmd === 'set_settings') {
      return { joint_temp: msg.joint_temp, delta_t: msg.delta_t, phase_delta_t: msg.phase_delta_t }
    }
    return null
  })
  const store = useSettingsStore()
  await store.load()
  await store.load()
  assert.equal(getCalls, 1, 'load 应幂等')
  assert.equal(store.loaded, true)
  assert.equal(store.thresholds.joint_temp, 80)

  const saved = await store.save({ joint_temp: 90, delta_t: 15, phase_delta_t: 8 })
  assert.equal(saved.joint_temp, 90)
  assert.equal(store.thresholds.delta_t, 15)
})

test('图片 store：取温边界、加载与发射率修正', async () => {
  const meta = { width: 2, height: 2, temp_min: 10, temp_max: 13 }
  const bytes = new Uint8Array(new Float32Array([10, 11, 12, 13]).buffer)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  const b64 = btoa(bin)

  mock.setHandler((msg) => {
    if (msg.cmd === 'load_image') return meta
    if (msg.cmd === 'get_temps') return b64
    if (msg.cmd === 'set_emissivity') return { ...meta, emissivity: msg.value }
    return null
  })
  const store = useImageStore()
  assert.equal(store.tempAt(0, 0), null, '无图像时返回 null')
  await store.load('/tmp/a.jpg')

  assert.equal(store.hasImage, true)
  assert.equal(store.tempAt(1, 1), 13)
  assert.equal(store.tempAt(-1, 0), null)
  assert.equal(store.tempAt(2, 0), null)
  assert.equal(store.effectiveMin, 10)
  assert.equal(store.effectiveMax, 13)
  assert.equal(store.error, '')

  store.setScale(0, 20)
  assert.equal(store.effectiveMin, 0)
  store.autoScale()
  assert.equal(store.effectiveMax, 13)

  await store.changeEmissivity(0.9)
  assert.equal(store.meta.emissivity, 0.9)
  assert.equal(store.temps.length, 4)

  store.setHover(1, 0)
  assert.deepEqual({ ...store.hover }, { x: 1, y: 0, temp: 11 })
  store.clearHover()
  assert.equal(store.hover, null)
})

test('图片 store：加载失败写入可读错误', async () => {
  mock.setHandler(() => {
    throw '普通预览图无热数据'
  })
  const store = useImageStore()
  await store.load('/tmp/bad.jpg')
  assert.equal(store.hasImage, false)
  assert.equal(store.meta, null)
  assert.equal(store.error, '普通预览图无热数据')
  assert.equal(store.loading, false)
})

/** 构造 2×2 温度矩阵 base64 与常规 mock 响应 */
function imageMockBase() {
  const meta = { width: 2, height: 2, temp_min: 10, temp_max: 13 }
  const bytes = new Uint8Array(new Float32Array([10, 11, 12, 13]).buffer)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  return { meta, b64: btoa(bin) }
}

test('设置 store：照片排序默认名称，可切换修改时间并回退非法值', () => {
  const store = useSettingsStore()
  assert.equal(store.photoSort, 'name')
  store.setPhotoSort('mtime')
  assert.equal(store.photoSort, 'mtime')
  store.setPhotoSort('unknown')
  assert.equal(store.photoSort, 'name')
})

test('图片 store：同文件夹列表、序号与上一张/下一张切换', async () => {
  const { meta, b64 } = imageMockBase()
  const folder = [
    { path: '/tmp/a.jpg', file_name: 'a.jpg' },
    { path: '/tmp/b.jpg', file_name: 'b.jpg' },
    { path: '/tmp/c.jpg', file_name: 'c.jpg' }
  ]
  mock.setHandler((msg) => {
    if (msg.cmd === 'load_image') return { ...meta, path: msg.path }
    if (msg.cmd === 'get_temps') return b64
    if (msg.cmd === 'image_extrema') return { max: 13, min: 10, max_pos: [1, 1], min_pos: [0, 0] }
    if (msg.cmd === 'list_folder_images') return folder
    return null
  })
  const store = useImageStore()
  await store.load('/tmp/a.jpg')
  assert.equal(store.folderImages.length, 3)
  assert.equal(store.folderPosition, '1/3')
  assert.equal(store.canPrev, false)
  assert.equal(store.canNext, true)
  const listCall = mock.calls.find((c) => c.cmd === 'list_folder_images')
  assert.equal(listCall.path, '/tmp/a.jpg')
  assert.equal(listCall.sort, 'name')

  assert.equal(await store.prevPhoto(), false, '首张不能继续向前')
  assert.equal(mock.calls.filter((c) => c.cmd === 'load_image').length, 1)

  assert.equal(await store.nextPhoto(), true)
  assert.equal(store.folderPosition, '2/3')
  assert.equal(store.meta.path, '/tmp/b.jpg')
  assert.equal(store.canPrev, true)
  assert.equal(store.canNext, true)

  assert.equal(await store.prevPhoto(), true)
  assert.equal(store.folderPosition, '1/3')

  await store.nextPhoto()
  await store.nextPhoto()
  assert.equal(store.folderPosition, '3/3')
  assert.equal(store.canNext, false)
  assert.equal(await store.nextPhoto(), false, '末张不能继续向后')
  assert.equal(mock.calls.filter((c) => c.cmd === 'load_image').length, 5)

  store.reset()
  assert.equal(store.folderImages.length, 0)
  assert.equal(store.folderIndex, -1)
  assert.equal(store.folderPosition, '')
  assert.equal(store.canPrev, false)
  assert.equal(store.canNext, false)
})

test('图片 store：切换排序后刷新同文件夹顺序', async () => {
  const { meta, b64 } = imageMockBase()
  const folder = [
    { path: '/tmp/a.jpg', file_name: 'a.jpg' },
    { path: '/tmp/b.jpg', file_name: 'b.jpg' },
    { path: '/tmp/c.jpg', file_name: 'c.jpg' }
  ]
  const byMtime = [folder[2], folder[0], folder[1]]
  mock.setHandler((msg) => {
    if (msg.cmd === 'load_image') return { ...meta, path: msg.path }
    if (msg.cmd === 'get_temps') return b64
    if (msg.cmd === 'image_extrema') return { max: 13, min: 10, max_pos: [1, 1], min_pos: [0, 0] }
    if (msg.cmd === 'list_folder_images') return msg.sort === 'mtime' ? byMtime : folder
    return null
  })
  const store = useImageStore()
  const settings = useSettingsStore()
  await store.load('/tmp/b.jpg')
  assert.equal(store.folderPosition, '2/3')

  settings.setPhotoSort('mtime')
  await store.refreshFolder(store.currentPath)
  const listCalls = mock.calls.filter((c) => c.cmd === 'list_folder_images')
  assert.equal(listCalls.at(-1).sort, 'mtime')
  assert.equal(store.folderPosition, '3/3')
  assert.equal(store.meta.path, '/tmp/b.jpg', '仅刷新列表，不重新加载当前照片')
  assert.equal(mock.calls.filter((c) => c.cmd === 'load_image').length, 1)
})

test('图片 store：同文件夹列表读取失败不影响图片加载', async () => {
  const { meta, b64 } = imageMockBase()
  mock.setHandler((msg) => {
    if (msg.cmd === 'load_image') return meta
    if (msg.cmd === 'get_temps') return b64
    if (msg.cmd === 'image_extrema') return { max: 13, min: 10, max_pos: [1, 1], min_pos: [0, 0] }
    if (msg.cmd === 'list_folder_images') throw '目录不可读'
    return null
  })
  const originalError = console.error
  console.error = () => {}
  try {
    const store = useImageStore()
    await store.load('/tmp/a.jpg')
    assert.equal(store.hasImage, true)
    assert.equal(store.error, '')
    assert.equal(store.folderImages.length, 0)
    assert.equal(store.folderIndex, -1)
    assert.equal(store.folderPosition, '')
    assert.equal(store.canPrev, false)
    assert.equal(store.canNext, false)
  } finally {
    console.error = originalError
  }
})

test('图片 store：加载失败仍保留同文件夹列表', async () => {
  const folder = [
    { path: '/tmp/a.jpg', file_name: 'a.jpg' },
    { path: '/tmp/b.jpg', file_name: 'b.jpg' },
    { path: '/tmp/c.jpg', file_name: 'c.jpg' }
  ]
  mock.setHandler((msg) => {
    if (msg.cmd === 'load_image') throw '普通预览图无热数据'
    if (msg.cmd === 'list_folder_images') return folder
    return null
  })
  const store = useImageStore()
  await store.load('/tmp/b.jpg')
  assert.equal(store.hasImage, false)
  assert.equal(store.error, '普通预览图无热数据')
  assert.equal(store.folderPosition, '2/3')
  assert.equal(store.canPrev, true)
  assert.equal(store.canNext, true)
  assert.equal(store.loading, false)
})

test('台账 store：查询、筛选与增删改', async () => {
  const records = [{ id: 1, tower_no: 'T1' }]
  mock.setHandler((msg) => {
    if (msg.cmd === 'ledger_query') return records
    if (msg.cmd === 'ledger_stats') return [1, 0, 0, 0]
    return null
  })
  const store = useLedgerStore()
  await store.refresh()
  assert.equal(store.records.length, 1)
  assert.equal(store.levelCounts[0], 1)
  assert.equal(mock.last().cmd, 'ledger_stats')

  store.setFilter('T1', 2)
  await store.refresh()
  const q = mock.calls.find((c) => c.cmd === 'ledger_query' && c.keyword === 'T1')
  assert.equal(q.level, 2)
  assert.equal(store.keyword, 'T1')
  assert.equal(store.levelFilter, 2)
})

test('图片 store：全图极值缓存、标注开关与发射率修正后重取', async () => {
  const meta = { width: 2, height: 2, temp_min: 10, temp_max: 13 }
  const bytes = new Uint8Array(new Float32Array([10, 11, 12, 13]).buffer)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  const b64 = btoa(bin)
  const ex = { max: 13, min: 10, max_pos: [1, 1], min_pos: [0, 0] }
  let extremaCalls = 0
  mock.setHandler((msg) => {
    if (msg.cmd === 'load_image') return meta
    if (msg.cmd === 'get_temps') return b64
    if (msg.cmd === 'image_extrema') {
      extremaCalls++
      return ex
    }
    if (msg.cmd === 'set_emissivity') return { ...meta, emissivity: msg.value }
    return null
  })

  const store = useImageStore()
  assert.equal(store.showTempMarks, true, '标注总开关默认开启')
  await store.load('/tmp/a.jpg')
  assert.deepEqual({ ...store.extrema }, ex)
  assert.equal(extremaCalls, 1)

  store.toggleTempMarks()
  assert.equal(store.showTempMarks, false)
  store.toggleTempMarks()
  assert.equal(store.showTempMarks, true)

  await store.changeEmissivity(0.9)
  assert.equal(extremaCalls, 2, '温度矩阵重算后应重新取极值')

  store.reset()
  assert.equal(store.extrema, null)
})

test('图片 store：极值读取失败静默降级，不阻断图片加载', async () => {
  const meta = { width: 2, height: 2, temp_min: 10, temp_max: 13 }
  const bytes = new Uint8Array(new Float32Array([10, 11, 12, 13]).buffer)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  const b64 = btoa(bin)
  mock.setHandler((msg) => {
    if (msg.cmd === 'load_image') return meta
    if (msg.cmd === 'get_temps') return b64
    if (msg.cmd === 'image_extrema') throw '极值接口不可用'
    return null
  })

  const originalError = console.error
  console.error = () => {}
  try {
    const store = useImageStore()
    await store.load('/tmp/a.jpg')
    assert.equal(store.hasImage, true)
    assert.equal(store.error, '')
    assert.equal(store.extrema, null)
  } finally {
    console.error = originalError
  }
})

test('ROI：统计回填极值坐标，旧响应保持兼容', async () => {
  mock.setHandler((msg) => {
    if (msg.cmd === 'roi_stats') {
      return {
        max: 75, min: 70, avg: 72.5, delta_t: 5, count: 10,
        extrema: { max: 75, min: 70, max_pos: [4, 5], min_pos: [1, 2] },
        verdict: null
      }
    }
    return null
  })
  const store = useRoiStore()
  const roi = store.addRoi('rect', { kind: 'rect' })
  await flush()
  assert.deepEqual(roi.stats.max_pos, [4, 5])
  assert.deepEqual(roi.stats.min_pos, [1, 2])
  assert.equal(roi.stats.max, 75)

  // 没有 extrema 字段的旧响应不应附加坐标字段
  mock.setHandler(() => ({
    max: 1, min: 0, avg: 0.5, delta_t: 1, count: 1, verdict: null
  }))
  store.updateShape(roi.id, { kind: 'rect', x: 5 })
  await flush()
  assert.equal(roi.stats.max_pos, undefined)
})

test('ROI：点测温添加/删除/清空，selectedRoi 跟随选中', () => {
  const store = useRoiStore()
  const a = store.addSpot(10.7, 20.2)
  assert.deepEqual({ x: a.x, y: a.y }, { x: 10, y: 20 })
  store.addSpot(1, 2)
  assert.equal(store.spots.length, 2)

  store.removeSpot(a.id)
  assert.equal(store.spots.length, 1)

  const roi = store.addRoi('rect', { kind: 'rect' })
  assert.equal(store.selectedRoi.id, roi.id)
  store.clearAll()
  assert.equal(store.spots.length, 0)
  assert.equal(store.selectedRoi, null)
})

test('ROI：线段额外拉取温度剖面与直方图，矩形不请求剖面', async () => {
  mock.setHandler((msg) => {
    if (msg.cmd === 'roi_stats') {
      return {
        max: 30, min: 25, avg: 27, delta_t: 5, count: 4, verdict: null,
        histogram: { min: 25, max: 30, counts: [2, 2] }
      }
    }
    if (msg.cmd === 'line_profile') return [25, 26, 27, 28]
    return null
  })
  const store = useRoiStore()
  const line = store.addRoi('line', { kind: 'line', points: [[0, 0], [3, 0]] })
  await flush()
  await flush()
  assert.deepEqual(line.profile, [25, 26, 27, 28])
  assert.deepEqual({ ...line.histogram }, { min: 25, max: 30, counts: [2, 2] })
  assert.equal(mock.calls.filter((c) => c.cmd === 'line_profile').length, 1)

  store.addRoi('rect', { kind: 'rect' })
  await flush()
  await flush()
  assert.equal(mock.calls.filter((c) => c.cmd === 'line_profile').length, 1)
})

test('图片 store：超温高亮开关与阈值', () => {
  const store = useImageStore()
  assert.equal(store.isothermOn, false)
  assert.equal(store.isothermThreshold, 70)
  store.setIsotherm(true, 55)
  assert.equal(store.isothermOn, true)
  assert.equal(store.isothermThreshold, 55)
  store.toggleIsotherm()
  assert.equal(store.isothermOn, false)
})

test('视图 store：openInAnalysis 加载原图并切回分析页', async () => {
  const meta = { width: 2, height: 2, temp_min: 10, temp_max: 13 }
  const bytes = new Uint8Array(new Float32Array([10, 11, 12, 13]).buffer)
  let bin = ''
  for (const b of bytes) bin += String.fromCharCode(b)
  const b64 = btoa(bin)
  mock.setHandler((msg) => {
    if (msg.cmd === 'load_image') return meta
    if (msg.cmd === 'get_temps') return b64
    if (msg.cmd === 'image_extrema') return { max: 13, min: 10, max_pos: [1, 1], min_pos: [0, 0] }
    return null
  })
  const { useViewStore } = await import('../src/stores/view.js')
  const view = useViewStore()
  assert.equal(view.activeView, 'analysis')
  view.activeView = 'batch'
  await view.openInAnalysis('/tmp/map.jpg')
  assert.equal(view.activeView, 'analysis')
  assert.ok(mock.calls.some((c) => c.cmd === 'load_image' && c.path === '/tmp/map.jpg'))
  assert.equal(useImageStore().hasImage, true)
})

test('使用情况 store：概览、筛选、分页与清空', async () => {
  const summary = {
    app_starts: 3,
    images_imported: 8,
    daily: [{ date: '2026-12-15', count: 2 }]
  }
  const page = {
    items: [{ id: 1, event_type: 'app_started', category: 'system' }],
    total: 1
  }
  mock.setHandler((msg) => {
    if (msg.cmd === 'usage_summary') return summary
    if (msg.cmd === 'usage_query') return page
    if (msg.cmd === 'usage_clear') return 1
    return null
  })
  const store = useUsageStore()
  await store.refresh()
  assert.equal(store.summary.app_starts, 3)
  assert.equal(store.summary.images_imported, 8)
  assert.equal(store.summary.daily.length, 14)
  assert.equal(store.records.length, 1)
  assert.equal(store.total, 1)
  assert.equal(store.loading, false)

  await store.setFilter('analysis', 7)
  const query = mock.calls.filter((c) => c.cmd === 'usage_query').at(-1)
  assert.equal(query.category, 'analysis')
  assert.equal(query.days, 7)
  assert.equal(query.limit, 50)
  assert.equal(query.offset, 0)
  assert.equal(store.page, 1)

  await store.setFilter('analysis', '')
  assert.equal(store.category, 'analysis')
  assert.equal(store.days, null)

  await store.setPage(2)
  const second = mock.calls.filter((c) => c.cmd === 'usage_query').at(-1)
  assert.equal(second.offset, 50)

  const removed = await store.clear()
  assert.equal(removed, 1)
  assert.equal(mock.calls.some((c) => c.cmd === 'usage_clear'), true)
  assert.equal(store.page, 1)
})

test('使用情况 store：单个请求失败保留已有数据并显示错误', async () => {
  const store = useUsageStore()
  store.records = [{ id: 99 }]
  mock.setHandler((msg) => {
    if (msg.cmd === 'usage_summary') return { app_starts: 1 }
    if (msg.cmd === 'usage_query') throw '查询失败'
    return null
  })
  await store.refresh()
  assert.equal(store.summary.app_starts, 1)
  assert.equal(store.error, '查询失败')
  assert.equal(store.loading, false)
})

test('设置 store：显示/测量偏好默认值、归一化修改与恢复', () => {
  const store = useSettingsStore()
  assert.equal(store.display.palette, 'iron')
  assert.equal(store.display.showTempMarks, true)
  assert.equal(store.display.isothermOn, false)
  assert.equal(store.display.isothermThreshold, 70)
  assert.equal(store.measure.emissivity, 0.95)
  assert.equal(store.measure.distance, 5)
  assert.equal(store.measure.applyOnLoad, false)

  store.setDisplay({ palette: 'gray', showTempMarks: false, isothermThreshold: 900 })
  assert.equal(store.display.palette, 'gray')
  assert.equal(store.display.showTempMarks, false)
  assert.equal(store.display.isothermThreshold, 500, '越界阈值应钳制')

  store.setMeasure({ emissivity: 0.5, distance: 12.25, applyOnLoad: true })
  assert.equal(store.measure.emissivity, 0.5)
  assert.equal(store.measure.distance, 12.3, '距离保留 1 位小数')
  assert.equal(store.measure.applyOnLoad, true)

  store.resetPreferences()
  assert.equal(store.display.palette, 'iron')
  assert.equal(store.display.isothermThreshold, 70)
  assert.equal(store.measure.emissivity, 0.95)
  assert.equal(store.measure.applyOnLoad, false)
  assert.equal(store.thresholds.joint_temp, 70, '恢复默认偏好不影响缺陷阈值')
})

test('图片 store：显示偏好修改即时生效并在加载图片后套用', async () => {
  const { meta, b64 } = imageMockBase()
  mock.setHandler((msg) => {
    if (msg.cmd === 'load_image') return meta
    if (msg.cmd === 'get_temps') return b64
    if (msg.cmd === 'image_extrema') return { max: 13, min: 10, max_pos: [1, 1], min_pos: [0, 0] }
    return null
  })
  const store = useImageStore()
  assert.equal(store.palette, 'iron', '初始值取显示默认偏好')

  const settings = useSettingsStore()
  settings.setDisplay({ palette: 'gray', showTempMarks: false, isothermOn: true, isothermThreshold: 60 })
  await flush()
  assert.equal(store.palette, 'gray', '设置页修改应立即同步到画布')
  assert.equal(store.showTempMarks, false)
  assert.equal(store.isothermOn, true)
  assert.equal(store.isothermThreshold, 60)

  await store.load('/tmp/a.jpg')
  assert.equal(store.palette, 'gray', '加载图片后仍套用默认偏好')
  assert.equal(store.showTempMarks, false)
  assert.equal(store.isothermOn, true)
  assert.equal(store.isothermThreshold, 60)
})

test('图片 store：导入时套用默认测量参数；默认关闭时保持原行为', async () => {
  const { meta, b64 } = imageMockBase()
  mock.setHandler((msg) => {
    if (msg.cmd === 'load_image') return meta
    if (msg.cmd === 'get_temps') return b64
    if (msg.cmd === 'image_extrema') return { max: 13, min: 10, max_pos: [1, 1], min_pos: [0, 0] }
    if (msg.cmd === 'set_emissivity') return { ...meta, emissivity: msg.value }
    return null
  })

  // 默认关闭：距离仍传 null，且不触发发射率重算
  const plain = useImageStore()
  await plain.load('/tmp/a.jpg')
  const plainLoad = mock.calls.find((c) => c.cmd === 'load_image')
  assert.equal(plainLoad.distance, null)
  assert.equal(mock.calls.some((c) => c.cmd === 'set_emissivity'), false)

  // 开启后：距离在解析阶段覆盖，发射率随后重算一次
  setActivePinia(createPinia())
  mock.reset()
  mock.setHandler((msg) => {
    if (msg.cmd === 'load_image') return meta
    if (msg.cmd === 'get_temps') return b64
    if (msg.cmd === 'image_extrema') return { max: 13, min: 10, max_pos: [1, 1], min_pos: [0, 0] }
    if (msg.cmd === 'set_emissivity') return { ...meta, emissivity: msg.value }
    return null
  })
  const settings = useSettingsStore()
  settings.setMeasure({ emissivity: 0.92, distance: 3.5, applyOnLoad: true })
  const store = useImageStore()
  await store.load('/tmp/a.jpg')

  const loadCall = mock.calls.find((c) => c.cmd === 'load_image')
  assert.equal(loadCall.distance, 3.5)
  const emissivityCall = mock.calls.find((c) => c.cmd === 'set_emissivity')
  assert.equal(emissivityCall.value, 0.92)
  assert.equal(store.meta.emissivity, 0.92)
  assert.equal(store.hasImage, true)
})


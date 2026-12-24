import test from 'node:test'
import assert from 'node:assert/strict'
import {
  categoryLabel,
  eventLabel,
  formatUsedAt,
  localDateKey,
  normalizeDaily,
  normalizeSummary
} from '../src/utils/usage.js'
import {
  GUIDE_PROGRESS_KEY,
  clearGuideCompleted,
  markGuideCompleted,
  shouldShowGuideAutomatically
} from '../src/utils/helpProgress.js'
import {
  PHOTO_SORT_KEY,
  normalizePhotoSort,
  readPhotoSort,
  savePhotoSort
} from '../src/utils/photoSort.js'

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial))
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null
    },
    setItem(key, value) {
      data.set(key, String(value))
    },
    removeItem(key) {
      data.delete(key)
    }
  }
}

test('localDateKey 使用本地日期，不受 UTC 转换影响', () => {
  const date = new Date(2026, 11, 15, 0, 30)
  assert.equal(localDateKey(date), '2026-12-15')
  assert.equal(localDateKey(new Date(2026, 0, 2, 23, 59)), '2026-01-02')
})

test('normalizeDaily 生成连续 14 天并为缺失日期补零', () => {
  const today = new Date(2026, 11, 15, 12)
  const daily = normalizeDaily(
    [
      { date: '2026-12-15', count: 4 },
      { date: '2026-12-13', count: 2 },
      { date: 'bad-date', count: 99 }
    ],
    today
  )
  assert.equal(daily.length, 14)
  assert.equal(daily[0].date, '2026-12-02')
  assert.equal(daily[13].date, '2026-12-15')
  assert.equal(daily[13].count, 4)
  assert.equal(daily[11].count, 2)
  assert.equal(daily.reduce((sum, d) => sum + d.count, 0), 6)
  assert.ok(daily.slice(0, 11).every((d) => d.count === 0))
})

test('normalizeSummary 兼容空响应、非法数值并保留最近使用时间', () => {
  const empty = normalizeSummary(null, new Date(2026, 11, 15))
  assert.equal(empty.app_starts, 0)
  assert.equal(empty.images_imported, 0)
  assert.equal(empty.last_used_at, null)
  assert.equal(empty.daily.length, 14)

  const normalized = normalizeSummary(
    {
      app_starts: '3',
      images_imported: -8,
      batch_images: 12.9,
      last_used_at: '2026-12-15 10:20:30',
      daily: [{ date: '2026-12-15', count: 2 }]
    },
    new Date(2026, 11, 15)
  )
  assert.equal(normalized.app_starts, 3)
  assert.equal(normalized.images_imported, 0)
  assert.equal(normalized.batch_images, 12)
  assert.equal(normalized.last_used_at, '2026-12-15 10:20:30')
})

test('事件与分类有中文文案，未知值可读降级', () => {
  assert.equal(eventLabel('image_import'), '导入辐射原图')
  assert.equal(eventLabel('future_event'), 'future_event')
  assert.equal(categoryLabel('ledger'), '巡检台账')
  assert.equal(categoryLabel(''), '其他')
  assert.equal(formatUsedAt(null), '暂无记录')
  assert.equal(formatUsedAt('2026-12-15T10:20:30'), '2026-12-15 10:20:30')
})

test('首次引导在未完成时展示，关闭/完成后不再自动展示', () => {
  const storage = memoryStorage()
  assert.equal(shouldShowGuideAutomatically(storage), true)
  assert.equal(markGuideCompleted(storage), true)
  assert.equal(storage.getItem(GUIDE_PROGRESS_KEY), '1')
  assert.equal(shouldShowGuideAutomatically(storage), false)
  assert.equal(clearGuideCompleted(storage), true)
  assert.equal(shouldShowGuideAutomatically(storage), true)
})

test('照片排序偏好：读取、保存、非法值回退与存储异常兜底', () => {
  const storage = memoryStorage()
  assert.equal(readPhotoSort(storage), 'name', '未设置时默认按文件名')
  assert.equal(normalizePhotoSort('bogus'), 'name')
  assert.equal(savePhotoSort('mtime', storage), true)
  assert.equal(storage.getItem(PHOTO_SORT_KEY), 'mtime')
  assert.equal(readPhotoSort(storage), 'mtime')
  assert.equal(savePhotoSort('bogus', storage), true)
  assert.equal(readPhotoSort(storage), 'name', '非法值应回退为按文件名')

  const broken = {
    getItem() {
      throw new Error('denied')
    },
    setItem() {
      throw new Error('denied')
    }
  }
  assert.equal(readPhotoSort(broken), 'name')
  assert.equal(savePhotoSort('mtime', broken), false)
  assert.equal(readPhotoSort(null), 'name')
  assert.equal(savePhotoSort('mtime', null), false)
})

test('存储不可用时不自动弹出引导，也不阻断手动标记', () => {
  const broken = {
    getItem() {
      throw new Error('denied')
    },
    setItem() {
      throw new Error('denied')
    },
    removeItem() {
      throw new Error('denied')
    }
  }
  assert.equal(shouldShowGuideAutomatically(broken), false)
  assert.equal(markGuideCompleted(broken), false)
  assert.equal(shouldShowGuideAutomatically(null), false)
})

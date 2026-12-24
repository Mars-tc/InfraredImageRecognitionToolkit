// 照片切换排序偏好：只保存在当前 WebView 的 localStorage，不上传、不跨机器同步。

export const PHOTO_SORT_KEY = 'ir-inspection-tool:photo-sort:v1'
export const PHOTO_SORT_OPTIONS = [
  { value: 'name', label: '按文件名' },
  { value: 'mtime', label: '按修改时间（旧 → 新）' }
]

function defaultStorage() {
  try {
    return globalThis.localStorage
  } catch {
    return null
  }
}

/** 仅允许 name / mtime，其余值一律回退按文件名 */
export function normalizePhotoSort(value) {
  return value === 'mtime' ? 'mtime' : 'name'
}

/** 读取排序偏好；存储不可用或读取失败时回退按文件名 */
export function readPhotoSort(storage = defaultStorage()) {
  if (!storage) return 'name'
  try {
    return normalizePhotoSort(storage.getItem(PHOTO_SORT_KEY))
  } catch {
    return 'name'
  }
}

/** 保存排序偏好；写入失败不影响应用使用 */
export function savePhotoSort(value, storage = defaultStorage()) {
  if (!storage) return false
  try {
    storage.setItem(PHOTO_SORT_KEY, normalizePhotoSort(value))
    return true
  } catch {
    return false
  }
}

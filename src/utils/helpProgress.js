// 首次引导完成标记。只保存在当前 WebView 的 localStorage，不上传、不跨机器同步。

export const GUIDE_PROGRESS_KEY = 'ir-inspection-tool:guide-completed:v1'

function defaultStorage() {
  try {
    return globalThis.localStorage
  } catch {
    return null
  }
}

/**
 * 是否应在启动时自动展示引导。
 * 存储不可用时返回 false：不能因为无法记录“已跳过”而每次启动都打扰用户。
 */
export function shouldShowGuideAutomatically(storage = defaultStorage()) {
  if (!storage) return false
  try {
    return storage.getItem(GUIDE_PROGRESS_KEY) !== '1'
  } catch {
    return false
  }
}

/** 关闭、跳过或完成均视为已读；写入失败不影响应用使用。 */
export function markGuideCompleted(storage = defaultStorage()) {
  if (!storage) return false
  try {
    storage.setItem(GUIDE_PROGRESS_KEY, '1')
    return true
  } catch {
    return false
  }
}

/** 仅供测试或以后提供“恢复首次引导”入口；手动重新打开引导不依赖该标记。 */
export function clearGuideCompleted(storage = defaultStorage()) {
  if (!storage) return false
  try {
    storage.removeItem(GUIDE_PROGRESS_KEY)
    return true
  } catch {
    return false
  }
}

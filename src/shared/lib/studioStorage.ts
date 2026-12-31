// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import { studioKey } from './compute'
/**
 * 轻量化前端持久化存储工具（仅保存标量参数、界面偏好与受控文件路径引用，严禁写入 base64/data URL）。
 */

export function readLocalJson<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback
  try {
    const raw = window.localStorage.getItem(studioKey(key))
    if (!raw) return fallback
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || parsed === undefined) return fallback
    if (Array.isArray(fallback)) {
      return Array.isArray(parsed) ? (parsed as T) : fallback
    }
    if (fallback !== null && typeof fallback === 'object') {
      if (typeof parsed !== 'object' || Array.isArray(parsed)) return fallback
      return parsed as T
    }
    if (typeof parsed !== typeof fallback) return fallback
    return parsed as T
  } catch {
    return fallback
  }
}

export function writeLocalJson(key: string, value: unknown): void {
  if (typeof window === 'undefined') return
  try {
    const serialized = JSON.stringify(value)
    // 防御性守卫：严禁将任何 data URL / base64 二进制内容写入 localStorage
    if (serialized.includes('data:image/') || serialized.includes('data:video/') || serialized.includes('data:audio/')) {
      return
    }
    window.localStorage.setItem(studioKey(key), serialized)
  } catch {
    // 忽略隐私模式或配额异常
  }
}

/** 校验持久化草稿中的文件路径，拒绝 data URL 或异常路径 */
export function sanitizePersistedPath(p: unknown): string | null {
  if (typeof p !== 'string') return null
  const trimmed = p.trim()
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) return null
  return trimmed
}

export function sanitizePersistedPathList(arr: unknown, limit = 16): string[] {
  if (!Array.isArray(arr)) return []
  const out: string[] = []
  for (const item of arr) {
    const clean = sanitizePersistedPath(item)
    if (clean && !out.includes(clean)) {
      out.push(clean)
      if (out.length >= limit) break
    }
  }
  return out
}

// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
/**
 * TELA Studio 双向 URL 路由同步器：
 * - WebUI（HTTP/HTTPS）：使用 History API 语义路径（/projects、/quick?tab=upscale&mode=image、/audio、/mv、/history、/models、/settings、/about、/projects/<id>?shot=<shotId>）
 * - Tauri 桌面端：使用 Hash 路径（#/quick...），确保桌面端重载永不 404
 * 完整支持浏览器刷新保持当前页、前进/后退与标签页标题同步。
 */

import { isNativeHost as isTauriRuntime } from '@/shared/lib/compute'
import type { HomeSection } from '@/stores/useStudioStore'

export type QuickTabParam = 'video' | 'image' | 'upscale'
export type UpscaleModeParam = 'image' | 'video'

export type StudioRoute =
  | {
      viewMode: 'home'
      homeSection: HomeSection
      quickTab?: QuickTabParam
      upscaleMode?: UpscaleModeParam
      historyPage?: number
    }
  | {
      viewMode: 'project'
      projectId: string
      shotId?: string | null
    }

const HOME_SECTIONS: ReadonlySet<HomeSection> = new Set([
  'projects',
  'quick',
  'professional',
  'tools',
  'audio',
  'mv',
  'queue',
  'history',
  'models',
  'settings',
  'about'
])

const SECTION_TITLES: Record<HomeSection, string> = {
  projects: '全部项目',
  quick: '快速创作',
  professional: '专业创作',
  tools: '创作工具',
  audio: '配音与字幕',
  mv: 'AI 导演 MV',
  queue: '任务队列',
  history: '生成历史',
  models: '模型中心',
  settings: '系统设置',
  about: '关于我们'
}

function readRawPathAndSearch(): { pathname: string; search: string } {
  if (typeof window === 'undefined') {
    return { pathname: '/projects', search: '' }
  }
  if (isTauriRuntime()) {
    const rawHash = window.location.hash.replace(/^#/, '')
    if (!rawHash) return { pathname: '/projects', search: '' }
    const qIdx = rawHash.indexOf('?')
    if (qIdx >= 0) {
      return {
        pathname: rawHash.slice(0, qIdx) || '/projects',
        search: rawHash.slice(qIdx)
      }
    }
    return { pathname: rawHash, search: '' }
  }
  return {
    pathname: window.location.pathname || '/',
    search: window.location.search || ''
  }
}

export function parseStudioRoute(): StudioRoute {
  const { pathname, search } = readRawPathAndSearch()
  const cleanPath = pathname.replace(/\/+$/, '') || '/'
  const params = new URLSearchParams(search)

  // /projects/:id
  const projMatch = cleanPath.match(/^\/projects\/([^/]+)$/)
  if (projMatch) {
    let projectId = ''
    try {
      projectId = decodeURIComponent(projMatch[1]).trim()
    } catch {
      projectId = projMatch[1].trim()
    }
    if (projectId) {
      const shotId = params.get('shot')?.trim() || null
      return { viewMode: 'project', projectId, shotId }
    }
  }

  // /, /projects, /quick, /audio, /mv, /history, /models, /settings, /about
  const seg = cleanPath.replace(/^\/+/, '').split('/')[0] || 'projects'
  const homeSection: HomeSection = HOME_SECTIONS.has(seg as HomeSection)
    ? (seg as HomeSection)
    : 'projects'

  if (homeSection === 'quick') {
    const rawTab = params.get('tab')
    const quickTab: QuickTabParam | undefined =
      rawTab === 'video' || rawTab === 'image' || rawTab === 'upscale' ? rawTab : undefined
    const rawMode = params.get('mode')
    const upscaleMode: UpscaleModeParam | undefined =
      rawMode === 'image' || rawMode === 'video' ? rawMode : undefined
    return { viewMode: 'home', homeSection: 'quick', quickTab, upscaleMode }
  }

  if (homeSection === 'history') {
    const rawPage = Number(params.get('page'))
    const historyPage = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : undefined
    return { viewMode: 'home', homeSection: 'history', historyPage }
  }

  return { viewMode: 'home', homeSection }
}

export function formatStudioRouteUrl(route: StudioRoute): string {
  if (route.viewMode === 'project') {
    const base = `/projects/${encodeURIComponent(route.projectId)}`
    if (route.shotId) {
      return `${base}?shot=${encodeURIComponent(route.shotId)}`
    }
    return base
  }

  const base = route.homeSection === 'projects' ? '/projects' : `/${route.homeSection}`
  if (route.homeSection === 'quick') {
    const params = new URLSearchParams()
    if (route.quickTab) params.set('tab', route.quickTab)
    if (route.quickTab === 'upscale' && route.upscaleMode) {
      params.set('mode', route.upscaleMode)
    }
    const qs = params.toString()
    return qs ? `${base}?${qs}` : base
  }
  if (route.homeSection === 'history' && route.historyPage && route.historyPage > 1) {
    return `${base}?page=${route.historyPage}`
  }
  return base
}

export function updateDocumentTitle(route: StudioRoute, projectTitle?: string | null): void {
  if (typeof document === 'undefined') return
  if (route.viewMode === 'project') {
    document.title = projectTitle ? `${projectTitle} · TELA Studio` : '导演工作台 · TELA Studio'
    return
  }
  document.title = `${SECTION_TITLES[route.homeSection]} · TELA Studio`
}

const routeSubscriberStates = new Set<{ lastUrl: string }>()

function syncSubscriberLastUrl(url: string): void {
  for (const state of routeSubscriberStates) {
    state.lastUrl = url
  }
}

export function syncStudioUrl(
  route: StudioRoute,
  mode: 'push' | 'replace' = 'push',
  projectTitle?: string | null
): void {
  if (typeof window === 'undefined') return
  const target = formatStudioRouteUrl(route)
  updateDocumentTitle(route, projectTitle)
  syncSubscriberLastUrl(target)

  try {
    if (isTauriRuntime()) {
      const targetHash = `#${target}`
      if (window.location.hash === targetHash) return
      if (mode === 'push') {
        window.history.pushState(null, '', targetHash)
      } else {
        window.history.replaceState(null, '', targetHash)
      }
      return
    }

    const current = `${window.location.pathname || '/'}${window.location.search || ''}`
    if (current === target) return
    if (mode === 'push') {
      window.history.pushState(null, '', target)
    } else {
      window.history.replaceState(null, '', target)
    }
  } catch {
    // 忽略极端沙箱环境下的 History API 限制
  }
}

export function subscribeStudioRoute(onChange: (route: StudioRoute) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  const state = { lastUrl: formatStudioRouteUrl(parseStudioRoute()) }
  routeSubscriberStates.add(state)
  const handler = () => {
    const next = parseStudioRoute()
    const nextUrl = formatStudioRouteUrl(next)
    if (nextUrl === state.lastUrl) return
    state.lastUrl = nextUrl
    onChange(next)
  }
  if (isTauriRuntime()) {
    window.addEventListener('hashchange', handler)
    window.addEventListener('popstate', handler)
    return () => {
      routeSubscriberStates.delete(state)
      window.removeEventListener('hashchange', handler)
      window.removeEventListener('popstate', handler)
    }
  }
  window.addEventListener('popstate', handler)
  return () => {
    routeSubscriberStates.delete(state)
    window.removeEventListener('popstate', handler)
  }
}

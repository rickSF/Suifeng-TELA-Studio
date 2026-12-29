// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import { create } from 'zustand'
import { toast } from 'sonner'
import { configureMediaServer, isTauriRuntime, telaApi } from '@/shared/lib/telaBridge'
import {
  createAssetId,
  createEmptyShot,
  getNextSlotIndexForProject
} from '@/shared/lib/directorHelpers'
import {
  parseStudioRoute,
  syncStudioUrl,
  updateDocumentTitle,
  type StudioRoute
} from '@/shared/lib/studioRouter'
import type {
  AppConfig,
  AppPathsInfo,
  DirectorAsset,
  DirectorAssetKind,
  DirectorProject,
  DirectorProjectSummary,
  DirectorShot,
  DoctorReport,
  DownloadProgressEvent,
  EngineStatus,
  JobProgressEvent,
  ModelPackInfo,
  QuickDraftPrefill,
  RefModInfo
} from '@/shared/types/director'

export type AppViewMode = 'home' | 'project'
export type HomeSection = 'projects' | 'quick' | 'audio' | 'mv' | 'history' | 'models' | 'settings' | 'about'

export interface ToastItem {
  id: string
  kind: 'info' | 'success' | 'error'
  message: string
}

const MAX_UNDO_DEPTH = 30
const UNDO_COALESCE_MS = 650

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp'])
const VIDEO_EXTS = new Set(['mp4', 'mov', 'mkv', 'webm', 'avi'])
const AUDIO_EXTS = new Set(['wav', 'mp3', 'flac', 'aac', 'm4a', 'ogg'])

function classifyFilePath(path: string): DirectorAssetKind | null {
  const ext = path.split('.').pop()?.toLowerCase() || ''
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (VIDEO_EXTS.has(ext)) return 'video'
  if (AUDIO_EXTS.has(ext)) return 'audio'
  return null
}

interface StudioState {
  initialized: boolean
  initializing: boolean
  viewMode: AppViewMode
  homeSection: HomeSection
  paths: AppPathsInfo | null
  config: AppConfig | null
  doctor: DoctorReport | null
  engine: EngineStatus | null

  projects: DirectorProjectSummary[]
  activeProject: DirectorProject | null
  activeShotId: string | null
  mvBatchProjectId: string | null
  dirty: boolean
  saving: boolean

  undoStack: DirectorProject[]
  redoStack: DirectorProject[]

  modelPacks: ModelPackInfo[]
  refmods: string[]
  refmodInfos: RefModInfo[]
  liveJobs: Record<string, JobProgressEvent>
  downloads: Record<string, DownloadProgressEvent>
  historyCount: number
  historyRevision: number
  quickPrefill: QuickDraftPrefill | null

  // 编辑器交互桥梁：由 AssetBin 点击插入 @ 芯片
  pendingMentionInsert: { tag: string; nonce: number } | null

  // 初始化与导航动作
  bootstrap: () => Promise<void>
  refreshDoctor: () => Promise<void>
  refreshEngineStatus: () => Promise<void>
  refreshModels: () => Promise<void>
  refreshHistoryCount: () => Promise<void>
  applyQuickPrefill: (prefill: Omit<QuickDraftPrefill, 'nonce'>) => void
  clearQuickPrefill: () => void
  setHomeSection: (section: HomeSection) => void
  goHome: (section?: HomeSection) => Promise<void>
  syncFromUrl: (route: StudioRoute) => Promise<void>
  saveConfig: (patch: Partial<AppConfig>, options?: { skipEngineRestart?: boolean }) => Promise<void>
  startEngine: () => Promise<void>
  restartEngine: () => Promise<void>
  stopEngine: () => Promise<void>
  freeVram: () => Promise<void>

  // 项目与分镜动作
  refreshProjects: () => Promise<void>
  openProject: (projectId: string) => Promise<void>
  createProject: (title?: string, template?: string, aspectRatio?: string) => Promise<void>
  renameProject: (projectId: string, title: string) => Promise<void>
  duplicateProject: (projectId: string) => Promise<void>
  deleteProject: (projectId: string) => Promise<void>
  importProjectPackAndOpen: () => Promise<void>
  promoteQuickItemToProject: (itemId: string) => Promise<void>
  importLocalPathsToAssets: (filePaths: string[]) => Promise<void>
  updateProject: (updater: (p: DirectorProject) => DirectorProject, immediateSave?: boolean) => void
  undo: () => void
  redo: () => void
  flushSave: () => Promise<void>
  setActiveShotId: (shotId: string | null) => void
  updateActiveShot: (updater: (shot: DirectorShot) => DirectorShot) => void
  requestInsertMention: (tag: string) => void

  // 渲染与模型下载动作
  runShot: (shotId: string) => Promise<void>
  runBatch: (shotIds: string[]) => Promise<void>
  cancelRender: () => Promise<void>
  upscaleTake: (shotId: string, takeId: string, upscaler?: string) => Promise<void>
  upscaleBatch: (items: Array<{ shotId: string; takeId: string }>, upscaler?: string) => Promise<void>
  clearJobError: (shotId: string) => void
  downloadPack: (packId: string) => Promise<void>
  downloadPackFile: (packId: string, fileId: string) => Promise<void>
  cancelDownload: (packId: string) => Promise<void>

  // Toast
  pushToast: (kind: ToastItem['kind'], message: string) => void
}

let saveTimer: ReturnType<typeof setTimeout> | null = null
let listenersBound = false
let lastUndoPushAt = 0
/** 单调递增的工程编辑版本号，防止异步 flushSave 返回旧快照覆盖用户正在输入的文本导致光标跳回开头 */
let projectEditVersion = 0

const INITIAL_ROUTE = parseStudioRoute()

export const useStudioStore = create<StudioState>((set, get) => ({
  initialized: false,
  initializing: false,
  viewMode: 'home',
  homeSection: INITIAL_ROUTE.viewMode === 'home' ? INITIAL_ROUTE.homeSection : 'projects',
  paths: null,
  config: null,
  doctor: null,
  engine: null,

  projects: [],
  activeProject: null,
  activeShotId: null,
  mvBatchProjectId: null,
  dirty: false,
  saving: false,

  undoStack: [],
  redoStack: [],

  modelPacks: [],
  refmods: [],
  refmodInfos: [],
  liveJobs: {},
  downloads: {},
  historyCount: 0,
  historyRevision: 0,
  quickPrefill: null,
  pendingMentionInsert: null,

  pushToast: (kind, message) => {
    if (kind === 'success') toast.success(message)
    else if (kind === 'error') toast.error(message)
    else toast.info(message)
  },

  refreshHistoryCount: async () => {
    try {
      const page = await telaApi.listGenerationHistory({ limit: 1 })
      set({ historyCount: page.total })
    } catch {
      // ignore
    }
  },

  applyQuickPrefill: (prefill) => {
    syncStudioUrl(
      {
        viewMode: 'home',
        homeSection: 'quick',
        quickTab: prefill.tab
      },
      'push'
    )
    set({
      quickPrefill: { ...prefill, nonce: Date.now() },
      viewMode: 'home',
      homeSection: 'quick'
    })
  },

  clearQuickPrefill: () => set({ quickPrefill: null }),

  setHomeSection: (section) => {
    set({ viewMode: 'home', homeSection: section })
    syncStudioUrl({ viewMode: 'home', homeSection: section }, 'push')
  },

  goHome: async (section) => {
    await get().flushSave()
    const projects = await telaApi.listProjects().catch(() => get().projects)
    const nextSection = section ?? get().homeSection
    projectEditVersion += 1
    syncStudioUrl({ viewMode: 'home', homeSection: nextSection }, 'push')
    set({
      viewMode: 'home',
      homeSection: nextSection,
      projects,
      activeProject: null,
      activeShotId: null,
      undoStack: [],
      redoStack: [],
      dirty: false
    })
  },

  syncFromUrl: async (route) => {
    const cur = get()
    if (!cur.initialized) return
    if (route.viewMode === 'project') {
      if (cur.viewMode === 'project' && cur.activeProject?.id === route.projectId) {
        if (route.shotId && cur.activeProject.shots.some((s) => s.id === route.shotId)) {
          set({ activeShotId: route.shotId })
        }
        updateDocumentTitle(route, cur.activeProject.title)
        return
      }
      await cur.flushSave()
      try {
        const proj = await telaApi.getProject(route.projectId)
        const targetShotId =
          route.shotId && proj.shots.some((s) => s.id === route.shotId)
            ? route.shotId
            : proj.shots[0]?.id ?? null
        lastUndoPushAt = 0
        projectEditVersion += 1
        updateDocumentTitle({ viewMode: 'project', projectId: proj.id, shotId: targetShotId }, proj.title)
        set({
          activeProject: proj,
          activeShotId: targetShotId,
          viewMode: 'project',
          undoStack: [],
          redoStack: [],
          dirty: false
        })
      } catch {
        syncStudioUrl({ viewMode: 'home', homeSection: 'projects' }, 'replace')
        set({
          viewMode: 'home',
          homeSection: 'projects',
          activeProject: null,
          activeShotId: null,
          dirty: false
        })
        get().pushToast('info', '该项目已不存在，已返回项目列表')
      }
      return
    }

    if (cur.viewMode === 'project') {
      await cur.flushSave()
      const projects = await telaApi.listProjects().catch(() => get().projects)
      updateDocumentTitle(route)
      set({
        viewMode: 'home',
        homeSection: route.homeSection,
        projects,
        activeProject: null,
        activeShotId: null,
        undoStack: [],
        redoStack: [],
        dirty: false
      })
      return
    }

    updateDocumentTitle(route)
    if (cur.homeSection !== route.homeSection) {
      set({ homeSection: route.homeSection })
    }
  },

  bootstrap: async () => {
    if (get().initializing) return
    set({ initializing: true })
    try {
      const boot = await telaApi.getBootstrapInfo()
      configureMediaServer(boot.mediaBaseUrl, boot.mediaToken)
      set({
        paths: boot.paths,
        config: boot.config,
        doctor: boot.doctor,
        engine: boot.engine
      })

      if (!listenersBound) {
        listenersBound = true
        void telaApi.onJobProgress((ev) => {
          if (ev.status === 'cancelled') {
            set((s) => {
              const next = { ...s.liveJobs }
              delete next[ev.shotId]
              return { liveJobs: next }
            })
            return
          }
          set((s) => ({
            liveJobs: { ...s.liveJobs, [ev.shotId]: ev }
          }))
          if (ev.status === 'completed') {
            if (!isTauriRuntime() || get().mvBatchProjectId === ev.projectId) {
              void get().refreshProjects()
              const cur = get().activeProject
              if (cur && ev.projectId === cur.id && !get().dirty) {
                void telaApi
                  .getProject(cur.id)
                  .then((fresh) => {
                    if (get().activeProject?.id === fresh.id && !get().dirty) {
                      set({ activeProject: fresh })
                    }
                  })
                  .catch(() => {})
              }
            }
            setTimeout(() => {
              set((s) => {
                const next = { ...s.liveJobs }
                if (next[ev.shotId]?.status === 'completed') delete next[ev.shotId]
                return { liveJobs: next }
              })
            }, 2200)
          }
        })

        void telaApi.onDownloadProgress((ev) => {
          set((s) => ({
            downloads: { ...s.downloads, [ev.packId]: ev }
          }))
          if (ev.status === 'completed') {
            get().pushToast('success', `${ev.fileLabel} 安装完成`)
            void get().refreshModels()
            void get().refreshDoctor()
          } else if (ev.status === 'failed') {
            get().pushToast('error', ev.message || '下载失败')
          }
        })

        // 外部 MCP 客户端修改工程后自动刷新桌面端列表与当前打开的工程
        void telaApi.onProjectsChanged((ev) => {
          void get().refreshProjects()
          const cur = get().activeProject
          if (cur && (!ev.projectId || ev.projectId === cur.id) && !get().dirty) {
            void telaApi
              .getProject(cur.id)
              .then((fresh) => {
                if (get().activeProject?.id === fresh.id && !get().dirty) {
                  const stillHasActive = fresh.shots.some((s) => s.id === get().activeShotId)
                  set({
                    activeProject: fresh,
                    activeShotId: stillHasActive ? get().activeShotId : fresh.shots[0]?.id ?? null
                  })
                }
              })
              .catch(() => {})
          }
        })

        // 任何入口（快速创作/导演台/工作坊/MCP）写入生成历史时自动递增版本号并更新侧栏计数
        void telaApi.onHistoryChanged(() => {
          set((s) => ({ historyRevision: s.historyRevision + 1 }))
          void get().refreshHistoryCount()
        })
      }

      const initialRoute = parseStudioRoute()
      const [projects, packs, refmodInfos, historyPage, runtimeState, restoredProject] =
        await Promise.all([
          telaApi.listProjects().catch(() => []),
          telaApi.listModelPacks().catch(() => []),
          telaApi.listRefmodInfos().catch(() => []),
          telaApi.listGenerationHistory({ limit: 1 }).catch(() => null),
          telaApi.getWebRuntimeState().catch(() => null),
          initialRoute.viewMode === 'project'
            ? telaApi.getProject(initialRoute.projectId).catch(() => null)
            : Promise.resolve(null)
        ])
      const refmods = refmodInfos.map((i) => i.name)

      if (initialRoute.viewMode === 'project' && restoredProject) {
        const restoredShotId =
          initialRoute.shotId &&
          restoredProject.shots.some((sh) => sh.id === initialRoute.shotId)
            ? initialRoute.shotId
            : restoredProject.shots[0]?.id ?? null
        syncStudioUrl(
          { viewMode: 'project', projectId: restoredProject.id, shotId: restoredShotId },
          'replace',
          restoredProject.title
        )
        set((s) => ({
          projects,
          activeProject: restoredProject,
          activeShotId: restoredShotId,
          viewMode: 'project',
          homeSection: 'projects',
          modelPacks: packs,
          refmods,
          refmodInfos,
          historyCount: historyPage?.total ?? 0,
          liveJobs: runtimeState?.liveJobs
            ? { ...runtimeState.liveJobs, ...s.liveJobs }
            : s.liveJobs,
          downloads: runtimeState?.downloads
            ? { ...runtimeState.downloads, ...s.downloads }
            : s.downloads,
          initialized: true,
          initializing: false
        }))
      } else {
        const targetSection: HomeSection =
          initialRoute.viewMode === 'home' ? initialRoute.homeSection : 'projects'
        if (initialRoute.viewMode === 'project') {
          syncStudioUrl({ viewMode: 'home', homeSection: 'projects' }, 'replace')
          get().pushToast('info', '上次打开的项目已不存在，已返回项目列表')
        } else {
          syncStudioUrl(initialRoute, 'replace')
        }
        set((s) => ({
          projects,
          activeProject: null,
          activeShotId: null,
          viewMode: 'home',
          homeSection: targetSection,
          modelPacks: packs,
          refmods,
          refmodInfos,
          historyCount: historyPage?.total ?? 0,
          liveJobs: runtimeState?.liveJobs
            ? { ...runtimeState.liveJobs, ...s.liveJobs }
            : s.liveJobs,
          downloads: runtimeState?.downloads
            ? { ...runtimeState.downloads, ...s.downloads }
            : s.downloads,
          initialized: true,
          initializing: false
        }))
      }

      if (boot.doctor.ok && !boot.engine.running) {
        void get().startEngine()
      }
    } catch (err) {
      set({ initializing: false, initialized: true })
      get().pushToast('error', `初始化失败：${String(err)}`)
    }
  },

  refreshDoctor: async () => {
    try {
      const doctor = await telaApi.runDoctor()
      set({ doctor })
    } catch (err) {
      get().pushToast('error', `环境体检失败：${String(err)}`)
    }
  },

  refreshEngineStatus: async () => {
    try {
      const engine = await telaApi.engineStatus()
      set({ engine })
    } catch {
      // ignore transient status poll error
    }
  },

  refreshModels: async () => {
    try {
      const [modelPacks, refmodInfos] = await Promise.all([
        telaApi.listModelPacks(),
        telaApi.listRefmodInfos()
      ])
      set({ modelPacks, refmodInfos, refmods: refmodInfos.map((i) => i.name) })
    } catch {
      // ignore
    }
  },

  saveConfig: async (patch, options) => {
    const cur = get().config
    if (!cur) return
    const coldChanged =
      (patch.comfyuiModelsDir !== undefined && patch.comfyuiModelsDir !== cur.comfyuiModelsDir) ||
      (patch.vramBudget !== undefined && patch.vramBudget !== cur.vramBudget) ||
      (patch.ramBudget !== undefined && patch.ramBudget !== cur.ramBudget) ||
      (patch.quantProfile !== undefined && patch.quantProfile !== cur.quantProfile) ||
      (patch.videoVaePrecision !== undefined &&
        (patch.videoVaePrecision || 'auto') !== (cur.videoVaePrecision || 'auto')) ||
      (patch.idleUnloadSeconds !== undefined && patch.idleUnloadSeconds !== cur.idleUnloadSeconds)
    const next: AppConfig = { ...cur, ...patch }
    const saved = await telaApi.saveConfig(next)
    set({ config: saved })
    await Promise.all([get().refreshDoctor(), get().refreshModels()])
    if (options?.skipEngineRestart) return
    const doc = get().doctor
    const eng = get().engine
    if (doc?.ok) {
      if (eng?.running && coldChanged) {
        await get().restartEngine()
      } else if (!eng?.running) {
        await get().startEngine()
      }
    }
  },

  startEngine: async () => {
    try {
      const engine = await telaApi.engineStart()
      set({ engine })
    } catch (err) {
      get().pushToast('error', String(err))
    }
  },

  restartEngine: async () => {
    try {
      const engine = await telaApi.engineRestart()
      set({ engine })
      get().pushToast('success', '推理引擎已重启就绪')
    } catch (err) {
      get().pushToast('error', String(err))
    }
  },

  stopEngine: async () => {
    try {
      const engine = await telaApi.engineStop()
      set({ engine })
      get().pushToast('info', '推理引擎已停止，下次生成时自动按需唤醒')
    } catch (err) {
      get().pushToast('error', String(err))
    }
  },

  freeVram: async () => {
    try {
      const engine = await telaApi.engineFreeVram()
      set({ engine })
      get().pushToast('success', '已释放显存，下次生成将自动秒级恢复')
    } catch (err) {
      get().pushToast('error', String(err))
    }
  },

  refreshProjects: async () => {
    const projects = await telaApi.listProjects()
    set({ projects })
  },

  openProject: async (projectId) => {
    await get().flushSave()
    try {
      const proj = await telaApi.getProject(projectId)
      const firstShot = proj.shots[0]?.id ?? null
      lastUndoPushAt = 0
      projectEditVersion += 1
      syncStudioUrl(
        { viewMode: 'project', projectId: proj.id, shotId: firstShot },
        'push',
        proj.title
      )
      set({
        activeProject: proj,
        activeShotId: firstShot,
        viewMode: 'project',
        undoStack: [],
        redoStack: [],
        dirty: false
      })
    } catch (err) {
      get().pushToast('error', `打开项目失败：${String(err)}`)
    }
  },

  createProject: async (title, template, aspectRatio) => {
    await get().flushSave()
    try {
      const proj = await telaApi.createProject(title, template, aspectRatio)
      const projects = await telaApi.listProjects()
      const firstShot = proj.shots[0]?.id ?? null
      lastUndoPushAt = 0
      projectEditVersion += 1
      syncStudioUrl(
        { viewMode: 'project', projectId: proj.id, shotId: firstShot },
        'push',
        proj.title
      )
      set({
        projects,
        activeProject: proj,
        activeShotId: firstShot,
        viewMode: 'project',
        undoStack: [],
        redoStack: [],
        dirty: false
      })
      get().pushToast('success', `已新建项目「${proj.title}」`)
    } catch (err) {
      get().pushToast('error', `新建项目失败：${String(err)}`)
    }
  },

  renameProject: async (projectId, title) => {
    try {
      const summary = await telaApi.renameProject(projectId, title)
      const projects = await telaApi.listProjects()
      if (get().activeProject?.id === projectId) {
        updateDocumentTitle(
          { viewMode: 'project', projectId, shotId: get().activeShotId },
          summary.title
        )
      }
      set((s) => ({
        projects,
        activeProject:
          s.activeProject?.id === projectId
            ? { ...s.activeProject, title: summary.title, updatedAt: summary.updatedAt }
            : s.activeProject
      }))
      get().pushToast('success', `已重命名为「${summary.title}」`)
    } catch (err) {
      get().pushToast('error', String(err))
    }
  },

  duplicateProject: async (projectId) => {
    try {
      const cloned = await telaApi.duplicateProject(projectId)
      const projects = await telaApi.listProjects()
      set({ projects })
      get().pushToast('success', `已创建副本「${cloned.title}」`)
    } catch (err) {
      get().pushToast('error', `复制项目失败：${String(err)}`)
    }
  },

  deleteProject: async (projectId) => {
    try {
      await telaApi.deleteProject(projectId)
      const projects = await telaApi.listProjects()
      const wasActive = get().activeProject?.id === projectId
      if (wasActive) {
        syncStudioUrl({ viewMode: 'home', homeSection: 'projects' }, 'replace')
      }
      set((s) => ({
        projects,
        activeProject: wasActive ? null : s.activeProject,
        activeShotId: wasActive ? null : s.activeShotId,
        viewMode: wasActive ? 'home' : s.viewMode,
        undoStack: wasActive ? [] : s.undoStack,
        redoStack: wasActive ? [] : s.redoStack,
        dirty: wasActive ? false : s.dirty
      }))
      get().pushToast('info', '项目与关联素材已删除')
    } catch (err) {
      get().pushToast('error', String(err))
    }
  },

  importProjectPackAndOpen: async () => {
    const zip = await telaApi.pickPackZipToImport()
    if (!zip) return
    try {
      await get().flushSave()
      const imported = await telaApi.importProjectPack(zip)
      const projects = await telaApi.listProjects()
      const firstShot = imported.shots[0]?.id ?? null
      syncStudioUrl(
        { viewMode: 'project', projectId: imported.id, shotId: firstShot },
        'push',
        imported.title
      )
      set({
        projects,
        activeProject: imported,
        activeShotId: firstShot,
        viewMode: 'project',
        undoStack: [],
        redoStack: [],
        dirty: false
      })
      get().pushToast('success', `已导入并进入项目「${imported.title}」`)
    } catch (err) {
      get().pushToast('error', `导入工程包失败：${String(err)}`)
    }
  },

  promoteQuickItemToProject: async (itemId) => {
    try {
      await get().flushSave()
      const proj = await telaApi.promoteQuickToProject(itemId)
      const projects = await telaApi.listProjects()
      const firstShot = proj.shots[0]?.id ?? null
      syncStudioUrl(
        { viewMode: 'project', projectId: proj.id, shotId: firstShot },
        'push',
        proj.title
      )
      set({
        projects,
        activeProject: proj,
        activeShotId: firstShot,
        viewMode: 'project',
        undoStack: [],
        redoStack: [],
        dirty: false
      })
      get().pushToast('success', `已转入导演工作台「${proj.title}」`)
    } catch (err) {
      get().pushToast('error', String(err))
    }
  },

  importLocalPathsToAssets: async (filePaths) => {
    const project = get().activeProject
    if (!project || filePaths.length === 0) return

    const addedImgs: DirectorAsset[] = []
    const addedVids: DirectorAsset[] = []
    const addedAuds: DirectorAsset[] = []

    const imgList = [...project.shared.images]
    const vidList = [...project.shared.videos]
    const audList = [...project.shared.audios]
    let skipped = 0

    for (const fp of filePaths) {
      const kind = classifyFilePath(fp)
      if (!kind) {
        skipped += 1
        continue
      }
      try {
        const res = await telaApi.importProjectMedia(project.id, fp, kind)
        const targetList = kind === 'image' ? imgList : kind === 'video' ? vidList : audList
        const nextSlot = getNextSlotIndexForProject(project, kind, targetList)
        const rawName = (res.media.originalName || '').replace(/\.[^.]+$/, '')
        const asset: DirectorAsset = {
          id: createAssetId(),
          kind,
          slotIndex: nextSlot,
          alias: rawName.slice(0, 16) || (kind === 'image' ? '角色' : kind === 'video' ? '参考视频' : '参考音色'),
          relPath: res.media.relPath,
          originalName: res.media.originalName,
          thumbRelPath: res.thumbRelPath
        }
        targetList.push(asset)
        if (kind === 'image') addedImgs.push(asset)
        else if (kind === 'video') addedVids.push(asset)
        else addedAuds.push(asset)
      } catch (err) {
        get().pushToast('error', `导入失败：${String(err)}`)
      }
    }

    const total = addedImgs.length + addedVids.length + addedAuds.length
    if (total > 0) {
      get().updateProject(
        (p) => ({
          ...p,
          shared: {
            ...p.shared,
            images: [...p.shared.images, ...addedImgs],
            videos: [...p.shared.videos, ...addedVids],
            audios: [...p.shared.audios, ...addedAuds]
          }
        }),
        true
      )
      get().pushToast('success', `已拖入导入 ${total} 份素材到剧组资产库`)
    } else if (skipped > 0) {
      get().pushToast('info', '仅支持拖入图片、视频或音频文件')
    }
  },

  updateProject: (updater, immediateSave = false) => {
    const cur = get().activeProject
    if (!cur) return
    const next = updater(cur)
    const ensuredShots = next.shots.length > 0 ? next.shots : [createEmptyShot(1, 'r2v', '')]
    const finalProj: DirectorProject = { ...next, shots: ensuredShots }
    const activeShotExists = ensuredShots.some((s) => s.id === get().activeShotId)
    projectEditVersion += 1

    const now = Date.now()
    let nextUndo = get().undoStack
    if (now - lastUndoPushAt > UNDO_COALESCE_MS || nextUndo.length === 0) {
      nextUndo = [...nextUndo.slice(-(MAX_UNDO_DEPTH - 1)), cur]
      lastUndoPushAt = now
    }

    set({
      activeProject: finalProj,
      activeShotId: activeShotExists ? get().activeShotId : ensuredShots[0].id,
      undoStack: nextUndo,
      redoStack: [],
      dirty: true
    })

    if (saveTimer) clearTimeout(saveTimer)
    if (immediateSave) {
      void get().flushSave()
    } else {
      saveTimer = setTimeout(() => {
        void get().flushSave()
      }, 450)
    }
  },

  undo: () => {
    const cur = get().activeProject
    const stack = get().undoStack
    if (!cur || stack.length === 0) return
    const prev = stack[stack.length - 1]
    const activeShotExists = prev.shots.some((s) => s.id === get().activeShotId)
    lastUndoPushAt = 0
    projectEditVersion += 1
    set({
      activeProject: prev,
      activeShotId: activeShotExists ? get().activeShotId : prev.shots[0]?.id ?? null,
      undoStack: stack.slice(0, -1),
      redoStack: [...get().redoStack.slice(-(MAX_UNDO_DEPTH - 1)), cur],
      dirty: true
    })
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => void get().flushSave(), 450)
  },

  redo: () => {
    const cur = get().activeProject
    const stack = get().redoStack
    if (!cur || stack.length === 0) return
    const next = stack[stack.length - 1]
    const activeShotExists = next.shots.some((s) => s.id === get().activeShotId)
    lastUndoPushAt = 0
    projectEditVersion += 1
    set({
      activeProject: next,
      activeShotId: activeShotExists ? get().activeShotId : next.shots[0]?.id ?? null,
      redoStack: stack.slice(0, -1),
      undoStack: [...get().undoStack.slice(-(MAX_UNDO_DEPTH - 1)), cur],
      dirty: true
    })
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => void get().flushSave(), 450)
  },

  flushSave: async () => {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    const cur = get().activeProject
    if (!cur || !get().dirty) return
    const saveVersion = projectEditVersion
    set({ saving: true })
    try {
      const saved = await telaApi.saveProject(cur)
      const projects = await telaApi.listProjects()
      if (projectEditVersion === saveVersion && get().activeProject?.id === saved.id) {
        // 仅同步最新 updatedAt，保持 shots 引用稳定，绝不打断正在输入的光标状态
        set((s) => ({
          activeProject:
            s.activeProject && s.activeProject.id === saved.id
              ? { ...s.activeProject, updatedAt: saved.updatedAt }
              : s.activeProject,
          projects,
          dirty: false,
          saving: false
        }))
      } else {
        // 用户在保存网络请求期间继续编辑或切换了项目，禁止用旧快照覆盖最新输入
        set({ projects, saving: false })
        if (get().dirty && get().activeProject && !saveTimer) {
          saveTimer = setTimeout(() => {
            void get().flushSave()
          }, 450)
        }
      }
    } catch (err) {
      set({ saving: false })
      get().pushToast('error', `保存工程失败：${String(err)}`)
    }
  },

  setActiveShotId: (shotId) => {
    set({ activeShotId: shotId })
    const proj = get().activeProject
    if (get().viewMode === 'project' && proj) {
      syncStudioUrl(
        { viewMode: 'project', projectId: proj.id, shotId },
        'replace',
        proj.title
      )
    }
  },

  updateActiveShot: (updater) => {
    const sid = get().activeShotId
    if (!sid) return
    get().updateProject((p) => ({
      ...p,
      shots: p.shots.map((s) => (s.id === sid ? updater(s) : s))
    }))
  },

  requestInsertMention: (tag) => {
    set({ pendingMentionInsert: { tag, nonce: Date.now() } })
  },

  runShot: async (shotId) => {
    const proj = get().activeProject
    if (!proj) return
    await get().flushSave()
    try {
      const updated = await telaApi.runDirectorShot(proj.id, shotId)
      const projects = await telaApi.listProjects()
      set({
        activeProject: get().activeProject?.id === updated.id ? updated : get().activeProject,
        projects,
        dirty: false
      })
      await get().refreshEngineStatus()
      get().pushToast('success', '分镜渲染完成')
    } catch (err) {
      const msg = String(err)
      if (!msg.includes('已取消')) {
        get().pushToast('error', msg)
      }
    }
  },

  runBatch: async (shotIds) => {
    const proj = get().activeProject
    if (!proj || shotIds.length === 0 || get().mvBatchProjectId) return
    await get().flushSave()
    if (proj.syncToAudio) {
      if (get().dirty || get().activeProject?.id !== proj.id) return
      set({ mvBatchProjectId: proj.id })
      try {
        const saved = await telaApi.runDirectorBatch(proj.id, shotIds)
        const remaining = saved.shots.filter((s) => !s.takes.length).length
        get().pushToast(remaining ? 'info' : 'success', remaining
          ? 'MV 还有 ' + remaining + ' 镜未生成，可在批量生成菜单里选择「仅生成未出片」'
          : 'MV 画面已就绪，可在导演台合并导出并保留原始音轨')
      } catch (err) {
        if (!String(err).includes('已取消')) get().pushToast('error', String(err))
      } finally {
        // Each completed take is already saved, including on cancellation or partial failure.
        const fresh = await telaApi.getProject(proj.id).catch(() => null)
        if (fresh && get().activeProject?.id === proj.id && !get().dirty) set({ activeProject: fresh })
        set({ mvBatchProjectId: null })
        void get().refreshProjects()
        void get().refreshEngineStatus()
      }
      return
    }
    try {
      const updated = await telaApi.runDirectorBatch(proj.id, shotIds)
      const projects = await telaApi.listProjects()
      set({
        activeProject: get().activeProject?.id === updated.id ? updated : get().activeProject,
        projects,
        dirty: false
      })
      await get().refreshEngineStatus()
      get().pushToast('success', `批量渲染流程已结束`)
    } catch (err) {
      const msg = String(err)
      if (!msg.includes('已取消')) {
        get().pushToast('error', msg)
      }
    }
  },

  cancelRender: async () => {
    try {
      await telaApi.cancelRenderJobs()
      set({ liveJobs: {} })
      get().pushToast('info', '已停止当前生成任务')
    } catch (err) {
      get().pushToast('error', String(err))
    }
  },

  upscaleTake: async (shotId, takeId, upscaler = 'relayvsr') => {
    const proj = get().activeProject
    if (!proj) return
    await get().flushSave()
    try {
      const updated = await telaApi.upscaleShotTake(proj.id, shotId, takeId, upscaler)
      const projects = await telaApi.listProjects()
      set({
        activeProject: get().activeProject?.id === updated.id ? updated : get().activeProject,
        projects,
        dirty: false
      })
      await get().refreshEngineStatus()
      get().pushToast('success', upscaler === 'relayvsr-x4' ? '4x 超清放大完成' : '2x 超清放大完成')
    } catch (err) {
      const msg = String(err)
      if (!msg.includes('已取消')) {
        get().pushToast('error', msg)
      }
    }
  },

  upscaleBatch: async (items, upscaler = 'relayvsr') => {
    const proj = get().activeProject
    if (!proj || items.length === 0) return
    await get().flushSave()
    let completed = 0
    for (const item of items) {
      const latestProj = get().activeProject
      if (!latestProj || latestProj.id !== proj.id) break
      try {
        const updated = await telaApi.upscaleShotTake(
          proj.id,
          item.shotId,
          item.takeId,
          upscaler
        )
        completed += 1
        set({
          activeProject: get().activeProject?.id === updated.id ? updated : get().activeProject,
          dirty: false
        })
      } catch (err) {
        const msg = String(err)
        if (msg.includes('已取消')) {
          break
        }
        get().pushToast('error', `批量超清中断：${msg}`)
        break
      }
    }
    try {
      const projects = await telaApi.listProjects()
      set({ projects })
      await get().refreshEngineStatus()
    } catch {
      // ignore
    }
    if (completed > 0) {
      const tag = upscaler === 'relayvsr-x4' ? '4x' : '2x'
      get().pushToast('success', `批量 ${tag} 超清已完成 ${completed}/${items.length} 个分镜`)
    }
  },

  clearJobError: (shotId) => {
    set((s) => {
      const next = { ...s.liveJobs }
      delete next[shotId]
      return { liveJobs: next }
    })
  },

  downloadPack: async (packId) => {
    try {
      await telaApi.downloadModelPack(packId)
    } catch (err) {
      get().pushToast('error', String(err))
    }
  },

  downloadPackFile: async (packId, fileId) => {
    try {
      await telaApi.downloadModelFile(packId, fileId)
    } catch (err) {
      get().pushToast('error', String(err))
    }
  },

  cancelDownload: async (packId) => {
    await telaApi.cancelModelDownload(packId)
    get().pushToast('info', '已取消下载任务')
  }
}))

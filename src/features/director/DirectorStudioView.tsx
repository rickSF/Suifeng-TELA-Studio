import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { IconCloudUpload } from '@tabler/icons-react'
import { DirectorAssetBin } from '@/features/director/DirectorAssetBin'
import {
  DirectorMonitorStage,
  type DirectorMonitorHandle,
  type DirectorPlaybackState
} from '@/features/director/DirectorMonitorStage'
import { PlayheadBus } from '@/features/director/playheadBus'
import { DirectorShotInspector } from '@/features/director/DirectorShotInspector'
import { DirectorTimelineDock } from '@/features/director/DirectorTimelineDock'
import { DirectorQuickWorkshopModal } from '@/features/director/DirectorQuickWorkshopModal'
import { MaskEditorModal } from '@/features/director/MaskEditorModal'
import { DirectorAdvancedSheet } from '@/features/director/DirectorAdvancedSheet'
import { ResizerHandle } from '@/components/studio/ResizerHandle'
import { buildMediaUrl, isTauriRuntime, telaApi, uploadBrowserFiles } from '@/shared/lib/telaBridge'
import { isProjectRelPathReferenced } from '@/shared/lib/directorHelpers'
import { readLocalJson, writeLocalJson } from '@/shared/lib/studioStorage'
import { useStudioStore } from '@/stores/useStudioStore'

interface Props {
  advancedOpen: boolean
  onAdvancedOpenChange: (open: boolean) => void
}

const DEFAULT_LEFT = 312
const DEFAULT_RIGHT = 420
const DEFAULT_DOCK = 316

const INITIAL_PLAYBACK: DirectorPlaybackState = {
  mode: 'program',
  playScope: 'movie',
  isPlaying: false,
  loopEnabled: true,
  muted: false,
  volume: 1,
  playbackRate: 1,
  isFullscreen: false,
  totalSec: 5
}

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
}

const DIRECTOR_LAYOUT_KEY = 'tela-studio:director-layout:v1'

interface DirectorLayoutPrefs {
  showAssetBin: boolean
  showInspector: boolean
  leftWidth: number
  rightWidth: number
  dockHeight: number
}

function loadDirectorLayoutPrefs(): DirectorLayoutPrefs {
  const saved = readLocalJson<Partial<DirectorLayoutPrefs>>(DIRECTOR_LAYOUT_KEY, {})
  return {
    showAssetBin: typeof saved.showAssetBin === 'boolean' ? saved.showAssetBin : true,
    showInspector: typeof saved.showInspector === 'boolean' ? saved.showInspector : true,
    leftWidth:
      typeof saved.leftWidth === 'number' && Number.isFinite(saved.leftWidth)
        ? Math.max(240, Math.min(520, saved.leftWidth))
        : DEFAULT_LEFT,
    rightWidth:
      typeof saved.rightWidth === 'number' && Number.isFinite(saved.rightWidth)
        ? Math.max(300, Math.min(600, saved.rightWidth))
        : DEFAULT_RIGHT,
    dockHeight:
      typeof saved.dockHeight === 'number' && Number.isFinite(saved.dockHeight)
        ? Math.max(200, Math.min(540, saved.dockHeight))
        : DEFAULT_DOCK
  }
}

export const DirectorStudioView: React.FC<Props> = ({ advancedOpen, onAdvancedOpenChange }) => {
  const project = useStudioStore((s) => s.activeProject)
  const activeShotId = useStudioStore((s) => s.activeShotId)
  const doctor = useStudioStore((s) => s.doctor)
  const liveJobs = useStudioStore((s) => s.liveJobs)
  const goHome = useStudioStore((s) => s.goHome)
  const updateProject = useStudioStore((s) => s.updateProject)
  const importLocalPathsToAssets = useStudioStore((s) => s.importLocalPathsToAssets)
  const undo = useStudioStore((s) => s.undo)
  const redo = useStudioStore((s) => s.redo)
  const flushSave = useStudioStore((s) => s.flushSave)
  const runShot = useStudioStore((s) => s.runShot)
  const pushToast = useStudioStore((s) => s.pushToast)

  const monitorRef = useRef<DirectorMonitorHandle | null>(null)
  const playheadBus = useMemo(() => new PlayheadBus(), [])
  const [playback, setPlayback] = useState<DirectorPlaybackState>(INITIAL_PLAYBACK)

  const initialLayout = useMemo(() => loadDirectorLayoutPrefs(), [])
  const [showAssetBin, setShowAssetBin] = useState(initialLayout.showAssetBin)
  const [showInspector, setShowInspector] = useState(initialLayout.showInspector)
  const [leftWidth, setLeftWidth] = useState(initialLayout.leftWidth)
  const [rightWidth, setRightWidth] = useState(initialLayout.rightWidth)
  const [dockHeight, setDockHeight] = useState(initialLayout.dockHeight)

  useEffect(() => {
    const timer = setTimeout(() => {
      writeLocalJson(DIRECTOR_LAYOUT_KEY, {
        showAssetBin,
        showInspector,
        leftWidth,
        rightWidth,
        dockHeight
      })
    }, 200)
    return () => clearTimeout(timer)
  }, [showAssetBin, showInspector, leftWidth, rightWidth, dockHeight])
  const [dragHovering, setDragHovering] = useState(false)

  const [workshopOpen, setWorkshopOpen] = useState(false)
  const [workshopTarget, setWorkshopTarget] = useState<'sharedCast' | 'startFrame' | 'endFrame'>('sharedCast')

  const [maskModalOpen, setMaskModalOpen] = useState(false)
  const [maskImageUrl, setMaskImageUrl] = useState('')
  const [maskTargetShotId, setMaskTargetShotId] = useState<string | null>(null)

  const activeShot = project?.shots.find((s) => s.id === activeShotId) || project?.shots[0] || null
  const maskTargetShot =
    (maskTargetShotId ? project?.shots.find((s) => s.id === maskTargetShotId) : null) || activeShot
  const anyJobRunning = Object.values(liveJobs).some(
    (j) => j.status === 'queued' || j.status === 'in_progress' || j.status === 'saving'
  )

  const handlePlaybackChange = useCallback((next: DirectorPlaybackState) => {
    setPlayback((prev) => {
      if (
        prev.mode === next.mode &&
        prev.playScope === next.playScope &&
        prev.isPlaying === next.isPlaying &&
        prev.loopEnabled === next.loopEnabled &&
        prev.muted === next.muted &&
        prev.volume === next.volume &&
        prev.playbackRate === next.playbackRate &&
        prev.isFullscreen === next.isFullscreen &&
        Math.abs(prev.totalSec - next.totalSec) < 0.001
      ) {
        return prev
      }
      return next
    })
  }, [])

  // 桌面端 Tauri 原生拖放 + WebUI 浏览器 HTML5 拖放上传导入
  useEffect(() => {
    if (isTauriRuntime()) {
      let unlisten: (() => void) | undefined
      let disposed = false
      try {
        void getCurrentWebview()
          .onDragDropEvent((event) => {
            if (disposed) return
            if (event.payload.type === 'enter' || event.payload.type === 'over') {
              setDragHovering(true)
            } else if (event.payload.type === 'drop') {
              setDragHovering(false)
              if (event.payload.paths?.length) {
                void importLocalPathsToAssets(event.payload.paths)
              }
            } else {
              setDragHovering(false)
            }
          })
          .then((fn) => {
            if (disposed) {
              fn()
            } else {
              unlisten = fn
            }
          })
          .catch(() => {})
      } catch {
        // ignore
      }
      return () => {
        disposed = true
        unlisten?.()
      }
    }

    let dragDepth = 0
    let internalDomDrag = false
    const onDragStart = () => {
      internalDomDrag = true
    }
    const onDragEnd = () => {
      internalDomDrag = false
      dragDepth = 0
      setDragHovering(false)
    }
    const onDragEnter = (e: DragEvent) => {
      if (internalDomDrag || !e.dataTransfer?.types?.includes('Files')) return
      e.preventDefault()
      dragDepth += 1
      setDragHovering(true)
    }
    const onDragOver = (e: DragEvent) => {
      if (internalDomDrag || !e.dataTransfer?.types?.includes('Files')) return
      e.preventDefault()
    }
    const onDragLeave = (e: DragEvent) => {
      if (internalDomDrag || !e.dataTransfer?.types?.includes('Files')) return
      e.preventDefault()
      dragDepth = Math.max(0, dragDepth - 1)
      if (dragDepth === 0) setDragHovering(false)
    }
    const onDrop = (e: DragEvent) => {
      if (internalDomDrag) {
        internalDomDrag = false
        dragDepth = 0
        setDragHovering(false)
        return
      }
      if (!e.dataTransfer?.files?.length) return
      e.preventDefault()
      dragDepth = 0
      setDragHovering(false)
      const files = Array.from(e.dataTransfer.files)
      void uploadBrowserFiles(files)
        .then((paths) => {
          if (paths.length) return importLocalPathsToAssets(paths)
        })
        .catch((err) => pushToast('error', String(err)))
    }
    window.addEventListener('dragstart', onDragStart, true)
    window.addEventListener('dragend', onDragEnd, true)
    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragstart', onDragStart, true)
      window.removeEventListener('dragend', onDragEnd, true)
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onDrop)
    }
  }, [importLocalPathsToAssets, pushToast])

  // 全局工作台快捷键（弹窗打开时自动避让，防止 Ctrl+Enter / Ctrl+Z 穿透触发底层渲染或撤回）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const hasOpenDialog = Boolean(
        advancedOpen ||
          workshopOpen ||
          maskModalOpen ||
          document.querySelector('[role="dialog"]:not([data-state="closed"]), [role="alertdialog"]:not([data-state="closed"])')
      )
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void flushSave().then(() => pushToast('success', '项目已保存'))
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (hasOpenDialog || !activeShot) return
        e.preventDefault()
        if (anyJobRunning) {
          pushToast('info', '当前已有渲染任务正在执行')
          return
        }
        if (doctor && !doctor.inventory.videoReady) {
          pushToast('error', '请先在「模型中心」安装或关联视频核心模型')
          void goHome('models')
          return
        }
        void runShot(activeShot.id)
        return
      }
      if ((e.ctrlKey || e.metaKey) && !hasOpenDialog && !isEditableElement(e.target)) {
        const key = e.key.toLowerCase()
        if (key === 'z' && !e.shiftKey) {
          e.preventDefault()
          undo()
          return
        }
        if (key === 'y' || (key === 'z' && e.shiftKey)) {
          e.preventDefault()
          redo()
          return
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    activeShot,
    advancedOpen,
    workshopOpen,
    maskModalOpen,
    anyJobRunning,
    doctor,
    goHome,
    flushSave,
    runShot,
    undo,
    redo,
    pushToast
  ])

  const handleResetLayout = () => {
    setShowAssetBin(true)
    setShowInspector(true)
    setLeftWidth(DEFAULT_LEFT)
    setRightWidth(DEFAULT_RIGHT)
    setDockHeight(DEFAULT_DOCK)
  }

  const handleOpenWorkshop = (target: 'sharedCast' | 'startFrame' | 'endFrame') => {
    setWorkshopTarget(target)
    setWorkshopOpen(true)
  }

  const handleOpenMaskEditor = (imageUrl: string) => {
    setMaskImageUrl(imageUrl)
    setMaskTargetShotId(activeShot?.id ?? null)
    setMaskModalOpen(true)
  }

  const handleSaveMask = async (payload: {
    pngBytes: number[]
    feather: number
    grow: number
    denoise: number
  }) => {
    const proj = useStudioStore.getState().activeProject
    const targetId = maskTargetShotId || activeShot?.id
    if (!proj || !targetId) return
    const beforeShot = proj.shots.find((s) => s.id === targetId)
    const oldMask = beforeShot?.maskRelPath
    const relPath = await telaApi.saveShotMaskPng(proj.id, payload.pngBytes)
    updateProject((p) => {
      if (p.id !== proj.id) return p
      return {
        ...p,
        shots: p.shots.map((s) =>
          s.id === targetId
            ? {
                ...s,
                maskRelPath: relPath,
                maskFeather: payload.feather,
                maskGrow: payload.grow,
                maskDenoise: payload.denoise
              }
            : s
        )
      }
    })
    if (oldMask && oldMask !== relPath) {
      const latest = useStudioStore.getState().activeProject
      if (latest && latest.id === proj.id && !isProjectRelPathReferenced(latest, oldMask)) {
        await telaApi.removeProjectFile(proj.id, oldMask).catch(() => {})
      }
    }
    pushToast('success', '局部重绘蒙版已保存')
  }

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden">
      {showAssetBin && (
        <>
          <DirectorAssetBin width={leftWidth} onOpenWorkshop={handleOpenWorkshop} />
          <ResizerHandle
            orientation="vertical"
            valuePx={leftWidth}
            minPx={250}
            maxPx={440}
            onResize={setLeftWidth}
            onReset={() => setLeftWidth(DEFAULT_LEFT)}
          />
        </>
      )}

      {/* 中间：审片监视器 + 水平分隔拖拽手柄 + 同步专业 NLE 时间轴 */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <DirectorMonitorStage
          ref={monitorRef}
          playheadBus={playheadBus}
          showAssetBin={showAssetBin}
          showInspector={showInspector}
          onToggleAssetBin={() => setShowAssetBin((v) => !v)}
          onToggleInspector={() => setShowInspector((v) => !v)}
          onOpenMaskEditor={handleOpenMaskEditor}
          onPlaybackChange={handlePlaybackChange}
        />

        <ResizerHandle
          orientation="horizontal"
          valuePx={dockHeight}
          minPx={230}
          maxPx={540}
          invertDelta
          onResize={setDockHeight}
          onReset={() => setDockHeight(DEFAULT_DOCK)}
        />

        <DirectorTimelineDock
          height={dockHeight}
          playback={playback}
          playheadBus={playheadBus}
          monitorRef={monitorRef}
          modalOpen={advancedOpen || workshopOpen || maskModalOpen}
          onResetLayout={handleResetLayout}
        />
      </div>

      {showInspector && (
        <>
          <ResizerHandle
            orientation="vertical"
            valuePx={rightWidth}
            minPx={350}
            maxPx={540}
            invertDelta
            onResize={setRightWidth}
            onReset={() => setRightWidth(DEFAULT_RIGHT)}
          />
          <DirectorShotInspector
            width={rightWidth}
            onOpenWorkshop={handleOpenWorkshop}
            onOpenMaskEditor={handleOpenMaskEditor}
          />
        </>
      )}

      {/* 原生文件拖放全屏提示层 */}
      {dragHovering && (
        <div className="pointer-events-none absolute inset-3 z-50 flex flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-[var(--studio-accent)] bg-[var(--studio-surface)]/92 backdrop-blur-md shadow-2xl">
          <div className="flex size-16 items-center justify-center rounded-2xl bg-blue-500/15 text-[var(--studio-accent)]">
            <IconCloudUpload className="size-9" />
          </div>
          <div className="text-lg font-bold text-foreground">松开鼠标导入到剧组资产库</div>
          <div className="text-sm text-muted-foreground">
            自动识别图片（角色/场景）、参考视频与参考音色文件
          </div>
        </div>
      )}

      <DirectorAdvancedSheet
        open={advancedOpen}
        onOpenChange={onAdvancedOpenChange}
        onResetLayout={handleResetLayout}
      />

      <DirectorQuickWorkshopModal
        open={workshopOpen}
        target={workshopTarget}
        onClose={() => setWorkshopOpen(false)}
      />

      <MaskEditorModal
        open={maskModalOpen}
        imageUrl={maskImageUrl}
        existingMaskUrl={maskTargetShot?.maskRelPath ? buildMediaUrl(maskTargetShot.maskRelPath) : null}
        initialFeather={maskTargetShot?.maskFeather ?? 12}
        initialGrow={maskTargetShot?.maskGrow ?? 0}
        initialDenoise={maskTargetShot?.maskDenoise ?? 0.85}
        onClose={() => {
          setMaskModalOpen(false)
          setMaskTargetShotId(null)
        }}
        onSave={handleSaveMask}
      />
    </div>
  )
}

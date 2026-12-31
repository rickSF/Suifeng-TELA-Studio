import { useQueue, pending } from '@/stores/renderQueue'
import { queueFiles } from '@/shared/lib/queueFiles'
// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import React, { useMemo, useState } from 'react'
import {
  IconAdjustmentsHorizontal,
  IconArrowRightCircle,
  IconArrowsLeftRight,
  IconBrush,
  IconChevronDown,
  IconClock,
  IconDownload,
  IconEye,
  IconFileDescription,
  IconFolderOpen,
  IconHistory,
  IconInfoCircle,
  IconLayersSubtract,
  IconLink,
  IconLoader2,
  IconMovie,
  IconPhoto,
  IconPin,
  IconPlus,
  IconRefresh,
  IconScissors,
  IconSparkles,
  IconTrash,
  IconUpload,
  IconUserCheck,
  IconUsers,
  IconVideo,
  IconVolume,
  IconWand,
  IconX
} from '@tabler/icons-react'
import {
  openMediaLightbox,
  ShotReferenceSection,
  StudioImage,
  type SharedRefAssetItem
} from '@pixlab-studio/studio'
import { HistoryAssetPickerModal } from '@/components/studio/HistoryAssetPickerModal'
import {
  directorTakeToFallbackRecord,
  GenerationDetailModal
} from '@/features/history/GenerationDetailModal'
import { PromptOptimizeButton } from '@/features/kit/KitUi'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue, Slider } from '@/components/ui/controls'
import { Switch } from '@/components/ui/primitives'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/popover'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/menus'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { buildMediaUrl, buildThumbUrl, isTauriRuntime, telaApi } from '@/shared/lib/telaBridge'
import {
  AUTO_WINDOW_THRESHOLD_SEC,
  buildMentionCatalog,
  checkCanInsertMentionForShot,
  createAssetId,
  createEmptyShot,
  framesToSeconds,
  getActiveShotTake,
  getNextSlotIndexForProject,
  getShotActiveRefUsage,
  getShotActiveSlotNumbers,
  getShotTrimBounds,
  getTakeTypeBadge,
  isProjectRelPathReferenced,
  MAX_SHOT_DURATION_SEC,
  officialTagForAsset,
  snapMinimaxFrames
} from '@/shared/lib/directorHelpers'
import { DirectorMentionEditor } from '@/features/director/DirectorMentionEditor'
import { faceFixBlocker, useStudioStore } from '@/stores/useStudioStore'
import type {
  DirectorAssetKind,
  DirectorAudioMode,
  DirectorShot,
  DirectorShotMode,
  DirectorShotTake,
  GenerationRecord,
  HistoryAssetItem
} from '@/shared/types/director'
import { cn } from '@/lib/utils'

interface Props {
  width: number
  onOpenWorkshop: (target: 'sharedCast' | 'startFrame' | 'endFrame') => void
  onOpenMaskEditor: (imageUrl: string) => void
}

type WorkflowTab = 'keyframe' | 'ref' | 'video'

function inferKeyframeMode(
  shot: DirectorShot,
  override?: Partial<Pick<DirectorShot, 'startFrame' | 'endFrame'>>
): DirectorShotMode {
  const sf = override && 'startFrame' in override ? override.startFrame : shot.startFrame
  const ef = override && 'endFrame' in override ? override.endFrame : shot.endFrame
  if (ef?.relPath) return 'fl2v'
  if (sf?.relPath) return 'i2v'
  return 't2v'
}

const WORKFLOW_TABS: Array<{ key: WorkflowTab; label: string; icon: React.ReactNode; hint: string }> = [
  {
    key: 'keyframe',
    label: '首尾帧',
    icon: <IconPhoto className="size-4 shrink-0" />,
    hint: '不填首尾帧即纯文生视频；填首帧即图生视频；填首尾帧即精准过渡'
  },
  {
    key: 'ref',
    label: '全能参考',
    icon: <IconUsers className="size-4 shrink-0" />,
    hint: '挂载角色/场景/参考视频/参考音色，输入 @ 精准调用'
  },
  {
    key: 'video',
    label: '视频重绘',
    icon: <IconMovie className="size-4 shrink-0" />,
    hint: '基于源视频重绘、换装换人或无损重配音'
  }
]

export const DirectorShotInspector: React.FC<Props> = ({
  width,
  onOpenWorkshop,
  onOpenMaskEditor
}) => {
  const project = useStudioStore((s) => s.activeProject)
  const activeShotId = useStudioStore((s) => s.activeShotId)
  const doctor = useStudioStore((s) => s.doctor)
  const liveJobs = useStudioStore((s) => s.liveJobs)
  const refmods = useStudioStore((s) => s.refmods)
  const refmodInfos = useStudioStore((s) => s.refmodInfos)
  const refmodInfoMap = useMemo(
    () => new Map(refmodInfos.map((i) => [i.name, i])),
    [refmodInfos]
  )
  const pendingMentionInsert = useStudioStore((s) => s.pendingMentionInsert)
  const setActiveShotId = useStudioStore((s) => s.setActiveShotId)
  const goHome = useStudioStore((s) => s.goHome)
  const updateProject = useStudioStore((s) => s.updateProject)
  const updateActiveShot = useStudioStore((s) => s.updateActiveShot)
  const flushSave = useStudioStore((s) => s.flushSave)
  const requestInsertMention = useStudioStore((s) => s.requestInsertMention)
  const runShot = useStudioStore((s) => s.runShot)
  const pushToast = useStudioStore((s) => s.pushToast)

  const [showMoreOptions, setShowMoreOptions] = useState(false)
  const [relaying, setRelaying] = useState(false)
  const [importingSource, setImportingSource] = useState(false)
  const [detectingScenes, setDetectingScenes] = useState(false)
  const [confirmAutoSplitOpen, setConfirmAutoSplitOpen] = useState(false)
  const [detailRecord, setDetailRecord] = useState<GenerationRecord | null>(null)
  const [detailTake, setDetailTake] = useState<DirectorShotTake | null>(null)
  const [historyPicker, setHistoryPicker] = useState<{
    target: 'startFrame' | 'endFrame' | 'omni' | 'remakePin' | 'control' | 'sourceVideo'
    allowedTypes: DirectorAssetKind[]
    defaultType?: 'all' | DirectorAssetKind
    multiple: boolean
    maxSelect: number
    title: string
  } | null>(null)

  const shotIndex = useMemo(
    () => project?.shots.findIndex((s) => s.id === activeShotId) ?? -1,
    [project, activeShotId]
  )
  const shot = shotIndex >= 0 && project ? project.shots[shotIndex] : project?.shots[0] || null
  const prevShot = shotIndex > 0 && project ? project.shots[shotIndex - 1] : null
  const activeTake = useMemo(() => getActiveShotTake(shot), [shot])
  const mentionCatalog = useMemo(
    () => buildMentionCatalog(project, shot, buildMediaUrl),
    [project, shot]
  )
  const refUsage = useMemo(() => getShotActiveRefUsage(project, shot), [project, shot])
  const activeSlotNumbers = useMemo(() => getShotActiveSlotNumbers(project, shot), [project, shot])

  const sharedRefImages = useMemo<SharedRefAssetItem[]>(
    () =>
      (shot?.refs || []).map((img) => ({
        id: img.id,
        kind: 'image',
        slotIndex: img.slotIndex,
        displayNumber: activeSlotNumbers.image.get(img.slotIndex) ?? img.slotIndex + 1,
        alias: img.alias || img.originalName || `图${img.slotIndex + 1}`,
        mediaUrl: buildMediaUrl(img.relPath),
        thumbUrl: buildThumbUrl(img.relPath, img.thumbRelPath, 320),
        downloadName: img.originalName || undefined,
        mentionTag: officialTagForAsset('image', img.slotIndex + 1)
      })),
    [shot?.refs, activeSlotNumbers.image]
  )

  const sharedRefAudios = useMemo<SharedRefAssetItem[]>(
    () =>
      (shot?.refAudios || []).map((aud) => ({
        id: aud.id,
        kind: 'audio',
        slotIndex: aud.slotIndex,
        displayNumber: activeSlotNumbers.audio.get(aud.slotIndex) ?? aud.slotIndex + 1,
        alias: aud.alias || aud.originalName || `音${aud.slotIndex + 1}`,
        mediaUrl: buildMediaUrl(aud.relPath),
        downloadName: aud.originalName || undefined,
        mentionTag: officialTagForAsset('audio', aud.slotIndex + 1)
      })),
    [shot?.refAudios, activeSlotNumbers.audio]
  )

  const sharedRefVideos = useMemo<SharedRefAssetItem[]>(
    () =>
      (shot?.refVideos || []).map((vid) => ({
        id: vid.id,
        kind: 'video',
        slotIndex: vid.slotIndex,
        displayNumber: activeSlotNumbers.video.get(vid.slotIndex) ?? vid.slotIndex + 1,
        alias: vid.alias || vid.originalName || `视${vid.slotIndex + 1}`,
        mediaUrl: buildMediaUrl(vid.relPath),
        thumbUrl: buildThumbUrl(vid.relPath, vid.thumbRelPath, 320),
        downloadName: vid.originalName || undefined,
        mentionTag: officialTagForAsset('video', vid.slotIndex + 1)
      })),
    [shot?.refVideos, activeSlotNumbers.video]
  )

  if (!project || !shot) return null

  const activeWorkflowTab: WorkflowTab =
    shot.mode === 'v2v' || shot.mode === 'rv2v'
      ? 'video'
      : shot.mode === 'r2v'
        ? 'ref'
        : 'keyframe'

  const isKeyframeTab = activeWorkflowTab === 'keyframe'
  const isVideoEditTab = activeWorkflowTab === 'video'
  const mvLead = project.syncToAudio && shot.mode === 'r2v'
    ? project.shared.images.find((a) => a.alias === 'MV 主体')
    : undefined
  const videoRefs = mentionCatalog
    .filter((a) => a.activeNumber != null || a.scope === 'shot' || a.id === mvLead?.id)
    .map((a) => ({ kind: a.kind, slot: a.slotNumber, path: a.kind === 'image' ? a.relPath : undefined }))

  const activeJob = liveJobs[shot.id]?.projectId === project.id ? liveJobs[shot.id] : undefined
  const isThisShotRunning = Boolean(
    activeJob &&
      (activeJob.status === 'queued' ||
        activeJob.status === 'in_progress' ||
        activeJob.status === 'saving')
  )
  const hasGeneratedTakes = shot.takes.length > 0

  const alignedFrames = snapMinimaxFrames(shot.durationSec, project.canvas.fps)
  const alignedSeconds = framesToSeconds(alignedFrames, project.canvas.fps)
  const hasPrevTake = Boolean(prevShot && prevShot.takes.length > 0)
  const canGrabPrevLastFrame = Boolean(
    prevShot && (prevShot.takes.length > 0 || prevShot.endFrame || prevShot.startFrame)
  )
  const sourceClip = project.sourceTimeline.clips[0] || null
  const maskSource = shot.mode === 'v2v' || shot.mode === 'rv2v' || shot.dubMode ? sourceClip : null
  const maskCanvas = shot.startFrame ? '首帧图' : maskSource ? '源视频' : activeTake ? '当前样片' : ''
  const faceFixIssue = faceFixBlocker(shot, project)

  const keyframeModeBadge = shot.endFrame
    ? '首尾帧过渡'
    : shot.startFrame
      ? '图生视频'
      : '纯文生视频'

  const customMoreSummary = [
    shot.seed != null && shot.seed >= 0 ? `种子 ${shot.seed}` : '',
    shot.continuityFromPrev && shotIndex > 0 ? '续拍' : '',
    shot.dubMode ? '无损配音' : '',
    shot.remakeEnabled
      ? `${shot.remakeMode === 'edit' ? '视频编辑' : '人物替换'}${shot.remakePins.length ? `(${shot.remakePins.length}锚)` : ''}`
      : '',
    shot.controlRelPath ? 'ControlNet' : '',
    shot.refmodId ? '角色卡' : '',
    shot.facefix ? (faceFixIssue ? '人脸精修待处理' : '人脸精修') : shot.maskRelPath ? '蒙版' : '',
    shot.loras.length ? `${shot.loras.length} LoRA` : ''
  ]
    .filter(Boolean)
    .join(' · ')

  const switchWorkflowTab = (tab: WorkflowTab) => {
    if (tab === 'video') {
      const hasRefs = Boolean(shot.refs.length || /<Picture\s+\d+\s*>/i.test(shot.prompt || ''))
      updateActiveShot((s) => ({ ...s, mode: hasRefs ? 'rv2v' : 'v2v' }))
    } else if (tab === 'ref') {
      updateActiveShot((s) => ({ ...s, mode: 'r2v', remakeEnabled: false }))
    } else {
      updateActiveShot((s) => ({ ...s, mode: inferKeyframeMode(s), remakeEnabled: false }))
    }
  }

  const handleRunThisShot = () => {
    if (shot.facefix && faceFixIssue) {
      setShowMoreOptions(true)
      pushToast('error', faceFixIssue)
      return
    }
    if (doctor && !doctor.inventory.videoReady) {
      pushToast('error', '请先在「模型中心」安装或关联视频核心模型')
      void goHome('models')
      return
    }
    void runShot(shot.id)
  }

  const updateShotById = (
    projectId: string,
    shotId: string,
    updater: (shot: DirectorShot) => DirectorShot
  ) => {
    updateProject((p) => {
      if (p.id !== projectId) return p
      return {
        ...p,
        shots: p.shots.map((s) => (s.id === shotId ? updater(s) : s))
      }
    })
  }

  const handlePickFrame = async (field: 'startFrame' | 'endFrame') => {
    const targetProjectId = project.id
    const targetShotId = shot.id
    const files = await telaApi.pickMediaFiles('image', false)
    if (!files.length) return
    try {
      const res = await telaApi.importProjectMedia(targetProjectId, files[0], 'image')
      updateShotById(targetProjectId, targetShotId, (s) => {
        const patch = { [field]: res.media } as Pick<DirectorShot, 'startFrame' | 'endFrame'>
        return { ...s, ...patch, mode: inferKeyframeMode(s, patch) }
      })
    } catch (err) {
      pushToast('error', String(err))
    }
  }

  const handleHistoryPicked = async (picked: HistoryAssetItem[]) => {
    if (!historyPicker || !picked.length) return
    const target = historyPicker.target
    const targetProjectId = project.id
    const targetShotId = shot.id
    const videoEditAtStart = isVideoEditTab

    if (target === 'startFrame' || target === 'endFrame') {
      try {
        const res = await telaApi.importProjectMediaFromRel(targetProjectId, picked[0].relPath, 'image')
        updateShotById(targetProjectId, targetShotId, (s) => {
          const patch = { [target]: res.media } as Pick<DirectorShot, 'startFrame' | 'endFrame'>
          return { ...s, ...patch, mode: inferKeyframeMode(s, patch) }
        })
        pushToast('success', target === 'startFrame' ? '已从历史素材载入首帧' : '已从历史素材载入尾帧')
      } catch (err) {
        pushToast('error', String(err))
      }
      return
    }
    if (target === 'remakePin') {
      try {
        const res = await telaApi.importProjectMediaFromRel(targetProjectId, picked[0].relPath, 'image')
        updateShotById(targetProjectId, targetShotId, (s) => ({
          ...s,
          remakePins: [
            ...s.remakePins,
            { id: createAssetId(), relPath: res.media.relPath, frame: 0 }
          ]
        }))
        pushToast('success', '已从历史素材添加关键帧定锚图')
      } catch (err) {
        pushToast('error', String(err))
      }
      return
    }
    if (target === 'sourceVideo') {
      setImportingSource(true)
      try {
        const clip = await telaApi.importSourceClipFromRel(targetProjectId, picked[0].relPath)
        updateProject(
          (p) => (p.id === targetProjectId ? { ...p, sourceTimeline: { clips: [clip] } } : p),
          true
        )
        pushToast('success', `已从历史素材载入源视频（${clip.durationSec.toFixed(1)}s）`)
      } catch (err) {
        pushToast('error', String(err))
      } finally {
        setImportingSource(false)
      }
      return
    }
    if (target === 'control') {
      try {
        const kind = picked[0].mediaType === 'video' ? 'video' : 'image'
        const res = await telaApi.importProjectMediaFromRel(targetProjectId, picked[0].relPath, kind)
        updateShotById(targetProjectId, targetShotId, (s) => ({
          ...s,
          controlRelPath: res.media.relPath,
          controlStrength: s.controlStrength ?? 0.85
        }))
        pushToast('success', '已从历史素材载入结构控制参考')
      } catch (err) {
        pushToast('error', String(err))
      }
      return
    }
    // omni refs：按最新工程与目标分镜计算剩余配额与不冲突槽位，避免切镜或并发编辑被旧快照覆盖
    const byKind: Record<DirectorAssetKind, HistoryAssetItem[]> = { image: [], video: [], audio: [] }
    for (const it of picked) byKind[it.mediaType].push(it)
    let totalAdded = 0
    for (const kind of ['image', 'video', 'audio'] as const) {
      const list = byKind[kind]
      if (!list.length) continue
      const latestProj = useStudioStore.getState().activeProject
      if (!latestProj || latestProj.id !== targetProjectId) break
      const targetShot = latestProj.shots.find((s) => s.id === targetShotId)
      if (!targetShot) break
      const quota = getShotActiveRefUsage(latestProj, targetShot)[kind]
      if (quota.remaining <= 0) continue
      const listKey = kind === 'image' ? 'refs' : kind === 'video' ? 'refVideos' : 'refAudios'
      const newlyAdded: DirectorShot['refs'] = []
      let rem = quota.remaining
      for (const it of list) {
        if (rem <= 0) break
        try {
          const res = await telaApi.importProjectMediaFromRel(targetProjectId, it.relPath, kind)
          const freshProj = useStudioStore.getState().activeProject
          if (!freshProj || freshProj.id !== targetProjectId) break
          const freshShot = freshProj.shots.find((s) => s.id === targetShotId)
          if (!freshShot) break
          const slotIndex = getNextSlotIndexForProject(freshProj, kind, [
            ...freshShot[listKey],
            ...newlyAdded
          ])
          const rawName = (it.filename || res.media.originalName || '').replace(/\.[^.]+$/, '')
          newlyAdded.push({
            id: createAssetId(),
            kind,
            slotIndex,
            alias:
              rawName.slice(0, 12) ||
              (kind === 'image' ? '参考图' : kind === 'video' ? '参考视频' : '参考音色'),
            relPath: res.media.relPath,
            originalName: res.media.originalName,
            thumbRelPath: res.thumbRelPath
          })
          rem -= 1
          totalAdded += 1
        } catch (err) {
          pushToast('error', String(err))
        }
      }
      if (newlyAdded.length > 0) {
        updateShotById(targetProjectId, targetShotId, (s) => ({
          ...s,
          [listKey]: [...s[listKey], ...newlyAdded],
          mode: videoEditAtStart ? (kind === 'image' ? 'rv2v' : s.mode) : 'r2v'
        }))
      }
    }
    if (totalAdded > 0) {
      pushToast('success', `已从历史素材添加 ${totalAdded} 份参考文件`)
    }
  }

  const handleClearFrame = (field: 'startFrame' | 'endFrame') => {
    updateActiveShot((s) => {
      const patch = { [field]: null } as Pick<DirectorShot, 'startFrame' | 'endFrame'>
      return { ...s, ...patch, mode: inferKeyframeMode(s, patch) }
    })
  }

  const handleSwapFrames = () => {
    updateActiveShot((s) => {
      const patch = { startFrame: s.endFrame, endFrame: s.startFrame }
      return { ...s, ...patch, mode: inferKeyframeMode(s, patch) }
    })
  }

  const handleGrabPrevLastFrame = async () => {
    if (!prevShot) return
    const targetProjectId = project.id
    const targetShotId = shot.id
    const prevActive = getActiveShotTake(prevShot)
    if (prevActive) {
      setRelaying(true)
      try {
        const prevBounds = getShotTrimBounds(prevShot)
        const at = Math.max(0, prevBounds.trimStart + prevBounds.visibleDur - 0.08)
        const res = await telaApi.captureVideoFrame(targetProjectId, prevActive.relPath, at)
        updateShotById(targetProjectId, targetShotId, (s) => {
          const patch = { startFrame: res.media }
          return { ...s, ...patch, mode: inferKeyframeMode(s, patch) }
        })
        pushToast('success', '已截取上一镜尾帧作为本镜首帧')
      } catch (err) {
        pushToast('error', String(err))
      } finally {
        setRelaying(false)
      }
      return
    }
    const fallback = prevShot.endFrame || prevShot.startFrame
    if (fallback) {
      updateShotById(targetProjectId, targetShotId, (s) => {
        const patch = { startFrame: fallback }
        return { ...s, ...patch, mode: inferKeyframeMode(s, patch) }
      })
      pushToast('success', '已承接上一镜参考帧作为本镜首帧')
    }
  }

  const handleImportSourceVideo = async () => {
    const targetProjectId = project.id
    const files = await telaApi.pickMediaFiles('video', false)
    if (!files.length) return
    setImportingSource(true)
    try {
      const clip = await telaApi.importSourceClip(targetProjectId, files[0])
      updateProject(
        (p) => (p.id === targetProjectId ? { ...p, sourceTimeline: { clips: [clip] } } : p),
        true
      )
      pushToast('success', `已载入源视频（${clip.durationSec.toFixed(1)}s）`)
    } catch (err) {
      pushToast('error', String(err))
    } finally {
      setImportingSource(false)
    }
  }

  const doAutoDetectScenes = async () => {
    const targetProjectId = project.id
    const clip = project.sourceTimeline.clips[0]
    if (!clip) return
    setDetectingScenes(true)
    try {
      const res = await telaApi.detectVideoScenes(clip.relPath, 0.32, 1.5)
      if (!res.segments.length) {
        pushToast('info', '未检测到明显转场切点')
        return
      }
      const newShots = res.segments.map((seg, i) => ({
        ...createEmptyShot(i + 1, 'v2v', ''),
        durationSec: Math.max(1, Math.min(MAX_SHOT_DURATION_SEC, Number(seg.durationSec.toFixed(1)))),
        sourceStartSec: seg.startSec,
        sourceEndSec: seg.endSec,
        continuityFromPrev: false
      }))
      updateProject((p) => (p.id === targetProjectId ? { ...p, shots: newShots } : p), true)
      setActiveShotId(newShots[0].id)
      pushToast('success', `已智能切分生成 ${newShots.length} 个重绘分镜`)
    } catch (err) {
      pushToast('error', String(err))
    } finally {
      setDetectingScenes(false)
    }
  }

  const handleAutoDetectScenes = () => {
    const hasExistingWork = project.shots.some(
      (s) => Boolean(s.prompt.trim()) || s.takes.length > 0 || Boolean(s.startFrame) || Boolean(s.endFrame)
    )
    if (hasExistingWork) {
      setConfirmAutoSplitOpen(true)
    } else {
      void doAutoDetectScenes()
    }
  }

  const handleAddLocalRef = async (kind: DirectorAssetKind) => {
    const targetProjectId = project.id
    const targetShotId = shot.id
    const videoEditAtStart = isVideoEditTab
    const quota = refUsage[kind]
    if (quota.remaining <= 0) {
      pushToast('error', `当前分镜该类参考素材已达上限 (${quota.count}/${quota.limit})`)
      return
    }
    const files = await telaApi.pickMediaFiles(kind, true)
    if (!files.length) return
    const listKey = kind === 'image' ? 'refs' : kind === 'video' ? 'refVideos' : 'refAudios'
    const newlyAdded: DirectorShot['refs'] = []
    let rem = quota.remaining
    for (const fp of files) {
      if (rem <= 0) break
      try {
        const res = await telaApi.importProjectMedia(targetProjectId, fp, kind)
        const freshProj = useStudioStore.getState().activeProject
        if (!freshProj || freshProj.id !== targetProjectId) break
        const freshShot = freshProj.shots.find((s) => s.id === targetShotId)
        if (!freshShot) break
        const slotIndex = getNextSlotIndexForProject(freshProj, kind, [
          ...freshShot[listKey],
          ...newlyAdded
        ])
        const rawName = (res.media.originalName || '').replace(/\.[^.]+$/, '')
        newlyAdded.push({
          id: createAssetId(),
          kind,
          slotIndex,
          alias: rawName.slice(0, 12) || (kind === 'image' ? '参考图' : kind === 'video' ? '参考视频' : '参考音色'),
          relPath: res.media.relPath,
          originalName: res.media.originalName,
          thumbRelPath: res.thumbRelPath
        })
        rem -= 1
      } catch (err) {
        pushToast('error', String(err))
      }
    }
    if (newlyAdded.length > 0) {
      updateShotById(targetProjectId, targetShotId, (s) => ({
        ...s,
        [listKey]: [...s[listKey], ...newlyAdded],
        mode: videoEditAtStart ? (kind === 'image' ? 'rv2v' : s.mode) : 'r2v'
      }))
      pushToast('success', `已添加 ${newlyAdded.length} 份本镜参考素材`)
    }
  }

  const handleRemoveLocalRef = async (kind: DirectorAssetKind, assetId: string, relPath: string) => {
    const targetProjectId = project.id
    const targetShotId = shot.id
    const listKey = kind === 'image' ? 'refs' : kind === 'video' ? 'refVideos' : 'refAudios'
    const removed = shot[listKey].find((a) => a.id === assetId)
    updateShotById(targetProjectId, targetShotId, (s) => {
      const nextList = s[listKey].filter((a) => a.id !== assetId)
      const hasMention = /<Picture\s+\d+\s*>/i.test(s.prompt || '')
      return {
        ...s,
        [listKey]: nextList,
        mode:
          isVideoEditTab && kind === 'image' && nextList.length === 0 && !hasMention
            ? 'v2v'
            : s.mode
      }
    })
    const latest = useStudioStore.getState().activeProject
    if (latest && latest.id === targetProjectId && !isProjectRelPathReferenced(latest, relPath)) {
      await telaApi.removeProjectFile(targetProjectId, relPath).catch(() => {})
    }
    if (
      removed?.thumbRelPath &&
      latest &&
      latest.id === targetProjectId &&
      !isProjectRelPathReferenced(latest, removed.thumbRelPath)
    ) {
      await telaApi.removeProjectFile(targetProjectId, removed.thumbRelPath).catch(() => {})
    }
  }

  const handlePromptChange = (val: string) => {
    updateActiveShot((s) => {
      const hasTag = /<(Picture|Video|Audio)\s+\d+\s*>/i.test(val)
      const hasPicTag = /<Picture\s+\d+\s*>/i.test(val)
      let nextMode = s.mode
      if (isKeyframeTab && hasTag) {
        nextMode = 'r2v'
      } else if (s.mode === 'v2v' && hasPicTag) {
        nextMode = 'rv2v'
      }
      return { ...s, prompt: val, mode: nextMode }
    })
  }

  const handleAddRemakePin = async () => {
    const targetProjectId = project.id
    const targetShotId = shot.id
    const files = await telaApi.pickMediaFiles('image', false)
    if (!files.length) return
    try {
      const res = await telaApi.importProjectMedia(targetProjectId, files[0], 'image')
      updateShotById(targetProjectId, targetShotId, (s) => ({
        ...s,
        remakePins: [
          ...s.remakePins,
          { id: createAssetId(), relPath: res.media.relPath, frame: 0 }
        ]
      }))
      pushToast('success', '已添加关键帧换装定锚图')
    } catch (err) {
      pushToast('error', String(err))
    }
  }

  const handleRemoveRemakePin = async (pinId: string, relPath: string) => {
    const targetProjectId = project.id
    const targetShotId = shot.id
    updateShotById(targetProjectId, targetShotId, (s) => ({
      ...s,
      remakePins: s.remakePins.filter((p) => p.id !== pinId)
    }))
    const latest = useStudioStore.getState().activeProject
    if (latest && latest.id === targetProjectId && !isProjectRelPathReferenced(latest, relPath)) {
      await telaApi.removeProjectFile(targetProjectId, relPath).catch(() => {})
    }
  }

  const handleClearMask = async () => {
    const targetProjectId = project.id
    const old = shot.maskRelPath
    updateActiveShot((s) => ({ ...s, maskRelPath: null, facefix: false }))
    if (old) {
      const latest = useStudioStore.getState().activeProject
      if (latest && latest.id === targetProjectId && !queueFiles.uses(old) && !isProjectRelPathReferenced(latest, old)) {
        await telaApi.removeProjectFile(targetProjectId, old).catch(() => {})
      }
    }
  }

  const handleOpenMaskFromInspector = async () => {
    if (shot.startFrame?.relPath) {
      onOpenMaskEditor(buildMediaUrl(shot.startFrame.relPath))
      return
    }
    // Match the compiler's canvas order: explicit image, active source clip, then take.
    const canvas = maskSource ?? activeTake
    if (canvas) {
      try {
        const start = shot.sourceStartSec
        const end = shot.sourceEndSec
        const sliced = maskSource && start != null && end != null &&
          end - start >= 0.3 && (start > 0.05 || maskSource.durationSec - end > 0.05)
        const res = await telaApi.captureVideoFrame(project.id, canvas.relPath, sliced ? start : 0)
        const latest = useStudioStore.getState()
        if (latest.activeProject?.id === project.id && latest.activeShotId === shot.id) {
          onOpenMaskEditor(res.url)
        }
        return
      } catch (err) {
        pushToast('error', String(err))
        return
      }
    }
    pushToast('info', '请在「视频重绘」导入源视频，或先生成样片再绘制局部蒙版')
  }

  const handleClearSourceVideo = async () => {
    const targetProjectId = project.id
    const old = sourceClip?.relPath
    updateProject(
      (p) => ({
        ...p,
        sourceTimeline: { clips: [] }
      }),
      true
    )
    if (old) {
      const latest = useStudioStore.getState().activeProject
      if (latest && latest.id === targetProjectId && !isProjectRelPathReferenced(latest, old)) {
        await telaApi.removeProjectFile(targetProjectId, old).catch(() => {})
      }
    }
  }

  const handleOpenTakeDetail = async (take: DirectorShotTake) => {
    const fallback = directorTakeToFallbackRecord(project, shot, take)
    setDetailTake(take)
    setDetailRecord(fallback)
    try {
      const page = await telaApi.listGenerationHistory({
        projectId: project.id,
        limit: 200,
        offset: 0
      })
      const matched = page.items.find(
        (r) => r.takeId === take.id || r.outputRelPath === take.relPath
      )
      if (matched) {
        setDetailRecord((cur) => (cur?.id === fallback.id ? matched : cur))
      }
    } catch {
      // 保留兜底记录展示
    }
  }

  const handleClearControl = async () => {
    const targetProjectId = project.id
    const old = shot.controlRelPath
    updateActiveShot((s) => ({ ...s, controlRelPath: null }))
    if (old) {
      const latest = useStudioStore.getState().activeProject
      if (latest && latest.id === targetProjectId && !isProjectRelPathReferenced(latest, old)) {
        await telaApi.removeProjectFile(targetProjectId, old).catch(() => {})
      }
    }
  }

  const handleDeleteTake = async (take: DirectorShotTake) => {
    const targetProjectId = project.id
    const targetShotId = shot.id
    const wasActiveTake = activeTake?.id === take.id
    try {
      // 先将内存中的未保存改动落盘，防止后端删除版本返回旧盘快照覆盖最新编辑
      await flushSave()
      const latest = useStudioStore.getState()
      if (latest.activeProject?.id !== targetProjectId || latest.dirty || latest.saving) {
        pushToast('error', '请先保存当前工程再删除版本。')
        return
      }
      if (queueFiles.uses(take.relPath) || useQueue.getState().rows.some(r => pending(r) &&
          r.projectId === targetProjectId && r.work?.kind === 'take' && r.work.takeId === take.id)) {
        pushToast('error', '队列仍在使用这个版本，请等任务完成或取消排队后再删除。')
        return
      }
      const updated = await telaApi.deleteShotTake(targetProjectId, targetShotId, take.id)
      const updatedShot = updated.shots.find((s) => s.id === targetShotId)
      if (!updatedShot) return
      useStudioStore.setState((state) => {
        if (!state.activeProject || state.activeProject.id !== targetProjectId) return state
        return {
          activeProject: {
            ...state.activeProject,
            updatedAt: updated.updatedAt,
            shots: state.activeProject.shots.map((s) =>
              s.id === targetShotId
                ? {
                    ...s,
                    takes: updatedShot.takes,
                    activeTakeId: updatedShot.activeTakeId,
                    ...(wasActiveTake ? { trimStartSec: 0, trimEndSec: 0 } : {})
                  }
                : s
            )
          },
          dirty: wasActiveTake ? true : state.dirty
        }
      })
      if (wasActiveTake) {
        await flushSave()
      }
      pushToast('info', '已删除该版本成片')
    } catch (err) {
      pushToast('error', String(err))
    }
  }

  const handleRelayTailFrame = async (take: DirectorShotTake) => {
    setRelaying(true)
    try {
      const isCurActive = take.id === activeTake?.id
      const bounds = isCurActive ? getShotTrimBounds(shot) : null
      const captureAt = bounds
        ? Math.max(0, bounds.trimStart + bounds.visibleDur - 0.08)
        : Math.max(0, (take.durationSec || shot.durationSec || 5) - 0.08)
      const res = await telaApi.captureVideoFrame(project.id, take.relPath, captureAt)
      const nextShot = project.shots[shotIndex + 1]
      if (nextShot) {
        updateProject(
          (p) => ({
            ...p,
            shots: p.shots.map((s) =>
              s.id === nextShot.id
                ? {
                    ...s,
                    mode: s.mode === 't2v' ? 'i2v' : s.mode,
                    startFrame: res.media
                  }
                : s
            )
          }),
          true
        )
        setActiveShotId(nextShot.id)
        pushToast('success', `已截取尾帧并设为「${nextShot.title}」首帧`)
      } else {
        const created = {
          ...createEmptyShot(project.shots.length + 1, 'i2v', ''),
          startFrame: res.media
        }
        updateProject((p) => ({ ...p, shots: [...p.shots, created] }), true)
        setActiveShotId(created.id)
        pushToast('success', `已截取尾帧并新建接力分镜「${created.title}」`)
      }
    } catch (err) {
      pushToast('error', String(err))
    } finally {
      setRelaying(false)
    }
  }

  return (
    <aside
      style={{ width }}
      className="flex h-full shrink-0 flex-col overflow-hidden bg-[var(--studio-surface)]"
    >
      {/* 顶部标题条：编号 + 分镜名称 + 右侧「生成本镜」按钮（与左侧资产栏、中间预览栏严格等高 h-12） */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--studio-border)] px-3.5">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-[var(--studio-primary)] font-mono text-xs font-bold tabular-nums text-[var(--studio-primary-ink)]">
            {String(shotIndex + 1).padStart(2, '0')}
          </span>
          <Input
            value={shot.title}
            onChange={(e) => updateActiveShot((s) => ({ ...s, title: e.target.value }))}
            aria-label="分镜名称"
            className="h-8.5 min-w-0 flex-1 border-transparent bg-transparent px-2 text-[15px] font-semibold hover:bg-[var(--studio-surface-2)] focus:border-[var(--studio-accent)] focus:bg-[var(--studio-surface)]"
          />
        </div>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              size="sm"
              variant={hasGeneratedTakes ? 'secondary' : 'default'}
              disabled={isThisShotRunning}
              onClick={handleRunThisShot}
              className="shrink-0 rounded-full px-3.5 font-semibold"
            >
              {isThisShotRunning ? (
                <>
                  <IconLoader2 className="animate-spin text-[var(--studio-accent)]" />
                  生成中
                </>
              ) : hasGeneratedTakes ? (
                <>
                  <IconRefresh />
                  重新生成
                </>
              ) : (
                <>
                  <IconSparkles />
                  生成本镜
                </>
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            {hasGeneratedTakes ? '重新生成当前分镜 (Ctrl+Enter)' : '单独生成当前分镜 (Ctrl+Enter)'}
          </TooltipContent>
        </Tooltip>
      </div>

      {/* 主可滚动区 */}
      <div className="flex-1 overflow-y-auto p-4 flex flex-col gap-4.5">
        {/* 精简 3 模式分段切换（参考工作台：首尾帧 / 全能参考 / 视频重绘） */}
        <div className="grid grid-cols-3 gap-1.5 rounded-xl bg-[var(--studio-surface-2)] p-1.5">
          {WORKFLOW_TABS.map((tab) => {
            const active = activeWorkflowTab === tab.key
            return (
              <button
                key={tab.key}
                type="button"
                title={tab.hint}
                onClick={() => switchWorkflowTab(tab.key)}
                className={cn(
                  'inline-flex items-center justify-center gap-1.5 rounded-lg py-2 px-2 text-[13.5px] font-medium transition cursor-pointer',
                  active
                    ? 'bg-[var(--studio-surface)] text-foreground shadow-xs font-semibold'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <span className={cn(active ? 'text-[var(--studio-accent)]' : 'opacity-75')}>
                  {tab.icon}
                </span>
                <span>{tab.label}</span>
              </button>
            )
          })}
        </div>

        {/* 模式 1：首 / 尾帧（可选：空=纯文生，填首帧=图生，填首尾帧=首尾帧过渡） */}
        {isKeyframeTab && (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-[13px] font-semibold text-foreground">首 / 尾帧（可选）</span>
                <Badge variant="secondary" className="text-[11px] px-2 py-0.5">
                  {keyframeModeBadge}
                </Badge>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onOpenWorkshop('startFrame')}
                  className="inline-flex items-center gap-1 rounded-full bg-blue-500/10 px-2.5 py-1 text-xs font-medium text-[var(--studio-accent)] hover:bg-blue-500/20 cursor-pointer"
                >
                  <IconSparkles className="size-3.5" />
                  AI生图
                </button>
                {canGrabPrevLastFrame && (
                  <button
                    type="button"
                    disabled={relaying}
                    onClick={() => void handleGrabPrevLastFrame()}
                    className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50 cursor-pointer"
                  >
                    <IconLink className="size-3.5" />
                    接上镜尾帧
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center gap-2">
              {(['startFrame', 'endFrame'] as const).map((field, idx) => {
                const label = field === 'startFrame' ? '首帧' : '尾帧'
                const refMedia = shot[field]
                return (
                  <React.Fragment key={field}>
                    {idx === 1 && (shot.startFrame || shot.endFrame) && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            type="button"
                            onClick={handleSwapFrames}
                            className="flex size-7 shrink-0 items-center justify-center rounded-full border border-[var(--studio-border)] bg-[var(--studio-surface-2)] text-muted-foreground hover:text-foreground cursor-pointer"
                          >
                            <IconArrowsLeftRight className="size-3.5" />
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>互换首尾帧</TooltipContent>
                      </Tooltip>
                    )}

                    <div className="group relative flex-1">
                      <button
                        type="button"
                        onClick={() => void handlePickFrame(field)}
                        className="relative flex aspect-video w-full flex-col items-center justify-center gap-1 overflow-hidden rounded-xl border border-dashed border-[var(--studio-border-strong)] bg-[var(--studio-surface-2)]/55 text-xs text-muted-foreground transition hover:border-[var(--studio-accent)] hover:text-foreground cursor-pointer"
                      >
                        {refMedia ? (
                          <StudioImage
                            src={buildThumbUrl(refMedia.relPath, null, 400)}
                            fallbackSrc={buildMediaUrl(refMedia.relPath)}
                            compact
                            loading="lazy"
                            draggable={false}
                            alt={label}
                            className="absolute inset-0 size-full object-cover"
                          />
                        ) : (
                          <>
                            <IconUpload className="size-4.5 opacity-75" />
                            <span>{label}（可选）</span>
                          </>
                        )}
                        <span className="absolute left-1.5 top-1.5 rounded bg-black/70 px-1.5 py-0.5 text-[10.5px] font-semibold text-white">
                          {label}
                        </span>
                      </button>

                      {refMedia ? (
                        <div className="absolute right-1.5 top-1.5 flex items-center gap-1 opacity-0 transition group-hover:opacity-100">
                          <button
                            type="button"
                            title={`从历史选择${label}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              setHistoryPicker({
                                target: field,
                                allowedTypes: ['image'],
                                defaultType: 'image',
                                multiple: false,
                                maxSelect: 1,
                                title: `从历史素材选择${label}`
                              })
                            }}
                            className="flex size-6 items-center justify-center rounded-full bg-black/70 text-white hover:bg-blue-600 cursor-pointer"
                          >
                            <IconHistory className="size-3.5" />
                          </button>
                          <button
                            type="button"
                            title={`清除${label}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              handleClearFrame(field)
                            }}
                            className="flex size-6 items-center justify-center rounded-full bg-black/70 text-white hover:bg-rose-600 cursor-pointer"
                          >
                            <IconX className="size-3.5" />
                          </button>
                        </div>
                      ) : (
                        <div className="absolute bottom-1.5 right-1.5 flex items-center gap-1">
                          {field === 'endFrame' && (
                            <button
                              type="button"
                              title="AI 生成尾帧图"
                              onClick={(e) => {
                                e.stopPropagation()
                                onOpenWorkshop('endFrame')
                              }}
                              className="inline-flex items-center gap-0.5 rounded-full bg-[var(--studio-surface)]/95 px-2 py-0.5 text-[10.5px] font-medium text-[var(--studio-accent)] shadow-xs transition hover:bg-blue-500/15 cursor-pointer"
                            >
                              <IconSparkles className="size-3" />
                              AI图
                            </button>
                          )}
                          <button
                            type="button"
                            title={`从历史素材选择${label}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              setHistoryPicker({
                                target: field,
                                allowedTypes: ['image'],
                                defaultType: 'image',
                                multiple: false,
                                maxSelect: 1,
                                title: `从历史素材选择${label}`
                              })
                            }}
                            className="inline-flex items-center gap-0.5 rounded-full bg-[var(--studio-surface)]/95 px-2 py-0.5 text-[10.5px] font-medium text-[var(--studio-accent)] shadow-xs transition hover:bg-blue-500/15 cursor-pointer"
                          >
                            <IconHistory className="size-3" />
                            历史选
                          </button>
                        </div>
                      )}
                    </div>
                  </React.Fragment>
                )
              })}
            </div>
          </div>
        )}

        {/* 模式 3：源视频与片段区间裁剪（视频重绘 / 无损配音） */}
        {(isVideoEditTab || shot.dubMode) && (
          <div className="flex flex-col gap-3 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-3">
            <div className="flex items-center justify-between gap-2 text-[13px]">
              <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                <IconVideo className="size-4 text-[var(--studio-accent)]" />
                源视频底片
              </span>
              {sourceClip && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={importingSource}
                    onClick={() =>
                      setHistoryPicker({
                        target: 'sourceVideo',
                        allowedTypes: ['video'],
                        defaultType: 'video',
                        multiple: false,
                        maxSelect: 1,
                        title: '从历史素材选择源视频'
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-muted-foreground transition hover:bg-[var(--studio-surface)] hover:text-[var(--studio-accent)] cursor-pointer"
                  >
                    <IconHistory className="size-3.5" />
                    历史选
                  </button>
                  <button
                    type="button"
                    disabled={importingSource}
                    onClick={() => void handleImportSourceVideo()}
                    className="inline-flex items-center gap-1 rounded-md bg-blue-500/12 px-2 py-0.5 text-xs font-medium text-[var(--studio-accent)] transition hover:bg-blue-500/20 cursor-pointer"
                  >
                    <IconUpload className="size-3.5" />
                    {importingSource ? '载入中…' : '更换'}
                  </button>
                  <button
                    type="button"
                    title="移除源视频"
                    onClick={() => void handleClearSourceVideo()}
                    className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition hover:bg-rose-500/12 hover:text-rose-500 cursor-pointer"
                  >
                    <IconX className="size-3.5" />
                  </button>
                </div>
              )}
            </div>

            {sourceClip ? (
              <>
                <div className="group relative flex items-center gap-3 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface)] p-2">
                  <button
                    type="button"
                    title="点击预览源视频"
                    onClick={() =>
                      openMediaLightbox(
                        [
                          {
                            id: sourceClip.id,
                            url: buildMediaUrl(sourceClip.relPath),
                            kind: 'video',
                            title: sourceClip.originalName || '源视频',
                            badge: `${sourceClip.width}×${sourceClip.height} · ${sourceClip.durationSec.toFixed(1)}s`
                          }
                        ],
                        0
                      )
                    }
                    className="relative aspect-video w-24 shrink-0 overflow-hidden rounded-lg border border-[var(--studio-border)] bg-black cursor-pointer"
                  >
                    <video
                      src={buildMediaUrl(sourceClip.relPath)}
                      muted
                      playsInline
                      preload="metadata"
                      className="size-full object-cover"
                    />
                    <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white opacity-0 transition group-hover:opacity-100">
                      <IconEye className="size-4.5" />
                    </span>
                  </button>

                  <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                    <div className="truncate text-[13px] font-semibold text-foreground" title={sourceClip.originalName || sourceClip.relPath}>
                      {sourceClip.originalName || sourceClip.relPath.split('/').pop() || '源视频'}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                      <span className="rounded bg-[var(--studio-surface-2)] px-1.5 py-0.5 tabular-nums">
                        {sourceClip.width}×{sourceClip.height}
                      </span>
                      <span className="rounded bg-[var(--studio-surface-2)] px-1.5 py-0.5 tabular-nums">
                        {sourceClip.durationSec.toFixed(1)}s
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 pt-0.5">
                      <button
                        type="button"
                        disabled={detectingScenes}
                        onClick={() => void handleAutoDetectScenes()}
                        className="inline-flex items-center gap-1 rounded-md border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/70 px-2 py-0.5 text-[11.5px] font-medium text-foreground transition hover:border-[var(--studio-accent)]/60 hover:text-[var(--studio-accent)] disabled:opacity-50 cursor-pointer"
                      >
                        <IconWand className={cn('size-3', detectingScenes && 'animate-spin')} />
                        {detectingScenes ? '拆镜中…' : '智能拆镜'}
                      </button>
                      {(shot.sourceStartSec != null || shot.sourceEndSec != null) && (
                        <button
                          type="button"
                          onClick={() =>
                            updateActiveShot((s) => ({ ...s, sourceStartSec: null, sourceEndSec: null }))
                          }
                          className="rounded-md px-1.5 py-0.5 text-[11.5px] font-medium text-muted-foreground hover:bg-[var(--studio-surface-2)] hover:text-foreground cursor-pointer"
                        >
                          恢复全段
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* 可视化截取区间条 + 精准起止时间输入 */}
                {(() => {
                  const total = Math.max(0.1, sourceClip.durationSec)
                  const st = Math.max(0, Math.min(total, shot.sourceStartSec ?? 0))
                  const ed = Math.max(st, Math.min(total, shot.sourceEndSec ?? total))
                  const leftPct = (st / total) * 100
                  const widthPct = Math.max(2, ((ed - st) / total) * 100)
                  return (
                    <div className="flex flex-col gap-2">
                      <div className="flex items-center justify-between text-[11.5px] text-muted-foreground">
                        <span className="inline-flex items-center gap-1">
                          <IconScissors className="size-3.5 text-[var(--studio-accent)]" />
                          重绘截取区间
                        </span>
                        <span className="font-mono tabular-nums text-foreground">
                          {st.toFixed(1)}s – {ed.toFixed(1)}s（{(ed - st).toFixed(1)}s）
                        </span>
                      </div>
                      <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-[var(--studio-surface)]">
                        <div
                          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                          className="absolute inset-y-0 rounded-full bg-[var(--studio-accent)]"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="flex items-center justify-between gap-2 rounded-lg border border-[var(--studio-border)] bg-[var(--studio-surface)] px-2.5 py-1">
                          <span className="text-xs text-muted-foreground shrink-0">起点</span>
                          <Input
                            type="number"
                            step={0.1}
                            min={0}
                            max={Math.max(0, sourceClip.durationSec - 0.3)}
                            value={shot.sourceStartSec ?? 0}
                            onChange={(e) => {
                              const maxStart = Math.max(0, sourceClip.durationSec - 0.3)
                              const v = Math.max(0, Math.min(maxStart, Number(e.target.value) || 0))
                              const nextStart = Number(v.toFixed(2))
                              updateActiveShot((s) => {
                                const curEnd = s.sourceEndSec ?? Number(sourceClip.durationSec.toFixed(2))
                                const nextEnd =
                                  curEnd < nextStart + 0.3
                                    ? Number(Math.min(sourceClip.durationSec, nextStart + 0.3).toFixed(2))
                                    : curEnd
                                return {
                                  ...s,
                                  sourceStartSec: nextStart,
                                  sourceEndSec: nextEnd
                                }
                              })
                            }}
                            className="h-6.5 border-0 bg-transparent p-0 text-right font-mono text-xs tabular-nums focus-visible:ring-0"
                          />
                          <span className="text-[11px] text-muted-foreground">s</span>
                        </label>
                        <label className="flex items-center justify-between gap-2 rounded-lg border border-[var(--studio-border)] bg-[var(--studio-surface)] px-2.5 py-1">
                          <span className="text-xs text-muted-foreground shrink-0">终点</span>
                          <Input
                            type="number"
                            step={0.1}
                            min={0.3}
                            max={sourceClip.durationSec}
                            value={shot.sourceEndSec ?? Number(sourceClip.durationSec.toFixed(2))}
                            onChange={(e) => {
                              const s0 = shot.sourceStartSec ?? 0
                              const v = Math.max(
                                s0 + 0.3,
                                Math.min(
                                  sourceClip.durationSec,
                                  Number(e.target.value) || sourceClip.durationSec
                                )
                              )
                              updateActiveShot((s) => ({
                                ...s,
                                sourceStartSec: s.sourceStartSec ?? 0,
                                sourceEndSec: Number(v.toFixed(2))
                              }))
                            }}
                            className="h-6.5 border-0 bg-transparent p-0 text-right font-mono text-xs tabular-nums focus-visible:ring-0"
                          />
                          <span className="text-[11px] text-muted-foreground">s</span>
                        </label>
                      </div>
                    </div>
                  )
                })()}
              </>
            ) : (
              <div className="flex flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-[var(--studio-border-strong)] bg-[var(--studio-surface)]/55 px-3 py-4 text-center">
                <div className="flex size-9 items-center justify-center rounded-xl bg-blue-500/12 text-[var(--studio-accent)]">
                  <IconVideo className="size-5" />
                </div>
                <div className="text-xs text-muted-foreground">上传或选择源视频作为重绘底片</div>
                <div className="flex items-center gap-2">
                  <Button
                    size="xs"
                    disabled={importingSource}
                    onClick={() => void handleImportSourceVideo()}
                    className="rounded-full px-3"
                  >
                    <IconUpload className="size-3.5" />
                    {importingSource ? '载入中…' : '上传视频'}
                  </Button>
                  <Button
                    variant="secondary"
                    size="xs"
                    disabled={importingSource}
                    onClick={() =>
                      setHistoryPicker({
                        target: 'sourceVideo',
                        allowedTypes: ['video'],
                        defaultType: 'video',
                        multiple: false,
                        maxSelect: 1,
                        title: '从历史素材选择源视频'
                      })
                    }
                    className="rounded-full px-3"
                  >
                    <IconHistory className="size-3.5" />
                    历史素材
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* 模式 2 & 3：共享「全能参考 / 视频重绘」参考素材区（与 pixlab-web-ui 样式及占位完全统一） */}
        {!isKeyframeTab && (
          <ShotReferenceSection
            title="参考素材"
            usage={refUsage}
            images={sharedRefImages}
            audios={sharedRefAudios}
            videos={sharedRefVideos}
            allowVideoRef={!isVideoEditTab}
            showEmptyPlaceholder={activeWorkflowTab === 'ref'}
            onAddKind={(kind) => void handleAddLocalRef(kind)}
            onPickHistory={(kind) =>
              setHistoryPicker({
                target: 'omni',
                allowedTypes: isVideoEditTab ? ['image', 'audio'] : ['image', 'video', 'audio'],
                defaultType: kind,
                multiple: true,
                maxSelect: 16,
                title: '从历史素材选择本镜参考'
              })
            }
            onRemoveKind={(kind, assetId) => {
              const list =
                kind === 'image'
                  ? shot.refs
                  : kind === 'video'
                    ? shot.refVideos
                    : shot.refAudios
              const target = list.find((a) => a.id === assetId)
              if (target) void handleRemoveLocalRef(kind, assetId, target.relPath)
            }}
            onInsertMention={(tag) => requestInsertMention(tag)}
          />
        )}

        {/* 提示词与 @ 芯片编辑器 */}
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-foreground">
              <IconFileDescription className="size-4 text-[var(--studio-accent)]" />
              画面与动作描述
            </span>
            <PromptOptimizeButton
              key={shot.id}
              value={shot.prompt}
              kind="video"
              video={{
                durationSec: shot.durationSec,
                fps: project.canvas.fps,
                first: isKeyframeTab ? shot.startFrame?.relPath : undefined,
                last: isKeyframeTab ? shot.endFrame?.relPath : undefined,
                refs: isKeyframeTab ? [] : videoRefs,
                common: project.shared.commonEnabled ? project.shared.commonPrompt : '',
                muted: (shot.audioOverride ? shot.audioMode : project.canvas.audioMode) === 'mute',
                mv: project.syncToAudio
              }}
              onChange={(next) => {
                // Keyframes use their own media slots. Rebuild the alignment line at render time.
                const body = isKeyframeTab
                  ? next.replace(/^(?:For the target video, at 0\.00 seconds|How the reference pictures align)[^\n]*\n\n(?=integrated_multimodal_description:)/, '')
                  : next
                handlePromptChange(body)
              }}
            />
          </div>

          {mvLead && (
            <p className="text-xs leading-relaxed text-muted-foreground">
              {shot.prompt.includes(officialTagForAsset('image', mvLead.slotIndex + 1))
                ? '本镜已引用 MV 主体。换图后请重新优化，核对发型与服装。'
                : '本镜未单独引用 MV 主体。点「AI 优化」读图并补上引用。'}
            </p>
          )}
          <DirectorMentionEditor
            key={shot.id}
            value={shot.prompt}
            onChange={handlePromptChange}
            mentions={mentionCatalog}
            resizable
            defaultHeight={136}
            minHeight={96}
            maxHeight={420}
            emptyMentionsText="左侧素材库为空，请先导入图片、视频或音色"
            canInsertMention={(tag, pendingTags, replacedTags) =>
              checkCanInsertMentionForShot(project, shot, tag, pendingTags, replacedTags)
            }
            onBlocked={(reason) => pushToast('error', reason)}
            externalInsert={pendingMentionInsert}
            onExternalInsertHandled={() => useStudioStore.setState({ pendingMentionInsert: null })}
          />
        </div>

        {/* 镜头时长卡片 */}
        <div className="flex flex-col gap-3 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/45 p-3.5">
          <div className="flex items-center justify-between text-sm">
            <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
              <IconClock className="size-4 text-[var(--studio-accent)]" />
              镜头时长
              {shot.durationSec > AUTO_WINDOW_THRESHOLD_SEC && (
                <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-medium">
                  长镜滑窗
                </Badge>
              )}
            </span>
            <span className="font-mono text-xs tabular-nums text-muted-foreground">
              {shot.durationSec.toFixed(1)}s ({alignedFrames}帧 · 约{alignedSeconds}s)
            </span>
          </div>
          <Slider
            min={1}
            max={MAX_SHOT_DURATION_SEC}
            step={0.5}
            value={[Math.min(MAX_SHOT_DURATION_SEC, shot.durationSec)]}
            onValueChange={([v]) => updateActiveShot((s) => ({ ...s, durationSec: v }))}
          />
          <div className="grid grid-cols-5 gap-1.5">
            {[5, 10, 15, 20, 30].map((sec) => (
              <button
                key={sec}
                type="button"
                onClick={() => updateActiveShot((s) => ({ ...s, durationSec: sec }))}
                className={cn(
                  'rounded-lg py-1.5 text-[13px] font-medium tabular-nums transition cursor-pointer',
                  Math.abs(shot.durationSec - sec) < 0.25
                    ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]'
                    : 'bg-[var(--studio-surface)] text-muted-foreground hover:text-foreground'
                )}
              >
                {sec}秒
              </button>
            ))}
          </div>
        </div>

        {/* 折叠「更多本镜选项」 */}
        <div className="border-t border-[var(--studio-border)] pt-2.5">
          <button
            type="button"
            onClick={() => setShowMoreOptions((o) => !o)}
            className="flex w-full items-center justify-between py-1.5 text-[13.5px] font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5 truncate">
              <IconAdjustmentsHorizontal className="size-4 shrink-0" />
              更多本镜选项
              {customMoreSummary && (
                <span className="ml-1 font-normal text-[var(--studio-accent)]">
                  ({customMoreSummary})
                </span>
              )}
            </span>
            <IconChevronDown
              className={cn('size-4.5 shrink-0 transition-transform', showMoreOptions && 'rotate-180')}
            />
          </button>

          {!showMoreOptions && shot.facefix && faceFixIssue && (
            <button type="button" onClick={() => setShowMoreOptions(true)}
              className="w-full rounded-lg bg-amber-500/10 p-2 text-left text-xs leading-5 text-amber-800 dark:text-amber-200">
              人脸精修未就绪。{faceFixIssue} 点击展开设置。
            </button>
          )}
          {showMoreOptions && (
            <div className="mt-3 flex flex-col gap-3 text-sm">
              {/* 本镜随机种子（留空则跟随全局设置，默认始终随机） */}
              <div className="flex flex-col gap-2 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-3">
                <div className="flex items-center justify-between text-[13px]">
                  <span className="font-medium text-foreground">随机种子</span>
                  {shot.seed != null && shot.seed >= 0 ? (
                    <button
                      type="button"
                      onClick={() => updateActiveShot((s) => ({ ...s, seed: null }))}
                      className="text-xs font-medium text-[var(--studio-accent)] hover:underline cursor-pointer"
                    >
                      清空（恢复随机）
                    </button>
                  ) : (
                    <span className="text-[11px] text-muted-foreground">留空始终随机</span>
                  )}
                </div>
                <Input
                  type="number"
                  min={0}
                  value={shot.seed != null && shot.seed >= 0 ? String(shot.seed) : ''}
                  placeholder={
                    !project.pipeline.autoRandomSeed && project.pipeline.seed >= 0
                      ? `留空跟随全局种子 (${project.pipeline.seed})`
                      : '选填，留空则每次始终随机'
                  }
                  onChange={(e) => {
                    const raw = e.target.value.trim()
                    if (!raw) {
                      updateActiveShot((s) => ({ ...s, seed: null }))
                      return
                    }
                    const n = Math.floor(Number(raw))
                    if (Number.isFinite(n) && n >= 0) {
                      updateActiveShot((s) => ({ ...s, seed: n }))
                    }
                  }}
                  className="h-8.5 bg-[var(--studio-surface)] tabular-nums"
                />
              </div>

              {/* 本镜生成声音（仅视频重绘模式展示「保留源片原声」） */}
              <div className="flex flex-col gap-2 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-3">
                <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-foreground">
                  <IconVolume className="size-4 text-[var(--studio-accent)]" />
                  本镜生成声音
                </span>
                {(() => {
                  const showSourceOption =
                    isVideoEditTab || (shot.audioOverride && shot.audioMode === 'source')
                  const opts: Array<{ v: 'follow' | DirectorAudioMode; l: string }> = showSourceOption
                    ? [
                        { v: 'follow', l: '跟随工程' },
                        { v: 'source', l: '保留原声' },
                        { v: 'generate', l: 'AI 重配' },
                        { v: 'mute', l: '静音' }
                      ]
                    : [
                        { v: 'follow', l: '跟随工程' },
                        { v: 'generate', l: 'AI 配音' },
                        { v: 'mute', l: '静音' }
                      ]
                  return (
                    <div
                      className={cn(
                        'grid gap-1 rounded-lg bg-[var(--studio-surface)] p-1 text-xs font-medium border border-[var(--studio-border)]/70',
                        showSourceOption ? 'grid-cols-4' : 'grid-cols-3'
                      )}
                    >
                      {opts.map((opt) => {
                        const active =
                          opt.v === 'follow'
                            ? !shot.audioOverride
                            : shot.audioOverride && shot.audioMode === opt.v
                        return (
                          <button
                            key={opt.v}
                            type="button"
                            onClick={() =>
                              updateActiveShot((s) =>
                                opt.v === 'follow'
                                  ? { ...s, audioOverride: false }
                                  : { ...s, audioOverride: true, audioMode: opt.v as DirectorAudioMode }
                              )
                            }
                            className={cn(
                              'rounded-md py-1.5 transition cursor-pointer',
                              active
                                ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)] shadow-xs'
                                : 'text-muted-foreground hover:text-foreground'
                            )}
                          >
                            {opt.l}
                          </button>
                        )
                      })}
                    </div>
                  )
                })()}
              </div>

              {/* 承接上一镜续拍 */}
              {shotIndex > 0 && (
                <div className="flex flex-col gap-3 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-[13px] font-medium text-foreground">承接上一镜续拍</div>
                      <div className="mt-0.5 text-[11.5px] text-muted-foreground">
                        {hasPrevTake ? '基于上镜尾部自然衔接续写' : '需先生成上一镜成片'}
                      </div>
                    </div>
                    <Switch
                      checked={shot.continuityFromPrev}
                      onCheckedChange={(checked) =>
                        updateActiveShot((s) => ({ ...s, continuityFromPrev: checked }))
                      }
                    />
                  </div>
                  {shot.continuityFromPrev && (
                    <div className="flex flex-col gap-2.5 border-t border-[var(--studio-border)] pt-2.5">
                      <div className="flex flex-col gap-1">
                        <div className="flex justify-between text-xs text-muted-foreground">
                          <span>衔接重叠帧</span>
                          <span className="font-mono tabular-nums text-foreground">
                            {shot.continuityOverlap} 帧
                          </span>
                        </div>
                        <Slider
                          min={5}
                          max={56}
                          step={17}
                          value={[
                            [5, 22, 39, 56].reduce((best, c) =>
                              Math.abs(c - (shot.continuityOverlap || 22)) <
                              Math.abs(best - (shot.continuityOverlap || 22))
                                ? c
                                : best
                            )
                          ]}
                          onValueChange={([v]) => updateActiveShot((s) => ({ ...s, continuityOverlap: v }))}
                        />
                      </div>
                      <div className="flex flex-col gap-1">
                        <div className="flex justify-between text-xs text-muted-foreground">
                          <span>衔接柔化重绘幅度</span>
                          <span className="font-mono tabular-nums text-foreground">
                            {shot.continuityRedraw.toFixed(2)}
                          </span>
                        </div>
                        <Slider
                          min={0}
                          max={0.4}
                          step={0.02}
                          value={[shot.continuityRedraw]}
                          onValueChange={([v]) => updateActiveShot((s) => ({ ...s, continuityRedraw: v }))}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* 视频重绘专属选项与关键帧换装定锚 */}
              {isVideoEditTab && (
                <div className="flex flex-col gap-3 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-3">
                  {shot.facefix && (
                    <p className="text-xs leading-5 text-muted-foreground">
                      要使用仅配音或换装重制，请先关闭下方的「人脸精修增强」。
                    </p>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium text-foreground">保留原画面，仅生成配音</span>
                    <Switch
                      disabled={shot.facefix && !shot.dubMode}
                      checked={shot.dubMode}
                      onCheckedChange={(checked) =>
                        updateActiveShot((s) => ({
                          ...s,
                          dubMode: checked,
                          remakeEnabled: checked ? false : s.remakeEnabled
                        }))
                      }
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t border-[var(--studio-border)]/70 pt-2.5">
                    <span className="text-[13px] font-medium text-foreground">人物换装 / 视频编辑重制</span>
                    <Switch
                      disabled={shot.facefix && !shot.remakeEnabled}
                      checked={shot.remakeEnabled}
                      onCheckedChange={(checked) =>
                        updateActiveShot((s) => ({
                          ...s,
                          remakeEnabled: checked,
                          dubMode: checked ? false : s.dubMode,
                          remakeMode: s.remakeMode || 'swap'
                        }))
                      }
                    />
                  </div>

                  {shot.remakeEnabled && (
                    <div className="flex flex-col gap-2.5 border-t border-[var(--studio-border)] pt-2.5">
                      <div className="grid grid-cols-2 gap-1 rounded-lg border border-[var(--studio-border)]/70 bg-[var(--studio-surface)] p-1 text-xs font-medium">
                        {(
                          [
                            { key: 'swap' as const, label: '人物替换 (Swap)' },
                            { key: 'edit' as const, label: '视频编辑 (Edit)' }
                          ] as const
                        ).map((opt) => {
                          const active = (shot.remakeMode || 'swap') === opt.key
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              onClick={() => updateActiveShot((s) => ({ ...s, remakeMode: opt.key }))}
                              className={cn(
                                'rounded-md py-1.5 transition cursor-pointer',
                                active
                                  ? 'bg-[var(--studio-primary)] text-[var(--studio-primary-ink)] shadow-xs'
                                  : 'text-muted-foreground hover:text-foreground'
                              )}
                            >
                              {opt.label}
                            </button>
                          )
                        })}
                      </div>

                      <div className="flex items-center justify-between text-xs">
                        <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                          <IconPin className="size-3.5 text-[var(--studio-accent)]" />
                          关键帧定锚 ({shot.remakePins.length})
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setHistoryPicker({
                                target: 'remakePin',
                                allowedTypes: ['image'],
                                defaultType: 'image',
                                multiple: false,
                                maxSelect: 1,
                                title: '从历史素材选择定锚图'
                              })
                            }
                            className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-muted-foreground transition hover:bg-[var(--studio-surface)] hover:text-[var(--studio-accent)] cursor-pointer"
                          >
                            <IconHistory className="size-3.5" />
                            历史选
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleAddRemakePin()}
                            className="inline-flex items-center gap-1 rounded-md bg-blue-500/12 px-2 py-0.5 font-medium text-[var(--studio-accent)] transition hover:bg-blue-500/20 cursor-pointer"
                          >
                            <IconPlus className="size-3.5" />
                            定锚图
                          </button>
                        </div>
                      </div>
                      {shot.remakePins.map((pin) => (
                        <div
                          key={pin.id}
                          className="group flex items-center gap-2.5 rounded-lg border border-[var(--studio-border)] bg-[var(--studio-surface)] p-1.5"
                        >
                          <button
                            type="button"
                            title="点击放大查看定锚图"
                            onClick={() =>
                              openMediaLightbox(
                                [
                                  {
                                    id: pin.id,
                                    url: buildMediaUrl(pin.relPath),
                                    kind: 'image',
                                    title: `第 ${pin.frame} 帧定锚图`
                                  }
                                ],
                                0
                              )
                            }
                            className="relative size-11 shrink-0 overflow-hidden rounded-md border border-[var(--studio-border)] bg-[var(--studio-surface-2)] cursor-zoom-in"
                          >
                            <StudioImage
                              src={buildThumbUrl(pin.relPath, null, 160)}
                              fallbackSrc={buildMediaUrl(pin.relPath)}
                              compact
                              loading="lazy"
                              draggable={false}
                              alt=""
                              className="size-full object-cover"
                            />
                          </button>
                          <div className="flex flex-1 items-center gap-1.5 text-xs">
                            <span className="shrink-0 text-muted-foreground">第</span>
                            <Input
                              type="number"
                              min={0}
                              max={736}
                              value={pin.frame}
                              onChange={(e) =>
                                updateActiveShot((s) => ({
                                  ...s,
                                  remakePins: s.remakePins.map((p) =>
                                    p.id === pin.id
                                      ? {
                                          ...p,
                                          frame: Math.max(0, Math.min(736, Math.round(Number(e.target.value) || 0)))
                                        }
                                      : p
                                  )
                                }))
                              }
                              className="h-7.5 w-18 text-center font-mono tabular-nums"
                            />
                            <span className="shrink-0 text-muted-foreground">帧</span>
                          </div>
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => void handleRemoveRemakePin(pin.id, pin.relPath)}
                          >
                            <IconTrash className="text-muted-foreground hover:text-rose-500" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* 局部重绘蒙版与人脸精修（支持预览缩略图 + 直接重新编辑回显） */}
              <div
                className={cn(
                  'flex flex-col gap-2.5 rounded-xl border p-3',
                  shot.maskRelPath
                    ? 'border-rose-500/35 bg-rose-500/8'
                    : 'border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40'
                )}
              >
                <div className="flex items-center justify-between gap-2 text-[13px]">
                  <span
                    className={cn(
                      'inline-flex items-center gap-1.5 font-medium',
                      shot.maskRelPath ? 'text-rose-600 dark:text-rose-300' : 'text-foreground'
                    )}
                  >
                    <IconBrush className="size-4" />
                    局部重绘蒙版
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleOpenMaskFromInspector()}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium transition cursor-pointer',
                        shot.maskRelPath
                          ? 'bg-rose-500/15 text-rose-600 hover:bg-rose-500/25 dark:text-rose-200'
                          : 'bg-blue-500/12 text-[var(--studio-accent)] hover:bg-blue-500/20'
                      )}
                    >
                      <IconBrush className="size-3" />
                      {shot.maskRelPath ? '编辑蒙版' : '绘制蒙版'}
                    </button>
                    {shot.maskRelPath && (
                      <button
                        type="button"
                        title="清除蒙版"
                        onClick={() => void handleClearMask()}
                        className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition hover:bg-rose-500/15 hover:text-rose-500 cursor-pointer"
                      >
                        <IconX className="size-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                {shot.maskRelPath && (
                  <>
                    <div className="flex items-center gap-3 rounded-lg border border-rose-500/25 bg-[var(--studio-surface)] p-2">
                      <button
                        type="button"
                        title="点击放大查看黑白蒙版"
                        onClick={() =>
                          openMediaLightbox(
                            [
                              {
                                id: `mask_${shot.id}`,
                                url: buildMediaUrl(shot.maskRelPath!),
                                kind: 'image',
                                title: `${shot.title} · 局部重绘蒙版`,
                                badge: `羽化 ${shot.maskFeather} · 外扩 ${shot.maskGrow} · 幅度 ${shot.maskDenoise.toFixed(2)}`
                              }
                            ],
                            0
                          )
                        }
                        className="group relative aspect-video w-20 shrink-0 overflow-hidden rounded-md border border-[var(--studio-border)] bg-black cursor-zoom-in"
                      >
                        <StudioImage
                          src={buildMediaUrl(shot.maskRelPath)}
                          compact
                          draggable={false}
                          alt="局部蒙版"
                          className="size-full object-contain"
                        />
                        <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white opacity-0 transition group-hover:opacity-100">
                          <IconEye className="size-4" />
                        </span>
                      </button>
                      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                        <span className="rounded bg-[var(--studio-surface-2)] px-1.5 py-0.5 tabular-nums">
                          羽化 {shot.maskFeather}
                        </span>
                        <span className="rounded bg-[var(--studio-surface-2)] px-1.5 py-0.5 tabular-nums">
                          外扩 {shot.maskGrow}
                        </span>
                        <span className="rounded bg-[var(--studio-surface-2)] px-1.5 py-0.5 tabular-nums">
                          幅度 {shot.maskDenoise.toFixed(2)}
                        </span>
                      </div>
                    </div>

                  </>
                )}
                <div className="flex items-center justify-between gap-2 pt-0.5 text-[13px]">
                  <span className="font-medium text-foreground">人脸精修增强 · FaceFix</span>
                  <Switch aria-label="人脸精修增强 FaceFix" aria-describedby="facefix-help"
                    disabled={Boolean(faceFixIssue) && !shot.facefix}
                    checked={shot.facefix}
                    onCheckedChange={(checked) => updateActiveShot((s) => ({ ...s, facefix: checked }))}
                  />
                </div>
                <p id="facefix-help" role={shot.facefix && faceFixIssue ? 'alert' : undefined}
                  className={cn('text-xs leading-5', shot.facefix && faceFixIssue
                    ? 'text-amber-800 dark:text-amber-200' : 'text-muted-foreground')}>
                  {faceFixIssue
                    ? (shot.facefix ? '暂不能提交。可关闭人脸精修，或按以下提示处理。' : '') + faceFixIssue
                    : '将在' + maskCanvas + '上精修蒙版内的人脸，更换底图后请重新检查蒙版。'}
                </p>
              </div>

              {/* ControlNet-Union v2 结构控制（深度 / 线稿 / 姿态图或视频，≤15s INT8/BF16） */}
              {doctor?.inventory.hasControlnet && (
                <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-3">
                  <div className="flex items-center justify-between gap-2 text-[13px]">
                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                      <IconSparkles className="size-4 text-[var(--studio-accent)]" />
                      结构控制 (ControlNet)
                    </span>
                    {shot.controlRelPath && (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            setHistoryPicker({
                              target: 'control',
                              allowedTypes: ['image', 'video'],
                              defaultType: 'all',
                              multiple: false,
                              maxSelect: 1,
                              title: '从历史素材更换结构控制参考'
                            })
                          }
                          className="rounded-md px-1.5 py-0.5 text-xs font-medium text-muted-foreground transition hover:bg-[var(--studio-surface)] hover:text-[var(--studio-accent)] cursor-pointer"
                        >
                          历史换
                        </button>
                        <button
                          type="button"
                          title="清除结构控制参考"
                          onClick={() => void handleClearControl()}
                          className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition hover:bg-rose-500/12 hover:text-rose-500 cursor-pointer"
                        >
                          <IconX className="size-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  {shot.controlRelPath ? (
                    (() => {
                      const isCtrlVideo = /\.(mp4|mov|webm|mkv|avi)$/i.test(shot.controlRelPath)
                      const ctrlUrl = buildMediaUrl(shot.controlRelPath)
                      const ctrlName = shot.controlRelPath.split('/').pop() || '控制素材'
                      const cStart = shot.controlStart ?? 0
                      const cEnd = shot.controlEnd ?? 1
                      return (
                        <>
                          <div className="group flex items-center gap-3 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface)] p-2">
                            <button
                              type="button"
                              title="点击放大预览控制素材"
                              onClick={() =>
                                openMediaLightbox(
                                  [
                                    {
                                      id: `ctrl_${shot.id}`,
                                      url: ctrlUrl,
                                      kind: isCtrlVideo ? 'video' : 'image',
                                      title: ctrlName,
                                      badge: isCtrlVideo ? 'ControlNet 视频' : 'ControlNet 图片'
                                    }
                                  ],
                                  0
                                )
                              }
                              className="relative aspect-video w-22 shrink-0 overflow-hidden rounded-lg border border-[var(--studio-border)] bg-black cursor-pointer"
                            >
                              {isCtrlVideo ? (
                                <video
                                  src={ctrlUrl}
                                  muted
                                  playsInline
                                  preload="metadata"
                                  className="size-full object-cover"
                                />
                              ) : (
                                <StudioImage
                                  src={buildThumbUrl(shot.controlRelPath, null, 240)}
                                  fallbackSrc={ctrlUrl}
                                  compact
                                  draggable={false}
                                  alt={ctrlName}
                                  className="size-full object-cover"
                                />
                              )}
                              <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white opacity-0 transition group-hover:opacity-100">
                                <IconEye className="size-4" />
                              </span>
                            </button>

                            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                              <div className="flex items-center gap-1.5">
                                <Badge variant="secondary" className="px-1.5 py-0 text-[10.5px]">
                                  {isCtrlVideo ? '控制视频' : '控制图'}
                                </Badge>
                                <span className="truncate text-xs font-medium text-foreground" title={ctrlName}>
                                  {ctrlName}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const files = await telaApi.pickMediaFiles('image', false)
                                    if (!files[0]) return
                                    try {
                                      const res = await telaApi.importProjectMedia(project.id, files[0], 'image')
                                      updateActiveShot((s) => ({
                                        ...s,
                                        controlRelPath: res.media.relPath,
                                        controlStrength: s.controlStrength ?? 0.85
                                      }))
                                    } catch (err) {
                                      pushToast('error', String(err))
                                    }
                                  }}
                                  className="rounded-md border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/70 px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition hover:text-foreground cursor-pointer"
                                >
                                  换图
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    const files = await telaApi.pickMediaFiles('video', false)
                                    if (!files[0]) return
                                    try {
                                      const res = await telaApi.importProjectMedia(project.id, files[0], 'video')
                                      updateActiveShot((s) => ({
                                        ...s,
                                        controlRelPath: res.media.relPath,
                                        controlStrength: s.controlStrength ?? 0.85
                                      }))
                                    } catch (err) {
                                      pushToast('error', String(err))
                                    }
                                  }}
                                  className="rounded-md border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/70 px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition hover:text-foreground cursor-pointer"
                                >
                                  换视频
                                </button>
                              </div>
                            </div>
                          </div>

                          <div className="flex flex-col gap-1">
                            <div className="flex justify-between text-xs text-muted-foreground">
                              <span>控制强度</span>
                              <span className="font-mono font-semibold tabular-nums text-foreground">
                                {(shot.controlStrength ?? 0.85).toFixed(2)}
                              </span>
                            </div>
                            <Slider
                              min={0.1}
                              max={1.5}
                              step={0.05}
                              value={[shot.controlStrength ?? 0.85]}
                              onValueChange={([v]) => updateActiveShot((s) => ({ ...s, controlStrength: v }))}
                            />
                          </div>

                          <div className="flex flex-col gap-1.5 pt-0.5">
                            <div className="flex items-center justify-between text-[11.5px] text-muted-foreground">
                              <span>生效区间</span>
                              <span className="font-mono tabular-nums text-foreground">
                                {Math.round(cStart * 100)}% – {Math.round(cEnd * 100)}%
                              </span>
                            </div>
                            <div className="relative h-1.5 w-full overflow-hidden rounded-full bg-[var(--studio-surface)]">
                              <div
                                style={{
                                  left: `${cStart * 100}%`,
                                  width: `${Math.max(4, (cEnd - cStart) * 100)}%`
                                }}
                                className="absolute inset-y-0 rounded-full bg-[var(--studio-accent)]"
                              />
                            </div>
                            <div className="grid grid-cols-2 gap-2.5 pt-0.5">
                              <div className="flex flex-col gap-1">
                                <div className="flex justify-between text-[11px] text-muted-foreground">
                                  <span>起点</span>
                                  <span className="font-mono tabular-nums text-foreground">
                                    {cStart.toFixed(2)}
                                  </span>
                                </div>
                                <Slider
                                  min={0}
                                  max={0.95}
                                  step={0.05}
                                  value={[cStart]}
                                  onValueChange={([v]) =>
                                    updateActiveShot((s) => ({
                                      ...s,
                                      controlStart: v,
                                      controlEnd: Math.max(v, s.controlEnd ?? 1)
                                    }))
                                  }
                                />
                              </div>
                              <div className="flex flex-col gap-1">
                                <div className="flex justify-between text-[11px] text-muted-foreground">
                                  <span>终点</span>
                                  <span className="font-mono tabular-nums text-foreground">
                                    {cEnd.toFixed(2)}
                                  </span>
                                </div>
                                <Slider
                                  min={0.05}
                                  max={1}
                                  step={0.05}
                                  value={[cEnd]}
                                  onValueChange={([v]) =>
                                    updateActiveShot((s) => ({
                                      ...s,
                                      controlEnd: Math.max(s.controlStart ?? 0, v)
                                    }))
                                  }
                                />
                              </div>
                            </div>
                          </div>
                        </>
                      )
                    })()
                  ) : (
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        onClick={async () => {
                          const files = await telaApi.pickMediaFiles('image', false)
                          if (!files[0]) return
                          try {
                            const res = await telaApi.importProjectMedia(project.id, files[0], 'image')
                            updateActiveShot((s) => ({
                              ...s,
                              controlRelPath: res.media.relPath,
                              controlStrength: s.controlStrength ?? 0.85
                            }))
                          } catch (err) {
                            pushToast('error', String(err))
                          }
                        }}
                        className="flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-[var(--studio-border-strong)] bg-[var(--studio-surface)]/60 py-2.5 text-xs font-medium text-muted-foreground transition hover:border-[var(--studio-accent)] hover:text-[var(--studio-accent)] cursor-pointer"
                      >
                        <IconPhoto className="size-4" />
                        <span>控制图</span>
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          const files = await telaApi.pickMediaFiles('video', false)
                          if (!files[0]) return
                          try {
                            const res = await telaApi.importProjectMedia(project.id, files[0], 'video')
                            updateActiveShot((s) => ({
                              ...s,
                              controlRelPath: res.media.relPath,
                              controlStrength: s.controlStrength ?? 0.85
                            }))
                          } catch (err) {
                            pushToast('error', String(err))
                          }
                        }}
                        className="flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-[var(--studio-border-strong)] bg-[var(--studio-surface)]/60 py-2.5 text-xs font-medium text-muted-foreground transition hover:border-[var(--studio-accent)] hover:text-[var(--studio-accent)] cursor-pointer"
                      >
                        <IconVideo className="size-4" />
                        <span>控制视频</span>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setHistoryPicker({
                            target: 'control',
                            allowedTypes: ['image', 'video'],
                            defaultType: 'all',
                            multiple: false,
                            maxSelect: 1,
                            title: '从历史素材选择结构控制参考'
                          })
                        }
                        className="flex flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-[var(--studio-border-strong)] bg-[var(--studio-surface)]/60 py-2.5 text-xs font-medium text-muted-foreground transition hover:border-[var(--studio-accent)] hover:text-[var(--studio-accent)] cursor-pointer"
                      >
                        <IconHistory className="size-4" />
                        <span>历史选</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* 角色固定卡与强度（严格限定 0.1~1.0） */}
              {refmods.length > 0 && (
                <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-3">
                  <span className="inline-flex items-center gap-1.5 text-[13px] font-medium text-foreground">
                    <IconUserCheck className="size-4 text-[var(--studio-accent)]" />
                    角色固定卡
                  </span>
                  <Select
                    value={shot.refmodId || '__none__'}
                    onValueChange={(v) =>
                      updateActiveShot((s) => ({ ...s, refmodId: v === '__none__' ? null : v }))
                    }
                  >
                    <SelectTrigger className="bg-[var(--studio-surface)]">
                      <SelectValue placeholder="不使用" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="__none__">不使用</SelectItem>
                        {refmods.map((rm) => {
                          const info = refmodInfoMap.get(rm)
                          return (
                            <SelectItem key={rm} value={rm}>
                              <span className="inline-flex items-center gap-2">
                                {info?.thumbRelPath ? (
                                  <img
                                    src={buildThumbUrl(info.thumbRelPath, null, 80)}
                                    alt=""
                                    className="size-4.5 rounded object-cover"
                                  />
                                ) : null}
                                <span>{rm}</span>
                              </span>
                            </SelectItem>
                          )
                        })}
                      </SelectGroup>
                    </SelectContent>
                  </Select>

                  {shot.refmodId && (
                    <div className="flex flex-col gap-1 pt-0.5">
                      <div className="flex justify-between text-xs text-muted-foreground">
                        <span>角色卡约束强度</span>
                        <span className="font-mono font-semibold tabular-nums text-foreground">
                          {Math.min(1, shot.refmodStrength).toFixed(2)}
                        </span>
                      </div>
                      <Slider
                        min={0.1}
                        max={1.0}
                        step={0.05}
                        value={[Math.min(1, shot.refmodStrength)]}
                        onValueChange={([v]) => updateActiveShot((s) => ({ ...s, refmodStrength: v }))}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* 参考图编码尺寸（仅参考主体/参考改视频模式显示） */}
              {(shot.mode === 'r2v' || shot.mode === 'rv2v') && (
                <div className="flex flex-col gap-2 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-3">
                  <span className="text-[13px] font-medium text-foreground">参考图编码尺寸</span>
                  <Select
                    value={shot.refImageSize || 'match'}
                    onValueChange={(v) =>
                      updateActiveShot((s) => ({
                        ...s,
                        refImageSize: v as DirectorShot['refImageSize']
                      }))
                    }
                  >
                    <SelectTrigger className="bg-[var(--studio-surface)]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="match">自动匹配画布（默认）</SelectItem>
                        <SelectItem value="1024">1024×1024 均衡细节</SelectItem>
                        <SelectItem value="1280">1280×1280 高清细节</SelectItem>
                        <SelectItem value="1536">1536×1536 超清细节</SelectItem>
                        <SelectItem value="max">原图上限（最高 2048px）</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
              )}

              {/* 本镜附加风格 LoRA（自动过滤 DWD / CodecOPSD / TaoMate 专用适配器） */}
              {(() => {
                const styleLoras = (doctor?.inventory.loras || []).filter((n) => {
                  const low = n.toLowerCase()
                  return (
                    !low.includes('dwd_adapter') &&
                    !low.includes('pi_h3') &&
                    !low.includes('codecopsd') &&
                    !low.includes('taomate_refvsr')
                  )
                })
                if (styleLoras.length === 0) return null
                return (
                <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-3">
                  <div className="flex items-center justify-between text-[13px]">
                    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                      <IconLayersSubtract className="size-4 text-[var(--studio-accent)]" />
                      本镜风格 LoRA ({shot.loras.length})
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        updateActiveShot((s) => ({
                          ...s,
                          loras: [
                            ...s.loras,
                            { name: styleLoras[0], strength: 0.8, mode: 'fold', active: true }
                          ]
                        }))
                      }
                      className="inline-flex items-center gap-1 rounded-full bg-blue-500/12 px-2.5 py-0.5 text-xs font-medium text-[var(--studio-accent)] transition hover:bg-blue-500/20 cursor-pointer"
                    >
                      <IconPlus className="size-3.5" />
                      添加
                    </button>
                  </div>

                  {shot.loras.map((lora, idx) => (
                    <div
                      key={idx}
                      className="flex flex-col gap-2 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface)] p-2.5"
                    >
                      <div className="flex items-center gap-1.5">
                        <Select
                          value={lora.name}
                          onValueChange={(v) =>
                            updateActiveShot((s) => ({
                              ...s,
                              loras: s.loras.map((x, i) => (i === idx ? { ...x, name: v } : x))
                            }))
                          }
                        >
                          <SelectTrigger className="h-8 flex-1 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectGroup>
                              {styleLoras.map((name) => (
                                <SelectItem key={name} value={name}>
                                  {name}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          onClick={() =>
                            updateActiveShot((s) => ({
                              ...s,
                              loras: s.loras.filter((_, i) => i !== idx)
                            }))
                          }
                        >
                          <IconTrash className="size-3.5 text-muted-foreground hover:text-rose-500" />
                        </Button>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <span className="text-[11px] text-muted-foreground shrink-0">权重</span>
                        <Slider
                          min={-2}
                          max={2}
                          step={0.05}
                          value={[lora.strength]}
                          onValueChange={([v]) =>
                            updateActiveShot((s) => ({
                              ...s,
                              loras: s.loras.map((x, i) =>
                                i === idx ? { ...x, strength: Number(v.toFixed(2)) } : x
                              )
                            }))
                          }
                          className="flex-1"
                        />
                        <span className="w-10 text-right font-mono text-xs font-semibold tabular-nums text-foreground">
                          {lora.strength.toFixed(2)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
                )
              })()}
            </div>
          )}
        </div>
      </div>

      {/* 底部版本历史带（支持右键菜单 + 尾帧接力） */}
      <div className="shrink-0 border-t border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 px-4 py-3">
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <span className="inline-flex items-center gap-1.5 text-[13.5px] font-semibold text-foreground">
            <IconHistory className="size-4 text-[var(--studio-accent)]" />
            已生成版本 ({shot.takes.length})
          </span>
          {activeTake ? (
            <div className="flex items-center gap-1.5">
              {activeTake.width && activeTake.height && (
                <Badge variant="secondary" className="font-mono text-[11px] px-1.5">
                  {activeTake.width}×{activeTake.height}
                </Badge>
              )}
              <button
                type="button"
                disabled={relaying}
                onClick={() => void handleRelayTailFrame(activeTake)}
                title="截取当前版本尾帧并设为下一镜首帧"
                className="inline-flex items-center gap-1 text-xs font-medium text-[var(--studio-accent)] hover:underline disabled:opacity-50 cursor-pointer"
              >
                <IconArrowRightCircle className="size-4" />
                尾帧接力
              </button>
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">点选切换成片</span>
          )}
        </div>

        {shot.takes.length > 0 ? (
          <div className="flex gap-2.5 overflow-x-auto pb-1">
            {shot.takes.map((take, idx) => {
              const isSelected = activeTake?.id === take.id
              const thumb = buildThumbUrl(take.relPath, take.thumbRelPath, 320)
              const verLabel = `V${shot.takes.length - idx}`
              const typeBadge = getTakeTypeBadge(take)
              return (
                <ContextMenu key={take.id}>
                  <ContextMenuTrigger asChild>
                    <div
                      onClick={() =>
                        updateActiveShot((s) =>
                          s.activeTakeId === take.id
                            ? s
                            : { ...s, activeTakeId: take.id, trimStartSec: 0, trimEndSec: 0 }
                        )
                      }
                      className={cn(
                        'group relative w-28 shrink-0 cursor-pointer overflow-hidden rounded-xl border-2 transition',
                        isSelected
                          ? 'border-[var(--studio-accent)] shadow-sm'
                          : 'border-transparent opacity-75 hover:opacity-100'
                      )}
                    >
                      <div className="relative aspect-video w-full overflow-hidden bg-[var(--studio-surface-2)]">
                        {thumb ? (
                          <StudioImage
                            src={thumb}
                            compact
                            loading="lazy"
                            draggable={false}
                            alt=""
                            className="absolute inset-0 size-full object-cover"
                          />
                        ) : (
                          <div className="flex size-full items-center justify-center text-xs font-medium text-muted-foreground">
                            {verLabel}
                          </div>
                        )}
                        {typeBadge && (
                          <span className="pointer-events-none absolute bottom-1 right-1 rounded bg-black/72 px-1.5 py-0.5 text-[9.5px] font-semibold tracking-tight text-white backdrop-blur-xs">
                            {typeBadge}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center justify-between bg-[var(--studio-surface)] px-2 py-1.5 text-xs">
                        <span className="font-semibold tabular-nums text-foreground">{verLabel}</span>
                        {take.wallMs ? (
                          <span className="font-mono text-[10.5px] tabular-nums text-muted-foreground">
                            {(take.wallMs / 1000).toFixed(1)}s
                          </span>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        title="查看生成参数详情"
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleOpenTakeDetail(take)
                        }}
                        className={cn(
                          'absolute left-1.5 top-1.5 inline-flex items-center gap-0.5 rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-xs transition hover:bg-[var(--studio-accent)] cursor-pointer',
                          isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                        )}
                      >
                        <IconInfoCircle className="size-3" />
                        <span>详情</span>
                      </button>
                      <button
                        type="button"
                        title="删除此版本"
                        onClick={(e) => {
                          e.stopPropagation()
                          void handleDeleteTake(take)
                        }}
                        className="absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-full bg-black/65 text-white opacity-0 transition hover:bg-rose-600 group-hover:opacity-100 cursor-pointer"
                      >
                        <IconX className="size-3.5" />
                      </button>
                    </div>
                  </ContextMenuTrigger>

                  <ContextMenuContent>
                    <ContextMenuLabel>
                      {verLabel}
                      {take.wallMs ? ` · 耗时 ${(take.wallMs / 1000).toFixed(1)}s` : ''}
                    </ContextMenuLabel>
                    <ContextMenuItem onClick={() => void handleOpenTakeDetail(take)}>
                      <IconInfoCircle className="text-[var(--studio-accent)]" />
                      查看生成参数详情
                    </ContextMenuItem>
                    <ContextMenuItem onClick={() => void handleRelayTailFrame(take)}>
                      <IconArrowRightCircle className="text-[var(--studio-accent)]" />
                      截取尾帧接力到下一镜
                    </ContextMenuItem>
                    <ContextMenuSeparator />
                    <ContextMenuItem onClick={() => void telaApi.revealProjectFile(take.relPath).catch(() => {})}>
                      {isTauriRuntime() ? (
                        <IconFolderOpen className="text-muted-foreground" />
                      ) : (
                        <IconDownload className="text-muted-foreground" />
                      )}
                      {isTauriRuntime() ? '在文件夹中定位成片' : '下载此版本成片'}
                    </ContextMenuItem>
                    <ContextMenuItem variant="destructive" onClick={() => void handleDeleteTake(take)}>
                      <IconTrash />
                      删除此版本
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              )
            })}
          </div>
        ) : (
          <div className="rounded-xl border border-dashed border-[var(--studio-border-strong)] py-3.5 text-center text-[13px] text-muted-foreground">
            暂无生成视频，点击上方「生成本镜」即可开始
          </div>
        )}
      </div>

      {historyPicker && (
        <HistoryAssetPickerModal
          open={Boolean(historyPicker)}
          onClose={() => setHistoryPicker(null)}
          allowedTypes={historyPicker.allowedTypes}
          defaultType={historyPicker.defaultType}
          multiple={historyPicker.multiple}
          maxSelect={historyPicker.maxSelect}
          title={historyPicker.title}
          onConfirm={handleHistoryPicked}
        />
      )}

      <GenerationDetailModal
        record={detailRecord}
        open={Boolean(detailRecord)}
        onClose={() => {
          setDetailRecord(null)
          setDetailTake(null)
        }}
        onDeleteCustom={
          detailTake
            ? async () => {
                await handleDeleteTake(detailTake)
              }
            : undefined
        }
      />

      <Dialog open={confirmAutoSplitOpen} onOpenChange={setConfirmAutoSplitOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>确认智能拆镜并覆盖当前分镜？</DialogTitle>
            <DialogDescription>
              识别完成后将按源视频切点重新生成时间轴分镜，当前已有提示词与成片关联将被覆盖（可通过 Ctrl+Z 撤回）。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setConfirmAutoSplitOpen(false)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmAutoSplitOpen(false)
                void doAutoDetectScenes()
              }}
            >
              确认智能拆镜
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </aside>
  )
}

import React, { useMemo } from 'react'
import {
  SharedDirectorTimelineDock,
  type PlayheadBus,
  type SharedTimelineShot
} from '@pixlab-studio/studio'
import type { SharedAudioClip, SharedAudioTrack, SharedAudioTrackRole } from '@pixlab-studio/types/shared'
import { buildMediaUrl, copyTextToClipboard, telaApi } from '@/shared/lib/telaBridge'
import {
  createAssetId,
  createAudioClipId,
  createAudioTrack,
  createEmptyShot,
  createShotId,
  getActiveShotTake,
  getShotTimelineDuration,
  getShotTrimBounds,
  isProjectRelPathReferenced,
  MAX_SHOT_DURATION_SEC,
  parseScriptToShots,
  SHOT_MODE_OPTIONS
} from '@/shared/lib/directorHelpers'
import type { DirectorMonitorHandle, DirectorPlaybackState } from '@/features/director/DirectorMonitorStage'
import { useStudioStore } from '@/stores/useStudioStore'
import type { DirectorAudioClip, DirectorAudioTrack, DirectorShot } from '@/shared/types/director'

interface Props {
  height: number
  playback: DirectorPlaybackState
  playheadBus: PlayheadBus
  monitorRef: React.RefObject<DirectorMonitorHandle | null>
  modalOpen?: boolean
  onResetLayout?: () => void
}

export const DirectorTimelineDock: React.FC<Props> = ({
  height,
  playback,
  playheadBus,
  monitorRef,
  modalOpen = false,
  onResetLayout
}) => {
  const project = useStudioStore((s) => s.activeProject)
  const activeShotId = useStudioStore((s) => s.activeShotId)
  const liveJobs = useStudioStore((s) => s.liveJobs)
  const setActiveShotId = useStudioStore((s) => s.setActiveShotId)
  const updateProject = useStudioStore((s) => s.updateProject)
  const runShot = useStudioStore((s) => s.runShot)
  const pushToast = useStudioStore((s) => s.pushToast)

  const sharedShots = useMemo<SharedTimelineShot[]>(() => {
    if (!project) return []
    return project.shots.map((shot) => {
      const take = getActiveShotTake(shot)
      const live = liveJobs[shot.id]?.projectId === project.id ? liveJobs[shot.id] : undefined
      const isRunning = Boolean(
        live &&
          (live.status === 'queued' ||
            live.status === 'in_progress' ||
            live.status === 'saving')
      )
      const thumbUrl = take?.thumbRelPath
        ? buildMediaUrl(take.thumbRelPath)
        : shot.startFrame?.relPath
          ? buildMediaUrl(shot.startFrame.relPath)
          : shot.refs[0]?.relPath
            ? buildMediaUrl(shot.refs[0].relPath)
            : ''
      const modeLabel =
        SHOT_MODE_OPTIONS.find((m) => m.value === shot.mode)?.short || shot.mode
      const effAudio = shot.audioOverride ? shot.audioMode : project.canvas.audioMode

      const hasTake = Boolean(take)
      const trimBounds = getShotTrimBounds(shot)
      return {
        id: shot.id,
        title: shot.title,
        prompt: shot.prompt,
        durationSec: trimBounds.visibleDur,
        sourceDurationSec: trimBounds.sourceDur,
        trimStartSec: trimBounds.trimStart,
        trimEndSec: trimBounds.trimEnd,
        modeLabel,
        thumbUrl,
        selectedForRun: shot.selectedForRun,
        hasTake,
        takesCount: shot.takes.length,
        hasActiveLora: shot.loras.some((l) => l.active),
        sourceRangeLabel:
          (shot.mode === 'v2v' || shot.mode === 'rv2v') &&
          shot.sourceStartSec != null &&
          shot.sourceEndSec != null
            ? `${Number(shot.sourceStartSec).toFixed(1)}–${Number(shot.sourceEndSec).toFixed(1)}s`
            : null,
        isMutedAudio: effAudio === 'mute',
        continuityFromPrev: shot.continuityFromPrev,
        continuityOverlap: shot.continuityOverlap,
        isRunning,
        runningProgress: live?.progress ?? 0,
        isMediaLoading: shot.id === activeShotId && Boolean(playback.isBuffering),
        durationResizable: !hasTake,
        canDownloadTake: false
      }
    })
  }, [project, liveJobs, activeShotId, playback.isBuffering])

  const libraryAudios = useMemo(
    () =>
      (project?.shared.audios || []).map((a) => ({
        id: a.id,
        name: a.alias || a.originalName || '音频',
        relPath: a.relPath
      })),
    [project?.shared.audios]
  )

  if (!project) return null

  const audioTracks = project.audioTracks || []

  const handleAddShot = () => {
    const lastMode = project.shots[project.shots.length - 1]?.mode || 'r2v'
    const shot = createEmptyShot(project.shots.length + 1, lastMode, '')
    updateProject((p) => ({ ...p, shots: [...p.shots, shot] }))
    setActiveShotId(shot.id)
  }

  const handleInsertShotAt = (index: number) => {
    const safeIdx = Math.max(0, Math.min(project.shots.length, index))
    const lastMode = project.shots[Math.max(0, safeIdx - 1)]?.mode || 'r2v'
    const shot = createEmptyShot(project.shots.length + 1, lastMode, '')
    updateProject((p) => {
      const next = [...p.shots]
      next.splice(safeIdx, 0, shot)
      return { ...p, shots: next }
    })
    setActiveShotId(shot.id)
  }

  const handleDuplicateShot = (shotId: string, idx: number) => {
    const src = project.shots.find((s) => s.id === shotId)
    if (!src) return
    const clone: DirectorShot = {
      ...src,
      id: createShotId(),
      title: `${src.title} 副本`,
      trimStartSec: 0,
      trimEndSec: 0,
      startFrame: src.startFrame ? { ...src.startFrame } : null,
      endFrame: src.endFrame ? { ...src.endFrame } : null,
      refs: src.refs.map((a) => ({ ...a, id: createAssetId() })),
      refVideos: src.refVideos.map((a) => ({ ...a, id: createAssetId() })),
      refAudios: src.refAudios.map((a) => ({ ...a, id: createAssetId() })),
      remakePins: src.remakePins.map((p) => ({ ...p, id: createAssetId() })),
      loras: src.loras.map((l) => ({ ...l })),
      takes: [],
      activeTakeId: null
    }
    updateProject((p) => {
      const next = [...p.shots]
      next.splice(idx + 1, 0, clone)
      return { ...p, shots: next }
    })
    setActiveShotId(clone.id)
  }

  const handleSplitShot = (shotId?: string, playheadSec?: number) => {
    // 若未指定具体分镜（如工具栏剃刀或 Ctrl+B），按当前播放头位置精确锁定命中的分镜
    let targetId = shotId
    if (!targetId && playheadSec !== undefined) {
      let acc = 0
      for (const s of project.shots) {
        const dur = getShotTimelineDuration(s)
        if (playheadSec >= acc - 0.001 && playheadSec < acc + dur - 0.001) {
          targetId = s.id
          break
        }
        acc += dur
      }
    }
    targetId = targetId || activeShotId || project.shots[0]?.id
    const idx = project.shots.findIndex((s) => s.id === targetId)
    if (idx < 0) return

    const shot = project.shots[idx]
    const bounds = getShotTrimBounds(shot)
    const totalDur = bounds.visibleDur
    if (totalDur < 0.6) {
      pushToast('info', '当前分镜有效时长过短（< 0.6s），无法继续切分')
      return
    }

    let shotStartSec = 0
    for (let i = 0; i < idx; i++) {
      shotStartSec += getShotTimelineDuration(project.shots[i])
    }

    let localCur = shot.id === activeShotId ? monitorRef.current?.getCurrentShotTime() || 0 : 0
    if (playheadSec !== undefined) {
      const derived = playheadSec - shotStartSec
      if (derived >= 0.25 && derived <= totalDur - 0.25) {
        localCur = derived
      }
    }

    const activeTake = getActiveShotTake(shot)
    const minSeg = activeTake ? 0.25 : 0.5
    const rawSplit =
      localCur >= minSeg && localCur <= totalDur - minSeg
        ? localCur
        : totalDur / 2
    const durA = activeTake
      ? Number(rawSplit.toFixed(2))
      : Math.max(0.5, Number((Math.round(rawSplit * 2) / 2).toFixed(1)))
    const durB = Number(Math.max(0.2, totalDur - durA).toFixed(2))

    if (activeTake) {
      // 已出片分镜：无损共享原片并自动切分首尾入出点，不丢失已生成视频，且两端仍可向外拉回
      const splitPointInSource = Number((bounds.trimStart + durA).toFixed(3))
      const firstTrimEnd = Number(Math.max(0, bounds.sourceDur - splitPointInSource).toFixed(3))
      const firstHalf: DirectorShot = {
        ...shot,
        durationSec: durA,
        trimStartSec: bounds.trimStart,
        trimEndSec: firstTrimEnd,
        sourceEndSec:
          shot.sourceStartSec != null
            ? Number((shot.sourceStartSec + durA).toFixed(2))
            : shot.sourceEndSec
      }
      const secondHalf: DirectorShot = {
        ...shot,
        id: createShotId(),
        title: `${shot.title}-2`,
        durationSec: durB,
        trimStartSec: splitPointInSource,
        trimEndSec: bounds.trimEnd,
        sourceStartSec:
          shot.sourceStartSec != null ? Number((shot.sourceStartSec + durA).toFixed(2)) : null,
        continuityFromPrev: false,
        startFrame: shot.startFrame ? { ...shot.startFrame } : null,
        endFrame: shot.endFrame ? { ...shot.endFrame } : null,
        refs: shot.refs.map((a) => ({ ...a, id: createAssetId() })),
        refVideos: shot.refVideos.map((a) => ({ ...a, id: createAssetId() })),
        refAudios: shot.refAudios.map((a) => ({ ...a, id: createAssetId() })),
        remakePins: shot.remakePins.map((p) => ({ ...p, id: createAssetId() })),
        loras: shot.loras.map((l) => ({ ...l })),
        takes: shot.takes.map((t) => ({ ...t })),
        activeTakeId: activeTake.id
      }
      updateProject((p) => {
        const next = [...p.shots]
        next[idx] = firstHalf
        next.splice(idx + 1, 0, secondHalf)
        return { ...p, shots: next }
      })
      setActiveShotId(secondHalf.id)
      pushToast('success', `已将「${shot.title}」无损切分为 ${durA.toFixed(1)}s + ${durB.toFixed(1)}s 两段`)
      return
    }

    const second: DirectorShot = {
      ...shot,
      id: createShotId(),
      title: `${shot.title}-2`,
      durationSec: durB,
      trimStartSec: 0,
      trimEndSec: 0,
      sourceStartSec:
        shot.sourceStartSec != null ? Number((shot.sourceStartSec + durA).toFixed(2)) : null,
      continuityFromPrev: true,
      startFrame: shot.startFrame ? { ...shot.startFrame } : null,
      endFrame: shot.endFrame ? { ...shot.endFrame } : null,
      refs: shot.refs.map((a) => ({ ...a, id: createAssetId() })),
      refVideos: shot.refVideos.map((a) => ({ ...a, id: createAssetId() })),
      refAudios: shot.refAudios.map((a) => ({ ...a, id: createAssetId() })),
      remakePins: shot.remakePins.map((p) => ({ ...p, id: createAssetId() })),
      loras: shot.loras.map((l) => ({ ...l })),
      takes: [],
      activeTakeId: null
    }
    updateProject((p) => {
      const next = [...p.shots]
      next[idx] = {
        ...shot,
        durationSec: durA,
        trimStartSec: 0,
        trimEndSec: 0,
        sourceEndSec:
          shot.sourceStartSec != null
            ? Number((shot.sourceStartSec + durA).toFixed(2))
            : shot.sourceEndSec
      }
      next.splice(idx + 1, 0, second)
      return { ...p, shots: next }
    })
    setActiveShotId(second.id)
    pushToast('success', `已将「${shot.title}」切分为 ${durA}s + ${durB}s 两镜`)
  }

  const handleDeleteShot = (shotId: string) => {
    if (project.shots.length <= 1) {
      pushToast('info', '至少保留一个分镜')
      return
    }
    const delIdx = project.shots.findIndex((s) => s.id === shotId)
    const neighborId =
      shotId === activeShotId && delIdx >= 0
        ? (project.shots[delIdx + 1]?.id ?? project.shots[delIdx - 1]?.id ?? null)
        : null
    updateProject((p) => ({
      ...p,
      shots: p.shots.filter((s) => s.id !== shotId)
    }))
    if (neighborId) {
      setActiveShotId(neighborId)
    }
  }

  const handleReorderShots = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || toIdx >= project.shots.length) return
    updateProject((p) => {
      const next = [...p.shots]
      const [moved] = next.splice(fromIdx, 1)
      if (!moved) return p
      next.splice(toIdx, 0, moved)
      return { ...p, shots: next }
    })
  }

  const handleSubmitScript = (scriptText: string) => {
    const lastMode = project.shots[0]?.mode || 'r2v'
    const generated = parseScriptToShots(scriptText, lastMode, project.shots.length + 1)
    if (!generated.length) return
    updateProject((p) => ({ ...p, shots: [...p.shots, ...generated] }))
    setActiveShotId(generated[0].id)
    pushToast('success', `已按剧本拆分新增 ${generated.length} 个分镜`)
  }

  const updateAudioTrack = (
    trackId: string,
    updater: (t: DirectorAudioTrack) => DirectorAudioTrack
  ) => {
    updateProject((p) => ({
      ...p,
      audioTracks: (p.audioTracks || []).map((t) => (t.id === trackId ? updater(t) : t))
    }))
  }

  const handleAddAudioTrack = (_role: SharedAudioTrackRole) => {
    const track = createAudioTrack('sfx', audioTracks.length + 1)
    updateProject((p) => ({
      ...p,
      audioTracks: [...(p.audioTracks || []), track]
    }))
    pushToast('success', `已新增「${track.name}」`)
  }

  const handleDeleteAudioTrack = async (trackId: string) => {
    const projectId = project.id
    const target = (useStudioStore.getState().activeProject?.audioTracks || []).find(
      (t) => t.id === trackId
    )
    if (!target) return
    const rels = Array.from(new Set(target.clips.map((c) => c.relPath)))
    updateProject(
      (p) => ({
        ...p,
        audioTracks: (p.audioTracks || []).filter((t) => t.id !== trackId)
      }),
      true
    )
    const latest = useStudioStore.getState().activeProject
    for (const rel of rels) {
      if (latest && latest.id === projectId && !isProjectRelPathReferenced(latest, rel)) {
        await telaApi.removeProjectFile(projectId, rel).catch(() => {})
      }
    }
    pushToast('info', `已移除音轨「${target.name}」`)
  }

  const handleImportAudioFilesToTrack = async (trackId?: string, insertAtSec?: number) => {
    const projectId = project.id
    const files = await telaApi.pickMediaFiles('audio', true)
    if (!files.length) return

    let cursorSec = Math.max(0, insertAtSec ?? playheadBus.get().globalMovieSec)
    const newClips: DirectorAudioClip[] = []

    for (const fp of files) {
      try {
        const res = await telaApi.importProjectMedia(projectId, fp, 'audio')
        const dur = Math.max(0.4, Number(res.media.durationSec) || 5)
        const rawName = (res.media.originalName || '音频').replace(/\.[^.]+$/, '')
        newClips.push({
          id: createAudioClipId(),
          relPath: res.media.relPath,
          name: rawName.slice(0, 24) || '音频',
          startSec: Number(cursorSec.toFixed(2)),
          trimStartSec: 0,
          durationSec: Number(dur.toFixed(2)),
          sourceDurationSec: Number(dur.toFixed(2)),
          volume: 1.0,
          fadeInSec: 0,
          fadeOutSec: 0,
          muted: false,
          peaks: res.audioPeaks || []
        })
        cursorSec += dur + 0.15
      } catch (err) {
        pushToast('error', `导入音频失败：${String(err)}`)
      }
    }

    if (!newClips.length) return
    const currentProj = useStudioStore.getState().activeProject
    if (!currentProj || currentProj.id !== projectId) return

    updateProject((p) => {
      if (p.id !== projectId) return p
      const existingTracks = p.audioTracks || []
      const requested = trackId ? existingTracks.find((t) => t.id === trackId && !t.locked) : null
      const fallback = existingTracks.find((t) => !t.locked)
      const target = requested || fallback
      if (target) {
        return {
          ...p,
          audioTracks: existingTracks.map((t) =>
            t.id === target.id ? { ...t, clips: [...t.clips, ...newClips] } : t
          )
        }
      }
      const created = createAudioTrack('sfx', existingTracks.length + 1)
      created.clips = [...newClips]
      return {
        ...p,
        audioTracks: [...existingTracks, created]
      }
    }, true)
    pushToast('success', `已将 ${newClips.length} 段音频添加到音轨`)
  }

  const handlePlaceLibraryAudioToTrack = async (
    trackId: string,
    relPath: string,
    name: string,
    atSec: number
  ) => {
    try {
      const info = await telaApi.probeProjectAudio(relPath)
      const dur = Math.max(0.4, Number(info.durationSec) || 5)
      const clip: DirectorAudioClip = {
        id: createAudioClipId(),
        relPath,
        name: name.slice(0, 24) || '音频',
        startSec: Number(Math.max(0, atSec).toFixed(2)),
        trimStartSec: 0,
        durationSec: Number(dur.toFixed(2)),
        sourceDurationSec: Number(dur.toFixed(2)),
        volume: 1.0,
        fadeInSec: 0,
        fadeOutSec: 0,
        muted: false,
        peaks: info.peaks || []
      }
      updateAudioTrack(trackId, (t) => ({ ...t, clips: [...t.clips, clip] }))
      pushToast('success', `已将「${clip.name}」加入音轨`)
    } catch (err) {
      pushToast('error', `加载音频失败：${String(err)}`)
    }
  }

  const handleSplitAudioClipAtPlayhead = (
    trackId: string,
    clipId: string,
    playheadSec: number
  ) => {
    const tr = audioTracks.find((t) => t.id === trackId)
    const cl = tr?.clips.find((c) => c.id === clipId)
    if (!tr || !cl) return
    const relSplit = playheadSec - cl.startSec
    if (relSplit < 0.2 || relSplit > cl.durationSec - 0.2) {
      pushToast('info', '请将播放头移到该音频片段内部再切分')
      return
    }
    const durA = Number(relSplit.toFixed(2))
    const durB = Number((cl.durationSec - durA).toFixed(2))
    const second: DirectorAudioClip = {
      ...cl,
      id: createAudioClipId(),
      name: `${cl.name}-2`,
      startSec: Number((cl.startSec + durA).toFixed(2)),
      trimStartSec: Number(((cl.trimStartSec || 0) + durA).toFixed(2)),
      durationSec: durB,
      fadeInSec: 0
    }
    updateAudioTrack(trackId, (t) => ({
      ...t,
      clips: t.clips.flatMap((c) =>
        c.id === clipId ? [{ ...c, durationSec: durA, fadeOutSec: 0 }, second] : [c]
      )
    }))
    pushToast('success', `已切分音频「${cl.name}」`)
  }

  const handleDuplicateAudioClip = (trackId: string, clip: SharedAudioClip) => {
    const clone: DirectorAudioClip = {
      ...clip,
      id: createAudioClipId(),
      name: `${clip.name} 副本`,
      startSec: Number((clip.startSec + clip.durationSec + 0.1).toFixed(2))
    }
    updateAudioTrack(trackId, (t) => ({ ...t, clips: [...t.clips, clone] }))
  }

  const handleDeleteAudioClip = async (trackId: string, clip: SharedAudioClip) => {
    const projectId = project.id
    updateProject(
      (p) => ({
        ...p,
        audioTracks: (p.audioTracks || []).map((t) =>
          t.id === trackId ? { ...t, clips: t.clips.filter((c) => c.id !== clip.id) } : t
        )
      }),
      true
    )
    const latest = useStudioStore.getState().activeProject
    if (latest && latest.id === projectId && !isProjectRelPathReferenced(latest, clip.relPath)) {
      await telaApi.removeProjectFile(projectId, clip.relPath).catch(() => {})
    }
  }

  return (
    <SharedDirectorTimelineDock
      height={height}
      fps={project.canvas.fps || 24}
      shots={sharedShots}
      activeShotId={activeShotId}
      anyRunning={false} // Submission is always available. The queue serializes GPU work.
      playback={playback}
      playheadBus={playheadBus}
      canUseContinuity={true}
      showRunSelectCheckboxes={true}
      shortcutsEnabled={true}
      modalOpen={modalOpen}
      onSeekGlobal={(sec, scrubbing) => monitorRef.current?.seekGlobal(sec, scrubbing)}
      onScrubEnd={() => monitorRef.current?.endScrub()}
      onTogglePlay={() => monitorRef.current?.togglePlay()}
      onStepFrame={(delta) => monitorRef.current?.stepFrame(delta)}
      onJumpShot={(delta) => monitorRef.current?.jumpShot(delta < 0 ? -1 : 1)}
      onCycleSpeed={() => monitorRef.current?.cycleSpeed()}
      onToggleLoop={() => monitorRef.current?.toggleLoop()}
      onToggleMute={() => monitorRef.current?.toggleMute()}
      onSetVolume={(v) => monitorRef.current?.setVolume(v)}
      onToggleFullscreen={() => monitorRef.current?.toggleFullscreen()}
      onSelectShot={setActiveShotId}
      onJumpAndPlayShot={(shotId) => monitorRef.current?.jumpAndPlayShot(shotId)}
      onAddShot={handleAddShot}
      onInsertShotAt={handleInsertShotAt}
      onDuplicateShot={handleDuplicateShot}
      onDeleteShot={handleDeleteShot}
      onSplitShot={handleSplitShot}
      onReorderShots={handleReorderShots}
      onResizeShotDuration={(shotId, nextDur) =>
        updateProject((p) => ({
          ...p,
          shots: p.shots.map((s) => (s.id === shotId ? { ...s, durationSec: nextDur } : s))
        }))
      }
      onTrimShot={(shotId, trimStartSec, trimEndSec) =>
        updateProject((p) => ({
          ...p,
          shots: p.shots.map((s) =>
            s.id === shotId ? { ...s, trimStartSec, trimEndSec } : s
          )
        }))
      }
      getMaxShotDuration={() => MAX_SHOT_DURATION_SEC}
      onToggleShotRunSelect={(shotId, checked) =>
        updateProject((p) => ({
          ...p,
          shots: p.shots.map((s) => (s.id === shotId ? { ...s, selectedForRun: checked } : s))
        }))
      }
      onRunSingleShot={(shotId) => void runShot(shotId)}
      onToggleShotContinuity={(shotId, enabled) =>
        updateProject((p) => ({
          ...p,
          shots: p.shots.map((s) => (s.id === shotId ? { ...s, continuityFromPrev: enabled } : s))
        }))
      }
      onChangeShotContinuityOverlap={(shotId, overlap) =>
        updateProject((p) => ({
          ...p,
          shots: p.shots.map((s) =>
            s.id === shotId ? { ...s, continuityOverlap: overlap } : s
          )
        }))
      }
      onToggleShotMute={(shotId) => {
        const target = project.shots.find((s) => s.id === shotId)
        if (!target) return
        const curMuted = (target.audioOverride ? target.audioMode : project.canvas.audioMode) === 'mute'
        updateProject((p) => ({
          ...p,
          shots: p.shots.map((s) =>
            s.id === shotId
              ? { ...s, audioOverride: true, audioMode: curMuted ? 'generate' : 'mute' }
              : s
          )
        }))
      }}
      onCopyShotPrompt={(shotId) => {
        const target = project.shots.find((s) => s.id === shotId)
        if (!target?.prompt) return
        void copyTextToClipboard(target.prompt).then((ok) => {
          if (ok) pushToast('success', '已复制该分镜提示词')
          else pushToast('error', '复制失败，请手动选中复制')
        })
      }}
      onSubmitBatchScript={handleSubmitScript}
      onResetLayout={onResetLayout}
      videoTrackMuted={project.videoTrackMuted}
      videoTrackVolume={project.videoTrackVolume ?? 1}
      onToggleVideoTrackMute={() =>
        updateProject((p) => ({ ...p, videoTrackMuted: !p.videoTrackMuted }))
      }
      onChangeVideoTrackVolume={(v) =>
        updateProject((p) => ({
          ...p,
          videoTrackVolume: v,
          videoTrackMuted: v <= 0.01 ? true : p.videoTrackMuted
        }))
      }
      audioTracks={audioTracks as SharedAudioTrack[]}
      libraryAudios={libraryAudios}
      audioDragMime="application/x-tela-audio"
      resolveAudioUrl={buildMediaUrl}
      onAddAudioTrack={handleAddAudioTrack}
      onUpdateAudioTrack={(trackId, patch) =>
        updateAudioTrack(trackId, (t) => ({ ...t, ...patch }))
      }
      onDeleteAudioTrack={(trackId) => void handleDeleteAudioTrack(trackId)}
      onImportAudioFilesToTrack={(trackId, atSec) =>
        void handleImportAudioFilesToTrack(trackId, atSec)
      }
      onPlaceLibraryAudioToTrack={(trackId, relPath, name, atSec) =>
        void handlePlaceLibraryAudioToTrack(trackId, relPath, name, atSec)
      }
      onPatchAudioClip={(trackId, clipId, patch) =>
        updateAudioTrack(trackId, (t) => ({
          ...t,
          clips: t.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c))
        }))
      }
      onMoveAudioClip={(fromTrackId, toTrackId, clipId, nextStartSec) => {
        const fromTrack = audioTracks.find((t) => t.id === fromTrackId)
        const clip = fromTrack?.clips.find((c) => c.id === clipId)
        if (!clip) return
        const movedTrack = fromTrackId !== toTrackId
        updateProject((p) => ({
          ...p,
          audioTracks: (p.audioTracks || []).map((t) => {
            if (t.id === fromTrackId && movedTrack) {
              return { ...t, clips: t.clips.filter((c) => c.id !== clipId) }
            }
            if (t.id === toTrackId && movedTrack) {
              return { ...t, clips: [...t.clips, { ...clip, startSec: nextStartSec }] }
            }
            if (t.id === fromTrackId) {
              return {
                ...t,
                clips: t.clips.map((c) =>
                  c.id === clipId ? { ...c, startSec: nextStartSec } : c
                )
              }
            }
            return t
          })
        }))
      }}
      onSplitAudioClipAtPlayhead={handleSplitAudioClipAtPlayhead}
      onDuplicateAudioClip={handleDuplicateAudioClip}
      onDeleteAudioClip={(trackId, clip) => void handleDeleteAudioClip(trackId, clip)}
      onRevealAudioFile={(relPath) => void telaApi.revealProjectFile(relPath).catch(() => {})}
    />
  )
}

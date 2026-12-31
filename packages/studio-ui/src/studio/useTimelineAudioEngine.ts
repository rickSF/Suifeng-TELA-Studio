import { useCallback, useEffect, useRef } from 'react'
import type { SharedAudioClip, SharedAudioTrack } from '../types/shared'

export interface TimelineAudioEngineParams {
  tracks: SharedAudioTrack[]
  resolveMediaUrl: (relPath: string) => string
  isPlaying: boolean
  active: boolean
  /** 静态秒数（向后兼容旧用法）；高性能模式推荐传 getGlobalSec */
  globalSec: number
  /** 60fps 零 React 重渲染实时读取当前全局秒数 */
  getGlobalSec?: () => number
  playbackRate: number
  masterMuted: boolean
  masterVolume: number
  /** 当主画面正在缓冲或用户拖拽标尺时挂起音频，避免时间冻结导致反复重定位卡顿 */
  suspended?: boolean
}

interface ManagedClipNode {
  url: string
  el: HTMLAudioElement
  gainNode: GainNode | null
  sourceNode: MediaElementAudioSourceNode | null
  pendingSeekSec: number | null
  playInFlight: boolean
  wasActive: boolean
}

/**
 * 共享多轨独立音频实时同步播放引擎：
 * 与审片监视器播放头精确对齐，支持 Solo/Mute、音量 0%~200% (Web Audio GainNode) 与平滑淡入淡出。
 * 传入 getGlobalSec 时通过独立 RAF 循环驱动，播放期间 0 次 React 重渲染。
 */
export function useTimelineAudioEngine({
  tracks,
  resolveMediaUrl,
  isPlaying,
  active,
  globalSec,
  getGlobalSec,
  playbackRate,
  masterMuted,
  masterVolume,
  suspended = false
}: TimelineAudioEngineParams) {
  const ctxRef = useRef<AudioContext | null>(null)
  const poolRef = useRef<Map<string, ManagedClipNode>>(new Map())

  const paramsRef = useRef({
    tracks,
    resolveMediaUrl,
    isPlaying,
    active,
    globalSec,
    getGlobalSec,
    playbackRate,
    masterMuted,
    masterVolume,
    suspended
  })
  paramsRef.current = {
    tracks,
    resolveMediaUrl,
    isPlaying,
    active,
    globalSec,
    getGlobalSec,
    playbackRate,
    masterMuted,
    masterVolume,
    suspended
  }

  const ensureAudioContext = useCallback((): AudioContext | null => {
    if (typeof window === 'undefined') return null
    if (!ctxRef.current) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!AudioCtx) return null
      try {
        ctxRef.current = new AudioCtx()
      } catch {
        return null
      }
    }
    if (ctxRef.current && ctxRef.current.state === 'suspended') {
      void ctxRef.current.resume().catch(() => {})
    }
    return ctxRef.current
  }, [])

  // 清理已移除或路径变更的音频节点
  useEffect(() => {
    const alive = new Map<string, string>()
    for (const tr of tracks) {
      for (const cl of tr.clips) {
        const url = resolveMediaUrl(cl.relPath)
        if (url) alive.set(cl.id, url)
      }
    }

    const pool = poolRef.current
    for (const [clipId, node] of pool.entries()) {
      const nextUrl = alive.get(clipId)
      if (!nextUrl || nextUrl !== node.url) {
        node.el.pause()
        node.el.src = ''
        try {
          node.sourceNode?.disconnect()
          node.gainNode?.disconnect()
        } catch {
          // ignore
        }
        pool.delete(clipId)
      }
    }
  }, [tracks, resolveMediaUrl])

  useEffect(() => {
    return () => {
      const pool = poolRef.current
      for (const node of pool.values()) {
        node.el.pause()
        node.el.src = ''
        try {
          node.sourceNode?.disconnect()
          node.gainNode?.disconnect()
        } catch {
          // ignore
        }
      }
      pool.clear()
      if (ctxRef.current) {
        void ctxRef.current.close().catch(() => {})
        ctxRef.current = null
      }
    }
  }, [])

  const syncOnce = useCallback(() => {
    const p = paramsRef.current
    const pool = poolRef.current

    if (!p.active || !p.isPlaying || p.suspended || p.tracks.length === 0) {
      for (const node of pool.values()) {
        node.wasActive = false
        node.pendingSeekSec = null
        if (!node.el.paused) node.el.pause()
      }
      if (ctxRef.current && ctxRef.current.state === 'running') {
        void ctxRef.current.suspend().catch(() => {})
      }
      return
    }

    if (ctxRef.current && ctxRef.current.state === 'suspended') {
      void ctxRef.current.resume().catch(() => {})
    }

    const curSec = p.getGlobalSec ? p.getGlobalSec() : p.globalSec
    const anySolo = p.tracks.some((t) => t.solo)
    const activeIds = new Set<string>()

    const getOrCreateNode = (clip: SharedAudioClip, url: string): ManagedClipNode => {
      const existing = pool.get(clip.id)
      if (existing && existing.url === url) return existing

      const el = new Audio()
      el.crossOrigin = 'anonymous'
      el.preload = 'auto'
      el.src = url

      let gainNode: GainNode | null = null
      let sourceNode: MediaElementAudioSourceNode | null = null
      const ctx = ensureAudioContext()
      if (ctx) {
        try {
          sourceNode = ctx.createMediaElementSource(el)
          gainNode = ctx.createGain()
          sourceNode.connect(gainNode)
          gainNode.connect(ctx.destination)
        } catch {
          sourceNode = null
          gainNode = null
        }
      }

      const created: ManagedClipNode = {
        url,
        el,
        gainNode,
        sourceNode,
        pendingSeekSec: null,
        playInFlight: false,
        wasActive: false
      }

      el.addEventListener('loadedmetadata', () => {
        if (created.pendingSeekSec !== null) {
          const target = created.pendingSeekSec
          created.pendingSeekSec = null
          try {
            const safe =
              Number.isFinite(el.duration) && el.duration > 0
                ? Math.min(Math.max(0, el.duration - 0.01), target)
                : target
            el.currentTime = safe
          } catch {
            // ignore
          }
        }
      })

      pool.set(clip.id, created)
      return created
    }

    for (const track of p.tracks) {
      if (track.muted || (anySolo && !track.solo)) continue
      const trackVol = Math.max(0, Math.min(2, track.volume ?? 1))
      if (trackVol <= 0.001) continue

      for (const clip of track.clips) {
        if (clip.muted || clip.durationSec <= 0.05) continue
        const clipEnd = clip.startSec + clip.durationSec
        if (curSec < clip.startSec - 0.02 || curSec >= clipEnd - 0.01) continue

        const url = p.resolveMediaUrl(clip.relPath)
        if (!url) continue

        activeIds.add(clip.id)
        const node = getOrCreateNode(clip, url)
        const localOffset = Math.max(0, curSec - clip.startSec)
        const targetSrcTime = Math.max(0, (clip.trimStartSec || 0) + localOffset)

        const fadeIn =
          clip.fadeInSec > 0.01 ? Math.pow(Math.max(0, Math.min(1, localOffset / clip.fadeInSec)), 0.85) : 1
        const remain = Math.max(0, clip.durationSec - localOffset)
        const fadeOut =
          clip.fadeOutSec > 0.01 ? Math.pow(Math.max(0, Math.min(1, remain / clip.fadeOutSec)), 0.85) : 1
        const effGain = p.masterMuted
          ? 0
          : Math.max(0, Math.min(2, (clip.volume ?? 1) * trackVol * p.masterVolume * fadeIn * fadeOut))

        if (node.gainNode && ctxRef.current) {
          if (!node.wasActive) {
            node.gainNode.gain.cancelScheduledValues(ctxRef.current.currentTime)
            node.gainNode.gain.setValueAtTime(effGain, ctxRef.current.currentTime)
          } else {
            node.gainNode.gain.setTargetAtTime(effGain, ctxRef.current.currentTime, 0.015)
          }
          node.el.volume = 1
          node.el.muted = false
        } else {
          node.el.muted = p.masterMuted || effGain <= 0.001
          node.el.volume = Math.max(0, Math.min(1, effGain))
        }
        node.wasActive = true

        if (Math.abs(node.el.playbackRate - p.playbackRate) > 0.01) {
          node.el.playbackRate = p.playbackRate
        }

        // 等待元数据就绪后再定位与起播，防止冷音频每帧（60fps）重复触发 play() 风暴或从 0 秒爆音跳播
        if (node.el.readyState < 1) {
          node.pendingSeekSec = targetSrcTime
          continue
        }

        const drift = Math.abs((node.el.currentTime || 0) - targetSrcTime)
        if ((node.el.paused || drift > 0.18) && !node.el.seeking) {
          try {
            const safe =
              Number.isFinite(node.el.duration) && node.el.duration > 0
                ? Math.min(Math.max(0, node.el.duration - 0.01), targetSrcTime)
                : targetSrcTime
            node.el.currentTime = safe
          } catch {
            // ignore seek error
          }
        }
        if (node.el.paused && !node.playInFlight) {
          node.playInFlight = true
          void node.el
            .play()
            .catch(() => {})
            .finally(() => {
              node.playInFlight = false
            })
        }
      }
    }

    for (const [clipId, node] of pool.entries()) {
      if (!activeIds.has(clipId)) {
        node.wasActive = false
        node.pendingSeekSec = null
        if (!node.el.paused) node.el.pause()
      }
    }
  }, [ensureAudioContext])

  // 当播放开启且使用 getGlobalSec 时，用独立 RAF 循环同步多轨音频，完全不触发 React 渲染
  useEffect(() => {
    syncOnce()
    if (!active || !isPlaying || suspended || tracks.length === 0 || !getGlobalSec) return
    let rafId = 0
    const tick = () => {
      syncOnce()
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [active, isPlaying, suspended, tracks, playbackRate, masterMuted, masterVolume, globalSec, getGlobalSec, syncOnce])
}

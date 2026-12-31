import { useEffect, useState } from 'react'

/**
 * 内存级高清音频波形包络缓存：
 * 使用 Web Audio API 一次性解码真实音频 PCM 并提取 1000+ 档 RMS/Peak 融合包络，
 * 让剪映风格时间轴波形在任意缩放倍率下都保持锐利真实，绝不拉伸锯齿化。
 */
const MAX_CACHE_ENTRIES = 64
const TARGET_BUCKETS = 1200

const peakCache = new Map<string, Float32Array>()
const inFlight = new Map<string, Promise<Float32Array | null>>()

let fallbackDecodeCtx: AudioContext | null = null
let closeIdleTimer: ReturnType<typeof setTimeout> | null = null

function scheduleCloseFallbackCtx() {
  if (closeIdleTimer) clearTimeout(closeIdleTimer)
  closeIdleTimer = setTimeout(() => {
    closeIdleTimer = null
    if (inFlight.size > 0 || !fallbackDecodeCtx) return
    const ctx = fallbackDecodeCtx
    fallbackDecodeCtx = null
    void ctx.close().catch(() => {})
  }, 3000)
}

async function decodeAudioBuffer(buf: ArrayBuffer): Promise<AudioBuffer | null> {
  if (typeof window === 'undefined') return null
  const OfflineCtx =
    window.OfflineAudioContext ||
    (window as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext })
      .webkitOfflineAudioContext
  if (OfflineCtx) {
    try {
      const offline = new OfflineCtx(1, 1, 44100)
      return await offline.decodeAudioData(buf.slice(0))
    } catch {
      // fall through to short-lived AudioContext
    }
  }
  if (!fallbackDecodeCtx) {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return null
    try {
      fallbackDecodeCtx = new AudioCtx()
    } catch {
      return null
    }
  }
  if (closeIdleTimer) {
    clearTimeout(closeIdleTimer)
    closeIdleTimer = null
  }
  try {
    return await fallbackDecodeCtx.decodeAudioData(buf.slice(0))
  } finally {
    scheduleCloseFallbackCtx()
  }
}

function setCachedPeaks(url: string, data: Float32Array) {
  if (peakCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = peakCache.keys().next().value
    if (firstKey !== undefined) peakCache.delete(firstKey)
  }
  peakCache.set(url, data)
}

async function decodeUrlPeaks(url: string): Promise<Float32Array | null> {
  const cached = peakCache.get(url)
  if (cached) return cached

  const existing = inFlight.get(url)
  if (existing) return existing

  const task = (async (): Promise<Float32Array | null> => {
    try {
      const res = await fetch(url)
      if (!res.ok) return null
      const buf = await res.arrayBuffer()
      if (buf.byteLength < 64) return null

      const audioBuf = await decodeAudioBuffer(buf)
      if (!audioBuf) return null
      const channelCount = Math.max(1, audioBuf.numberOfChannels)
      const totalSamples = audioBuf.length
      if (totalSamples === 0) return null

      const buckets = Math.max(64, Math.min(TARGET_BUCKETS, Math.floor(totalSamples / 64) || 64))
      const channels: Float32Array[] = []
      for (let c = 0; c < channelCount; c++) {
        channels.push(audioBuf.getChannelData(c))
      }

      const raw = new Float32Array(buckets)
      let maxVal = 0.015
      const step = totalSamples / buckets

      for (let b = 0; b < buckets; b++) {
        const start = Math.floor(b * step)
        const end = Math.max(start + 1, Math.min(totalSamples, Math.floor((b + 1) * step)))
        const stride = Math.max(1, Math.floor((end - start) / 48))
        let peak = 0
        let sqSum = 0
        let cnt = 0
        for (let i = start; i < end; i += stride) {
          let mono = 0
          for (let c = 0; c < channelCount; c++) {
            mono += Math.abs(channels[c][i] || 0)
          }
          mono /= channelCount
          if (mono > peak) peak = mono
          sqSum += mono * mono
          cnt += 1
        }
        const rms = cnt > 0 ? Math.sqrt(sqSum / cnt) : 0
        const v = peak * 0.62 + rms * 0.38
        raw[b] = v
        if (v > maxVal) maxVal = v
      }

      const out = new Float32Array(buckets)
      for (let b = 0; b < buckets; b++) {
        const norm = Math.min(1, Math.max(0, raw[b] / maxVal))
        out[b] = Math.max(0.03, Math.min(1, Math.pow(norm, 0.8)))
      }

      setCachedPeaks(url, out)
      return out
    } catch {
      return null
    } finally {
      inFlight.delete(url)
    }
  })()

  inFlight.set(url, task)
  return task
}

export function useAudioWaveformPeaks(
  mediaUrl: string | undefined,
  fallbackPeaks?: number[]
): Float32Array | number[] | undefined {
  const [decoded, setDecoded] = useState<Float32Array | null>(() =>
    mediaUrl ? peakCache.get(mediaUrl) || null : null
  )

  useEffect(() => {
    if (!mediaUrl) {
      setDecoded(null)
      return
    }
    const hit = peakCache.get(mediaUrl)
    if (hit) {
      setDecoded(hit)
      return
    }
    let cancelled = false
    void decodeUrlPeaks(mediaUrl).then((res) => {
      if (!cancelled && res) setDecoded(res)
    })
    return () => {
      cancelled = true
    }
  }, [mediaUrl])

  return decoded ?? fallbackPeaks
}

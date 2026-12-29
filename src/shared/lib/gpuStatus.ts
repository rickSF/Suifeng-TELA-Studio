// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import { creationModelState } from '@/features/kit/models'
import type { DoctorReport, EngineStatus, JobProgressEvent } from '@/shared/types/director'

export interface GpuDisplayState {
  state: 'busy' | 'ready' | 'standby' | 'image' | 'missing'
  isBusy: boolean
  label: string
  shortLabel: string
  badgeVariant: 'accent' | 'success' | 'warning' | 'destructive'
  dotClass: string
  subLabel: string
  currentTask: string | null
  totalMb: number
  usedMb: number
  freeMb: number
  usedPct: number
  usedGb: string
  totalGb: string
  freeGb: string
  gpuUtilPct: number | null
}

export function resolveGpuDisplayState(
  engine: EngineStatus | null,
  doctor: DoctorReport | null,
  liveJobs: Record<string, JobProgressEvent>
): GpuDisplayState {
  const activeLiveJob = Object.values(liveJobs).find(
    (j) => j.status === 'queued' || j.status === 'in_progress' || j.status === 'saving'
  )
  const isBusy = Boolean(
    engine?.gpuBusy || (engine?.activeJobs ?? 0) > 0 || activeLiveJob
  )
  const currentTask =
    engine?.currentTask ||
    (activeLiveJob ? activeLiveJob.phaseLabel || activeLiveJob.shotTitle : null)

  const hasLiveVram = Boolean(engine && engine.vramTotalMb > 0)
  const totalMb = hasLiveVram ? engine!.vramTotalMb : (doctor?.vramTotalMb ?? 0)
  const usedMb = hasLiveVram
    ? engine!.vramUsedMb !== undefined &&
      (engine!.vramUsedMb > 0 || engine!.vramFreeMb === totalMb || engine!.vramFreeMb === 0)
      ? engine!.vramUsedMb
      : Math.max(0, totalMb - engine!.vramFreeMb)
    : Math.max(0, totalMb - (doctor?.vramFreeMb ?? 0))
  const freeMb = hasLiveVram
    ? engine!.vramFreeMb
    : (doctor?.vramFreeMb ?? Math.max(0, totalMb - usedMb))

  const usedPct = totalMb > 0 ? Math.min(100, Math.max(0, Math.round((usedMb / totalMb) * 100))) : 0
  const usedGb = (usedMb / 1024).toFixed(1)
  const totalGb = (totalMb / 1024).toFixed(0)
  const freeGb = (freeMb / 1024).toFixed(1)
  const gpuUtilPct =
    typeof engine?.gpuUtilPct === 'number' && Number.isFinite(engine.gpuUtilPct)
      ? Math.min(100, Math.max(0, Math.round(engine.gpuUtilPct)))
      : null

  if (isBusy) {
    return {
      state: 'busy',
      isBusy: true,
      label: '推理中',
      shortLabel: '推理中',
      badgeVariant: 'accent',
      dotClass: 'bg-blue-500 animate-pulse shadow-[0_0_8px_rgba(59,130,246,0.75)]',
      subLabel: currentTask || '正在执行生成任务',
      currentTask,
      totalMb,
      usedMb,
      freeMb,
      usedPct,
      usedGb,
      totalGb,
      freeGb,
      gpuUtilPct
    }
  }

  if (doctor && !doctor.inventory.videoReady) {
    const mode = creationModelState(doctor.inventory)
    const imageOnly = mode === 'image'
    return {
      state: imageOnly ? 'image' : 'missing',
      isBusy: false,
      label: imageOnly ? '生图模型齐全' : '缺模型',
      shortLabel: imageOnly ? '生图模型齐全' : '缺模型',
      badgeVariant: imageOnly ? 'success' : 'destructive',
      dotClass: imageOnly ? 'bg-emerald-500' : 'bg-rose-500',
      subLabel: imageOnly ? '仅在制作视频时才需补齐视频模型' : '请选择要使用的图片或视频模型',
      currentTask: null,
      totalMb,
      usedMb,
      freeMb,
      usedPct,
      usedGb,
      totalGb,
      freeGb,
      gpuUtilPct
    }
  }

  if (engine?.running) {
    return {
      state: 'ready',
      isBusy: false,
      label: '已就绪',
      shortLabel: '就绪',
      badgeVariant: 'success',
      dotClass: 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.65)]',
      subLabel: engine.vramLoaded ? '服务常驻 · 权重在显存中' : '服务常驻 · 随时响应',
      currentTask: null,
      totalMb,
      usedMb,
      freeMb,
      usedPct,
      usedGb,
      totalGb,
      freeGb,
      gpuUtilPct
    }
  }

  return {
    state: 'standby',
    isBusy: false,
    label: '待机',
    shortLabel: '待机',
    badgeVariant: 'warning',
    dotClass: 'bg-amber-500',
    subLabel: '空闲低功耗 · 生成时自动拉起',
    currentTask: null,
    totalMb,
    usedMb,
    freeMb,
    usedPct,
    usedGb,
    totalGb,
    freeGb,
    gpuUtilPct
  }
}

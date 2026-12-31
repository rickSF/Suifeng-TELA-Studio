import React, { useEffect, useState } from 'react'
import {
  IconAdjustments,
  IconBolt,
  IconCpu,
  IconRotateClockwise,
  IconTimeline
} from '@tabler/icons-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input, Textarea } from '@/components/ui/input'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue, Slider } from '@/components/ui/controls'
import { Switch } from '@/components/ui/primitives'
import { detectMatchingPreset, QUALITY_PRESETS } from '@/shared/lib/directorHelpers'
import { useStudioStore } from '@/stores/useStudioStore'
import { cn } from '@/lib/utils'

interface Props {
  open: boolean
  onOpenChange: (open: boolean) => void
  onResetLayout: () => void
}

const VALID_SAMPLERS = new Set([
  'euler',
  'lcm',
  'res_2s',
  'dpmpp_2m',
  'euler_ancestral',
  'res_multistep'
])

/** 允许清空重输并在失焦/回车时严格钳制上下限的数值输入框 */
const ClampedNumberInput: React.FC<{
  value: number
  min: number
  max: number
  step?: number
  integer?: boolean
  disabled?: boolean
  onCommit: (val: number) => void
  className?: string
}> = ({ value, min, max, step = 1, integer = false, disabled = false, onCommit, className }) => {
  const [draft, setDraft] = useState(String(value))
  const [focused, setFocused] = useState(false)

  useEffect(() => {
    if (!focused) setDraft(String(value))
  }, [value, focused])

  const commit = (rawStr: string) => {
    const trimmed = rawStr.trim()
    if (!trimmed) {
      setDraft(String(value))
      return
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) {
      setDraft(String(value))
      return
    }
    const clamped = Math.max(min, Math.min(max, integer ? Math.round(parsed) : Number(parsed.toFixed(2))))
    setDraft(String(clamped))
    if (clamped !== value) onCommit(clamped)
  }

  return (
    <Input
      type="number"
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      value={focused ? draft : String(value)}
      onFocus={() => {
        setFocused(true)
        setDraft(String(value))
      }}
      onChange={(e) => {
        const raw = e.target.value
        setDraft(raw)
        const trimmed = raw.trim()
        if (!trimmed) return
        const parsed = Number(trimmed)
        if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
          onCommit(integer ? Math.round(parsed) : Number(parsed.toFixed(2)))
        }
      }}
      onBlur={() => {
        setFocused(false)
        commit(draft)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.currentTarget.blur()
        }
      }}
      className={className}
    />
  )
}

/**
 * 居中弹窗式高级渲染参数面板（不遮挡镜头检视器）。
 */
export const DirectorAdvancedSheet: React.FC<Props> = ({ open, onOpenChange, onResetLayout }) => {
  const project = useStudioStore((s) => s.activeProject)
  const doctor = useStudioStore((s) => s.doctor)
  const updateProject = useStudioStore((s) => s.updateProject)

  if (!project) return null
  const pipe = project.pipeline
  const inv = doctor?.inventory
  // 过滤掉仅生图模型（Ideogram / H3-Image）和专用 Viggle Remake 权重，防止用户误选为视频主模型
  const diffusionModels = (inv?.diffusionModels || []).filter((m) => {
    const low = m.toLowerCase()
    return (
      !low.includes('ideogram') &&
      !low.includes('h3_image') &&
      !low.includes('h3-image') &&
      !low.includes('viggle_remake') &&
      !low.includes('viggle-remake')
    )
  })
  const currentSampler = VALID_SAMPLERS.has(pipe.sampler) ? pipe.sampler : 'euler'
  const activePresetKey =
    pipe.preset === 'custom' ? 'custom' : detectMatchingPreset(pipe)

  const applyPreset = (key: (typeof QUALITY_PRESETS)[number]['key']) => {
    const found = QUALITY_PRESETS.find((q) => q.key === key)
    if (!found) return
    updateProject((p) => ({
      ...p,
      pipeline: { ...p.pipeline, ...found.patch }
    }))
  }

  const patchPipe = (patch: Partial<typeof pipe>) => {
    updateProject((p) => {
      const next = { ...p.pipeline, ...patch }
      // 防止同时开启光谱加速与 LiteCa 步数缓存导致轨迹漂移
      if (patch.spectralMode && patch.spectralMode !== 'off' && next.stepCache === 'liteca') {
        next.stepCache = 'off'
      } else if (patch.stepCache === 'liteca' && next.spectralMode !== 'off') {
        next.spectralMode = 'off'
      }
      next.preset = detectMatchingPreset(next)
      return {
        ...p,
        pipeline: next
      }
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[86vh] flex flex-col gap-0 p-0 overflow-hidden">
        <DialogHeader className="border-b border-[var(--studio-border)] px-6 py-4 pr-12">
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-blue-500/12 text-[var(--studio-accent)]">
                <IconAdjustments className="size-5" />
              </div>
              <div className="min-w-0">
                <DialogTitle>出片模式与高级参数</DialogTitle>
                <DialogDescription>
                  选择预设自动填充推荐参数；手动修改后自动切换为「自定义」，点任一预设即可切回
                </DialogDescription>
              </div>
            </div>

            {/* 顶部模式快速切换栏 */}
            <div className="flex flex-wrap items-center gap-1.5">
              {QUALITY_PRESETS.map((q) => {
                const active = activePresetKey === q.key
                return (
                  <button
                    key={q.key}
                    type="button"
                    onClick={() => applyPreset(q.key)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold transition cursor-pointer',
                      active
                        ? 'border-[var(--studio-accent)] bg-[var(--studio-accent)] text-white shadow-xs'
                        : 'border-[var(--studio-border)] bg-[var(--studio-surface-2)] text-foreground hover:border-[var(--studio-accent)]/60'
                    )}
                  >
                    <span>{q.label}</span>
                    <span
                      className={cn(
                        'font-mono text-[10.5px]',
                        active ? 'opacity-90' : 'text-muted-foreground'
                      )}
                    >
                      {q.summary}
                    </span>
                  </button>
                )
              })}
              {activePresetKey === 'custom' && (
                <span className="inline-flex items-center rounded-full border border-[var(--studio-accent)]/50 bg-blue-500/10 px-3 py-1 text-xs font-semibold text-[var(--studio-accent)]">
                  自定义
                </span>
              )}
            </div>
          </div>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto p-6 grid grid-cols-1 md:grid-cols-2 gap-5 text-sm">
          {/* 左列：采样、负向词与随机种子 */}
          <div className="flex flex-col gap-4 rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/35 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-foreground">
                <IconAdjustments className="size-4.5 text-[var(--studio-accent)]" />
                采样与种子控制
              </span>
              {pipe.useTurboLora && (
                <Badge variant="secondary" className="text-[11px]">
                  极速模式自动 CFG=1.0
                </Badge>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1.5">
                <span className="text-[13px] font-medium text-foreground">采样步数</span>
                <ClampedNumberInput
                  min={2}
                  max={50}
                  integer
                  value={pipe.steps}
                  onCommit={(v) => patchPipe({ steps: v })}
                  className="tabular-nums"
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-[13px] font-medium text-foreground">引导强度 (CFG)</span>
                <ClampedNumberInput
                  step={0.5}
                  min={1}
                  max={12}
                  disabled={pipe.useTurboLora}
                  value={pipe.useTurboLora ? 1.0 : pipe.cfg}
                  onCommit={(v) => patchPipe({ cfg: v })}
                  className="tabular-nums"
                />
              </label>
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium text-foreground">采样器算法</span>
              <Select value={currentSampler} onValueChange={(v) => patchPipe({ sampler: v })}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="euler">Euler（标准通用推荐）</SelectItem>
                    <SelectItem value="lcm">LCM（Pika 6 步极速专用）</SelectItem>
                    <SelectItem value="res_2s">RES 2S（高阶二阶求解器）</SelectItem>
                    <SelectItem value="dpmpp_2m">DPM++ 2M（多步确定性）</SelectItem>
                    <SelectItem value="res_multistep">RES Multistep（指数多步）</SelectItem>
                    <SelectItem value="euler_ancestral">Euler Ancestral（随机采样）</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </label>

            <label className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-medium text-foreground">负向提示词</span>
                <span className="text-[11px] text-muted-foreground">CFG &gt; 1.0 时自动生效</span>
              </div>
              <Textarea
                rows={2}
                value={pipe.negativePrompt || ''}
                onChange={(e) => patchPipe({ negativePrompt: e.target.value })}
                placeholder="留空将自动使用内置画质保护负向词（去模糊、去畸变、去抖动与水印）"
                className="min-h-[66px] text-[13.5px]"
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-medium text-foreground">随机种子（选填）</span>
                {!pipe.autoRandomSeed && pipe.seed >= 0 ? (
                  <button
                    type="button"
                    onClick={() => patchPipe({ autoRandomSeed: true, seed: -1 })}
                    className="text-xs text-[var(--studio-accent)] hover:underline cursor-pointer"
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
                value={pipe.autoRandomSeed || pipe.seed < 0 ? '' : String(pipe.seed)}
                placeholder="留空则每次始终随机"
                onChange={(e) => {
                  const raw = e.target.value.trim()
                  if (!raw) {
                    patchPipe({ autoRandomSeed: true, seed: -1 })
                    return
                  }
                  const n = Math.floor(Number(raw))
                  if (Number.isFinite(n) && n >= 0) {
                    patchPipe({ autoRandomSeed: false, seed: n })
                  }
                }}
                className="tabular-nums"
              />
            </label>
          </div>

          {/* 右列：引擎加速与超清 */}
          <div className="flex flex-col gap-4 rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/35 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <IconBolt className="size-4.5 text-[var(--studio-accent)]" />
              加速引擎与超清放大
            </div>

            <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface)] px-3.5 py-2.5">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-[13.5px] font-medium text-foreground">启用极速蒸馏加速</div>
                  <div className="text-xs text-muted-foreground">6–8 步极速预览验证</div>
                </div>
                <Switch
                  checked={pipe.useTurboLora}
                  onCheckedChange={(checked) =>
                    patchPipe({
                      useTurboLora: checked,
                      cfg: checked ? 1.0 : Math.max(3.5, pipe.cfg),
                      steps: checked ? 6 : Math.max(20, pipe.steps),
                      sampler: checked ? 'lcm' : 'euler'
                    })
                  }
                />
              </div>
              {pipe.useTurboLora && (
                <>
                  <label className="flex flex-col gap-1 pt-1">
                    <span className="text-xs text-muted-foreground">极速加速引擎</span>
                    <Select
                      value={pipe.turboEngine || 'auto'}
                      onValueChange={(v) => {
                        const eng = v as NonNullable<typeof pipe.turboEngine>
                        const recSteps =
                          eng === 'pih3_2step'
                            ? 2
                            : eng === 'pih3_4step' || eng === 'anyflow2'
                              ? 4
                              : eng === 'fasth3'
                                ? 8
                                : 6
                        patchPipe({ turboEngine: eng, steps: recSteps })
                      }}
                    >
                      <SelectTrigger className="h-8.5 text-[13px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="auto">默认推荐（Pika 6步 / FL2V 8步）</SelectItem>
                          <SelectItem value="anyflow2" disabled={Boolean(inv && !inv.hasAnyflow2)}>
                            AnyFlow 2.0 · 4 步极速{inv && !inv.hasAnyflow2 ? '（未安装）' : ''}
                          </SelectItem>
                          <SelectItem value="pih3_4step" disabled={Boolean(inv && !inv.hasPih34step)}>
                            π-H3 1.5 · 4 步 DWD（≤15s）{inv && !inv.hasPih34step ? '（未安装）' : ''}
                          </SelectItem>
                          <SelectItem value="pih3_2step" disabled={Boolean(inv && !inv.hasPih32step)}>
                            π-H3 1.5 · 2 步 DWD（≤15s）{inv && !inv.hasPih32step ? '（未安装）' : ''}
                          </SelectItem>
                          <SelectItem value="fasth3" disabled={Boolean(inv && !inv.hasFasth3)}>
                            FastH3 OmniRef · 8 步一体化{inv && !inv.hasFasth3 ? '（未安装）' : ''}
                          </SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </label>
                  <div className="flex flex-col gap-1 pt-1">
                    <div className="flex justify-between text-xs text-muted-foreground">
                      <span>加速权重强度</span>
                      <span className="font-mono tabular-nums text-foreground">
                        {pipe.turboStrength.toFixed(2)}
                      </span>
                    </div>
                    <Slider
                      min={0.4}
                      max={1.5}
                      step={0.05}
                      value={[pipe.turboStrength]}
                      onValueChange={([v]) => patchPipe({ turboStrength: v })}
                    />
                  </div>
                </>
              )}
            </div>

            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium text-foreground">细节增强加速模式</span>
              <Select
                value={pipe.spectralMode}
                onValueChange={(v) => patchPipe({ spectralMode: v as typeof pipe.spectralMode })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="off">关闭（标准全频采样）</SelectItem>
                    <SelectItem value="on">均衡细节增强</SelectItem>
                    <SelectItem value="speed">极速细节增强</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium text-foreground">多步特征缓存</span>
              <Select
                value={pipe.stepCache}
                onValueChange={(v) => patchPipe({ stepCache: v as typeof pipe.stepCache })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="off">关闭</SelectItem>
                    <SelectItem value="liteca">LiteCa 智能步数缓存（推荐 ≥10 步）</SelectItem>
                    <SelectItem value="tea">TeaCache 动态缓存</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium text-foreground">出片后自动超清放大</span>
              <Select
                value={pipe.upscaler}
                onValueChange={(v) => patchPipe({ upscaler: v as typeof pipe.upscaler })}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="none">不放大</SelectItem>
                    <SelectItem value="relayvsr" disabled={Boolean(inv && !inv.hasRelayvsr)}>
                      RelayVSR 极速 2x 超清{inv && !inv.hasRelayvsr ? '（未安装）' : ''}
                    </SelectItem>
                    <SelectItem value="relayvsr-x4" disabled={Boolean(inv && !inv.hasRelayvsrX4)}>
                      RelayVSR 极速 4x 超清{inv && !inv.hasRelayvsrX4 ? '（未安装）' : ''}
                    </SelectItem>
                    <SelectItem value="seedvr2" disabled={Boolean(inv && !inv.hasSeedvr23b && !inv.hasSeedvr2)}>
                      SeedVR2 3B 质感 2x 超清{inv && !inv.hasSeedvr23b && !inv.hasSeedvr2 ? '（未安装）' : ''}
                    </SelectItem>
                    <SelectItem value="seedvr2-7b" disabled={Boolean(inv && !inv.hasSeedvr27b)}>
                      SeedVR2 7B Sharp 旗舰 2x 超清{inv && !inv.hasSeedvr27b ? '（未安装）' : ''}
                    </SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </label>

            {inv?.hasLatentUpscaler3d && (
              <label className="flex flex-col gap-1.5">
                <span className="text-[13px] font-medium text-foreground">潜空间 3D 2x 精修</span>
                <Select
                  value={pipe.latentUpscaler || 'none'}
                  onValueChange={(v) =>
                    patchPipe({ latentUpscaler: v as NonNullable<typeof pipe.latentUpscaler> })
                  }
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="none">关闭</SelectItem>
                      <SelectItem value="h3_3d">H3 Latent 3D 2x（两阶段潜空间精修）</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </label>
            )}

            {inv?.hasCodecopsd && (
              <div className="flex items-center justify-between rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface)] px-3.5 py-2.5">
                <div>
                  <div className="text-[13.5px] font-medium text-foreground">视频参考加速 (CodecOPSD)</div>
                  <div className="text-xs text-muted-foreground">使用参考视频时压缩视觉词元提速</div>
                </div>
                <Switch
                  checked={Boolean(pipe.codecOpsd)}
                  onCheckedChange={(checked) => patchPipe({ codecOpsd: checked })}
                />
              </div>
            )}
          </div>

          {/* 底部左：主模型指定 */}
          {diffusionModels.length > 0 && (
            <div className="flex flex-col gap-3.5 rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/35 p-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <IconCpu className="size-4.5 text-[var(--studio-accent)]" />
                主模型权重指定
              </div>
              <label className="flex flex-col gap-1.5">
                <span className="text-[13px] font-medium text-foreground">参考主体 / 重绘主模型</span>
                <Select
                  value={pipe.ref2vaModel || '__auto__'}
                  onValueChange={(v) => patchPipe({ ref2vaModel: v === '__auto__' ? null : v })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="__auto__">自动选择最佳权重</SelectItem>
                      {diffusionModels.map((m) => (
                        <SelectItem key={m} value={m}>
                          {m}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-[13px] font-medium text-foreground">文生 / 首尾帧主模型</span>
                <Select
                  value={pipe.fl2vaModel || '__auto__'}
                  onValueChange={(v) => patchPipe({ fl2vaModel: v === '__auto__' ? null : v })}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="__auto__">自动选择最佳权重</SelectItem>
                      {diffusionModels.map((m) => (
                        <SelectItem key={m} value={m}>
                          {m}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </label>
            </div>
          )}

          {/* 底部右：超长镜滑窗 */}
          <div className="flex flex-col gap-3.5 rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/35 p-4">
            <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <IconTimeline className="size-4.5 text-[var(--studio-accent)]" />
              超长镜滑窗生成（选填）
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="flex flex-col gap-1.5">
                <span className="text-[13px] font-medium text-foreground">单窗帧数（0=自动）</span>
                <ClampedNumberInput
                  min={0}
                  max={362}
                  integer
                  value={pipe.windowFrames}
                  onCommit={(v) => patchPipe({ windowFrames: v })}
                  className="tabular-nums"
                />
              </label>
              <label className="flex flex-col gap-1.5">
                <span className="text-[13px] font-medium text-foreground">窗口重叠帧</span>
                <ClampedNumberInput
                  min={0}
                  max={60}
                  integer
                  value={pipe.windowOverlap}
                  onCommit={(v) => patchPipe({ windowOverlap: v })}
                  className="tabular-nums"
                />
              </label>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              单镜超过 15 秒自动开启滑窗分段（最长支持 30 秒），填 0 由系统默认管理。
            </p>
          </div>
        </div>

        <DialogFooter className="border-t border-[var(--studio-border)] px-6 py-3.5 justify-between sm:justify-between">
          <Button
            variant="outline"
            onClick={() => {
              onResetLayout()
              onOpenChange(false)
            }}
          >
            <IconRotateClockwise className="size-4" />
            重置工作台分栏宽度
          </Button>
          <Button onClick={() => onOpenChange(false)}>完成</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

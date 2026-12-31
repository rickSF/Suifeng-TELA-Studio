import { CloudSettings } from '@/features/kit/CloudProviders'
import { isCloud, isXgcClient } from '@/shared/lib/compute'
// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import React, { useEffect, useRef, useState } from 'react'
import {
  IconCheck,
  IconCloud,
  IconCopy,
  IconCpu,
  IconFolderOpen,
  IconMoon,
  IconPalette,
  IconPlayerPlay,
  IconPlayerStop,
  IconPlugConnected,
  IconRefresh,
  IconShieldCheck,
  IconSun,
  IconTerminal2,
  IconTrash
} from '@tabler/icons-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/controls'
import { McpSettingsSection } from '@/features/settings/McpSettingsSection'
import { formatBytes } from '@/shared/lib/directorHelpers'
import { copyTextToClipboard, isTauriRuntime, telaApi } from '@/shared/lib/telaBridge'
import { useStudioStore } from '@/stores/useStudioStore'
import type { LicenseBundle, StorageDiagnostics } from '@/shared/types/director'
import type { ThemeMode } from '@/hooks/useTheme'
import { cn } from '@/lib/utils'

interface Props {
  theme: ThemeMode
  onSetTheme: (mode: ThemeMode) => void
}

type SettingsAnchor = 'xgc' | 'appearance' | 'performance' | 'mcp' | 'storage' | 'diagnostics' | 'licenses'

const ANCHOR_ITEMS: Array<{
  key: SettingsAnchor
  label: string
  desc: string
  icon: React.ReactNode
}> = [
  { key: 'appearance', label: '外观与通用', desc: '深浅主题与下载源', icon: <IconPalette className="size-4.5" /> },
  ...(isXgcClient() ? [{ key: 'xgc' as const, label: '云端算力', desc: '仙宫云与晨羽智云', icon: <IconCloud className="size-4.5" /> }] : []),
  { key: 'performance', label: '显存与性能', desc: 'VRAM 预算与量化精度', icon: <IconCpu className="size-4.5" /> },
  { key: 'mcp', label: 'MCP 服务', desc: '开放导演台给外部 AI', icon: <IconPlugConnected className="size-4.5" /> },
  { key: 'storage', label: '存储与目录', desc: '便携隔离路径管理', icon: <IconFolderOpen className="size-4.5" /> },
  { key: 'diagnostics', label: '运行诊断', desc: '引擎控制与实时日志', icon: <IconTerminal2 className="size-4.5" /> },
  { key: 'licenses', label: '开源许可', desc: 'BSL 1.1 与第三方声明', icon: <IconShieldCheck className="size-4.5" /> }
]

export const SettingsView: React.FC<Props> = ({ theme, onSetTheme }) => {
  const config = useStudioStore((s) => s.config)
  const paths = useStudioStore((s) => s.paths)
  const engine = useStudioStore((s) => s.engine)
  const doctor = useStudioStore((s) => s.doctor)
  const saveConfig = useStudioStore((s) => s.saveConfig)
  const startEngine = useStudioStore((s) => s.startEngine)
  const restartEngine = useStudioStore((s) => s.restartEngine)
  const stopEngine = useStudioStore((s) => s.stopEngine)
  const freeVram = useStudioStore((s) => s.freeVram)
  const refreshEngineStatus = useStudioStore((s) => s.refreshEngineStatus)
  const refreshDoctor = useStudioStore((s) => s.refreshDoctor)
  const pushToast = useStudioStore((s) => s.pushToast)

  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const sectionRefs = useRef<Record<SettingsAnchor, HTMLElement | null>>({
    appearance: null,
    xgc: null,
    performance: null,
    mcp: null,
    storage: null,
    diagnostics: null,
    licenses: null
  })
  const clickLockUntilRef = useRef(0)

  const [activeAnchor, setActiveAnchor] = useState<SettingsAnchor>('appearance')
  const [vramBudget, setVramBudget] = useState(config?.vramBudget || 'auto')
  const [ramBudget, setRamBudget] = useState(config?.ramBudget || 'auto')
  const [quantProfile, setQuantProfile] = useState(config?.quantProfile || 'auto')
  const [videoVaePrecision, setVideoVaePrecision] = useState(config?.videoVaePrecision || 'auto')
  const [idleUnload, setIdleUnload] = useState(String(config?.idleUnloadSeconds ?? 300))
  const [saving, setSaving] = useState(false)
  const [engineBusy, setEngineBusy] = useState(false)
  const [licenses, setLicenses] = useState<LicenseBundle | null>(null)
  const [licenseTab, setLicenseTab] = useState<'tela' | 'third'>('tela')
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [storageDiag, setStorageDiag] = useState<StorageDiagnostics | null>(null)
  const [cleaningCache, setCleaningCache] = useState(false)
  const isDesktop = isTauriRuntime()

  const refreshStorageDiag = async () => {
    try {
      const diag = await telaApi.getStorageDiagnostics()
      setStorageDiag(diag)
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    if (config) {
      setVramBudget(config.vramBudget)
      setRamBudget(config.ramBudget)
      setQuantProfile(config.quantProfile)
      setVideoVaePrecision(config.videoVaePrecision || 'auto')
      setIdleUnload(String(config.idleUnloadSeconds))
    }
  }, [config])

  useEffect(() => {
    void telaApi.readLicenseNotices().then(setLicenses).catch(() => {})
    void refreshStorageDiag()
  }, [])

  // 左侧菜单仅作锚点跳转，滚动右侧内容时自动同步高亮
  const handleScroll = () => {
    if (Date.now() < clickLockUntilRef.current) return
    const container = scrollContainerRef.current
    if (!container) return

    const { scrollTop, scrollHeight, clientHeight } = container
    if (scrollTop + clientHeight >= scrollHeight - 28) {
      setActiveAnchor('licenses')
      return
    }

    const containerTop = container.getBoundingClientRect().top
    let current: SettingsAnchor = 'appearance'
    for (const item of ANCHOR_ITEMS) {
      const el = sectionRefs.current[item.key]
      if (!el) continue
      const relTop = el.getBoundingClientRect().top - containerTop
      if (relTop <= 110) {
        current = item.key
      }
    }
    setActiveAnchor(current)
  }

  const jumpToSection = (key: SettingsAnchor) => {
    setActiveAnchor(key)
    clickLockUntilRef.current = Date.now() + 650
    const container = scrollContainerRef.current
    const el = sectionRefs.current[key]
    if (!container || !el) return
    const targetTop =
      container.scrollTop + (el.getBoundingClientRect().top - container.getBoundingClientRect().top) - 24
    container.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' })
  }

  const hasPerfChanges = Boolean(
    config &&
      (vramBudget !== config.vramBudget ||
        ramBudget !== config.ramBudget ||
        quantProfile !== config.quantProfile ||
        videoVaePrecision !== (config.videoVaePrecision || 'auto') ||
        String(config.idleUnloadSeconds) !== idleUnload)
  )

  const handleResetPerf = () => {
    if (!config) return
    setVramBudget(config.vramBudget)
    setRamBudget(config.ramBudget)
    setQuantProfile(config.quantProfile)
    setVideoVaePrecision(config.videoVaePrecision || 'auto')
    setIdleUnload(String(config.idleUnloadSeconds))
  }

  const handleApplyAndRestart = async () => {
    setSaving(true)
    try {
      await saveConfig(
        {
          vramBudget,
          ramBudget,
          quantProfile,
          videoVaePrecision,
          idleUnloadSeconds: Number(idleUnload) || 0
        },
        { skipEngineRestart: true }
      )
      if (doctor?.ok || engine?.running) {
        const nextEngine = await telaApi.engineRestart()
        useStudioStore.setState({ engine: nextEngine })
        pushToast('success', '硬件性能配置已保存并热重启生效')
      } else {
        pushToast('success', '硬件性能配置已保存，配置核心模型后将自动生效')
      }
    } catch (err) {
      pushToast('error', String(err))
    } finally {
      setSaving(false)
    }
  }

  const handleEngineAction = async (fn: () => Promise<void>) => {
    if (engineBusy) return
    setEngineBusy(true)
    try {
      await fn()
    } finally {
      setEngineBusy(false)
    }
  }

  const handleCopy = (key: string, text: string) => {
    void copyTextToClipboard(text).then((ok) => {
      if (!ok) {
        pushToast('error', '复制失败，请手动选中复制')
        return
      }
      setCopiedKey(key)
      pushToast('success', '已复制到剪贴板')
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600)
    })
  }

  const handleCleanupCaches = async (stopEngineFirst: boolean) => {
    setCleaningCache(true)
    try {
      const res = await telaApi.cleanupTempCaches(stopEngineFirst)
      await Promise.all([refreshStorageDiag(), refreshEngineStatus()])
      if (res.freedBytes > 0) {
        pushToast(
          'success',
          `已清理 ${formatBytes(res.freedBytes)} 临时缓存${res.stoppedEngine ? '（已停止闲置引擎释放溢写文件）' : ''}`
        )
      } else if (res.skippedActiveSpill) {
        pushToast('info', '推理引擎运行中，溢写缓存正被占用；请点击「停引擎并回收溢写」')
      } else {
        pushToast('info', '暂无可清理的临时缓存')
      }
    } catch (err) {
      pushToast('error', String(err))
    } finally {
      setCleaningCache(false)
    }
  }

  return (
    <div
      ref={scrollContainerRef}
      onScroll={handleScroll}
      className="studio-stage-bg flex-1 min-w-0 h-full overflow-y-auto px-8 py-7 scroll-smooth"
    >
      <div className="mx-auto max-w-[1440px] flex items-start gap-7 pb-16">
        {/* 左侧吸顶锚点目录（不切页，平滑滚动定位，与全部项目/模型中心/关于页等宽对齐） */}
        <aside className="sticky top-0 flex w-58 shrink-0 flex-col rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface)]/85 p-3.5 shadow-2xs">
          <div className="px-2 pb-3">
            <h1 className="text-lg font-bold tracking-tight text-foreground">系统设置</h1>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {!isDesktop
                ? '云端 WebUI 模式'
                : paths?.portable
                  ? '便携模式 · 本地配置'
                  : '开发模式 · 本地配置'}
            </p>
          </div>

          <nav className="flex flex-col gap-1">
            {ANCHOR_ITEMS.map((item) => {
              const active = activeAnchor === item.key
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => jumpToSection(item.key)}
                  className={cn(
                    'flex items-center gap-3 rounded-xl px-3 py-2.5 text-left transition cursor-pointer',
                    active
                      ? 'bg-[var(--studio-surface-2)] text-foreground shadow-[inset_0_0_0_1px_var(--studio-border)]'
                      : 'text-muted-foreground hover:bg-[var(--studio-surface-2)]/55 hover:text-foreground'
                  )}
                >
                  <span className={cn(active ? 'text-[var(--studio-accent)]' : 'opacity-75')}>
                    {item.icon}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 text-[14px] font-semibold">
                      <span>{item.label}</span>
                      {item.key === 'performance' && hasPerfChanges && (
                        <span className="size-2 rounded-full bg-[var(--studio-accent)]" />
                      )}
                    </div>
                    <div className="truncate text-[11.5px] text-muted-foreground">{item.desc}</div>
                  </div>
                </button>
              )
            })}
          </nav>
        </aside>

        {/* 右侧整体配置画布 */}
        <div className="flex-1 min-w-0 flex flex-col gap-10">
          {/* 1. 外观与通用 */}
          <section
            ref={(el) => {
              sectionRefs.current.appearance = el
            }}
            className="flex flex-col gap-4"
          >
            <div>
              <h2 className="text-xl font-bold tracking-tight text-foreground">外观与通用</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                即时切换工作台配色主题与默认模型下载源
              </p>
            </div>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">界面外观主题</CardTitle>
                <CardDescription>极简浅白画廊与低眩光暗黑影棚，全局无缝同步</CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {(
                  [
                    {
                      key: 'light' as const,
                      title: '极简浅白（Light）',
                      desc: '明亮通透的专业创作台风格',
                      icon: <IconSun className="size-4.5" />,
                      previewBg: 'bg-[#f6f7f9]',
                      previewBar: 'bg-white border-black/10',
                      previewPill: 'bg-[#111318]'
                    },
                    {
                      key: 'dark' as const,
                      title: '暗黑影棚（Dark）',
                      desc: '专注审片与校色的影院级暗色',
                      icon: <IconMoon className="size-4.5" />,
                      previewBg: 'bg-[#06080c]',
                      previewBar: 'bg-[#11141c] border-white/10',
                      previewPill: 'bg-white'
                    }
                  ] as const
                ).map((opt) => {
                  const active = theme === opt.key
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      onClick={() => onSetTheme(opt.key)}
                      className={cn(
                        'flex flex-col gap-3 rounded-2xl border p-4 text-left transition cursor-pointer',
                        active
                          ? 'border-[var(--studio-accent)] ring-2 ring-blue-500/20'
                          : 'border-[var(--studio-border)] hover:border-[var(--studio-border-strong)]'
                      )}
                    >
                      <div
                        className={cn(
                          'h-16 w-full rounded-xl border border-[var(--studio-border)] p-2.5 flex flex-col justify-between',
                          opt.previewBg
                        )}
                      >
                        <div
                          className={cn(
                            'h-3.5 w-full rounded border flex items-center justify-between px-2',
                            opt.previewBar
                          )}
                        >
                          <span className="h-1.5 w-10 rounded-full bg-current opacity-20" />
                          <span className={cn('h-1.5 w-6 rounded-full', opt.previewPill)} />
                        </div>
                        <div className="flex gap-2 flex-1 mt-1.5">
                          <div className={cn('w-7 rounded border', opt.previewBar)} />
                          <div className="flex-1 rounded bg-blue-500/15" />
                          <div className={cn('w-9 rounded border', opt.previewBar)} />
                        </div>
                      </div>
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="flex items-center gap-2 text-[15px] font-semibold text-foreground">
                            {opt.icon}
                            {opt.title}
                          </div>
                          <div className="text-xs text-muted-foreground mt-0.5">{opt.desc}</div>
                        </div>
                        {active && <Badge variant="accent">当前</Badge>}
                      </div>
                    </button>
                  )
                })}
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-5 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="text-[15px] font-semibold text-foreground">模型直连下载偏好</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    模型中心优先提供夸克网盘。选择直连下载时使用此线路，支持断点续传和失败回退。
                  </div>
                </div>
                <Select
                  value={config?.downloadMirror || 'modelscope'}
                  onValueChange={async (v) => {
                    try {
                      await saveConfig({ downloadMirror: v })
                      pushToast('success', '默认下载源已更新')
                    } catch (err) {
                      pushToast('error', `更新下载源失败：${String(err).replace(/^Error:\s*/, '')}`)
                    }
                  }}
                >
                  <SelectTrigger className="w-56">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="modelscope">国内高速源 (ModelScope)</SelectItem>
                      <SelectItem value="hf-mirror">HF 镜像站 (hf-mirror)</SelectItem>
                      <SelectItem value="huggingface">官方源 (HuggingFace)</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </CardContent>
            </Card>
          </section>

          {isXgcClient() && <section ref={el => { sectionRefs.current.xgc = el }}>
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2"><IconCloud className="size-5" />云端算力</CardTitle>
                <CardDescription>选择平台。各平台独立保存凭据，切换平台不会自动购买算力。</CardDescription>
              </CardHeader>
              <CardContent><CloudSettings /></CardContent>
            </Card>
          </section>}

          {/* 2. 显存与性能 */}
          <section
            ref={(el) => {
              sectionRefs.current.performance = el
            }}
            className="flex flex-col gap-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-xl font-bold tracking-tight text-foreground">显存与推理性能</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  精准控制显存上限、推理精度与空闲自动回收策略
                </p>
              </div>
              {doctor && <Badge variant="accent">推荐：{doctor.recommendation.tierLabel}</Badge>}
            </div>

            <Card>
              <CardContent className="p-5 flex flex-col gap-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-[14.5px] font-semibold text-foreground">显存上限控制 (VRAM Budget)</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      按显卡显存流式调度，最低可压至 3–4 GB 不爆显存
                    </div>
                  </div>
                  <Select value={vramBudget} onValueChange={setVramBudget}>
                    <SelectTrigger className="w-56">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="auto">自动识别（推荐）</SelectItem>
                        <SelectItem value="24gb">24 GB 畅享模式</SelectItem>
                        <SelectItem value="16gb">16 GB 流畅模式</SelectItem>
                        <SelectItem value="12gb">12 GB 均衡模式</SelectItem>
                        <SelectItem value="8gb">8 GB 省显存模式</SelectItem>
                        <SelectItem value="6gb">6 GB 低显存模式</SelectItem>
                        <SelectItem value="4gb">4 GB 极限流式模式</SelectItem>
                        <SelectItem value="3gb">3 GB 极限流式模式</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-[14.5px] font-semibold text-foreground">推理量化精度</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      默认自动匹配权重。RTX 50 系支持 NVFP4。使用 INT4 或 NVFP4 时，RelayVSR 放大任务自动使用 INT8，保留全局设置。
                    </div>
                  </div>
                  <Select value={quantProfile} onValueChange={setQuantProfile}>
                    <SelectTrigger className="w-56">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="auto">随权重自动适配</SelectItem>
                        <SelectItem value="int8">INT8 高画质</SelectItem>
                        <SelectItem value="w4a8">INT4 省显存 (W4A8)</SelectItem>
                        <SelectItem value="nvfp4">RTX 50 系专属 (NVFP4)</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-[14.5px] font-semibold text-foreground">视频解码精度 (Video VAE)</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      FP16 高精解码可进一步抑制细节色带（需已安装 Video VAE FP16）
                    </div>
                  </div>
                  <Select value={videoVaePrecision} onValueChange={setVideoVaePrecision}>
                    <SelectTrigger className="w-56">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="auto">默认 INT8（推荐）</SelectItem>
                        <SelectItem
                          value="fp16"
                          disabled={Boolean(doctor && !doctor.inventory.hasVideoVaeFp16)}
                        >
                          FP16 高精解码{doctor && !doctor.inventory.hasVideoVaeFp16 ? '（未安装）' : ''}
                        </SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-[14.5px] font-semibold text-foreground">系统内存上限保护</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      内存紧张时启用磁盘流式溢写，防止系统卡死
                    </div>
                  </div>
                  <Select value={ramBudget} onValueChange={setRamBudget}>
                    <SelectTrigger className="w-56">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="auto">自动</SelectItem>
                        <SelectItem value="8gb">8 GB（启用硬盘缓存保护）</SelectItem>
                        <SelectItem value="16gb">16 GB</SelectItem>
                        <SelectItem value="32gb">32 GB</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="text-[14.5px] font-semibold text-foreground">空闲自动释放显存</div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      挂机空闲后自动退还 GPU 显存，下次点击生成秒级恢复
                    </div>
                  </div>
                  <Select value={idleUnload} onValueChange={setIdleUnload}>
                    <SelectTrigger className="w-56">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="120">空闲 2 分钟自动释放</SelectItem>
                        <SelectItem value="300">空闲 5 分钟自动释放（推荐）</SelectItem>
                        <SelectItem value="600">空闲 10 分钟自动释放</SelectItem>
                        <SelectItem value="0">常驻不自动释放</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
              </CardContent>
            </Card>

            <div
              className={cn(
                'flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-4 py-3 transition',
                hasPerfChanges
                  ? 'border-[var(--studio-accent)] bg-blue-500/8'
                  : 'border-[var(--studio-border)] bg-[var(--studio-surface)]'
              )}
            >
              <span className="text-sm text-foreground">
                {hasPerfChanges
                  ? '检测到未应用的性能参数修改，需保存并热重启引擎生效'
                  : '当前性能配置已与推理引擎同步'}
              </span>
              <div className="flex items-center gap-2">
                {hasPerfChanges && (
                  <Button variant="ghost" size="sm" onClick={handleResetPerf}>
                    撤销改动
                  </Button>
                )}
                <Button
                  size="pill"
                  disabled={saving || !hasPerfChanges}
                  onClick={() => void handleApplyAndRestart()}
                >
                  <IconRefresh className={cn(saving && 'animate-spin')} />
                  保存并热重启引擎
                </Button>
              </div>
            </div>
          </section>

          {/* 3. MCP 服务 */}
          <section
            ref={(el) => {
              sectionRefs.current.mcp = el
            }}
          >
            {isCloud() ? <p className="text-sm text-muted-foreground">云端算力连接期间不开放 MCP 管理。</p> : <McpSettingsSection />}
          </section>

          {/* 4. 存储与目录 */}
          {paths && (
            <section
              ref={(el) => {
                sectionRefs.current.storage = el
              }}
              className="flex flex-col gap-4"
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold tracking-tight text-foreground">
                    {isDesktop ? '存储与便携目录' : '存储目录与磁盘清理'}
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {isDesktop
                      ? '全部工程、素材、模型与缓存严格隔离在独立根目录，绝不写入系统 C 盘'
                      : '全部工程、素材、模型与缓存隔离在独立工作根目录，支持一键回收溢写与临时缓存'}
                  </p>
                </div>
                <Badge variant="success">
                  {!isDesktop ? '云端 WebUI' : paths.portable ? '绿色便携模式' : '开发模式'}
                </Badge>
              </div>

              {storageDiag && (
                <Card>
                  <CardContent className="p-4 flex flex-col gap-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground tabular-nums">
                        {storageDiag.diskAvailBytes !== null && storageDiag.diskTotalBytes !== null && (
                          <span>
                            磁盘可用{' '}
                            <strong className="font-mono text-foreground">
                              {formatBytes(storageDiag.diskAvailBytes)}
                            </strong>{' '}
                            / {formatBytes(storageDiag.diskTotalBytes)}
                          </span>
                        )}
                        <span>
                          模型权重{' '}
                          <strong className="font-mono text-foreground">
                            {formatBytes(storageDiag.modelsBytes)}
                          </strong>
                        </span>
                        <span>
                          可清理临时缓存{' '}
                          <strong className="font-mono text-foreground">
                            {formatBytes(storageDiag.reclaimableBytes)}
                          </strong>
                          {storageDiag.spillBytes > 0
                            ? `（含溢写 ${formatBytes(storageDiag.spillBytes)}）`
                            : ''}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={cleaningCache}
                          onClick={() => void refreshStorageDiag()}
                        >
                          <IconRefresh />
                          刷新
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={cleaningCache}
                          onClick={() => void handleCleanupCaches(false)}
                        >
                          <IconTrash />
                          清理临时缓存
                        </Button>
                        {storageDiag.spillBytes > 0 && engine?.running && (
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={cleaningCache}
                            onClick={() => void handleCleanupCaches(true)}
                          >
                            <IconTrash />
                            停引擎并回收溢写
                          </Button>
                        )}
                      </div>
                    </div>
                  </CardContent>
                </Card>
              )}

              <Card>
                <CardContent className="p-4 flex flex-col gap-2.5">
                  {[
                    { key: 'models', label: '模型主目录', desc: '本地下载的权重与角色固定卡', val: paths.modelsDir },
                    { key: 'projects', label: '导演工程目录', desc: '项目配置、素材、蒙版与分镜成片', val: paths.projectsDir },
                    { key: 'outputs', label: '成品输出目录', desc: '合并导出的完整影片与快速创作记录', val: paths.outputsDir },
                    { key: 'data', label: '运行配置与缓存', desc: '设置文件、热预览帧与流式溢写缓存', val: paths.dataDir }
                  ].map((row) => (
                    <div
                      key={row.key}
                      className="flex items-center justify-between gap-3 rounded-xl bg-[var(--studio-surface-2)]/55 px-4 py-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-[14.5px] font-semibold text-foreground">{row.label}</span>
                          <span className="text-xs text-muted-foreground hidden sm:inline">· {row.desc}</span>
                        </div>
                        <div className="allow-select mt-1 truncate font-mono text-xs text-muted-foreground" title={row.val}>
                          {row.val}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          title="复制路径"
                          onClick={() => handleCopy(row.key, row.val)}
                        >
                          {copiedKey === row.key ? <IconCheck className="text-emerald-500" /> : <IconCopy />}
                        </Button>
                        {isDesktop && (
                          <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => void telaApi.openLocalPath(row.val)}
                          >
                            <IconFolderOpen />
                            打开
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>
            </section>
          )}

          {/* 4. 运行诊断 */}
          <section
            ref={(el) => {
              sectionRefs.current.diagnostics = el
            }}
            className="flex flex-col gap-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-xl font-bold tracking-tight text-foreground">运行诊断与引擎控制</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  实时查看后台推理引擎状态、手动释放显存或排查报错日志
                </p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  void refreshEngineStatus()
                  void refreshDoctor()
                }}
              >
                <IconRefresh />
                刷新状态
              </Button>
            </div>

            <Card>
              <CardContent className="p-5 flex flex-col gap-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <span
                      className={cn(
                        'size-2.5 rounded-full',
                        engine?.running
                          ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.6)]'
                          : 'bg-muted-foreground/40'
                      )}
                    />
                    <div>
                      <div className="text-[15px] font-semibold text-foreground">
                        {engine?.running ? 'TELA 推理引擎运行中' : 'TELA 推理引擎待机未启动'}
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                        {engine?.defaultModel ? `当前主模型：${engine.defaultModel}` : '首次点击生成时自动拉起'}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {engine?.running ? (
                      <>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={engineBusy}
                          onClick={() => void handleEngineAction(freeVram)}
                        >
                          <IconTrash />
                          释放显存
                        </Button>
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={engineBusy}
                          onClick={() => void handleEngineAction(restartEngine)}
                        >
                          <IconRefresh className={cn(engineBusy && 'animate-spin')} />
                          热重启
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={engineBusy}
                          onClick={() => void handleEngineAction(stopEngine)}
                        >
                          <IconPlayerStop className="text-rose-500" />
                          停止
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        disabled={engineBusy}
                        onClick={() => void handleEngineAction(startEngine)}
                      >
                        {engineBusy ? <IconRefresh className="animate-spin" /> : <IconPlayerPlay />}
                        {engineBusy ? '启动中…' : '启动引擎'}
                      </Button>
                    )}
                  </div>
                </div>

                {engine?.lastError && (
                  <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300">
                    最近异常：{engine.lastError}
                  </div>
                )}

                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-foreground">
                      引擎最近输出日志 ({engine?.recentLogs?.length ?? 0} 条)
                    </span>
                    {engine?.recentLogs?.length ? (
                      <button
                        type="button"
                        onClick={() => handleCopy('logs', engine.recentLogs.join('\n'))}
                        className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground cursor-pointer"
                      >
                        <IconCopy className="size-3.5" />
                        复制全部日志
                      </button>
                    ) : null}
                  </div>
                  <pre className="allow-select max-h-64 overflow-auto rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)] p-3.5 font-mono text-xs leading-relaxed text-foreground whitespace-pre-wrap">
                    {engine?.recentLogs?.length ? engine.recentLogs.join('\n') : '暂无引擎运行输出'}
                  </pre>
                </div>
              </CardContent>
            </Card>
          </section>

          {/* 5. 开源许可 */}
          <section
            ref={(el) => {
              sectionRefs.current.licenses = el
            }}
            className="flex flex-col gap-4"
          >
            <div>
              <h2 className="text-xl font-bold tracking-tight text-foreground">开源许可与第三方声明</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                TELA Studio 内置组件与上游引擎的完整版权与协议说明
              </p>
            </div>

            <Card>
              <CardContent className="p-5 flex flex-col gap-4">
                <p className="text-[13.5px] leading-relaxed text-muted-foreground">
                  本桌面端内置 Sfumato AI Tela 推理引擎（Business Source License 1.1）、NVIDIA CUDA Runtime、FFmpeg（LGPL-2.1）与 Qwen2 Tokenizer（Apache-2.0）。第三方预训练权重遵循其各自开源社区许可协议。
                </p>

                <div className="flex items-center gap-1.5 rounded-xl bg-[var(--studio-surface-2)] p-1 w-fit">
                  <button
                    type="button"
                    onClick={() => setLicenseTab('tela')}
                    className={cn(
                      'rounded-lg px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer',
                      licenseTab === 'tela'
                        ? 'bg-[var(--studio-surface)] text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    TELA Engine (BSL 1.1)
                  </button>
                  <button
                    type="button"
                    onClick={() => setLicenseTab('third')}
                    className={cn(
                      'rounded-lg px-3.5 py-1.5 text-xs font-semibold transition cursor-pointer',
                      licenseTab === 'third'
                        ? 'bg-[var(--studio-surface)] text-foreground shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    第三方组件声明
                  </button>
                </div>

                <pre className="allow-select max-h-72 overflow-auto rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)] p-4 font-mono text-xs leading-relaxed text-foreground whitespace-pre-wrap">
                  {licenseTab === 'tela'
                    ? licenses?.telaLicense || '加载许可协议中…'
                    : licenses?.thirdPartyNotices || '加载第三方声明中…'}
                </pre>
              </CardContent>
            </Card>
          </section>
        </div>
      </div>
    </div>
  )
}

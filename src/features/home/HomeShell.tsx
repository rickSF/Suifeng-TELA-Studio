import { ComputeButton } from '@/features/kit/ComputeSwitch'
// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import React, { useEffect, useState } from 'react'
import {
  IconBolt,
  IconBook2,
  IconBox,
  IconCopy,
  IconCpu,
  IconFolderOpen,
  IconHistory,
  IconInfoCircle,
  IconMicrophone,
  IconMovie,
  IconMusic,
  IconPlus,
  IconSettings,
  IconUpload
} from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Progress } from '@/components/ui/primitives'
import { VramGaugePill } from '@/components/studio/VramGaugePill'
import { WindowControls } from '@/components/studio/WindowControls'
import { ProjectsHomeView } from '@/features/home/ProjectsHomeView'
import { CreateProjectDialog } from '@/features/home/CreateProjectDialog'
import { QuickCreateView } from '@/features/quick/QuickCreateView'
import { GenerationHistoryView } from '@/features/history/GenerationHistoryView'
import { ModelCenterView } from '@/features/models/ModelCenterView'
import { SettingsView } from '@/features/settings/SettingsView'
import { AboutView } from '@/features/about/AboutView'
import { StudioMediaView } from '@/features/kit/StudioMediaView'
import { TutorialsModal } from '@/features/kit/KitUi'
import { copyTextToClipboard, isTauriRuntime, telaApi } from '@/shared/lib/telaBridge'
import { resolveGpuDisplayState } from '@/shared/lib/gpuStatus'
import { useStudioStore, type HomeSection } from '@/stores/useStudioStore'
import type { ThemeMode } from '@/hooks/useTheme'
import { cn } from '@/lib/utils'

interface Props {
  theme: ThemeMode
  onSetTheme: (mode: ThemeMode) => void
  onToggleTheme: () => void
}

const SECTION_LABELS: Record<HomeSection, string> = {
  projects: '项目工作空间',
  quick: '快速创作工作坊',
  audio: '配音与字幕',
  mv: 'AI 导演 MV',
  history: '生成历史',
  models: '模型中心',
  settings: '系统设置',
  about: '关于我们'
}

export const HomeShell: React.FC<Props> = ({ theme, onSetTheme, onToggleTheme }) => {
  const homeSection = useStudioStore((s) => s.homeSection)
  const setHomeSection = useStudioStore((s) => s.setHomeSection)
  const projects = useStudioStore((s) => s.projects)
  const historyCount = useStudioStore((s) => s.historyCount)
  const doctor = useStudioStore((s) => s.doctor)
  const engine = useStudioStore((s) => s.engine)
  const liveJobs = useStudioStore((s) => s.liveJobs)
  const paths = useStudioStore((s) => s.paths)
  const importProjectPackAndOpen = useStudioStore((s) => s.importProjectPackAndOpen)
  const pushToast = useStudioStore((s) => s.pushToast)
  const isDesktop = isTauriRuntime()

  const [createOpen, setCreateOpen] = useState(false)
  const [createTpl, setCreateTpl] = useState<string | undefined>(undefined)
  const [tutorialsOpen, setTutorialsOpen] = useState(false)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        setCreateTpl(undefined)
        setCreateOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const openCreateDialog = (template?: string) => {
    setCreateTpl(template)
    setCreateOpen(true)
  }

  const gpu = resolveGpuDisplayState(engine, doctor, liveJobs)

  const navItems: Array<{
    key: HomeSection
    label: string
    icon: React.ReactNode
    badge?: string | number
    warn?: boolean
  }> = [
    {
      key: 'projects',
      label: '全部项目',
      icon: <IconMovie className="size-5" />,
      badge: projects.length
    },
    {
      key: 'quick',
      label: '快速创作',
      icon: <IconBolt className="size-5" />
    },
    {
      key: 'audio',
      label: SECTION_LABELS.audio,
      icon: <IconMicrophone className="size-5" />
    },
    {
      key: 'mv',
      label: SECTION_LABELS.mv,
      icon: <IconMusic className="size-5" />
    },
    {
      key: 'history',
      label: '生成历史',
      icon: <IconHistory className="size-5" />,
      badge: historyCount > 0 ? historyCount : undefined
    },
    {
      key: 'models',
      label: '模型中心',
      icon: <IconBox className="size-5" />,
      warn: gpu.state === 'missing'
    },
    {
      key: 'settings',
      label: '系统设置',
      icon: <IconSettings className="size-5" />
    },
    {
      key: 'about',
      label: '关于我们',
      icon: <IconInfoCircle className="size-5" />
    }
  ]

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {/* 主界面无边框顶部标题栏 */}
      <header
        data-tauri-drag-region
        className="flex h-14 shrink-0 select-none items-center justify-between gap-3 border-b border-[var(--studio-border)] bg-[var(--studio-surface)] pl-4 pr-2"
      >
        <div className="flex items-center gap-3 min-w-0" data-tauri-drag-region>
          <div className="flex size-9 items-center justify-center rounded-xl bg-[var(--studio-primary)] text-[var(--studio-primary-ink)] shadow-xs">
            <svg viewBox="0 0 24 24" className="size-5" fill="currentColor">
              <rect x="4" y="4" width="16" height="3.6" rx="1.2" />
              <rect x="10.2" y="7.6" width="3.6" height="12.4" rx="1.2" />
              <polygon points="16.2,12 21,15 16.2,18" className="fill-blue-500" />
            </svg>
          </div>
          <span className="text-base font-bold tracking-tight text-foreground">TELA Studio</span>
          <span className="h-4.5 w-px bg-[var(--studio-border)] hidden sm:block" />
          <span className="text-sm font-medium text-muted-foreground hidden sm:inline">
            {SECTION_LABELS[homeSection]}
          </span>
        </div>

        <div data-tauri-drag-region className="h-full flex-1 min-w-4" />

        <div className="flex items-center gap-2 shrink-0">
          <ComputeButton />
          <VramGaugePill />
          <WindowControls theme={theme} onToggleTheme={onToggleTheme} />
        </div>
      </header>

      {/* 主界面主体：左侧导航栏 + 右侧内容画布 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="flex w-64 shrink-0 flex-col justify-between gap-4 overflow-y-auto border-r border-[var(--studio-border)] bg-[var(--studio-surface)] p-4">
          <div className="flex flex-col gap-5">
            {/* 核心创作按钮 */}
            <div className="flex flex-col gap-2">
              <Button size="lg" className="w-full" onClick={() => openCreateDialog()}>
                <IconPlus className="size-5" />
                新建项目
              </Button>
              <Button
                variant="secondary"
                size="default"
                className="w-full"
                onClick={() => void importProjectPackAndOpen()}
              >
                <IconUpload className="size-4.5" />
                导入工程包
              </Button>
            </div>

            {/* 导航菜单 */}
            <nav className="flex flex-col gap-1.5">
              {navItems.map((item) => {
                const active = homeSection === item.key
                return (
                  <button
                    key={item.key}
                    aria-current={active ? 'page' : undefined}
                    type="button"
                    onClick={() => setHomeSection(item.key)}
                    className={cn(
                      'flex h-11.5 w-full items-center justify-between rounded-xl px-3.5 text-[15px] font-medium transition-colors cursor-pointer',
                      active
                        ? 'bg-[var(--studio-surface-2)] text-foreground font-semibold shadow-[inset_0_0_0_1px_var(--studio-border)]'
                        : 'text-muted-foreground hover:bg-[var(--studio-surface-2)]/60 hover:text-foreground'
                    )}
                  >
                    <span className="flex items-center gap-3">
                      <span className={cn(active ? 'text-[var(--studio-accent)]' : 'opacity-80')}>
                        {item.icon}
                      </span>
                      <span>{item.label}</span>
                    </span>
                    {item.warn ? (
                      <span className="size-2 rounded-full bg-amber-500" />
                    ) : item.badge !== undefined ? (
                      <span className="rounded-full bg-[var(--studio-surface-3)] px-2 py-0.5 text-xs font-semibold tabular-nums text-muted-foreground">
                        {item.badge}
                      </span>
                    ) : null}
                  </button>
                )
              })}
            </nav>

            {/* 整合包增强入口：教程 */}
            <div className="flex flex-col gap-1 border-t border-[var(--studio-border)] pt-3">
              <button
                type="button"
                onClick={() => setTutorialsOpen(true)}
                className="flex h-10 w-full items-center gap-3 rounded-xl px-3.5 text-[14px] font-medium text-muted-foreground transition-colors hover:bg-[var(--studio-surface-2)]/60 hover:text-foreground cursor-pointer"
              >
                <IconBook2 className="size-4.5 opacity-80" />
                使用教程
                <span className="ml-auto rounded-full bg-[var(--studio-surface-3)] px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">
                  飞书 + B站
                </span>
              </button>
            </div>
          </div>

          {/* 底部本机算力卡片 */}
          <div className="flex flex-col gap-2.5 rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/55 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 min-w-0 text-[13px] font-semibold text-foreground">
                <IconCpu className="size-4.5 shrink-0 text-[var(--studio-accent)]" />
                <span className="truncate">
                  {doctor?.gpuName || engine?.gpuName || (isDesktop ? '本机显卡' : '云端 GPU')}
                </span>
              </span>
              <Badge variant={gpu.badgeVariant} className="shrink-0">
                {gpu.isBusy && (
                  <span className="mr-1 inline-block size-1.5 rounded-full bg-current animate-pulse" />
                )}
                {gpu.shortLabel}
              </Badge>
            </div>

            {gpu.isBusy && gpu.currentTask && (
              <div
                title={gpu.currentTask}
                className="truncate text-[11.5px] font-medium text-[var(--studio-accent)]"
              >
                {gpu.currentTask}
              </div>
            )}

            {gpu.totalMb > 0 && (
              <div className="flex flex-col gap-1.5">
                <Progress value={gpu.usedPct} />
                <div className="flex items-center justify-between font-mono text-xs tabular-nums text-muted-foreground">
                  <span>
                    显存 {gpu.usedGb}G{gpu.gpuUtilPct != null ? ` · ${gpu.gpuUtilPct}%` : ''}
                  </span>
                  <span>总计 {gpu.totalGb}G</span>
                </div>
              </div>
            )}

            {gpu.state === 'missing' ? (
              <Button
                variant="accent"
                size="sm"
                className="w-full mt-0.5"
                onClick={() => setHomeSection('models')}
              >
                按用途选择模型
              </Button>
            ) : (
              paths?.outputsDir && (
                <button
                  type="button"
                  onClick={() => {
                    if (isDesktop) {
                      void telaApi.openLocalPath(paths.outputsDir)
                    } else {
                      void copyTextToClipboard(paths.outputsDir).then((ok) =>
                        pushToast(
                          ok ? 'success' : 'error',
                          ok ? `已复制输出目录：${paths.outputsDir}` : '复制失败'
                        )
                      )
                    }
                  }}
                  className="mt-0.5 flex items-center justify-center gap-2 rounded-lg border border-[var(--studio-border)] bg-[var(--studio-surface)] py-2 text-xs font-medium text-muted-foreground transition hover:text-foreground cursor-pointer"
                >
                  {isDesktop ? <IconFolderOpen className="size-4" /> : <IconCopy className="size-4" />}
                  {isDesktop ? '打开成片输出目录' : '复制输出目录路径'}
                </button>
              )
            )}
          </div>
        </aside>

        {/* 主内容视图 */}
        <main className="flex min-w-0 flex-1 overflow-hidden">
          {homeSection === 'projects' && <ProjectsHomeView onOpenCreateDialog={openCreateDialog} />}
          {homeSection === 'quick' && <QuickCreateView />}
          <StudioMediaView section={homeSection} />
          {homeSection === 'history' && <GenerationHistoryView />}
          {homeSection === 'models' && <ModelCenterView />}
          {homeSection === 'settings' && <SettingsView theme={theme} onSetTheme={onSetTheme} />}
          {homeSection === 'about' && <AboutView onOpenTutorials={() => setTutorialsOpen(true)} />}
        </main>
      </div>

      <CreateProjectDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        initialTemplate={createTpl}
      />
      <TutorialsModal open={tutorialsOpen} onOpenChange={setTutorialsOpen} />
    </div>
  )
}

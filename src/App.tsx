import { ComputeButton, ComputeDialog } from '@/features/kit/ComputeSwitch'
// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import React, { useEffect, useState } from 'react'
import { AlertTriangle, Loader2, Lock, RefreshCw } from 'lucide-react'
import { TooltipProvider } from '@/components/ui/popover'
import { StudioToaster } from '@/components/ui/sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { MediaLightbox } from '@pixlab-studio/studio'
import { StudioTitlebar } from '@/components/studio/StudioTitlebar'
import { HomeShell } from '@/features/home/HomeShell'
import { MissingModelsBanner } from '@/features/kit/KitUi'
import { DirectorStudioView } from '@/features/director/DirectorStudioView'
import { OnboardingModal } from '@/features/onboarding/OnboardingModal'
import { useTheme } from '@/hooks/useTheme'
import { subscribeStudioRoute } from '@/shared/lib/studioRouter'
import { isTauriRuntime, telaApi } from '@/shared/lib/telaBridge'
import { isXgcWebCode, xgcWebCodePage } from '@/shared/lib/xgcWebLogin'
import { useStudioStore } from '@/stores/useStudioStore'

export const App: React.FC = () => {
  const { theme, setTheme, toggleTheme } = useTheme()
  const initialized = useStudioStore((s) => s.initialized)
  const resumingChenYu = useStudioStore((s) => s.resumingChenYu)
  const initializing = useStudioStore((s) => s.initializing)
  const bootstrapError = useStudioStore((s) => s.bootstrapError)
  const viewMode = useStudioStore((s) => s.viewMode)
  const activeProject = useStudioStore((s) => s.activeProject)
  const bootstrap = useStudioStore((s) => s.bootstrap)
  const syncFromUrl = useStudioStore((s) => s.syncFromUrl)
  const refreshEngineStatus = useStudioStore((s) => s.refreshEngineStatus)
  const gpuBusy = useStudioStore(
    (s) =>
      Boolean(s.engine?.gpuBusy || (s.engine?.activeJobs ?? 0) > 0) ||
      Object.values(s.liveJobs).some(
        (j) => j.status === 'queued' || j.status === 'in_progress' || j.status === 'saving'
      )
  )

  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [authChecked, setAuthChecked] = useState(isTauriRuntime())
  const [authLocked, setAuthLocked] = useState(false)
  const [passwordDraft, setPasswordDraft] = useState('')
  const [loginBusy, setLoginBusy] = useState(false)
  const [loginError, setLoginError] = useState<string | null>(null)
  const [codePage, setCodePage] = useState<string | null>(null)

  useEffect(() => {
    if (!authLocked || isTauriRuntime()) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 5000)
    void xgcWebCodePage(window.location.origin, controller.signal).then((url) => {
      if (!controller.signal.aborted) setCodePage(url)
    })
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [authLocked])

  useEffect(() => {
    const onAuthRequired = () => {
      setAuthChecked(true)
      setAuthLocked(true)
    }
    window.addEventListener('tela-auth-required', onAuthRequired)
    return () => window.removeEventListener('tela-auth-required', onAuthRequired)
  }, [])

  useEffect(() => {
    let cancelled = false
    const start = async () => {
      if (!isTauriRuntime()) {
        const st = await telaApi.getWebAuthStatus().catch(() => ({
          authRequired: false,
          authenticated: true
        }))
        if (cancelled) return
        setAuthChecked(true)
        if (st.authRequired && !st.authenticated) {
          setAuthLocked(true)
          return
        }
        setAuthLocked(false)
      }
      if (!cancelled) {
        void bootstrap()
      }
    }
    void start()
    return () => {
      cancelled = true
    }
  }, [bootstrap])

  useEffect(() => {
    if (!initialized) return
    return subscribeStudioRoute((route) => {
      void syncFromUrl(route)
    })
  }, [initialized, syncFromUrl])

  useEffect(() => {
    if (authLocked || !authChecked) return
    const pollMs = gpuBusy ? 2500 : 5000
    const tick = () => {
      if (typeof document !== 'undefined' && document.hidden) return
      void refreshEngineStatus()
    }
    const timer = setInterval(tick, pollMs)
    const onVis = () => {
      if (!document.hidden) void refreshEngineStatus()
    }
    document.addEventListener('visibilitychange', onVis)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [authLocked, authChecked, gpuBusy, refreshEngineStatus])

  // 禁用默认右键菜单（保留 Radix 自定义 ContextMenu 与原生可编辑输入框右键菜单）
  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return
      const target = e.target as HTMLElement | null
      if (target?.closest('[data-allow-native-menu="true"]')) return
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return
      e.preventDefault()
    }
    window.addEventListener('contextmenu', onContextMenu)
    return () => window.removeEventListener('contextmenu', onContextMenu)
  }, [])

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (loginBusy || !passwordDraft.trim()) return
    if (codePage && !isXgcWebCode(passwordDraft)) {
      setLoginError('请填写本实例的一次性网页码，切勿输入仙宫云访问令牌。')
      setPasswordDraft('')
      return
    }
    setLoginBusy(true)
    setLoginError(null)
    try {
      await telaApi.webAuthLogin(passwordDraft.trim())
      setPasswordDraft('')
      setCodePage(null)
      setAuthLocked(false)
      void bootstrap()
    } catch (err) {
      if (codePage) setPasswordDraft('')
      setLoginError(codePage
        ? '验证未完成。请检查网络，重新领取本实例的网页码后再试。'
        : String(err).replace(/^Error:\s*/, ''))
    } finally {
      setLoginBusy(false)
    }
  }

  const inImmersiveProject = viewMode === 'project' && Boolean(activeProject)

  return (
    <TooltipProvider delayDuration={300}>
      <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--studio-bg)] text-foreground">
        {authLocked ? (
          <div className="studio-stage-bg flex flex-1 items-center justify-center p-6">
            <form
              onSubmit={(e) => void handleLoginSubmit(e)}
              className="flex w-full max-w-sm flex-col gap-4 rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface)] p-6 shadow-xl"
            >
              <div className="flex items-center gap-3">
                <div className="flex size-11 items-center justify-center rounded-xl bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]">
                  <Lock className="size-5" />
                </div>
                <div>
                  <h1 className="text-base font-bold text-foreground">TELA Studio</h1>
                  <p className="text-xs text-muted-foreground">{codePage ? '仙宫云 · 网页登录' : '输入访问密码解锁云端工作台'}</p>
                </div>
              </div>

              {codePage && (
                <div className="space-y-2 text-sm">
                  <a href={codePage} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer"
                    className="block rounded-lg border border-[var(--studio-border)] px-3 py-2 text-center font-medium hover:underline">
                    前往 Jupyter 领取一次性网页码 ↗
                  </a>
                  <p className="text-xs leading-5 text-muted-foreground">
                    首次使用请先从仙宫云控制台打开本机的 Jupyter。领码后回到这里，90 秒内粘贴使用。请勿填写平台令牌。
                  </p>
                </div>
              )}
              <Input
                autoFocus
                type="password"
                aria-label={codePage ? '一次性网页码' : '访问密码'}
                autoComplete={codePage ? 'one-time-code' : 'current-password'}
                value={passwordDraft}
                onChange={(e) => setPasswordDraft(e.target.value)}
                placeholder={codePage ? '粘贴一次性网页码' : '请输入访问密码'}
              />

              {loginError && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300">
                  {loginError}
                </div>
              )}

              <Button type="submit" size="lg" disabled={loginBusy || !passwordDraft.trim()}>
                {loginBusy ? <Loader2 className="animate-spin" /> : null}
                {loginBusy ? '验证中…' : '解锁进入'}
              </Button>
            </form>
          </div>
        ) : !authChecked || (!initialized && !bootstrapError) ? (
          <div className="studio-stage-bg flex flex-1 flex-col items-center justify-center gap-3.5 text-muted-foreground">
            <Loader2 className="size-7 animate-spin text-[var(--studio-accent)]" />
            <div role="status" className="text-sm font-medium">
              {resumingChenYu ? '正在重连上次使用的晨羽实例。连接失败将留在本地，不会自动开机。' : '正在初始化 TELA Studio 与硬件体检…'}
            </div>
            {!resumingChenYu && <ComputeButton />}
          </div>
        ) : !initialized && bootstrapError ? (
          <div className="studio-stage-bg flex flex-1 items-center justify-center p-6">
            <div className="flex w-full max-w-md flex-col items-center gap-4 rounded-2xl border border-[var(--studio-border)] bg-[var(--studio-surface)] p-6 text-center shadow-xl">
              <div className="flex size-12 items-center justify-center rounded-2xl bg-rose-500/12 text-rose-500">
                <AlertTriangle className="size-6" />
              </div>
              <div>
                <h2 className="text-base font-bold text-foreground">初始化连接失败</h2>
                <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                  {bootstrapError}
                </p>
              </div>
              <Button size="default" disabled={initializing} onClick={() => void bootstrap()}>
                <RefreshCw className={initializing ? 'animate-spin' : undefined} />
                重新连接
              </Button>
            </div>
          </div>
        ) : inImmersiveProject ? (
          <>
            <StudioTitlebar
              theme={theme}
              onToggleTheme={toggleTheme}
              onOpenAdvanced={() => setAdvancedOpen(true)}
            />
            <main className="flex min-h-0 flex-1 overflow-hidden">
              <DirectorStudioView
                advancedOpen={advancedOpen}
                onAdvancedOpenChange={setAdvancedOpen}
              />
            </main>
          </>
        ) : (
          <HomeShell theme={theme} onSetTheme={setTheme} onToggleTheme={toggleTheme} />
        )}

        {!authLocked && authChecked && initialized && <><MissingModelsBanner /><OnboardingModal /></>}
        {!authLocked && authChecked && <ComputeDialog />}
        <MediaLightbox />
        <StudioToaster theme={theme} />
      </div>
    </TooltipProvider>
  )
}

export default App

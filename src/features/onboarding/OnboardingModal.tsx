// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import { ComputeButton } from '@/features/kit/ComputeSwitch'
import React, { useState } from 'react'
import { CheckCircle2, Cpu, Download, FolderSync, Sparkles } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { ServerFolderDialog } from '@/components/studio/ServerFolderDialog'
import { isTauriRuntime, telaApi } from '@/shared/lib/telaBridge'
import { useStudioStore } from '@/stores/useStudioStore'

export const OnboardingModal: React.FC = () => {
  const initialized = useStudioStore((s) => s.initialized)
  const config = useStudioStore((s) => s.config)
  const doctor = useStudioStore((s) => s.doctor)
  const saveConfig = useStudioStore((s) => s.saveConfig)
  const setHomeSection = useStudioStore((s) => s.setHomeSection)
  const pushToast = useStudioStore((s) => s.pushToast)

  const [folderPickerOpen, setFolderPickerOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const open = Boolean(initialized && config && doctor && !config.onboardingCompleted)
  if (!open || !doctor) return null

  const vramGb = (doctor.vramTotalMb / 1024).toFixed(1)

  const handleFinish = async (goToModels = false) => {
    if (busy) return
    setBusy(true)
    try {
      await saveConfig(
        {
          onboardingCompleted: true,
          vramBudget: doctor.recommendation.vramBudget,
          quantProfile: doctor.recommendation.quantProfile
        },
        { skipEngineRestart: goToModels }
      )
      if (goToModels) {
        setHomeSection('models')
      }
    } catch (err) {
      pushToast('error', `保存初始化配置失败：${String(err).replace(/^Error:\s*/, '')}`)
    } finally {
      setBusy(false)
    }
  }

  const applyLinkedDir = async (dir: string) => {
    if (busy) return
    setBusy(true)
    try {
      await saveConfig({
        comfyuiModelsDir: dir,
        onboardingCompleted: true,
        vramBudget: doctor.recommendation.vramBudget,
        quantProfile: doctor.recommendation.quantProfile
      })
      pushToast('success', '已关联外部模型目录')
    } catch (err) {
      pushToast('error', `关联外部模型目录失败：${String(err).replace(/^Error:\s*/, '')}`)
    } finally {
      setBusy(false)
    }
  }

  const handleQuickLink = async () => {
    if (!isTauriRuntime()) {
      setFolderPickerOpen(true)
      return
    }
    const dir = await telaApi.pickFolder('选择本机已有的 ComfyUI models 目录')
    if (!dir) return
    await applyLinkedDir(dir)
  }

  return (
    <>
    <Dialog open={open} onOpenChange={(v) => !v && void handleFinish(false)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <div className="flex items-center gap-3.5 pb-1">
            <div className="flex size-12 items-center justify-center rounded-2xl bg-[var(--studio-primary)] text-[var(--studio-primary-ink)]">
              <Sparkles className="size-6" />
            </div>
            <div>
              <DialogTitle>欢迎使用 TELA Studio</DialogTitle>
              <DialogDescription>已完成硬件体检并为你自动匹配最佳配置</DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="flex flex-col gap-3 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/60 p-4 text-sm">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-2 text-muted-foreground">
              <Cpu className="size-4 text-[var(--studio-accent)]" />
              检测显卡
            </span>
            <span className="font-semibold text-foreground tabular-nums">
              {doctor.gpuName} ({vramGb} GB)
            </span>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">推荐性能档位</span>
            <Badge variant="accent">{doctor.recommendation.tierLabel}</Badge>
          </div>
          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">视频核心模型</span>
            <Badge variant={doctor.inventory.videoReady ? 'success' : 'warning'}>
              {doctor.inventory.videoReady ? '已就绪' : '待安装或关联'}
            </Badge>
          </div>
        </div>

        <ComputeButton invite />
        {doctor.inventory.videoReady ? (
          <Button size="lg" disabled={busy} onClick={() => void handleFinish(false)} className="w-full">
            <CheckCircle2 />
            {busy ? '正在进入…' : '开始创作'}
          </Button>
        ) : (
          <div className="flex flex-col gap-2.5">
            <div className="grid grid-cols-2 gap-2.5">
              <Button size="lg" disabled={busy} onClick={() => void handleFinish(true)}>
                <Download />
                下载推荐模型
              </Button>
              <Button variant="secondary" size="lg" disabled={busy} onClick={() => void handleQuickLink()}>
                <FolderSync />
                关联已有目录
              </Button>
            </div>
            <Button variant="ghost" size="default" disabled={busy} onClick={() => void handleFinish(false)}>
              先进入主界面看看
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
    <ServerFolderDialog
      open={folderPickerOpen}
      onOpenChange={setFolderPickerOpen}
      title="关联服务器模型目录"
      onSelect={(dir) => void applyLinkedDir(dir)}
    />
    </>
  )
}

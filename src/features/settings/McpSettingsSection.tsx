import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  IconCheck,
  IconCopy,
  IconKey,
  IconLockOpen,
  IconPlugConnected,
  IconRefresh,
  IconShieldLock
} from '@tabler/icons-react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Switch } from '@/components/ui/primitives'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/controls'
import { copyTextToClipboard, isTauriRuntime, telaApi } from '@/shared/lib/telaBridge'
import { useStudioStore } from '@/stores/useStudioStore'
import type { McpAccessMode, McpStatus } from '@/shared/types/director'
import { cn } from '@/lib/utils'

export const McpSettingsSection: React.FC = () => {
  const pushToast = useStudioStore((s) => s.pushToast)

  const [status, setStatus] = useState<McpStatus | null>(null)
  const [portDraft, setPortDraft] = useState('39528')
  const [busy, setBusy] = useState(false)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [resetTokenConfirmOpen, setResetTokenConfirmOpen] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const next = await telaApi.mcpGetStatus()
      setStatus(next)
      setPortDraft(String(next.port))
    } catch (err) {
      pushToast('error', `读取 MCP 状态失败：${String(err)}`)
    }
  }, [pushToast])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const isCloudMcp = !isTauriRuntime() || status?.transportMode === 'cloud_embedded'

  const resolvedMcpUrl = useMemo(() => {
    const raw = status?.url?.trim()
    if (raw) {
      if (raw.startsWith('/') && typeof window !== 'undefined') {
        return `${window.location.origin}${raw}`
      }
      return raw
    }
    if (!isTauriRuntime() && typeof window !== 'undefined') {
      return `${window.location.origin}/mcp`
    }
    return 'http://127.0.0.1:39528/mcp'
  }, [status?.url])

  const httpConfigJson = useMemo(
    () =>
      JSON.stringify(
        {
          mcpServers: {
            'tela-studio': {
              type: 'http',
              url: resolvedMcpUrl,
              headers: {
                Authorization: `Bearer ${status?.token || ''}`
              }
            }
          }
        },
        null,
        2
      ),
    [resolvedMcpUrl, status?.token]
  )

  const stdioBridgeCmd = useMemo(
    () =>
      `npx -y mcp-remote ${resolvedMcpUrl} --header "Authorization: Bearer ${status?.token || ''}"`,
    [resolvedMcpUrl, status?.token]
  )

  const handleToggleEnabled = async (next: boolean) => {
    setBusy(true)
    try {
      const res = await telaApi.mcpSetEnabled(next)
      setStatus(res)
      setPortDraft(String(res.port))
      pushToast('success', next ? 'MCP 服务已启动' : 'MCP 服务已停止')
    } catch (err) {
      pushToast('error', String(err))
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const handleApplyPort = async () => {
    const port = Math.floor(Number(portDraft))
    if (!Number.isFinite(port) || port < 1024 || port > 65535) {
      pushToast('error', '端口需在 1024-65535 之间')
      return
    }
    setBusy(true)
    try {
      const res = await telaApi.mcpSetPort(port)
      setStatus(res)
      setPortDraft(String(res.port))
      pushToast('success', res.running ? `端口已更新为 ${res.port} 并重启生效` : `端口已更新为 ${res.port}`)
    } catch (err) {
      pushToast('error', String(err))
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const handleChangeAccessMode = async (mode: McpAccessMode) => {
    setBusy(true)
    try {
      const res = await telaApi.mcpSetAccessMode(mode)
      setStatus(res)
      pushToast(
        'success',
        mode === 'full' ? '已切换为完全访问（开放编排与渲染）' : '已切换为仅只读模式'
      )
    } catch (err) {
      pushToast('error', String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleRegenerateToken = async () => {
    setBusy(true)
    try {
      const res = await telaApi.mcpRegenerateToken()
      setStatus(res)
      setResetTokenConfirmOpen(false)
      pushToast('success', '令牌已重置，旧令牌立即失效，请更新客户端配置')
    } catch (err) {
      pushToast('error', String(err))
    } finally {
      setBusy(false)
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
      setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur))
      }, 1500)
    })
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-foreground">MCP 服务</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            通过标准 Streamable HTTP 协议将快速创作、生成历史、全量资源库、模型配置与导演台全链路编排开放给外部 AI 客户端
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          {status && (
            <Badge variant={status.running ? 'success' : 'secondary'} className="gap-1.5">
              <span
                className={cn(
                  'size-1.5 rounded-full',
                  status.running ? 'bg-emerald-500' : 'bg-muted-foreground/50'
                )}
              />
              {status.running ? `运行中 · ${status.visibleToolCount}/${status.toolCount} 工具` : '已停止'}
            </Badge>
          )}
          <Switch
            checked={Boolean(status?.enabled)}
            disabled={busy || !status}
            onCheckedChange={(v) => void handleToggleEnabled(v)}
          />
        </div>
      </div>

      <Card>
        <CardContent className="p-5 flex flex-col gap-5">
          {/* 访问权限档位 */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2 text-[14.5px] font-semibold text-foreground">
                <span>工具访问权限</span>
                {isCloudMcp && <Badge variant="accent">云端同端口 /mcp</Badge>}
              </div>
              <div className="mt-0.5 text-xs text-muted-foreground">
                {isCloudMcp
                  ? '已挂载至当前 WebUI 同源 /mcp 端点，支持 Bearer Token 远程调用与 mediaUrl 远程素材拉取；切换权限即时生效'
                  : '仅监听本机回环 127.0.0.1；切换权限即时生效，无需重启服务'}
              </div>
            </div>
            <Select
              value={status?.accessMode || 'full'}
              disabled={busy || !status}
              onValueChange={(v) => void handleChangeAccessMode(v as McpAccessMode)}
            >
              <SelectTrigger className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="full">
                    <span className="inline-flex items-center gap-1.5">
                      <IconLockOpen className="size-3.5 text-[var(--studio-accent)]" />
                      完全访问（编排 + 渲染）
                    </span>
                  </SelectItem>
                  <SelectItem value="read_only">
                    <span className="inline-flex items-center gap-1.5">
                      <IconShieldLock className="size-3.5 text-emerald-500" />
                      仅只读（查询 + 审片 + 预检）
                    </span>
                  </SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>

          {/* 监听端口（仅桌面独立回环模式显示） */}
          {!isCloudMcp && (
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-[14.5px] font-semibold text-foreground">本地监听端口</div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  默认 39528（与像素图图 39527 错开），修改后自动重启生效
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  value={portDraft}
                  inputMode="numeric"
                  onChange={(e) => setPortDraft(e.target.value.replace(/[^\d]/g, '').slice(0, 5))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && !busy && status) {
                      e.preventDefault()
                      void handleApplyPort()
                    }
                  }}
                  className="w-28 font-mono tabular-nums"
                />
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy || !status || portDraft === String(status.port)}
                  onClick={() => void handleApplyPort()}
                >
                  应用
                </Button>
              </div>
            </div>
          )}

          {/* Bearer 访问令牌 */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 text-[14.5px] font-semibold text-foreground">
                <IconKey className="size-4 text-[var(--studio-accent)]" />
                访问令牌 (Bearer Token)
              </div>
              <div className="allow-select mt-1 truncate font-mono text-xs text-muted-foreground">
                {status?.token || '加载中…'}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                disabled={!status?.token}
                onClick={() => handleCopy('token', status?.token || '')}
              >
                {copiedKey === 'token' ? <IconCheck className="text-emerald-500" /> : <IconCopy />}
                复制令牌
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={busy || !status}
                onClick={() => setResetTokenConfirmOpen(true)}
              >
                <IconRefresh />
                重置令牌
              </Button>
            </div>
          </div>

          {/* 客户端配置片段 */}
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-1.5 text-[14.5px] font-semibold text-foreground">
                  <IconPlugConnected className="size-4 text-[var(--studio-accent)]" />
                  客户端连接配置
                </div>
                <div className="mt-0.5 text-xs text-muted-foreground">
                  支持 Streamable HTTP 的客户端直接粘贴下方 JSON；仅支持 stdio 的客户端使用 mcp-remote 桥接命令
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!status?.token}
                  onClick={() => handleCopy('http', httpConfigJson)}
                >
                  {copiedKey === 'http' ? <IconCheck className="text-emerald-500" /> : <IconCopy />}
                  {copiedKey === 'http' ? '已复制' : '复制 JSON'}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!status?.token}
                  onClick={() => handleCopy('stdio', stdioBridgeCmd)}
                >
                  {copiedKey === 'stdio' ? <IconCheck className="text-emerald-500" /> : <IconCopy />}
                  {copiedKey === 'stdio' ? '已复制' : '复制命令'}
                </Button>
              </div>
            </div>

            <pre className="allow-select max-h-44 overflow-auto rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)] p-3.5 font-mono text-xs leading-relaxed text-foreground">
              {httpConfigJson}
            </pre>
            <pre className="allow-select overflow-auto rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)] p-3 font-mono text-xs leading-relaxed text-muted-foreground">
              {stdioBridgeCmd}
            </pre>
          </div>

          {/* 已覆盖能力分组 */}
          <div className="flex flex-col gap-2">
            <div className="text-[14px] font-semibold text-foreground">已开放能力范围</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {[
                { title: '系统与模型配置', desc: '显卡/显存体检、模型套餐查询、读写显存预算与量化、启停/释放显存/取消任务' },
                { title: '快速创作工作坊', desc: '视频创作（文生/首尾帧/全能参考）、图片创作与编辑、超清放大、一键转工程' },
                { title: '生成历史与资源库', desc: '全来源生成历史检索与详情查询、全客户端媒体资源库浏览、清理管理' },
                { title: '视觉审片与媒体处理', desc: '多模态抽帧审片、视频截帧、音轨提取、智能镜头切点检测、RefMod 角色卡' },
                { title: '导演台全链路编排', desc: '工程增删改复制、共享资产池、分镜轨道、Take 版本、多轨配音、预检渲染与混音导出' }
              ].map((cap) => (
                <div
                  key={cap.title}
                  className="flex flex-col gap-1 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/45 p-3"
                >
                  <span className="text-xs font-semibold text-foreground">{cap.title}</span>
                  <span className="text-[11.5px] leading-relaxed text-muted-foreground">
                    {cap.desc}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {status?.error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-600 dark:text-rose-300">
              {status.error}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog
        open={resetTokenConfirmOpen}
        onOpenChange={(next) => {
          if (!busy) setResetTokenConfirmOpen(next)
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>确认重置 MCP 访问令牌？</DialogTitle>
            <DialogDescription>
              重置后旧 Bearer Token 将立即失效，已接入的 Claude、Cursor 或 Codex 等外部客户端需同步更新配置。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => setResetTokenConfirmOpen(false)}
            >
              取消
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => void handleRegenerateToken()}
            >
              <IconRefresh className={cn(busy && 'animate-spin')} />
              {busy ? '重置中…' : '确认重置'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

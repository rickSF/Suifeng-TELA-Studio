// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import React, { useState } from 'react'
import {
  IconArrowUpRight,
  IconAt,
  IconBook,
  IconBrandBilibili,
  IconBrandGithub,
  IconBrandTiktok,
  IconCheck,
  IconCopy,
  IconExternalLink,
  IconFolderSymlink,
  IconKeyboard,
  IconMovie,
  IconPhoto,
  IconPlugConnected,
  IconSparkles,
  IconUserCheck,
  IconVideo,
  IconWand,
  IconWorld
} from '@tabler/icons-react'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { BRAND_CONFIG, PROJECT_REPOSITORIES } from '@/shared/constants/brand'
import { copyTextToClipboard, isTauriRuntime, telaApi } from '@/shared/lib/telaBridge'
import { useStudioStore, type HomeSection } from '@/stores/useStudioStore'
import { cn } from '@/lib/utils'

type GuideTab = 'quickstart' | 'quick' | 'director' | 'tips'

const GUIDE_TABS: Array<{ key: GuideTab; label: string; icon: React.ReactNode }> = [
  { key: 'quickstart', label: '快速上手', icon: <IconSparkles className="size-4" /> },
  { key: 'quick', label: '快捷创作', icon: <IconWand className="size-4" /> },
  { key: 'director', label: '多镜导演台', icon: <IconMovie className="size-4" /> },
  { key: 'tips', label: '效率与快捷键', icon: <IconKeyboard className="size-4" /> }
]

export const AboutView: React.FC<{ onOpenTutorials: () => void }> = ({ onOpenTutorials }) => {
  const doctor = useStudioStore((s) => s.doctor)
  const paths = useStudioStore((s) => s.paths)
  const setHomeSection = useStudioStore((s) => s.setHomeSection)
  const pushToast = useStudioStore((s) => s.pushToast)
  const isDesktop = isTauriRuntime()

  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [guideTab, setGuideTab] = useState<GuideTab>('quickstart')

  const handleCopy = (id: string, text: string, label: string) => {
    void copyTextToClipboard(text).then((ok) => {
      if (!ok) {
        pushToast('error', '复制失败，请手动选中复制')
        return
      }
      setCopiedId(id)
      pushToast('success', `已复制${label}`)
      setTimeout(() => setCopiedId(null), 1600)
    })
  }

  const jumpTo = (section: HomeSection) => {
    setHomeSection(section)
  }

  return (
    <div className="studio-stage-bg flex-1 min-w-0 h-full overflow-y-auto px-8 py-7">
      <div className="mx-auto max-w-[1440px] flex flex-col gap-6 pb-10">
        {/* Hero：TELA Studio 项目简介 */}
        <Card className="overflow-hidden">
          <CardContent className="p-7 flex flex-col gap-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-center gap-4">
                <div className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-[var(--studio-primary)] text-[var(--studio-primary-ink)] shadow-md">
                  <svg viewBox="0 0 24 24" className="size-8" fill="currentColor">
                    <rect x="4" y="4" width="16" height="3.6" rx="1.2" />
                    <rect x="10.2" y="7.6" width="3.6" height="12.4" rx="1.2" />
                    <polygon points="16.2,12 21,15 16.2,18" className="fill-blue-500" />
                  </svg>
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-2xl font-bold tracking-tight text-foreground">
                      {BRAND_CONFIG.appName}
                    </h1>
                    <Badge variant="secondary" className="font-mono">
                      Studio v{BRAND_CONFIG.appVersion}
                    </Badge>
                    <Badge variant="success">
                      {!isDesktop ? '云端 WebUI 版' : paths?.portable ? '绿色便携版' : '桌面开发版'}
                    </Badge>
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">{BRAND_CONFIG.appTagline}</p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-4">
                {doctor?.telaVersion && (
                  <span className="font-mono text-xs text-muted-foreground">
                    引擎 · TELA v{doctor.telaVersion}
                  </span>
                )}
                <Button variant="secondary" size="sm" onClick={onOpenTutorials}>
                  <IconBook className="size-4" />
                  使用教程 · 飞书与 B 站
                </Button>
              </div>
            </div>

            <div className="border-t border-[var(--studio-border)] pt-5">
              <div className="flex items-center gap-2">
                <IconBrandGithub className="size-5" />
                <h2 className="text-lg font-semibold">项目源码与致谢</h2>
              </div>
              <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                感谢 TelaStudio、tela 和 TelaDesktop 的作者、维护者和所有贡献者。
              </p>
            </div>
            <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2">
              {PROJECT_REPOSITORIES.map(({ name, role, url, description }, index) => (
                <div
                  key={url}
                  className={cn(
                    'min-w-0 rounded-xl border px-4 py-3.5',
                    index === 0
                      ? 'border-blue-500/30 bg-blue-500/[0.04]'
                      : 'border-[var(--studio-border)]'
                  )}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm font-semibold">{name}</h3>
                    <Badge variant={index === 0 ? 'accent' : 'secondary'}>{role}</Badge>
                  </div>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground">
                    {description}
                  </p>
                  <div className="mt-2 flex items-center justify-between gap-2">
                    <a
                      className="allow-select min-w-0 break-all text-xs font-medium text-[var(--studio-accent)] hover:underline"
                      href={url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(event) => {
                        if (!isDesktop) return
                        event.preventDefault()
                        void telaApi.openExternalUrl(url).catch(() =>
                          pushToast('error', '无法打开仓库，请复制地址后访问')
                        )
                      }}
                    >
                      {url.replace('https://', '')}
                      <IconExternalLink className="ml-1 inline size-3.5" aria-hidden />
                    </a>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="size-7 shrink-0 p-0"
                      aria-label={'复制 ' + name + ' 仓库地址'}
                      title="复制仓库地址"
                      onClick={() => handleCopy(url, url, '仓库地址')}
                    >
                      {copiedId === url ? <IconCheck className="text-emerald-500" /> : <IconCopy />}
                    </Button>
                  </div>
                </div>
              ))}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">
              工作台源码沿用 Apache-2.0。tela 引擎采用 BSL 1.1，模型按各自许可使用。
              可在「系统设置 → 开源许可」查看引擎及第三方声明。
            </p>
          </CardContent>
        </Card>

        {/* 基础使用教程与功能指南 */}
        <Card>
          <CardHeader className="pb-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <IconBook className="size-5 text-[var(--studio-accent)]" />
                  <CardTitle className="text-lg">内置操作指南</CardTitle>
                </div>
                <CardDescription className="mt-1">
                  按创作流程梳理核心玩法，帮助快速完成从首张试片到多镜成片导出
                </CardDescription>
              </div>

              <div className="inline-flex flex-wrap items-center gap-1 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/70 p-1">
                {GUIDE_TABS.map((t) => {
                  const active = guideTab === t.key
                  return (
                    <button
                      key={t.key}
                      type="button"
                      onClick={() => setGuideTab(t.key)}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition cursor-pointer',
                        active
                          ? 'bg-[var(--studio-surface)] text-foreground shadow-xs'
                          : 'text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {t.icon}
                      <span>{t.label}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          </CardHeader>

          <CardContent className="flex flex-col gap-5">
            {guideTab === 'quickstart' && (
              <div className="flex flex-col gap-4">
                <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                  {[
                    {
                      step: '01',
                      title: '检查模型与显存档位',
                      desc: '进入「模型中心」查看已就绪权重。如果电脑已安装 ComfyUI，可直接点击「关联外部目录」零复制复用现有模型，也可以按需一键补齐所需模型组。',
                      actionLabel: '前往模型中心',
                      target: 'models' as HomeSection
                    },
                    {
                      step: '02',
                      title: '快捷创作快速试片',
                      desc: '无需新建工程，在「快捷创作」直接进行文生图、参考修图、视频创作或图片/视频超清放大。满意的结果可一键「转为导演项目」继续续拍。',
                      actionLabel: '前往快捷创作',
                      target: 'quick' as HomeSection
                    },
                    {
                      step: '03',
                      title: '多镜头导演台精剪成片',
                      desc: '在「全部项目」选用预设模板新建工程，导入剧组角色与场景图，用 @ 精准调用素材编排多镜剧本，渲染完成后在时间线配乐并导出完整 MP4。',
                      actionLabel: '前往全部项目',
                      target: 'projects' as HomeSection
                    }
                  ].map((item) => (
                    <div
                      key={item.step}
                      className="flex flex-col justify-between gap-4 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-4.5"
                    >
                      <div className="flex flex-col gap-2">
                        <div className="flex items-center gap-2.5">
                          <span className="flex size-7 items-center justify-center rounded-lg bg-[var(--studio-primary)] font-mono text-xs font-bold text-[var(--studio-primary-ink)]">
                            {item.step}
                          </span>
                          <span className="text-[14.5px] font-semibold text-foreground">
                            {item.title}
                          </span>
                        </div>
                        <p className="text-[13px] leading-relaxed text-muted-foreground">
                          {item.desc}
                        </p>
                      </div>
                      <div>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => jumpTo(item.target)}
                        >
                          {item.actionLabel}
                          <IconArrowUpRight className="size-3.5" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {guideTab === 'quick' && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                <div className="flex flex-col gap-2 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-4">
                  <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                    <IconVideo className="size-4.5 text-[var(--studio-accent)]" />
                    <span>视频创作</span>
                  </div>
                  <ul className="flex flex-col gap-1.5 text-[12.5px] leading-relaxed text-muted-foreground list-disc pl-4">
                    <li>支持纯文生、首尾帧过渡、全能参考（图/视频/音频）三种模式。</li>
                    <li>单镜最长支持 30 秒，超过 15 秒会自动切换滑窗长镜模式保持显存稳定。</li>
                    <li>全能参考模式下可在提示词中输入 <code className="rounded bg-[var(--studio-surface)] px-1">@</code> 直接引用已挂载的素材。</li>
                  </ul>
                </div>

                <div className="flex flex-col gap-2 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-4">
                  <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                    <IconPhoto className="size-4.5 text-emerald-500" />
                    <span>图片创作与二次采样</span>
                  </div>
                  <ul className="flex flex-col gap-1.5 text-[12.5px] leading-relaxed text-muted-foreground list-disc pl-4">
                    <li>支持文生图（最高 16MP）、参考修图及最多 6 张多图融合。</li>
                    <li>开启「二次采样细化」后，可在初版生成后进行二轮细节重绘或潜空间放大，显著提升纹理清晰度。</li>
                    <li>生成后的图片可直接从下方「最近快速创作」拖入左侧输入框作为修图或视频首帧。</li>
                  </ul>
                </div>

                <div className="flex flex-col gap-2 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-4">
                  <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                    <IconSparkles className="size-4.5 text-amber-500" />
                    <span>超清放大与对比预览</span>
                  </div>
                  <ul className="flex flex-col gap-1.5 text-[12.5px] leading-relaxed text-muted-foreground list-disc pl-4">
                    <li>支持在「图片超清」与「视频超清」间切换，按需选用 RelayVSR 2x/4x 或 SeedVR2 3B/7B 并调节锐化、去噪与分块参数。</li>
                    <li>放大后可切换「卷帘对比」或「左右并排对比」，支持双画面同步播放、滚轮放大与鼠标拖拽细节检查。</li>
                    <li>点击最近创作卡片右上角「查看详情」可查看完整参数并一键复用。</li>
                  </ul>
                </div>
              </div>
            )}

            {guideTab === 'director' && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="flex flex-col gap-2 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-4">
                  <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                    <IconAt className="size-4.5 text-[var(--studio-accent)]" />
                    <span>剧组资产与 @ 引用 / 原生对白</span>
                  </div>
                  <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                    把常用角色、场景、参考动作视频或音色放入左侧「剧组资产」，在任意分镜的提示词中输入{' '}
                    <code className="rounded bg-[var(--studio-surface)] px-1">@</code> 即可选择插入资产标签。需要角色开口说话时，可使用原生对白格式：
                  </p>
                  <div className="allow-select rounded-lg border border-[var(--studio-border)] bg-[var(--studio-surface)] px-3 py-2 font-mono text-xs text-foreground">
                    (S1) &lt;d&gt;[中文] 雨好像快停了，我们出发吧。&lt;/d&gt;
                  </div>
                  <p className="text-[12px] text-muted-foreground">
                    提示：「公共美学提示词」仅放画面风格、镜头质感与光影基调，避免写入具体角色名，防止无关镜头出现串角。
                  </p>
                </div>

                <div className="flex flex-col gap-2 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-4">
                  <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                    <IconUserCheck className="size-4.5 text-emerald-500" />
                    <span>角色固定卡、连拍接力与工程包备份</span>
                  </div>
                  <ul className="flex flex-col gap-1.5 text-[12.5px] leading-relaxed text-muted-foreground list-disc pl-4">
                    <li>
                      <strong>角色固定卡（RefMod）</strong>：在左侧「角色卡」页勾选 1–4 张同角色参考图一键编译，跨镜头、跨项目稳定保持五官一致。
                    </li>
                    <li>
                      <strong>连续动作续拍</strong>：同一场景相邻分镜可开启「承接上一镜续拍」，自动基于上一镜尾部自然衔接，或右键成片截取尾帧作为下一镜首帧。
                    </li>
                    <li>
                      <strong>整包备份迁移</strong>：导出 <code className="rounded bg-[var(--studio-surface)] px-1">.mmxpack.zip</code> 会完整打包分镜参数、资产、成片与关联角色卡，换电脑或云端一键导入即可接着剪。
                    </li>
                  </ul>
                </div>
              </div>
            )}

            {guideTab === 'tips' && (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div className="flex flex-col gap-2.5 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-4">
                  <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                    <IconKeyboard className="size-4.5 text-[var(--studio-accent)]" />
                    <span>常用操作与快捷键</span>
                  </div>
                  <div className="grid grid-cols-1 gap-2 text-xs">
                    {[
                      { k: 'Space', v: '播放 / 暂停预览与分屏对比视频' },
                      { k: 'Ctrl + Enter', v: '快速触发当前分镜或快捷创作生成' },
                      { k: 'Ctrl + Z / Y', v: '导演台撤销 / 重做分镜与时间线改动' },
                      { k: '滚轮 / 拖拽', v: '对比视图内自由缩放并平移观察高清细节' },
                      { k: '历史素材选择', v: '全站所有参考图上传框均支持直接从历史上传或生成记录中复用' }
                    ].map((row) => (
                      <div
                        key={row.k}
                        className="flex items-center justify-between gap-3 rounded-lg bg-[var(--studio-surface)] px-3 py-2"
                      >
                        <kbd className="shrink-0 rounded border border-[var(--studio-border)] bg-[var(--studio-surface-2)] px-2 py-0.5 font-mono text-[11px] font-semibold text-foreground">
                          {row.k}
                        </kbd>
                        <span className="text-right text-muted-foreground">{row.v}</span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex flex-col justify-between gap-3 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/40 p-4">
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                      <IconPlugConnected className="size-4.5 text-emerald-500" />
                      <span>接入外部 AI 助手（MCP）</span>
                    </div>
                    <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                      在「系统设置 → MCP 服务」开启后，可将工作台开放给 Claude、Cursor、Codex 等 AI 助手，直接用自然语言帮你拆剧本、建工程、配资产、批量渲染分镜并导出成片。
                    </p>
                    <p className="text-[12.5px] leading-relaxed text-muted-foreground">
                      默认支持「只读浏览」与「全功能编排」两档权限，安全可控。
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" size="sm" onClick={() => jumpTo('settings')}>
                      前往 MCP 与系统设置
                      <IconArrowUpRight className="size-3.5" />
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => jumpTo('history')}>
                      查看全部生成历史
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* 保留上游生态项目入口 */}
        <div>
          <Card className="overflow-hidden border-[var(--studio-accent)]/45 bg-gradient-to-br from-blue-500/[0.06] via-[var(--studio-surface)] to-indigo-500/[0.05]">
            <CardContent className="p-6 flex flex-col gap-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-start gap-3.5">
                  <div className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-md">
                    <IconSparkles className="size-6" />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg font-bold tracking-tight text-foreground">
                        {BRAND_CONFIG.pixlab.name}
                      </h2>
                      <Badge variant="accent">上游生态推荐</Badge>
                      <Badge variant="success">Windows & macOS 免费</Badge>
                    </div>
                    <p className="mt-1 text-sm font-medium text-foreground/85">
                      {BRAND_CONFIG.pixlab.tagline}
                    </p>
                  </div>
                </div>

                <Button
                  size="pill"
                  variant="accent"
                  onClick={() => void telaApi.openExternalUrl(BRAND_CONFIG.pixlab.websiteUrl)}
                >
                  <IconWorld />
                  访问像素图图官网
                  <IconArrowUpRight />
                </Button>
              </div>

              <p className="text-[13.5px] leading-relaxed text-muted-foreground">
                {BRAND_CONFIG.pixlab.description}
              </p>

              {/* 四大亮点 */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {BRAND_CONFIG.pixlab.highlights.map((item) => (
                  <div
                    key={item.title}
                    className="flex flex-col gap-1 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface)]/85 p-3.5"
                  >
                    <div className="text-[14px] font-semibold text-foreground">{item.title}</div>
                    <div className="text-xs leading-relaxed text-muted-foreground">{item.desc}</div>
                  </div>
                ))}
              </div>

              {/* 底部快捷联动与社交入口 */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--studio-border)] pt-4">
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() =>
                      handleCopy('pixlab', BRAND_CONFIG.pixlab.websiteUrl, '像素图图官网地址')
                    }
                  >
                    {copiedId === 'pixlab' ? (
                      <IconCheck className="text-emerald-500" />
                    ) : (
                      <IconCopy />
                    )}
                    {BRAND_CONFIG.pixlab.websiteDisplay}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void telaApi.openExternalUrl(BRAND_CONFIG.pixlab.bilibiliUrl)}
                  >
                    <IconBrandBilibili className="text-sky-500" />
                    哔哩哔哩
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void telaApi.openExternalUrl(BRAND_CONFIG.pixlab.douyinUrl)}
                  >
                    <IconBrandTiktok />
                    抖音
                  </Button>
                </div>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setHomeSection('models')}
                >
                  <IconFolderSymlink className="text-emerald-500" />
                  去关联像素图图模型目录
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* 底部技术栈致谢 */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-muted-foreground">
          <span>技术架构：Tauri 2 · Rust · React 19 · TailwindCSS · shadcn/ui · TELA CUDA · FFmpeg</span>
          <span>随风版 · 基于 SmartRick / TelaStudio 二次开发</span>
        </div>
      </div>
    </div>
  )
}

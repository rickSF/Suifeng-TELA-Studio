// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
/** 随风项目与上游归属统一由此处维护。 */
import { version as studioVersion } from '../../../package.json'
export const PROJECT_REPOSITORIES = [
  {
    name: '随风 TELA Studio',
    role: '本项目',
    url: 'https://github.com/rickSF/Suifeng-TELA-Studio',
    description: '维护随风版工作台、模型兼容、配音与字幕和 AI 导演 MV。'
  },
  {
    name: 'SmartRick / TelaStudio',
    role: '工作台基础',
    url: 'https://github.com/SmartRick/TelaStudio',
    description: '提供桌面与 Web 工作台、导演台、时间线和工程管理。'
  },
  {
    name: 'sfumato-ai / tela',
    role: '推理引擎',
    url: 'https://github.com/sfumato-ai/tela',
    description: '提供图像与视频生成、画质增强所需的底层推理能力。'
  },
  {
    name: 'mailzwj / TelaDesktop',
    role: '功能参考',
    url: 'https://github.com/mailzwj/TelaDesktop',
    description: '为音频工具、素材管理和模型目录兼容提供设计参考。'
  }
] as const

export const BRAND_CONFIG = {
  appName: '随风 TELA Studio',
  appVersion: studioVersion,
  appTagline: 'AI 影视创作工作台 · 从画面构想到逐镜成片',

  // 同系列生态旗舰产品：像素图图（PixLab）
  pixlab: {
    name: '像素图图 AI 启动器',
    enName: 'PixLab AI Launcher',
    tagline: '一站式 ComfyUI 多环境、模型资产、图库与工作流桌面工作台',
    description:
      '如果你同时使用 ComfyUI 进行图像与视频创作，推荐免费下载像素图图桌面端：支持多环境隔离管理、一键扫描导入秋叶整合包、模型库去重与多环境共享、工作流版本回溯与缺失插件诊断。更支持与 TELA Studio 零复制共用同一份模型目录。',
    websiteUrl: 'https://pixlab.ricktim.cn/',
    websiteDisplay: 'pixlab.ricktim.cn',
    bilibiliUrl: 'https://space.bilibili.com/11954986',
    douyinUrl:
      'https://www.douyin.com/user/MS4wLjABAAAA2WMs3SkgcHWjZrIHupyGIoBOkRfPki91IJZzbYiWa6iTSKu43yOjaxhdDUe_Y13r',
    highlights: [
      {
        title: '多环境自由管理',
        desc: '同时管理多个 ComfyUI 目录，一键扫描导入秋叶整合包，告别环境冲突'
      },
      {
        title: '模型库零复制共享',
        desc: '自动扫描、去重与元信息管理，直接关联给 TELA Studio 省去几十 GB 重复下载'
      },
      {
        title: '工作流版本与诊断',
        desc: '自动备份历史版本、节点差异对比，一键定位缺失插件与模型依赖'
      },
      {
        title: '图库追溯 & 免费跨端',
        desc: '自动解析生成参数与提示词，Windows / macOS 全功能免费使用'
      }
    ]
  }
} as const

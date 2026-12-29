> 以下保留 SmartRick/TelaStudio 原始文档，已调整相对链接。随风版状态与使用方式见 [项目首页](../README.md)。

<div align="center">
  <img src="../src-tauri/icons/icon.png" alt="TELA Studio" width="76" height="76" />
  <h1>TELA Studio</h1>
  <p>
    <strong>零 Python · 零命令行的全能 AI 音视频与影像导演工作台</strong><br />
    基于 <code>sfumato-ai/tela</code> 纯 C++20 / CUDA 推理引擎构建，同时提供 <strong>Windows 绿色便携桌面端</strong> 与 <strong>Linux 云端无头 WebUI</strong>。
  </p>

  <p>
    <img src="https://img.shields.io/badge/Tauri-2.x-24C8D8?style=flat-square&logo=tauri&logoColor=white" alt="Tauri 2" />
    <img src="https://img.shields.io/badge/Rust-2021-DEA584?style=flat-square&logo=rust&logoColor=111" alt="Rust" />
    <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=111" alt="React 19" />
    <img src="https://img.shields.io/badge/TailwindCSS-v4-38BDF8?style=flat-square&logo=tailwindcss&logoColor=white" alt="TailwindCSS v4" />
    <img src="https://img.shields.io/badge/Engine-TELA%20CUDA-76B900?style=flat-square&logo=nvidia&logoColor=white" alt="TELA CUDA" />
    <img src="https://img.shields.io/badge/MCP-41%20Tools-6366F1?style=flat-square" alt="MCP 41 Tools" />
    <img src="https://img.shields.io/badge/License-Apache--2.0-10B981?style=flat-square" alt="Apache-2.0" />
  </p>

  <p>
    <a href="#界面一览">界面一览</a> ·
    <a href="#核心能力">核心能力</a> ·
    <a href="#支持模型与加速能力">支持模型</a> ·
    <a href="#系统架构">系统架构</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#mcp-自动化接入">MCP 接入</a>
  </p>
</div>

<br />

<div align="center">
  <img src="screenshots/quick-image.png" alt="TELA Studio 快捷创作台 — 图片创作" width="100%" />
  <br />
  <sub>快捷创作台 · H3-Image 高清文生图 / 改图 / 多图融合 / 二次采样细节精修</sub>
</div>

---

## 为什么做 TELA Studio？

原生命令行推理工具性能极强，但参数组合复杂、多镜头项目难以管理、资产复用效率低。**TELA Studio** 在不引入 Python 虚拟环境、不污染系统盘的前提下，用 **Rust + React** 把底层 `tela` C++20/CUDA 能力封装成开箱即用的可视化创作工作室：

- **双形态运行**：同一套源码既可编译为 **Windows 便携免安装桌面端（Tauri 2）**，也可通过 `--no-default-features --features web` 编译为零 GUI 依赖的 **Linux 云端无头 WebUI 服务（Axum）**。
- **创作链路闭环**：从「快捷创作台」单图/单视频快速试片，到「多镜头导演台」剧组资产管理、时间线编排、首尾帧接力与成片合并导出，再到「生成历史」全量归档与参数复现。
- **开箱生态复用**：内置硬件体检与显存量化推荐，支持**一键关联已有 ComfyUI / 自定义模型目录（零复制）**，也支持 ModelScope / HF 镜像源断点续传下载。
- **原生 Agent / MCP 协作**：内置 **41 项标准 MCP 工具（JSON-RPC over HTTP）**，让 Claude、Cursor、Codex 等 AI 助手直接接管剧本拆镜、快捷生图/生视频、超清放大与时间线渲染。

---

## 界面一览

<table>
  <tr>
    <td width="50%" align="center">
      <img src="screenshots/director-studio.png" alt="多镜头导演台" />
      <br />
      <strong>多镜头导演台</strong><br />
      <sub>剧组资产库、原子级 <code>@</code> 引用芯片、多轨时间线、多版本 Take 管理</sub>
    </td>
    <td width="50%" align="center">
      <img src="screenshots/home-projects.png" alt="工作空间与工程模板" />
      <br />
      <strong>工作空间与模板</strong><br />
      <sub>角色多镜 / 首尾帧转场 / 竖屏短剧 / 空白工程快速开拍，支持 <code>.mmxpack.zip</code> 工程包</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="screenshots/generation-history.png" alt="全客户端生成历史" />
      <br />
      <strong>全客户端生成历史</strong><br />
      <sub>自适应多列网格、磁盘缩略图缓存、分页检索、一键复现参数与 A/B 对比</sub>
    </td>
    <td width="50%" align="center">
      <img src="screenshots/quick-upscale.png" alt="超清放大工作台" />
      <br />
      <strong>图片 / 视频超清放大</strong><br />
      <sub>RelayVSR 2x/4x & SeedVR2 3B/7B 切换，支持细节锐化与同步卷帘/并排对比</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="screenshots/model-center.png" alt="模型中心与硬件体检" />
      <br />
      <strong>模型中心与生态共享</strong><br />
      <sub>GPU / 显存体检、23 套一键模型方案、ComfyUI 零复制共享目录与下载进度管理</sub>
    </td>
    <td width="50%" align="center">
      <img src="screenshots/settings-mcp.png" alt="系统设置与双主题" />
      <br />
      <strong>系统设置与双主题</strong><br />
      <sub>浅色 / 深色影棚主题、显存调度与量化策略、MCP 服务端点与持久化存储管理</sub>
    </td>
  </tr>
</table>

---

## 核心能力

| 模块 | 关键特性 |
| :--- | :--- |
| **快捷创作台** | · **视频创作**：支持首尾帧生成（最长 30 秒）、全能参考（多图 / 视频 / 音频挂载与 `@` 引用）、视频重绘 / 换装定锚 / 无损重配音、ControlNet 结构控制与 RefMod 角色固定卡<br>· **图片创作**：支持 H3-Image 文生图（最高 16MP）、参考修图、多图融合、可选「二次采样潜空间精修」提升高频细节<br>· **超清放大**：统一支持图片超清与视频超清（RelayVSR 2x/4x、SeedVR2 3B/7B），可细调噪点注入、细节锐化与块显存参数<br>· **预览与对比**：内置卷帘 / 居中分屏双对比模式、双视频同步时间轴播放、滚轮缩放拖拽观察、空格快捷键、最近创作直达参数详情弹窗 |
| **多镜头导演台** | · 完整分镜时间线、剧组共享资产库（图片 / 视频 / 音色 / 历史素材一键入库）、原子级 `@` 资产芯片与对白芯片 `(S1) <d>[Chinese] ...</d>`<br>· 支持顺延续写（`--extend`）、首尾帧接力、局部蒙版重绘与人脸精修（`--facefix`）、源视频智能转场切分、FFmpeg 音画多轨合成导出<br>· 所有参考素材上传位均支持「本地上传」与「从历史上传 / 生成历史中选择」 |
| **模型与存储管理** | · 自动识别本地与外部目录权重，零复制关联 ComfyUI / 自定义路径<br>· 严格遵循零 Base64 持久化原则：所有媒体走本地 HTTP Range 流式服务，生成结果自动在磁盘生成 WebP 缩略图按需加载 |
| **云端与自动化** | · `tela-studio-web` 单二进制无头服务，支持远程 GPU 容器（如仙宫云）部署，前端状态与路由 URL 同步、刷新直达原页面<br>· 内置 MCP Streamable HTTP 端点，覆盖项目管理、资产导入、镜头编排、快捷生图/生视频/超清及成片导出全流程 |

---

## 支持模型与加速能力

| 能力类别 | 支持模型 / 特性 | 说明 |
| :--- | :--- | :--- |
| **视频生成主模型** | H3-Video 14B / 27B / Distilled 14B & 27B | 支持 BF16 / INT8 / FP8 / Q4 量化档位，按显存自动推荐 |
| **图像生成与编辑** | H3-Image（文生图 / 参考修图 / 多图融合） | 支持 1K–4K / 8MP–16MP 画幅、Snapback 与两阶段二次采样精修 |
| **结构与身份控制** | ControlNet-Union v2 · RefMod 角色固定卡 | 支持深度 / 姿态 / 线稿视频与图像结构控制，以及 1–4 图快速炼制角色卡 |
| **画质超清放大** | RelayVSR (2x / 4x) · SeedVR2 (3B / 7B) | 覆盖视频与静态图超清，支持细节锐化与低显存分块推理 |
| **推理提速** | Spectral 光谱加速 · Cache 缓存加速 · TeaCache / SageAttention | 兼顾快速预览与最终成片画质 |

---

## 系统架构

后端采用清晰的分层模块化设计，桌面端与 WebUI 共享 100% 领域逻辑与命令契约：

```text
tela-studio/
├── packages/studio-ui/          # 共享 UI 组件库（@芯片输入框、参考素材卡、双屏对比器、时间线等）
├── src/                         # React 19 + TypeScript + TailwindCSS v4 前端
│   ├── features/
│   │   ├── quick/               # 快捷创作台（视频 / 图片 / 超清放大 / 最近创作详情）
│   │   ├── director/            # 多镜头导演台（分镜检查器 / 剧组素材箱 / 监视器 / 时间线）
│   │   ├── history/             # 全客户端生成历史、分页检索与参数详情弹窗
│   │   ├── models/              # 硬件体检、模型清单、一键方案与下载队列
│   │   ├── projects/            # 项目工作空间与工程模板
│   │   └── settings/            # 主题、显存预算、存储与 MCP 配置
│   ├── components/              # 通用业务组件（历史素材选择器、缩略图容错组件等）
│   └── lib/                     # Tauri IPC / Web HTTP 双传输层统一 API 客户端
├── src-tauri/src/               # Rust 核心后端（Desktop + Headless WebUI 双编译目标）
│   ├── tela/                    # 引擎体检、视频/图像/超清执行器、RefMod 与子进程管理
│   ├── models/                  # 模型目录扫描、ComfyUI 共享挂载与断点续传下载器
│   ├── media/                   # Range 流式媒体服务、磁盘缩略图缓存、FFmpeg 抽帧/探针
│   ├── project/                 # 工程 CRUD、资产导入、时间线导出与 .mmxpack.zip 打包
│   ├── quick_lab/               # 快捷创作会话、全客户端生成历史与分页索引
│   ├── commands/                # 对齐桌面端与 WebUI 的统一命令层
│   ├── web/                     # Axum 无头 WebUI HTTP 服务器与 SSE 事件流
│   ├── mcp/                     # 41 项标准 MCP 工具注册与 JSON-RPC 调度
│   └── bin/web_server.rs        # Linux / 云端无头入口（tela-studio-web）
├── scripts/                     # Windows 绿色便携整合包构建脚本
└── docs/screenshots/            # 项目界面截图资源
```

---

## 快速开始

### 环境要求

- **运行时**：NVIDIA GPU（推荐 16 GB+ 显存，24 GB+ 畅享全模型），无需安装 Python / Conda
- **开发编译**：Node.js 20+、`pnpm` 9+、Rust 1.80+

### 1. 本地桌面端开发（Windows / Tauri 2）

```powershell
# 安装前端依赖
pnpm install

# 前端类型检查与生产构建
pnpm build

# Rust 单元测试（桌面端）
pnpm cargo:test

# 启动桌面端开发模式（自动探测本地 tela 运行时与模型）
pnpm tauri:dev
```

### 2. 打包 Windows 绿色免安装整合包

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build-portable.ps1
```

默认生成全隔离、零 C 盘写入的绿色便携目录，内置运行时环境隔离与 Win32 Job Object 进程回收防显存残留。

### 3. Linux 云端无头 WebUI 编译与启动

零 GTK / WebKit 依赖，适合云端 GPU 容器与远程工作站部署：

```bash
# 1. 构建前端静态资源
pnpm install && pnpm build

# 2. 编译无头 WebUI 二进制
cargo build --release --manifest-path src-tauri/Cargo.toml \
  --no-default-features --features web --bin tela-studio-web

# 3. 启动服务（默认监听 0.0.0.0:8188）
./src-tauri/target/release/tela-studio-web --host 0.0.0.0 --port 8188 --dist ./dist
```

> 云端完整镜像部署与运维记录参见：[仙宫云 TELA 镜像部署维护文档](../仙宫云tela镜像部署维护文档.md)

---

## MCP 自动化接入

启动桌面端或 WebUI 后，系统自动暴露 MCP HTTP 端点（可在「系统设置 → MCP 服务」中查看地址与工具清单），在支持 MCP 的 AI 客户端中配置即可：

```json
{
  "mcpServers": {
    "tela-studio": {
      "url": "http://127.0.0.1:8188/mcp"
    }
  }
}
```

支持通过自然语言完成：硬件与模型体检、快捷文生图 / 文生视频 / 超清放大、创建导演工程、导入参考素材、批量编排分镜提示词与参数、触发渲染队列以及合并导出成片。

---

## 开源协议与致谢

- 本项目基于 [Apache License 2.0](../LICENSE) 协议开源。
- 底层推理能力由 [sfumato-ai/tela](https://github.com/sfumato-ai/tela) 纯 C++20 / CUDA 引擎驱动。
- 界面与桌面框架基于 Tauri 2、React 19、TailwindCSS v4、Radix UI、Lucide / Tabler Icons 与 FFmpeg 构建。

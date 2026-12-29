# 来源与授权记录

| 来源 | 当前关系 | 版本依据 |
|---|---|---|
| [SmartRick/TelaStudio](https://github.com/SmartRick/TelaStudio) | 保留 Git 历史和原 [LICENSE](LICENSE)。随风分支修改前端导航、模型发现、历史与路径、本地 AI、音频、MV、便携及维护工具。 | [上游提交](https://github.com/SmartRick/TelaStudio/commit/5411a5a61df8652351270b677cbe41c6c2a999e5) |
| [sfumato-ai/tela](https://github.com/sfumato-ai/tela) | 外部推理引擎。这里包含适配与转发壳源码，不含引擎二进制和权重。 | [v0.6.1](https://github.com/sfumato-ai/tela/releases/tag/v0.6.1) |
| [mailzwj/TelaDesktop](https://github.com/mailzwj/TelaDesktop) | 跟进音频工具、模型布局、素材管理和交互。评审版本不等于随包安装。 | [v0.20.0](https://github.com/mailzwj/TelaDesktop/releases/tag/v0.20.0) |

依赖锁定见 [pnpm-lock.yaml](pnpm-lock.yaml) 和 [Cargo.lock](src-tauri/Cargo.lock)。许可证和来源说明随源码保留。本仓库不分发模型、预编译运行时、个人项目或云镜像。对外发布前按实际依赖逐项核对许可、归属、修改说明、授权文件和再分发条件，尤其是引擎、FFmpeg、音频工具及各模型。

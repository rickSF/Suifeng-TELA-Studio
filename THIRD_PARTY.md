# 来源与授权记录

| 来源 | 当前关系 | 版本依据 |
|---|---|---|
| [SmartRick/TelaStudio](https://github.com/SmartRick/TelaStudio) | 保留 Git 历史和原 [LICENSE](LICENSE)。随风分支修改前端导航、模型发现、历史与路径、本地 AI、音频、MV、便携及维护工具。 | [上游提交](https://github.com/SmartRick/TelaStudio/commit/5411a5a61df8652351270b677cbe41c6c2a999e5) |
| [sfumato-ai/tela](https://github.com/sfumato-ai/tela) | 外部推理引擎。这里包含适配与转发壳源码，不含引擎二进制和权重。 | [v0.6.1](https://github.com/sfumato-ai/tela/releases/tag/v0.6.1) |
| [mailzwj/TelaDesktop](https://github.com/mailzwj/TelaDesktop) | 跟进音频工具、模型布局、素材管理和交互。评审版本不等于随包安装。 | [v0.20.0](https://github.com/mailzwj/TelaDesktop/releases/tag/v0.20.0) |

依赖锁定见 [pnpm-lock.yaml](pnpm-lock.yaml) 和 [Cargo.lock](src-tauri/Cargo.lock)。许可证和来源说明随源码保留。本仓库不分发模型、预编译运行时、个人项目或云镜像。对外发布前按实际依赖逐项核对许可、归属、修改说明、授权文件和再分发条件，尤其是引擎、FFmpeg、音频工具及各模型。


## H3 提示词规范

Windows 测试目录单独放置 `skills/h3-prompt-writing`，使用 [TelaDesktop](https://github.com/mailzwj/TelaDesktop) 随应用提供的 `SKILL.md`、`references/base-en.txt` 和 `references/ref-en.txt`。随附的 `SOURCE.md` 记录了 2026-12-13 的随应用分发说明。第三方原文与样例不纳入本源码仓库的 Apache 许可。本仓库包含独立实现的模式选择、视觉输入、格式组装与校验。程序按文件摘要检查后选取相关规则送入本机模型，独立源码构建未放置对应资源时会显示“内置 H3 规则”。运行无需启动其他客户端。

## 许可范围和发布检查

- [TelaStudio 原始 Apache-2.0 许可](https://github.com/SmartRick/TelaStudio/blob/5411a5a61df8652351270b677cbe41c6c2a999e5/LICENSE) 保存在根目录 [LICENSE](LICENSE)。保留上游历史及归属，修改文件标明随风版变更，另见 [NOTICE](NOTICE)。
- [TelaDesktop v0.20.0 许可](https://github.com/mailzwj/TelaDesktop/blob/v0.20.0/LICENSE) 为 Apache-2.0。保留原作者致谢。此处作为功能参考，未把该客户端作为随风版运行入口。
- [tela v0.6.1 许可](https://github.com/sfumato-ai/tela/blob/v0.6.1/LICENSE) 为 Business Source License 1.1。允许复制、修改、再分发和非生产使用，原件及其衍生物仍受其许可约束。生产用途须逐项核对 Additional Use Grant 的主体、关联方财务口径和托管服务排除项。未满足条件时须取得相应商业授权或停止该用途。每份引擎副本应显著展示引擎的许可，不能用本仓库的 Apache 许可替代。
- 本仓库采用工作台通过外部程序调用引擎的方案。公开源码不代表整合包、镜像、模型或托管业务已获授权。Windows 分发和 Linux 镜像均应分别保留工作台 LICENSE、NOTICE、引擎原始许可、第三方声明与适用的模型许可。上游项目名称用于说明来源。

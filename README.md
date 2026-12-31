# 随风 TELA Studio

从一段创意、一首歌或一张主体图开始，在导演台里编排分镜、逐镜生成和导出成片。

[看视频教程 · B 站 Ai_随风](https://space.bilibili.com/3546731499228115)

如果 TELA Studio 帮你做出了喜欢的作品，欢迎点一下右上角的 ⭐ **Star**，支持随风继续更新！

**V13 已发布**　Windows 工作台 1.0.5，搭配 TELA 0.6.3。随风二次开发的修改说明见 [NOTICE](NOTICE)。

[下载 Windows V13 整合包](https://pan.quark.cn/s/1e55ce993983) · [图文教程](https://ncn23j3mkzrg.feishu.cn/wiki/UUW8w5whgiMYSTkBz0DcVuQ2nZd) · [仙宫云 V13 公开镜像](https://www.xiangongyun.com/image/detail/2a0a3db9-bbb0-4aaf-9414-8ad1990f399b?r=H4V8MX)

体验 MAGI-2 时，建议在仙宫云选择单卡 48 GB 显存的实例。镜像使用费为每小时 0.50 元，算力与存储另计，具体以平台下单页为准。连接后打开「专业创作」，选择 MAGI-2，先用 8 步 DMD2 预览动作，再用 16 步 Spark 生成成片。详见[本地与云端算力切换](docs/COMPUTE.md)。

[开发指南](docs/DEVELOPMENT.md) · [更新记录](CHANGELOG.md) · [来源与授权](THIRD_PARTY.md) · [上游原始说明](docs/UPSTREAM.md)

## 目前能做什么

| 场景 | 入口及用法 |
|---|---|
| 视频和图片 | 在「快速创作」选择参考素材，或在「专业创作」选择模型、调整参数，调用本地模型优化提示词，生成后可从历史查看或定位作品。 |
| 算力切换 | 点击标题栏「本地算力」连接已运行的兼容服务。导演台可复制当前工程，云端生成历史可取回成片。 |
| 旧模型复用 | 模型中心先识别本地兼容权重。缺少文件时可选夸克或保留的原下载方式。 |
| 配音与字幕 | 使用本人或已获授权的参考人声生成配音。识别输出 TXT，有对齐模型时可导出 SRT。 |
| AI 导演 MV | 直接导入歌曲原声，填写画面构想，可追加主体图。先审分镜或立即逐镜生成，按需要补拍，最后在导演台合并导出。 |

MV 切镜目前参考音量起伏和停顿，未实现自动识别歌词语义和精确节拍。原声音轨独立保留，生成镜头默认静音。旁白配画面可主动选用配音结果。

## 使用与开发

- 已有整合包可从「启动图形界面.bat」进入。模型独立存放，升级前保留项目、配置和作品。
- [模型与历史整合包](https://pan.quark.cn/s/8d8d11832367) · [飞书使用教程](https://ncn23j3mkzrg.feishu.cn/wiki/UUW8w5whgiMYSTkBz0DcVuQ2nZd) · [更多教程入口](configs/kit-config.json)
- 在本地和自己的专属算力实例间切换，只需在执行端准备模型。[仙宫云注册（随风推荐链接）](https://www.xiangongyun.com/register/H4V8MX)。注册或部署云实例并非本地开发前提。
- 源码构建需要 Node.js、pnpm、Rust 和目标平台工具链。推理引擎、模型、FFmpeg 及音频和文本运行时单独准备。详见 [构建与测试](docs/DEVELOPMENT.md)。

## 项目与致谢

[随风 TELA Studio · rickSF/Suifeng-TELA-Studio](https://github.com/rickSF/Suifeng-TELA-Studio) 维护随风版源码、便携兼容、模型复用、配音字幕和 AI 导演 MV。沿用仓库内 [Apache License 2.0](LICENSE)。

感谢以下三个项目的作者、维护者和所有贡献者。

| 项目 | 对随风版的帮助 |
|---|---|
| [SmartRick/TelaStudio](https://github.com/SmartRick/TelaStudio) | 提供桌面与 Web 工作台源码、导演台、时间线和工程体系，是二次开发的基础。 |
| [sfumato-ai/tela](https://github.com/sfumato-ai/tela) | 提供底层推理引擎，驱动图像、视频生成和画质增强。 |
| [mailzwj/TelaDesktop](https://github.com/mailzwj/TelaDesktop) | 为音频工具、素材管理和模型兼容设计提供参考。 |


## 许可证范围

随风工作台源码按 [Apache-2.0](LICENSE) 提供。外部 [tela 引擎 v0.6.1](https://github.com/sfumato-ai/tela/blob/v0.6.1/LICENSE) 使用 Business Source License 1.1，生产使用和部分托管场景有额外条件。模型和外部运行时分别适用其自身的许可。详见 [来源与授权](THIRD_PARTY.md)。

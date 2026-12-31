# 开发与复测

## 代码和基线

当前本机三端维护线为 `maintenance/v12`，基准标签为 `v1.0.0`。此隔离仓库不配置外部推送地址。历史分支和远程约定仅用于识别来源。详见 [三端版本流程](../cloud/README.md)。

每批只在新开发分支执行一次 `pnpm version:next`，用 `pnpm version:check` 检查。默认从 1.0.0 到 1.0.1。构建期间保留上一批的验收清单。待三端产物齐备，记录本轮应用提交与标签，再更新 `configs/versions.json`、模型摘要与 Windows 说明，执行 `python -B tests/check-source.py --history`。清单里的 `upstreamCommit` 是 Git 祖先，`integratedUpstreamCommit` 是后续按差异合入的上游快照。验证通过后才登记维护提交。镜像 ID 独立维护，禁止将镜像 ID 作为软件版本。

- `src`、`packages` 和 `src-tauri` 是共用前端和桌面、Web 后端。`configs/versions.json` 记录当前运行版的源码提交及所依据的三个上游版本。文档或构建工具提交不自动修改运行版标识。
- `origin` 指向自有仓库。`upstream` 只读跟踪 [SmartRick/TelaStudio](https://github.com/SmartRick/TelaStudio)。`main` 保存验收过的源码，`develop` 为开发基线，`custom/studio-kit` 保留迁移起点。按需建立 `feature/*`、`sync/*` 与 `release/*`。上游合并只在单独工作树进行，禁止把自有 main 当成第三方上游。
- `pwsh -NoProfile -File scripts/check-upstreams.ps1` 只读三个上游，写本地 reports。退出码 0 表示一致，1 表示有差异，2 表示至少一项未知。评审模型格式、命令行、运行库和用户数据迁移后再升级。
- 用户数据、模型、密钥、安装包、机器专用维护流程和付费配置均在仓库外。新增文件明确列出后暂存，检查历史和变更范围。

## 从源码构建

在仓库根目录执行。使用锁文件，完整历史检查使用 Python 3 和 Git，浅克隆时省略 `--history`。提前安装 Rust、Node、pnpm 和平台编译依赖。Windows 桌面构建需要 MSVC、Windows SDK 和 WebView2。下列命令只构建或测试，不部署云资源。

```sh
python -X utf8 tests/check-source.py --history
pnpm install --frozen-lockfile
pnpm build
cargo test --manifest-path src-tauri/Cargo.toml --release --locked --features web --lib
```

Windows 桌面程序内嵌 dist，必须启用 custom-protocol。

```powershell
cargo build --manifest-path src-tauri/Cargo.toml --locked --release --features custom-protocol --bin tela-studio
```

Linux Web 服务可独立编译。前端产物来自同一提交。部署前单独设置运行根目录、模型、FFmpeg、音频和文本运行时。密钥按实例生成并安全注入。本地验证只绑定回环，未完成鉴权与隔离验收前禁止公开工作台。

```sh
cargo build --manifest-path src-tauri/Cargo.toml --release --locked --no-default-features --features web --bin tela-studio-web
```

## Windows 出厂模板

`packaging/windows` 保存启动器、使用说明、用户技能文本与转发壳 C# 源码。用户技能属于最终用户，维护者运维技能另行管理。`configs/versions.json` 中的 commit 指向程序构建时的提交，后续只改文档、清单或检查工具的提交不改变这个字段。`configs` 包含无个人信息的模板。`scripts/windows` 中的检查与打包工具以已经组装好的隔离候选目录为输入，不会从本仓库下载模型或补齐运行时。老版上游打包脚本只供对照。

- 转发壳需用 .NET Framework C# 编译器并引用 System.Web.Extensions，真实推理引擎放在 `bin/tela-engine.exe`。引擎、预览解码器、FFmpeg、音频与文本运行时、授权声明按对应版本另备。从仓库根复制 LICENSE、NOTICE 到候选目录，分别命名为 `LICENSE.Studio.txt`、`NOTICE.Studio.txt`。根目录 `LICENSE` 保留引擎原许可。切勿将 src、个人配置或用户模型直接复制到分发包。
- 先在隔离副本验收，再按用户确认的范围组装。技能源与随包嵌套归档须逐文件一致。`models` 是真实目录，只带预览解码器。候选与输出应互相独立，已有文件不覆盖。当前 V11 暂停打包。
- `tests/windows` 的实际生成测试只用于独立副本。音频与 MV 测试先在副本根创建空标记文件 `.studio-test-root`，准备许可范围内的测试人声、正确的测试端口和模型。禁止指向日常使用目录或未获授权的云端资源。
- 检查音频与字幕、MV 原声、逐镜生成、模型发现、历史去重、文件定位及旧工程。拟上线云端前补充跨实例隔离、网络中断与回传测试。付费测试先确认预算和停止条件。

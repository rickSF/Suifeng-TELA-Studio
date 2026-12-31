# 晨羽私测与双域入口

> **晨羽对接必读 · 2026-12-30**　每次先查[官方知识库](https://hpo724hww7.feishu.cn/wiki/KcvUwXWjSi0Jj7kg1HccAHocnFe)和[API 开放平台](https://www.chenyu.cn/console/APIOpen)，分别核对存储、制镜及 Pod 实例接口。已发布工作流另行计费。实例 ID 只定位目标。商店冷启动实测中，Studio 已就绪，平台提供的 Jupyter 凭据仍返回 403。修复后须从新实例复验自动配对和推理。禁止恢复共享口令或关闭认证。

部署者先核验应用、实例、来源、硬盘、版本散列和授权。以下文件不包含平台凭据、个人作品或模型。不要在用户有作品的原装机位操作。个人快照不等同于商店 POD。

## 晨羽目录约定

程序、前端、引擎、音频及推理工具、Breeze 环境入口、工作区和门户扩展源文件全部放入 `/root/suifeng-<版本>`。由 `/root/start.sh` 引导，启动前检查扩展注册和模型挂载。禁止依赖 `/opt/suifeng-*`、临时测试目录或旧版程序。会话材料仅在内存文件系统中生成。

`work/models` 使用真实目录。Pod 自备权重按清单摘要存入 `/poddata/suifeng-studio/weights/<SHA256>/<文件名>`，逐文件软链接到工作区。平台共享来源按该批授权核对。用户作品、上传、参考素材、凭据和配置不得写入共享盘。检查链接最终落点、普通用户可读性、大小和 SHA256。制镜前复验启动钩子、空闲时切换、双域登录、客户端配对和回退路径，另行验证新实例冷启动。

制镜前在实例上执行 `python3 -B check_layout.py /root/suifeng-v1.0.5`，参数按实际版本调整。检查器只读，拒绝旧程序依赖、断链及未共享的清单模型。路径检查不替代完整哈希、授权和普通账号冷启动验收。

## 构建和工作区

* 新建独立构建目录，在 Studio 源码根目录用 `git apply --check pod/chenyu-portal.patch` 核对补丁，再应用补丁。已经集成该补丁的源无需重复应用。采用单独的 Linux 构建目标和发行批次的 `SUIFENG_BUILD_ID`、`SUIFENG_MODEL_SET`。检查门户、SSE、会话隔离和限流测试。
* 安装目录放 `start-compute.sh`、`bin/tela-studio-web`、`pod/`、`web/`。Linux 使用 LF 换行，脚本和可执行程序须可执行。网页层完整使用同批清单，在 `web/` 放通用 `suifeng-launch.mjs`、本目录的 `suifeng-chenyu.mjs` 和构建产物。新文件不能覆盖旧资产后与旧资源混放。
* `work/` 隔离到单一用户。其下的 `models/`、`models/refmods/`、`projects/`、`outputs/`、`data/` 均为本人拥有的真实 0700 目录。仅为已核准的单个模型文件建立只读来源链接。按 `pod/cloud-models.json` 逐项核验大小和 SHA-256。不要将整个 `models/` 指向公共挂载。另将同版 `bin/`、`web/` 及已核准的运行库和工具链接到工作区。保留许可证，单独检查受限资料权限。
* `pod/release.json` 记录 side、buildId、modelSet、webManifest、nativePortal、eligibleForRelease。生成包时 `pod/production.sha256` 收录所有不可变部署文件的相对路径，不含自身、运行状态和个人工作区。安装前通过外部受信摘要核对包和全部依赖，启动器再做本地一致性检查。

## 单服务私有机

仅分配 Jupyter 映射的实例使用 `pod/start_private.py`，目录与上面的制镜检查路径一致，版本变化须同步更新目录与摘要。先在该目录的 work 下运行，服务只向实例内回环 18192 监听。客户端通过已经核验的专属安全通道访问。按启动生成临时口令，不制入镜像，不继承平台令牌。单服务机没有已验证的独立外部 WebUI 入口。不要把 Studio 资源放到 Jupyter 高权限域名。

### V12 制镜大小检查

[晨羽镜像大小优化指南](https://hpo724hww7.feishu.cn/docx/LOOMdomeEoTOMHxaM5Zcjs5inRd) 中的默认脚本针对 ComfyUI、Forge 和 WebUI。TELA 使用自己的目录，按相同原则迁移大文件并保留软链接，不直接运行会清理其他缓存的默认脚本。提交前至少等 30 秒刷新大小。

V12 的 Breeze 虚拟环境保留在项目内。仅允许将 site-packages 中已核验的 35 个大库链接到同 Pod 的 /poddata/suifeng-studio/runtime-v12/<SHA256>/<原文件名>。制镜前运行 check_layout.py 核对挂载、文件名和实际内容摘要，再用虚拟环境导入 PyTorch 等依赖。作品、私人备份和访问凭据不得写入共享目录。旧版本先归档到个人盘，回读校验通过且无进程依赖后才移出系统盘。

## 双服务 POD

只在平台映射已核实的独立应用环境安装。要求 Studio 8188 和已开启身份验证的 Jupyter Server 8888 各有专属 HTTPS 域名。两主机须为同一 32 位小写十六进制标识、同一区域，分别带 88 和 89 后缀。不能通过推算相邻地址证明平台授权。依赖 Python 3.10 及以上、Jupyter Server 2.x 和 Tornado，运行服务与 Jupyter 须有同一受保护的内存目录和同一系统用户。禁止降低平台原认证策略。

1. 仅在独立且获准的镜像环境，把 `pod/suifeng_portal.py` 安装到该 Jupyter 环境可导入路径，在 `jupyter_server_config.d/` 注册 `suifeng-portal.json`。保留系统启动命令、认证、XSRF 和跨域限制。
2. 部署层的 `nativePortal` 仅在双域包设为 true，`eligibleForRelease` 保持 false。平台原生启动钩子等待挂载和 Jupyter 可用后，单次执行 `python3 -B pod/service.py --paired-pod`。挂载或文件校验失败则停。不要在单服务机或个人验收机执行。若无原生启动钩子，仍需单独配置启动，不能宣称个人镜像自动开机可用。
3. 首次访问没有该机本人登录态时，在同一浏览器从控制台打开一次该机 Jupyter，再切回 Studio。正常情况下凭据自动换取，无需手抄。未登录、其他实例、错误来源、过期、重放及退出后均须拒绝。浏览器拒绝会话 Cookie 时提示一次。
4. 验收需真实核验两个平台映射、首页、登录与退出、重放拒绝、前端 11 文件摘要、27 项权重、模型能力、历史不变、独立客户端回连。重启和从镜像冷开须分别验证。离线验证或回环测试无法替代双域验收。

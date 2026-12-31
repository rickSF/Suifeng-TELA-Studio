# MAGI-2 私测服务 V13.1

仅用于已安装 V13 专业创作服务的独立私有测试机。未发布、未制镜。Windows 客户端 1.0.4，协议保留 parameterVersion=1。云端使用 sfumato-ai/tela f95327f1d3a417edd3fe3fbfb7bd479e87ebef60，在源码根应用 progress.patch。补丁只在 STUDIO_MAGI_PROGRESS 开启时记录阶段、真实采样步数与时间，不改变推理算法。

- GET /magi2/status 返回 media 能力列表和 cancelVersion=1。jobs[].progress 中 elapsed 为已用秒数，eta 为采样剩余秒数，空值表示尚无样本或已退出采样阶段。界面应区分采样完成和成片可下载。
- POST /magi2/render 接收原有 prompt、seed、request 和可选 settings。新增可选 media，数组元素仅含 kind 和 data。kind 可取 first、image、video、audio。data 为标准 Base64，无前缀。禁止直接传路径。素材按类型分别编号，首帧不占图片参考编号。首次提交和重试共用同一请求编号及相同素材。上限总计 32 MiB、20 件，首帧 1、图片 10、视频 5、音频 5。视频及独立音频每段 2–30 秒，各类合计不超过 60 秒。
- POST /magi2/cancel/{32位小写十六进制任务ID} 接受空 JSON 对象。与 render 同样验证工作台会话、Origin 和 X-Studio-Magi。取消仅对当前会话持有的运行任务生效。客户端需要继续轮询，待 cancelling 进入 cancelled 且 busy=false 后才能再次生成。取消任务不会关机。
- Linux 服务目录为 /root/magi-v12/v131，工作台会话由原服务签发，网关转发到回环 18191。旧进程留至本次关机，旧任务访问继续由原会话校验。upgrade.py 为一次性迁移脚本，不能重复执行。原网关模板、摘要、启动脚本及服务保存在 v131/before。旧引擎及旧 render.sh 原位保留。回滚前确认无任务，恢复旧网关模板、匹配的 SHA256SUMS 和 /scripts/start.d/magi-ui.sh，重新生成当前会话网关配置并验证 nginx。不要跨开机复用 active.conf。
- 离线运行 python3 test_ui.py 需 ffmpeg、ffprobe。云端实测另按预算审批。

## V13.2 私测

Windows 和云端页面默认标准质量，16 步、原生 25 fps、Spark 开、DMD2 关。快速预览使用 8 步、原生 12.5 fps、DMD2 开、Spark 关。两端显式发送完整参数。旧 API 仍支持自定义组合和 20 fps 转帧，未传设置时保留旧行为。启用 DMD2 时校验 v131/models/magi2_dmd2_v3_g0030.safetensors，权重 1.0。加速选项会影响画面，尤其是人物表情和对白。

仅对已升级的留盘机安装。保留 v131/bin/tela 和旧脚本，使用同一份 models/dit/model.safetensors.index.json。确认服务空闲并持有 /dev/shm/magi-render.lock 后，备份 v131 下的 server131.py、app.js 和 index.html，再替换这三项。将 render131.sh 安装到 /root/magi-v12/render132.sh，权限 0600。只重启私测服务，回滚时恢复备份并重启。此前迁移脚本不可重跑。

详见 [注意力扩展](attention/README.md)。Spark 使用 v132 CLI 的 --spark on 和相似度重排，和扩展互斥。

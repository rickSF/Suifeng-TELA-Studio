# MAGI-2 注意力扩展

仅验证单卡 SM89。以 /root/magi-v12/v132 为工作目录，复制本目录中的源文件，准备 v131 加过进度补丁的 TELA f95327f 源码副本 src。env.sh 和 bridge.cpp 依赖该留盘机的绝对路径、CUDA 12.8、GCC 13、Python 3.12、Torch 2.9.1+cu128 和 Triton 3.5.1。隔离目录 deps 使用 sageattention 1.0.6 和 comfy-kitchen 0.2.41。主模型始终共用上级 models。

1. 加载 source env.sh，准备 bin 和 triton 目录。运行 python prepare_sage.py 生成本地补丁，再依次执行 python patch.py 和 python spark.py，仅对新源码副本执行一次。
2. bash compile.sh 配置并编译，bash rebuild.sh 构建桥和 CLI。核实新二进制摘要后更新 verify132.py 内的固定值，平台去重后无执行权时才调用它。
3. 空闲时运行 python check.py 和 bash probe.sh 验证 CUDA 计算与嵌入调用。用实际任务的 MAGI_ATTN 对照调用次数和输出。缺少动态库、序列短于 12288 或布局不符时回到原版。计算错误终止生成。

SAGE 使用分块 INT8 QK、FP16 V 和校正后的 sink。SOL 在 RoPE 之后对生成区按帧做 Morton 排序，保留首帧和条件区，tau 取 -1.3。hybrid 首尾 SAGE，中间 SOL。单选 sol 时首尾原版。扩展走嵌入式 Python 和同一 CUDA 流，保留额外显存并禁用 CUDA graph。与 WF 的内核版本及阈值不同，测量总耗时前不能假定会提速。

参考 [WF-MAGI2](https://github.com/Work-Fisher/WF-MAGI2) 和 [Tela 教程](https://www.bilibili.com/video/BV1Cy2mz6ECb/)。不分发模型和第三方安装包。

Spark 由独立的 CUDA 分支完成，保留比例 25%。前 min(4, floor(总步数 / 4)) 步、每步最后一层及短序列使用全量注意力。复用 TELA 的 Hilbert 采样及 reblock，在每组 8 个查询头间轮流取样拟合一个共享 KV 头的投影，按组展开相同排序，仅重排主视频区。日志 MAGI_SPARK 记录各步首层的路径及行数。该实现参照教程展示的设置，未使用其二进制文件。

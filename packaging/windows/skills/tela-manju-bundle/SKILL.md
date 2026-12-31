---
name: tela-manju-bundle
description: 通过本机已解压的 tela 漫剧整合包（文件夹名通常为 tela-studio-bundle 或 tela-manju-bundle，入口是 tela.cmd）在本地 NVIDIA 显卡上生成图片和视频。用于为漫剧、短剧、分镜逐个镜头出图出片、用角色或场景参考图生成视频、生成带声音的视频、批量生成并拼接镜头。使用前会把每个镜头的描述改写成 H3 的标准格式提示词（英文正文加原文台词），再交给 tela。当用户提到 tela 整合包、漫剧整合包、tela.cmd，或要求用整合包给剧本、分镜、镜头清单生成画面时使用。需要用户提供整合包所在文件夹的路径。
---

# tela 漫剧整合包调用

随风 TELA Studio V12 的当前软件版本为 1.0.2，使用 tela 0.6.1。TelaDesktop 0.20.1 仅为功能对照基线。启动 `<包>\启动图形界面.bat` 进入 Studio。命令行使用 `<包>\tela.cmd`。
模型根为 `<包>\models`，只附带 `vae_approx\taeh3_decoder_int8.safetensors`。先检查可用模型，缺项按需从界面夸克入口补充，模型中心也提供原有下载源。下文 `<包>` 表示整合包所在目录。

## 1. 确认整合包位置

- 用户没给路径时，问一次整合包解压到了哪里，不要自行下载安装，也不要全盘搜索。
- 确认 `<包>\tela.cmd` 和 `<包>\models` 存在，否则告诉用户路径不对。
- 第一次使用时先运行自检，退出码为 0 才继续：

```powershell
& "<包>\tela.cmd" doctor
```

自检会输出引擎版本（`v0.6.1 (abi v5)`）、显卡（sm_89 / 16 GB）、`checkpoints | te=1 vae=3 lora=3`、ffmpeg=ok（装有 Qwen4 时 llm 也会列出）。

## 2. 必须遵守的规则

1. 只通过 `<包>\tela.cmd` 执行命令。不要运行裸的 `tela`，不要自行下载模型或升级程序。注意 `bin` 里有两个程序：`tela.exe` 是本包的**转发壳**（约 12 KB），`tela-engine.exe` 才是**真引擎**；两个都不能删、不能改名。
2. 每条生成命令都必须带 `--checkpoint`，文件名只能是下面两个之一：
   - 出视频：`minimax_h3_hybrid_fl2va_ref2va_b25-49.safetensors`
   - 出图片：`minimax_h3_image_pruned_bf16.safetensors`（只能出图）
3. 所有文件路径必须纯英文、不带空格，包括整合包路径、输出路径、参考图路径、提示词文件路径。路径含中文时，画面会生成完但写文件失败。中文文件先复制到英文路径再用。
4. 交给 tela 的提示词必须是标准格式，不能直接用分镜里的中文描述。每次生成前按第 6 节改写，存成 UTF-8 文本文件，再用 `--prompt "@文件路径"` 传入，不要把提示词直接写在命令行里。
5. 一次只运行一个生成任务，上一步结束后再运行下一个。图形界面正在生成时不要提交任务，两者会抢占显卡。
6. 默认逐镜头生成，不要一次提交很多镜头。分镜表 `--shots @文件.json` 支持中文提示词；要一次连续出多镜时使用，JSON 文件路径必须纯英文。`--shots` 不能与 `--prompt` 同时出现。
7. `--steps` 和 `--knots` 不能同时写。带加速 LoRA 的视频默认 `--steps 6`（配合 `--sampler lcm`）；25 步是图片模型的默认值，视频用 25 步会慢一个数量级。`--size` 的宽高必须是 32 的倍数。`--frames` 会自动吸附到 17k+5（22、39、56、73、90、107……），按 24 帧每秒估算时长。
8. 每个镜头使用不同的输出文件名，以便逐镜追踪。
9. 提示词格式以本技能 `references\h3-prompt-format.md` 为准。包里的官方英文文档（`<包>\skills\tela`）是 v0.5.19 时代的说明，命令示例使用裸 `tela` 和本包没有的模型名；需要查写法时可以参考，命令一律以本技能为准。
10. 保留用户现有的项目、历史、配置、草稿、模型及输出。
11. 先在副本验证更新，保留便携启动方式。维护见第 8 节。

## 3. 命令模板

在 PowerShell 中按下例调用，把 `<包>`、路径、种子换成实际值。以下模板均已在 RTX 4060 Ti 16GB 上实测通过。

加速视频（默认使用，6 步出片）。`--sampler lcm`、`--knots`、`--spark on` 三项与加速 LoRA 一起写：

```powershell
$vid  = 'minimax_h3_hybrid_fl2va_ref2va_b25-49.safetensors'
$pika = 'pika_h3_flex_ref2va_v1_bf16.safetensors'
$knots = '1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0'

& "<包>\tela.cmd" render --checkpoint $vid --lora "${pika}:1.0:fold" --sampler lcm --knots $knots --spark on --audio none --frames 22 --size 480x832 --seed 1 --prompt "@D:\work\prompt.txt" -o D:\work\shot_001.mp4
```

| 用途 | 在模板上改动 |
|---|---|
| 用参考图（角色设定图、场景图） | 加 `--ref "D:\work\ref\role.jpg"`，可重复写多张，顺序对应提示词里的 `<Picture 1>`、`<Picture 2>`；0.5.22 起参考后可跟 `:match` / `:max` 控制强度，或 `:prompt` 表示只作提示词参考不喂图 |
| 生成声音 | 把 `--audio none` 换成 `--audio generate` |
| 不用加速 | 把 LoRA、`--sampler`、`--knots`、`--spark` 四项换成 `--lora none` |
| 横屏 | `--size 832x480`（与竖屏像素数相同，未单独实测） |

常用参数：竖屏 480x832，方图 512x512；帧数 22（约 1 秒）、56（约 2 秒）、73（约 3 秒）。

出图片：

```powershell
& "<包>\tela.cmd" render --checkpoint minimax_h3_image_pruned_bf16.safetensors --lora none --image-vae auto --size 1024x1024 --seed 1 --prompt "@D:\work\prompt.txt" -o D:\work\still_001.png
```

一次连续出几镜（分镜表）。JSON 可为裸数组或带 `shots` 数组的文档，每镜可写 `prompt`、`seconds`（或 `frames`）、`chain`、`seed`、`prompt_neg`、`cfg`、`refs`、`refmods`（0.5.22 支持逐镜字段）：

```powershell
& "<包>\tela.cmd" render --checkpoint minimax_h3_hybrid_fl2va_ref2va_b25-49.safetensors --lora "${pika}:1.0:fold" --sampler lcm --knots $knots --spark on --audio none --size 480x832 --seed 1 --shots "@D:\work\board.json" -o D:\work\shots.mp4
```

耗时参考（RTX 4060 Ti 16GB）：22 帧 480x832 约 23~35 秒，73 帧 480x832 约 46~77 秒，1280x704 73 帧带声音约 109 秒，1024x1024 图片约 24 秒，2 镜分镜表约 117 秒。0.5.22 同卡实测：单镜 2 秒（56 帧，640×1120，6 步 w4a8）约 56 秒。换到其他显卡会有差异。

## 4. 批量做漫剧镜头

1. 把剧本或分镜整理成镜头清单：编号、镜头描述、台词和旁白、时长、画幅、使用的参考图、种子。清单给用户确认后再开始生成。
2. 按第 6 节把每个镜头改写成标准格式提示词，一个镜头一个提示词文件，逐条运行命令，前一条结束后再运行下一条。输出命名为 `shot_001.mp4`、`shot_002.mp4`。
3. 同一角色的镜头复用同一组角色参考图，以保持人物外观一致。
4. 某个镜头失败时，按第 5 节处理；同一镜头最多重试 2 次，可换种子或缩小尺寸、帧数。
5. 需要合成一集时，用包内 ffmpeg 拼接。先写一个清单文件，每行一个镜头，路径用正斜杠：

```
file 'D:/work/out/shot_001.mp4'
file 'D:/work/out/shot_002.mp4'
```

```powershell
& "<包>\ffmpeg\ffmpeg.exe" -y -f concat -safe 0 -i D:\work\out\list.txt -c copy D:\work\out\episode_01.mp4
```

拼接要求各镜头画幅一致。

6. 完成后告诉用户：每个镜头的文件路径、种子、是否成功；失败的镜头说明原因和已做过的重试。同时保存一份记录每个镜头参数的清单文件，方便以后复现。

## 5. 报错处理

| 现象 | 原因 | 处理 |
|---|---|---|
| 输出路径显示为乱码，`ffmpeg: WriteFile failed (win32 error 109)` | 路径含中文 | 把相关路径全部改成纯英文后重跑 |
| `no tensor model.diffusion_model...comfy_quant` | `--checkpoint` 不是本包的两个模型之一 | 改用第 2 节列出的文件名 |
| `image-only checkpoint only supports single-frame rendering` | 用图片模型出视频 | 视频改用视频模型 |
| `tela: --shots cannot be combined with --prompt` | 分镜表和提示词同时传了 | 二选一；界面走转发壳时由壳自动剥掉 `--prompt` |
| `shot N is missing a string 'prompt'` / 故事板被拒 | 故事板里有空提示词的镜头 | 补齐每一镜的提示词，再提交 |
| 提示显存不足 | 显卡被其他程序占用，或尺寸、帧数过大 | 关闭其他占显卡的程序；减小 `--frames` 或 `--size` |
| 命令窗口一闪就退，退出码是 -1073741819 | 程序启动即崩溃 | 先运行 `<包>\doctor.bat` 自检；仍失败用 `tela.cmd --version` 确认引擎文件完整（见第 8 节） |
| 旧版症状：`Win32 error 1113`，几秒内退出 | 包内引擎被换成了 0.5.19 及更早的旧版 | 换回本包 `bin` 里的 v0.6.1 引擎；`修复引擎.bat` 只会自检并提示，不再需要补丁 |

## 6. 提示词写法

每次生成都必须先做这一步，图片和视频都一样：

1. 读本技能文件夹里的 `references\h3-prompt-format.md`（与本文件在同一文件夹）。
2. 按其中的规则把镜头描述改写成标准格式：带参考图的视频用六段式，不带参考图的视频用三字段式，图片用两三句的简短描述。正文用英文，台词保留原文并放进 `<d>[Chinese] ...</d>` 标签。
3. 按其中的“提交前自检”逐项核对，特别是台词标签数量与剧本句数一致、参考图编号与 `--ref` 顺序一致。
4. 把结果存成 UTF-8 文本文件再交给 tela。

`h3-prompt-format.md` 末尾附有两个在本包实测通过的完整样例，可以照着写。

## 7. Studio 图形界面

- 项目保存在 `projects`，生成结果保存在 `outputs`。快速创作支持 H3 图片与视频、Ideogram 图片和超清放大。提示词优化使用 `tools\llama` 与 `models\llm` 内的 GGUF 主模型。
- 左侧「配音与字幕」直接调用 `tools\audio\0.9.9` 中的 audio.cpp 和包内 FFmpeg。在 `models\audio_models` 下分别检查 `tts\IndexTTS2.5-GGUF`、`Qwen3-ASR-1.7B-GGUF` 和可选 `Qwen3-ForcedAligner-0.6B-GGUF`。按需补充后点击「重新检测」。
- 音色配音使用本人或授权录音，输出 WAV。识别生成 TXT，有对齐结果时另存 SRT。在「最近导出」定位 `outputs\studio` 下的音频与字幕。
- 「AI 导演 MV」直接导入歌曲，保留原声。填写画面构想，可提供主体参考图。先审分镜或勾选立即逐镜生成。完成后从导演台导出，工程可从「全部项目」重开。给旁白配画面时才主动选择配音结果。

## 8. 升级与维护

核对 `versions.json`、`tela.cmd --version` 和 `doctor.bat`。升级前先备份项目与配置，参见 `references/release-sop.md`。


在模型中心选择 ComfyUI 根目录或它的 models 目录。H3 的 32B 和 Ideogram 的 8B 文本编码器可分别放在 text_encoders 或 clip 下，支持子目录。主模型可放在 diffusion_models 或 unet 下。请保留权重原名和分类。遇到同名文件，先查本地再查共享目录，按分类顺序优先选择浅层副本。零字节文件和失效链接会跳过。嵌套附件可能改用命令行生成。
音频创作和 LLM 推理在图片创作之后。配音与字幕中的音色设计可直接输入音色和试听文案，需要 Breeze TTS 2 权重与相应运行环境，仅供研究或非商业使用。主模型放在 llm 下独立目录，配套 mmproj 与所有分片放在一起。
图片优化请核对原图、参考图及蒙版缩略图，返回结果应显示处理的图片数量。视频编辑工具采样首帧。若未确认处理全部图片，请核对算力端版本、素材和配套读图组件，勿套用旧结果。

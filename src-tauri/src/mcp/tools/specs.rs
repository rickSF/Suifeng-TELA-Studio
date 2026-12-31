//! MCP 工具目录 Schema 定义与按访问模式（只读/全功能）过滤

use serde_json::{json, Value};

use crate::mcp::access::{is_tool_allowed, McpAccessMode, ToolRisk};
use crate::mcp::tools::McpToolSpec;

fn shot_patch_schema() -> Value {
    json!({
        "type": "object",
        "description": "分镜配置对象",
        "properties": {
            "title": { "type": "string" },
            "mode": { "type": "string", "enum": ["t2v", "i2v", "fl2v", "r2v", "v2v", "rv2v"] },
            "prompt": { "type": "string" },
            "durationSec": { "type": "number", "description": "0.5–30 秒（>15 秒自动滑窗长镜）" },
            "seed": { "type": ["integer", "null"], "description": "可选：本镜独立随机种子；留空或 null 则跟随工程全局设置（默认始终随机）" },
            "startFrame": { "type": ["string", "object", "null"] },
            "endFrame": { "type": ["string", "object", "null"] },
            "refs": {
                "type": "array",
                "description": "本镜局部参考图数组（每项可为 relPath 字符串或 { relPath, alias?, slotIndex? } 对象）",
                "items": { "type": ["string", "object"] }
            },
            "refVideos": {
                "type": "array",
                "description": "本镜局部参考视频数组（每项可为 relPath 字符串或 { relPath, alias?, slotIndex? } 对象）",
                "items": { "type": ["string", "object"] }
            },
            "refAudios": {
                "type": "array",
                "description": "本镜局部参考音频数组（每项可为 relPath 字符串或 { relPath, alias?, slotIndex? } 对象）",
                "items": { "type": ["string", "object"] }
            },
            "continuityFromPrev": { "type": "boolean" },
            "continuityOverlap": { "type": "integer" },
            "continuityRedraw": { "type": "number" },
            "audioMode": { "type": "string", "enum": ["generate", "mute", "source"] },
            "audioOverride": { "type": "boolean" },
            "selectedForRun": { "type": "boolean" },
            "dubMode": { "type": "boolean", "description": "保留源画面无损 AI 配音（与 remakeEnabled 互斥）" },
            "sourceStartSec": { "type": ["number", "null"], "description": "源视频切片起点（秒）" },
            "sourceEndSec": { "type": ["number", "null"], "description": "源视频切片终点（秒）" },
            "remakeEnabled": { "type": "boolean", "description": "开启 Viggle Remake 人物换装/视频编辑（与 dubMode 互斥）" },
            "remakeMode": { "type": "string", "enum": ["swap", "edit"] },
            "remakePins": {
                "type": "array",
                "items": {
                    "type": "object",
                    "required": ["relPath", "frame"],
                    "properties": {
                        "id": { "type": "string" },
                        "relPath": { "type": "string" },
                        "frame": { "type": "integer" }
                    }
                }
            },
            "controlRelPath": { "type": ["string", "null"], "description": "ControlNet-Union v2 控制图/视频相对路径（≤15s INT8/BF16）" },
            "controlStrength": { "type": "number" },
            "controlStart": { "type": "number" },
            "controlEnd": { "type": "number" },
            "maskRelPath": { "type": ["string", "null"] },
            "maskFeather": { "type": "integer" },
            "maskGrow": { "type": "integer" },
            "maskDenoise": { "type": "number" },
            "facefix": { "type": "boolean" },
            "refmodId": { "type": ["string", "null"] },
            "refmodStrength": { "type": "number" },
            "refImageSize": { "type": "string", "enum": ["match", "1024", "1280", "1536", "max"] },
            "loras": { "type": "array", "items": { "type": "object" } }
        }
    })
}

pub fn all_tool_specs() -> Vec<McpToolSpec> {
    vec![
        // --- A. 系统与算力 ---
        McpToolSpec {
            name: "tela_get_system_status",
            title: "获取系统与算力状态",
            description: "获取本机 NVIDIA GPU 型号、显存/内存余量、TELA 引擎运行态、已安装模型概况及导演台工程数量。",
            risk: ToolRisk::Read,
            input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
        },
        McpToolSpec {
            name: "tela_list_models",
            title: "查看已安装模型清单",
            description: "列出 TELA Studio 本地及关联目录中已就绪的视频主模型、静帧模型、LoRA、超分器、模型补丁（ControlNet）与 RefMod 角色固定卡。",
            risk: ToolRisk::Read,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "category": { "type": "string", "enum": ["all", "diffusion", "lora", "upscaler", "model_patches", "refmod", "vae", "text_encoder"] }
                }
            }),
        },
        McpToolSpec {
            name: "tela_list_model_packs",
            title: "查看模型中心套餐与存储占用",
            description: "列出模型中心全部预设模型组（MiniMax-H3 视频核心/FL2VA/FastH3/NVFP4、Ideogram 4.6/H3-Image 静帧、AnyFlow/pi-H3/CodecOPSD 加速、RelayVSR 2x/4x & SeedVR2 3B/7B & 潜空间 2K 超分、Viggle Remake/ControlNet 编辑控图）的安装状态、推荐方案及本地磁盘占用。",
            risk: ToolRisk::Read,
            input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
        },
        McpToolSpec {
            name: "tela_get_config",
            title: "读取引擎与客户端运行配置",
            description: "读取当前显存预算（vramBudget）、内存预算、量化方案（quantProfile）、视频解码精度（videoVaePrecision）、闲置卸载秒数、下载源与关联 ComfyUI 模型目录（不含敏感令牌）。",
            risk: ToolRisk::Read,
            input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
        },
        McpToolSpec {
            name: "tela_update_config",
            title: "修改引擎与客户端运行配置",
            description: "修改显存预算（auto/3gb/4gb/6gb/8gb/10gb/12gb/14gb/16gb/24gb）、内存预算、量化档位（auto/int8/w4a8/nvfp4）、视频解码精度（auto/fp16）、闲置卸载秒数或下载镜像源，可选立即重启引擎生效。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "vramBudget": { "type": "string" },
                    "ramBudget": { "type": "string" },
                    "quantProfile": { "type": "string", "enum": ["auto", "int8", "w4a8", "nvfp4"] },
                    "videoVaePrecision": { "type": "string", "enum": ["auto", "int8", "fp16"] },
                    "idleUnloadSeconds": { "type": "integer" },
                    "downloadMirror": { "type": "string", "enum": ["modelscope", "hf-mirror", "huggingface"] },
                    "comfyuiModelsDir": { "type": ["string", "null"] },
                    "platoKey": { "type": ["string", "null"] },
                    "restartEngine": { "type": "boolean", "description": "修改冷参数后是否立即重启引擎，默认 false" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_engine_control",
            title: "控制 TELA 推理引擎",
            description: "控制本地 TELA 推理引擎：启动（start）、释放显存（free_vram）、热重启（restart）或停止（stop）。",
            risk: ToolRisk::Execute,
            input_schema: json!({
                "type": "object",
                "required": ["action"],
                "properties": {
                    "action": { "type": "string", "enum": ["start", "free_vram", "restart", "stop"] }
                }
            }),
        },
        McpToolSpec {
            name: "tela_cancel_render",
            title: "停止当前正在执行的生成任务",
            description: "取消客户端或 MCP 当前正在推理的视频、静帧或超清放大任务。",
            risk: ToolRisk::Execute,
            input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
        },
        McpToolSpec {
            name: "tela_get_task_status",
            title: "查询后台异步 MCP 任务状态",
            description: "查询通过 async=true 提交的后台 MCP 渲染/生图/超清/导出任务进度与结果；task.status 枚举值为 running / succeeded / failed，批量多镜渲染期间会持续返回 task.progress（completedShots/totalShots/percent/currentShotId/renderedTakes）；省略 taskId 时列出最近异步任务及当前 GPU 占用状态。",
            risk: ToolRisk::Read,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "taskId": { "type": "string", "description": "异步任务 ID（mcptask_...），省略则列出最近任务" },
                    "limit": { "type": "integer", "description": "列表上限（1-100），默认 20" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_get_storage_diagnostics",
            title: "查看云端磁盘与缓存诊断",
            description: "查询数据盘总容量/剩余空间、本地模型体积，以及溢写缓存（spill）、临时缓存（cache）、实时预览帧与临时上传文件体积。",
            risk: ToolRisk::Read,
            input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
        },
        McpToolSpec {
            name: "tela_cleanup_caches",
            title: "清理临时缓存与溢写文件",
            description: "清理 cache / live_preview / uploads 临时文件；传 stopEngineFirst=true 时可先停止闲置引擎以彻底回收 spill 溢写缓存。",
            risk: ToolRisk::Execute,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "stopEngineFirst": { "type": "boolean", "description": "是否先停止引擎以一并回收 spill 溢写文件，默认 false" }
                }
            }),
        },
        // --- B. 视觉审片、媒体库与 FFmpeg 工具 ---
        McpToolSpec {
            name: "tela_inspect_media",
            title: "视觉查看图片或抽帧审片",
            description: "读取项目或快速创作目录内的图片（自动缩放为轻量 JPEG 通过 MCP 原生 image 块返回）或视频（用 FFmpeg 均匀抽取 1-4 帧拼图审片），同时返回分辨率与时长元数据。",
            risk: ToolRisk::Read,
            input_schema: json!({
                "type": "object",
                "required": ["relPath"],
                "properties": {
                    "relPath": { "type": "string", "description": "受控相对路径，例如 projects/<id>/assets/xxx.png 或 outputs/quick/videos/xxx.mp4" },
                    "maxSide": { "type": "integer", "description": "预览图最长边像素（256-1280），默认 960" },
                    "gridFrames": { "type": "integer", "description": "视频审片均匀抽帧数量（1-4，默认 4 帧 2x2 拼图）" },
                    "timeSec": { "type": "number", "description": "可选：仅查看视频指定秒数的单帧" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_list_assets",
            title: "检索全客户端可用媒体资源库",
            description: "跨快速创作、所有历史上传素材（outputs/quick/inputs、sources 与项目 assets）、导演项目（分镜成片/剧组图视音/工作坊图/截帧/提取音轨）与导出影片聚合检索可复用资产，返回相对路径与来源信息。",
            risk: ToolRisk::Read,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "mediaType": { "type": "string", "enum": ["all", "image", "video", "audio"], "description": "按媒介筛选，默认 all" },
                    "source": { "type": "string", "enum": ["all", "uploads", "generated"], "description": "按来源筛选：all=全部、uploads=历史上传与剧组素材、generated=AI 生成产物，默认 all" },
                    "search": { "type": "string", "description": "按文件名、提示词或项目名过滤" },
                    "limit": { "type": "integer", "description": "返回数量上限（1-200），默认 40" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_capture_video_frame",
            title: "截取视频帧到项目资产",
            description: "从项目内视频的指定时间点（或首/尾帧）截取一帧 PNG 落盘到项目 assets 目录，可用于下一镜首帧接力。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "videoRelPath"],
                "properties": {
                    "projectId": { "type": "string" },
                    "videoRelPath": { "type": "string", "description": "视频相对路径" },
                    "position": { "type": "string", "enum": ["time", "first", "last"], "description": "截取位置，默认 time" },
                    "timeSec": { "type": "number", "description": "position=time 时的秒数，默认 0" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_extract_audio",
            title: "提取视频音轨到项目资产",
            description: "用 FFmpeg 从项目内视频无损提取 WAV 音轨并计算波形包络，供参考音色或多轨配音使用。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "videoRelPath"],
                "properties": {
                    "projectId": { "type": "string" },
                    "videoRelPath": { "type": "string" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_detect_video_scenes",
            title: "智能检测视频场景切点",
            description: "用 FFmpeg 分析本地视频的镜头切换时间点与分段列表，适合拆镜或参考重拍规划。",
            risk: ToolRisk::Read,
            input_schema: json!({
                "type": "object",
                "required": ["videoRelPath"],
                "properties": {
                    "videoRelPath": { "type": "string", "description": "视频相对路径" },
                    "threshold": { "type": "number", "description": "切点灵敏度（0.1-0.8），默认 0.32" },
                    "minSceneSec": { "type": "number", "description": "最短镜头秒数，默认 1.5" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_create_refmod",
            title: "制作可复用 RefMod 角色固定卡",
            description: "将 1-6 张角色参考图预编码为本地 RefMod 特征卡（models/refmods/<name>.safetensors），供多项目稳定复用同一角色外貌。",
            risk: ToolRisk::Execute,
            input_schema: json!({
                "type": "object",
                "required": ["name", "refRelPaths"],
                "properties": {
                    "name": { "type": "string", "description": "角色卡名称（建议使用字母数字下划线）" },
                    "refRelPaths": { "type": "array", "items": { "type": "string" }, "description": "参考图相对路径数组（也支持 http/https URL，服务端自动流式落盘）" },
                    "description": { "type": "string", "description": "可选角色外貌描述" },
                    "async": { "type": "boolean", "description": "设为 true 时立即返回 taskId 在后台执行，默认 false" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_delete_refmod",
            title: "删除本地 RefMod 角色固定卡",
            description: "删除本地 models/refmods/ 中指定的 RefMod 角色卡文件。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "required": ["name"],
                "properties": {
                    "name": { "type": "string", "description": "要删除的角色卡名称" }
                }
            }),
        },
        // --- B2. 全客户端统一生成历史 ---
        McpToolSpec {
            name: "tela_history_list",
            title: "查询全客户端生成历史",
            description: "分页查询涵盖快速创作、导演分镜、工作坊、超清放大、成片导出与 MCP 触发的全部图片/视频生成记录，含提交时间、耗时、提示词与核心参数。",
            risk: ToolRisk::Read,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "mediaKind": { "type": "string", "enum": ["all", "video", "image"] },
                    "source": { "type": "string", "enum": ["all", "quick_lab", "director", "director_shot", "director_workshop", "director_upscale", "director_export", "mcp"] },
                    "status": { "type": "string", "enum": ["all", "succeeded", "failed", "cancelled"] },
                    "projectId": { "type": "string" },
                    "search": { "type": "string" },
                    "limit": { "type": "integer", "description": "默认 30，最大 200" },
                    "offset": { "type": "integer", "description": "分页偏移量，默认 0" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_history_get",
            title: "查看单条生成历史详情",
            description: "按 recordId 读取单条生成记录的完整提交时间、完成时间、生成耗时、提示词、负向提示词、模型、参考图路径与所有生成参数。",
            risk: ToolRisk::Read,
            input_schema: json!({
                "type": "object",
                "required": ["recordId"],
                "properties": {
                    "recordId": { "type": "string" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_history_delete",
            title: "删除生成历史记录（支持单条与批量）",
            description: "删除单条（recordId）或批量（recordIds）生成历史记录；传 deleteFile=true 时可同时清理独立快速创作产物文件（项目分镜受保护）。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "recordId": { "type": "string", "description": "单条历史记录 ID" },
                    "recordIds": { "type": "array", "items": { "type": "string" }, "description": "批量删除的历史记录 ID 数组" },
                    "deleteFile": { "type": "boolean", "description": "默认 false" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_history_clear_failed",
            title: "一键清理失败与已取消的生成历史",
            description: "批量移除全客户端生成历史中所有状态为 failed 或 cancelled 的记录，保持历史库整洁。",
            risk: ToolRisk::Write,
            input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
        },
        // --- C. 导演台工程与轨道编排 ---
        McpToolSpec {
            name: "tela_director_list_projects",
            title: "列出导演台工程",
            description: "列出本机所有 TELA Studio 导演台工程摘要（ID、名称、画幅、分镜数、已出片数、总时长）。",
            risk: ToolRisk::Read,
            input_schema: json!({ "type": "object", "properties": {}, "additionalProperties": false }),
        },
        McpToolSpec {
            name: "tela_director_get_project",
            title: "查看导演台工程详情",
            description: "查看指定工程的完整画布、管线预设、公共资产池（附带 mentionTag <Picture N> 与 @别名）、分镜轨道、Take 版本与多轨音频。",
            risk: ToolRisk::Read,
            input_schema: json!({
                "type": "object",
                "required": ["projectId"],
                "properties": {
                    "projectId": { "type": "string" },
                    "compact": { "type": "boolean", "description": "为 true 时返回精简摘要，节省上下文，默认 false" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_director_create_project",
            title: "新建导演台工程",
            description: "新建 TELA Studio 导演台工程，可选传入画幅、全局 commonPrompt 与初始分镜数组（支持直接写 @别名 自动归一化）。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "title": { "type": "string", "description": "工程名称" },
                    "template": { "type": "string", "enum": ["comic_r2v", "cinema_fl2v", "vertical_short", "blank"] },
                    "aspectRatio": { "type": "string", "enum": ["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "4:5", "5:4", "21:9"] },
                    "commonPrompt": { "type": "string", "description": "全局风格前置提示词，支持用 @别名 或 <Picture/Video/Audio N> 引用全局资产（未引用的全局资产不会传入）" },
                    "shots": { "type": "array", "items": { "type": "object" }, "description": "可选初始分镜列表" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_director_update_project",
            title: "更新导演台工程配置",
            description: "更新工程名称、全局 commonPrompt、画布参数（aspectRatio/megapixels/customWidth/customHeight/fps/audioMode）或管线参数（preset/steps/cfg/negativePrompt/sampler/seed/autoRandomSeed/useTurboLora/turboStrength/turboEngine/spectralMode/stepCache/upscaler/latentUpscaler/codecOpsd/windowFrames/windowOverlap/模型覆盖）。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "required": ["projectId"],
                "properties": {
                    "projectId": { "type": "string" },
                    "title": { "type": "string" },
                    "description": { "type": "string" },
                    "commonPrompt": { "type": "string" },
                    "commonEnabled": { "type": "boolean" },
                    "canvas": {
                        "type": "object",
                        "properties": {
                            "aspectRatio": { "type": "string", "enum": ["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "4:5", "5:4", "21:9"] },
                            "megapixels": { "type": "number" },
                            "customWidth": { "type": "integer" },
                            "customHeight": { "type": "integer" },
                            "fps": { "type": "integer" },
                            "audioMode": { "type": "string", "enum": ["generate", "mute", "source"] }
                        }
                    },
                    "pipeline": {
                        "type": "object",
                        "properties": {
                            "preset": { "type": "string", "enum": ["turbo_draft", "spectral_fast", "standard", "master_vsr", "custom"] },
                            "steps": { "type": "integer" },
                            "cfg": { "type": "number" },
                            "negativePrompt": { "type": "string" },
                            "sampler": { "type": "string" },
                            "seed": { "type": "integer" },
                            "autoRandomSeed": { "type": "boolean" },
                            "useTurboLora": { "type": "boolean" },
                            "turboStrength": { "type": "number" },
                            "turboEngine": { "type": "string", "enum": ["auto", "anyflow2", "pih3_4step", "pih3_2step", "fasth3"] },
                            "spectralMode": { "type": "string", "enum": ["off", "on", "speed"] },
                            "stepCache": { "type": "string", "enum": ["off", "liteca", "tea"] },
                            "upscaler": { "type": "string", "enum": ["none", "relayvsr", "relayvsr-x4", "seedvr2", "seedvr2-7b"] },
                            "latentUpscaler": { "type": "string", "enum": ["none", "h3_3d"] },
                            "codecOpsd": { "type": "boolean" },
                            "windowFrames": { "type": "integer" },
                            "windowOverlap": { "type": "integer" },
                            "fl2vaModel": { "type": ["string", "null"] },
                            "ref2vaModel": { "type": ["string", "null"] },
                            "fl2vaTurboLora": { "type": ["string", "null"] },
                            "ref2vaTurboLora": { "type": ["string", "null"] }
                        }
                    },
                    "videoTrackMuted": { "type": "boolean" },
                    "videoTrackVolume": { "type": "number" },
                    "runSelectEnabled": { "type": "boolean", "description": "是否启用仅渲染已勾选分镜模式" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_director_delete_project",
            title: "删除导演台工程",
            description: "删除指定导演台工程及其所有关联素材、成片与缩略图文件。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "required": ["projectId"],
                "properties": {
                    "projectId": { "type": "string" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_director_duplicate_project",
            title: "复制导演台工程副本",
            description: "完整复制指定导演台工程（含共享资产、分镜与成片文件）作为独立副本。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "required": ["projectId"],
                "properties": {
                    "projectId": { "type": "string" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_director_export_pack",
            title: "导出导演台工程包 (.mmxpack.zip)",
            description: "将完整导演台工程（含全部配置、分镜、资产、成片、外部引用素材与关联本地 RefMod 角色卡）打包为自包含 .mmxpack.zip 工程包，便于跨设备迁移或归档。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "required": ["projectId"],
                "properties": {
                    "projectId": { "type": "string" },
                    "outZipPath": { "type": "string", "description": "可选自定义输出 .mmxpack.zip 绝对路径，省略则保存到 outputs/" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_director_import_pack",
            title: "导入导演台工程包 (.mmxpack.zip)",
            description: "从本机路径、相对路径或远程 HTTP/HTTPS URL 导入 .mmxpack.zip 工程包，自动分配新项目 ID、重写全部资产路径并还原随包角色卡。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "zipPath": { "type": "string", "description": "工程包本地绝对路径（也支持 http/https URL）" },
                    "relPath": { "type": "string", "description": "受控目录内相对路径（如 outputs/xxx.mmxpack.zip）" },
                    "mediaUrl": { "type": "string", "description": "远程工程包 HTTP/HTTPS URL" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_director_manage_assets",
            title: "管理项目共享资产池与源视频",
            description: "管理工程共享资产池（add / rename / remove）及视频重绘/Viggle Remake/无损配音所需的源视频时间轴（set_source_video / clear_source_video）：支持 localPath、mediaUrl（远程流式下载落盘）或 relPath。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "action"],
                "properties": {
                    "projectId": { "type": "string" },
                    "action": { "type": "string", "enum": ["add", "rename", "remove", "set_source_video", "clear_source_video"] },
                    "kind": { "type": "string", "enum": ["image", "video", "audio"], "description": "add/rename/remove 时的资产类型，默认 image" },
                    "localPath": { "type": "string", "description": "导入服务端磁盘绝对路径（也支持直接传 http/https URL）" },
                    "mediaUrl": { "type": "string", "description": "从远程 HTTP/HTTPS URL 流式拉取图片/视频/音频并落盘" },
                    "relPath": { "type": "string", "description": "复用已有项目/快速创作相对路径" },
                    "alias": { "type": "string", "description": "资产别名（如 女主 / 咖啡馆）" },
                    "assetId": { "type": "string", "description": "rename / remove 时定位资产 ID" },
                    "newAlias": { "type": "string", "description": "rename 时的新别名" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_director_arrange_shots",
            title: "编排分镜轨道",
            description: "对工程分镜轨道执行增删改排：add / update / batch_update（保留已有 Take）/ remove / reorder / replace_all；自动把提示词中的 @别名 归一化为 <Picture N>，支持 Viggle Remake Swap/Edit + 关键帧定锚、ControlNet 结构控制、无损配音 dubMode、源片切片区间、局部蒙版与人脸精修。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "action"],
                "properties": {
                    "projectId": { "type": "string" },
                    "action": { "type": "string", "enum": ["add", "update", "batch_update", "remove", "reorder", "replace_all"] },
                    "shotId": { "type": "string" },
                    "shotIndex": { "type": "integer" },
                    "insertIndex": { "type": "integer" },
                    "shot": shot_patch_schema(),
                    "updates": { "type": "array", "items": { "type": "object" } },
                    "orderShotIds": { "type": "array", "items": { "type": "string" } },
                    "shots": { "type": "array", "items": { "type": "object" } },
                    "compact": { "type": "boolean" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_director_manage_takes",
            title: "管理分镜成片 Take 版本",
            description: "切换指定分镜当前激活成片（set_active）或删除指定 Take 及关联视频文件（delete）。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "shotId", "takeId", "action"],
                "properties": {
                    "projectId": { "type": "string" },
                    "shotId": { "type": "string" },
                    "takeId": { "type": "string" },
                    "action": { "type": "string", "enum": ["set_active", "delete"] }
                }
            }),
        },
        McpToolSpec {
            name: "tela_director_manage_audio_tracks",
            title: "编排导演台多轨独立音频",
            description: "管理项目多轨独立音频（音效/旁白/背景音乐）：新增/修改/删除音轨（add_track/update_track/remove_track）及向音轨添加/调整/删除音频片段（add_clip/update_clip/remove_clip）。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "action"],
                "properties": {
                    "projectId": { "type": "string" },
                    "action": { "type": "string", "enum": ["add_track", "update_track", "remove_track", "add_clip", "update_clip", "remove_clip"] },
                    "trackId": { "type": "string" },
                    "clipId": { "type": "string" },
                    "name": { "type": "string" },
                    "role": { "type": "string", "enum": ["sfx", "voice", "bgm"] },
                    "volume": { "type": "number" },
                    "muted": { "type": "boolean" },
                    "solo": { "type": "boolean" },
                    "locked": { "type": "boolean" },
                    "relPath": { "type": "string", "description": "add_clip 时音频相对路径" },
                    "localPath": { "type": "string", "description": "add_clip 时导入服务端磁盘绝对音频路径（也支持 http/https URL）" },
                    "mediaUrl": { "type": "string", "description": "add_clip 时从远程 HTTP/HTTPS URL 流式拉取音频" },
                    "startSec": { "type": "number" },
                    "trimStartSec": { "type": "number" },
                    "durationSec": { "type": "number" },
                    "fadeInSec": { "type": "number" },
                    "fadeOutSec": { "type": "number" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_director_validate_project",
            title: "零成本静态预检工程",
            description: "不消耗 GPU 对工程执行全链路静态预检：检查空提示词、悬空 <Picture N>、未解析 @别名、文件缺失、全局提示词角色污染、对白语速与 MiniMax H3 17k+5 帧对齐。",
            risk: ToolRisk::Read,
            input_schema: json!({
                "type": "object",
                "required": ["projectId"],
                "properties": {
                    "projectId": { "type": "string" },
                    "shotIds": { "type": "array", "items": { "type": "string" } }
                }
            }),
        },
        McpToolSpec {
            name: "tela_director_render_shot",
            title: "渲染导演台分镜",
            description: "调用 TELA 推理引擎渲染指定分镜（或按 shotIds 顺序渲染多镜），自动注册回写 Take 与缩略图；云端推荐传 async=true 配合 tela_get_task_status 轮询防反代 504。",
            risk: ToolRisk::Execute,
            input_schema: json!({
                "type": "object",
                "required": ["projectId"],
                "properties": {
                    "projectId": { "type": "string" },
                    "shotId": { "type": "string", "description": "渲染单个分镜 ID" },
                    "shotIds": { "type": "array", "items": { "type": "string" }, "description": "批量渲染多个分镜 ID（与 shotId 二选一，均省略则渲染所有已勾选分镜）" },
                    "freeVramBeforeRun": { "type": "boolean", "description": "渲染前先清理一次显存缓存，默认 false" },
                    "async": { "type": "boolean", "description": "云端防反代 504 推荐：设为 true 立即返回 taskId 后台执行，默认 false" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_director_upscale_take",
            title: "对分镜成片执行 2x/4x 超清放大",
            description: "使用 RelayVSR（2x/4x）或 SeedVR2（3B/7B）对指定分镜的成片 Take 执行超清放大，并自动保存为该分镜的最新版本。",
            risk: ToolRisk::Execute,
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "shotId"],
                "properties": {
                    "projectId": { "type": "string" },
                    "shotId": { "type": "string" },
                    "takeId": { "type": "string", "description": "可选：指定 Take ID，省略则取当前激活版本" },
                    "upscaler": { "type": "string", "enum": ["relayvsr", "relayvsr-x4", "seedvr2", "seedvr2-7b"], "description": "默认 relayvsr" },
                    "async": { "type": "boolean", "description": "设为 true 立即返回 taskId 后台执行，默认 false" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_director_export_movie",
            title: "合并导出完整影片 MP4",
            description: "调用 FFmpeg 将工程所有已渲染分镜与多轨独立音频（音效/旁白/背景音乐）按轨道顺序无缝混音导出为完整 MP4 文件。",
            risk: ToolRisk::Execute,
            input_schema: json!({
                "type": "object",
                "required": ["projectId"],
                "properties": {
                    "projectId": { "type": "string" },
                    "scaleMode": { "type": "string", "enum": ["native", "canvas", "1080p", "2x", "upscale"], "description": "输出分辨率档位，默认 native" },
                    "upscaler": { "type": "string", "enum": ["none", "relayvsr", "relayvsr-x4", "seedvr2", "seedvr2-7b"], "description": "可选：导出后调用 AI 超清放大算法（如 relayvsr / relayvsr-x4 / seedvr2 / seedvr2-7b）" },
                    "muteAudio": { "type": "boolean", "description": "是否导出纯无声视频，默认 false" },
                    "outPath": { "type": "string", "description": "可选自定义输出 MP4 绝对路径，省略则保存到 outputs/" },
                    "async": { "type": "boolean", "description": "设为 true 立即返回 taskId 后台执行，默认 false" }
                }
            }),
        },
        // --- D. 工作坊静帧与快速创作 ---
        McpToolSpec {
            name: "tela_generate_workshop_image",
            title: "在项目内生成或修图静帧资产",
            description: "使用 TELA 静帧模型（H3-Image 16MP / Ideogram 4.6）为指定项目生成角色/场景/首帧静帧图或修图（支持蒙版重绘与远程参考图 URL）；传 addToSharedAlias 可一步注册为公共资产并返回 <Picture N>。",
            risk: ToolRisk::Execute,
            input_schema: json!({
                "type": "object",
                "required": ["projectId", "prompt"],
                "properties": {
                    "projectId": { "type": "string" },
                    "prompt": { "type": "string" },
                    "mode": { "type": "string", "enum": ["generate", "edit"], "description": "默认 generate" },
                    "model": { "type": "string", "description": "可选模型：auto / h3_image / ideogram 或具体权重名，默认 auto" },
                    "width": { "type": "integer", "description": "默认 1024" },
                    "height": { "type": "integer", "description": "默认 1024" },
                    "sourceRelPath": { "type": "string", "description": "修图或参考图时的项目内相对路径" },
                    "refRelPaths": { "type": "array", "items": { "type": "string" }, "description": "多参考图相对路径数组（Ideogram 4.6 多图融合/参考修图，最多 6 张）" },
                    "mediaUrl": { "type": "string", "description": "可选：从远程 HTTP/HTTPS URL 流式拉取源图并用于修图/参考" },
                    "maskRelPath": { "type": "string", "description": "可选：局部重绘黑白蒙版相对路径" },
                    "maskFeather": { "type": "integer", "description": "可选：蒙版羽化像素（0-256）" },
                    "denoise": { "type": "number", "description": "可选：重绘去噪强度（0.05-1.0）" },
                    "snapback": { "type": "boolean", "description": "Ideogram 4.6 修图锁定未改背景" },
                    "secondPass": { "type": "boolean", "description": "开启二次采样细化（H3-Image 走原生潜空间放大二次采样；Ideogram 4.6 走两轮串联精修），默认 false" },
                    "secondPassScale": { "type": "number", "description": "二次采样倍率（1.0 / 1.5 / 2.0），默认 1.5" },
                    "secondPassDenoise": { "type": "number", "description": "二次采样重绘幅度（0.15-0.75），默认 0.38" },
                    "secondPassSteps": { "type": "integer", "description": "可选：二次采样步数" },
                    "seed": { "type": "integer" },
                    "addToSharedAlias": { "type": "string", "description": "可选：生成后自动加入项目共享图片库并命名该别名" },
                    "async": { "type": "boolean", "description": "设为 true 立即返回 taskId 后台执行，默认 false" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_quick_run_video",
            title: "快速创作单段视频",
            description: "无需创建工程，直接通过 TELA 引擎快速生成 0.5–30 秒带原生立体声的视频并写入生成历史（>15 秒自动滑窗长镜）。支持文生（none）、首尾帧（keyframes）与全能参考（omni）三种互斥模式，以及 FastH3/AnyFlow2/π-H3 加速引擎与潜空间 3D 精修。",
            risk: ToolRisk::Execute,
            input_schema: json!({
                "type": "object",
                "required": ["prompt"],
                "properties": {
                    "prompt": { "type": "string" },
                    "aspectRatio": { "type": "string", "enum": ["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "4:5", "5:4", "21:9"], "description": "默认 16:9" },
                    "durationSec": { "type": "number", "description": "视频时长（0.5–30 秒，默认 5；超过 15 秒自动启用滑窗长镜）" },
                    "preset": { "type": "string", "enum": ["turbo_draft", "spectral_fast", "standard", "master_vsr"], "description": "默认 turbo_draft" },
                    "audioMode": { "type": "string", "enum": ["generate", "mute"], "description": "默认 generate" },
                    "refMode": { "type": "string", "enum": ["none", "keyframes", "omni"], "description": "参考模式（首尾帧与全能参考互斥）" },
                    "firstFramePath": { "type": "string", "description": "keyframes 模式首帧路径或 URL" },
                    "lastFramePath": { "type": "string", "description": "keyframes 模式尾帧路径或 URL" },
                    "refImagePaths": { "type": "array", "items": { "type": "string" }, "description": "omni 模式参考图片路径或 URL 数组（最多 16 张，<Picture 1..16>）" },
                    "refVideoPaths": { "type": "array", "items": { "type": "string" }, "description": "omni 模式参考视频路径或 URL 数组（最多 16 个，<Video 1..16>）" },
                    "refAudioPaths": { "type": "array", "items": { "type": "string" }, "description": "omni 模式参考音频路径或 URL 数组（最多 16 个，<Audio 1..16>）" },
                    "turboEngine": { "type": "string", "enum": ["auto", "anyflow2", "pih3_4step", "pih3_2step", "fasth3"], "description": "极速加速引擎，默认 auto" },
                    "latentUpscale": { "type": "boolean", "description": "启用潜空间 3D 2x 精修，默认 false" },
                    "codecOpsd": { "type": "boolean", "description": "启用 CodecOPSD 参考视频加速（omni 带参考视频且 ≤15s 生效），默认 false" },
                    "seed": { "type": "integer" },
                    "async": { "type": "boolean", "description": "云端防反代 504 推荐：设为 true 立即返回 taskId 后台执行，默认 false" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_quick_run_image",
            title: "快速创作图片、修图或二次采样细化",
            description: "无需创建工程，直接生成 1K–16MP 图片（mode=generate）、图片编辑（mode=edit）或对已有图片执行二次采样细化（mode=refine）；支持开启潜空间放大二次采样（secondPass），自动落盘并记入生成历史。",
            risk: ToolRisk::Execute,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "prompt": { "type": "string", "description": "画面或修改提示词（mode=generate/edit 必填，mode=refine 可选）" },
                    "mode": { "type": "string", "enum": ["generate", "edit", "refine"], "description": "默认 generate；refine 对 sourceImagePath 做二次采样细化" },
                    "aspectRatio": { "type": "string", "enum": ["16:9", "9:16", "1:1", "4:3", "3:4", "3:2", "2:3", "4:5", "5:4", "21:9"], "description": "默认 16:9" },
                    "megapixels": { "type": "number", "description": "输出像素等级（0.5-16.0：1.0=1K, 2.2=2K, 4.0=4K, H3-Image 支持 8.0/16.0 MP），默认 1.0" },
                    "sourceImagePath": { "type": "string", "description": "mode=edit 或 mode=refine 时的原图绝对路径、相对路径或 URL" },
                    "refImagePaths": { "type": "array", "items": { "type": "string" }, "description": "多参考图路径或 URL 数组（Ideogram 4.6 多图融合/参考修图，最多 6 张）" },
                    "snapback": { "type": "boolean", "description": "Ideogram 4.6 修图锁定未改背景，默认 true" },
                    "model": { "type": "string", "description": "可选生图模型：auto / h3_image / ideogram 或具体权重名，默认 auto" },
                    "secondPass": { "type": "boolean", "description": "开启二次采样细化（H3-Image 文生图放大走原生潜空间放大二次采样；Ideogram 4.6/原尺寸走两轮串联精修），默认 false" },
                    "secondPassScale": { "type": "number", "description": "二次采样倍率（1.0=原尺寸精修 / 1.5 / 2.0），默认 1.5" },
                    "secondPassDenoise": { "type": "number", "description": "二次采样重绘幅度（0.15-0.75），默认 0.38" },
                    "secondPassSteps": { "type": "integer", "description": "可选：二次采样步数（H3-Image 默认 4-6，Ideogram 4.6 默认 12）" },
                    "seed": { "type": "integer" },
                    "async": { "type": "boolean", "description": "设为 true 立即返回 taskId 后台执行，默认 false" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_quick_upscale_video",
            title: "快速超清放大任意视频或图片",
            description: "使用 RelayVSR（2x/4x）、SeedVR2（3B/7B）或 TaoMate-RefVSR（视频提示词引导潜空间超分）对本机、历史或远程 URL 视频/静图执行超清放大，自动保留帧率与音轨并记入生成历史。",
            risk: ToolRisk::Execute,
            input_schema: json!({
                "type": "object",
                "required": ["sourcePath"],
                "properties": {
                    "sourcePath": { "type": "string", "description": "待超清视频或图片的绝对路径、受控相对路径或 URL" },
                    "upscaler": { "type": "string", "enum": ["relayvsr", "relayvsr-x4", "seedvr2", "seedvr2-7b", "taomate_refvsr"], "description": "默认 relayvsr（图片支持 relayvsr/relayvsr-x4/seedvr2/seedvr2-7b；taomate_refvsr 仅视频）" },
                    "scale": { "type": "number", "description": "可选：SeedVR2 目标倍率（1.5 / 2 / 3 / 4），默认 2" },
                    "detail": { "type": "number", "description": "可选：RelayVSR 细节锐化强度（0.0-1.0）" },
                    "interval": { "type": "integer", "description": "可选：RelayVSR 视频关键帧刷新间隔（仅视频）" },
                    "colorFix": { "type": "string", "enum": ["lab", "wavelet", "adain", "off"], "description": "可选：SeedVR2 色彩保真算法" },
                    "noise": { "type": "number", "description": "可选：SeedVR2 纹理细节注入强度（0.0-0.5）" },
                    "tile": { "type": "integer", "description": "可选：SeedVR2 显存分块尺寸（像素，如 512/768/1024）" },
                    "tileOverlap": { "type": "integer", "description": "可选：SeedVR2 分块重叠像素（如 32/64/96）" },
                    "batch": { "type": "integer", "description": "可选：SeedVR2 视频时序批帧数（4k+1，如 5/9/13/17；仅视频）" },
                    "overlap": { "type": "integer", "description": "可选：SeedVR2 视频时序重叠帧数（0-4；仅视频）" },
                    "seed": { "type": "integer", "description": "可选：固定随机种子" },
                    "prompt": { "type": "string", "description": "可选：TaoMate-RefVSR 视频引导超分描述提示词" },
                    "denoise": { "type": "number", "description": "可选：TaoMate-RefVSR 精修重绘幅度（0.15-0.85），默认 0.5" },
                    "steps": { "type": "integer", "enum": [1, 2], "description": "可选：TaoMate-RefVSR 步数（1 或 2），默认 2" },
                    "async": { "type": "boolean", "description": "云端防反代 504 推荐：设为 true 立即返回 taskId 后台执行，默认 false" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_list_quick_outputs",
            title: "查看快速创作历史作品",
            description: "列出快速创作工作坊历史生成的视频、静帧与超清放大作品列表。",
            risk: ToolRisk::Read,
            input_schema: json!({
                "type": "object",
                "properties": {
                    "limit": { "type": "integer", "description": "返回上限（1-100），默认 20" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_quick_delete_output",
            title: "删除快速创作作品与文件",
            description: "删除指定快速创作记录及其关联的本地视频/图片/缩略图文件。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "required": ["itemId"],
                "properties": {
                    "itemId": { "type": "string" }
                }
            }),
        },
        McpToolSpec {
            name: "tela_quick_promote_to_project",
            title: "将快速创作作品转为正式导演项目",
            description: "把一条快速创作结果（图片或视频）一键转为正式导演台工程，方便继续多镜续拍、配音与精剪。",
            risk: ToolRisk::Write,
            input_schema: json!({
                "type": "object",
                "required": ["itemId"],
                "properties": {
                    "itemId": { "type": "string" }
                }
            }),
        },
    ]
}

pub fn list_visible_tools_json(mode: McpAccessMode) -> Vec<Value> {
    all_tool_specs()
        .into_iter()
        .filter(|spec| is_tool_allowed(spec.risk, mode))
        .map(|spec| {
            json!({
                "name": spec.name,
                "title": spec.title,
                "description": spec.description,
                "inputSchema": spec.input_schema
            })
        })
        .collect()
}

pub fn count_tools(mode: McpAccessMode) -> (usize, usize) {
    let specs = all_tool_specs();
    let total = specs.len();
    let visible = specs
        .iter()
        .filter(|s| is_tool_allowed(s.risk, mode))
        .count();
    (total, visible)
}


# 本地媒体与检索资产清单

对应 [models.lock.json](models.lock.json)、[requirements.txt](requirements.txt) 和 [package-lock.json](../package-lock.json)。仓库整体范围见[来源与署名](../NOTICE.md)。

本项目提交适配代码、资源地址和校验值。下表记录可选安装的具体变体和历史回归材料。表内许可说明来自项目集成记录，使用前请按当前版本复核原始条款、模型卡、权重、肖像、语音、允许渠道及期限。

模型和测试介质均外置。[CUDA 合成参数](tts-cuda.cfg)与[提前识别](early_decode.py)调整运行策略。有关实验条件和限制见[验收记录](../docs/VERIFICATION.md)。

## 实时数字人

| 对象 | 获取与改动 | 许可依据与边界 |
|---|---|---|
| LAM 表情推理 | [LAM Audio2Expression](https://github.com/aigc3d/LAM_Audio2Expression) 和 [LAM_audio2exp 权重](https://huggingface.co/3DAIGC/LAM_audio2exp)，经 [wav2arkit_cpu](https://huggingface.co/myned-ai/wav2arkit_cpu) 与 [Wav2Vec2](https://huggingface.co/facebook/wav2vec2-base-960h) 组合，使用 [Enconvo INT8 ONNX 版](https://huggingface.co/enconvo/avatar-lipsync-1-onnx) | 模型卡及变体 NOTICE 指明 Apache-2.0。安装时同时获取并核验 `models/lam-audio/LICENSE`、`NOTICE` 和模型说明。如分发须一并保留，标记改动 |
| 三维向导及 12 种预设 | [几何](rig.py)、[服装](wardrobe.py)、[明暗](portrait_shader.py)和[动作](expression.py)由项目实现。按[系数顺序](https://huggingface.co/myned-ai/wav2arkit_cpu/blob/main/config.json)映射 52 维表情，融合局部韵律与倾听动作 | 项目原创几何，没有使用 LAM-20K、单图头像、真人扫描或外部角色网格。独立核验配音与渲染依赖 |
| LiteAvatar 代码 | [HumanAIGC/lite-avatar](https://github.com/HumanAIGC/lite-avatar/tree/5b7ec850945e03d56fb290b05fb68440c359fa86) 的 FunASR 模块与样例接口，[avatar.py](avatar.py) 实现适配，[face_blend.py](face_blend.py) 调整局部配准和静音融合 | [仓库 MIT 许可](https://github.com/HumanAIGC/lite-avatar/blob/5b7ec850945e03d56fb290b05fb68440c359fa86/LICENSE) 适用于对应代码。复用代码时保留原始版权和许可 |
| LiteAvatar 权重与样例 | [LiteAvatarGallery](https://modelscope.cn/models/HumanAIGC-Engineering/LiteAvatarGallery) 的 `model.pb`、`model_1.onnx`，以及固定提交内 `data/sample_data.zip` 的参考帧与编码、解码资产 | [上游模型许可讨论](https://github.com/HumanAIGC/lite-avatar/issues/27)。图库权重、真人肖像、训练素材、广告用途及再分发分别待核。仅作本地评估，空环境不默认下载 |
| 网页预览图与图标 | `public` 下 12 张原创角色静帧和项目图标 | 旧照片、用户上传内容和对照视频未随包分发 |

[LAM 单图 3DGS 权重条款](https://github.com/aigc3d/LAM/blob/master/LICENSE_WEIGHT)与上述音频表情模型是两条独立路径。

## 语音、翻译、知识和视觉

具体许可、使用目的、商品及人物授权凭据均需在商用前独立确认。本机使用外置运行目录，仓库不含以下权重及相机样本。

| 项目 | 来源与版本 | 使用范围与证据 |
|---|---|---|
| 本机选项匹配 | [Qwen3-1.7B-GGUF](https://huggingface.co/Qwen/Qwen3-1.7B-GGUF/tree/90862c4b9d2787eaed51d12237eafdfe7c5f6077) Q8_0，另列[魔搭镜像](https://modelscope.cn/models/Qwen/Qwen3-1.7B-GGUF)，[llama.cpp b13565](https://github.com/ggml-org/llama.cpp/releases/tag/b13565) Windows CPU | 清单锁定权重、二进制归档和解包校验。模型卡标注 Apache-2.0，[运行库](https://github.com/ggml-org/llama.cpp/blob/b13565/LICENSE)的 MIT 与打包依赖另审。仅为当前可见选项提出建议 |
| 衣物试穿 | [Pose Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/pose_landmarker) Lite Float16 v1，[单人测试素材](https://storage.googleapis.com/mediapipe-assets/pose.jpg) | 对指定本地文件单独核验。测试图仅用于回归，不作公开展陈、商用形象或授权证明 |
| 图片查找与条码 | [Image Embedder](https://ai.google.dev/edge/mediapipe/solutions/vision/image_embedder) MobileNet V3 Small Float32 v1，[ZXing JS](https://github.com/zxing-js/library) 0.23.0 | WASM 和图像模型均在本地加载。浏览器的视觉线程仅可读取本站模型文件。参考图由运营方确认可公开检索后提交特征，访客图像只在本机处理。代码、WASM、模型许可分别核验 |

| 功能 | 使用的来源 | 使用与分发注意事项 |
|---|---|---|
| 本地语音引擎 | [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx)、[ASR 发布包](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models)、[TTS 发布包](https://github.com/k2-fsa/sherpa-onnx/releases/tag/tts-models) 与 [CUDA 说明](https://k2-fsa.github.io/sherpa/onnx/cuda.html) | 固定 2.0.4，CUDA 版单独核验归档和解压文件，保留项目许可。运行库和各模型分别核对 |
| 检测、转写 | [Silero VAD](https://github.com/snakers4/silero-vad) 与[多语 SenseVoice](https://k2-fsa.github.io/sherpa/onnx/sense-voice/pretrained.html) 2024-07-17 INT8，英文辅以 [Zipformer small](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/offline-transducer/zipformer-transducer-models.html) 的 2023-06-26 版 | 新版替换早期 WSYue 粤语微调包。按 [SenseVoiceSmall 模型卡和权重条款](https://huggingface.co/FunAudioLLM/SenseVoiceSmall)、归档 LICENSE 和训练数据逐项复核 |
| 中文场馆词和公开商品名 | [X-ASR](https://github.com/Gilgamesh-J/X-ASR) 的 [sherpa-onnx](https://k2-fsa.github.io/sherpa/onnx/x-asr/index.html) 中英带标点 INT8 转换包，2026-06-03 | 上游工程标注 Apache-2.0。转换权重与词表见清单 `context` 项，按包内声明和数据来源另核。只用于本地复核 |
| 普通话交叉检查 | [Paraformer zh 2023-03-28](https://huggingface.co/csukuangfj/sherpa-onnx-paraformer-zh-2023-03-28/tree/fe3e2bbfa0a0d3789b653c4b6cf3f87a5dbf2b94) 的 `model.int8.onnx`、`tokens.txt`，按 [sherpa-onnx 说明](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/offline-paraformer/paraformer-models.html) 加载 | 转换仓库模型卡标注 MIT。FunASR 原始权重、训练数据与分发许可分别审核，商用待核 |
| 试穿增强模型 | [Pose Landmarker](https://developers.google.com/edge/mediapipe/solutions/vision/pose_landmarker) Full FP16 v1 与 [Image Segmenter](https://developers.google.com/edge/mediapipe/solutions/vision/image_segmenter) Selfie Multiclass 256×256 FP32 v1，见清单 `layers` 项 | [分割模型卡](https://storage.googleapis.com/mediapipe-assets/Model%20Card%20Multiclass%20Segmentation.pdf)说明适用范围。浏览器本地推理，姿态点和像素类别不能用作真实体型、精确深度或商品合身依据。按具体模型条款复核 |
| 中英文可选音色 | [Kokoro-82M v1.1 zh](https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh) 与 [sherpa-onnx 说话人表](https://k2-fsa.github.io/sherpa/onnx/tts/all/Chinese-English/kokoro-multi-lang-v1_1.html)。云舒 3/0、松远 71/1、琥珀 19/2，分别为中文和英文的说话人编号 | 采用浮点 ONNX 归档与中英词典。模型卡标注 Apache-2.0。训练语料、声线、词典、归档附带数据与目标地区许可分别审核。程序不加载归档内的 Python 脚本。项目自取的声线名称不对应真人身份 |
| 腾讯翻译备选 | [Hy-MT2-1.8B-GGUF](https://huggingface.co/tencent/Hy-MT2-1.8B-GGUF/tree/6c541cd9ceb0f6ae60efb2c29fb597a498203db1) Q4_K_M、[llama.cpp b13565 Vulkan](https://github.com/ggml-org/llama.cpp/releases/tag/b13565) | 下载时核对模型与 LICENSE.txt 摘要，保留随附许可。Windows Vulkan 二进制与 CPU 包独立校验。仅按已测试的语种和用途发布，不按模型卡推断业务效果 |
| 日语和韩语 | [Qwen3.5-4B](https://huggingface.co/Qwen/Qwen3.5-4B) 由 [llama.cpp b13565](https://github.com/ggml-org/llama.cpp/releases/tag/b13565) 本机转换 Q8_0，[Supertonic 3](https://huggingface.co/Supertone/supertonic-3) 使用 [sherpa-onnx INT8](https://k2-fsa.github.io/sherpa/onnx/tts/supertonic.html) | Qwen3.5 公开模型卡列 Apache-2.0。Supertonic 权重按其 OpenRAIL-M 条款复核，独立核对音色、公开播报与商用范围。未将转换产物或声音打包分发 |
| 合成 | [MeloTTS](https://github.com/myshell-ai/MeloTTS) 的 `vits-melo-tts-zh_en`、`vits-melo-tts-en` ONNX 包 | 代码 MIT，依归档保留声明。声音授权、语料和公开播报范围另核，无声音克隆 |
| 向量与 OCR | [BAAI BGE small zh v1.5](https://huggingface.co/BAAI/bge-small-zh-v1.5) 经 [Xenova](https://huggingface.co/Xenova/bge-small-zh-v1.5) 量化，[RapidOCR](https://github.com/RapidAI/RapidOCR) 3.10.1 随包的 [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) 检测、方向与识别模型 | BGE 模型卡 MIT，OCR 库的声明随安装包保存。部署前核对每份权重及待索引 PDF 的使用范围 |
| 翻译 | Helsinki-NLP / OPUS-MT [中译英](https://huggingface.co/Helsinki-NLP/opus-mt-zh-en) 与[英译中](https://huggingface.co/Helsinki-NLP/opus-mt-en-zh)，由 [prepare_translation.py](prepare_translation.py) 转为 CTranslate2 INT8 | 中译英模型卡列 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)，保留作者、出处、条款和量化改动说明。英译中模型卡列 Apache-2.0 |
| 试戴和三维 | [MediaPipe Face Landmarker](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker) 的 `face_landmarker.task`，[@mediapipe/tasks-vision](https://www.npmjs.com/package/@mediapipe/tasks-vision) 与 [Three.js](https://github.com/mrdoob/three.js) | 核对 JS、WASM、模型和用户图像各自权利。试戴关键点只在浏览器内存使用，拒绝相机仍能看商品 |
| PDF、渲染和传输 | [PDF.js](https://github.com/mozilla/pdf.js)、[@napi-rs/canvas](https://github.com/Brooooooklyn/canvas)、[aiortc](https://github.com/aiortc/aiortc)、[ModernGL](https://github.com/moderngl/moderngl) | 按锁文件核对许可证与原生二进制分发条件。PyTorch、GPU 和编解码运行库单列 |

## 外置测试数据与服务

- 真实人声为 Conneau 等（2022）[Google FLEURS](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd/data/cmn_hans_cn) 普通话子集，依 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 标明来源。对录音做 Opus 编解码、断句，对字稿做统一字符处理后计算错误率。仅在本机比对，报告不附语音与原文，未训练、未分析发言者身份。
- 动作回归引自 [TensorFlow.js Models 固定提交](https://github.com/tensorflow/tfjs-models/tree/6a9a5e8a7f50421ff6310bd1db566b5929ba1ec3/pose-detection/test_data) 的 `pose_squats.mp4` 与 `pose_squats.full.json`。参考坐标来自模型。样片、衍生截图及 LiteAvatar 对照视频留在本机评估目录，展示和再分发前分别核验样片及人物许可。
- Joachim Thiemann、Nobutaka Ito 与 Emmanuel Vincent（2013）的 [DEMAND](https://doi.org/10.5281/zenodo.1227121) 含 16 通道环境声。取 `PSTATION_16k.zip` 的 `ch01.wav`，从 4,800,064 个样本中使用前 4,800,000 个，在内存中选取片段，按整条有效值比例与公开朗读或本地合成问句相加。用于离线识别与[大屏实时混音回放](../scripts/station-audio.py)。[资料说明](https://zenodo.org/records/1227121/files/DEMAND.pdf?download=1)第 5 节标明 [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)，[记录元数据](https://zenodo.org/api/records/1227121)许可字段为 `cc-by-4.0`。两处有差异。本轮仅本机评估，不分发录音、混音或环境声转写。
- 商品规格取自 SanMar 公开测量表的 [BC3001](https://www.storessimple.com/SanMar/measurements/BC3001_productmeasurement.pdf)、[5000](https://www.storessimple.com/SanMar/measurements/5000_productmeasurement.pdf)、[JST56](https://www.storessimple.com/SanMar/measurements/JST56_productmeasurement.pdf) 与 [JST70](https://www.storessimple.com/SanMar/measurements/JST70_productmeasurement.pdf)。[核验清单](../server/size-charts.json)记录各表的固定字节数和 SHA-256。英寸换算为毫米，外套袖长从后领中心起算。本机另用 JST56 和 JST70 原件复核导入及按商品限定的知识检索。原件、试穿动作素材、公开朗读语料及本轮对照音视频不随应用归档分发。使用前核对货品、来源版本和使用条件。香港交通、气象与历史航班数据的来源、时效和使用条款见[工作台](../docs/WORKSPACE.md#香港机场公开资料)。
- [Radicale 3.9.3](https://pypi.org/project/Radicale/3.9.3/) 为外置独立日历服务，上游标注 GPLv3。安装版本与依赖见[单独锁文件](../scripts/calendar-requirements.txt)。不随前端分发。如交付相关软件，先复核源码、许可和告知义务。

锁文件中的 SHA-256 用于完整性校验。不能根据校验成功判断商业权利。模型卡或归档发生变更时，先核来源和变更内容，再更新清单并复跑安装与验证。

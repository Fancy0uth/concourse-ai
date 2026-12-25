# 数字人、WebRTC、试穿与文档检索

网页和 `quickstart` 不需要安装本节所列模型。网页的向导由浏览器渲染。需要实时收音、口型、相机试穿、扫描页识别或语义检索时，使用这套本机服务。[模型来源与边界](../media/THIRD_PARTY.md) · [身份、中继与多语](ACCESS_MEDIA.md) · [验收记录](VERIFICATION.md)

## 安装和启动

本机开发验证使用 Windows x64、Node.js 24.x、Python 3.11、uv 和 Chrome。使用支持 OpenGL 的显卡与驱动。需要联网安装 PyTorch、PyPI 依赖和各自上游的模型，建议提前为权重与缓存预留空间。仓库已锁定关键文件与校验值，外部发布站的可用性单独核对。以普通用户打开 PowerShell，在新建的、未接入业务数据库的环境中运行。

```powershell
npm.cmd ci
npm.cmd run build
$env:LIVEX_RUNTIME = Join-Path $env:LOCALAPPDATA 'ConcourseAI\media'
$env:LIVEX_DATA_DIR = Join-Path $env:LIVEX_RUNTIME 'studio'
$env:LIVEX_AIRPORT_DATA = '0'
$env:LIVEX_ENGINE = 'lam_audio'
$env:PORT = '3192'
npm.cmd run setup:live -- --lam
npm.cmd run verify:live -- --lam
npm.cmd run live
```

打开[媒体状态](http://127.0.0.1:3192/api/media/status)核对 `speech`、`video`、`engines`、`ttsDevice`、`embeddings`、`ocr` 与 `face`。`ready` 仅表示加载过程结束。进入[大屏](http://127.0.0.1:3192/?kiosk)再点「连接数字人」。允许麦克风后试问「请问咖啡店在哪里？」并打断播报。按 Ctrl+C 退出。端口冲突时改为其他空闲端口并按启动输出进入。换终端后重新设置相同变量。

示例让完整媒体服务使用独立数据目录。可在[本机管理界面](http://127.0.0.1:3192/)导入[手册](samples/T2-guide.pdf)核对扫描页。如果启用工作台媒体，请先准备[高级环境](WORKSPACE.md#高级环境)，在同一个 `LIVEX_RUNTIME` 中安装相关模型，再运行 `npm run m4:live`。

空环境安装使用 `uv venv --python 3.11`、PyTorch 2.8、[固定 Python 版本清单](../media/requirements.txt)、[模型清单](../media/models.lock.json)，将两个 OPUS 模型转换为 INT8。校验包括归档内容、独立的语音 GPU 扩展、OCR 文件与翻译模型加载。已存在且校验正确的模型文件会复用。保留 `.livex-runtime` 中的一行绝对路径可让新 PowerShell 也找到运行目录。不要把本地路径文件提交到版本库。

| 需求 | 命令或配置 | 说明 |
|---|---|---|
| 只装 LAM | `npm run setup:live -- --lam` | 跳过 LiteAvatar 图库。现有文件不会被卸载，可用 `LIVEX_ENGINE=lam_audio` 限定启动 |
| 评估双引擎 | `npm run setup:live -- --with-lite` | 加载 Git 固定提交、样例归档及两份图库模型。核对[授权](../media/THIRD_PARTY.md) |
| 使用已有源码 | `LIVEX_LITE_REPO` | 指向与清单提交一致的工作树。默认尝试 `~/.x-repo/github.com/HumanAIGC/lite-avatar` 与运行目录内 `lite-avatar`。安装不会改写已有共享仓库的提交 |
| 无 NVIDIA 环境 | `npm run setup:live -- --cpu` | 安装 CPU 推理依赖。LAM 原创向导仍需要可用的 OpenGL 上下文。此平台未做完整 CPU 性能验收 |
| 指定运行模块 | `LIVEX_ENGINE` 设为 `both`、`lam_audio` 或 `lite_avatar` | 独立演示按已装引擎加载。企业工作台未指定时仅启用 LAM。已核许可及显存后可在启动工作台的终端指定 `both`，按渠道预览并发布引擎选择 |
| 仅语音 | `LIVEX_AUDIO_ONLY=1` | 不加载视频引擎。也可在网页上按单次会话选择「仅接通语音」 |
| 诊断 GPU | `LIVEX_DEVICE=cpu`、`LIVEX_TTS_DEVICE=cpu` | 前者指定 LiteAvatar 的 Torch 设备，后者指定合成运行库。Windows GPU 合成依赖 CUDA 12、cuDNN 9，单独加载，失败可回落 CPU |
| 中文访客复核 | `npm run setup:live:asr` | 安装 X-ASR 和 Paraformer。加 `-- --verify` 检查本机文件。详见[识别范围](ACCESS_MEDIA.md#中文访客识别) |
| 试穿分层 | `npm run setup:live:layers` | 安装 Pose Full 与人像多类别分割模型。加 `-- --verify` 检查文件。缺件时核对画面是否仅使用轻量姿态或几何遮挡 |
| 替换路网 | `LIVEX_ROUTE_FILE` | 指向与 [t2-network.json](../server/t2-network.json) 同结构的路网，保持节点与场馆 ID 一致，验证楼层、边长与无障碍选项 |
| 录像与浏览器 | `CHROME_PATH`、`PLAYWRIGHT_BROWSERS_PATH`、`LIVEX_EVIDENCE` | 浏览器、Playwright 编解码器和回归产物目录。业务服务不需要证据目录 |

Windows 设置变量用 `$env:LIVEX_ENGINE = 'lam_audio'`，只在当前终端生效。用新终端可以恢复默认。`npm run verify:live` 校验本机内容，缺少文件时再运行相应安装命令。

## 请求路径与失败处理

1. [with-media.mjs](../scripts/with-media.mjs) 生成一次启动密钥，启动只监听回环地址的 [service.py](../media/service.py)，按模块预热，再让 Express 提供前端和 API。关闭父进程时 Python 检测到管道结束并清理。不要单独向外暴露 Python 端口。
2. [liveMedia.ts](../src/lib/liveMedia.ts) 先查询能力，再以 HTTP POST 交换 SDP，浏览器与 aiortc 通过 WebRTC 传音视频和 DataChannel 控制消息。实际授权开启后才申请麦克风，启用回声消除、降噪和增益控制。页面隐藏时关闭麦克风，停止、超时、换人和断开时释放媒体。
3. [peer.py](../media/peer.py) 将麦克风轨重采样到 16 kHz。Silero 检出语音并通过频谱平坦度检查后触发打断。[speech.py](../media/speech.py) 在内存保留最近 13 个 32 ms 块，按起音前的能量变化补回可能截断的片段，缓解字母、辅音丢失。中文访客短句可启用[并行复核](ACCESS_MEDIA.md#中文访客识别)。SenseVoice 负责首轮转写，英文多词且不含数字时可经 Zipformer 二次识别。两次词数一致、左右邻词都相同而中间介词冲突时，保留首轮介词，减少方向被改写的情况。两轮都可能出错，互译提供「修正原文」并在编辑时停用麦克风。字幕交给当前任务处理，场馆规则、文档检索或本地翻译得出文字。MeloTTS 分句合成。音轨和视频按同一单调时钟输出。每一轮有独立编号，过期播报不再接续。

   中文播报遇到明确标作登机口的字母加一至三位数字时，读字母、稍停、逐位读数，保留前导零，「1」读「幺」。保留既有「说的是 B12 登机口吗」的读法。屏幕原文、航班号、文件名、商品编号和导航规则仍各自独立。商品名核对流程见[大屏商品名核对](ACCESS_MEDIA.md#大屏商品名核对)。
4. [avatar.py](../media/avatar.py) 使用 LiteAvatar 的特征、参考帧和唇形模型，以[局部合成](../media/face_blend.py)控制嘴周配准、色调和静音时的原片保留。[rig.py](../media/rig.py) 使用 52 维音频表情和项目生成的 3D 角色，[动作控制](../media/expression.py)按音高、强弱、起音和停顿调整眉眼、肩颈、嘴形与倾听姿态。WebRTC 输出 480×620、目标 30 FPS。支持的浏览器设置 85 ms 接收端视频缓冲提示，浏览器决定实际延时。
5. 三次采样未收到新帧时，页面关闭视频并保留语音和字幕。通道关闭或心跳中断时退回文字。可重新连接，原访客任务在有效期内保留。语音播放受浏览器手势限制时按提示开启声音。媒体连接数上限为 4，每个连接最长 1 小时，未活跃约 90 秒回收。屏端会话 45 秒空闲会更早触发回收。此上限不代表通过了四路并发压测。

### R13 计时和回退

- [临时识别](../media/early_decode.py)使用同一模型的第二个检测器，静音阈值为 116 毫秒。正式访客断句仍为 180 毫秒。只提前计算 0.5 秒以上、不超过 8 秒的单段语音，每次发声至多一次。正式片段的收音代次、类型和全部采样值须吻合，250 毫秒内才可领取。新起音、切换模式、网络断帧、超时和撤销均应丢弃旧任务。未命中仍由正式路径处理。预计算自身没有发送权限。
- [音频缓冲](../media/peer.py)在 aiortc 1.17.2、已确认回环地址、无中继的单音频接收器上，在协商前把预取从 4 个包减为 1 个，保留 16 包重排窗口。此处依赖锁定版本的内部字段，变更依赖时重做回环、非回环、TURN 和断流测试。
- CUDA 上的 VITS 合成读取固定的[运行参数](../media/tts-cuda.cfg)。配置文件和路径校验未通过时保留原配置。LiteAvatar 预热第二种取帧分支。中英 OPUS 翻译使用 CPU INT8，每个翻译实例的计算线程数为 1。识别主路径仍为 CPU。显卡占用不能证明所有模型都在显卡运行。
- 诊断时可在新终端分别设置 `$env:LIVEX_EARLY_ASR = '0'`、`$env:LIVEX_LOCAL_AUDIO = '0'`、`$env:LIVEX_TTS_TUNING = '0'`，随后重启对应的测试实例。一次只关一个选项，并固定录音、设备和播放窗口。比较[实际接收端](VERIFICATION.md)的首音与打断，避免把合成耗时当成对话耗时。

## 相机与试穿

大屏随动先用 CPU 定位，预览期间准备显卡路径。姿态和人像分割分开报告。显卡初始化或推理失败时可回退软件路径，恢复时重新确认当前画面，不重用已过期的人像和掩码。页面暂停、视频轨道仍存活但不再出帧时也要复核旧图和合影资格已撤销。[实时合成](../src/components/Garment.tsx)按新视频帧更新，过期预算 460 毫秒，主线程繁忙时浏览器计时器也可能延后。

要确认 GPU 实际工作，在试穿专项测试中设置 `LIVEX_FIT_GPU=1`，对分割增强路径再设置 `LIVEX_REQUIRE_LAYERS=1`。没有对应硬件时按状态记录降级。可以依次检查 `npm run test:m4:garment`、`npm run test:m4:outerwear`、`npm run test:m4:footwear`。涉及相机的样本使用和测试记录另行授权。

试穿在浏览器内完成。[姿态和分割](../src/lib/vision.worker.ts)用两个 Worker 独立计算，模型经服务端同源路径提供，浏览器加载增强模型时检查内容摘要。多人、无人、离场或重新授权时不能继承上一次的遮挡。验收增强路径可设置 `LIVEX_REQUIRE_LAYERS=1`，配合分项试穿回归核对实际加载和遮挡结果。

[窄边补色](../src/lib/garmentLining.ts)沿球衣和外套的领口与侧缝取样。先尝试原衣颜色，必要时只用有把握的躯干露出部分复测。采样仅留当帧，不拉伸印号。分割有效时只接受衣物类。没有分割时提高颜色一致性、饱和度和周边对比要求。关节置信不足、背景或袖色过于接近、原衣太暗时跳过。手部、脸和头发优先保留。在分割间隔用高置信姿态保护下巴。

[布料](../src/components/three/fabric.ts)用顶点明暗表现接缝和凹面。试弯左右肘，比较肘窝折痕是否跟随动作，再伸直检查恢复。分别切换五款版型，观察换色、袖长及印号是否稳定。检查同一织纹资源在最后一次使用后释放。

[姿态修正](../src/lib/sceneFit.ts)根据肩部和原衣轮廓调整宽度。连续有效证据下每次修正最多一个百分点，暂缺分割时在 180 毫秒内退回当前肩宽。间隔达到 300 毫秒、站位突变或轮廓矛盾时重置。球衣和外套分别处理领口、袖山、转身的远袖与袖口深度。外套有后领至袖口测量值时按同款规格调整，预览最长到手腕。

手持物、远侧手臂和松散衣物仍可能影响分割。验收时在同一光照下记录正面、侧身、交叉手臂和低置信度暂停。是否合身仍需实物核验。

## PDF 流程

在 Agent Studio 选择受众、场馆和 SKU。用 PDF 原始字节上传，`Content-Type: application/pdf`。文件上限 15 MiB、160 页、22 万字符、1,000 块。一个进程同时只进行一次索引写入。损坏、加密、重复、无法识别或超限都会提示原因。混合页面先取文字层，无可识别字母或汉字的页面才尝试 OCR。图片和原始 PDF 不写入业务库。检测到的低分行可能被舍弃，扫描文字、金额和编号须核原件。

[PDF 工作线程](../server/pdf-worker.mjs) 逐页提取。服务对正文脱敏，在同一页内切为最多 380 字符的块，相邻块重叠 48 个字符。BGE 可用时生成 512 维向量，本机 JSON 保存脱敏文本、页码、量化向量和范围。搜索在本地租户、受众、场馆与商品过滤后结合关键词和向量排序。没有相应依据时不给出伪造页码。命中 PDF 时以原文摘录为准。撤回后新查询不能命中，已经发生的历史问答按各会话生命周期处理。向量服务中断时可用原文关键词，恢复后在 Studio 重建索引。

在测试工作台先导入手册。问借伞口令应引用第 2 页。再用扫描页提问，对照 OCR 已开和未开的结果。在独立环境撤回文档、断开向量服务和重新索引，检查已撤回文档不可检索、失去向量服务后文字页仍能检索。型号、角色和公开范围各做一次反例。手册与库存冲突时，当前库存以业务查询为准。

## 本地复验

配置好模型与 Chrome 后，使用独立临时目录存放录像或计时报告。以下子集需要 OCR、LAM 视频、识别与合成。数字人依赖、媒体进程和数据库不要通过示例端口公开。

```powershell
$env:LIVEX_EVIDENCE = Join-Path $env:LOCALAPPDATA 'ConcourseAI\checks'
node.exe scripts/with-media.mjs scripts/check-media.mjs knowledge rtc ui conversation
```

高级检查需要相应的模型、媒体编解码器或独立服务。历史对比还需要原来的输入、基线代码、校验记录和设备。发布包提供可复算的匿名计时表，不附带原始音视频和个人素材。

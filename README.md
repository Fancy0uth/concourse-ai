# Concourse AI · 航站服务助手

从航站楼大屏问路，到手机接力查库存，再到运营人员发布新知识。Concourse AI 把同一位旅客的服务过程串在一起，可在网页上直接体验，也可在本机启动完整的服务端和运营工作台。

**[打开交互演示](https://fancy0uth.github.io/concourse-ai/)**　·　[下载离线单文件](https://github.com/Fancy0uth/concourse-ai/releases/latest/download/Concourse-AI.html)　·　[查看发布包](https://github.com/Fancy0uth/concourse-ai/releases/latest)　·　[English](docs/ENGLISH.md)

[![Verify and publish](https://github.com/Fancy0uth/concourse-ai/actions/workflows/verify.yml/badge.svg)](https://github.com/Fancy0uth/concourse-ai/actions/workflows/verify.yml)

[![Concourse AI 示例航站图、步行时间和旅客助手](docs/assets/terminal.png)](https://fancy0uth.github.io/concourse-ai/)

## 一分钟走完一次服务

1. 在地图上打开「模拟主廊封路」。到 B12 的路线从 165 米变为 174 米。选择「去二楼休息室」并开启无障碍路线，切换楼层查看电梯。
2. 点「小岚 3D」查看分步指引。可以转动角色头部，设备有匹配的本机语音时可朗读。在线版的「带走路线」可用手机扫码。
3. 问「借伞柜的解锁口令是什么？」点引用核对[示例手册](docs/samples/T2-guide.pdf)第 2 页。再问「B12 还是 B13？」观察路线是否保持不变。
4. 问「去 B12，顺便查 PUMA 42 码」。选第一双鞋，旋转预览，确认一件模拟订单。回到对话，42 码库存从 3 件变为 2 件。点页底「重置体验」重新开始。

公开页面和离线 HTML 使用同一份构建。下载后用现代浏览器打开即可，无需账号、密钥或 GPU 服务。默认中文，可切换英文。T2、商品、价格和库存均为示例。没有真实航班、扣款或发货。请勿输入个人信息。

## 选择运行方式

| 入口 | 能验证什么 | 数据与边界 |
|---|---|---|
| [在线演示](https://fancy0uth.github.io/concourse-ai/) / 离线 HTML | 路网重算、双语问题、PDF 引用、WebGL 角色和 16 款商品、库存与订单 | 单标签页内存。规则识别意图，浏览器检索构建时提取的 3 页文字。二维码只携带路线选项 |
| `npm run quickstart` | 大屏、管理界面、手册导入、一次性扫码接力、手机续聊、支持工单与结算沙盒 | Node.js + SQLite + JSON。自动建独立样例库，不加载模型 |
| `npm run workspace` | 多租户、五种角色、八渠道发布、坐席、审批、报表和审计 | 独立 PostgreSQL 18，外站挂件与签名网关在本机。可测试版本发布与回滚 |
| [可选媒体服务](docs/MEDIA_RUNTIME.md)与[连接器](docs/CONNECTORS.md) | WebRTC、LAM 音频驱动、ASR / TTS、OCR、混合检索、相机试穿、Gitea 与 Tryton | 需要另装本机依赖。第三方服务按配置授权，模型和业务数据不在仓库中 |

## 从源码启动

安装 **Node.js 24.x** 和 npm。以下命令适用于仓库根目录。Windows PowerShell 如限制执行脚本，可将 `npm` 写为 `npm.cmd`。

```sh
git clone https://github.com/Fancy0uth/concourse-ai.git
cd concourse-ai
npm ci
npm run quickstart
```

打开[航站大屏](http://127.0.0.1:3190/?kiosk)或[本机管理界面](http://127.0.0.1:3190/)。按 Ctrl+C 停止。此后可用 `npm start` 复用构建，改动源码后重新执行 `npm run build`。首次启动载入示例 PDF，运行记录放在 `.runtime/showrooms/showroom/`。如需新样例，设置 `CONCOURSE_PROFILE` 为新的小写英文名称后再启动。可用 `PORT` 改端口。

要体验运营工作台，在同一份构建上另开终端执行下面的命令。Windows x64 默认随可选 npm 依赖提供 PostgreSQL 程序。其他环境需先准备 PostgreSQL 18 工具并设置 `LIVEX_PG_BIN`，详见[工作台说明](docs/WORKSPACE.md)。

```sh
npm run workspace
```

打开[本机工作台](http://127.0.0.1:3290/)并点「创建试用空间」。确认已发布 8 个渠道后，编辑接待名称、保存并预览，选择渠道发布新版本。结束时运行 `npm run workspace:stop`。不要将两个本机演示端口暴露到公网。

## 工程实现

- [路网求解器](src/lib/publicRoute.mjs)按通行时间加权，支持单行、关路、楼梯与电梯。展示页、访客端和后端共用业务代码。
- [知识检索](server/knowledge.mjs)在可见范围内排名并保留页码。扫描页缺少 OCR 时明确提示。[静态演示](showcase/engine.mjs)复用词项检索。
- [原创三维向导](showcase/lanGeometry.ts)按参数生成网格，直接复用[服务端材质](media/portrait_shader.py)。网页表情由程序驱动。完整媒体版把音频映射到表情参数，再通过 WebRTC 传到浏览器。
- [工作台](server/workspace/http.mjs)把配置发布到八个渠道，分别检查登录、角色与资源范围。业务记录、投递任务和外部回执分开保存。

| 分步讲解 | 商品配置 |
|---|---|
| ![浏览器 WebGL 向导](docs/assets/guide.png) | ![三维商品及库存](docs/assets/store.png) |

![本机工作台的智能体配置和知识问答预览](docs/assets/workspace.png)

## 验证与复现

```sh
npm run check
npm run test:web
npm run test:m1
npm run test:workspace
```

`check` 包含两套 TypeScript 检查、生产构建、单文件打包、领域测试、资源校验、G01–G08、真实启停与发布检查。后三项使用本机 Chrome。其中 `test:workspace` 还需要 PostgreSQL 18。仅生成离线体验可执行 `npm run build:showcase`，输出 `site/index.html`。

工程笔记里的 74 轮计时来自历史 R12 和 R13 同机配对回放。71 轮首音更快，两个数字人入口的音画起始差 P95 同时变大。可以在页面切换指标，或用[逐轮数值](showcase/timings.json)和[统计函数](showcase/stats.mjs)复算。样本不代表线上服务时延或真实旅客表现。

[架构与设计取舍](docs/ARCHITECTURE.md) · [测试方法与实测结果](docs/VERIFICATION.md) · [数据与安全边界](SECURITY.md) · [署名和使用范围](NOTICE.md)

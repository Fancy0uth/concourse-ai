# App 和站外宿主

以下接入以[高级工作台](WORKSPACE.md#高级环境)为例。GitHub Pages 只托管独立浏览器演示。

宿主代码、接口和测试夹具针对本项目的服务端。示例仅说明接入路径，实际环境需复测设备权限、签名、渠道与来源。

## 选择渠道

1. 管理员在 Studio 发布 App。只向宿主提供该渠道的完整链接 `https://域名/p/24位入口`。Web、Widget、大屏等入口不能替代 App。用户、工单和消息的权限始终由服务端按当前发布版本复核。
2. 在宿主配置中固定工作台来源。不得从二维码、URL 参数或粘贴的访客地址推断受信任站点。生产使用有效 HTTPS。另需完成目标设备的网络、摄像头、麦克风和隐私检查。
3. 先核对 `/api/config` 返回的 `channel`、`generation`，再在该入口内建立独立会话。必要时明确授权音视频，拒绝权限继续文字服务。登录和订阅管理保留在工作台来源。测试宿主阻止未经审查的外链与新窗口。

| 宿主 | 本地检查范围 | 尚需验证 |
|---|---|---|
| Windows | `npm run test:m4:app`，WebView2 实际加载，PDF 引用、人工接管和撤销。加媒体用 `npm run test:m4:app:live` | 生产签名、分发、设备策略 |
| Android | `npm run setup:m4:android` 安装到外置运行目录，`npm run test:m4:android` 编译、生成测试 APK，独立运行地址校验、签名验证和清单检查 | 未安装到真机，未验实际相机、麦克风、生命周期与软键盘 |
| iOS | [Swift Package](../scripts/hosts/ios/Package.swift) 与 XCTest 源码。使用 Swift 语法解析器检查 4 个源文件 | Windows 环境没有 Xcode 和 iOS SDK。尚未编译、签名、运行 XCTest 或真机 |
| 原生 JS 客户端 | `npm run test:m4 -- mobile` 通过 Node 调用真实接口并建立另一个 390 像素宽 Chrome 会话。覆盖拒绝非 App 链接、并发启动、丢失回执、接管、刷新、下线 | 需在目标 React Native 版本验证原生网络和密钥存储 |
| WordPress | `npm run setup:m4:wp` 和 `npm run test:m4:wp`，独立进程运行 WordPress 7.2、SQLite Database Integration 3.2.1 与 PHP 8.4.29，加载插件与搜索，再卸载挂件 | 本机独立来源，未访问外部客户 WordPress 或 Zendesk 站点 |

### 跨浏览器接力

使用锁文件匹配的 Playwright，在单独的运行目录中准备浏览器。

```powershell
$env:PLAYWRIGHT_BROWSERS_PATH = Join-Path $env:LOCALAPPDATA 'ConcourseAI\browsers'
npx.cmd playwright install firefox webkit
npm.cmd run test:m4:browsers
```

[检查脚本](../scripts/check-m4-browsers.mjs)用 Chrome 大屏实际成像的路线码和购买码，分别交给独立 WebKit 与 Firefox 上下文。接力后核对清屏、重复领取失败、手机刷新、横竖视口、去咖啡店仍保留库存。地图实际显示后检查缩放和复位像素，再切到平面图，复核路线和余量。若设备仅能显示平面图，记录降级。购买测试经历拒付、重试和刷新查看同一回执。第三个入口用 App 渠道提问和引用 PDF，刷新后下线旧窗口。用桌面浏览器模拟手机视口不能证明真机兼容。

### Android 测试包

[构建脚本](../scripts/android-app.mjs)使用 [Temurin JDK 17](https://adoptium.net/)、[AAPT2](https://developer.android.com/tools/aapt2)、[D8](https://developer.android.com/tools/d8)、[AOSP 35](https://android.googlesource.com/platform/prebuilts/sdk/+/refs/heads/main/35/public/)和 [apksig](https://developer.android.com/tools/apksigner)。[下载清单](../scripts/setup-hosts.mjs)固定版本与摘要，验证现有文件，源仓库不含二进制依赖。仅支持 Windows x64 的这条便携构建路径。

- 加 `--workspace` 可做本机只读联调。运行 `npm run test:m4:android -- --workspace`，用桌面 JDK 执行 APK 中相同的 [Java 请求代码](../scripts/hosts/android/src/AppLink.java)。临时工作台分别发布 App 和网页，核对返回的渠道与版本，再下线 App 检查拒绝。另测重定向、错误内容类型、定长和分块超限、地址约束与版本类型。Java 请求、Android 编译、实际设备 WebView 各自验收。测试不安装到手机。
- 安装包位于外置目录 `android-kit/app/LiveX-Guest-test.apk`，旁边的 `apk.json` 记录本次 SHA-256。最低 API 28，目标 API 35。每次生成临时测试签名，签名私钥随构建目录清理，无法作为商店更新签名。不能将测试包当作正式签名包分发。
- 默认只允许 `http://127.0.0.1:3211`。在已授权的开发设备上可用 `adb reverse tcp:3211 tcp:3211` 将设备本机端口指向主机工作台。设备网络的 localhost 不能直接访问另一台电脑。需要测试企业 HTTPS 站点时，在构建前设置 `LIVEX_MOBILE_ORIGIN` 为经过核准的完整来源，末尾不带斜线。先采用隔离测试空间。
- [宿主](../scripts/hosts/android/src/GuestActivity.java)按照 [WebView](https://developer.android.com/develop/ui/views/layout/webapps/webview) 和 [PermissionRequest](https://developer.android.com/reference/android/webkit/PermissionRequest) 分别核对发起来源与显式请求的传感器。页面关闭或切至后台时销毁访客视图。只把此示例用于独立应用。现有 App 中应使用独立的浏览数据环境，避免影响其他业务的 Cookie 与缓存。

### iOS

将 `scripts/hosts/ios` 作为本地 Swift Package 加入 iOS 15 或更新项目。调用方在主线程传入审核过的服务来源与 App 地址。

```swift
import LiveGuest

let controller = try LiveGuestController(trustedOrigin: serviceOrigin, address: appURL)
present(controller, animated: true)
```

Info.plist 中需给出 `NSMicrophoneUsageDescription` 与 `NSCameraUsageDescription`，按业务解释语音对话和本机商品识别。参考 Apple 的[临时数据空间](https://developer.apple.com/documentation/webkit/wkwebsitedatastore/nonpersistent%28%29)、[内联媒体](https://developer.apple.com/documentation/webkit/wkwebviewconfiguration/allowsinlinemediaplayback)和[设备授权回调](https://developer.apple.com/documentation/webkit/wkuidelegate/webview%28_%3Arequestmediacapturepermissionfor%3Ainitiatedbyframe%3Atype%3Adecisionhandler%3A%29)。[宿主代码](../scripts/hosts/ios/Sources/LiveGuest/LiveGuestController.swift)使用临时数据存储，进入后台撤销页面，恢复使用需重新进入。测试设备需覆盖麦克风拒绝、来电中断、撤销和横竖屏。

### 原生 JS

```js
import {createLiveApp} from './live-app.mjs'

const guest = createLiveApp({link: appURL, origin: serviceOrigin, uuid: secureUUID})
const thread = await guest.start()
const messageID = secureUUID()
const response = await guest.ask('如何借伞？', messageID)
const stop = guest.watch(renderThread, showError)
// 组件卸载或账号切换时执行
stop()
guest.dispose()
```

[客户端](../scripts/hosts/mobile/live-app.mjs)要求宿主提供可取消的 fetch、URL 和安全随机 UUID。服务端对相同动作及编号去重。只有确认原请求内容相同时才沿用相同编号。网络错误后请先读 `refresh()`。轮询只读当前会话，离开组件时关闭。客户端不保存访客令牌到持久存储。`dispose()` 清理客户端资源，业务结束使用 `act('finish',{resolved:true})`，只有顾客确实确认解决时才传 true。

## WordPress 与页面内搜索

1. 发布 Widget，把目标站点来源加入该版本的允许列表。将[插件](../scripts/hosts/wordpress/livex-support.php)安装到站点，或在已审核的站点放入 `wp-content/mu-plugins`。
2. 在站点服务端配置 `LIVEX_ORIGIN` 为工作台 HTTPS 来源，`LIVEX_CHANNEL` 为已发布的 Widget 入口编号。两者都是前端展示所需的公开参数。管理登录、连接器密钥和访客会话令牌不应进入短代码。
3. 添加 `[livex_support search="yes"]`。独立页面也可给挂件脚本添加 `data-search="lx-help"` 并放入 `<div id="lx-help"></div>`。验证当前授权问答、转人工、关闭和下线。站点如果启用了脚本策略，需据实际来源审查脚本、媒体、图片和连接权限。

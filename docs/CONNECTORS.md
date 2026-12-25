# 外部系统、回执和故障处理

[工作台](WORKSPACE.md) · [测试方法与边界](VERIFICATION.md) · [身份与中继](ACCESS_MEDIA.md)

工作台为每个空间单独登记可用连接。管理员在「连接器」选择已经列入服务端清单的目标，核验能力，绑定或停用。运营可检查、查询、确认导入和处理任务。网页无法指定任意目标、上传密钥或改成任意收件人。

**区分货品、规格与库存。** 门店导入或授权的 ERP 提供商品和数量。[公开测量表](WORKSPACE.md#为试穿导入商品尺寸)仅补齐对应服装的尺寸。请求中不带商户凭据、门店库存或用户输入，来源和下载版本由服务端固定。本地 PDF 模式只把核验通过的原件送到当前工作台复核，不会取用联网缓存或静默切到联网模式。线上刷新、商户库存和现场实穿分别验收。大屏词表只在有权查货的会话中读取允许的商品名。它不会调用购物、收款、短信或日历连接器。

## 在本机复核一笔业务

先按[高级环境](WORKSPACE.md#高级环境)准备 `npm run m4`，打开[联调工作台](http://127.0.0.1:3211/)，创建试用空间。需要原生工单与账套时，在启动日志中核对 Gitea 和 Tryton。独立的 `npm run workspace` 试用入口关闭了这两个服务，保留本机队列和签名沙盒。空白空间要先配置连接、预览并发布相应渠道。

这里的业务验收覆盖独立进程与测试账套，协议测试使用受控回环服务。公开测试站的联网检查单独执行。实际商户、订单与通信仍需分别取得授权和验收。

1. **ERP**。在连接器选择 Tryton，核对公司和 CNY 账套。查询具体 SKU 和规格，核对数量、单价后确认同步。在网页或大屏下单，再到工作台查订单、投递任务和外部单号。用同一规格再次查库存。测试夹具覆盖两件共 ¥598、优惠 ¥30 后生成 ¥568 销售单和两笔库存移动。
2. **退款和审批**。从「订单退款」选沙盒订单，按可退余额发起申请。人民币 ¥200 是单笔自主阈值，超过需要另一名管理员审批。重复提交相同操作只能得到同一业务结果。Tryton 以负销售单记录贷项，未接入原路退钱、会计发票、清算或实物退货。
3. **支持**。从支持服务或包装码选择具体产品排障、创建工单。在「工单与预约」查看外部工单号并刷新状态。Gitea 在每空间独立的私有仓库建单，创建后回读。外部关闭、重开和工作台内部处置分开记录。协议见 [Gitea 工单读取](https://docs.gitea.com/api/operations/issue-get-issue/)。
4. **消息**。打开消息渠道的本机联调，发送一条合成问题，查回复任务及人工接管后的回执。同一事件重放不得产生第二次自动回复。另可在连接器绑定本机企业通知沙盒，选择已有工单，核对目标与环境再触发固定模板。
5. **电话**。在「电话联调」中拨号，按提示说话或按键，核对预约编号、预约与短信两条任务。使用本机 UDP SIP、RTP PCMU 与 telephone-event，浏览器端是通过 WebSocket 连接的软电话。SIP 仅监听回环，不接受外线拨入。见 [SIP](https://www.rfc-editor.org/rfc/rfc3261.html)、[RTP 音频](https://www.rfc-editor.org/rfc/rfc3551.html) 和 [DTMF](https://www.rfc-editor.org/rfc/rfc4733.html)。
6. **异常**。按「待处理」筛选失败和未知状态，核对原始业务编号、目标版本、金额、回执及审计日志。用 `npm run test:m4 -- connections providers erp` 在隔离夹具中复核超时、写入后丢失确认、重复请求和回读。勿在真实客户数据上注入故障。

本机 Gitea 是单独进程。Tryton 7.8 通过独立 Python 进程使用 trytond、sale 模块和 Proteus 操作独立数据库，每空间从空白样例账套初始化。详见 [Tryton 数据库说明](https://docs.tryton.org/7.8/server/topics/setup_database.html) 与[本地桥接实现](../scripts/tryton-agent.py)。独立外站与签名网关使用另一个服务进程及其 SQLite。以上均不访问真实客户、商户或通讯录。

## 逐项接入边界

| 系统 | 类型与操作 | 本次可核对的结果 |
| --- | --- | --- |
| Gitea | `gitea / ticket` 原生 REST，`repository` 形如 `/repos/org/repo` | 私有库权限、真实创建、读取、关闭和重开 |
| Tryton、其他 ERP/POS | `erp / lookup, order, refund`，本机原生 Tryton，外置走签名网关 | 实际沙盒账套、销售单、移动、贷项，另测网关金额校验 |
| 消息渠道 | `message / reply`，签名入站与出站 | 外站入站、回复、去重、接管与回执 |
| 预约与短信 | `phone / book` 原生 CalDAV 或签名沙盒。`sms` 仅限签名沙盒 | 本机分机、日历查忙、条件写入和回读。短信为测试回执，未接运营商 |
| [Stripe](https://docs.stripe.com/api/refunds/create) | `stripe / refund`，原生测试密钥、Webhook 与退款回查 | 在隔离环境生成签名事件并测试 API 合约。无真实 Stripe 交易 |
| [Zendesk](https://developer.zendesk.com/api-reference/ticketing/tickets/tickets/) | `zendesk / ticket`，原生私密备注、external_id 与回读，`agentEnv` 指向账号 | 隔离 HTTP 测试，未访问客户支持站点 |
| [Shopify](https://shopify.dev/docs/api/admin-graphql/latest/queries/productVariants) | `shopify / lookup`，原生 Admin GraphQL。`apiVersion` 必填，采用该商店支持的季度版本 | 隔离测试商品规格查询，无真实店铺授权 |
| [高德](https://lbs.amap.com/api/webservice/guide/api/search) | `maps / lookup`，原生 POI 或网关 | 隔离查询和网关结果，未验证现场室内定位 |
| [飞书](https://open.feishu.cn/document/server-docs/im-v1/message/create)、企微、[钉钉](https://open.dingtalk.com/document/robots/customize-robot-security-settings) | `feishu, wecom, dingtalk / reply`，原生固定工单通知或签名网关 | 回环合约及本机网关，未给真实群发消息 |
| 微信支付、支付宝 | `wechatpay, alipay / lookup`，直连只读与签名网关 | 原生 V3 查询对本地签名服务核对商户配置、原交易、时间、币种与金额。没有创建交易、代客扣款、生产查单或清算 |
| 有赞 | `youzan / lookup`，直连只读与签名网关 | 按商家编码、商品与规格标识精确匹配。协议回环，未访问商店 |
| 客户关系管理 | `crm / lead, archive`，Tryton 和签名网关 | 本机 Tryton 测试账套 Party 记录与备注回读。仅传匿名业务引用和意向，联系方式单独保管 |
| 酒店 PMS | `pms / lookup`，Mews 配置只读或签名网关 | 按登记的酒店编号查配置，不能查客人、房态和预订 |
| 医院行政服务 | `his / lookup`，FHIR R4 设施目录或签名网关 | 按已授权的公开地点编号核对设施记录，仅限行政导引。无病历、患者、医疗建议或挂号操作 |

`configured` 表示本机预置。`declared` 仅通过域名和格式检查。`authenticated` 表示成功读取身份或测试资源。`authorized` 表示指定能力已核对。有业务回执才可报告相应操作已受理或已回读。连接器状态、渠道发布状态、任务状态和供应商业务状态是四个维度。厂商账号的真实权限、配额、计费和稳定性需单独验收。

## 登记外部连接

从已登录的同源 `GET /api/workspace/me` 读取当前空间标识。将下面的示例 UUID、域名和应用环境变量名称替换为管理员核准的值。文件存放在仓库、静态目录及上传目录之外，用 `LIVEX_CONNECTORS_FILE` 指向其绝对路径。密钥由受控环境注入。修改后重启、重新核对目标并绑定。不要把其他空间的账号、目标群或数据源复用到未授权的团队。

```json
{
  "12345678-1234-4567-8234-123456789abc": {
    "connectors": [
      {
        "id": "helpdesk-east",
        "kind": "gitea",
        "driver": "native",
        "mode": "sandbox",
        "origin": "https://issues.example.org",
        "repository": "/repos/east/support",
        "credentialEnv": "EAST_ISSUE_TOKEN",
        "actions": ["ticket"]
      },
      {
        "id": "erp-east",
        "kind": "erp",
        "driver": "gateway",
        "mode": "sandbox",
        "origin": "https://erp-test.example.org",
        "credentialEnv": "EAST_ERP_SECRET",
        "actions": ["lookup", "order", "refund"]
      },
      {
        "id": "message-east",
        "kind": "message",
        "driver": "gateway",
        "mode": "sandbox",
        "origin": "https://messages-test.example.org",
        "credentialEnv": "EAST_OUT_SECRET",
        "hookEnv": "EAST_IN_SECRET",
        "actions": ["reply"]
      }
    ],
    "sources": [
      {"id": "guide", "label": "东区寄送指南", "url": "https://docs.example.org/east/guide"}
    ]
  }
}
```

- `id` 在空间内唯一，长度 3–37，小写字母开头，允许小写字母、数字和连字符。`lab-` 为内置连接保留。`origin` 仅接受完整 HTTPS 来源，不带路径、账号、查询、片段或末尾斜线。知识数据源另按精确 HTTPS URL 登记，无账号、查询或片段。管理员应审核 DNS、出站网络和来源内容。
- `actions` 必须是该连接允许能力的非空子集。`mode` 为 `sandbox` 或 `production`，绑定生产环境需明确确认。生产目标可能产生真实外发，不能仅凭名称认定目标是测试站。订单和退款执行限沙盒，电话限沙盒。请另设真实出站的授权、审批和限流。
- 企微原生固定群地址使用 `https://qyapi.weixin.qq.com` 和机器人 key。钉钉用 `https://oapi.dingtalk.com`、access token 与 `hookEnv` 指向的加签密钥。两者按 production 登记，绑定时不会发送测试消息。飞书使用 `https://open.feishu.cn`、租户访问令牌和 `receiverEnv` 指向的 chat_id。令牌更新由部署方负责。通知文本仅含固定说明和工作台工单号。
- Stripe 固定为 `https://api.stripe.com`，仅 `sk_test_` 或 `rk_test_`，另用 `hookEnv` 指向测试签名密钥。根据 [Stripe 回调签名说明](https://docs.stripe.com/webhooks/signature) 保留未处理的请求体。`POST /hooks/stripe/<org>` 仅收测试的 `payment_intent.succeeded`，元数据 `lx_org` 需匹配路径，币种为 cny、实收金额为正整数分。事件与支付对象分别去重，拒绝不同金额或不同绑定的重放。
- 授权引用、环境和版本与任务绑定。更换连接后核对旧任务，禁止把旧订单直接重定向到新账户。真实生产密钥不能放进联调沙盒。原生实现见 [adapters.mjs](../server/workspace/adapters.mjs) 与 [providers.mjs](../server/workspace/providers.mjs)。

## 国内商户原生只读接口

`npm run test:m4 -- merchants` 的 HTTP 客户端只连接独立回环服务。26 次合约请求包括签名、时间、标识、金额和重复规格失败用例。测试夹具把正式域名配置替换为本机地址，正式服务不会接受这个地址。没有真实账号或生产验收。接入时先由管理员审核凭据、访问范围和可能的接口费用。

配置 `driver: "native"`、`mode: "production"`、`actions: ["lookup"]`。只允许厂商固定来源。完成绑定显示 `declared`，不凭格式宣称认证。工作台需要再次明确确认后才发送指定查询。商户编号、官方订单号和密钥保留在受控配置中，界面输入的是管理员指定的内部编号。结果中的 `CHK-` 是本地核对编号。不得作为入账、退款、履约或客户已支付的依据。

| 目标与协议依据 | 清单和凭据 | 可回查的记录 |
|---|---|---|
| [微信支付 V3 查单](https://github.com/wechatpay-apiv3/wechatpay-go/blob/main/services/payments/jsapi/api_jsapi.go)、[响应检查](https://github.com/wechatpay-apiv3/wechatpay-go/blob/main/core/auth/validators/wechat_pay_validator.go) | `https://api.mch.weixin.qq.com`，另填 `appId`、`merchantId`、`serial`、`platformSerial`。`credentialEnv` 与 `platformKeyEnv` 分别引用商户私钥和微信支付平台公钥的 PEM | `references` 数组中每项为 `{reference,order,trade,amount,currency}`。分别为内部编号、商户订单号、已知平台交易号、整数分和 CNY。只限管理员查 |
| [支付宝交易查询](https://github.com/alipay/alipay-sdk-java-all/blob/master/v3/docs/AlipayTradeApi.md)、[V3 请求及响应](https://github.com/alipay/alipay-sdk-nodejs-all/blob/master/src/alipay.ts) | `https://openapi.alipay.com`，`appId` 为本商户应用。`credentialEnv` 与 `platformKeyEnv` 分别引用应用私钥和支付宝公钥的 PEM。只支持直接商家、公钥模式与 JSON | 同上。限定已登记的原始双订单号、金额与币种，拒绝未识别的交易状态、外币、响应签名不符和过期回包 |
| [有赞多规格查询](https://doc.youzanyun.com/detail/api/0/50) | `https://open.youzanyun.com`，`credentialEnv` 指向对应店铺的访问令牌。部署方维护令牌更新，代理和日志应排除带参数的 URL | 每项为 `{reference,itemNo,itemId,skuId}`，标识均为字符串。响应中须匹配唯一规格，不自动覆盖本店库存 |

一个空间同一连接最多登记 5000 项。`reference` 为 2–47 位大写字母、数字、短横线或下划线，以字母开头。改变商户范围或映射后重新绑定。服务端实现见 [merchant-read.mjs](../server/workspace/merchant-read.mjs)。

## 签名网关约定

联调前对齐时钟和 UTF-8 编码。网关与工作台按空间、连接及用途分配独立随机密钥。示例中的 `org` 为 UUID，`kind` 为上表类型，`key` 为消息渠道的发布标识。

| 方向 | 方法和地址 | 签名作用域 |
| --- | --- | --- |
| 工作台发命令 | `POST /gateway/<org>/<kind>` | `command/<org>/<kind>` |
| 网关同步返回 | 同一 HTTP 响应 | `receipt/<org>/<kind>` |
| 消息网关入站 | `POST /hooks/messages/<key>` | `inbox/<key>` |
| 场馆动态 | `POST /hooks/venue/<org>` | `venue/<org>` |
| 分店全量库存 | `POST /hooks/branches/<org>` | `branches/<org>` |

`X-LX-Time` 是十位 Unix 秒数，允许 300 秒时差。`X-LX-Signature` 为小写十六进制 HMAC-SHA256，内容依次是作用域、换行、时间、换行、原始请求或响应字节。不要先解析再序列化。签名与校验共用[实现](../server/workspace/signing.mjs)，以下为等价的服务端签名示例。

```js
import { createHmac } from 'node:crypto';

export function signMessage(secret, scope, time, rawBytes) {
  return createHmac('sha256', secret)
    .update(scope + '\n' + time + '\n')
    .update(rawBytes)
    .digest('hex');
}
```

- 命令为 JSON `{id, action, payload}`，`Idempotency-Key` 等于 id。网关以空间、类型和该键去重，重复相同动作返回已有结果，拒绝同键异参。`read` 使用原键查询，禁止再执行原动作。
- 所有签名响应需匹配 `org, kind, id`。`verify` 返回 `mode, actions`。`lookup` 返回 `mode, action, receipt` 以及 `info`，ERP 需精确返回 `sku, size, qty, price, currency`，单价按整数分、币种 CNY。
- 业务写回执包含 `action, mode, status="accepted", receipt`。订单与贷项额外核对 `orderId, amount, currency`，回复核对 `replyTo`，预约和短信核对 `reference`。`read` 返回原业务回执。本机服务示例见 [partner-lab.mjs](../scripts/partner-lab.mjs)。
- 消息入站使用 `hookEnv` 的密钥，未单列时使用命令密钥。正文为 `{"eventId":"event-a100","contact":"visitor-demo","text":"寄送服务在哪里"}`，最多 16 KiB。使用不含个人信息的稳定事件 ID，6–100 位，字母开头，仅含字母、数字、下划线和连字符。相同事件与内容重复返回 `replay`，同一事件不同内容返回 409。同步响应确认接收，回复由投递队列单独发出。服务商用 `replyTo` 找回原会话。

### 场馆、分店和客户档案

- 场馆与分店分别绑定 `maps` 和 `erp` 的 `gateway` 驱动，授权 `lookup`，外置网关须另设 `hookEnv`。每次传 `event`（UUID）、`binding`（连接版本）、`mode`、`revision`（原场馆或分店版本）。原始字节、事件编号和作用域共同限定重放。同一事件换内容会被拒绝。
- 场馆请求可传 `closed` 路段编号数组、`notices` 当前动态数组。先[导入图结构](samples/venue.json)。示例见[场馆回归](../scripts/check-m4-venue.mjs)。路线、通知与地图供应商鉴权相互独立。
- 分店须先在「商品与包装码」登记，勾选允许 ERP 同步。另传 `code`、`observed`（带时区的 ISO 时间）、`source`（UTF-8 CSV 或 JSON 数组文本）。同店全量替换，行列为 `sku,size,qty,aisle`，数量须为整数。未上报与零库存分开，历史快照不能覆盖更新数据。详见[分店测试](../scripts/check-m4-branches.mjs)。
- CRM 的 `lead` 与 `archive` 回执核对 `reference`、`purpose` 和 `active`。超过保存期限或撤回后停止跟进。上游换绑或无法查明时转人工，恢复后不能假定外部档案已撤销。

## 任务排障

- `queued → processing → succeeded` 表示任务已排队、被租约占用、取得认可的回执。可用供应商原始记录复核。接受消息不代表收件人已读，销售单确认不代表回款。
- `failed` 表示确定失败。仅可重试的暂时错误按退避策略自动重试。人工重试也校验状态和次数，累计 6 次后停止。不要用新幂等键反复重发同一业务。
- `uncertain` 表示可能已写入下游。先只读对账。Gitea、Tryton、Stripe、签名网关支持按业务记录回查，Zendesk 需人工核实外部编号后再比对 external_id。无法核实的通知转人工，保留处置原因。`manual` 仅记录交接，不表示已送达。
- SQLite 订单和 ERP 待送记录在同一个本地事务里保存，然后按业务键转入 PostgreSQL。回执落库遇到数据库冲突只重试持久化。核查渠道、租户、连接版本、业务对象、金额和任务去重键，避免重复扣减。恢复后的特殊处理见[备份与恢复](WORKSPACE.md)。

## 酒店与设施目录

[原生读取实现](../server/workspace/directory-read.mjs)只响应已绑定版本的管理员查询。运营人员不能从界面传外部网址、住客姓名、患者信息或任意资源编号。每次勾选确认并提交内部查询编号。查询响应只显示必要字段。审计保留本次核对编号、时间、状态、连接版本和环境。核对编号由本系统生成，不能作为业务交易凭证。停用、切换来源或变更已登记范围后不沿用之前的验证标记。

- [Mews 配置接口](https://docs.mews.com/connector-api/operations/configuration)以 `POST /api/connector/v1/configuration/get` 读取设置。只允许[官方环境](https://docs.mews.com/connector-api/guidelines/environments)对应的域名。`driver` 为 `native`，`kind` 为 `pms`，`service` 为 `mews`，`mode` 为 `sandbox` 时使用 `https://api.mews-demo.com`。`clientEnv` 与 `credentialEnv` 分别指向 ClientToken 和 AccessToken 的服务端环境变量名。`references` 中登记 `reference` 和 `enterpriseId`，单酒店只允许一家。组合凭据另设 `portfolio: true`，请求指定该酒店。校验返回的酒店编号、名称、时区、默认语言和启用中的默认币种。
- [HL7 FHIR R4 Location](https://hl7.org/fhir/R4/location.html)只用[读取交互](https://hl7.org/fhir/R4/http.html#read)。`kind` 为 `his`，`service` 为 `fhir-r4`。`origin` 应为已授权的 HTTPS 服务，`basePath` 是机构 FHIR 服务根路径，`credentialEnv` 指向只允许读取公开设施的访问令牌。`references` 逐个登记 `reference` 和 `locationId`。只请求编号、名称、状态和模式。拒绝类型目录、记录号不符、修饰扩展或未知状态。登记有效不保证现场营业。不得指向可能含个人资料的设施记录。
- 两者的 `actions` 均为 `["lookup"]`。内部编号以大写英文字母开头，仅含大写英文字母、数字、下划线和连字符，长度 2–47。`npm run test:m4 -- directory` 使用回环服务器检查权限、目标轮换、错配、限流、重定向、移动布局、日志最小化与撤销。实际界面里名称为“酒店 PMS”和“医院行政服务”。绑定时只验证配置。上次只读核对与现在的可用性分开显示。
- `npm run test:m4:directory:public` 是单独的联网验收。仅使用 Mews 文档中的公共开发示例和 [SMART 开放 R4 测试服务](https://dev.smarthealthit.org/)的 Location 目录，临时登记，按编号二次核对。开放目录配置必须显式使用 `publicTest: true`、沙盒、固定测试来源和空根路径，禁止携带凭据。身份、口令、名称和远端编号不会写进验收摘要。本机默认回归不会运行此联网检查。
- Mews 共用演示环境可能返回 HTTP 429。探测和实际核对间隔至少 65 秒。收到限流按上游 `Retry-After` 提示等待，不自动重投。网络、授权、目标或凭据变化后再按需复验。客户正式环境单独确认，未读写真实业务数据。

## 电话时段和短信

本机 SIP 有两条预约路径。在「连接器」查看电话绑定。原有 `lab-phone` 使用签名沙盒，返回测试编号。`lab-radicale` 使用同机独立的 [Radicale](https://radicale.org/v3.html) 存储日历事件，短信仍由测试网关受理。专用外部测试日历只授权预约。

排班按 UTC+8 从次日起读取，时段选择有效两分钟，不提前占位。可以说“预约明天下午两点到店看跑鞋”。不支持的日期或无匹配时重新选择。按 1 查排班、3 和 5 更换、4 只预约、2 预约并同意测试短信、6 放弃待选、0 转人工。语音识别到孤立数字不当作同意。测试短信还须有短信动作授权并取得预约回执。并发确认同一时段依次复核并由唯一约束兜底。同一通话最多提交一次。已提交预约需转人工核对变更。

### 用独立日历查忙和预约

1. 在 Windows x64 配好外置运行目录与 Python 3.11，执行 `npm run setup:m4:calendar`。安装单独的 `caldav-venv`，依赖版本及文件摘要见[锁文件](../scripts/calendar-requirements.txt)。重启 M4，在启动日志核对 `Radicale · CalDAV`。设置 `LIVEX_SKIP_CALENDAR=1` 可停用本机日历。停用不会代已有绑定投递到别的连接。
2. 新试用空间在已安装时自动选用本机日历。已有空间先核对未完成预约，再由管理员检查并绑定「Radicale · 本机独立日历」，发布电话渠道。每个空间单独账号和日历。进程只监听回环随机端口，服务重启重新生成认证材料。日历文件位于工作台目录下的 `radicale`，做冷备时一同保留。
3. 选择一个空时段，按 4 确认，在业务记录核对 `CAL-` 预约编号。第二通同一时段应被拦截。拨 2 需要单独的通知授权。可用 `npm run test:quality:calendar` 在隔离空间复测状态、竞争、重启、删除后的只读对账和跨空间隔离。真实运营商、手机送达或客户正式日历尚未验证。

使用组织自行授权的专用测试日历时，将以下示例放入对应空间的 `connectors` 数组。替换为测试服务的 HTTPS 来源、已建的日历集合路径、服务账号和凭据引用。每个绑定单独一个集合，路径首尾均有斜线。凭据通过服务端环境变量注入，至少 12 个字符。使用 Basic 认证，不跟随重定向。工作台不会在外部站点自动创建日历。

```json
{
  "id": "booking-east",
  "kind": "phone",
  "driver": "native",
  "mode": "sandbox",
  "origin": "https://calendar.example.org",
  "calendarPath": "/lx-east/appointments/",
  "account": "lx-east",
  "credentialEnv": "EAST_DAV_PASSWORD",
  "actions": ["book"]
}
```

[实现](../server/workspace/calendar.mjs)按 [CalDAV](https://www.rfc-editor.org/rfc/rfc4791.html) 查询占用，读取受限的 [iCalendar](https://www.rfc-editor.org/rfc/rfc5545.html) 事件。北京时间每次 30 分钟。列表、确认及落单前查忙，使用 `If-None-Match: *` 防止覆盖同一时段，写后按 UID、起止和确认状态读回并再查重叠。事件只有预约标识、时段和固定说明，不写客户资料，不发邀请。受限格式支持 UTC 时间及整日日期，遇到重复规则、带时区的本地时间、异常格式或信息不全时停止。状态不明时只做 GET 和 REPORT，人工确认前不重复提交。外部另有写入者时，后续改动仍需运营复核。

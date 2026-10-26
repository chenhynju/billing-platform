# 支付渠道配置及微信/支付宝设计

版本 v0.2 · 2026-10-26 · 已发布线上沙箱；不代表Live收款就绪。

## 范围和实现状态

| 路径 | 本轮代码 | 验证边界 |
|---|---|---|
| Stripe / PayPal 配置帮助 | 后台“支付渠道配置”内嵌分步操作、官方链接、回调地址 | 需要实际账户配置后再验证产品权限 |
| 参数表单与密码式访问 | 平台管理员、密码复验、加密保存、长按眼睛显示、松开隐藏、复制、审计 | 不在普通组织配置或浏览器存储中存放凭据 |
| 微信 / 支付宝经 Stripe | 固定期限 Checkout 指定 wechat_pay / alipay；沿用既有签名事件、退款和对账 | 需要 Stripe 账户启用钱包且地区、币种及业务符合资格；尚未真实钱包付款 |
| 微信商户直连 | APIv3 Native 下单、付款二维码、RSA 验签、AES-GCM 解密、主动查询、到账授予有限期席位 | 未提供真实微信商户配置；默认真实收款开关禁止调用 |
| 支付宝商户直连 | 当面付预创建、RSA2 请求与响应签名、通知验签、主动查询、有限期席位 | 隔离服务替身通过不等于支付宝官方沙箱已通过 |
| 直连退款、关单、资金账单 | 尚待开发 | 当前不能把直连账单送入 Stripe 退款；保留待核对订单，禁止自动重新收款 |

单一平台经营主体配置自己的四类渠道。客户 Organization 的 Owner 不能查看或修改这些商户参数；本功能不代表多商户支付平台或分账系统。

## CH01–CH04：配置与安全

1. `GET /admin/billing/channels` 仅返回渠道、版本、字段名和是否已配置，不返回密文或明文。响应 `Cache-Control: no-store`。
2. `POST /admin/billing/channels/:provider` 接受 `revision, values, password`。服务端重新检查有效平台管理员密码，失败五次后一分钟内拒绝继续验证。渠道字段严格白名单，单字段上限20KB。
3. `POST /admin/billing/channels/:provider/secret` 接受单个 `field,password`；只在强制审计提交成功后返回一个明文字段。查看与复制均走此接口。没有按字段授权的组织用户入口。
4. AES-256-GCM 使用随机12字节 nonce；AAD 为 `provider:revision`，防止跨渠道或版本挪用密文。独立运维主密钥 `PAYMENT_CONFIG_MASTER_KEY` 是64位十六进制；它不保存在数据库、仓库或网页中。丢失主密钥会导致凭据无法恢复，必须与数据库分开备份。
5. 数据库 `bill_channel_secret` 只允许追加不可变版本；FORCE RLS 默认拒绝访问，运行时仅在短事务设置专用 vault 上下文读取。配置更新及审计同事务，审计仅存字段名和版本。
6. 已有环境变量用于平滑过渡。第一次表单保存时将已有本渠道值合并加密，之后该渠道使用数据库版本；不再编辑渠道环境变量。保险库尚未初始化时保留原系统行为，并在界面提示。
7. Stripe/PayPal 实际适配器读取保险库配置；其他进程每5秒刷新，保险库启用且超过15秒未成功刷新则拒绝使用旧凭据。PayPal Client Secret 变化会使 OAuth 缓存失效。
8. 禁止直接更换已有 PayPal Client ID、微信商户号或支付宝 AppID，禁止原地 Sandbox/Live 切换。Stripe Key 轮换要求新旧 Key 均可只读查询账户且账户 ID 一致；旧 Key 已失效时需受控运维恢复流程，不放宽账户归属检查。
9. 浏览器输入默认 password。眼睛按住才显示，pointerup/cancel、失焦、切到后台和组件退出即清除；异步读取返回晚于松开时不得显示。复制是用户明确动作，剪贴板不会由应用偷偷读取或自动清除；用户自行管理已复制内容。
10. PEM 私钥可完整粘贴；粘贴处理保留换行。已配置项留空保持原值；填 `false` 可关闭直连，Stripe 钱包填写逗号分隔值。清空商户必填凭据和彻底销毁旧版本不属于普通编辑操作。

## NP01–NP06：直连状态机和权威

直连首版仅支持已发布、人民币、固定期限套餐。人民币固定期限套餐可不绑定 Stripe Price，从而独立发布；配置 Stripe 一次性 Price 后也可通过 Stripe 收款。按月/年自动续费及按量后付费继续使用现有 Stripe 业务。永久席位不提供。

`PENDING → UNKNOWN → OPEN → PAID`；渠道明确未支付关闭时转 `CLOSED`。`UNKNOWN` 表示请求可能已到达渠道，不是失败，必须查询原订单，不能换订单重收。退款状态预留但未开放。

- 服务端验证组织成员关系，所有订单业务查询显式带 organization_id；数据库租户 RLS 作第二层保护。公共回调只允许按精确订单号 SELECT，不获得跨组织写权限。
- 创建时锁组织，拒绝已有付费权益、其他待付款意图；保存不可变金额、席位、天数、套餐与资源配额快照、渠道凭据版本及幂等键。金额只用整数分，上限99,999,999分。
- 组织与 request_key 唯一，重复不同参数拒绝。先用条件更新将 PENDING 改为 UNKNOWN，只有抢占成功者发起下单。超时保留原订单。
- 微信：官方固定 API 主机、RSA-SHA256 请求签名；响应及通知检查信任的微信公钥 ID、五分钟时间窗口、原始字节签名；通知资源 AES-256-GCM 解密后核对 AppID、商户号及订单。
- 支付宝：固定 sandbox/live 网关；请求 RSA2 排序签名；响应使用原始 JSON 对象字节验签，不能重新序列化；通知仅接受 RSA2 并核对 AppID、seller_id、订单号。
- 签名通知触发渠道主动查询，服务端查询金额、币种、订单及商户与快照一致才进入付款事务。网页返回、二维码生成和未付款通知均不能授予权益。
- 付款事务锁组织及订单，创建一次订阅、账单、权益、审计并更新订单。八个并发重复通知应只产生一份结果。有效期从渠道实际付款时间计算；迟到通知不能重置时钟。
- 所有固定期限渠道共享到期回收，保留成员、项目和文件，降回 FREE；Stripe/PayPal 不能在直连付费权益仍有效时覆盖它。
- 回调中数据库或渠道异常返回失败，让渠道重试；后台可主动同步原订单。当前尚未为直连设置独立持久补偿 worker，因此真实启用前须增加自动待单巡检和告警。
- 直连原始资金到账账单尚未进入 RevenueService 的 Stripe 资金核对。业务账单 `paid` 不等于银行到账，也不等于税务发票。

## 部署和回滚

1. 先备份数据库及独立主密钥；保存当前镜像和前端部署版本。不得把凭据文件打包到 Vercel。
2. 运行仓库 API 的 `prisma migrate deploy`，应用 `202610260001_payment_channels`。为实际非 BYPASSRLS 应用角色授予新表最小权限：凭据表 SELECT/INSERT，订单表 SELECT/INSERT/UPDATE；不授予普通人员数据库访问权限。
3. 运维设置独立随机 `PAYMENT_CONFIG_MASTER_KEY` 和 HTTPS `API_PUBLIC_URL`（域名根，不含 `/api/v1`）；这些是基础设施启动设置，不是渠道商户参数。沙箱保留 `ALLOW_LIVE_BILLING=false` 和 `ALLOW_NATIVE_LIVE_BILLING=false`。直连 Live 额外开关只有完成退款、自动补偿和渠道验收后才允许开启。
4. 部署 API，再部署 Web。管理员在表单导入现有 Stripe/PayPal 值，核对状态；不要在此步骤替换商户或切 Live。
5. 直连渠道从 `*_ENABLED=false` 开始，先官方 Sandbox / 商户验证。微信当前 Native 调用涉及真实商户，不得为了测试在现有沙箱开启全局真实扣款开关。
6. 核对真实签名回调、退款、到期、补偿、账单导出和报警后才允许真实客户启用。配置保存成功不代表渠道已开通。
7. 回滚只回滚代码与前端，保留新增表、订单和凭据版本；不能删除已付款订单或在有待付款单时更换回调入口。若旧版本不认识新渠道，先停止创建新直连单并保留可处理回调的新 API。

## 仍待完成清单

- 本轮代码部署、主密钥初始化、加密导入和正式域名局部复验已完成，见 [发布记录](RELEASE-CHANNELS-20261026.md)。其余完整待办见 [当前清单](REMAINING-WORK-20261026.md)。
- 微信 Native、支付宝官方沙箱/真实商户的实际付款验收；Stripe 微信/支付宝钱包真实测试。
- 直连退款/退款查询/退款通知、明确关单及资金账单下载、自动补偿 worker、密钥/公钥轮换演练。
- PayPal 真实续费失败、欠款补缴；较大规模压力及跨进程/数据库故障恢复演练。
- Pulse 公共监控及异地备份在本项目的实际接入、告警与恢复演练。
- 独立 Live 环境、商户激活、业务合规材料、真实付款/退款、资金结算及银行到账。

## 本轮验收

66项 API 单测、244项隔离数据库/HTTP验收、4项Web测试及生产构建通过。浏览器局部实测与 NOT_RUN 边界见 [验收记录](ACCEPTANCE-PAYMENT-CHANNELS-20261026.md)。这些均不替代国内渠道官方沙箱或真实商户验收。

## 官方依据

- [Stripe Keys](https://docs.stripe.com/keys)、[Webhook](https://docs.stripe.com/webhooks)、[微信支付](https://docs.stripe.com/payments/wechat-pay)、[支付宝 Checkout](https://docs.stripe.com/payments/alipay/accept-a-payment?payment-ui=checkout)。钱包能力受地区和账户资格影响，不支持本项目当前的 Checkout 自动订阅路径。
- [PayPal Get Started](https://developer.paypal.com/api/get-started/)、[Webhook](https://developer.paypal.com/api/rest/webhooks/rest/)、[Sandbox](https://developer.paypal.com/sandbox-testing/overview/)。
- [微信 Native](https://pay.wechatpay.cn/doc/v3/merchant/4012791877)、[签名支付通知](https://pay.wechatpay.cn/doc/v3/merchant/4013070368)。
- [支付宝开放平台](https://open.alipay.com/)、[当面付接口](https://developer.alibaba.com/docs/api.htm?apiId=862&docType=4)。

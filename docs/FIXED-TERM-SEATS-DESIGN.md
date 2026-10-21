# 固定期限席位包设计 · FT01–FT08

2026-10-20。用户决定支持自动续订与固定期限两种购买方式，不实现永久席位。保留租户、RBAC、资源授权和最后Owner规则。

## 产品规则

Plan增加purchaseMode=RECURRING/FIXED_TERM、termDays(1–1095)、termMinor(一次性每席位/每组织整数分)、stripeTermPriceId。已发布版本不变，复制版本修改。固定期限仅FIXED定价，不含试用、按量或月年Price；可按席位单价或组织整包价。首版Stripe银行卡一次性payment Checkout，绝不创建续费订阅；PayPal继续固定周期订阅，明确拒绝固定期限包。

付款后立即激活，以Stripe自动生成发票的paid_at为唯一稳定起点，end=start+termDays×24小时（UTC），不按自然月折算。有效期内不叠加、不续期、不调整席位；结束后主动重购产生新的独立期限。存在其他渠道订阅或未完成结账时拒绝交叉购买。金额、天数、权益、席位与价格取持久化意图，不信任浏览器金额。不得从返回页或未支付session授予权益。

## 状态与恢复

FIXED_TERM BillingOperation保存冻结参数，财务意图/审计在外部建单前提交；渠道会话使用同一持久幂等键。创建结果未知时重用原请求，23小时以上转人工复核。会话建单后SUBMITTED，付款验证后SUCCEEDED，会话过期记CANCELED；异步失败保持未激活，直到会话最终过期，避免未确定结果时重新建单。

真实Webhook或管理员主动对账读取当前session、line items、PaymentIntent及已支付发票，验证customer、意图metadata、唯一Price/quantity、币种和总额。重复事件不延长有效期。Subscription投影provider=stripe_fixed_term、externalId=session.id，cancelAtPeriodEnd=true；这是本地期限凭证，不是渠道续费订阅。活动期禁止其他付费渠道；迟到成功冲突保留失败回调待人工核对，不覆盖已有付费权益。

到期维护只做本地状态，不调用付款API、不自动扣款。每分钟扫描补偿；已授权组织请求、结账预留和容量检查也执行同一事务到期处理，避免worker停机继续获得付费容量。到期降FREE，保留成员和资源，不删除Owner/数据，超限时拒绝新增。系统审计带组织、资源、前后差异及trace。全额退款撤销剩余使用权，部分退款保留期限，不自动按比例减少席位；退款复用现有发票/退款工作台。

## 后台与追溯

套餐配置选择购买方式、期限天数、一次性单价、一次性Stripe Price；客户结账选固定期限，不使用月年周期。客户订阅表显示不自动续费与准确到期时间。自动续订的现有升降级仅适用RECURRING。

| 需求/设计 | 验收 |
|---|---|
| FT01 后台配置与发布 | 拒绝永久/0天、混合模式、recurring Price、金额币种错配；草稿复制和不可变版本 |
| FT02 一次付清 | payment mode、单Price×席位、禁优惠码/税额变化、不开续费 |
| FT03 建单幂等与恢复 | UNKNOWN重用同建单键、23小时拒绝盲重发、意图审计失败不外发 |
| FT04 付款授予 | 未付款无权益；session/PI/invoice归属及金额验证，事务失败无半授权 |
| FT05 回调幂等 | 重复事件与新事件重放均不延长有效期 |
| FT06 到期 | 请求补偿与Cron，降FREE并保留Owner/资源，结束后可主动重购 |
| FT07 退款 | 全额撤销、部分保留、旧退款不影响后来购买 |
| FT08 隔离/兼容 | Owner不能改全局套餐，跨组织拒绝，现有Stripe/PayPal周期订阅回归 |

外部依据：[Stripe一次性Checkout](https://docs.stripe.com/payments/checkout)、[履约](https://docs.stripe.com/checkout/fulfillment)。合成测试、真实Stripe Test付款和线上迁移/发布分开记录。本轮不自动启用Live扣款。

## 渠道依据与上线边界

Stripe Checkout 的 [payment 模式](https://docs.stripe.com/api/checkout/sessions/create)用于一次性付款，自动续订继续使用subscription。固定期限启用invoice_creation复用账单、退款、对账；[Stripe一次付款发票](https://support.stripe.com/questions/pricing-for-post-payment-invoices-for-one-time-purchases-via-checkout-and-payment-links)可能产生独立发票费用，生产上线前按账户费率核实。固定期限真实渠道付款/回调验收需独立于之前完成的周期订阅证据。

## 本轮验收与沙箱发布（2026-10-20）

- API 46/46、Web 2/2；隔离 PostgreSQL（非绕过RLS角色）和真实Nest HTTP 161/161通过，见 `evidence/billing-platform/postgres-http-acceptance.json`。Stripe边界在该组测试中为替身，不是真实付款证据。
- 前端35条路由构建通过；Vercel部署 `dpl_M6H28dGGf2tVMwfvCcQv3rfQGct2`，域名 https://billing.purelamp.uk 。
- 独立腾讯云沙箱API使用 `billing-platform-api:sandbox-fixed-term-v2`，已备份自身数据库，再成功迁移 `202610200001_fixed_term`。非root镜像已修复迁移SQL读取权限；API/数据库/Redis正常，磁盘84%，剩余9.2GB。旧镜像保留。未启用Live。
- 真实Stripe Test已通过公开API创建并发布 `SANDBOX_TERM_30D`，3席位×USD1，一次付清USD3，有效30天。已核对payment模式、无渠道subscription、结账重放复用、未付款无权益；见 `evidence/billing-platform/fixed-term-online-acceptance.json`。
- 2026-10-21用户完成本次Stripe Test一次性付款：USD3，3席位，起止为2026-10-21 17:22:58至2026-11-20 17:22:58（北京时间）。真实invoice.paid和checkout.session.completed回调均已处理；本地权益ACTIVE，渠道subscription为空，无手工对账/授权。见 `evidence/billing-platform/fixed-term-payment-acceptance.json`。先前建单证据保留当时的pending状态作为历史记录。

后台操作：套餐配置→新建版本→购买方式选固定期限→输入天数、一次性金额、每席位/组织计价与权益→绑定Stripe one-time Price→保存草稿→校验发布。选择客户组织创建结账链接；付款后在客户订阅检查到期时间。固定期限不通过周期变更或Portal续费；到期后主动重新购买。

线上验收脚本：`apps/api/scripts/online-fixed-term.cjs`负责独立Test套餐及建单；`verify-fixed-term.cjs`只读取渠道及公开API，不调用手工对账。管理员密码由`BILLING_ACCESS_FILE`读取，Stripe Test key由环境读取。一次性URL和访问凭据保存在忽略目录，不入仓库。

最终付款验收于2026-10-21通过：渠道支付、发票、真实回调、3席位及精确30天期限均核实。到期执行和退款路径以本地隔离验收为证；未等待真实30天到期，也未对这笔新付款执行真实退款。

# 订阅与用量计费闭环详细设计

版本 1，2026-10-19。新增业务保留组织隔离/RBAC/资源授权。金额用整数分，Stripe 为付款/发票/订阅权威，产品操作和账本为本地权威。此文定义目标及本轮实现验收，未通过的外部验收必须单列，不能以创建会话或 API 200 代替收款成功。

## LC01 计量与 Outbox

业务事件具有组织内唯一业务 ID、维度、正整数数量、发生时间和产品版本快照。消息成功写入与计量 Outbox 共用事务；回滚不计量。API 接入通过可信服务端 recordInTransaction 入口，禁止客户直接填写任意收费量。消息与项目列表 API（server来源、api_calls维度）作为真实自动采集集成点；其他产品 API 必须接入同一事务入口，不能声称已覆盖所有接口。项目列表按每次授权成功的处理计数，包含Web UI发起的请求，不按浏览器最终收到响应与否计数。

套餐多维度配置 key / source / Stripe Price ID / Meter eventName / 单价；首版 sum + per_unit 整数分。source=message 用于自动消息计量，其余 server 用于可信业务接入。message 来源最多一个维度；server 来源按维度标识接入；同 Price/Meter 不可在同套餐重复。现有单 Meter 向后兼容。纯按量可不配固定 Price；多维按量仅月付，阶梯价格后续另版，不用本地算法冒充 Stripe 定价。

Outbox：PENDING（以leaseToken/leaseUntil表示处理中）→SUBMITTED；网络不确定→UNKNOWN，超过23小时→FAILED并注明REVIEW_REQUIRED（禁止盲重发）。组织行锁预留、租约 token 防过期 worker 回写、多进程竞争同一事件只允许同一渠道 identifier；指数退避最多6次转人工复核；管理员可检查、人工重试，但不能更改原事件 payload。SUBMITTED 只表示渠道接收，不是已出账。周期边界按订阅账期，产品配额自然月独立。按量试用期不上传收费事件，事件标记 TRIAL_FREE，避免本地与渠道口径不一致。自动 worker 通过显式环境开关启用，部署前默认关闭。

## LC02 套餐、试用与席位

Plan 新增 trialDays（0–30）、seatBased、pricingMode（FIXED/MIXED/METERED）和 meters JSON。发布后不变；复制新版本变更。试用一次/组织（试用领取凭据在结账意图事务保留），缺支付方式到期 cancel；提前三天渠道事件生成站内提醒。取消或过期不重复发放试用。Checkout 支付方式默认要求采集。

席位采用明确购买数量，不根据成员瞬时增减自动扣费。购买数量至少当前有效成员数且≥1；仅 seatBased 固定单价乘数量，按量行无 quantity。邀请/恢复成员受已购席位容量约束。Stripe quantity 同步回订阅和权益；成员减少不自动退款，须管理员预览并提交席位变更。非 seatBased 继续使用 seatsIncluded。

## LC03 升降级与 proration

平台管理员提交 targetPlan / interval / seats / timing 和业务幂等键。先生成持久变更预览，保存 proration_date、原订阅 item/版本指纹、目标价格、渠道预览金额/币种；15分钟过期。确认时再次校验原状态与目标发布状态，禁止客户端提交金额。只支持同币种，混合/纯按量首版禁止跨模式中途变更，避免未结算用量丢失。

立即变更：Stripe subscriptions.update 使用 always_invoice、pending_if_incomplete 和相同 proration_date；付款未完成时保留旧权益，返回 PAYMENT_PENDING 和 Portal/发票处理入口。成功响应也须同步渠道当前状态；Webhook 恢复最终状态。预览不代表扣款，确认是收费动作。试用中不允许本接口变更，需先在 Portal 处理试用并同步，再生成预览。

到期变更：Stripe Subscription Schedule 两阶段，第一阶段保留当前价格/数量到 current_period_end，第二阶段使用目标配置且 proration_behavior=none；已有 schedule 拒绝覆盖。持久意图 PENDING/UNKNOWN/SUBMITTED/SCHEDULED/SUCCEEDED/FAILED/REVIEW，所有外部副作用稳定 idempotencyKey；超过渠道幂等窗口转人工核对，不自动重新创建。默认降级到期生效；低于当前资源用量时阻止提交并返回具体冲突。

## LC04 发票与催收

同步账单行项目（分页完整性）、数量、金额、描述、订阅周期、PDF/托管URL、attempt_count/next_payment_attempt/due_date。Webhook 原始体验签，读取渠道当前状态避免乱序。invoice.payment_failed 创建/更新催收 case；paid 关闭并恢复；void/uncollectible 终止，不自动声明已支付。

不自行定时重复扣卡，Stripe 配置的催收负责资金重试。应用工作台显示欠款、次数、下次重试和支付链接，提供站内提醒与 Portal 更新支付方式。真实邮件仅在配置受控适配器与明确授权后发送。宽限策略首版保持原 fail-closed：past_due 收回付费权限；若未来提供宽限必须统一修改所有业务权益入口，不能仅改 UI。终止政策以渠道取消/坏账为准，不用应用 Cron 伪造付款状态。

## LC05 收入对账与导出

首版采用发票 cohort 口径：按已验证组织、发票创建UTC [from,to)（最长31天、最多200张）读取本地发票，并读取对应 Stripe 实际 paid payment、charge、refund 及 balance_transaction。关联支付/退款截至导出时点，不是现金发生期口径；一行一笔支付/退款，收入、退款、手续费、净额分开，货币不混加。净额=交易金额−渠道手续费；退款用实际渠道 balance 金额和费用，不推测手续费会退回。

本地金额与渠道实收/退款不符标 DIFFERENCE；缺 balance_transaction 标 UNSETTLED，不能当净收入0；无打款关联标 PAYOUT_UNVERIFIED，不能称资金到账。首版交付交易级收入核对及CSV，打款批次/银行到账关联、会计收入确认属于后续财务扩展。导出带时间/组织/追踪标识并强制审计；CSV 对 = + - @ 制表符开头文本做公式注入转义（数值列保留可信整数），拒绝跨组织读取。

## API 与运营界面

- 套餐表单增加试用天数、计价模式、席位单价开关与多维 Meter 编辑；旧单 Meter 兼容。
- 客户订阅增加预览/立即确认/到期变更；显示原版本、目标版本、预览金额、有效期和确认状态。
- 用量页增加 Outbox 状态、重试次数/下次时间及 REVIEW 标识；保留人工登记入口并明确来源。
- 新增催收页：欠款账单、下次重试、付款入口与已恢复状态。
- 财务页选择 UTC 时间窗下载 CSV；显示已结算与差异，禁止把未核对打款伪装成已到账。

所有管理 API 沿用 PlatformAdminGuard + OrgContextGuard；租户写入量仅可信业务服务调用。所有租户表 FK + ENABLE/FORCE RLS，服务查询也带 organizationId；财务/配置/变更必须审计同事务。

## 验收及发布

LC-AT01：消息写入与计量同事务、失败回滚、同业务键重放/冲突、跨租户拒绝。
LC-AT02：并发投递、网络超时重试同identifier、租约失效不能覆盖、23h转人工。
LC-AT03：固定/纯按量/混合价格校验、多个Meter、席位数量和单次试用资格。
LC-AT04：预览不扣款、过期/状态变化拒绝、确认幂等、pending不提前升级、到期计划不提前降级。
LC-AT05：发票明细分页、付款失败催收、恢复关闭、重复/乱序事件不重复通知。
LC-AT06：支付/退款/费用/净额CSV、整数核算、缺失资金记录/差异显式标记、公式注入与租户边界。
LC-AT07：保留现有89项回归、API/Web构建与浏览器真实操作。

外部验收：独立 Stripe Test 账户/Test Clock 的试用、付款、续费失败、补缴、升降级和退款；Vercel前端/腾讯云后端独立部署；DNS/Webhook地址、应用非BYPASSRLS角色、资源与磁盘余量验证。没有对应凭据或账户权限时明确 NOT_RUN，继续完成本地功能，不能借用源项目生产凭据。

参考：Stripe 官方 [修改订阅](https://docs.stripe.com/api/subscriptions/update)、[发票预览](https://docs.stripe.com/api/invoices/create_preview)、[试用](https://docs.stripe.com/billing/subscriptions/trials)。SDK 参数以当前锁定stripe包类型为准。

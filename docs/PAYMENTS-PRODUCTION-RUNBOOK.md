# Stripe 与 PayPal 生产启用手册

更新：2026-10-20。当前线上服务用于Stripe Test和PayPal Sandbox，`ALLOW_LIVE_BILLING=false`。本手册说明如何另建生产环境；不是已经开通生产收款的声明。

## 两种渠道目前各自能做什么

| 能力 | Stripe | PayPal |
|---|---|---|
| 月付/年付固定订阅、托管支付链接 | 支持 | 支持 |
| 签名回调、查渠道当前状态、重放去重、租户权益同步 | 支持 | 支持 |
| 同一组织重复建单保护、跨渠道付费订阅互斥 | 支持 | 支持 |
| 试用、购买席位、多维按量、混合计费 | 支持当前实现范围 | 明确拒绝，不能把此类套餐映射给PayPal |
| 差额预览、升降级预约、Meter投递、优惠券工作台 | 支持 | 本应用未实现 |
| 本应用退款、发票明细、催收、收入CSV | 支持 | 未实现同等工作台；在PayPal官方后台处理并人工核对，不可把Stripe报告当作PayPal账本 |

因此，“两种渠道可生产使用”指固定订阅的创建、真实付款、验签和权益闭环均通过；不代表两种渠道所有高级计费功能相同。一个客户组织同一时刻只能使用一个付费渠道；切换前处理旧订阅和待确认支付，不能直接换下拉框重复扣款。

## 1. 先建独立生产部署

保留现有沙箱用于回归。生产使用另一个目录、Compose项目、数据库、上传卷、JWT和支付凭据，例如 `/opt/billandcharge-live`、项目`billing-platform-live`、API回环端口3112；域名示例为`billing-live.purelamp.uk`和`billing-live-api.purelamp.uk`。域名经确认后设置，不能同时指向沙箱与生产数据库。

从已审查提交构建不可变镜像，记录Git提交与镜像digest。使用`deploy/billing-compose.yml`为模板调整项目名/端口，数据库和Redis不发布公网端口，API仅回环监听。配置文件权限0600。

运行API只注入`billing.env`。管理员数据库连接仅注入一次性迁移容器的`billing-admin.env`，不能给常驻API。新数据库依次执行：`prisma migrate deploy`、创建独立NOSUPERUSER/NOBYPASSRLS应用角色与表/序列权限、`enable-rls.ts`、受控基础初始化。`bootstrap-billing.ts`只允许空库且要求强密码；不要运行会TRUNCATE的历史`prisma/seed.ts`，不要迁入沙箱客户或固定测试密码。

创建指定管理员身份；自行注册的用户永远不自动成为平台管理员。先验证登录、普通Owner访问平台计费403、组织A/B资源隔离、上传卷可写、数据库/Redis就绪和审计。上线前备份并演练本项目恢复；不要覆盖其他产品数据库。

2026-10-21沙箱已完成在线一致性备份、45表/文件校验及无外网隔离全栈恢复；详见[演练记录与脚本](ADVANCED-ACCEPTANCE-AND-RESTORE.md)。这不替代生产异地加密备份、周期/保留策略及跨机器恢复验证。

## 2. Stripe：从测试切到真实收款

1. 在Stripe Dashboard完成适用的商户资料、身份/企业验证、银行账户、税务与收款能力设置；具体可用性以该账户实际地区和Dashboard状态为准。不要使用测试卡在Live环境尝试付款。
2. 在Live模式创建专用于本系统的服务端密钥，优先使用权限满足集成需要的restricted key。只有后端可持有`sk_live_`/`rk_live_`；前端托管Checkout不需要secret或数据库凭据。
3. 在Live中重新创建Product、月/年Price及需要的Meter。测试对象不能用于Live。按本地套餐的币种、整数分金额、周期、sum/per_unit维度逐项核验后，写入生产数据库的全新套餐版本。不得把测试Price ID复制到生产，也不修改已有已发布套餐价格。
4. 创建Live Webhook，URL=`https://<生产API>/api/v1/billing/stripe/webhook`。将此端点专属签名secret写入`STRIPE_WEBHOOK_SECRET`，不是CLI监听secret，也不是API key。当前代码支持事件列表见下方。
5. 配置Customer Portal的支付方式、发票和取消政策；确认本账户标准Stripe Billing可用。应用创建Checkout时显式关闭Managed Payments，不依赖账户默认产品。
6. 初始保持`ALLOW_LIVE_BILLING=false`完成静态配置复核。正式启用的最小配置：`BILLING_MODE=stripe`、`STRIPE_SECRET_KEY=<Live key>`、`STRIPE_WEBHOOK_SECRET=<Live端点secret>`、`BILLING_CURRENCY=USD`或实际币种、`ALLOW_LIVE_BILLING=true`。Compose模板已支持此开关读取环境，默认false。修改后重新创建API容器，不能只改文件后假设进程已加载。
7. 自动Meter worker先关闭；确认Live Meter/Price/维度和事件来源正确、无测试数据后再设置`BILLING_WORKER_ENABLED=true`。业务ID重放不能改变数量；UNKNOWN需沿原意图恢复，23小时以上进入人工复核。

订阅事件：`customer.subscription.created/updated/deleted/trial_will_end`；发票事件：`invoice.paid/payment_failed/updated/voided/marked_uncollectible`；其他：`checkout.session.completed`、`refund.created/updated/failed`、`charge.refunded`。Webhook保留原始请求体验签；代理不可把JSON重写后再转发。返回页只显示结果待确认，不能授予权益。

Stripe官方说明：[API keys与测试/生产对象隔离](https://docs.stripe.com/keys)、[Webhook验签与重试](https://docs.stripe.com/webhooks)、[订阅模拟](https://docs.stripe.com/billing/testing/test-clocks/simulate-subscriptions)。

## 3. PayPal：Sandbox切到Live

1. 使用已具备对应收款资格的PayPal Business账户，在Developer Dashboard的Live下创建本系统REST App。是否需要进一步商户审核以实际账户提示为准。Sandbox买家账户不能用于Live。
2. 获取Live `PAYPAL_CLIENT_ID`、`PAYPAL_CLIENT_SECRET`，并在Live重新创建Product、ACTIVE月/年固定Plan。API基础地址由`PAYPAL_ENV=live`选择`https://api-m.paypal.com`；Sandbox为`https://api-m.sandbox.paypal.com`。
3. 本应用只接受每组织固定价、不含试用/席位/按量的已发布套餐。币种必须与本地套餐一致，并符合`PAYPAL_CURRENCY`。例如本地USD29/月、USD290/年，PayPal Plan必须分别是MONTH/1、YEAR/1，对应29.00/290.00 USD。
4. 配置`PAYPAL_PLAN_MAP`，单引号包裹完整JSON，例如`PAYPAL_PLAN_MAP='{"STANDARD_V1":{"monthly":"P-LIVE-MONTH","yearly":"P-LIVE-YEAR"}}'`。键是生产本地套餐code；不能填测试Plan或在JSON中留反斜杠转义的双引号。
5. 创建Live Webhook：`https://<生产API>/api/v1/billing/paypal/webhook`。登记事件`BILLING.SUBSCRIPTION.ACTIVATED/UPDATED/CANCELLED/SUSPENDED/EXPIRED/PAYMENT.FAILED`、`PAYMENT.SALE.COMPLETED`。把**此Live App下该端点的Webhook ID**写入`PAYPAL_WEBHOOK_ID`。它不是签名secret，也不是Sandbox的WH ID。
6. 配置`PAYPAL_ENV=live`、以上Live凭据/Plan map、`PAYPAL_CURRENCY=USD`、`ALLOW_LIVE_BILLING=true`，重新创建API。代码会拒绝未知环境名，以及未开启开关的Live请求。`BILLING_MODE`仍为`stripe`以关闭内部模拟计费接口；不影响PayPal真实适配器。
7. 在“PayPal订阅”创建客户授权链接，客户在PayPal托管页确认。仅返回`ACTIVE`但没有已确认付款不能授予付费权益；本地必须跟随签名事件查询的当前订阅状态。需要时点击“同步PayPal当前状态”恢复。

官方说明：[订阅集成与生产切换](https://developer.paypal.com/platforms/subscriptions/integrate/)、[测试与Go Live](https://developer.paypal.com/platforms/subscriptions/test-subscriptions/)、[Webhook官方验证](https://developer.paypal.com/api/rest/webhooks/rest/)。Webhook Simulator产生的mock事件不等于真实订阅付款；本应用使用官方验证接口，不能拿Simulator通过情况冒充付款闭环。

## 4. Resend、DNS与HTTPS

当前作品集核实的发件身份是`PureLamp <contact@purelamp.uk>`。后端配置`EMAIL_PROVIDER=resend`、`EMAIL_FROM="PureLamp <contact@purelamp.uk>"`、`RESEND_API_KEY`。生产推荐独立发送key和最小权限，域名DKIM/SPF/DMARC按Resend控制台核验。Vercel不存邮件key。

前端DNS指向Vercel当前要求的CNAME；API A记录指向腾讯云，初次配置先DNS only。Caddy为独立域名签发证书，不要改变全站TLS安全等级来迁就单站问题。CORS精确允许最终WEB_URL，不使用凭据请求配合通配域名。当前登录使用Bearer token；线上仍须验证重载、退出和组织切换。

Resend测试邮件需要明确收件方授权。官方投递模拟地址参考[Sending test emails](https://resend.com/changelog/sending-test-emails)；API接受发送不等于实际投递成功，应核实last_event或收件箱，并完成验证链接闭环。当前催收为站内通知，不会因配置Resend而自动生成催收邮件。

## 5. 上线验收顺序

沙箱需真实完成Stripe Test和PayPal Sandbox各一笔订阅：托管页授权/支付→供应商真实事件→公网Webhook验签成功→数据库订阅/权益→后台可见。记录渠道对象ID、事件ID、金额币种和本地组织ID，重复事件不得重复授权。不能只记录建单HTTP200。

Stripe继续验证Test Clock试用/续费失败/补缴，立即升级差额未支付保持原权益、到期降级和预约取消，Meter实际出账、退款成功、CSV金额及未知payout标记。PayPal验证未审批、已付款、取消、暂停/付款失败及恢复；拒绝跨组织/跨渠道重复订阅。

生产启用后由业务负责人完成获授权的小额真实交易和必要退款，代理不得自行用真实资金测试。核实真正到账、税费/退款政策、Webhook投递状态、发票以及客服流程。生产测试卡不适用；银行payout必须单独核对，不能由本应用CSV的PAYMENT记录推定银行已到账。

## 故障与回滚

渠道超时后保留原业务键，不直接重建订单；Stripe事件在后台检查并按原事件重投，PayPal检查官方事件与验签响应，再主动同步。密钥错误、环境混用和金额不一致先停止新建支付链接。

切回本项目上一镜像或关闭新建支付入口，不覆盖数据库旧备份抹掉新付款记录，不删除外部已付款订阅，也不把正在等待的UNKNOWN意图当失败重扣。Live开关关闭会阻止对应外部API调用；停收款前评估Webhook/对账是否也会受影响，保留可读取状态的配置直到存量订单处理完毕。

## 当前沙箱买家操作

PayPal在Developer Dashboard → Testing Tools → Sandbox Accounts选择Personal账号，在⋮ → View/Edit Account查看测试登录信息，再登录本项目PayPal沙箱授权链接批准；该步骤已由用户完成，并已核验USD29测试付款和真实回调。

Stripe无需买家测试账户。使用浏览器“purelamp 沙盒”标签中的本项目Checkout，选择银行卡而非Link快捷登录，输入4242 4242 4242 4242、12/34等未来有效期和任意三位CVC，确认页面处于测试模式、金额USD29/月后提交。测试不发生真实资金移动。完成页面返回后仍须核实渠道会话paid/complete、真实Webhook和本地订阅权益；不能只看返回页。参考[Stripe官方测试卡](https://docs.stripe.com/testing)。

当前验收更新：用户已完成Stripe托管测试付款，渠道complete/paid、USD29已付发票、真实invoice.paid与checkout.session.completed回调、本地ACTIVE和配额同步六项核验通过。PayPal也已完成真实Sandbox买家付款和回调闭环。当前两种渠道仍为测试模式，生产扣款开关未开启；正式上线按本手册使用独立Live对象和环境，不复用沙箱客户、订单或凭据。


## 2026-10-21：计量与恢复worker

当前沙箱已受控启用两种worker，只允许 `cmvhxy1cb0005ndolqw6vuzeu` 测试组织。`BILLING_WORKER_ENABLED=true`负责Meter投递，`BILLING_METERING_ORGANIZATION_IDS`为逗号分隔组织白名单；`BILLING_RECOVERY_WORKER_ENABLED=true`与`BILLING_RECOVERY_ORGANIZATION_IDS`负责回调恢复及每15分钟补偿。空白名单表示所有已映射组织，因此首次启用必须明确设置白名单，审核历史PENDING/UNKNOWN及Meter映射后再逐步扩大。修改配置后重建API容器；关闭worker不删除持久任务。

迁移需包含202610210001_billing_recovery。合法Webhook在成功持久化前不能返回成功；验签失败、未映射组织或数据库失败仍由渠道重投。成功入队后失败会保留UNKNOWN及退避时间，8次后FAILED人工复核。后台“恢复与告警”可以重试原任务；通用退款/优惠券重试入口不能修改此类任务。告警去重，恢复后自动关闭；目前仅后台及日志，不发送邮件/短信。

真实按量发票、支付、签名事件和报表已在Test Clock验证，见恢复设计。该结果不等于Live账户开通、银行到账、生产全量worker或大客户负载验收。脚本 `acceptance-metering-sandbox.cjs` 分setup/record/aggregation/advance/verify/recovery阶段，状态写入服务器私有目录，可重复读取验证；不调用手工Meter flush或手工对账。

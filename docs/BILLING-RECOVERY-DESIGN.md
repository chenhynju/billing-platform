# 按量闭环与支付恢复设计 · MR01–MR08

2026-10-21。范围是Stripe真实按量出账验收、受控worker、Webhook失败持久化、自动补偿及管理员告警。不启用Live，不新增支付渠道，不改变多租户与资源授权。

## 规则及状态

MR01：Meter沿用业务事务outbox、固定identifier、租约与23小时安全重试窗口。BILLING_WORKER_ENABLED控制启用；BILLING_METERING_ORGANIZATION_IDS限制组织，首次仅允许独立测试组织。不得把历史UNKNOWN直接改为成功或重建计量。

MR02：真实测试创建独立Test Clock客户、Meter与已发布套餐；可信业务采集→worker投递→Stripe异步聚合→账期结束发票→测试卡支付→签名回调→本地权益及财务核对。必须等待Meter聚合数值吻合，不以API接受代替出账。测试时钟推进与生产时钟分别记录，不伪造应用Date.now；使用真实渠道发票金额、计量数量、支付与事件作证。

MR03：先验签、环境校验和服务端组织映射，再持久化WEBHOOK操作；仅保留event ID/type、客户/退款/订阅路由引用和必要metadata，不保存支付原文、个人地址或卡数据。未知组织无法进入租户队列，返回非2xx，由渠道重投；数据库落库失败也不得返回成功。已入队后同步失败可返回queued，因为失败状态已持久化。

MR04：WEBHOOK/RECONCILE共用PENDING→租约领取→SUCCEEDED；失败UNKNOWN指数退避30秒至30分钟，8次后FAILED人工复核。2分钟租约和fencing token防止旧worker覆盖新任务；渠道当前状态与已有billingEvent唯一流水仍是授权权威。重复事件绑定固定内容，成功事件不重复授权；签名无效事件不入队。所有租户访问带organization_id，数据库RLS继续防御。

MR05：BILLING_RECOVERY_WORKER_ENABLED和BILLING_RECOVERY_ORGANIZATION_IDS独立控制恢复worker。每分钟分页扫描允许组织；每组织每渠道每15分钟预留一个幂等RECONCILE任务，补偿丢失回调。任务只读渠道并刷新本地投影，不创建付款/退款/计量。单组织故障不阻止其他组织。

MR06：失败告警以源任务ID去重，ALERT/PENDING表示OPEN；源任务恢复成功关闭告警。持久告警和结构化日志构成首版通知，不自动发送未授权邮件/短信。管理员工作台显示失败、重试次数、下次时间和告警状态；手动重试携带actor、前后状态及trace审计，Owner不能操作。

MR07：自动重试不需要操作者，但持久化事件、告警与管理员干预必须有系统或真人actor及trace。保存的失败原因用固定脱敏文案，不持久化供应商异常body。超过计量幂等窗口告警人工核对，恢复任务不能作为再次收费入口。

MR08：保持现有Stripe/PayPal/固定期限回归；通过隔离非BYPASSRLS数据库验证并发领取、异常持久化、审计回滚、重放、跨租户拒绝、失败告警去重/关闭和人工复核，再独立部署沙箱。线上按量金额、worker实际运行及真实Webhook证据分开记录。保留生产资金禁用状态。

## 数据与接口

复用bill_operation的租户RLS、kind/status、leaseToken/leaseUntil、attempts、nextAttemptAt、payload/result；迁移仅扩展kind约束为WEBHOOK/RECONCILE/ALERT。Webhook入队与审计原子提交；业务投影与billingEvent/audit仍在原渠道事务，操作完成标记在后续租户事务。进程在两者之间崩溃时，下一次以billingEvent去重收敛。

管理员GET `/admin/billing/recovery`读取独立任务列表与告警计数；POST `/admin/billing/recovery/:id/retry`重试原任务；POST `/admin/billing/recovery/flush`处理到期任务。恢复与告警页只显示当前授权组织的数据。队列保留已完成历史，首版不自动删除财务或审计记录，后续按业务留存政策归档。

Stripe依据：[Meter异步聚合](https://docs.stripe.com/api/billing/meter_event_summary)、[Test Clock订阅模拟](https://docs.stripe.com/billing/testing/test-clocks/simulate-subscriptions)。外部沙箱证据不得写成生产验收。


## 交付与验收 · 2026-10-21

- API编译与46/46单元测试通过；Web组织切换2/2和35路由构建通过。
- 新建迁移数据库，以非BYPASSRLS角色运行完整Nest HTTP，182/182通过。新增故障覆盖：签名无效不入队、同步故障先持久化再ACK、PII脱敏、退避、并发租约、8次上限、强制审计回滚、Owner/跨租户拒绝、旧worker fencing、业务投影提交后崩溃恢复、告警去重/关闭和误用通用重试入口拒绝。见 `postgres-http-acceptance.json`。
- 独立沙箱迁移202610210001_billing_recovery通过，镜像 `billing-platform-api:sandbox-recovery-v3`；Vercel `dpl_67qLuEHx5UnXrBTTU6AQGArKWioy`接管原沙箱域名。只读健康正常，Live仍关闭。
- 两个worker仅白名单组织 `cmvhxy1cb0005ndolqw6vuzeu` 启用，其他客户不自动投递历史用量。3次成功的真实项目列表请求生成3个持久事件，未调用手工flush；定时worker自动SUBMITTED，Stripe异步聚合恰好3次。
- Test Clock推进后实际测试发票 `in_1USwOJEQmZqkfz2ewkmYATwB` 已支付USD1.30=基础USD1+3×USD0.10；发票用量行quantity=3/amount=30分，真实回调刷新ACTIVE和已付账单，财务行MATCHED。整个流程没有主动对账修复或人工授予。见 [真实按量证据](../evidence/billing-platform/metering-sandbox-acceptance.json)。测试时钟账期与现实运行时间分开，非Live资金。
- 真实WEBHOOK任务已持久化并SUCCEEDED，自动RECONCILE任务SUCCEEDED，当前该测试组织0个未关闭告警。见 [线上恢复证据](../evidence/billing-platform/recovery-online-acceptance.json)。故障注入及并发恢复在隔离环境完成，未人为破坏线上支付凭据。
- 验收脚本查询聚合时修正过毫秒/秒换算；最终验证使用修正后的只读脚本挂载，未重发业务用量或重建订阅。应用计量时间戳不受该脚本查询错误影响。
- 镜像构建时服务器磁盘到92%。按授权仅清理旧Docker构建缓存及apt下载缓存，释放约853MB；未删除业务数据、上传、运行镜像或回滚版本。部署后仍92%/约4.8GB可用，建议扩容至少20GB。未将缓存清理说成已消除磁盘预警。

当前告警通知仅后台和结构化日志，邮件/短信未接入。真实Live收款、银行payout核对及生产大规模负载不在本次通过范围。

# Resend 多项目邮件适配 — 2026-10-24

所有计费通知携带 app=billandcharge / module=billing_email。普通认证通知携带 notification，不混入计费回执。既有Resend验签入口保留：查到本地计费邮件ID始终按原逻辑处理；仅明确属于collabspace/portfolio且无本地关联的回执忽略，未知或无标签早到回执仍503重试。

新增 /api/v1/billing/email/routed-webhook，使用独立MAIL_ROUTER_SECRET（至少32字符）验证 x-mail-event-id / x-mail-timestamp / x-mail-signature。签名HMAC-SHA256(timestamp.eventId.rawBody)，5分钟窗口。严格验证 app=billandcharge / module=billing_email，再由现有服务按provider receipt反查组织，沿用RLS、事务、事件唯一约束与状态优先级；不信任回调中的organization_id。

验证：API构建通过，单元54/54；独立PG5573/HTTP3454非特权数据库全流程211/211。首次退信断言失败源于借用了通知测试中已取消的任务，已改独立SUCCEEDED夹具，保留退信/告警断言；新增已知邮件标签不改变归属、其他项目无关回执忽略测试。没有真实支付调用。生产发布/真实邮件结果另记CollabSpace证据。

已上线sandbox-mail-router-v8（2026-10-24），保留v7及独立数据库/上传/环境备份，无数据库迁移或真实支付。公网外部过滤和内部验签检查通过；中央网关重放历史已确认投递的原事件ID，首次尝试即FORWARDED，下游共用事件ID幂等。

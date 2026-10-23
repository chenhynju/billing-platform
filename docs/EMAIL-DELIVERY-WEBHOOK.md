# 邮件投递回调

## 原因与实现

线上只读诊断已确认Resend返回401 `restricted_api_key`，说明当前API Key只有发送权限。实际126收件已由用户确认，不能将查询失败解释为发送失败。

新增`POST /api/v1/billing/email/webhook`。使用现有Resend SDK验证原始请求体及Svix签名、时间戳。`RESEND_WEBHOOK_SECRET`为空时503，签名无效时401。该值是Webhook Signing Secret，不是发信API Key。

验签后只按邮件渠道ID查询已有BILLING_EMAIL任务，组织由服务端反查，不使用回调中的组织或收件人。任务尚未关联时返回503，要求渠道重试，防止发送回执落库之前到达的事件丢失。

事件和状态变更在组织锁及事务内提交，使用现有BillingEvent按渠道/event ID去重。只保存邮件ID、状态、事件时间，不保存正文或收件人。邮件任务SUCCEEDED仍表示发送受理，另在result.deliveryState记录投递状态。迟到sent/delayed不能覆盖delivered；失败、退信、投诉优先保留并产生去重告警。投递失败不自动重发，避免重复或骚扰收件人。

## 渠道接入步骤

1. 在Resend控制台创建本项目独立Webhook，地址为`https://billing-api.purelamp.uk/api/v1/billing/email/webhook`。
2. 选择email.sent、email.delivered、email.delivery_delayed、email.bounced、email.complained、email.failed事件。
3. 将Signing Secret保存到本机私密配置文件，随后仅写入本项目服务器配置。不要在聊天、Git或证据中保存密钥。
4. 部署通过验收的镜像，保持Live和自动催收关闭。
5. 通过渠道测试或用户授权的新邮件验证签名请求、持久化状态及重复投递。旧邮件不会因为新增Webhook自动补发历史事件。

## 当前边界

2026-10-23：编译、52项API单测和208项隔离数据库/HTTP验收通过。首次隔离验收发现维护上下文无法读取bill_operation，已改为精确回执ID只读RLS策略并复验通过。新增迁移202610230001_email_receipt_lookup包含该策略和部分索引。

用户提供专用Signing Secret后，通过SSH加密传至新机root-only配置；发布sandbox-email-v7前已备份数据库和配置，保留v6镜像。公网健康通过、未签名回调401；发送一封经授权的126邮箱探针后，真实已验签Resend回调自动持久化为DELIVERED。证据见[线上验收](../evidence/billing-platform/email-webhook-online-20261023.json)。没有向线上伪造渠道回调。

既有发送密钥不扩大权限，GET邮件查询401不影响Webhook自动投递核验。真实退信和投诉情景未跑；其状态、告警及乱序规则已通过隔离验收。完整浏览器验收仍因控制通道超时未完成。

验签方式参考[Resend官方文档](https://resend.com/docs/webhooks/verify-webhooks-requests)。

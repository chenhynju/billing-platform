# Billing Platform implementation scope

This independent copy is a platform operator console. Historical TeamSpace docs and evidence describe the source product, not acceptance of this copy.

P→BR→D→AT contract (BP01–BP07):
- BP01: Platform staff create immutable, version-coded plan configurations; publish after validating Stripe recurring prices and metered price/meter. Tenant owners cannot administer the catalog. Existing subscriptions keep their plan/version.
- BP02: Stripe is the subscription/payment authority; Checkout redirects never grant rights. Signed webhooks and explicit reconciliation fetch current provider state, serialize organization updates, and atomically save projections and event receipts.
- BP03: Persist metered usage intent before dispatch. Same organization/key and payload is replayable; different payload conflicts. Acknowledged meter event means submitted, not invoiced or paid. Unknown dispatch after the provider dedupe window requires manual reconciliation, never blind resubmission.
- BP04: Staff create percentage promotion codes with redemption cap and expiration. Stripe enforces eligibility and redemption atomically at Checkout. Coupons are discounts, not payment or entitlement grants.
- BP05: Refund intents bind invoice, integer minor amount and reason; reserve available amount under organization lock. Same key retries same Stripe refund; concurrent over-refund fails. Pending/unknown never counts as succeeded. Refund does not automatically cancel subscription.
- BP06: Invoice/payment projections are fetched from Stripe; only successful provider refunds count refunded. Reconciliation is recoverable and audited; stale event payload cannot overwrite current state.
- BP07: Use synthetic isolated DB and Stripe fixtures; test normal, denied, duplicate, conflict, concurrency and recovery. Real provider/test payment and production are separate gates.

Platform catalog is global; audited writes carry a verified operator organization context. Customer financial records remain organization-scoped. Both platform-admin validation and organization membership are required for admin APIs. No claim is made about Codex's private billing implementation: the design separates operator catalog configuration from customer subscription consumption.

## Acceptance traceability

| User outcome | Rule/design | Code path | Evidence |
| --- | --- | --- | --- |
| BP01 / BR01 / D01 / AT01 | Operator catalog, editable draft, revision-checked publication, immutable published price | `/admin/billing/plans` create/PATCH/publish/archive | HTTP draft/save/publish/conflict/race assertions, browser save/edit/publish |
| BP02 / BR02 / D02 / AT02 | Provider is authoritative, redirect grants no rights | Stripe checkout/portal/webhook, organization lock | Signed duplicate/past_due/recovery HTTP assertions |
| BP03 / BR03 / D03 / AT03 | Persist usage, payload-bound dedupe, retry deadline | Usage operation reserve/dispatch | Unit and isolated usage tests |
| BP04 / BR04 / D04 / AT04 | Percent-off once, cap/expiry, provider redemption | Coupon/promotion create + reconciliation | Unit replay/conflict + browser create; real Stripe Test race/cap/expiry passed 2026-10-21, see ADVANCED-ACCEPTANCE-AND-RESTORE.md |
| BP05 / BR05 / D05 / AT05 | Refund reserve, cannot exceed paid balance, unknown recovery | Refund reserve/dispatch + remote metadata recovery | Concurrent DB refund, unknown retry, browser refund |
| BP06 / BR06 / D06 / AT06 | Current invoice/payment/refund projections | Stripe invoice/payment/charge sync | Signed HTTP refund projection + browser USD70→USD90 |
| BP07 / BR07 / D07 / AT07 | Verified staff/client scope, RLS, mandatory audit, explicit environment | PlatformAdminGuard + OrgContextGuard + DB policies | Owner/foreign HTTP denial, RLS read/write, rollback, browser denial |

Evidence and NOT_RUN boundaries: `evidence/billing-platform/DELIVERY.md`.

The original delivery is historical. Current deployment/provider/restore acceptance is recorded in `docs/ADVANCED-ACCEPTANCE-AND-RESTORE.md`; the latest fresh regression and remaining release gates are in `evidence/billing-platform/SELFTEST-20261021.md`. Live remains unverified and disabled.

BP08 / BR08 / D08 / AT08：保留 TeamSpace 多租户及 RuoYi-Vue 风格组织、角色、菜单、部门、岗位、数据范围管理。项目/任务/文件与实时连接遵守相同资源授权；READ 不可写，撤销后后续访问拒绝，跨组织访问拒绝。计费权限与租户 Owner 权限保持独立。


租户保留原工作台、工作区、项目协同、协作组授权、成员邀请及 RuoYi-Vue 风格系统管理导航。平台管理员登录默认进入计费后台；普通租户成员登录进入原工作台。权限由服务端规则决定，隐藏菜单只作交互呈现。

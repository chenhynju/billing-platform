# Billing Platform

生产启用步骤、代码工作与商户/银行办理分工见[生产启用备忘录](docs/PRODUCTION-READINESS-MEMO.md)。该文件每次修改须在末尾追加时间、版本和修改原因。

支付与订阅计费系统，面向平台后台开发、运营和财务人员。继承 TeamSpace 的 NestJS、Next.js、Prisma、组织权限与审计底座，独立仓库开发。

## 支付渠道配置与微信/支付宝

本轮本地新增后台“支付渠道配置”：内嵌分步帮助、参数加密保存、管理员密码复验、长按眼睛查看及复制。微信/支付宝同时提供 Stripe 钱包入口及商户直连接入；直连首版仅人民币固定期限一次付款。设计、部署步骤、验收与尚未完成项见 [支付渠道设计](docs/PAYMENT-CHANNELS-DESIGN.md)。本轮已[发布至线上沙箱](docs/RELEASE-CHANNELS-20261026.md)；[未完成与未验证项](docs/REMAINING-WORK-20261026.md)独立记录。直连退款、自动补偿和真实商户验收完成前禁止启用直连 Live。

## 产品边界

`/billing` 是平台运营台，只有数据库中有效的 `isPlatformAdmin` 用户可访问。组织 Owner 无权配置全局套餐。客户结账通过 Stripe 托管页面完成，支付返回页不会授予权益。

- **套餐配置**：新建不可变价格版本、配置席位/配额/权益、映射 Stripe Price/Meter、校验发布及归档。
- **客户订阅**：在已授权客户组织中创建结账链接，现有订阅使用 Stripe Portal 管理。
- **按量计费**：在有效账期中登记用量，持久化业务幂等键后发送 Meter Event；已提交计量不等于已出账或已支付。
- **优惠券**：首张账单百分比折扣、兑换次数和到期限制；Stripe 执行兑换约束，对账更新兑换结果。
- **退款**：整数分金额、账单归属、并发余额预留、原操作重试、退款状态与账单退款金额同步。
- **账单与对账**：原始体验签、事件去重、读取 Stripe 当前状态、事务更新订阅/权益/账单/审计；支持主动恢复。

详细规则、BP01–BP07 追溯及取舍见 [计费规格](docs/BILLING-PLATFORM.md)。[源项目说明](docs/TEAMSPACE-SOURCE.md)及历史 evidence 只用于溯源，不代表此工程的当前验收。

## 通用套餐与权益配置

[详细设计文档](docs/PLAN-CATALOG-DESIGN.md)定义了权益目录、四类权益、任意套餐档位、复制、矩阵与运行时配额。后台 `/billing` 的“权益目录”先定义服务，再在“套餐配置”勾选各档权益，最后用“权益矩阵”比较。发布后的套餐不可修改；复制为新版本后再调价或调整权益。

自定义权益需要业务端接入 `BenefitsService`；它不会自动生成导出、客服等业务功能。先校验 RBAC/资源权限，再在业务事务内调用 `assertInTransaction` 或 `consumeInTransaction`。配额按 UTC 自然月计数，不等同于 Stripe 收费。

## 订阅生命周期扩展

本轮状态盘点与缺口见 [当前状况](docs/BILLING-CURRENT-STATE.md)，实施规则见 [详细设计](docs/BILLING-LIFECYCLE-DESIGN.md)，最终验收与外部验证边界见 [交付记录](evidence/billing-platform/LIFECYCLE-DELIVERY.md)。新增多维计量投递、席位/试用、升降级费用预览及预约、催收状态和财务 CSV；保留原多租户及资源权限。

## 线上沙箱与生产启用

[线上部署及实测边界](evidence/billing-platform/ONLINE-SANDBOX-20261020.md) · [Stripe与PayPal生产启用手册](docs/PAYMENTS-PRODUCTION-RUNBOOK.md)。当前使用测试支付；DNS/HTTPS、Stripe托管Checkout和PayPal买家付款的真实公网回调及权益同步闭环均已通过。生产扣款仍保持关闭。

## 本地开发

Node.js 22；依赖由 `pnpm-lock.yaml` 固定。内部工作区包名暂沿用 `@teamspace/*`。

```powershell
pnpm install --frozen-lockfile
pnpm --filter @teamspace/api exec prisma generate
pnpm --filter @teamspace/api run build
pnpm --filter @teamspace/api run test
pnpm --filter @teamspace/api run test:billing
```

`test:billing` 启动独立 PostgreSQL（127.0.0.1:5559，`.billing-test/`）、非 BYPASSRLS 应用角色及 Nest HTTP 验收。Stripe 使用明确标记的合成替身，不产生外部付款。数据库、HTTP、供应商及生产验证结果分别记录于 `evidence/billing-platform/`。

需要保持合成验收环境供浏览器查看时：

```powershell
cd apps/api
node scripts/acceptance-billing.cjs --serve
# 另一个终端，在工程根目录
pnpm --filter @teamspace/web exec next dev -p 3025
```

复制 `apps/web/.env.example` 到 `.env.local`，配置 API 为 `http://localhost:3024/api/v1`。合成管理员 `operator@billing.test` / `BillingDemo2026!`，组织 Owner 拒绝用例 `owner@billing.test` / 同密码。仅用于隔离验收；不要在其他环境创建这些凭据。

实际应用使用独立 PostgreSQL/Redis 和 `apps/api/.env.example` 配置，先应用 schema/migrations，再启用 `scripts/enable-rls.ts`，应用连接必须是非 superuser / 非 BYPASSRLS 角色。不要运行源项目的生产部署脚本或复用源工程配置。

## Stripe 接入

配置独立测试账户的 `STRIPE_SECRET_KEY`、`STRIPE_WEBHOOK_SECRET`、`WEB_URL`。Webhook 为 `/api/v1/billing/stripe/webhook`；订阅、账单和退款事件应发送到该地址。新套餐的 Price/Meter 映射在后台配置，不由浏览器提交金额。历史 `STRIPE_PRICE_MAP` 只用于已有订阅兼容。

首版按量套餐支持月付、sum 聚合、每单位整数分定价；复杂阶梯价、税务、跨币种折算和分摊多笔支付退款需另行扩展。`aiCredits` 是产品权益配额，Meter Event 的 quantity 是上游业务已经核定的可计费单位，不自动推导 token 超额量。

退款与用量请求结果未知时保留同一操作；超过 23 小时不再盲目创建外部副作用，先对账或人工核对。退款成功不自动取消订阅。真实Test/Sandbox支付已有独立证据；Live支付、生产迁移与发布仍需独立验收。

## 保留的 RuoYi-Vue 风格多租户底座

组织与工作区、成员邀请、角色/菜单/部门/岗位、数据范围、审计及系统管理继续保留。协作组把组织功能权限与项目/任务/文件的 READ、WRITE、MANAGE 资源授权组合；组织边界仍由服务端校验和 PostgreSQL RLS 共同约束。计费是新增的核心业务模块，不替代这些底座能力。设计灵感来自中国开源项目 RuoYi-Vue。


Windows local build: set `NEXT_LOCAL_BUILD=true`, then run the Web `build` script for standard Next.js output. Docker/Linux default remains standalone. Current billing and preserved multi-tenant evidence: [delivery report](evidence/billing-platform/DELIVERY.md).

本次扩展自测与修复见 [套餐权益自测记录](evidence/billing-platform/SELFTEST-20261019.md)。


### 固定期限席位包（2026-10-20）

保留月/年自动续费订阅；新增一次付清、有限天数、到期结束的席位包，不提供永久买断。后台配置、付款校验、到期、退款和多租户验收按 [FT01–FT08设计](docs/FIXED-TERM-SEATS-DESIGN.md)执行；真实渠道与本地替身验收分别记录。


### 真实按量与回调恢复（2026-10-21）

[MR01–MR08设计与验收](docs/BILLING-RECOVERY-DESIGN.md)：已验签且映射组织的Webhook先持久化，再处理；自动退避、租约、失败告警、每15分钟补偿对账和管理员恢复工作台均已实现。沙箱计量及恢复worker仅对白名单测试组织启用，Live仍关闭。真实业务API产生3次用量，Stripe Meter聚合3次，测试账期实付USD1.30（基础USD1+用量USD0.30），真实回调及财务核对通过。异常路径用隔离数据库验证；告警为后台工作台与日志，不含邮件/短信。

### 高级订阅、优惠券与恢复演练（2026-10-21）

[新一轮自测与未完成项](evidence/billing-platform/SELFTEST-20261021.md)：API49、Web2、隔离数据库/HTTP182及线上只读20项通过，API/Web构建通过；本轮浏览器控制超时，页面交互未复验。商户目前仅Sandbox，Live未启用。

[详细报告与未验证边界](docs/ADVANCED-ACCEPTANCE-AND-RESTORE.md)：真实Stripe Test试用转付费、拒付后补缴升级、预约/取消/到期降级、优惠码并发限次/过期共17项通过，并修复Schedule参数兼容与未知创建恢复。在线快照恢复到无外网隔离PG/Redis/API，45张表摘要与上传文件一致，真实登录、下载和跨组织拒绝共15项恢复检查通过。Live及异地定时加密备份仍未完成。

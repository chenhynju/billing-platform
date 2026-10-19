# 套餐与权益配置交付记录

2026-10-19，当前工程 D:\appspace\billandcharge。由此前独立 billing-platform 工程复制，保留 Git 历史和 origin；未修改 TeamSpace 源目录。

设计：[PLAN-CATALOG-DESIGN.md](../../docs/PLAN-CATALOG-DESIGN.md)。实现支持权益目录、BOOLEAN/LIMIT/QUOTA/LEVEL、动态配置任意套餐档位、复制为新版本、权益矩阵、不可变发布快照、租户有效权益查询、事务内可信配额消费及 RLS。原多租户/RBAC/资源授权保留，原项目数量创建增加组织锁防并发越限。公共可购套餐不返回 Stripe 内部映射。

## 本次实际验证

- Prisma validate/generate：通过。
- API Nest build：通过。
- Web TypeScript 检查和完整 Next production build（35 routes）：通过；仅遗留 IM MessageBubble 的 img 优化建议。
- API 单元回归：35/35。
- Web 租户切换回归：2/2。
- 全 AppModule + 真实 PostgreSQL 5548 + 非 BYPASSRLS 应用角色 + Nest HTTP：79/79，通过全新库 migration deploy。明细为 [postgres-http-acceptance.json](postgres-http-acceptance.json)。包含旧51项计费/权限回归与新增28项权益、订阅、并发、幂等、回滚、RLS、月边界和版本测试。
- Stripe API 只替换边界为合成适配器，验签使用官方 SDK；没有外部资金或生产修改。
- 浏览器：登录本地合成管理员，新增 data_export 权益，复制套餐创建 PRO_CATALOG_DEMO，启用数据导出并保存，在矩阵确认原档位未包含而新档位开启；复制的 Stripe 映射为空。矩阵补充版本筛选与固定首列。

命令来自项目脚本：`pnpm --filter @teamspace/api exec prisma validate`、`prisma generate`、API `build/test/test:billing`、Web `exec tsc --noEmit`、`build/test`。Windows Web build 设置 `NEXT_LOCAL_BUILD=true`。

## 运行时接入边界

权益目录配置不会自动创建业务功能。业务模块需先校验 RBAC/资源权限，再在同一事务调用 `BenefitsService.assertInTransaction` / `consumeInTransaction`；`requestKey` 使用业务事件 ID，业务本身也须幂等。LIMIT 的 required 必须来自可信业务计数，涉及并发创建时应先锁组织再统计。QUOTA 使用组织行锁并按 UTC 自然月计数，订阅换档不重置当月用量；该账本不代表 Stripe 扣费。

真实 Stripe Test Checkout 付款/实际发票、真实退款、生产迁移/发布、大规模负载：NOT_RUN。客户专属权益覆盖、多产品/多币种价格、阶梯收费、加量包、存量自动迁移和完整客户端套餐页：不在本次范围。

合成预览：Web 3013、API 3012、Postgres 5548；使用 README 中的合成账号。原工程演示端口保持独立。

后续扩展自测发现3处问题并修复；当前结果为API 36/36、数据库/HTTP 89/89（已有数据连续两轮），详见 [自测记录](SELFTEST-20261019.md)。

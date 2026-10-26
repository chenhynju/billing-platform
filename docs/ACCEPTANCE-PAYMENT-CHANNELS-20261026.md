# 2026-10-26 支付渠道配置及国内钱包验收

本文记录本轮开发验收，随后已发布至线上沙箱；新增线上证据见 [发布记录](RELEASE-CHANNELS-20261026.md)。发布没有新建付款/退款或发送邮件，没有更换支付商户或切换Live；现有参数已原值加密导入保险库。

## 已运行

| 检查 | 结果 | 实际范围 |
|---|---|---|
| API TypeScript 编译 | PASS | `node node_modules/typescript/bin/tsc -p tsconfig.json --incremental false`，API 目录 |
| API 单测 | 66/66 PASS | `node --test tests/*.test.cjs`；新增保险库密文认证、微信 RSA/AEAD、支付宝 RSA2、真实请求格式和原始响应字节验签、Stripe 钱包参数 |
| 隔离验收 | 244/244 PASS | `node scripts/acceptance-billing.cjs`；全新迁移数据库、Nest HTTP、非 BYPASSRLS 角色；支付外部 I/O 为明确服务替身 |
| Web 测试 | 4/4 PASS | `node --test tests/*.test.cjs`；组织切换、迟到响应、失效组织 ID、无成员关系时清除旧权限 |
| Next.js 生产构建 | PASS | `NEXT_LOCAL_BUILD=true NEXT_BUILD_DIR=.next-payment-channels node node_modules/next/dist/bin/next build`；35路由；仅既有 MessageBubble 图片性能警告 |
| 真实浏览器页面 | PASS（局部） | localhost:3025 + 隔离 API；管理员登录、支付配置帮助、表单加密保存和版本1→2、松开眼睛按钮恢复 password、切换渠道清空密码、直连订单显示 |

新增测试：`apps/api/tests/payment-channels.test.cjs`、`apps/api/scripts/acceptance-channels.cjs`。完整244项结果在 `evidence/billing-platform/postgres-http-acceptance.json`。

## 关键拒绝和恢复

- 组织 Owner 不能访问商户配置；平台管理员也必须是当前客户组织成员。
- 配置列表不返回明文；无 vault 上下文的应用数据库读取被 RLS 拒绝。
- 密码错误不能查看参数，不能读取 JWT_SECRET 等非渠道字段；成功查看返回 no-store，并记录仅字段名的审计。
- 保存配置只存 AES-GCM 密文；旧 revision 提交冲突，配置通过实际运行时读取器生效。
- 人民币固定期限套餐可不配置 Stripe Price 而独立发布，不能使用永久买断。
- 支付宝同一幂等键并发下单只调用一次外部服务；金额不一致的权威查单结果不能入账。
- 微信验签、AES-GCM 解密及主动查询后的八个并发通知只产生一份订阅、账单及权益；修改原始请求字节拒绝。
- 支付宝八个重复签名通知只授予一次权益；外组织查单和直接 SQL 越权均拒绝。
- 下单超时保留 UNKNOWN；重试不再次提交，通过同一订单主动查询恢复。修改相同幂等键的参数拒绝。
- 未开放直连 Live 的双重开关时，不调用外部微信收款接口。
- 直连账单不能误用 Stripe 退款接口。

## 浏览器证据与限制

截图：`evidence/billing-platform/channels-20261026/paypal-help.png`（帮助及密码式表单）、`native-orders.png`（隔离微信订单页面）。测试中没有在截图内显示密钥。

复制按钮已观察到 Clipboard API 完成及界面成功反馈。浏览器工具对密码字段及剪贴板有脱敏，未据此宣称读取到了密钥原文或验证了复制字节一致性。长按按钮松开后已确认输入类型恢复 password；失焦、后台切换及极短按压的全部人工时序尚未逐项浏览器复验。

浏览器发现并修复旧组织 ID 留在 localStorage 导致新登录报“不是该组织成员”：现在先验证个人组织列表，必要时替换或清除旧 ID，再请求组织权限；新增回归测试覆盖。

## NOT_RUN / 未完成

- 微信 Native 真实商户付款；支付宝官方 Sandbox；Stripe 微信/支付宝钱包真实收银台付款。
- 本轮发布、保险库初始化及正式域名局部复验已在后续发布关闭；剩余未运行项见 [当前清单](REMAINING-WORK-20261026.md)。
- 直连退款、退款通知/查询、关单、自动待单补偿 worker、资金账单下载及银行到账核验。
- 真实多节点缓存失效、主密钥恢复及渠道证书轮换演练。
- 历史清单中的 PayPal 续费失败/欠款补缴、较大规模压测、跨进程/数据库故障、Pulse 公共监控和异地备份接入验收、Live 商户激活与真实资金结算。

本轮新增表采用不可变凭据版本和租户订单 RLS。已有线上沙箱的历史支付结果不能用来把本轮两个国内渠道标成真实通过。

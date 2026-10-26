# 四渠道配置沙箱发布记录

北京时间2026-10-26。功能代码归档提交 `0a8f3c8`，分支 `codex/plan-entitlements`，已推送至本项目GitHub仓库。部署后的Docker目录权限修正同步写入仓库 `apps/api/Dockerfile`；不改变业务逻辑。

## 已发布

- 前端：https://billing.purelamp.uk ，Vercel `dpl_CmbrMeGwWdsTjpHqLa1Lb6Rqetuy`，已确认READY及正式域名别名指向。
- 后端：https://billing-api.purelamp.uk/api/v1 ，43.130.127.57，镜像 `billing-platform-api:sandbox-channels-v9`，healthy及数据库/Redis ready通过。
- 基于现网较新镜像 `sandbox-mail-router-v8` 发布，保留其邮件投递路由修复；没有回退到历史v7。
- 新增迁移 `202610260001_payment_channels` 已应用，应用角色权限与RLS由迁移及既有策略约束。
- 初始化独立保险库主密钥，现有Stripe Test和PayPal Sandbox参数原值导入数据库加密版本1；未替换商户或轮换支付密钥。运行时参数来自保险库，原私密部署资料保留用于回滚。
- `ALLOW_LIVE_BILLING=false`、`ALLOW_NATIVE_LIVE_BILLING=false`。没有创建微信/支付宝真实商户配置，也没有自动打开Stripe钱包。

## 归档和备份

- 功能源码已Git提交并推送；本机忽略目录另有Git bundle。最终发布记录提交和发布标签记录在Git历史中。
- 服务器发布前资料：`/opt/billandcharge/backups/pre-channels-0a8f3c8/`，包含原私密环境配置、数据库快照、镜像标识与清单，目录0700、文件仅root可读。
- 发布前数据库快照4,284,604字节，SHA256 `e71bc31aced950652fc4e3fb2422e002e464a3653c88a72df43ad94afbd1842c`。pg_dump为一致性快照，未停止其他项目或恢复覆盖线上库。
- 主密钥本机存放于忽略的 `.test-runs/deploy/payment-vault.private.env`，Windows ACL仅当前用户与SYSTEM；服务器私密文件0600。密钥未进入Git、Vercel、日志或截图。此处文件路径不是密钥内容。
- 服务器发布前磁盘38%，可用36GB，无需清理或迁移其他项目。

## 发布中修复

首次v9启动因源码包解压目录权限过严，运行用户不能读取 `groups.module`。立即恢复v8，原服务ready恢复；保留新增表和备份。修正镜像内dist目录递归读取/执行权限，先用运行用户加载完整模块图，再切换v9。新版本healthy/ready通过。

回滚时恢复原环境配置并启动原v8镜像，保留新增表及凭据版本，不删除付款数据。没有实际运行生产数据库恢复覆盖；发布前备份不代表异地恢复演练。

## 线上验证

| 项目 | 结果 | 边界 |
|---|---|---|
| HTTPS API检查 | 15/15 PASS | 登录、配置元数据、加密导入、前后模式一致、原账务快照/新订单表可读、匿名配置及无签名回调拒绝 |
| 实际保险库供应商读取 | PASS | 使用数据库解密值读取Stripe Test既有客户、PayPal Sandbox OAuth及既有Plan；无新付款 |
| 正式域名浏览器 | 9/9局部PASS | 登录、四渠道帮助/表单、加密版本、密码默认隐藏、缺少复验密码时拒绝、直连无可选套餐时禁止付款 |
| 原功能回归 | 既有本地证据通过 | 66单测、244隔离验收、4 Web测试及构建；本次未重新执行真实收款/退款 |

证据：`evidence/billing-platform/channels-20261026/deployed-api.json`、`deployed-browser.json`、`deployed-runtime.json`、`online-configuration.png`。

## 未完成

完整列表：[REMAINING-WORK-20261026.md](REMAINING-WORK-20261026.md)。本轮上线是沙箱部署，国内渠道实际付款、直连退款/关单/补偿/资金账单、Live资格与银行到账仍未验证或未实现。

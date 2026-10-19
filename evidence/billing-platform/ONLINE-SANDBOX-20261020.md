# 线上沙箱部署与验收 · 2026-10-20

## 当前状态

前端已部署Vercel，后端/数据库/Redis已部署腾讯云独立目录。尚不能宣称双支付沙箱完整跑通：自定义域名DNS待保存、公网Webhook尚未证明送达、PayPal买家尚未批准订阅、邮件投递待具体收件方授权。

## 已通过

- 后端单元43/43；独立新建数据库迁移、不能绕过RLS角色和Nest HTTP验收128/128，数据库正常退出。
- 本地前端35路由构建；Vercel云端构建READY。保留原多租户、资源权限及管理员边界。
- 真实Docker镜像构建、独立Postgres/Redis/API、三条迁移、RLS和受控初始化；应用账号billing_app为NOSUPERUSER/NOBYPASSRLS。
- 部署后10项真实渠道建单检查：[结果](online-smoke.json)。Stripe Test Checkout、PayPal Sandbox授权链接均创建并可幂等复用；未付款PayPal没有生效订阅。
- Stripe真实Test API和部署HTTP完成10项：[结果](stripe-sandbox-acceptance.json)。模拟Visa首笔2900 USD cents支付、付费订阅同步、100 cents部分退款/重放、真实财务核对、Test Clock续费失败→本地PAST_DUE、补缴恢复→ACTIVE、取消→CANCELED。测试使用独立Clock客户，无真实资金。该证据含主动对账，不是托管Checkout点击完成或公网Webhook送达证明。
- 运行镜像标识`sha256:8dd108462be06f4db1b7aa0c5280184716cc6e804073a5b46c1f0680c3737554`。后端和原TeamSpace前后端健康，运行API仅回环3111；DB/Redis不暴露宿主机端口。磁盘当前83%、约9.9GB可用。

## 仍待完成

1. Cloudflare：billing-api的A记录170.106.161.82，billing的CNAME指向Vercel要求目标，初始DNS only。解析后验证Caddy/Vercel证书及浏览器登录、组织切换与PayPal工作台。
2. Stripe实际托管Checkout完成与真实事件投递；PayPal Sandbox Personal买家批准、PAYMENT.SALE.COMPLETED、官方验签、权益同步，以及重复事件不重复授权。
3. Resend发件身份已核实为PureLamp <contact@purelamp.uk>，已配置部署。发送含一次性验证链接的邮件到具体测试地址并读取该测试邮件尚待授权，不能宣称投递/链接验证通过。
4. 旧首次Vercel部署误含本地验收目录，已用仅Git可见文件的干净源重新发布。旧部署不再承接正式域名；其不可逆删除被自动审批拒绝，等待用户明确授权删除指定旧部署，禁止擅自清理。

## 操作入口

- 新前端默认域名：https://billing-platform-bx2hxelxr-purelamp.vercel.app
- 最终前端域名：https://billing.purelamp.uk
- 最终API：https://billing-api.purelamp.uk/api/v1
- 本机私密管理员凭据：`.test-runs/deploy/sandbox-access.env`；两种支付授权链接：`.test-runs/deploy/checkout-links.json`，均不提交Git。
- [两种支付手段生产启用手册](../../docs/PAYMENTS-PRODUCTION-RUNBOOK.md)：Live密钥/独立对象、Webhook、真实扣款开关、PayPal固定订阅范围、Resend、上线验收和回滚。

最新域名检查：服务器DNS查询无结果，Caddy ACME明确返回billing-api.purelamp.uk的NXDOMAIN。未绕过证书验证；正式域名浏览器与公网Webhook验收保持待完成。未认证管理员访问401，PayPal缺签名401，Stripe无效签名401。

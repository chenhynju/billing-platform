# 线上沙箱部署与验收 · 2026-10-20

## 当前状态

前端已部署Vercel，后端/数据库/Redis已部署腾讯云独立目录。DNS和两端HTTPS已通过，Stripe真实公网验签回调已通过，PayPal已由买家完成批准和USD29测试付款并通过真实回调同步。Stripe托管Checkout现已由用户完成，complete/paid、发票支付、真实回调及权益同步六项均通过。邮件已按授权发送，两个普通测试账号中已有一个完成真实验证链接。两种支付的沙箱固定订阅付款闭环均已通过，生产扣款仍关闭。

## 已通过

- 后端单元43/43；独立新建数据库迁移、不能绕过RLS角色和Nest HTTP验收128/128，数据库正常退出。
- 本地前端35路由构建；Vercel云端构建READY。保留原多租户、资源权限及管理员边界。
- 真实Docker镜像构建、独立Postgres/Redis/API、三条迁移、RLS和受控初始化；应用账号billing_app为NOSUPERUSER/NOBYPASSRLS。
- 部署后10项真实渠道建单检查：[结果](online-smoke.json)。Stripe Test Checkout、PayPal Sandbox授权链接均创建并可幂等复用；未付款PayPal没有生效订阅。
- Stripe真实Test API和部署HTTP完成10项：[结果](stripe-sandbox-acceptance.json)。模拟Visa首笔2900 USD cents支付、付费订阅同步、100 cents部分退款/重放、真实财务核对、Test Clock续费失败→本地PAST_DUE、补缴恢复→ACTIVE、取消→CANCELED。测试使用独立Clock客户，无真实资金。该证据含主动对账，不是托管Checkout点击完成或公网Webhook送达证明。
- 运行镜像标识`sha256:8dd108462be06f4db1b7aa0c5280184716cc6e804073a5b46c1f0680c3737554`。后端和原TeamSpace前后端健康，运行API仅回环3111；DB/Redis不暴露宿主机端口。磁盘当前83%、约9.9GB可用。

## 最新公网与双支付结果

- `https://billing.purelamp.uk/login`返回HTTPS200。API域名Let’s Encrypt证书签发成功，公网ready返回database/Redis up。Vercel域名检测misconfigured=false，verified=true；为前端补办证书后访问正常。
- 公网HTTPS重新执行10项建单/幂等/未付款不授权检查通过；CORS精确允许https://billing.purelamp.uk，预检204。
- Stripe Test真实事件通过公网端点验签并入库：[证据](public-webhook-acceptance.json)。此前Test Clock记录中的PENDING_DNS是当时快照，以本条最新证据为准。
- PayPal Sandbox：渠道ACTIVE，last_payment=29 USD，欠款0；本地ACTIVE，真实PAYMENT.SALE.COMPLETED与BILLING.SUBSCRIPTION.ACTIVATED均processed：[证据](paypal-sandbox-acceptance.json)。不是人工伪造Webhook或仅主动对账的结果。
- 用户明确授权后，旧部署dpl_BGiEe4Dkkzdcupvh4zNgG1f8C2gB已删除；当前干净发布保持接管域名。
- 用户明确提供两个收件地址后，通过公网注册接口发送验证邮件，两封均由Resend接受。读取Resend投递元数据返回401，因此不能声称邮件已送达/链接已验证；具体收件地址和临时账号凭据仅留在私密忽略目录。

## Stripe托管付款最终核验

[6项完整结果](stripe-hosted-checkout-acceptance.json)：Checkout complete/paid，发票USD2900 cents已支付，invoice.paid、customer.subscription.created、checkout.session.completed三个真实事件均processed。本地订阅ACTIVE，套餐SANDBOX_FIXED，5席位、100000 credits、20项目、10GB存储。核验未主动对账修复，状态由真实Webhook自动同步。

## 剩余验收边界

- 邮件：两个用户授权的普通测试账号中已有一个emailVerifiedAt，且均未获平台管理员权限；另一封仍待收件方确认。已验证账号证明实际发送、收件和验证链接的闭环，未验证账号不能认定投递成功。
- 线上浏览器组织切换、角色及资源授权的完整回归仍需留证；本轮公网HTTP和既有本地128项不能代替全部线上浏览器验收。
- PayPal当前只支持固定订阅，不宣称与Stripe高级按量、试用、差额、退款及财务工作台能力等同。生产密钥和真实收款尚未启用，按生产操作手册另行发布。

## 操作入口

- 新前端默认域名：https://billing-platform-bx2hxelxr-purelamp.vercel.app
- 最终前端域名：https://billing.purelamp.uk
- 最终API：https://billing-api.purelamp.uk/api/v1
- 本机私密管理员凭据：`.test-runs/deploy/sandbox-access.env`；两种支付授权链接：`.test-runs/deploy/checkout-links.json`，均不提交Git。
- [两种支付手段生产启用手册](../../docs/PAYMENTS-PRODUCTION-RUNBOOK.md)：Live密钥/独立对象、Webhook、真实扣款开关、PayPal固定订阅范围、Resend、上线验收和回滚。

最新域名检查：DNS解析和两端证书已通过，未绕过证书验证。未认证管理员访问401，PayPal缺签名401，Stripe无效签名401。

'use client';
const guides:Record<string,{title:string;steps:string[];links:[string,string][]}>={
  stripe:{title:'Stripe 配置指南',steps:[
    '登录 Stripe Dashboard，先创建或选择独立 Sandbox。不要混用 Test 和 Live 的客户、价格或密钥。',
    '进入 Developers → API keys，创建仅授予本项目所需权限的 Restricted key，填入 STRIPE_SECRET_KEY。托管 Checkout 不需要在网页公开 Secret Key。',
    '进入 Workbench → Webhooks → Create an event destination，选择 Your account 和 Snapshot 事件。API 版本与项目 Stripe SDK 对齐。填写下面的 Stripe 回调地址。',
    '订阅事件：customer.subscription.created/updated/deleted/trial_will_end；invoice.paid/payment_failed/updated/voided/marked_uncollectible；checkout.session.completed/async_payment_succeeded/async_payment_failed/expired；refund.created/updated/failed；charge.refunded。',
    '复制此端点的 Signing secret（whsec_...）到 STRIPE_WEBHOOK_SECRET。BILLING_CURRENCY 填 usd 或 cny 等三位币种。套餐 Price ID 在“套餐配置”填写。',
    '如果需要微信/支付宝经 Stripe 收款，进入 Settings → Payment methods 启用对应方式，并在 STRIPE_WALLET_METHODS 填 wechat_pay,alipay。只有账户地区、币种和业务均符合资格时才可使用。',
    '再次输入管理员密码并保存。创建固定期限测试付款，完成收银台操作，核对签名回调、账单和席位；只收到返回跳转不代表完成。Live 必须另建生产部署和激活商户。'
  ],links:[['API keys','https://docs.stripe.com/keys'],['Webhooks','https://docs.stripe.com/webhooks'],['微信支付','https://docs.stripe.com/payments/wechat-pay'],['支付宝','https://docs.stripe.com/payments/alipay/accept-a-payment?payment-ui=checkout']]},
  paypal:{title:'PayPal 配置指南',steps:[
    '登录 PayPal Developer Dashboard → Apps & Credentials，切换 Sandbox，创建本项目专用 REST App，关联 Sandbox Business 卖家账户。',
    '复制 Client ID 和 Secret，分别填写 PAYPAL_CLIENT_ID、PAYPAL_CLIENT_SECRET；PAYPAL_ENV 填 sandbox，PAYPAL_CURRENCY 填 USD。',
    '在同一个 App 的 Webhooks 中新增下面的 PayPal 回调地址。选择 BILLING.SUBSCRIPTION.CREATED/ACTIVATED/UPDATED/EXPIRED/CANCELLED/SUSPENDED/PAYMENT.FAILED 和 PAYMENT.SALE.COMPLETED/REFUNDED/REVERSED。',
    '把 Webhook ID 填入 PAYPAL_WEBHOOK_ID；它不是 Client ID，也不是一个 Webhook 签名密钥。服务端会调用 PayPal 官方接口验证通知。',
    '创建 Product 和对应月/年 Billing Plan，记录 P-... ID。在 PAYPAL_PLAN_MAP 填写 JSON，例如 {"PRO":{"monthly":"P-...","yearly":"P-..."}}；套餐 CODE、币种、金额和周期必须与本地一致。',
    '保存后，在“PayPal订阅”创建授权链接，使用 Sandbox Personal 买家完成批准。检查真实回调与权益。当前 PayPal 仅支持固定周期套餐，不支持按量、席位、固定期限一次付款或试用。',
    '上线时需 PayPal Business Live 权限及独立 Live App、Webhook 和 Plan；不要直接将已有 Sandbox 配置原地改成 Live。'
  ],links:[['创建应用','https://developer.paypal.com/api/get-started/'],['沙箱测试','https://developer.paypal.com/sandbox-testing/overview/'],['Webhook','https://developer.paypal.com/api/rest/webhooks/rest/']]},
  wechat:{title:'微信支付直连 · Native',steps:[
    '使用主体资料申请微信支付商户号，在商户平台签约 Native 支付；绑定获准的 AppID。此处是商户直连，结算不经过 Stripe。',
    '在商户平台 API 安全中设置32字节 APIv3 密钥、申请商户 API 证书；保存本地生成的商户私钥，不要上传给无关网站。',
    '填写 WECHAT_APP_ID、WECHAT_MCH_ID、WECHAT_API_V3_KEY、WECHAT_SERIAL_NO（商户证书序列号）、WECHAT_PRIVATE_KEY（PEM 全文）。',
    '从微信支付官方商户平台获取微信支付公钥及其公钥 ID，填 WECHAT_PLATFORM_PUBLIC_KEY、WECHAT_PLATFORM_KEY_ID。不要把商户自己的公钥当成微信支付公钥。',
    'WECHAT_ENABLED 填 true 后保存。请求中会自动带入每笔订单专属 HTTPS 回调地址；无需手工复制某个固定订单地址。',
    '在“直连支付”选择人民币固定期限套餐和席位，生成二维码让客户付款。服务端验签并查询微信订单，核对金额后授予有限期权益。未知结果需同步原订单，禁止换幂等键再次收款。',
    '当前不提供微信自动续费。微信 APIv3 Native 真实验收需要商户权限及独立真实扣款开关；本地模拟测试不等于微信真实付款已通过。'
  ],links:[['Native 下单','https://pay.wechatpay.cn/doc/v3/merchant/4012791877'],['支付通知','https://pay.wechatpay.cn/doc/v3/merchant/4013070368']]},
  alipay:{title:'支付宝直连 · 当面付',steps:[
    '登录支付宝开放平台，创建网页/移动应用并申请当面付产品；开发测试可先进入开放平台沙箱，使用独立 Sandbox AppID 和测试买卖家。',
    '生成 RSA2 应用密钥，向支付宝上传应用公钥。在本表填写应用私钥 ALIPAY_PRIVATE_KEY 和支付宝公钥 ALIPAY_PUBLIC_KEY（PEM 格式）；两者不是同一份公钥。',
    '填写 ALIPAY_APP_ID、ALIPAY_SELLER_ID（收款商户 PID）、ALIPAY_ENV=sandbox。Live 用独立生产部署与正式商户签约资料。',
    'ALIPAY_ENABLED 填 true 并保存。在“直连支付”选择人民币固定期限套餐和席位，生成当面付二维码。回调地址随订单创建自动传入。',
    '完成付款后核对订单状态、金额、商户和席位权益。服务端验签通知并调用 alipay.trade.query 查询，不使用网页跳转作为付款依据。',
    '当前不提供支付宝自动代扣；直连退款入口和渠道资金账单自动下载仍需后续验收，上线前须在对应渠道完成退款流程。'
  ],links:[['支付宝开放平台','https://open.alipay.com/'],['当面付接口','https://developer.alibaba.com/docs/api.htm?apiId=862&docType=4']]}
};
export function PaymentChannelHelp({provider}:{provider:string}){const g=guides[provider];return <details className="rounded-xl border border-blue-100 bg-blue-50 p-4" open><summary className="cursor-pointer font-semibold text-blue-900">{g.title} · 分步操作</summary><ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-6 text-slate-700">{g.steps.map(x=><li key={x}>{x}</li>)}</ol><div className="mt-3 flex flex-wrap gap-4">{g.links.map(([label,url])=><a key={url} href={url} target="_blank" rel="noopener noreferrer" className="text-sm text-blue-700 underline">{label}官方文档 ↗</a>)}</div></details>;}

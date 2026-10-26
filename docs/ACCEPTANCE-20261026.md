# 2026-10-26 页面、PayPal与恢复验收

## 结果和边界

- API 55项单测、Web 2项单测通过；隔离PostgreSQL/真实HTTP 211项通过。新增20个并发已处理签名事件重放检查：仅一条原操作、不新增渠道请求。原有超时、重试退避、租约失效、投影提交后崩溃恢复、RLS与审计回滚检查一并通过。
- Web最终修复后的生产构建通过，35路由；保留既有MessageBubble的img性能建议。使用独立NEXT_BUILD_DIR，未覆盖其他本地构建。
- 这些是限定数量的并发/故障回归，不代表大规模出账压测、长时间稳定性或真实进程崩溃演练已完成。

## 真实线上浏览器检查

浏览器控制本轮恢复。实际通过登录表单操作，未注入token、localStorage或绕过页面调用API。

| 路径 | 实际观察 | 边界 |
|---|---|---|
| 平台管理员登录、刷新、退出 | 登录进入billing；重载保留会话；退出后直接访问billing重定向login | 使用现有私密配置，密码不入证据 |
| 14个计费页签 | 可切换并渲染；PayPal配置等待实际加载后确认已配置 | 页签能打开不代表所有写操作都重跑 |
| 套餐草稿 | UI_ACCEPT_20261026新建、席位7→8编辑、缺渠道价格发布被拒绝，最后归档 | 合成草稿保留历史；未发布或改动已有客户价格 |
| 组织A→B→A | Stripe客户显示其订阅；PayPal客户显示其订阅且无Stripe客户记录；切回恢复正确 | 另有API/RLS隔离证据 |
| Stripe Portal | 页面创建真实Test Portal，打开看到USD29月付订阅与已付账单 | 只读检查，没有在Portal修改付款方式或取消Stripe订阅 |
| 退款表单 | 对已付2900分账单提交2901分，被拒绝 | 本轮没有新建合法退款；此前真实退款证据独立保留 |
| 收入核对 | 通过按钮下载CSV，页面报告1条记录 | 不证明银行到账 |
| PayPal取消结果 | 页面显示原测试订阅已取消 | 对应真实渠道事件证据见下 |

## 发现并修复的页面问题

1. “管理现有订阅”实际只支持Stripe Portal，却在PayPal客户可点击。改为明确的“管理现有Stripe订阅”，且仅当前组织有ACTIVE/PAST_DUE的stripe周期订阅时启用；新建入口同样标明Stripe。
2. Portal会话被提示成收银台、详情链接也写收银台。区分portalUrl与checkoutUrl，提示订阅管理不新建付款。
3. 恢复与告警组件重复渲染两次。保留一个面板，避免重复按钮与请求。
4. 切换页签仍残留前一操作错误/成功提示。切换时清空，避免误以为新页面操作失败。

本地隔离数据库+Next页面已验证Owner没有菜单且直接输入/billing仍被拒绝；平台管理员可见修复；固定期限客户Portal按钮禁用，购买模式显示一次付款90天不续费；恢复任务按钮数量为1。截图在[浏览器证据目录](../evidence/billing-platform/browser-20261026/)。

**发布完成：用户提供限时团队令牌后，前端修复已发布为dpl_89Ekoo7KpmaV5k7uyV5ZUuwR3Zb9，正式域名billing.purelamp.uk已指向新部署。真实浏览器6项复验全部通过：单恢复面板、PayPal的Stripe Portal禁用、客户数据隔离、Stripe周期订阅Portal可用、管理提示正确、切页清理旧提示。源代码为d04e21d；后端未更新，Live未启用。见[发布证据](../evidence/billing-platform/frontend-release-20261026.json)。**

## PayPal真实生命周期

使用已人工支付过的独立PayPal沙箱客户订阅I-UTPDWV6WJ394，先确认ACTIVE，再依次请求暂停、恢复、取消。每次请求后先观察到渠道已变化、本地尚未变化，随后真实公网验签回调将本地状态与权益同步。没有先调用reconcile把投影改好再冒充回调。

- SUSPENDED → 本地PAST_DUE，FREE权益。
- ACTIVATED → 本地ACTIVE，恢复SANDBOX_FIXED权益。
- CANCELLED → 本地CANCELED，FREE权益。

[真实事件证据](../evidence/billing-platform/paypal-lifecycle-20261026.json)保留渠道事件ID和处理结果。原测试订阅现已取消，不会继续测试续费；如需新的付款场景要重新创建并由买家批准。没有新建付款，没有启用Live。

PayPal真实续费失败/补缴尚未验证。新增单测覆盖SUSPENDED撤权、ACTIVE但存在欠费仍不可恢复、欠费清零才恢复；替身不能证明真实渠道失败。官方生命周期接口见[PayPal订阅参考](https://developer.paypal.com/api/subscriptions/v1)。

## 发布注意事项

使用部署API上传受控源码时，需要显式携带monorepo根目录及允许构建使用根目录外文件的设置，并提供gitMetadata.rootDirectory=apps/web。发布初期曾发生安装锁文件/根目录识别失败，失败部署没有接管域名；修正后锁文件、pnpm和Next版本均被正确识别。上传范围仅前端源码、根构建清单与锁文件，未包含私密配置或测试数据库。

## 可复现命令

API目录：`node --test tests/*.test.cjs`、`node scripts/acceptance-billing.cjs`。

Web目录：`node --test tests/*.test.cjs`；设置NEXT_LOCAL_BUILD=true、NEXT_BUILD_DIR为独立验收目录后执行`node node_modules/next/dist/bin/next build`。

本轮实际Node为v22.20.0。`acceptance-billing.cjs --serve`仅用于本地合成浏览器验收，端口API3024、Web3025；无真实渠道密钥。结束后关闭本轮测试进程与合成数据库。PayPal脚本只允许Sandbox，私密phase状态保存在服务器/config，不入Git；不得不经检查改为Live运行。

## 待完成

- 本轮前端发布和对应线上修复复验已完成；以下仍是独立后续范围。
- 更大计量规模、批量出账、长时间稳定性与真实服务/数据库故障演练。
- PayPal真实续费拒付与补缴、完整年付等专项渠道场景。
- Live、银行结算、Pulse接入仍按生产备忘录执行。

# 通用套餐与权益配置详细设计

状态：开发规格，2026-10-19。产品为平台运营后台；沿用 TeamSpace 多租户、RuoYi-Vue 风格 RBAC、资源授权。本文不推测 Codex 私有实现。

## 1. 目标与边界

运营人员无需改代码即可定义权益、创建任意档位、复制已有套餐、逐档配置、预览比较并发布。档位数量由数据决定，不固定免费/专业/企业三档。订阅始终绑定具体 Plan ID；已发布版本不可编辑，归档只停止新购，不撤销老客户权益。

本次完成权益目录、四类权益、套餐编辑器、复制、矩阵、严格校验、有效权益查询与可信服务端额度扣减能力。沿用现有月/年价格、Stripe 发布校验和签名事件同步。多产品、多币种价格表、阶梯定价、按权益自动购买加量包、客户专属覆盖、存量迁移审批与客户展示页为后续扩展，不伪装为已实现功能。配置自定义权益不会自动生成业务服务，接入方必须在相应业务动作调用权益判断/扣减，并先完成 RBAC/资源校验。

## 2. 管理流程

1. 权益目录：输入稳定 key、客户可读名称、单位、类型；服务等级维护可选值。保存后 key/类型/单位/等级选项不可修改，改语义应创建新 key，避免旧套餐解释变化。
2. 新建套餐或复制：输入唯一版本编码和名称，设置月/年金额、币种、已有资源上限及 Stripe Price 映射。复制不继承 Price ID，避免复用价格版本。
3. 权益表单：开关用选择器，上限/配额用非负整数或明确“不限”，服务等级从目录选择。周期配额首版仅支持 UTC 自然月；0 表示无额度，null 表示不限，缺失表示未授权。
4. 保存草稿：服务端读取目录，拒绝未知 key、类型错误、非整数、无效服务等级、非法周期、多余字段与超大 payload。保存配置同时保存定义快照。
5. 矩阵预览：每列一个套餐版本，每行一个权益；缺失显示“未包含”，0 与不限明确区分，展示草稿/发布/归档状态。可勾选待比较版本，默认隐藏归档版本；横向滚动时固定权益名称列。
6. 发布：复验配置与 Stripe 价格，使用 revision 条件更新防止校验期间草稿被改变。发布不为任意客户授予权益。
7. 客户支付后：Stripe 签名事件同步有效订阅与 Entitlement.planId；运行时通过该不可变套餐读取自定义配置。跳转回调不授予权益。

## 3. 数据结构

### FeatureDefinition（全局目录）

key（唯一，小写 snake_case，2–60 字符）、name、kind（BOOLEAN/LIMIT/QUOTA/LEVEL）、unit、options（LEVEL 的唯一字符串数组）、createdAt。仅平台管理员可写，操作审计与写入同事务提交。目录本身不含租户消费数据。

### Plan.benefits（JSON，默认 {}）

映射 key → `{ definition: { key,name,kind,unit,options }, value: boolean|number|null|string, period?: 'MONTH' }`。API 输入仅接受 `{value,period?}`，定义快照由服务端生成。发布后整个 Plan 不可变。已有 seatsIncluded/aiCredits/maxProjects/storageGb/features 保留，继续由原资源业务执行限制；目录禁止与这些内置名称重复。

### BenefitUsage（租户计量账本）

organizationId、key、periodStart、requestKey、quantity、createdAt，唯一 `(organizationId,requestKey)`。请求键绑定权益与数量，复用不同 payload 返回 409。消费在组织行锁下检查有效订阅、累计当月消费并写入；并发不得超额。RLS 强制 organization_id。该账本为产品访问配额，独立于 Stripe 计费账本；不能把扣减直接解释为扣款或支付。

## 4. 权限与运行时

管理接口继续使用 PlatformAdminGuard + OrgContextGuard，审计 actor/组织/trace/前后差异。租户只读接口 `/billing/benefits` 使用已验证组织上下文，不接收客户端 organizationId，不返回 Stripe 内部标识。

有效权益来源：Entitlement.planId 关联具体套餐；付费套餐要求存在匹配 planId 且 ACTIVE（含 Stripe trialing 映射）、未过期的订阅。免费基础套餐只认 FREE。过期/逾期/取消立即拒绝自定义付费权益，不依赖前端隐藏按钮。读有效权益不代表获得资源访问权。业务方必须先完成成员、操作及资源权限检查。

服务端消费入口不暴露给浏览器，避免用户通过自报用量篡改账本。调用方应使用服务端业务事件 ID 作 requestKey，并在业务事务内调用消费方法，以保证业务结果与扣减原子性；失败全部回滚。限额按组织共享；换档当月消费延续、不重置。MONTH 按 UTC 自然月，和 Stripe 订阅账期分开标明。

QUOTA 本版的超额策略统一为拒绝请求（409），不自动调用 Stripe。LIMIT 检查的 required 应是业务侧计算的操作后总量，涉及创建竞争时先锁组织再统计。BOOLEAN 只接受 true；LEVEL 为精确匹配，不隐式推断“专属”比“邮件”高一级。

业务模块接入顺序：认证 → 当前组织成员校验 → 操作权限与资源授权 → 开启 withOrg 事务 → 如需资源总量校验先锁组织 → 检查权益/消费额度 → 创建业务结果及业务审计 → 提交。配额服务返回已有 requestKey 只表示该次消费已记账，业务方仍需按业务 ID 返回原结果，不能重做副作用。

## 5. API 合约

| API | 用途 | 权限 |
|---|---|---|
| GET /admin/billing/benefit-definitions | 目录 | 平台管理员 + 组织成员 |
| POST /admin/billing/benefit-definitions | 新权益定义 | 同上，强制审计 |
| POST/PATCH /admin/billing/plans[/id] | 保存套餐及 benefits | 同上，仅草稿 |
| GET /admin/billing/plans | 矩阵数据，含定义快照 | 同上 |
| POST /admin/billing/plans/:id/publish | 价格及版本校验发布 | 同上 |
| GET /billing/benefits | 当前组织有效权益及用量 | 已验证组织成员 |

复制在 UI 复用新建接口：清除 id/版本编码及 Stripe 映射，复制权益值；服务端重新校验目录并记录新建审计。公共可购套餐接口只返回客户展示字段，避免泄漏 Stripe 内部配置。

## 6. 错误与恢复

400：未知权益/类型/单位/周期等配置错误；403：无平台权限或权益未授权；409：重复编码、非草稿编辑、版本竞争、请求键冲突或额度不足。审计失败回滚。目录不可删除避免悬空引用。草稿编辑使用已有版本发布屏障；发布后调价必须复制出新版本。上线前先迁移再部署，新增列默认空配置使历史套餐兼容。

## 7. 验收（本次需记录实际结果）

AT-C01：Owner 不能写目录，跨租户不能读/写用量；平台管理员可以新增四类权益。
AT-C02：任意档位创建、复制及编辑；错误 key/value/period/等级被拒绝；0、false、null 正确保留。
AT-C03：发布版本不可修改；复制不复用 Stripe 映射；旧订阅仍读取旧版本。
AT-C04：矩阵和表单展示相同配置；刷新可恢复；失败保留输入并显示错误。
AT-C05：有效、过期、逾期、不同 planId 状态正确；组织权限仍独立生效。
AT-C06：额度并发不超额、同键重放不重复扣减、异 payload 冲突、业务事务回滚无消费；UTC 月边界及换档延续。
AT-C07：全量 API 回归、前端类型/构建通过。实际 Stripe 付款与生产发布单列 NOT_RUN。

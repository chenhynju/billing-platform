# 高级订阅、优惠券与备份恢复验收

2026-10-21。仅Stripe Test、独立测试组织与隔离恢复容器，不启用Live、不覆盖已有数据库。

## 验收契约

- AS01：配置席位套餐，真实Test Clock试用trialing时授予正确权益；到期按2席位收费并同步实际已付发票。Checkout试用资格/每组织一次规则已有隔离测试，本轮提供渠道生命周期补充证据。
- AS02：通过平台费用预览和确认接口，使用拒付测试卡制造真实pending update；差额未付时保留原套餐/席位。更换测试Visa并支付后，目标档位与3席位生效，支付金额匹配预览。
- AS03：真实Schedule预约降级，不提前撤销当前3席位；释放预约可恢复本地预留状态，再预约并推进时钟，按2席位真实出账并同步目标档位。
- CP01：平台创建25%/once优惠码，真实双客户并发兑换max_redemptions=1，必须仅一笔成功；已付首票75分，下一票预览100分。不得将网络失败当成优惠码次数拒绝。
- CP02：真实优惠码兑换次数同步回本地；实际到期的优惠码不能创建付费订阅。
- DR01：通过授权API创建并下载合成上传文件。使用pg_export_snapshot保持在线一致性快照，将相同快照的数据库转储与表行数/摘要一起保存；备份目录0600/0700，不导出用户数据库到本机或Git。
- DR02：恢复到全新、无网络、无公网端口、限内存的PostgreSQL容器。核对关键计费/组织/权限表及文件校验和，尤其真实上传样本。不得把备份文件生成当作恢复成功。
- DR03：恢复后保持RLS规则及非BYPASSRLS权限验证，停止独立演练容器，保留私密备份与审查证据；已有API、数据库、上传卷及其他项目不停止、不覆盖。

脚本按阶段持久化测试对象ID，使用同一幂等键恢复；未知创建超过23小时进入人工复核。证据需分清直接Test API、应用业务接口、真实渠道事件、自动补偿与隔离故障测试。报告不得在步骤不全时写passed。

服务器当前92%/约4.8GB可用，限制本轮为少量测试数据与已缓存镜像，不进行额外大镜像构建。异地加密备份、长期定时策略和真正Live交易不由此次本机恢复演练自动证明。

## 2026-10-21 实测结果

三项已完成本轮沙箱验收。渠道证据见 [17项真实Test检查](../evidence/billing-platform/advanced-sandbox-acceptance.json)，恢复证据见 [15项恢复检查](../evidence/billing-platform/backup-restore-acceptance.json)。

| 契约 | 实际结果 |
|---|---|
| AS01 | Test Clock试用2席位有效；到期实际支付USD2.00，真实回调同步发票和active权益 |
| AS02 | 平台预览差额USD7.00；拒付形成pending update并保留原2席位；补缴USD7.00后高档套餐3席位生效 |
| AS03 | 预约期间保持3席位；释放Schedule后本地意图CANCELED；重新预约并推进时钟，到期低档2席位，实际支付USD2.00 |
| CP01 | 后台创建25%/once优惠码；两客户并发提交，严格一成功一次数拒绝；首票USD0.75、下一票预览USD1.00 |
| CP02 | 本地兑换次数同步为1；真实等待到期后Stripe拒绝创建订阅，客户没有付费权益 |
| DR01 | API上传/下载合成文件校验通过；在线一致性快照转储，原API未停机 |
| DR02 | 从归档重新解包恢复45张表，逐表行数/全行摘要一致；12张发票、18条订阅、134条操作记录包含在快照；全部上传文件SHA-256一致 |
| DR03 | 恢复RLS标志和策略数量；非superuser/non-BYPASSRLS角色无组织读取财务为0、带组织只能读本组织；隔离API真实登录下载成功，外组织文件访问拒绝；容器已停止移除，原服务ready |

试用、续费和优惠兑换通过官方Stripe Test API及Test Clock构造，费用预览/升级/预约通过线上平台业务接口操作，发票和权益由真实渠道事件驱动同步。本轮未新增浏览器结账操作；之前人工Checkout付款证据仍独立保留。优惠码下一期金额为真实发票预览，并未再次扣款。PayPal高级订阅/优惠券能力不在本轮范围。

### 发现并修复的缺陷

真实Schedule创建返回`You cannot set metadata if from_subscription is set`。依据[Stripe创建接口](https://docs.stripe.com/api/subscription_schedules/create)与[更新接口](https://docs.stripe.com/api/subscription_schedules/update)，改为先迁移订阅，再单独写入归属metadata及两阶段配置，目标阶段明确持续一个月/年后release。Schedule ID先受租约保护持久化；丢失创建响应时使用原版本化幂等键取回原结果，拒绝接管其他操作的Schedule。

本地API编译、46项原单测、3项新增Schedule回归和182项隔离PostgreSQL/HTTP验收通过。新增回归覆盖不兼容参数、创建响应丢失恢复、外部Schedule防覆盖。线上仅更新API，未改前端、数据库schema或其他项目。由于磁盘紧张，使用现有镜像上15KB编译文件的不可变补丁层；镜像与摘要见 [部署记录](../evidence/billing-platform/advanced-deployment.json)。

### 恢复演练与运行方式

服务器执行`python3 /opt/billandcharge/billing-restore-drill.py`。脚本固定只读取billing-platform源容器，要求至少1GiB空闲磁盘与1GiB可用内存。PG/Redis/API仅共享无外网的隔离网络命名空间，没有公网端口；关闭支付、计量及恢复worker，使用合成JWT和独立数据库角色，不注入支付或邮件密钥。

快照于北京时间2026-10-21 22:12:57开始，22:13:29完成，共约32秒（含备份、验证和容器清理，不是承诺的生产RTO）。私密备份位于服务器`/opt/billandcharge/backups/restore-drill-20261021T141257Z/`，目录0700、归档0600；归档70769字节及SHA-256记录在证据中。原始备份、数据库摘要和登录凭据留在服务器，不进入Git。

真实渠道脚本按setup、trial-advance/trial-verify、upgrade-pending/upgrade-pay/upgrade-verify、schedule/schedule-cancel/cancel-verify/schedule-again/downgrade-advance/downgrade-verify、coupon-race/coupon-verify/coupon-expiry、canary、report分阶段执行；私有状态挂载到`/config`，使用独立Test组织和私密管理员配置，禁止直接套用生产数据库。报告要求17个命名检查全通过，不以检查数量代替完整性。

## 仍然独立的上线门槛

- Stripe Live、PayPal Live、真实资金及银行打款核验尚未执行。
- 异地加密备份、自动定时/保留周期、备份失败告警、跨机器灾难恢复及RPO/RTO目标尚未实施。本轮只证明当前沙箱同机独立恢复有效。
- 邮件/短信运维告警、真实续费失败后的完整催收时间线、更多年付/税务/跨币种复杂场景仍需专项验证。
- 实测磁盘仍92%/约4.7GB空闲，建议扩容至少20GB；本轮没有删除业务卷、回滚镜像或其他项目数据。

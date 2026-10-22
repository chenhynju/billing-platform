# 2026-10-23 后端迁移状态

已获用户明确授权最终停写同步、TLS入口切换和仅启用新机worker，以及本项目凭据加密迁移。未转移其他项目配置。

- 权威应用、数据库、Redis、上传卷现位于43.130.127.57，镜像sandbox-exceptions-v6；磁盘28%，约41GB空闲。
- 旧机170.106.161.82的billing-platform-api-1已停止。旧数据库和上传卷、快照、镜像保留，未删除其他项目资源。
- 最终停写快照45张表的全行摘要与新库一致，转储SHA-256为`b5b29d8d01e051b0627080f72a6d3eefac3f27bb254cb43304b13a282787ec77`。
- 新机实际登录、账单读取、非BYPASSRLS隔离、原始文件SHA-256及外组织下载拒绝六项复验通过。
- 新机可信HTTPS证书通过旧机转发HTTP-01挑战签发。旧入口通过TLS转发43.130.127.57，并明确上游Host及tls_server_name为billing-api.purelamp.uk；不跳过证书验证。公网ready返回数据库/Redis均up。
- 新机BILLING_WORKER_ENABLED与BILLING_RECOVERY_WORKER_ENABLED为true，保留原组织白名单；BILLING_EMAIL_ENABLED与ALLOW_LIVE_BILLING为false。旧API不运行，避免双活。
- 用户确认更新DNS后，经1.1.1.1查询，billing-api的A记录已为43.130.127.57（TTL 300秒）；公网HTTPS ready返回数据库与Redis均up。前端billing的CNAME不变。新DNS客户端直达新机；旧机TLS转发暂留，承接缓存旧DNS的客户端。

新机`/opt/billandcharge/MIGRATION_LIVE`标记已写入。禁止再次运行stage-new-billing.py清空权威库。相关私密配置与转储保留在服务器，不入Git。

回滚不能直接重启旧库对外写入：新机已成为权威并可能产生新事件，先暂停新机写入，导出新机最新一致性数据并校验恢复旧机，再恢复旧入口。旧机停写前快照仅作为历史恢复点，不能覆盖新付款/事件。

邮件验收：用户已在Resend控制台确认付款失败和恢复两封邮件均Delivered；这是用户控制台确认。当前密钥查询投递返回401，API侧仅有受理回执，不冒充机器验证投递完成。自动邮件本轮验证后保持关闭。

本轮代码已有49项单元测试和200项隔离数据库/HTTP通过。真实异常支付19项机器检查通过，投递事件查询两项因401未通过自动验证，用户已补充控制台Delivered确认。银行到账、Live及异地自动备份仍是独立门槛。旧机共享磁盘仍需后续容量治理，本轮不删除回滚数据或其他项目资源。

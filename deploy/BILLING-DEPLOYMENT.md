# Vercel前端 + 腾讯云后端部署方案

状态更新（2026-10-20）：独立Vercel前端与腾讯云API/数据库/Redis已部署。域名DNS、公网Webhook与PayPal买家批准仍待验收；详见当前上线记录。下文保留部署操作方法。

## 环境核实与磁盘

用户提供的 `D:\appspace\server_config.txt` 确认弗吉尼亚腾讯云服务器；凭据不复制进仓库。通过本机已有SSH密钥完成只读检查，运行TeamSpace等现有产品。南京服务器不修改。

根盘59GB，清理前使用85%、可用9.1GB。Docker构建缓存约15.08GB，APT缓存约113MB。按用户要求，仅清理24小时前未使用的构建缓存并保留6GB缓存，及APT下载缓存；构建缓存释放5.255MB，清理后使用84%、可用9.2GB。没有删除业务镜像、容器、卷、数据库、上传或备份。日志总量不足100MB，本次未清理。

实际部署前重新检查 `df -h /`、可用内存和容器占用；超过90%磁盘或无法为构建预留至少4GB时报告用户扩容，不扩大删除范围。优先CI构建镜像再拉取，避免服务器重复安装大型依赖。

## 腾讯云隔离部署

1. 新目录 `/opt/billandcharge`，只使用本仓库已验收提交；不覆盖 `/opt/teamspace` 和现有Nginx根路由。
2. 独立Compose项目 `billing-platform`，数据库与上传卷带独立前缀，Redis独立。API只监听回环3111，Postgres/Redis不发布宿主机端口。配置见 `billing-compose.yml`。
3. 本机/服务器安全位置创建 `billing.env`，用独立数据库密码/JWT密钥及Stripe Test配置。不要把server_config里的服务器登录密码当应用或数据库密码。`billing.env.example`仅为占位模板。
4. 构建/拉取镜像后先只启动数据库与Redis。用管理员连接创建 billing_app LOGIN NOSUPERUSER NOBYPASSRLS 角色（独立密码），授权公共schema及迁移后表/序列；应用不能连接postgres管理员。
5. 管理员连接执行 `prisma migrate deploy`，再执行 `scripts/enable-rls.ts`。应用镜像包含prisma和scripts。创建基础FREE套餐及RBAC模板须用受控初始化脚本；不在生产执行含固定测试账号的验收脚本或历史demo seed。
6. API启动后核验 `/api/v1/health/ready`、实际DB角色、组织隔离、最后Owner、上传目录写权限和审计事务。平台管理员须关联用户明确指定的身份，不能开放注册即授予平台权限。
7. Nginx新增独立站点 `billing-api.purelamp.uk` → `127.0.0.1:3111`。DNS/证书/Cloudflare代理设置在明确域名权限后执行；保留现有站点与镜像。

初始限制：`ALLOW_LIVE_BILLING=false`、`BILLING_WORKER_ENABLED=false`。先完成Stripe Test账户与Meter/Price映射、迁移和合成/真实测试，再显式启用自动投递。站内通知可用，未配置邮件适配器时不发送真实催收邮件。

## Vercel

使用独立Vercel项目，Root Directory=`apps/web`、Next.js、Node22、锁定pnpm版本；安装在工作区根目录执行，构建使用Web现有build脚本。

环境：`NEXT_PUBLIC_API_URL=https://billing-api.purelamp.uk/api/v1`、`NEXT_LOCAL_BUILD=true`，不配置本地 `NEXT_BUILD_DIR`。前端不存Stripe secret/JWT私钥/数据库URL。先生成预览部署并验收，再提升生产alias。

推荐前端自定义域名 `billing.purelamp.uk`，与API同站点且相互独立子域名。若使用vercel.app跨站域名，须专门验收刷新cookie的SameSite/Secure行为，不能仅以首次登录成功判定会话可用。后端CORS精确允许最终WEB_URL，禁止凭据请求配合通配域名。

本次Vercel CLI已安装，但whoami请求出现worker超时，未确认登录身份或绑定新项目；不能声称已上线。Cloudflare未更改DNS。

## 外部验收与回滚

独立Stripe Test Checkout、真实签名Webhook、Test Clock试用结束/续费失败/补缴、升级差额/到期降级、多维Meter出账、退款及收入CSV需逐项留证。不能复用旧TeamSpace测试截图。

发布前备份本项目DB/上传卷，记录提交/镜像digest和配置版本。迁移为新增字段；回滚旧镜像时保留新schema及增量业务数据，不覆盖恢复老数据库。新站点出问题只切回本项目镜像，不动其他产品。

## 本轮实际结果

- Vercel工作区purelamp、独立项目billing-platform，干净源发布`dpl_CSQ8iQJieU1RLy5puGpzqsShpYrt`已READY；默认地址`https://billing-platform-bx2hxelxr-purelamp.vercel.app`。正式域名alias为billing.purelamp.uk，DNS尚待保存/验证。
- 腾讯云`/opt/billandcharge`，Compose项目billing-platform，API仅回环3111；独立数据库/Redis/上传卷。镜像`sandbox-v1`已真实构建，OpenSSL在构建和运行阶段一致。三条迁移、RLS、无固定密码的基础初始化已完成；应用角色billing_app的superuser/bypassrls均false。
- 当前支付使用现有账户的Test/Sandbox服务端凭据，新建独立Billing Platform Product/Price/Plan/Webhook，不改旧TeamSpace回调。生产必须另建凭据/资源与数据库。
- Caddy新增独立billing-platform.caddy，使用root部署会话平滑reload；未更改其他站点文件权限。原systemctl reload因既有shop配置读取权限失败，已通过root CLI加载完整配置解决，原TeamSpace前后端仍200。
- 当前磁盘实测83%、9.9GB可用；该变化为当时实测，不归因于本轮清理。未为本项目删除其他产品数据/镜像/卷。
- API健康、真实双渠道建单/幂等、真实Stripe Test付款/退款/Test Clock失败补缴取消已验证。公网DNS与完整托管页付款回调不应视作已通过。

本机管理员凭据在忽略目录`.test-runs/deploy/sandbox-access.env`；服务端权限0600。不要提交或粘贴到问题单。支付链接在同目录checkout-links.json，含测试会话能力，仅交给本轮验收人员。

[生产双支付操作手册](../docs/PAYMENTS-PRODUCTION-RUNBOOK.md)。

## DNS及支付闭环更新

用户保存DNS后，Caddy通过有效证书校验签发API证书；Vercel检测CNAME正确，补办前端证书后登录页HTTPS200。公网API ready正常，正式前端Origin预检204。Stripe真实公网事件验签入库；PayPal Sandbox已批准且付款USD29，本地ACTIVE及两个真实已处理回调已核实。旧首次Vercel部署已按用户明确授权删除。用户授权的两封注册邮件已被Resend接受，投递与点击尚待确认；Stripe原托管Checkout仍open/unpaid。

最终付款核验：Stripe托管Checkout已complete/paid，USD29发票、三个真实已处理回调、本地ACTIVE与套餐配额均通过，无需主动对账修复；与此前PayPal付款核验一起完成双渠道沙箱固定订阅付款闭环。两个已授权邮件账号中一人完成验证链接，均为普通用户。详见stripe-hosted-checkout-acceptance.json及线上验收记录。生产扣款开关保持false。

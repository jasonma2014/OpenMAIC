# 知序测试站发布与回滚

对应 [U12 部署、恢复与运维交付](../../docs/university-platform-roadmap.md)。适用于腾讯云轻量、CVM 和阿里云 ECS 上的 Ubuntu、systemd、Nginx 与独立 PostgreSQL。当前自动发布目标仅为腾讯云新加坡测试站。

## 学校账号直接登录

适用范围为封闭教师测试站。只发放预建账号。依赖 SaaS 模式、登录后才返回 200 的 /api/saas/session、脱敏的 /api/server-providers、Nginx auth_request 模块。不要在个人部署或公开注册站直接套用。应用仅绑定 127.0.0.1:3000，防火墙禁止公网访问应用端口和数据库。外部入口只允许域名和备用 IP 的 HTTPS 虚拟主机。

1. 备份现有 Nginx 站点、环境文件和数据库，保护备份权限。确认没有正在执行的备课任务。保留原证书、80 端口验证路径和 HTTP 跳转。
2. 在 http 层加载一次 login-rate.conf。将 school-login.conf 放到 /etc/nginx/snippets/。每个 HTTPS server 保留证书、server_name、上传限制，替换原有 location 段为 `include /etc/nginx/snippets/school-login.conf;`。运行 `sudo nginx -t` 后 reload。两个入口都切换完毕再移除环境文件中的 ACCESS_CODE。禁止启用 PERSISTENCE_SHARED_OWNER_ID。
3. 重启 zhixu 和 zhixu-worker。执行 `./deploy/vm/check-login.sh https://站点域名`，备用 IP 同样检查。再用独立教师账号验证登录、班级与退出，确认旧会话失效。禁止将凭据或 Cookie 输出到日志。
4. 失败时先还原旧环境文件并重启服务，确认访问码恢复，再还原 Nginx 并检查语法后 reload。不能在访问码已移除时撤掉会话校验。

入口只公开登录页、必要静态资源、登录与状态接口及脱敏模型目录。生成和其他业务请求由 Nginx 内部请求验证会话，再由应用处理具体权限。接口验证会增加一次查库。禁止匿名注册，新增教师由维护人员在受控环境办理。该配置不用于需要匿名支付回调或学生公开注册的环境。

## 发布测试站

推送到 main 后，在 [Zhixu staging](../../.github/workflows/staging.yml) 查看 test、build、publish。可在 Actions 页面选择该流程、Run workflow 和 main 来重新构建当前版本。Cloudflare Containers 仅供手动操作，不能占用当前域名。正式环境未配置。

1. GitHub 托管的 Ubuntu 24.04 运行器分别执行完整根单测、冻结锁文件的 Node 22 Linux 构建。构建内容为 standalone、静态文件、public、执行器和运行依赖。构建产物保留 3 天，公开仓库严禁打包凭据。
2. 两项都通过才允许进入 staging 环境。原有 CI、Storage PostgreSQL Contract 仍独立运行，查看其他测试报告时须区分工作流。发布串行执行，旧提交进入发布前检查 main 最新 SHA，过期则跳过。
3. 专用 SSH 账号只能把版本传给服务器预装的脚本。服务器校验 SHA256，再以非特权用户解包。等待在途备课最多约 5 分钟，仍忙时保留旧版，稍后手动重跑。发布前执行 /usr/local/sbin/zhixu-backup。保持数据目录和数据库独立，禁止在包中写入 .env。
4. 应用和执行器会短暂停机，app 链接指向新目录。校验 TLS、登录、匿名访问拦截、既有样课、退出及服务状态。如果服务器检查失败，切回原目录并重新检查。GitHub 另从公网访问登录页，该步骤失败时先排查网络，再判断是否需要手动回滚。
5. 默认保留 5 个最近版本和在用的回滚版本。备份按天写入，不能用于逐次恢复。应用首次访问会按项目已有逻辑初始化表。结构变更须兼容前一版本，不自动覆盖数据库。破坏性迁移另行安排。

## 维护人员操作

在测试机执行以下命令。手动回滚会交换当前版本与上一个版本，重复执行会再次切换。

```bash
readlink -f /srv/zhixu/app
readlink -f /srv/zhixu/previous
systemctl is-active zhixu zhixu-worker
sudo /usr/local/sbin/zhixu-smoke
# 确认需要回滚后执行
sudo /usr/local/sbin/zhixu-release --rollback
```

- GitHub 环境 staging 的部署分支只允许 main。变量为 DEPLOY_HOST、DEPLOY_PORT、DEPLOY_USER、SITE_URL。环境密钥为 DEPLOY_SSH_KEY、DEPLOY_KNOWN_HOSTS。更换主机时从云控制台核对主机公钥。不要使用个人维护密钥。
- 部署账号 zhixu-deploy 不加入应用组。authorized_keys 由 root 管理，使用 restrict 和固定命令 /usr/bin/sudo -n /usr/local/sbin/zhixu-release。sudoers 只允许无参数执行此脚本。不得开放交互式 shell、转发或通用 sudo。
- release.sh 和 smoke.py 是受信任的主机脚本，修改后由管理员检查并安装到 /usr/local/sbin/zhixu-release 和 /usr/local/sbin/zhixu-smoke，属主 root，权限 0755。不能从发布包自动更新 sudo 脚本。应用密钥仍由 systemd 加载。
- /etc/zhixu-smoke.json 仅 root 可读（0600），字段为 host、stage 和 login（email、password）。修改测试密码或删除验收课程前必须同步更新并试跑检查。检查不会生成课件或调用模型。
- 迁往阿里云需先配置等价的 Ubuntu 主机、Node、Nginx、systemd、PostgreSQL、备份脚本、账号和目录权限，迁移数据，建立单独的 GitHub 环境及部署密钥，再用相同工作流验证。不要让测试环境直接指向生产库。

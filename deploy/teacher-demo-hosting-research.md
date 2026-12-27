# 知序教师演示环境选型

核对日期为 2026-12-22。范围是少量中国内地教师通过浏览器试用知序，使用独立数据，沿用现有应用逻辑。部署与验收进度见 [高校平台路线图 U12](../docs/university-platform-roadmap.md#u12-部署恢复与运维交付)。

## 推荐方案

先按一个月评估 **腾讯云新加坡轻量应用服务器，Linux 2 核 4 GB，主机刊例 ¥42/月**。前提是账号在新加坡能选到该档。用既有域名的 HTTPS 子域名、现有 Docker 镜像、单独的新加坡 Neon 项目和云主机持久化卷。主机和站点常开，先放一套可直接浏览的示例课。需要演示真实备课时开启单并发生成执行器，待任务完成后关闭。这样除模型调用外，首月有机会将固定支出控制在主机月租，前提是 Neon 用量仍在免费额度内。 [腾讯云刊例与套餐](https://cloud.tencent.com/document/product/1207/73452) · [腾讯云购买页](https://buy.cloud.tencent.com/lighthouse?from=lh-doc) · [Neon 价格](https://neon.com/pricing)

腾讯云、阿里云的接入指引均说明，用中国香港或新加坡服务器托管这个演示网站，无需通过厂商办理中国内地网站 ICP 备案。演示域名直接指向所选境外主机。首轮使用演示账号和授权样例资料，正式高校交付要求按 U12 核对。 [腾讯云备案说明](https://cloud.tencent.com/document/product/243/18908) · [阿里云备案服务器要求](https://help.aliyun.com/zh/icp-filing/basic-icp-service/user-guide/icp-filing-server-access-information-check)

## 套餐比较与续费

| 方案 | 2 核 4 GB 档公开规格和费用 | 选用条件 |
| --- | --- | --- |
| 腾讯云新加坡轻量 Linux 入门型 | **¥42/月**，60 GB SSD、30 Mbps 峰值、每月 1,536 GB 出流量。新加坡普通超额流量 ¥0.8/GB。 | 首选。官方海外刊例含新加坡，登录后核对库存和账户结算价。 [官方价目](https://cloud.tencent.com/document/product/1207/73452) |
| 腾讯云中国香港轻量 Linux | **入门型 ¥90/月**，70 GB SSD、30 Mbps 峰值、每月 2,048 GB 出流量，普通超额 ¥1/GB。**锐驰型 ¥95/月**，60 GB SSD、200 Mbps 峰值、不限流量。 | 若目标校园网实测香港更合适，再选香港。官网明示香港入门型的跨境延迟和丢包风险，锐驰峰值也只是带宽上限。 [官方价目](https://cloud.tencent.com/document/product/1207/73452) · [腾讯云带宽说明](https://cloud.tencent.com/document/product/1207/50103) |
| 阿里云中国站，中国香港或新加坡轻量 Linux | 通用型 `swas.s.c2m4s50b1.linux` 和国际型 `swas.s.c2m4s50i1.linux` 均列 50 GiB、最高 200 Mbps、不限量、1 个固定公网 IPv4。国际型为非中国优化 BGP。 | 已有阿里云账号时可比价。人民币首购和续费价格以账号购买页为准，最低续费 1 个月。阿里云说明内地到香港、新加坡的网络可能有延迟及丢包。 [官方规格](https://help.aliyun.com/zh/simple-application-server/product-overview/instance-families/) · [阿里云购买入口](https://www.aliyun.com/product/swas) · [续费](https://help.aliyun.com/zh/simple-application-server/product-overview/upgrade-and-renew-a-simple-application-server) · [网络说明](https://help.aliyun.com/zh/simple-application-server/product-overview/regions-and-network-connectivity) |
| Kainode 新加坡 VPS Pro | **US$7.49/月**，官方购买页显示同价续费，40 GB SSD、1 TB 流量，官网说明随附一个 IPv4。 | 新加坡同价位备选。公开购买页显示可选套餐，校园网效果与实际支付待核对。 [官方购买页](https://portal.kainode.com/products/vps-singapore/vps-pro-updated/checkout) · [服务商产品页](https://kainode.com/) |

腾讯云基础套餐按包月预付。目标 2 核 4 GB 档低于官方港区和海外的长期折扣规格门槛，预算按普通月价。两地校园网可先对比普通线路，只有出现实际访问问题时再试优选流量包。官方列 5 GB ¥9.9、有效期 6 个月，用于香港或新加坡到内地的 IPv4 出流量。开通时新加坡实例要先换公网 IP，锐驰型要申请内测，适用性以对应实例为准。 [腾讯云计费概述](https://cloud.tencent.com/document/product/1207/44368) · [时长折扣条件](https://cloud.tencent.com/document/product/1207/73452) · [优选流量包计费](https://cloud.tencent.com/document/product/1207/104334) · [开通流程](https://cloud.tencent.com/document/product/1207/104336)

如果更重视省去主机维护，Railway 新加坡可以从 Dockerfile 或 Compose 导入服务。Hobby 每月最低 US$5，实际按 CPU、内存、流量和卷计费，例如实际平均内存占用 1 GB 的月度内存费约 US$10。现有 Compose 的可用配置及目标校园网仍需验证。 [Railway 地域](https://docs.railway.com/deployments/regions) · [Dockerfile 与 Compose](https://docs.railway.com/builds/dockerfiles) · [计费](https://docs.railway.com/pricing)

仓库的 Cloudflare Containers 配置目前使用 `standard-2`，空闲 10 分钟后休眠，磁盘默认在唤醒时从镜像重新创建。若用于演示，需单独配置测试域名和数据库，将课程媒体放进持久存储，并补独立的备课执行器才能无人值守恢复队列。Workers Paid 的 US$5 月费含 25 GiB-hours 内存用量，现有 6 GiB 档约覆盖 4.2 小时运行时间，持续运行会按资源另外计费。 [仓库 Cloudflare 部署指引](./cloudflare/README.md) · [Cloudflare 容器磁盘](https://developers.cloudflare.com/containers/faq/#is-disk-persistent-what-happens-to-my-disk-when-my-container-sleeps) · [容器计费](https://developers.cloudflare.com/containers/platform/pricing/)

## 数据隔离与用量

- 新建新加坡 `openmaic-staging` Neon 项目，单独初始化数据库并注入独立直连 `DATABASE_URL`，使用项目现有 TLS 设置。本地媒体挂载独立 `/app/data` 卷。若启用对象存储，则配独立测试桶和凭据。预构建镜像再发布到主机，4 GB 首轮只测站点和单并发备课，保持 Compose 的独立 MP4 渲染服务停用。 [仓库 Neon 指引](./neon/README.md) · [仓库 Compose](../docker-compose.yml) · [Neon 新加坡地域](https://neon.com/docs/guides/drizzle)
- Caddy 为独立测试子域名终止 HTTPS，应用 3000 端口及执行器留在本机或私有容器网络。老师使用现有内测访问码和独立演示账号。 [Caddy HTTPS](https://caddyserver.com/docs/automatic-https) · [仓库 Compose](../docker-compose.yml)
- Neon Free 每个项目每月 100 CU-hours 和 1 GB 存储，静置 5 分钟可休眠。执行器空闲时默认每 5 秒请求一次会查库的队列接口，全天挂着可能让 Neon 无法休眠。按 30 天及 0.25 CU 计算，持续活跃约消耗 **180 CU-hours/月**，超出免费量。若需要教师随时提交任务和无人值守重试，按 Neon Launch 单价估算，这一计算档约 **US$19/月计算费**，存储和实际负载另计。模型、语音和图片调用另外核算。 [仓库执行器](../scripts/saas-generation-worker.mjs) · [队列接口](../app/api/saas/generation/worker/route.ts) · [Neon 套餐](https://neon.com/docs/introduction/plans) · [Neon 计算价格](https://neon.com/pricing)

## 放给教师前的验证

先在目标校园网和一个手机网络验收同一个 HTTPS 链接，至少覆盖一次上课时段。完成教师登录、样例课程打开、样例资料上传、真实备课提交和保存、课堂预览与 PPTX 导出，再在容器重启后重新读取数据库内容和已上传文件。记录页面或文件卡在何处，再据此决定续费、换地域或试加速包。当前证据是公开价目、购买页和仓库配置，账号结算、新加坡套餐库存、实际校园网访问、容量和重启恢复均待验证。

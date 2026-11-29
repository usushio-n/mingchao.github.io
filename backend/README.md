# 鸣潮人格测试卡密服务

Cloudflare Workers + D1。该服务与 GitHub Pages 前端分离。

## 部署
1. 安装 Node.js LTS、Wrangler，并运行 `wrangler login`。
2. 在 backend 目录执行 `wrangler d1 create mingchao-license`。
3. 将返回的 database_id 写入 wrangler.toml。
4. 执行 `wrangler d1 migrations apply mingchao-license --remote`。
5. 设置密钥：
   - `wrangler secret put ADMIN_TOKEN`
   - `wrangler secret put ORDER_WEBHOOK_SECRET`
   - `wrangler secret put CARD_ENCRYPTION_KEY`
6. 执行 `wrangler deploy`。

## API
- POST /api/admin/generate：管理员批量生成 1–1000 张卡。
- GET /api/admin/stats：查看库存统计。
- GET /api/admin/orders：最近订单。
- POST /api/channel/orders/paid：可信渠道确认付款后分配卡密。
- POST /api/redeem：首次激活并绑定浏览器设备公钥。
- POST /api/device/challenge、/api/device/verify：设备私钥挑战验证。

## 重要
- 不要将任何 secret 写入 Git 仓库或前端。
- 自动发货接口是内部渠道适配接口，不是小红书官方 webhook。小红书正式接入需要店铺类目和平台开放接口授权。
- 设备绑定到浏览器配置文件，不是不可伪造的硬件 ID；清理浏览器数据或更换设备可能需要管理员重置。
- 正式售卖前还需要退款回调、限流、告警、密钥轮换、签名验证和完整的并发/异常测试。

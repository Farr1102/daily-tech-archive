# Daily Tech Archive

部署在 Cloudflare Workers 上的科技日报归档站。

日报生成任务把科技新闻和 GitHub 热点保存为 `daily-tech/` 下的 Markdown 与 JSON。网站在构建时读取归档，新增日报写入 `main` 后需要重新构建并部署。

## 本地运行

```bash
npm ci
npm run dev
```

## Cloudflare Workers 部署

使用 Node.js 22.12 或更新的受支持版本和已获部署权限的 Wrangler 登录。生产 Worker 名为 `daily-tech-archive`，域名在 `wrangler.jsonc` 中配置。

```bash
npm ci
npm run cf:deploy
```

已有 Worker 要在日报入库时自动发布，可在 Cloudflare 控制台的 Workers Builds 中连接本仓库，选择 `main` 为生产分支、仓库根目录为构建目录，将部署命令设为 `npm run cf:deploy`，该命令已包含构建。连接后用一次归档提交核对网站出现新增日报。

首次绑定 `news.vortoy.com` 时，如该主机名已有指向旧源站的地址记录，应由有 DNS 管理权限的维护者先处理冲突。随后从项目根目录运行 `npx wrangler triggers deploy --config wrangler.jsonc`，Cloudflare 会为 Worker 自定义域管理 DNS 和证书。

## n8n 归档约定

日报 JSON 文件路径：

```txt
daily-tech/YYYY-MM-DD.json
```

日报 Markdown 文件路径：

```txt
daily-tech/YYYY-MM-DD.md
```

JSON 字段见 `lib/reports.ts` 中的 `DailyReport` 类型。

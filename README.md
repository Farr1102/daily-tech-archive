# Daily Tech Archive

部署在 Cloudflare Workers 上的科技日报归档站。

日报生成任务把科技新闻和 GitHub 热点保存为 `daily-tech/` 下的 Markdown 与 JSON。网站在构建时读取归档，新增日报写入 `main` 后需要重新构建并部署。

## 本地运行

```bash
npm ci
npm run dev
```

## RSS 订阅

站点提供 RSS 2.0 订阅地址 `https://news.vortoy.com/feed.xml`，输出最新 30 期日报（摘要，复用日报页标题与描述）。首页与每个日报页的 `<head>` 各有一条 `<link rel="alternate" type="application/rss+xml">` 指向它，首页 nav 也有「RSS 订阅」入口。

feed 在构建期由 `app/feed.xml/route.ts` 静态生成；条目取 `getReportSummaries().slice(0, 30)`，`pubDate` 用 `generatedAtToRfc822`（`+0800`），与 sitemap 的 `lastmod` 同一时刻。改的是构建时代码，新增日报入库后需重新构建部署，feed 才会更新。

离线自查（读构建产物，不联网）：

```bash
npm run build
node scripts/check-feed.mjs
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

## 出报触发口径

定时出报由 GitHub Actions 承担，本机 launchd 不再参与生成与推送。

- 主任务：`.github/workflows/daily-tech-digest.yml`，`schedule` 的 cron 写的是 **UTC 03:00 与 10:00**，对应北京时间 **11:00 与 18:00**。GitHub Actions 只按 UTC 评估 cron，工作流里的 `timezone` 字段不被识别，已删除；`env.TZ=Asia/Shanghai` 只影响脚本内部日期，不影响触发时刻。平台排队会带来分钟级延迟。
- 巡检任务：`.github/workflows/daily-tech-catchup.yml`，每 15 分钟检查一次。当日归档缺失且已过北京时间 11:00 时补出报并提交；当日归档已存在则跳过，不重复生成。
- 手动出报：本地跑 `npm run digest`，归档里 `generatedBy` 记为 `local-manual`，工作流出报记为 `github-actions-schedule` 或 `github-actions-catchup`，便于分辨当日归档是哪条路径产出的。
- 两个工作流共用并发组 `daily-tech-digest`，不会同时写 `main`。

### 通知与归档的解耦

归档入库不依赖通知渠道（VTY-19）。生成器的顺序是**先写归档文件、再发通知**：

1. `daily-tech/<日期>.md` 与 `daily-tech/<日期>.json` 先写盘；
2. 然后才发飞书通知；
3. 通知结果写回归档 JSON 的 `notification` 字段（`attempted` / `delivered` / `reason`）。

飞书 webhook 返回非 2xx、业务码非 0 或请求异常时，生成器**只记日志不抛错**，退出码仍为 0。因此工作流的 `Generate digest` 步骤不会失败，随后的 `Commit archive` 步骤照常执行，当日归档仍然入库，站点照常出现当日日报。最坏情况只是当日没有飞书消息。

飞书 webhook 从发起请求到读完响应，默认最多等待 **10 秒**。可通过 `FEISHU_TIMEOUT_MS` 设置正整数毫秒数。超时后记录 `notification.delivered=false` 与超时原因，当次通知不重试，随后照常提交归档。

反过来，如果把顺序倒过来（先通知后写归档），一次 webhook 抖动或网络卡住就会让当日归档根本没写出来。所以这里选的是「先写归档、后发通知」加上「通知失败只记日志」。

工作流刻意**没有**给 `Generate digest` 步骤加 `continue-on-error`：那样会把生成本身的真实失败也伪装成成功。失败只在通知这一处被降级，其余错误照常暴露。

查当日是否发出过通知，看归档 JSON 的 `notification` 字段：

```bash
python3 -c "import json;print(json.load(open('daily-tech/$(TZ=Asia/Shanghai date +%F).json'))['notification'])"
```

自查：

```bash
node scripts/tests/vty19-notification-decoupled.mjs
```

该脚本用本地假 webhook 验证正常响应、HTTP 500、业务码非 0、连接后无响应和响应正文未读完五种情形。它把生成器输出隔离到临时目录，核对归档文件、退出码和 `notification` 字段，并验证超时后进程退出且测试端口可以重新绑定。


## 发布口径

线上发布目前是人工部署，步骤如下（`scripts/deploy-daily-tech.sh` 是同一套步骤的脚本版）：

```bash
git log -1 --pretty='%h %s'          # 确认归档提交已推送
bash scripts/deploy-daily-tech.sh     # npm ci + npm run cf:deploy，并打印最新部署版本
```

部署后核对三处：部署版本号（`npx wrangler deployments list`）、`https://news.vortoy.com/report/<当日日期>` 能打开、首页列出当日日报入口。

证据口径：需三项齐全——Worker 版本号 + 绑定归档日期 + 该归档 JSON 的 `generatedBy` 值。18:00 出报后的归档会带 `generatedBy`，18:00 之前的版本号不算出报改造的证据。

### 部署调用点

仓库与本机侧会触发部署的入口只有以下几处，逐一核对过：

- `scripts/deploy-daily-tech.sh`：仓库内的规范入口，取 deploy 锁，取不到就跳过本轮。
- 手动部署脚本：走 `deploy` 锁，与上一条同一路径，两个入口因此互斥。
- `npm run cf:deploy`：直接跑也取 build 锁，与另一轮构建并发时会被拦下（退出码 75），不会破坏 `.next`。
- `.github/workflows/daily-tech-digest.yml` 与 `daily-tech-catchup.yml`：**只出报与提交归档，不做部署**，两个工作流里没有任何 `cf:deploy` 或 `wrangler` 调用。
- 本机 launchd 任务 `com.farr.daily-tech-push`：只做只读巡检，**不触发部署**（见下节），`~/.local/bin/daily-tech-watchdog.sh` 里没有任何 `cf:deploy` 或 `deploy-daily-tech.sh` 调用。

### 部署必须串行

同一个仓库里 `next build` 与 `opennext build` 必须串行，不能并发。两个构建进程同时跑会互相清理 `.next`，报错为 `.next/required-server-files.json` 的 `ENOENT` 或 `EISDIR`，而 `next build` 本身其实是成功的。2026-12-09 13:11 手动部署与 13:05 例行部署并发时命中过 `ENOENT`，14:28 复跑测试脚本时命中过 `EISDIR`。

仓库里有两把锁，路径可用 `DAILY_TECH_LOCK_ROOT` 覆盖根目录：

| 锁 | 路径 | 保护对象 | 持有方 |
|---|---|---|---|
| build | `/tmp/daily-tech-archive-build.lock` | `.next` | `npm run build`、`cf:build`、`cf:deploy` |
| deploy | `/tmp/daily-tech-archive-deploy.lock` | 整轮部署 | `scripts/deploy-daily-tech.sh`、手动部署脚本 |

两把锁都用 `mkdir` 原子创建目录实现（macOS 默认没有 `flock`），目录内写 `pid` 文件便于识别持有者与排查残留。取不到锁就跳过本轮并打印原因，不排队等待，避免两个进程轮番进来。

`npm run build`、`cf:build`、`cf:deploy` 都经 `scripts/deploy-lock.sh` 取 build 锁，所以**直接跑 `npm run cf:deploy` 也无法与另一轮构建并发**，不存在绕过路径。锁被占用时退出码是 75（`EX_TEMPFAIL`），可据此区分「被拦下」与「构建失败」。

跑 `scripts/tests/` 下的复测脚本前也要先确认没有部署在进行——复测脚本会重建 `.next`，与部署并发同样会命中上面的问题。`scripts/tests/vty18-count-consistency.mjs` 已在开头检测锁并以退出码 2 跳过。

自查锁的行为：

```bash
bash scripts/tests/vty18-build-lock.sh
```

要让线上自动出现新归档，需要在 Cloudflare 控制台的 Workers Builds 里连接本仓库（部署命令 `npm run cf:deploy`），这一步需要账户管理员权限，属于独立跟进项。

## 本地定时任务与 macOS 权限

launchd 拉起的进程没有 `~/Desktop` 的访问授权：实测读桌面目录里的文件返回 `Operation not permitted`（读 exit=1，执行仓库脚本 exit=126），同一脚本在交互式 shell 里 exit=0。仓库在桌面目录时，本地定时任务无法读写仓库，改配置路径解决不了这个问题。

所以本地定时任务只做巡检，不碰仓库：

- 巡检脚本源码在 `scripts/daily-tech-watchdog.sh`，安装到 `~/.local/bin/daily-tech-watchdog.sh` 后由 launchd 任务 `com.farr.daily-tech-push` 每 15 分钟调用。launchd 读不到桌面目录，所以只能复制到 `~/.local/bin` 运行：

  ```bash
  cp scripts/daily-tech-watchdog.sh ~/.local/bin/daily-tech-watchdog.sh
  ```

- 巡检内容：读取 origin/main 上的最新日报日期、线上首页的最新日报日期，与当日北京时间比较，结果写入 `~/.local/state/daily-tech-archive/daily-tech-watch.log`，异常写入 `daily-tech-watch.alerts.log`；`daily-tech-push.err.log` 只收非预期错误，必须保持不增长。


## 日报页内容与需求雷达口径（VTY-30）

日报页 `/report/{date}` 除「科技新闻」「GitHub 热点」外，还渲染归档 JSON 里已有的 `builderSignals`（AI Builders 动态）与过滤后的 `demandSignals`（今日需求雷达）两块。归档 JSON 是原始记录，页面是阅读视图：页面条数不等于 JSON 原始长度，右上角 JSON/Markdown 导出与飞书推送仍保持原文。

1. **两区块字段口径**：builder 每条取 `title` / `summary` / `source` / `author` / `date` / `link`；demand 每条取 `title` / `summary` / `score` / `demandType` / `opportunity` / `source` / `date` / `link`。字段一律来自归档 JSON 现有键，不新增字段。
2. **锚点命名规则**：每条渲染条目 `id="{kind}-{index}"`，kind 用归档全称 `news` / `githubHot` / `builderSignals` / `demandSignals`，index 从 1 起按过滤后顺序连续编号。这是检索索引（VTY-25）`link` 的 `#` 落点，两侧逐字同源。
3. **五条噪音规则**（共享模块 `lib/demand-noise.mjs` 的 `isNoisyDemand`，命中任一即排除）：E1 标题 `/^\s*exercise\s*:/i`（49 条）、E2 `source+link+title` 含 `/skills-[a-z0-9-]+/i`（47 条，含于 E1）、E3 标题+摘要含 `Welcome to your Skills exercise`（49 条）、N1 标题 trim 恰为 `feature request`（8 条）、N2 机器人/CI 报告特征（6 条）。E 组∪N 组无交集，合计排除 **63** 条：`excluded=63 reasons={exercise:49, template:8, bot:6}`，demand 581→**518**，全站可见 3191→**3128**。规则只声明这 63 条不上站，不是通用质量模型。
4. **保留 GitHub 旁路**：`|| item.source.includes('GitHub Issue')` 保留。那批「仅靠旁路入池」的条目里有 11 条是真需求或真实问题（如 `Serve a browser dashboard page at /`、`Import rewrites metadata.opf`、`Rebuild WASM wheel for PyMuPDF`、`Support custom OpenAI-compatible AI endpoints`、`[HELP] Forward Auth with Authentik`、WSL 时间同步、`Termux: TaskBridge`、`move boxy to a MINCERAFT tunnel`、失败模式重试策略、这个项目是什么技术栈、12-09 的 `Inventory: CHANGES entries 1.19–1.31`），删旁路会全部误杀。改为旁路保留、质量门槛前置：五条规则对 GitHub 与其它来源一视同仁。`isNoisyDemand` 只有一处实现，渲染页与生成脚本共用。
5. **旧 14 期不补空块**：2026-07-23 至 2026-08-10 共 14 期归档没有 `builderSignals` / `demandSignals` 键，页面不渲染这两个区块、不出现空标题、不报错；`Array.isArray` 且过滤后非空才渲染。
6. **与 VTY-25 索引的依赖**：检索索引须套同一 `isNoisyDemand`、kind 用全称、基线为过滤后的 **3128** 条（不是原始 3191），其 `link` 的 `#` 片段与本卡锚点逐字一致，否则 63 条被过滤的条目会点空锚点。

自查：`node scripts/tests/vty30-demand-noise.mjs`（对 134 期归档断言排除 63 / 剩余 518 / 每期 ≥1 / 11 条真需求不误杀）。

## 首页四类入口与统计口径（VTY-31）

首页 `/` 从「两块内容」改为首屏即可见四类（新闻 / GitHub 热点 / AI Builders / 需求雷达）的合计与直达入口，六项口径如下：

1. **取数来源唯一**：四类合计与最新期计数全部来自 `getReportSummaries()`（`lib/reports.ts`），不是首页另写一份统计。`ReportSummary` 新增 `builderCount` / `demandCount` 两字段，由同一批归档派生；首页只做 `reduce` 求和与渲染。
2. **需求雷达计数必须过滤**：`demandCount` 取 `demandSignals` 经共享 `isNoisyDemand` 过滤后的条数（全站 **518**），与 134 个日报页的可见条数同源；严禁用未过滤的 **581**，否则首页与日报页数字分叉。过滤函数只 import 不复制，`lib/demand-noise.mjs` 一行未改。
3. **旧 14 期渲染条件**：2026-07-23 至 2026-08-10 无 `builderSignals` / `demandSignals` 键，摘要里两字段按 0 计（面板显示 `0`，属真实数据、不算失败）。最新区四个锚点链接按「该期对应字段是非空数组且过滤后长度 > 0」才渲染，旧期因此不出现 AI Builders / 需求雷达链接，也不出现「0 条」字样。
4. **锚点规则**：最新区四个链接 `href` 为 `/report/{date}#news-1`、`#githubHot-1`、`#builderSignals-1`、`#demandSignals-1`，与日报页 `{kind}-{n}` 条目级锚点逐字同源（VTY-30 提供，`#kind-1` 指该块第一条）。外层是区块 `<div>`，日期链接与四个锚点链接平级，**不把锚点嵌进日期 `<a>`**——`<a>` 套 `<a>` 非法，且 DOM 查询抓不到（解析器会把嵌套拆成并列），只能靠 SSR 源码标签栈扫描判。
5. **134 行列表不加计数**：日期列表每行的作用是选日期，不是选内容；给 120 行各加两个计数会让首屏更密、旧 14 期出现 0 值噪音，收益低。四类合计放在 hero 统计面板、四类直达放在最新区，列表保持原样。
6. **与 VTY-25 的边界**：检索 / 索引 / 按主题筛选属 VTY-25，本卡不做；两卡都改 `app/page.tsx`，必须串行（本卡先、VTY-25 后），不得并行构建或部署。

自查：`node scripts/tests/vty31-home-blocks.mjs`（134 期逐期断言 + 面板五项数值对照，`PASS 134/134` 退出 0）；负面测试 `VTY31_NO_FILTER=1 node scripts/tests/vty31-home-blocks.mjs` 关过滤后必须退出 1 并报 `581 ≠ 518`，证明断言非空跑。

## 日报页期次导航口径（VTY-32）

每期日报页在正文末尾加一条 `nav[aria-label="期次导航"]`：「上一期 / 全部日报 / 下一期」，四项口径如下：

1. **相邻期按归档序取，不按日历 ±1**：相邻日期来自 `getReportDates()`（按日期倒序的归档数组）的相邻项，不按「当天 ±1 天」推算。归档有 3 处缺口（2026-07-24→07-28、07-31→08-03、11-30→12-02），日历推算会指向 `/report/2026-12-01` 这类 404。`nav` 里「上一期」= 更早一期、「下一期」= 更晚一期，方向不得写反。
2. **首末期各缺一个方向且不渲染空链接**：最旧一期 2026-07-23 无「上一期」、最新一期 2026-12-09 无「下一期」，各自只渲染 2 个链接；「全部日报」恒渲染。缺方向时不生成空 `href`、不指向不存在的日期。顶部 topbar 原有的「品牌 + 全部日报」两链接保持原样，导航区计数只数新增 `<nav>` 内的 `<a>`，不含顶部两链接。
3. **用 `<nav>` 而非新增 `<h2>`**：加标题会改变页面大纲，也会让 AC 的「可见 `<h2>` 恰 4 个 / 旧期恰 2 个」判据失效，收益只是多一行字；用带 `aria-label="期次导航"` 的 `<nav>` 既不改标题结构，也保留可访问性。导航是普通 `<a>`，禁用 JS 仍可见可点。
4. **与 VTY-25 的边界**：本卡解决「读完这一期往哪走」（相邻期导航），VTY-25 解决「知道关键词怎么跨期找」（检索 / 索引 / `/search`），不是同层需求；本卡不做检索、不建索引，也不改首页、sitemap、feed、归档 JSON。

自查：`node scripts/tests/vty32-issue-nav.mjs`（纯离线读 daily-tech 文件名 + 构建产物 HTML，双向对照 + 134 期图遍历，`PASS 134/134` 退出 0）；负面测试：把某期产物 HTML 的「下一期」href 改错一天（不改归档文件），脚本必须退出 1，还原产物后退出 0。

## 主题检索口径（VTY-25）

`/search` 做跨期回查，构建期生成静态索引，运行时只做客户端子串过滤。

1. **索引生成时机与字段**：`lib/search-index.ts` 在 `next build` 时读 `daily-tech/*.json`，按自然月生成 `/search/index-YYYY-MM.json` 分片与一份 `/search/index.json` 清单；生成失败即构建失败，不留空索引。条目字段固定 `date / kind / title / summary / source / link / anchor`，`kind` 只用归档全称 `news / githubHot / builderSignals / demandSignals`，`sourceWarnings` 不计入。`demandSignals` 套用 `lib/demand-noise.mjs` 的 `isNoisyDemand` 过滤，锚点按过滤后顺序编号，与日报页 `{kind}-{index}` 逐字一致；`link` 指向 `https://news.vortoy.com/report/{date}#{anchor}`。
2. **分片规则与体积上限**：按自然月一片，`summary` 截断到 120 字。`githubHot` 只用 `description` 本体、不拼 `chineseMeaning` 前缀：DeepSeek 在 08-16/08-17/12-05/12-10 的 description 位置 80–102，拼前缀再截 120 会挤出，导致跨期命中集合漏 4 期；description-only + 120 字时命中集合与 `grep -ril deepseek daily-tech/*.json` 现算一致，且单片 gzip < 100 KB（按单片判，不按合计）。清单含月份、条目数、分片路径与内容哈希，`/search` 首屏不加载任何分片，输入满 2 字才从最新月倒序取。
3. **迁移触发条件**：全部索引 gzip 合计超 2 MB，或 `/search` 从输入到出首屏结果的 p95 超 3 秒，由 PM 另开卡评估服务端检索；在此之前不上服务端、不上第三方搜索。
4. **不做服务端检索与第三方搜索的理由**：归档已是静态 JSON，构建期一次生成即可覆盖全部回查；加数据库或 Algolia/Meilisearch 会引入运维、费用与数据同步成本，而当前规模（合计约 0.5 MB gzip）用客户端子串匹配足够。检索只做标题与摘要的大小写不敏感子串匹配、多词 AND，不做拼音、同义词、向量或语义检索；同形词靠展示来源与摘要由读者自行分辨。
5. **输入边界与降级**：少于 2 字不发任何分片请求，给出提示；无命中显示空状态与回首页链接；无 JS 时输入框可见可输入，但保持在「最近 20 期」初始态、不发起检索、不空白。`robots.txt` 不 Disallow `/search`，首页导航有「检索」入口。`sitemap.xml` 不收录 `/search`，loc 数仍与归档期数同源，避免破坏零回归口径。

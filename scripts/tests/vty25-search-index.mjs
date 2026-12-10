// VTY-25 本地自查：构建期索引完整性 + 跨期检索口径 + 零回归。
// 纯离线，只读 daily-tech/*.json 与 .next/server/app 构建产物，不联网、不读源码字符串。
// 所有计数判定时现算，不写死期数/条目数（AC-01/AC-05 现算口径）。
//
//   node scripts/tests/vty25-search-index.mjs
//   全通过 -> PASS（退出 0）；任一断言失败 -> FAIL（退出 1）

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createHash } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const APP = path.join(REPO, ".next", "server", "app");
const SEARCH_APP = path.join(APP, "search");

let pass = 0;
let fail = 0;
function check(condition, label) {
  if (condition) pass++;
  else {
    fail++;
    console.log(`FAIL ${label}`);
  }
}

// 直接用真实 isNoisyDemand 现算（同 lib/demand-noise.mjs，唯一实现）。
const { isNoisyDemand } = await import(
  pathToFileURL(path.join(REPO, "lib", "demand-noise.mjs")).href
);

const dates = fs
  .readdirSync(path.join(REPO, "daily-tech"))
  .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
  .map((f) => f.replace(/\.json$/, ""))
  .sort();

// ---- 现算索引条目（与 lib/search-index.ts 同口径）----
const entries = [];
const byKind = { news: 0, githubHot: 0, builderSignals: 0, demandSignals: 0 };
const demandByDate = new Map();
const deepseekDates = new Set();
for (const date of dates) {
  const report = JSON.parse(fs.readFileSync(path.join(REPO, "daily-tech", `${date}.json`), "utf8"));
  const counters = { news: 0, githubHot: 0, builderSignals: 0, demandSignals: 0 };
  const push = (kind, title, summary, source) => {
    counters[kind] += 1;
    const anchor = `${kind}-${counters[kind]}`;
    const link = `https://news.vortoy.com/report/${date}#${anchor}`;
    entries.push({ date, kind, title, summary: (summary || "").slice(0, 120), source, link, anchor });
  };
  for (const n of report.news || []) push("news", n.title || "", n.summary || "", n.source || "");
  for (const g of report.githubHot || []) push("githubHot", g.name || "", g.description || "", g.source || "");
  for (const b of report.builderSignals || []) push("builderSignals", b.title || "", b.summary || "", b.source || "");
  const demands = (report.demandSignals || []).filter((x) => !isNoisyDemand(x));
  demandByDate.set(date, demands.length);
  for (const d of demands) push("demandSignals", d.title || "", d.summary || "", d.source || "");
  for (const k of Object.keys(counters)) byKind[k] += counters[k];
  // 关键词现算：grep -ril 口径（全文含 deepseek）
  if (fs.readFileSync(path.join(REPO, "daily-tech", `${date}.json`), "utf8").toLowerCase().includes("deepseek"))
    deepseekDates.add(date);
}
const TOTAL = entries.length;
console.log(`现算：期数=${dates.length} news=${byKind.news} githubHot=${byKind.githubHot} builder=${byKind.builderSignals} demand=${byKind.demandSignals} 合计=${TOTAL}`);
check(TOTAL === byKind.news + byKind.githubHot + byKind.builderSignals + byKind.demandSignals, "AC-01 总数=四类之和");

// AC-01 条目字段与 link/锚点
for (const e of entries) {
  check(Boolean(e.date && e.kind && e.title && e.link), `${e.date}/${e.kind} 四字段非空`);
  check(["news", "githubHot", "builderSignals", "demandSignals"].includes(e.kind), `${e.date}/${e.kind} kind 全称`);
  check(dates.includes(e.date), `${e.date} 在归档集合`);
  check(/^https:\/\/news\.vortoy\.com\/report\/\d{4}-\d{2}-\d{2}#\S+$/.test(e.link), `${e.link} 指向 report+锚点`);
}
check(new Set(entries.map((e) => e.link)).size === entries.length, "AC-01 同一 link 不重复");

// ---- 产物：清单 + 分片 ----
const manifestPath = path.join(SEARCH_APP, "index.json.body");
check(fs.existsSync(manifestPath), "清单产物存在");
if (fs.existsSync(manifestPath)) {
  const raw = fs.readFileSync(manifestPath, "utf8");
  const manifest = JSON.parse(raw);
  check(manifest.total === TOTAL, `清单 total=${manifest.total} = 现算 ${TOTAL}`);
  const months = [...new Set(entries.map((e) => e.date.slice(0, 7)))].sort();
  check(manifest.shards.length === months.length, `清单分片数=${manifest.shards.length} = 月份 ${months.length}`);
  const manifestGz = zlib.gzipSync(Buffer.from(raw), { mtime: 0 }).length;
  check(manifestGz <= 2 * 1024, `清单 gzip ${manifestGz} ≤ 2KB`);

  let merged = 0;
  const linksFromShards = [];
  for (const shard of manifest.shards) {
    const shardPath = path.join(SEARCH_APP, `${shard.file}.body`);
    check(fs.existsSync(shardPath), `分片产物 ${shard.file} 存在`);
    if (!fs.existsSync(shardPath)) continue;
    const sraw = fs.readFileSync(shardPath, "utf8");
    const data = JSON.parse(sraw);
    check(data.month === shard.month, `${shard.month} month 一致`);
    check(data.count === data.items.length, `${shard.month} count 一致`);
    check(data.count === shard.count, `${shard.month} 清单条目数一致`);
    const gz = zlib.gzipSync(Buffer.from(sraw), { mtime: 0 }).length;
    check(gz <= 100 * 1024, `AC-04 ${shard.month} 单片 gzip ${gz} ≤ 100KB`);
    check(createHash("sha256").update(sraw).digest("hex").slice(0, 16) === shard.hash, `${shard.month} 内容哈希一致`);
    merged += data.items.length;
    linksFromShards.push(...data.items.map((i) => i.link));
  }
  check(merged === TOTAL, `AC-01 合并分片 ${merged} = 现算 ${TOTAL}`);
  check(new Set(linksFromShards).size === linksFromShards.length, "AC-01 分片 link 不重复");
}

// ---- AC-02 关键词命中（基于现算条目，与客户端同口径：title+summary 子串、大小写不敏感）----
const hitDates = (word) => {
  const s = new Set();
  const w = word.toLowerCase();
  for (const e of entries) if (`${e.title} ${e.summary}`.toLowerCase().includes(w)) s.add(e.date);
  return s;
};
const deep = hitDates("deepseek");
check(deep.size === deepseekDates.size && [...deep].every((d) => deepseekDates.has(d)), `AC-02 DeepSeek 命中 ${deep.size} = grep ${deepseekDates.size} 期且集合一致`);
check(hitDates("deepseek").size === hitDates("DeepSeek").size, "AC-02 大小写不敏感");
const nano = hitDates("nano banana");
check(nano.has("2026-12-09") && nano.size >= 1, `AC-02 Nano Banana 命中 ${[...nano]}`);
const pangu = hitDates("盘古");
check(pangu.has("2026-10-24") && pangu.has("2026-12-09"), `AC-02 盘古命中 ${[...pangu]}`);

// ---- AC-01 锚点存在性：含噪音期 demand 锚点数 = 过滤后条数 ----
for (const date of ["2026-08-13", "2026-09-08"]) {
  const htmlPath = path.join(APP, "report", `${date}.html`);
  check(fs.existsSync(htmlPath), `${date} 产物存在`);
  if (fs.existsSync(htmlPath)) {
    const html = fs.readFileSync(htmlPath, "utf8");
    const anchors = new Set([...html.matchAll(/id="demandSignals-(\d+)"/g)].map((m) => m[1]));
    check(anchors.size === (demandByDate.get(date) || 0), `${date} demand 锚点 ${anchors.size} = 过滤后 ${demandByDate.get(date)}`);
  }
}

// ---- AC-05 零回归 ----
for (const date of dates) {
  check(fs.existsSync(path.join(APP, "report", `${date}.html`)), `${date} 产物存在`);
}
const sitemap = fs.readFileSync(path.join(APP, "sitemap.xml.body"), "utf8");
const reportLocs = (sitemap.match(/\/report\/\d{4}-\d{2}-\d{2}/g) || []).length;
check(reportLocs === dates.length, `AC-05 sitemap /report/ ${reportLocs} = 期数 ${dates.length}`);
check((sitemap.match(/<loc>/g) || []).length === dates.length + 1, `AC-05 sitemap loc = 期数+1`);
const feed = fs.readFileSync(path.join(APP, "feed.xml.body"), "utf8");
check((feed.match(/<item>/g) || []).length === 30, "AC-05 feed 30 item");
const home = fs.readFileSync(path.join(APP, "index.html"), "utf8");
const homeReportLinks = (home.match(/href="\/report\/\d{4}-\d{2}-\d{2}"/g) || []).length;
const homeReportDates = new Set((home.match(/\/report\/(\d{4}-\d{2}-\d{2})/g) || []).map((s) => s.slice(8)));
check(homeReportDates.size === dates.length, `AC-05 首页不同日期 ${homeReportDates.size} = 期数 ${dates.length}`);
check(homeReportLinks >= dates.length, `AC-05 首页 /report/ 链接 ${homeReportLinks} ≥ 期数`);
check(home.includes('href="/search"'), "AC-06 首页有检索入口");
const searchHtmlPath = path.join(APP, "search.html");
const searchHtml = fs.existsSync(searchHtmlPath) ? fs.readFileSync(searchHtmlPath, "utf8") : "";
check(searchHtml.includes("主题检索"), "AC-06 /search 首屏含标题");
check(searchHtml.includes("最近 20 期"), "AC-06 /search 首屏含最近 20 期入口");
check(/rel="canonical"[^>]*href="https:\/\/news\.vortoy\.com\/search"/.test(searchHtml), "AC-06 /search canonical 自指");

console.log(`PASS ${pass} / FAIL ${fail}`);
process.exit(fail === 0 ? 0 : 1);

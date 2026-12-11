// VTY-49 离线现算：按客户端同口径算出某个关键词命中的条目（title + link）。
//
// 用途只有一个：给 AC-01 的「与离线现算一致」提供双方共跑的口径。
// 开发与 QA 跑同一份脚本，QA 不二次实现；判定时若归档变动，以脚本当轮输出为准。
//
//   node scripts/tests/vty49-search-url.mjs 盘古
//   node scripts/tests/vty49-search-url.mjs "nano banana"
//
// 口径与 app/search/search-client.tsx 逐字一致：
//   - 关键词 trim 后按空白切词，全部命中才算命中；大小写不敏感的子串匹配；
//   - 匹配字段是 title + summary（summary 截断 120 字，与 lib/search-index.ts 一致）；
//   - 少于 2 个字符不命中（客户端此时不发任何分片请求，沿用 VTY-25 AC-03 口径）；
//   - 索引条目现算自 daily-tech/*.json（构建期索引的唯一来源），demandSignals 套
//     lib/demand-noise.mjs 的 isNoisyDemand 过滤，githubHot 只用 description 本体。
//
// 纯离线：不联网、不读构建产物、不改任何文件。stdout 是 JSON，stderr 是一行摘要。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const REPORT_DIR = path.join(REPO, "daily-tech");
const MIN_QUERY = 2;
const SUMMARY_LENGTH = 120;

const raw = process.argv.slice(2).join(" ").trim();
if (!raw) {
  console.error("用法：node scripts/tests/vty49-search-url.mjs <关键词>");
  process.exit(2);
}

const { isNoisyDemand } = await import(
  pathToFileURL(path.join(REPO, "lib", "demand-noise.mjs")).href
);

const clip = (value) => (typeof value === "string" ? value.slice(0, SUMMARY_LENGTH) : "");
const text = (value) => (typeof value === "string" ? value : "");

// 归档日期倒序（与 lib/reports.ts 的 getReportDates 同序），内容不合法的期不进条目。
const dates = fs
  .readdirSync(REPORT_DIR)
  .filter((file) => /^\d{4}-\d{2}-\d{2}\.json$/.test(file))
  .map((file) => file.replace(/\.json$/, ""))
  .sort((a, b) => b.localeCompare(a));

const entries = [];
for (const date of dates) {
  const report = JSON.parse(fs.readFileSync(path.join(REPORT_DIR, `${date}.json`), "utf8"));
  if (!report || typeof report.date !== "string" || !Array.isArray(report.news) || !Array.isArray(report.githubHot)) {
    continue;
  }
  const counters = { news: 0, githubHot: 0, builderSignals: 0, demandSignals: 0 };
  const push = (kind, title, summary, source) => {
    counters[kind] += 1;
    const anchor = `${kind}-${counters[kind]}`;
    entries.push({
      date,
      kind,
      title: text(title),
      summary: clip(summary),
      source: text(source),
      link: `https://news.vortoy.com/report/${date}#${anchor}`,
      anchor,
    });
  };
  for (const item of report.news || []) push("news", item?.title, item?.summary, item?.source);
  for (const item of report.githubHot || []) push("githubHot", item?.name, item?.description, item?.source);
  for (const item of Array.isArray(report.builderSignals) ? report.builderSignals : []) {
    push("builderSignals", item?.title, item?.summary, item?.source);
  }
  for (const item of Array.isArray(report.demandSignals) ? report.demandSignals : []) {
    if (isNoisyDemand(item)) continue;
    push("demandSignals", item?.title, item?.summary, item?.source);
  }
}

// 与客户端一致：trim 后按空白切词，全部命中才算命中。
const words = raw.toLowerCase().split(/\s+/).filter(Boolean);
const short = raw.length < MIN_QUERY;
const hits = short
  ? []
  : entries.filter((entry) => {
      const haystack = `${entry.title} ${entry.summary}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    });

const payload = {
  query: raw,
  words,
  minLength: MIN_QUERY,
  short,
  total: entries.length,
  periods: dates.length,
  hitCount: hits.length,
  hits: hits.map((entry) => ({
    title: entry.title,
    link: entry.link,
    date: entry.date,
    kind: entry.kind,
  })),
};

console.log(JSON.stringify(payload, null, 2));
console.error(
  short
    ? `关键词 ${raw.length} 个字符 < ${MIN_QUERY}：客户端不发任何请求，命中 0 条`
    : `关键词「${raw}」命中 ${hits.length} 条（现算条目 ${entries.length} 条 / ${dates.length} 期）`
);
process.exit(0);

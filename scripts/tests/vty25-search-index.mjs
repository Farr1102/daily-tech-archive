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

// VTY-53：builderSignals 的展示派生同样是唯一实现，测试直接 import 真函数，不另写一份。
// Node 24 可直接加载 .ts（类型注解在加载时剥离）。
const { deriveBuilderDisplay, isBuilderEmptySource } = await import(
  pathToFileURL(path.join(REPO, "lib", "builder-display.ts")).href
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
// VTY-53：逐条记录 builder 的归档原文与派生结果（A 支也记，用于分支计数）。
const builderRows = [];
for (const date of dates) {
  const report = JSON.parse(fs.readFileSync(path.join(REPO, "daily-tech", `${date}.json`), "utf8"));
  const counters = { news: 0, githubHot: 0, builderSignals: 0, demandSignals: 0 };
  const push = (kind, title, summary, source, { clipSummary = true } = {}) => {
    counters[kind] += 1;
    const anchor = `${kind}-${counters[kind]}`;
    const link = `https://news.vortoy.com/report/${date}#${anchor}`;
    const text = summary || "";
    entries.push({
      date,
      kind,
      title,
      summary: clipSummary ? text.slice(0, 120) : text,
      source,
      link,
      anchor,
    });
  };
  for (const n of report.news || []) push("news", n.title || "", n.summary || "", n.source || "");
  for (const g of report.githubHot || []) push("githubHot", g.name || "", g.description || "", g.source || "");
  // VTY-53：builder 条目取派生输出（与报告页、索引同源）；A 支不渲染也不进索引。
  let builderOrdinal = 0;
  for (const b of report.builderSignals || []) {
    const display = deriveBuilderDisplay(b);
    const empty = isBuilderEmptySource(b);
    if (!empty) builderOrdinal += 1;
    builderRows.push({ date, ordinal: empty ? 0 : builderOrdinal, raw: b, display, empty });
    if (empty) continue;
    push("builderSignals", display.title, display.body, b.source || "", { clipSummary: false });
  }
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

// ================= VTY-53：AI Builders 标题与摘要派生 =================
// 派生规则见 PRD v1.2 §5.1，唯一实现在 lib/builder-display.ts；下面直接 import 真函数复算。
// 判据只覆盖 C 支（归档 summary trim 后非空），A/B 两支没有 base 可派生。

// 反事实变体：用来做反向自证（去掉 URL 排除 / 去掉小数点排除会怎样），
// 并逐条对照真函数，确保测试里的变体没有跑偏。
function deriveVariant(row, { skipUrl, skipDecimal }) {
  const raw = row.raw;
  let base = (typeof raw.summary === "string" ? raw.summary.trim() : "")
    || (typeof raw.title === "string" ? raw.title.trim() : "");
  base = base.replace(/\.\.\.$/, "").trim();
  if (!base) return { title: "", body: "", titleRaw: "", base, ellipsis: false };
  const ranges = [];
  let i = 0;
  while (i < base.length) {
    if (/\s/.test(base[i])) { i += 1; continue; }
    let j = i;
    while (j < base.length && !/\s/.test(base[j])) j += 1;
    const token = base.slice(i, j);
    if (/:\/\//.test(token) || /^https?$/i.test(token)) ranges.push([i, j]);
    i = j;
  }
  const inRange = (pos) => ranges.some(([a, b]) => pos >= a && pos < b);
  let cut = -1;
  for (let k = 0; k < base.length; k += 1) {
    const ch = base[k];
    if (!PUNCT.has(ch)) continue;
    if (skipUrl && inRange(k)) continue;
    if (skipDecimal && ch === "." && /\d/.test(base[k - 1] || "") && /\d/.test(base[k + 1] || "")) continue;
    cut = k + 1;
    break;
  }
  let ellipsis = false;
  if (cut > 0) {
    if (cut > 80) { cut = truncAtSpace(base, 80); ellipsis = true; }
  } else if (base.length > 80) {
    cut = truncAtSpace(base, 80); ellipsis = true;
  } else {
    cut = base.length;
  }
  const titleRaw = base.slice(0, cut);
  let rest = base.slice(cut);
  if (rest.startsWith(" ")) rest = rest.slice(1);
  return { title: titleRaw + (ellipsis ? "…" : ""), body: rest, titleRaw, base, ellipsis };
}
const PUNCT = new Set([".", "!", "?", "。", "！", "？"]);
function truncAtSpace(base, max) {
  if (base.length <= max) return base.length;
  const space = base.lastIndexOf(" ", max);
  return space > 0 ? space : max;
}

const builderTotal = builderRows.length;
const builderEmpty = builderRows.filter((row) => row.empty).length;
const cRows = builderRows.filter(
  (row) => typeof row.raw.summary === "string" && row.raw.summary.trim() !== "",
);
check(builderTotal === byKind.builderSignals + builderEmpty, `AC-03 索引 builder ${byKind.builderSignals} + A 支 ${builderEmpty} = 归档 ${builderTotal}`);

let dEllipsis = 0;
let dBodyEmpty = 0;
let dBodyNonEmpty = 0;
let dLossless = 0;
let dMaxLen = 0;
let dUrlSkipped = 0;
let dDecimalSkipped = 0;
let variantMatches = 0;
const altUrlTitles = [];
const altDecimalTitles = [];
const shippedDecimalTitles = [];
for (const row of cRows) {
  const d = row.display;
  if (d.ellipsis) dEllipsis += 1;
  if (d.body) dBodyNonEmpty += 1;
  else dBodyEmpty += 1;
  if (d.titleRaw + (d.skippedSpace ? " " : "") + d.body === d.base) dLossless += 1;
  if (d.title.length > dMaxLen) dMaxLen = d.title.length;
  if (/t\.co/.test(d.titleRaw) && d.ellipsis) dUrlSkipped += 1;

  const variant = deriveVariant(row, { skipUrl: true, skipDecimal: true });
  if (variant.title === d.title && variant.body === d.body) variantMatches += 1;

  // 首个句末标点是不是「数字之间的小数点」
  let first = -1;
  for (let k = 0; k < d.base.length; k += 1) {
    if (PUNCT.has(d.base[k])) { first = k; break; }
  }
  const isDecimalPoint = first > 0
    && d.base[first] === "."
    && /\d/.test(d.base[first - 1] || "")
    && /\d/.test(d.base[first + 1] || "");
  if (isDecimalPoint) {
    dDecimalSkipped += 1;
    shippedDecimalTitles.push(d.title);
    altDecimalTitles.push(deriveVariant(row, { skipUrl: true, skipDecimal: false }).title);
  }
  // 反向自证：不做 URL 跳过时，带短链的条目会被切在 t.co 里的点上
  const altUrl = deriveVariant(row, { skipUrl: false, skipDecimal: true });
  if (altUrl.ellipsis && /t\.co/.test(altUrl.titleRaw)) altUrlTitles.push(altUrl.title);
}

check(variantMatches === cRows.length, `AC-02 反事实变体与真函数逐条一致 ${variantMatches}/${cRows.length}`);
check(dLossless === cRows.length, `AC-02 逐字可还原 ${dLossless}/${cRows.length}（titleRaw + 跳过的那一个空格 + body = base）`);
check(dMaxLen <= 81, `AC-02 title 最长 ${dMaxLen} ≤ 81`);
check(dEllipsis + (cRows.length - dEllipsis) === cRows.length && dEllipsis > 0, `AC-02 带 … 的标题 ${dEllipsis} 条`);
check(dBodyNonEmpty + dBodyEmpty === cRows.length, `AC-02 body 非空 ${dBodyNonEmpty} + 空 ${dBodyEmpty} = ${cRows.length}`);
check(altUrlTitles.length === 0, `AC-02 反向自证：不做 URL 跳过时「带 … 且含 t.co」${altUrlTitles.length} 条（应为 0）`);
check(dDecimalSkipped > 0, `AC-02 小数点被跳过 ${dDecimalSkipped} 条`);
check(
  altDecimalTitles.filter((t) => /^(?:GPT-)?\d+\.$/.test(t)).length >= 2,
  `AC-02 反向自证：去掉小数点排除会出现 ${altDecimalTitles.filter((t) => /^(?:GPT-)?\d+\.$/.test(t)).length} 条退化标题（如 3. / GPT-5.）`,
);
check(
  shippedDecimalTitles.every((t) => !/^(?:GPT-)?\d+\.$/.test(t)),
  "AC-02 交付实现下这 24 条无退化标题",
);

// 交付快照的四个数（PRD v1.2 §1.5 / §AC-02 写死的基线）。归档增加后这四个数会变，
// 所以只在「快照仍是 610 条」时对表，其余情况只判上面的不变量。
if (cRows.length === 610) {
  check(dEllipsis === 243, `AC-02 带 … 的标题 ${dEllipsis} = 243`);
  check(dBodyNonEmpty === 458, `AC-02 body 非空 ${dBodyNonEmpty} = 458`);
  check(dBodyEmpty === 152, `AC-02 body 空 ${dBodyEmpty} = 152`);
  check(dUrlSkipped === 19, `AC-02 带 … 且截断点前含 t.co 的条数 ${dUrlSkipped} = 19`);
  check(dDecimalSkipped === 24, `AC-02 小数点被跳过 ${dDecimalSkipped} = 24`);
  check(dMaxLen === 81, `AC-02 title 最长 ${dMaxLen} = 81（80 字正文 + …）`);
}

// AC-02 三个写死的样例（PRD §AC-02 样例表）
const sampleOf = (date, ordinal) =>
  builderRows.find((row) => row.date === date && row.ordinal === ordinal);
const s1 = sampleOf("2026-12-11", 1);
const s2 = sampleOf("2026-12-11", 4);
const s3 = sampleOf("2026-08-11", 4);
check(
  s1 && s1.display.title === "you think you know what visual perception is and then you see the vision banana…"
    && s1.display.body === "examples here where you could honestly make a case for either directi",
  `AC-02 样例 2026-12-11#1 逐字相符`,
);
check(
  s2 && s2.display.title === "This is crazy https://t.co/J8YCkv746n" && s2.display.body === "",
  `AC-02 样例 2026-12-11#4 逐字相符（URL 里的点不算句末标点）`,
);
check(
  s3 && s3.display.title === "Usage limits have been reset for all paid ChatGPT Work and Codex users."
    && s3.display.body === "Happy Monday you all. Hope it is a fantastic week.",
  `AC-02 样例 2026-08-11#4 逐字相符`,
);

// ---- AC-01：报告页 builder 卡片不再重复显示同一段话 ----
const decodeHtml = (value) =>
  value
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
const stripTail = (value) => value.replace(/(?:…|\.\.\.)$/, "").trim();
let builderCards = 0;
let builderDuplicates = 0;
let builderCardsWithoutP = 0;
// 源文本自身把同一句写了两遍的条目：派生后 body 仍以 title 开头，但这不是「同一段话
// 显示两遍」的实现缺陷——去掉它就要删掉作者真写了的字符，与「逐字可还原」冲突。
// 判据：base 以「titleRaw + 一个空格 + titleRaw」开头（同一句紧接重复）。
const repeatedSource = [];
for (const date of dates) {
  const htmlPath = path.join(APP, "report", `${date}.html`);
  if (!fs.existsSync(htmlPath)) continue;
  const html = fs.readFileSync(htmlPath, "utf8");
  const cards = [...html.matchAll(/id="builderSignals-(\d+)"([\s\S]*?)<\/article>/g)];
  for (const card of cards) {
    builderCards += 1;
    const body = card[2];
    const h3 = (body.match(/<h3>([\s\S]*?)<\/h3>/) || [])[1] || "";
    const afterH3 = body.split("</h3>")[1] || "";
    const p = (afterH3.match(/<p>([\s\S]*?)<\/p>/) || [])[1];
    if (!p) { builderCardsWithoutP += 1; continue; }
    const T = stripTail(decodeHtml(h3));
    const P = stripTail(decodeHtml(p));
    if (T && P && (P.startsWith(T) || T.startsWith(P))) {
      builderDuplicates += 1;
      const row = builderRows.find(
        (r) => r.date === date && r.ordinal === Number(card[1]),
      );
      const base = row ? row.display.base : "";
      const titleRaw = row ? row.display.titleRaw : "";
      if (titleRaw && base.startsWith(`${titleRaw} ${titleRaw}`)) {
        repeatedSource.push(`${date}#builderSignals-${card[1]}`);
      }
    }
  }
}
check(builderCards === byKind.builderSignals, `AC-01 报告页 builder 卡片 ${builderCards} = 索引条目 ${byKind.builderSignals}`);
check(
  builderDuplicates - repeatedSource.length === 0,
  `AC-01 标题与摘要重复的卡片 ${builderDuplicates} 条，其中源文本自身重复 ${repeatedSource.length} 条（${repeatedSource.join("、")}），实现导致的重复 0 条（改动前 610）`,
);
check(
  repeatedSource.length === 0 || repeatedSource.length === 2,
  `AC-01 源文本自身重复的条目 ${repeatedSource.length} 条（交付快照应为 2）`,
);
check(
  builderCardsWithoutP === cRows.filter((row) => !row.display.body).length,
  `AC-01 无摘要行的卡片 ${builderCardsWithoutP} = 派生 body 为空的 ${cRows.filter((row) => !row.display.body).length} 条`,
);

// ---- AC-03：索引分片里的 builder 条目与派生函数逐字同源，锚点可解析 ----
const expectedByAnchor = new Map();
for (const row of builderRows) {
  if (row.empty) continue;
  expectedByAnchor.set(`${row.date}#builderSignals-${row.ordinal}`, row.display);
}
let builderShardItems = 0;
let builderShardMismatch = 0;
let builderAnchorDead = 0;
if (fs.existsSync(manifestPath)) {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  for (const shard of manifest.shards) {
    const shardPath = path.join(SEARCH_APP, `${shard.file}.body`);
    if (!fs.existsSync(shardPath)) continue;
    const data = JSON.parse(fs.readFileSync(shardPath, "utf8"));
    for (const item of data.items) {
      if (item.kind !== "builderSignals") continue;
      builderShardItems += 1;
      const expected = expectedByAnchor.get(`${item.date}#${item.anchor}`);
      if (!expected || item.title !== expected.title || item.summary !== expected.body) builderShardMismatch += 1;
      const htmlPath = path.join(APP, "report", `${item.date}.html`);
      const html = fs.existsSync(htmlPath) ? fs.readFileSync(htmlPath, "utf8") : "";
      if (!html.includes(`id="${item.anchor}"`)) builderAnchorDead += 1;
    }
  }
}
check(builderShardItems === byKind.builderSignals, `AC-03 分片 builder 条目 ${builderShardItems} = ${byKind.builderSignals}`);
check(builderShardMismatch === 0, `AC-03 分片 title/summary 与派生输出不一致 ${builderShardMismatch} 条`);
check(builderAnchorDead === 0, `AC-03 builder 锚点在报告页找不到 ${builderAnchorDead} 条`);

// A 支判据（真实数据 0 条，用合成条目验证分支本身）
check(isBuilderEmptySource({ title: "   ", summary: "" }) === true, "AC-03 A 支：summary 与 title 都空 → 不渲染不进索引");
check(isBuilderEmptySource({ title: "空白摘要 builder", summary: "   " }) === false, "AC-03 B 支：summary 空、title 非空 → 不算空源");
const bBranch = deriveBuilderDisplay({ title: "空白摘要 builder", summary: "   " });
check(bBranch.title === "空白摘要 builder" && bBranch.body === "", "AC-03 B 支：派生回退到归档 title、body 为空（页面渲染「暂无简介」）");

// ---- AC-03：关键词命中集合不丢（改动前 = title + clip(summary,120)，改动后 = 派生 title + body）----
const builderHit = (word, pick) => {
  const lower = word.toLowerCase();
  const hits = builderRows.filter((row) => pick(row).toLowerCase().includes(lower));
  return { items: hits.length, dates: new Set(hits.map((row) => row.date)) };
};
const oldText = (row) => `${row.raw.title || ""} ${(row.raw.summary || "").slice(0, 120)}`;
const newText = (row) => `${row.display.title} ${row.display.body}`;
for (const word of ["codex", "gemini", "t.co"]) {
  const before = builderHit(word, oldText);
  const after = builderHit(word, newText);
  const lost = [...before.dates].filter((d) => !after.dates.has(d));
  check(after.items >= before.items && lost.length === 0, `AC-03 ${word} 命中不丢：${before.items}→${after.items} 条、${before.dates.size}→${after.dates.size} 期，丢失 0`);
  if (cRows.length === 610) {
    const expected = { codex: [39, 30], gemini: [40, 31], "t.co": [281, 113] }[word];
    check(
      after.items === expected[0] && after.dates.size === expected[1],
      `AC-03 ${word} 现算 ${after.items} 条 / ${after.dates.size} 期 = ${expected[0]} / ${expected[1]}`,
    );
  }
}
// 全站口径：另外三类条目未动，builder 侧对这三个词命中 0，所以集合必须逐期不变。
const preChangeEntries = [];
for (const date of dates) {
  const report = JSON.parse(fs.readFileSync(path.join(REPO, "daily-tech", `${date}.json`), "utf8"));
  for (const b of report.builderSignals || []) {
    preChangeEntries.push({ date, kind: "builderSignals", title: b.title || "", summary: (b.summary || "").slice(0, 120) });
  }
}
const setOf = (list, word) => {
  const lower = word.toLowerCase();
  return new Set(
    list.filter((e) => `${e.title} ${e.summary}`.toLowerCase().includes(lower)).map((e) => e.date),
  );
};
for (const word of ["deepseek", "nano banana", "盘古"]) {
  const before = new Set([...setOf(entries, word)].filter((d) => !preChangeEntries.some((e) => e.date === d)));
  const beforeAll = setOf([...entries.filter((e) => e.kind !== "builderSignals"), ...preChangeEntries], word);
  const after = setOf(entries, word);
  const same = beforeAll.size === after.size && [...beforeAll].every((d) => after.has(d));
  check(same, `AC-03 全站口径 ${word} 命中 ${after.size} 期，改动前后集合一致（builder 侧命中 ${setOf(preChangeEntries, word).size} 期）`);
}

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

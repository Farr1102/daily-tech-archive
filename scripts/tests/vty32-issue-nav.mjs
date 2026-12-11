// VTY-32 AC-05 离线断言：日报页期次导航的图结构完整、无死链日期、首尾边界正确。
//
// 只读两处来源，全程不发起任何网络请求、不读源码字符串：
//   1) daily-tech/ 的归档文件名集合（136 期）；
//   2) .next/server/app/report/*.html 构建产物里 nav[aria-label="期次导航"] 的 <a href>。
//
// 用法：node scripts/tests/vty32-issue-nav.mjs
//   全通过 -> 打印 PASS 136/136，退出码 0
//   任一期导航图错（含把某期「下一期」改错一天）-> 退出码 1
//
// 负面测试（S2，改构建产物 HTML、不改归档）：把某产物 HTML 里一个 href 的日期改错，
// 本脚本的「href 日期在归档集合内」「方向正确」「图遍历闭合」任一断言会失败并退出 1；
// 还原产物 HTML 后退出 0。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = path.join(REPO, 'daily-tech');
const REPORT_DIR = path.join(REPO, '.next', 'server', 'app', 'report');

let pass = 0;
let fail = 0;
function check(condition, label) {
  if (condition) {
    pass++;
  } else {
    fail++;
    console.log(`FAIL ${label}`);
  }
}

// 来源 1：归档文件名集合（唯一真值）。
const archiveDates = fs
  .readdirSync(DIR)
  .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
  .map((name) => name.replace(/\.json$/, ''))
  .sort();
const archiveSet = new Set(archiveDates);
const firstDate = archiveDates[0]; // 最旧一期（2026-07-23）
const lastDate = archiveDates[archiveDates.length - 1]; // 最新一期（2026-12-09）

// 来源 2：构建产物日报页 HTML。
const products = fs
  .readdirSync(REPORT_DIR)
  .filter((name) => /^\d{4}-\d{2}-\d{2}\.html$/.test(name))
  .map((name) => name.replace(/\.html$/, ''))
  .sort();
const productSet = new Set(products);

// S3 双向对照：归档文件名集合与产物日期集合必须完全相同（无多无少）。
check(archiveSet.size === productSet.size, `归档 ${archiveSet.size} 期 vs 产物 ${productSet.size} 期`);
for (const d of archiveDates) check(productSet.has(d), `归档 ${d} 无对应产物`);
for (const d of products) check(archiveSet.has(d), `产物 ${d} 无对应归档`);

// 每期的导航图：older（更早）/ newer（更晚）/ home（全部日报）。
// 方向由 href 日期与本页日期相对大小判定（上一期=更早、下一期=更晚），不依赖文字。
const graph = new Map();
let periodsChecked = 0;

for (const date of products) {
  const html = fs.readFileSync(path.join(REPORT_DIR, `${date}.html`), 'utf8');
  // 去掉 script 后再匹配，避免 RSC flight payload 干扰（离线读产物，不是浏览器 DOM 查询）。
  const noScript = html.replace(/<script[\s\S]*?<\/script>/gi, '');
  const navMatch = noScript.match(
    /<nav\b[^>]*aria-label="期次导航"[^>]*>([\s\S]*?)<\/nav>/,
  );
  check(Boolean(navMatch), `${date} 缺 nav[aria-label="期次导航"]`);
  if (!navMatch) continue;

  const links = [...navMatch[1].matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)].map(
    (m) => ({ href: m[1], text: m[2].replace(/<!--[\s\S]*?-->/g, '').trim() }),
  );

  let home = 0;
  let older = 0;
  let newer = 0;
  let olderDate = null;
  let newerDate = null;

  for (const link of links) {
    if (link.href === '/') {
      home++;
      check(link.text.includes('全部日报'), `${date} 全部日报链接文字异常: ${link.text}`);
      continue;
    }
    const m = link.href.match(/^\/report\/(\d{4}-\d{2}-\d{2})$/);
    check(Boolean(m), `${date} 异常 href: ${link.href}`);
    if (!m) continue;
    const target = m[1];
    // 每个 href 的日期必须在归档集合内（不出现指向不存在日期的链接）。
    check(archiveSet.has(target), `${date} href 指向不存在的归档日期: ${target}`);
    if (target < date) {
      older++;
      olderDate = target;
      check(link.text.includes('上一期'), `${date} 上一期链接文字异常: ${link.text}`);
    } else if (target > date) {
      newer++;
      newerDate = target;
      check(link.text.includes('下一期'), `${date} 下一期链接文字异常: ${link.text}`);
    } else {
      check(false, `${date} href 指向本页: ${link.href}`);
    }
  }

  // 每期「全部日报」恰 1 个、older/newer 各 0 或 1。
  check(home === 1, `${date} 全部日报链接数=${home}`);
  check(older <= 1, `${date} 上一期链接数=${older}`);
  check(newer <= 1, `${date} 下一期链接数=${newer}`);
  // 缺方向只在首末期：最旧一期无上一期、最新一期无下一期。
  check(older === 0 ? date === firstDate : true, `${date} 非首期却缺上一期`);
  check(newer === 0 ? date === lastDate : true, `${date} 非末期却缺下一期`);
  check(older === 1 ? date !== firstDate : true, `${date} 首期却渲染了上一期`);
  check(newer === 1 ? date !== lastDate : true, `${date} 末期却渲染了下一期`);

  graph.set(date, { older: olderDate, newer: newerDate });
  periodsChecked++;
}

// 图遍历 A：从最新期沿「上一期」连续走，恰好访问全部 136 个不重复日期，落在首期。
const seen = new Set();
let cursor = lastDate;
let steps = 0;
while (cursor && steps <= archiveDates.length) {
  check(!seen.has(cursor), `沿上一期遍历出现重复日期: ${cursor}`);
  if (seen.has(cursor)) break;
  seen.add(cursor);
  steps++;
  cursor = graph.get(cursor)?.older ?? null;
}
check(seen.size === archiveDates.length, `沿上一期遍历访问 ${seen.size} 期，期望 ${archiveDates.length}`);
check(!cursor, `沿上一期遍历未止于首期，停在 ${cursor}`);

// 图遍历 B：从首期沿「下一期」反向走回，覆盖同样全部日期。
const seenBack = new Set();
let cursorBack = firstDate;
let stepsBack = 0;
while (cursorBack && stepsBack <= archiveDates.length) {
  check(!seenBack.has(cursorBack), `沿下一期遍历出现重复日期: ${cursorBack}`);
  if (seenBack.has(cursorBack)) break;
  seenBack.add(cursorBack);
  stepsBack++;
  cursorBack = graph.get(cursorBack)?.newer ?? null;
}
check(seenBack.size === archiveDates.length, `沿下一期遍历访问 ${seenBack.size} 期，期望 ${archiveDates.length}`);
check(!cursorBack, `沿下一期遍历未止于末期，停在 ${cursorBack}`);

console.log(`期数核对 ${periodsChecked}/${products.length}，双向遍历 ${seen.size}/${seenBack.size}`);
if (fail === 0) {
  console.log(`PASS ${periodsChecked}/${products.length}`);
  process.exit(0);
}
console.error(`FAIL：${fail} 项断言失败`);
process.exit(1);

#!/usr/bin/env node
/**
 * VTY-29 / AC-09 离线检查脚本。
 *
 * 只读构建产物：feed（.next/server/app/feed.xml.body）、sitemap（sitemap.xml.body）、
 * 首页与 134 个日报页 HTML。不读源码字符串、不联网。
 *
 * 「日期集合与顺序与 AC-02 同一函数口径 getReportSummaries().slice(0,30) 逐条一致」
 * 的落地口径：本脚本不另取 daily-tech/*.json 自行计算，而是以构建产物 sitemap 的
 * report loc 序列作为该函数口径在本次构建中的固化快照（sitemap 由 getArchiveStats()
 * 派生，与 getReportSummaries() 同源，见 lib/site.ts 与 VTY-18 的同源约定）。
 * feed 的 30 条 item 日期必须逐条等于 sitemap report loc 的前 30 条（降序）。
 *
 * 退出码：全部通过 0；任一失败非 0（1）并打印失败项。
 */
import fs from "node:fs";
import path from "node:path";

const APP_DIR = path.join(process.cwd(), ".next", "server", "app");
const FEED_PATH = path.join(APP_DIR, "feed.xml.body");
const SITEMAP_PATH = path.join(APP_DIR, "sitemap.xml.body");
const HOME_PATH = path.join(APP_DIR, "index.html");
const REPORT_DIR = path.join(APP_DIR, "report");
const SITE_ORIGIN = "https://news.vortoy.com";
const FEED_HREF = `${SITE_ORIGIN}/feed.xml`;
const ITEM_COUNT = 30;

let pass = 0;
const failures = [];
function check(condition, label, detail = "") {
  if (condition) {
    pass += 1;
  } else {
    failures.push(`${label}${detail ? ` :: ${detail}` : ""}`);
  }
}
function read(file) {
  return fs.readFileSync(file, "utf8");
}
function decodeXml(value) {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}
function tagValues(xml, tag) {
  const out = [];
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "g");
  let m;
  while ((m = re.exec(xml))) out.push(decodeXml(m[1]).trim());
  return out;
}
function firstTag(xml, tag) {
  const values = tagValues(xml, tag);
  return values.length ? values[0] : undefined;
}

function main() {
  for (const file of [FEED_PATH, SITEMAP_PATH, HOME_PATH]) {
    check(fs.existsSync(file), `产物存在 ${path.relative(process.cwd(), file)}`);
  }
  if (failures.length) {
    report();
    return;
  }

  const feed = read(FEED_PATH);
  const sitemap = read(SITEMAP_PATH);
  const home = read(HOME_PATH);

  // ---- feed 基本合法性 ----
  check(!feed.startsWith("\uFEFF"), "feed 无 BOM");
  check(feed.startsWith('<?xml version="1.0" encoding="UTF-8"?>'), "feed XML 声明 UTF-8");
  check(/<rss version="2\.0">[\s\S]*<\/rss>/.test(feed), "根元素 rss version=2.0");
  check(!/<script[\s>]/i.test(feed), "feed 内 <script 计数 0", (feed.match(/<script[\s>]/gi) || []).length);
  const channelTitle = firstTag(feed, "title");
  const channelLink = firstTag(feed, "link");
  const channelDescription = channelDescriptionFromChannel(feed);
  check(Boolean(channelTitle), "channel title 非空", channelTitle);
  check(channelLink === SITE_ORIGIN, "channel link = SITE_URL", channelLink);
  check(Boolean(channelDescription), "channel description 非空", String(channelDescription).slice(0, 40));
  check(firstTag(feed, "language") === "zh-cn", "language=zh-cn", firstTag(feed, "language"));

  // ---- item 数量与集合 ----
  const items = [...feed.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
  check(items.length === ITEM_COUNT, `item 恰 ${ITEM_COUNT}`, `实际 ${items.length}`);
  const itemTitles = items.map((it) => firstTag(it, "title"));
  const itemLinks = items.map((it) => firstTag(it, "link"));
  const itemDescriptions = items.map((it) => firstTag(it, "description"));
  const guids = items.map((it) => {
    const guid = it.match(/<guid isPermaLink="true">([\s\S]*?)<\/guid>/);
    return guid ? decodeXml(guid[1]).trim() : undefined;
  });
  check(new Set(itemLinks).size === itemLinks.length, "link 无重复");
  check(new Set(guids).size === guids.length, "guid 无重复");
  check(guids.every((g, i) => g === itemLinks[i]), "每条 guid == link 且 isPermaLink=true");
  check(itemLinks.every((l) => l && /^https:\/\//.test(l) && !l.endsWith("/")), "link 绝对地址且无尾斜杠");

  // ---- 与 sitemap（AC-02 同一函数口径的构建快照）比对 ----
  const sitemapReportLocs = [...sitemap.matchAll(/<loc>([^<]*\/report\/\d{4}-\d{2}-\d{2})<\/loc>/g)].map(
    (m) => m[1],
  );
  const expectedTop = sitemapReportLocs.slice(0, ITEM_COUNT);
  const actualTop = itemLinks;
  check(
    actualTop.length === expectedTop.length && actualTop.every((v, i) => v === expectedTop[i]),
    `item link 日期集合与顺序 == getReportSummaries().slice(0,30)（sitemap 同源快照）`,
    `首 ${actualTop[0]} / 末 ${actualTop[actualTop.length - 1]}`,
  );
  check(actualTop[0] === `${SITE_ORIGIN}/report/2026-12-09`, "首条 2026-12-09");
  check(actualTop[actualTop.length - 1] === `${SITE_ORIGIN}/report/2026-11-09`, "末条 2026-11-09");
  const sitemapLocSet = new Set([...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));
  check(
    itemLinks.filter((l) => sitemapLocSet.has(l)).length === ITEM_COUNT,
    `30 条 link 与 sitemap loc 交集 = ${ITEM_COUNT}`,
  );

  // ---- title/description 与页面逐字一致 ----
  let titleMatches = 0;
  let descMatches = 0;
  for (let i = 0; i < itemLinks.length; i += 1) {
    const date = itemLinks[i].split("/report/")[1];
    const reportHtmlPath = path.join(REPORT_DIR, `${date}.html`);
    if (!fs.existsSync(reportHtmlPath)) continue;
    const html = read(reportHtmlPath);
    const pageTitleTag = html.match(/<title>([\s\S]*?)<\/title>/);
    const pageTitle = pageTitleTag ? decodeXml(pageTitleTag[1]).trim() : undefined;
    const pageDescTag = html.match(/<meta name="description" content="([^"]*)"/);
    const pageDesc = pageDescTag ? decodeXml(pageDescTag[1]).trim() : undefined;
    if (pageTitle === itemTitles[i]) titleMatches += 1;
    if (pageDesc === itemDescriptions[i]) descMatches += 1;
  }
  check(titleMatches === ITEM_COUNT, `30 条 title 与页面 <title> 逐字相同`, `${titleMatches}/${ITEM_COUNT}`);
  check(descMatches === ITEM_COUNT, `30 条 description 与页面 meta description 逐字相同`, `${descMatches}/${ITEM_COUNT}`);
  check(itemDescriptions.every((d) => d.length >= 30 && d.length <= 160), "description 长度 30-160");

  // ---- 时间字段 ----
  const lastBuildDate = firstTag(feed, "lastBuildDate");
  check(Boolean(lastBuildDate), "channel lastBuildDate 非空", lastBuildDate);
  const pubDates = items.map((it) => firstTag(it, "pubDate"));
  check(pubDates.every((p) => /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} \+0800$/.test(p || "")), "30 条 pubDate 为 RFC822 +0800");
  check(pubDates.every((p) => p === lastBuildDate || Boolean(p)), "pubDate 均非空");
  check(lastBuildDate === pubDates[0], "lastBuildDate == 最新一条 pubDate", `${lastBuildDate} vs ${pubDates[0]}`);

  // ---- head 注入：135 页各恰 1 条 alternate ----
  const altRegex = /<link[^>]*rel="alternate"[^>]*type="application\/rss\+xml"[^>]*href="https:\/\/news\.vortoy\.com\/feed\.xml"[^>]*\/?>|<link[^>]*type="application\/rss\+xml"[^>]*rel="alternate"[^>]*href="https:\/\/news\.vortoy\.com\/feed\.xml"[^>]*\/?>/g;
  let headPagesOk = 0;
  const homeAlt = (home.match(altRegex) || []).length;
  check(homeAlt === 1, "首页 head alternate 恰 1 条", `实际 ${homeAlt}`);
  if (homeAlt === 1) headPagesOk += 1;
  const reportDates = fs
    .readdirSync(REPORT_DIR)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.html$/.test(f))
    .map((f) => f.replace(/\.html$/, ""));
  check(reportDates.length === 134, `日报页 HTML 数 134`, `实际 ${reportDates.length}`);
  let reportAltOk = 0;
  for (const date of reportDates) {
    const html = read(path.join(REPORT_DIR, `${date}.html`));
    const head = html.slice(0, html.indexOf("</head>") > -1 ? html.indexOf("</head>") : html.length);
    if ((head.match(altRegex) || []).length === 1) reportAltOk += 1;
  }
  check(reportAltOk === 134, `134 个日报页 head alternate 各恰 1 条`, `实际 ${reportAltOk}/134`);
  check(headPagesOk + reportAltOk === 135, `共 135 页 head 各恰 1 条 alternate`, `${headPagesOk + reportAltOk}`);

  // ---- feed 体积 ----
  check(Buffer.byteLength(feed, "utf8") <= 150 * 1024, "feed <= 150 KB", `${Buffer.byteLength(feed, "utf8")} B`);

  report();
}

function channelDescriptionFromChannel(feed) {
  const channel = feed.match(/<channel>([\s\S]*?)<item>/);
  if (!channel) return undefined;
  return firstTag(channel[1], "description");
}

function report() {
  console.log(`PASS=${pass} FAIL=${failures.length}`);
  for (const failure of failures) console.log(`FAIL ${failure}`);
  console.log("DONE feed offline check");
  process.exitCode = failures.length ? 1 : 0;
}

main();

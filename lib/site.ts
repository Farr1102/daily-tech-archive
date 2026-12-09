import { formatDate, getReportArchive, getReportSummaries } from "@/lib/reports";

export const SITE_URL = "https://news.vortoy.com";
export const SITE_NAME = "Daily Tech Archive";
export const SITEMAP_URL = `${SITE_URL}/sitemap.xml`;

/** 描述长度口径按 JS String.length，验收区间 30-160。 */
export const DESCRIPTION_MIN_LENGTH = 30;
export const DESCRIPTION_MAX_LENGTH = 160;
/** 标题长度上限。 */
export const TITLE_MAX_LENGTH = 60;

/** 规范地址与 og:url 的唯一来源，两处必须逐字相同。 */
export function canonicalUrl(path: string) {
  return `${SITE_URL}${path}`;
}

export function reportCanonicalUrl(date: string) {
  return canonicalUrl(`/report/${date}`);
}

/**
 * 归档统计（VTY-18）。
 *
 * 首页描述的「已收录 N 期」、首页归档列表行数、sitemap 的 loc 条数
 * 全部从 getReportArchive() 派生，三者同源，不会分叉。
 */
export function getArchiveStats() {
  const archive = getReportArchive();
  const summaries = getReportSummaries();

  return {
    summaries,
    dates: archive.dates,
    /** 首页实际渲染的归档行数。 */
    total: summaries.length,
    /** 与 total 同源，都取能解析成功的归档日期数。 */
    archiveCount: archive.dates.length,
    /** 解析失败的归档，构建期需留可见记录。 */
    broken: archive.broken,
    latest: summaries[0],
  };
}

/** 首页标题，与日报页标题措辞不同。 */
export function homeTitle() {
  return `${SITE_NAME} · 每日科技新闻与 GitHub 热点归档`;
}

/** 首页描述：归档总数 + 最近一期日期 + 站点名。 */
export function homeDescription() {
  const { total, latest } = getArchiveStats();
  const latestDate = latest ? formatDate(latest.date) : "暂无";

  return `每日科技新闻与 GitHub 热点日报归档（${SITE_NAME}），已收录 ${total} 期，最新一期 ${latestDate}`;
}

/** 日报页标题，日期写法与该页 H1 逐字相同。 */
export function reportTitle(date: string) {
  return `${formatDate(date)} 科技日报 · ${SITE_NAME}`;
}

/**
 * 日报页描述：日期 + 首条新闻标题，截断后仍保留标题前缀。
 * 每期日期唯一，因此描述天然唯一。
 */
export function reportDescription(date: string, firstNewsTitle?: string, newsCount = 0, githubCount = 0) {
  const head = `${formatDate(date)} 科技日报：`;
  const title = (firstNewsTitle || "").replace(/\s+/g, " ").trim();
  const body = title || "科技新闻与 GitHub 热点归档摘要";

  if (head.length + body.length >= DESCRIPTION_MIN_LENGTH) {
    const budget = DESCRIPTION_MAX_LENGTH - head.length - 1;
    const trimmed =
      body.length > budget ? `${body.slice(0, Math.max(budget, 1)).trimEnd()}…` : body;

    return `${head}${trimmed}`;
  }

  // 标题过短时补当期条数，保证长度仍在验收区间内。
  const suffix = `，本期 ${newsCount} 条科技新闻与 ${githubCount} 个 GitHub 热点`;
  const budget = DESCRIPTION_MAX_LENGTH - head.length - suffix.length - 1;
  const trimmed =
    body.length > budget ? `${body.slice(0, Math.max(budget, 1)).trimEnd()}…` : body;

  return `${head}${trimmed}${suffix}`;
}

/**
 * 归档 generatedAt 到带 +08:00 偏移的 ISO 时间。
 * 兼容归档里的两种写法（2026/07/23 19:23:38 与 2026-12-09 11:30:13），
 * 均不带时区偏移，按归档自带 timezone 字段 Asia/Shanghai 解释。
 */
export function generatedAtToIso(value?: string) {
  if (!value) return undefined;

  const matched = value
    .trim()
    .match(/^(\d{4})[-/](\d{2})[-/](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!matched) return undefined;

  const [, year, month, day, hour, minute, second = "00"] = matched;
  const timestamp = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`);
  if (Number.isNaN(timestamp.getTime())) return undefined;

  return `${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`;
}

const RFC822_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const RFC822_MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * 把 generatedAtToIso 的输出（YYYY-MM-DDTHH:mm:ss+08:00）转成 RFC 822（+0800）。
 * 直接按 +08:00 固定时区拼装，保证与 sitemap 的 lastmod 表示同一时刻（秒级相等），
 * 且保留数字时区 +0800（RFC 822 合法，避免阅读器按本地时区误解）。
 * 解析不出时返回 undefined，调用方据此跳过该条，不输出非法时间。
 */
export function isoToRfc822(iso?: string): string | undefined {
  if (!iso) return undefined;
  const matched = iso.match(
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+08:00$/,
  );
  if (!matched) return undefined;

  const [, year, month, day, hour, minute, second] = matched;
  const timestamp = new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}+08:00`);
  if (Number.isNaN(timestamp.getTime())) return undefined;

  // 星期按日历日期本身算（不是 UTC 时刻），否则凌晨的 +08:00 会被算成前一天。
  // 取该日期的 00:00Z 只为拿到正确星期，与具体时刻和时区无关。
  const weekday = RFC822_WEEKDAYS[new Date(`${year}-${month}-${day}T00:00:00Z`).getUTCDay()];
  const monthName = RFC822_MONTHS[Number(month) - 1];
  return `${weekday}, ${day} ${monthName} ${year} ${hour}:${minute}:${second} +0800`;
}

/**
 * 归档 generatedAt 直出 RFC 822（+0800），feed 的 pubDate 唯一出口。
 * 内部复用 generatedAtToIso，与 sitemap 同一解析口径，不重复解析逻辑。
 */
export function generatedAtToRfc822(value?: string): string | undefined {
  return isoToRfc822(generatedAtToIso(value));
}

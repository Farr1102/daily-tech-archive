import fs from "node:fs";
import path from "node:path";
// @ts-expect-error lib/demand-noise.mjs 是纯 JS 共享模块，webpack 可解析，但 allowJs=false 下无 TS 声明。
import { isNoisyDemand } from "@/lib/demand-noise";

export type RelatedReport = {
  title: string;
  link?: string;
  source?: string;
  date?: string;
  score?: number;
  bigram?: number;
  keyword?: number;
  entity?: number;
  reason?: string;
  topics?: string[];
};

export type NewsItem = {
  title: string;
  link?: string;
  summary?: string;
  date?: string;
  source?: string;
  lang?: string;
  related?: RelatedReport[];
};

export type GithubHotItem = {
  name: string;
  url?: string;
  description?: string;
  chineseMeaning?: string;
  language?: string;
  stars?: string;
  starsToday?: string;
  source?: string;
};

export type FilterStatItem = {
  source?: string;
  title?: string;
  link?: string;
  reason?: string;
  removed?: string[];
};

export type FilterStats = {
  promo?: {
    count?: number;
    bySource?: Record<string, number>;
    items?: FilterStatItem[];
  };
  boilerplate?: {
    count?: number;
    bySource?: Record<string, number>;
    items?: FilterStatItem[];
  };
};

export type DailyReport = {
  date: string;
  generatedAt?: string;
  timezone?: string;
  newsCount?: number;
  githubCount?: number;
  news: NewsItem[];
  githubHot: GithubHotItem[];
  sourceWarnings?: string[];
  sourceCounts?: Record<string, number>;
  sourcesUsed?: number;
  availableSources?: number;
  relaxedPerSourceCap?: boolean;
  filterStats?: FilterStats;
};

export type ReportSummary = {
  date: string;
  generatedAt?: string;
  newsCount: number;
  githubCount: number;
  // VTY-31：首页四类内容计数与日报页同源，来自同一份归档摘要。
  builderCount: number;
  demandCount: number;
  firstNewsTitle?: string;
  firstGithubName?: string;
};

const REPORT_DIR = path.join(process.cwd(), "daily-tech");

function isReport(value: unknown): value is DailyReport {
  const report = value as DailyReport;
  return Boolean(
    report &&
      typeof report.date === "string" &&
      Array.isArray(report.news) &&
      Array.isArray(report.githubHot),
  );
}

function reportPath(date: string) {
  return path.join(REPORT_DIR, `${date}.json`);
}

// 归档文件名过滤：只认日期命名的 json。
// daily-tech/.push-request.json 这类非日期命名的本地遗留文件因此被排除，
// 不计入任何对外数字（VTY-18）。
const REPORT_FILE_PATTERN = /^\d{4}-\d{2}-\d{2}\.json$/;

/** 归档文件名列表，对外日期集合的候选。 */
export function getReportDates() {
  if (!fs.existsSync(REPORT_DIR)) return [];

  return fs
    .readdirSync(REPORT_DIR)
    .filter((fileName) => REPORT_FILE_PATTERN.test(fileName))
    .map((fileName) => fileName.replace(/\.json$/, ""))
    .sort((a, b) => b.localeCompare(a));
}

/** 解析失败的归档记录，供构建期留痕。 */
export type BrokenReport = {
  date: string;
  reason: string;
};

export type ReportArchive = {
  /** 能解析成功的归档日期（倒序），对外数字的统一来源。 */
  dates: string[];
  /** 解析失败的归档，构建期需要留可见记录。 */
  broken: BrokenReport[];
};

let archiveCache: ReportArchive | null = null;

/**
 * 对外数字的唯一来源（VTY-18）。
 *
 * 首页描述的「已收录 N 期」、sitemap 的 loc 条数、首页归档列表行数
 * 一律从这里的 dates 派生，避免三者各自取数而分叉。
 *
 * 判定规则：取「文件名匹配日期格式且内容能通过 isReport() 校验」的归档日期集合。
 * 解析失败的那期不进任何对外数字——sitemap 的职责是告诉爬虫「哪些日期有可索引的页面」，
 * 一期渲染不出内容的归档放进 sitemap 等于给出打不开的链接；首页期数同理，
 * 写进描述却没有对应列表条目，用户点进去找不到。
 * 失败不静默吞掉，由 broken 列出，构建期打印出来。
 */
export function getReportArchive(): ReportArchive {
  if (archiveCache) return archiveCache;

  const broken: BrokenReport[] = [];
  const dates: string[] = [];

  for (const date of getReportDates()) {
    const report = getReport(date);
    if (report) {
      dates.push(date);
      continue;
    }

    let reason = "内容校验未通过";
    try {
      const raw = fs.readFileSync(reportPath(date), "utf8");
      const parsed = JSON.parse(raw);
      reason = "缺少 date 字段或 news/githubHot 不是数组";
      if (parsed && typeof parsed === "object") {
        const missing: string[] = [];
        if (typeof parsed.date !== "string") missing.push("date");
        if (!Array.isArray(parsed.news)) missing.push("news");
        if (!Array.isArray(parsed.githubHot)) missing.push("githubHot");
        if (missing.length) reason = `缺少字段 ${missing.join(", ")}`;
      }
    } catch {
      reason = "JSON 解析失败";
    }
    broken.push({ date, reason });
  }

  archiveCache = { dates, broken };
  return archiveCache;
}

export function getReport(date: string) {
  const filePath = reportPath(date);
  if (!fs.existsSync(filePath)) return null;

  try {
    const report = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return isReport(report) ? report : null;
  } catch {
    return null;
  }
}

export function getAllReports() {
  // 与 getReportArchive() 同源：只取能解析成功的归档。
  return getReportArchive()
    .dates.map((date) => getReport(date))
    .filter((report): report is DailyReport => Boolean(report));
}

export function getReportSummaries(): ReportSummary[] {
  return getAllReports().map((report) => {
    // VTY-31：归档 JSON 里这两个字段是可选的旧期没有键，按无键记 0；
    // demand 与日报页共用 isNoisyDemand 过滤，绝不返回未过滤的 581。
    const withSignals = report as typeof report & {
      builderSignals?: unknown[];
      demandSignals?: unknown[];
    };
    return {
      date: report.date,
      generatedAt: report.generatedAt,
      newsCount: report.newsCount ?? report.news.length,
      githubCount: report.githubCount ?? report.githubHot.length,
      builderCount: Array.isArray(withSignals.builderSignals) ? withSignals.builderSignals.length : 0,
      demandCount: Array.isArray(withSignals.demandSignals)
        ? withSignals.demandSignals.filter((item) => !isNoisyDemand(item)).length
        : 0,
      firstNewsTitle: report.news[0]?.title,
      firstGithubName: report.githubHot[0]?.name,
    };
  });
}

export function sourceDistribution(report: DailyReport): string {
  const counts = new Map<string, number>();
  for (const item of report.news) {
    const source = item.source || "未知来源";
    counts.set(source, (counts.get(source) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([source, count]) => `${source} ${count}`)
    .join(" · ");
}

export function formatDate(date: string) {
  const parsed = new Date(`${date}T00:00:00+08:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "Asia/Shanghai",
  }).format(parsed);
}

export function formatDateTime(value?: string) {
  if (!value) return "";
  // Older reports omit the offset and store Beijing local time.
  const timestamp = value.replace(
    /^(\d{4})[-/](\d{2})[-/](\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/,
    "$1-$2-$3T$4+08:00",
  );
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Shanghai",
  }).format(parsed);
}

export function githubMarkdownUrl(date: string) {
  return `https://github.com/Farr1102/daily-tech-archive/blob/main/daily-tech/${date}.md`;
}

export function githubJsonUrl(date: string) {
  return `https://github.com/Farr1102/daily-tech-archive/blob/main/daily-tech/${date}.json`;
}

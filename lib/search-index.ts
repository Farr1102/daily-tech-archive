import { createHash } from "node:crypto";
import { getAllReports, getReportArchive } from "@/lib/reports";
// @ts-expect-error lib/demand-noise.mjs 是纯 JS 共享模块，webpack 可解析，但 allowJs=false 下无 TS 声明。
import { isNoisyDemand } from "@/lib/demand-noise";
import { deriveBuilderDisplay, isBuilderEmptySource } from "@/lib/builder-display";

/**
 * VTY-25 构建期检索索引（唯一生成逻辑）。
 *
 * 只读归档，不联网、不做服务端检索（PRD §5.1）。索引条目与日报页渲染同构：
 * demandSignals 套同一个 isNoisyDemand 过滤，锚点按过滤后顺序连续编号，
 * 与 app/report/[date]/page.tsx 的 {kind}-{index} 逐字一致。
 */

export const SEARCH_INDEX_KINDS = ["news", "githubHot", "builderSignals", "demandSignals"] as const;
export type SearchKind = (typeof SEARCH_INDEX_KINDS)[number];

export type SearchEntry = {
  date: string;
  kind: SearchKind;
  title: string;
  summary: string;
  source: string;
  link: string;
  anchor: string;
};

export type SearchShardMeta = {
  month: string;
  file: string;
  count: number;
  /** 分片正文的 sha256（十六进制前 16 位），供清单校验与缓存失效。 */
  hash: string;
};

export type SearchManifest = {
  generatedAt: string;
  total: number;
  shards: SearchShardMeta[];
};

export type SearchShard = {
  month: string;
  count: number;
  items: SearchEntry[];
};

/** 摘要截断长度。githubHot 只用 description 本体、不拼 chineseMeaning 前缀：
 *  DeepSeek 在 08-16/08-17/12-05/12-10 的 description 位置 80–102，若拼前缀再截 120
 *  会被挤出，AC-02 的日期集合会漏 4 期；description-only + 120 字时命中集合与
 *  grep -ril deepseek 的现算集合完全一致，且单片 gzip ≤100 KB（实测最大 97,961 B）。 */
const SUMMARY_LENGTH = 120;

function clip(value: unknown): string {
  return typeof value === "string" ? value.slice(0, SUMMARY_LENGTH) : "";
}

/** 从一份归档生成条目，四类顺序与日报页一致。demandSignals 先过滤噪音再编号。 */
function entriesOfReport(report: ReturnType<typeof getAllReports>[number]): SearchEntry[] {
  const date = report.date;
  const out: SearchEntry[] = [];
  let counters: Record<SearchKind, number> = {
    news: 0,
    githubHot: 0,
    builderSignals: 0,
    demandSignals: 0,
  };

  const push = (kind: SearchKind, title: string, summary: string, source: string) => {
    counters[kind] += 1;
    const anchor = `${kind}-${counters[kind]}`;
    out.push({
      date,
      kind,
      title,
      summary,
      source,
      link: `https://news.vortoy.com/report/${date}#${anchor}`,
      anchor,
    });
  };

  for (const item of report.news) {
    push("news", typeof item.title === "string" ? item.title : "", clip(item.summary), item.source || "");
  }
  for (const item of report.githubHot) {
    // 只用 description 本体，理由见 SUMMARY_LENGTH 注释。
    push(
      "githubHot",
      typeof item.name === "string" ? item.name : "",
      clip(item.description),
      item.source || "",
    );
  }
  const withSignals = report as typeof report & {
    builderSignals?: unknown[];
    demandSignals?: unknown[];
  };
  if (Array.isArray(withSignals.builderSignals)) {
    for (const raw of withSignals.builderSignals) {
      const item = (raw || {}) as Record<string, unknown>;
      // VTY-53：title/summary 取自派生函数的输出（与报告页同源），不再搬归档的重复两截。
      // A 支（summary 与 title 都空）在报告页不渲染，索引若收录会指向不存在的锚点，跳过。
      if (isBuilderEmptySource(item)) continue;
      const display = deriveBuilderDisplay(item);
      // 不 clip：派生 body 已是原文剩余部分，再截 120 会破坏「逐字等于派生输出」。
      push("builderSignals", display.title, display.body, typeof item.source === "string" ? item.source : "");
    }
  }
  if (Array.isArray(withSignals.demandSignals)) {
    for (const raw of withSignals.demandSignals.filter((item) => !isNoisyDemand(item))) {
      const item = (raw || {}) as Record<string, unknown>;
      push(
        "demandSignals",
        typeof item.title === "string" ? item.title : "",
        clip(item.summary),
        typeof item.source === "string" ? item.source : "",
      );
    }
  }
  return out;
}

let entriesCache: SearchEntry[] | null = null;

/** 全量索引条目（按归档倒序，同 getReportArchive().dates）。供分片与测试复用。 */
export function getAllSearchEntries(): SearchEntry[] {
  if (entriesCache) return entriesCache;
  const out: SearchEntry[] = [];
  for (const report of getAllReports()) out.push(...entriesOfReport(report));
  entriesCache = out;
  return out;
}

/** 拆出有条目的月份（升序），空月份不产出分片。 */
export function getSearchMonths(): string[] {
  const months = new Set<string>();
  for (const entry of getAllSearchEntries()) months.add(entry.date.slice(0, 7));
  return [...months].sort();
}

function stableHash(value: string): string {
  // 清单里的内容哈希；取 sha256 前 16 位十六进制。
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

/** 某月分片。未知月份返回 null（route 据此 notFound）。 */
export function getSearchShard(month: string): SearchShard | null {
  if (!/^\d{4}-\d{2}$/.test(month)) return null;
  const items = getAllSearchEntries().filter((entry) => entry.date.startsWith(`${month}-`));
  if (!items.length) return null;
  return { month, count: items.length, items };
}

/** 分片文件名（与清单 file 字段、route 动态段一致）。 */
export function shardFileName(month: string): string {
  return `index-${month}.json`;
}

/** 清单：只含月份、条目数、分片路径与内容摘要，体积极小。 */
export function getSearchManifest(): SearchManifest {
  const entries = getAllSearchEntries();
  const shards: SearchShardMeta[] = [];
  for (const month of getSearchMonths()) {
    const items = entries.filter((entry) => entry.date.startsWith(`${month}-`));
    const file = shardFileName(month);
    // 哈希对分片正文取，与线上分片逐字对应，供客户端/QA 校验缓存是否过期。
    const hash = stableHash(JSON.stringify({ month, count: items.length, items }));
    shards.push({ month, file, count: items.length, hash });
  }
  // generatedAt 取归档最新一期的生成时间，保持跨构建确定（同一归档同一值）。
  const latest = getAllReports()[0];
  return {
    generatedAt: latest?.generatedAt || "",
    total: entries.length,
    shards,
  };
}

/** 供构建期打印核对：四类计数 + 总量 + 归档期数。 */
export function getSearchBuildStats() {
  const entries = getAllSearchEntries();
  const byKind: Record<SearchKind, number> = {
    news: 0,
    githubHot: 0,
    builderSignals: 0,
    demandSignals: 0,
  };
  for (const entry of entries) byKind[entry.kind] += 1;
  return {
    periods: getReportArchive().dates.length,
    byKind,
    total: entries.length,
    months: getSearchMonths(),
  };
}

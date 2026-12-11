import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  formatDate,
  formatDateTime,
  getReport,
  getReportDates,
  githubJsonUrl,
  githubMarkdownUrl,
  sourceDistribution,
} from "@/lib/reports";
import { canonicalUrl, reportCanonicalUrl, reportDescription, reportTitle } from "@/lib/site";
// @ts-expect-error lib/demand-noise.mjs 是纯 JS 共享模块，webpack 可解析，但 allowJs=false 下无 TS 声明。
import { isNoisyDemand } from "@/lib/demand-noise";
import { deriveBuilderDisplay, isBuilderEmptySource } from "@/lib/builder-display";

type BuilderSignal = {
  title?: string;
  summary?: string;
  link?: string;
  source?: string;
  author?: string;
  date?: string;
};

type DemandSignal = {
  title?: string;
  summary?: string;
  link?: string;
  source?: string;
  date?: string;
  score?: number;
  demandType?: string;
  opportunity?: string;
};

const externalLinkProps = {
  target: "_blank",
  rel: "noopener noreferrer",
};

// 摘要判空只按 trim 后是否有字符算：全空白的摘要等同于没有摘要，
// 否则会渲染出一个空的 <p>，在页面上留下一条看不见的空行。
const hasSummaryText = (value?: string | null): value is string =>
  typeof value === "string" && value.trim().length > 0;

type PageProps = {
  params: Promise<{ date: string }>;
};

export function generateStaticParams() {
  return getReportDates().map((date) => ({ date }));
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { date } = await params;
  const report = getReport(date);
  if (!report) return {};

  const title = reportTitle(report.date);
  const description = reportDescription(
    report.date,
    report.news[0]?.title,
    report.news.length,
    report.githubHot.length,
  );
  const canonical = reportCanonicalUrl(report.date);

  return {
    title,
    description,
    alternates: {
      canonical,
      types: {
        "application/rss+xml": canonicalUrl("/feed.xml"),
      },
    },
    openGraph: {
      type: "article",
      url: canonical,
      title,
      description,
      siteName: "Daily Tech Archive",
    },
  };
}

export default async function ReportPage({ params }: PageProps) {
  const { date } = await params;
  const report = getReport(date);
  if (!report) notFound();

  // VTY-32：相邻期按归档序取（getReportDates 返回日期倒序），不按日历 ±1。
  // 归档有 3 处缺口，日历推算会指向 404；首期无上一期、末期无下一期，不渲染空链接。
  const reportDates = getReportDates();
  const dateIndex = reportDates.indexOf(date);
  const newer = dateIndex > 0 ? reportDates[dateIndex - 1] : undefined; // 更晚一期
  const older =
    dateIndex >= 0 && dateIndex < reportDates.length - 1 ? reportDates[dateIndex + 1] : undefined; // 更早一期

  // VTY-30：归档是原始记录，页面是阅读视图。builder/demand 两个可选字段来自归档 JSON；
  // demand 渲染前套共享 isNoisyDemand 过滤，锚点按过滤后顺序连续编号（与 VTY-25 索引同构）。
  const withSignals = report as typeof report & {
    builderSignals?: BuilderSignal[];
    demandSignals?: DemandSignal[];
  };
  // VTY-53：AI Builders 的归档 title 只是正文前 90 字，与 summary 是同一段话的两截，
  // 渲染前用共享派生函数换成「首句标题 + 剩余正文」。A 支（summary 与 title 都空）整卡
  // 不渲染，所以先滤掉，锚点按渲染顺序连续编号，与检索索引的 builderSignals-<n> 同构。
  const builders = (Array.isArray(withSignals.builderSignals) ? withSignals.builderSignals : []).filter(
    (item) => !isBuilderEmptySource(item),
  );
  const demands = (Array.isArray(withSignals.demandSignals) ? withSignals.demandSignals : []).filter(
    (item) => !isNoisyDemand(item),
  );

  return (
    <main>
      <section className="topbar">
        <div className="shell nav">
          <Link className="brand" href="/">
            <span className="markSmall" />
            <span>Daily Tech Archive</span>
          </Link>
          <Link className="navLink" href="/">
            全部日报
          </Link>
        </div>
      </section>

      <section className="reportHero">
        <div className="shell reportHeader">
          <p className="eyebrow">Report</p>
          <h1>{formatDate(report.date)}</h1>
          <p>
            {report.generatedAt ? `生成时间：${formatDateTime(report.generatedAt)}` : "结构化日报归档"}
            {report.timezone ? ` · ${report.timezone}` : ""}
          </p>
          <div className="sourceLinks">
            <a href={githubMarkdownUrl(report.date)} {...externalLinkProps}>
              Markdown
            </a>
            <a href={githubJsonUrl(report.date)} {...externalLinkProps}>
              JSON
            </a>
          </div>
        </div>
      </section>

      <section className="contentBand">
        <div className="shell twoColumn">
          <div>
            <div className="sectionTitle tight">
              <h2>科技新闻</h2>
              <p>{report.news.length} 条</p>
            </div>
            <p className="sourceDist">来源分布：{sourceDistribution(report)}</p>
            {report.filterStats &&
            ((report.filterStats.promo?.count || 0) > 0 || (report.filterStats.boilerplate?.count || 0) > 0) ? (
              <p className="sourceDist">
                过滤统计：推广 {report.filterStats.promo?.count || 0} 条 · 摘要清洗{' '}
                {report.filterStats.boilerplate?.count || 0} 条（明细见归档 JSON）
              </p>
            ) : null}
            {report.sourceWarnings && report.sourceWarnings.length > 0 ? (
              <details className="related sourceWarnings">
                <summary>数据源提示 · {report.sourceWarnings.length}</summary>
                <ul>
                  {report.sourceWarnings.map((warning, warningIndex) => (
                    <li key={`${warning}-${warningIndex}`}>{warning}</li>
                  ))}
                </ul>
              </details>
            ) : null}
            <div className="itemStack">
              {report.news.map((item, index) => (
                <article className="itemCard" id={`news-${index + 1}`} key={`${item.link || item.title}-${index}`}>
                  <span className="index">{String(index + 1).padStart(2, "0")}</span>
                  <h3>
                    {item.link ? (
                      <a href={item.link} {...externalLinkProps}>
                        {item.title}
                      </a>
                    ) : (
                      item.title
                    )}
                  </h3>
                  {hasSummaryText(item.summary) ? (
                    <p>{item.summary}</p>
                  ) : item.link ? (
                    <p>
                      <a href={item.link} {...externalLinkProps}>
                        阅读原文
                      </a>
                    </p>
                  ) : null}
                  <div className="metaLine">
                    <span>{item.source || "未知来源"}</span>
                    <span>{item.date || "日期未知"}</span>
                  </div>
                  {item.related && item.related.length > 0 ? (
                    <details className="related">
                      <summary>相关报道 · {item.related.length}</summary>
                      <ul>
                        {item.related.map((rel, relIndex) => (
                          <li key={`${rel.link || rel.title}-${relIndex}`}>
                            {rel.link ? (
                              <a href={rel.link} {...externalLinkProps}>
                                {rel.title}
                              </a>
                            ) : (
                              rel.title
                            )}
                            {rel.source ? <span className="relatedSource">{rel.source}</span> : null}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </article>
              ))}
            </div>
          </div>

          <aside>
            <div className="sectionTitle tight">
              <h2>GitHub 热点</h2>
              <p>{report.githubHot.length} 个</p>
            </div>
            <div className="itemStack">
              {report.githubHot.map((repo, index) => (
                <article className="repoCard" id={`githubHot-${index + 1}`} key={`${repo.url || repo.name}-${index}`}>
                  <span className="index">{String(index + 1).padStart(2, "0")}</span>
                  <h3>
                    {repo.url ? (
                      <a href={repo.url} {...externalLinkProps}>
                        {repo.name}
                      </a>
                    ) : (
                      repo.name
                    )}
                  </h3>
                  <p>{repo.chineseMeaning || repo.description || "暂无简介"}</p>
                  {repo.description ? <small>原文：{repo.description}</small> : null}
                  <div className="metaLine">
                    {repo.language ? <span>{repo.language}</span> : null}
                    {repo.stars ? <span>Stars {repo.stars}</span> : null}
                    {repo.starsToday ? <span>Today +{repo.starsToday}</span> : null}
                  </div>
                </article>
              ))}
            </div>
          </aside>
        </div>
      </section>

      {builders.length > 0 ? (
        <section className="contentBand">
          <div className="shell">
            <div className="sectionTitle tight">
              <h2>AI Builders 动态</h2>
              <p>{builders.length} 条</p>
            </div>
            <div className="itemStack">
              {builders.map((item, index) => {
                const display = deriveBuilderDisplay(item);
                // B 支（summary 空、title 非空）不派生，标题用归档 title、摘要行「暂无简介」；
                // C 支才用派生结果，派生 body 为空时只出标题行，不渲染空 <p>。
                const derived = hasSummaryText(item.summary);
                const headline = derived ? display.title : item.title;
                return (
                  <article
                    className="itemCard"
                    id={`builderSignals-${index + 1}`}
                    key={`${item.link || item.title}-${index}`}
                  >
                    <span className="index">{String(index + 1).padStart(2, "0")}</span>
                    <h3>
                      {item.link ? (
                        <a href={item.link} {...externalLinkProps}>
                          {headline}
                        </a>
                      ) : (
                        headline
                      )}
                    </h3>
                    {derived ? (
                      display.body ? <p>{display.body}</p> : null
                    ) : (
                      <p>暂无简介</p>
                    )}
                    <div className="metaLine">
                      <span>{[item.source, item.author].filter(Boolean).join(" · ") || "未知来源"}</span>
                      <span>{item.date || "日期未知"}</span>
                    </div>
                  </article>
                );
              })}
            </div>
          </div>
        </section>
      ) : null}

      {demands.length > 0 ? (
        <section className="contentBand">
          <div className="shell">
            <div className="sectionTitle tight">
              <h2>今日需求雷达</h2>
              <p>{demands.length} 条</p>
            </div>
            <div className="itemStack">
              {demands.map((item, index) => (
                <article
                  className="itemCard"
                  id={`demandSignals-${index + 1}`}
                  key={`${item.link || item.title}-${index}`}
                >
                  <span className="index">{String(index + 1).padStart(2, "0")}</span>
                  <h3>
                    {item.link ? (
                      <a href={item.link} {...externalLinkProps}>
                        {item.title}
                      </a>
                    ) : (
                      item.title
                    )}
                  </h3>
                  {hasSummaryText(item.summary) ? (
                    <p>{item.summary}</p>
                  ) : item.link ? (
                    <p>
                      <a href={item.link} {...externalLinkProps}>
                        阅读原文
                      </a>
                    </p>
                  ) : null}
                  <div className="metaLine">
                    <span>需求强度 {typeof item.score === "number" ? item.score : 0}/100</span>
                    {item.demandType ? <span>{item.demandType}</span> : null}
                    <span>{item.source || "未知来源"}</span>
                    <span>{item.date || "日期未知"}</span>
                  </div>
                  {item.opportunity ? <p>产品机会：{item.opportunity}</p> : null}
                </article>
              ))}
            </div>
          </div>
        </section>
      ) : null}

      <nav className="issueNav" aria-label="期次导航">
        {older ? <Link href={`/report/${older}`}>上一期 · {formatDate(older)}</Link> : null}
        <Link href="/">全部日报</Link>
        {newer ? <Link href={`/report/${newer}`}>下一期 · {formatDate(newer)}</Link> : null}
      </nav>
    </main>
  );
}

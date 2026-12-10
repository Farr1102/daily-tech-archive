import type { Metadata } from "next";
import Link from "next/link";
import { formatDate, getReportSummaries } from "@/lib/reports";
import { canonicalUrl, homeTitle } from "@/lib/site";
import SearchClient from "./search-client";

export const metadata: Metadata = {
  title: `主题检索 · ${homeTitle()}`,
  description:
    "跨期检索科技新闻、GitHub 热点、AI Builders 动态与需求雷达。输入关键词，按日期倒序列出全站命中条目。",
  alternates: {
    canonical: canonicalUrl("/search"),
  },
};

export default function SearchPage() {
  // 最近 20 期入口：无 JS 也能用（SSR 原生链接，AC-06）。
  const recent = getReportSummaries().slice(0, 20).map((report) => ({
    date: report.date,
    label: formatDate(report.date),
  }));

  return (
    <main>
      <link rel="canonical" href={canonicalUrl("/search")} />
      <meta property="og:url" content={canonicalUrl("/search")} />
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

      <SearchClient recent={recent} />
    </main>
  );
}

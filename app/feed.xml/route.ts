import { getReportSummaries } from "@/lib/reports";
import {
  SITE_NAME,
  SITE_URL,
  generatedAtToRfc822,
  homeDescription,
  reportCanonicalUrl,
  reportDescription,
  reportTitle,
} from "@/lib/site";

// 构建期生成一次，非按请求动态生成（AC-08）。
export const dynamic = "force-static";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function GET() {
  const summaries = getReportSummaries().slice(0, 30);

  const items = summaries.map((summary) => {
    const title = escapeXml(reportTitle(summary.date));
    const link = reportCanonicalUrl(summary.date);
    const guid = escapeXml(link);
    const description = escapeXml(
      reportDescription(
        summary.date,
        summary.firstNewsTitle,
        summary.newsCount,
        summary.githubCount,
      ),
    );
    const pubDate = generatedAtToRfc822(summary.generatedAt);

    return [
      "    <item>",
      `      <title>${title}</title>`,
      `      <link>${escapeXml(link)}</link>`,
      pubDate ? `      <pubDate>${pubDate}</pubDate>` : null,
      `      <guid isPermaLink="true">${guid}</guid>`,
      `      <description>${description}</description>`,
      "    </item>",
    ]
      .filter((line): line is string => line !== null)
      .join("\n");
  });

  // lastBuildDate = 最新一条 pubDate，与第一条 item 同源（同一次 generatedAtToRfc822）。
  const latestPubDate = summaries.length ? generatedAtToRfc822(summaries[0].generatedAt) : undefined;

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0">',
    "  <channel>",
    `    <title>${escapeXml(SITE_NAME)}</title>`,
    `    <link>${escapeXml(SITE_URL)}</link>`,
    `    <description>${escapeXml(homeDescription())}</description>`,
    "    <language>zh-cn</language>",
    latestPubDate ? `    <lastBuildDate>${latestPubDate}</lastBuildDate>` : null,
    "",
    items.join("\n"),
    "  </channel>",
    "</rss>",
    "",
  ]
    .filter((line): line is string => line !== null)
    .join("\n");

  return new Response(xml, {
    headers: {
      "Content-Type": "application/rss+xml; charset=utf-8",
    },
  });
}

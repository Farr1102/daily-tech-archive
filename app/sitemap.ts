import type { MetadataRoute } from "next";
import { canonicalUrl, generatedAtToIso, getArchiveStats } from "@/lib/site";

export default function sitemap(): MetadataRoute.Sitemap {
  const { summaries, dates, latest } = getArchiveStats();

  // loc 集合以 daily-tech/*.json 的文件名为准，与归档文件名集合完全相等。
  const generatedAtByDate = new Map(summaries.map((report) => [report.date, report.generatedAt]));

  const entries: MetadataRoute.Sitemap = dates.map((date) => ({
    url: canonicalUrl(`/report/${date}`),
    lastModified: generatedAtToIso(generatedAtByDate.get(date)),
    changeFrequency: "daily",
    priority: 0.8,
  }));

  return [
    {
      url: canonicalUrl("/"),
      lastModified: generatedAtToIso(latest?.generatedAt),
      changeFrequency: "daily",
      priority: 1,
    },
    ...entries,
  ];
}

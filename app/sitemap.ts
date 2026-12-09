import type { MetadataRoute } from "next";
import { canonicalUrl, generatedAtToIso, getArchiveStats } from "@/lib/site";

export default function sitemap(): MetadataRoute.Sitemap {
  const { summaries, dates, latest, broken } = getArchiveStats();

  // loc 集合与首页描述的期数、首页归档列表行数同源（VTY-18）：
  // 都取能解析成功的归档日期集合，解析失败的那期不进 sitemap，
  // 因为它的页面渲染不出内容，放进来等于给出打不开的链接。
  const generatedAtByDate = new Map(summaries.map((report) => [report.date, report.generatedAt]));

  const entries: MetadataRoute.Sitemap = dates.map((date) => ({
    url: canonicalUrl(`/report/${date}`),
    lastModified: generatedAtToIso(generatedAtByDate.get(date)),
    changeFrequency: "daily",
    priority: 0.8,
  }));

  // 解析失败的归档不留痕会静默少掉一期，构建期打印出来。
  if (broken.length) {
    for (const item of broken) {
      console.warn(
        `[daily-tech] 归档 ${item.date}.json 解析失败，已排除在首页期数与 sitemap 之外：${item.reason}`,
      );
    }
  }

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

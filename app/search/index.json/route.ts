import { getSearchManifest } from "@/lib/search-index";

// 构建期生成一次，非按请求动态生成（PRD §5.1 构建期索引）。
export const dynamic = "force-static";

export function GET() {
  return Response.json(getSearchManifest());
}

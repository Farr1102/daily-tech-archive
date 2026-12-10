import { getSearchMonths, getSearchShard, shardFileName } from "@/lib/search-index";

// 构建期按月预渲染一片，非按请求动态生成（PRD §5.1 / AC-04）。
// 动态段是完整文件名（index-YYYY-MM.json）而非月份，
// 这样 URL 与清单 file 字段逐字一致，客户端按清单给的 file 直接取。
export const dynamic = "force-static";

export function generateStaticParams() {
  return getSearchMonths().map((month) => ({ file: shardFileName(month) }));
}

type RouteProps = {
  params: Promise<{ file: string }>;
};

function monthOf(file: string): string | null {
  const match = /^index-(\d{4}-\d{2})\.json$/.exec(file);
  return match ? match[1] : null;
}

export async function GET(_request: Request, { params }: RouteProps) {
  const { file } = await params;
  const month = monthOf(file);
  const shard = month ? getSearchShard(month) : null;
  if (!shard) return new Response("Not found", { status: 404 });
  return Response.json(shard);
}

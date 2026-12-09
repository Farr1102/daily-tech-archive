import { SITEMAP_URL } from "@/lib/site";

// Next.js 的 app/robots.ts 元信息路由固定输出 "User-Agent:"（大写 A）。
// 这里用路由处理器精确控制字节，产出与 AC-05 A 段要求的 "User-agent: *" 一致。
//
// 判据已按 RFC 9309 放宽为字段名大小写不敏感（User-agent 与 User-Agent 等价），
// 实现方式不限定；保留本文件是为了让产物字节与原判据字面一致，
// 不需要改回 app/robots.ts，后来人无需再纠结这一点。
const ROBOTS_TXT = ["User-agent: *", "Allow: /report/", "", `Sitemap: ${SITEMAP_URL}`, ""].join("\n");

export const dynamic = "force-static";

export function GET() {
  return new Response(ROBOTS_TXT, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}

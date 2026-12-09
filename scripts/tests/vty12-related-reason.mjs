// VTY-12 归档原因核对（AC-04）：统计归档 related[].reason 里 delivery-quantity 的命中数，
// 并用 AC-02 的补充正例走同一条归档写出流程补证（PRD 的要求：首期没有实际命中就记 0 并补证）。
// 用法：node scripts/tests/vty12-related-reason.mjs [归档目录]
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { clusterNews, loadFilters, relatedEntriesFor } from '../generate-daily-tech.mjs';

const dir = process.argv[2] || path.join(process.cwd(), 'daily-tech');
const f = await loadFilters();
const o = {
  nearDuplicate: 0.72,
  minKeywordOverlap: 0.3,
  minEntityOverlap: 0.4,
  strongKeywordOverlap: 0.6,
  strongEntityOverlap: 0.6,
  cnEntities: f.cnEntities,
  enEntities: f.enEntities,
  productFamilies: f.productFamilies,
  productQualifiers: f.productQualifiers,
  productPlatforms: f.productPlatforms,
  quantityTolerance: f.quantityTolerance,
  modelSuffixes: f.modelSuffixes,
  deliveryRules: f.deliveryRules,
};

let hits = 0;
let relatedTotal = 0;
const files = (await readdir(dir)).filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort();
for (const file of files) {
  const data = JSON.parse(await readFile(path.join(dir, file), 'utf8'));
  for (const item of data.news || []) {
    for (const rel of item.related || []) {
      relatedTotal += 1;
      if (rel.reason === 'delivery-quantity') {
        hits += 1;
        console.log(`HIT ${file} :: [${item.source}] ${item.title} || [${rel.source}] ${rel.title}`);
      }
    }
  }
}
console.log(`归档目录          : ${dir}`);
console.log(`归档期数          : ${files.length}`);
console.log(`related 条目总数  : ${relatedTotal}`);
console.log(`delivery-quantity 命中数: ${hits}`);

// 隔离补证：用 AC-02 的补充正例走同一条归档写出流程（聚类 → 写 related 条目）。
console.log('\n===== 隔离补证：AC-02 补充正例走归档写出流程 =====');
const samples = [
  ['品牌总量', '小米汽车全系 11 月交付超 4 万辆', '11 月交付破 4.05 万辆，小米汽车全系再创新高', 'IT之家', 'cnBeta'],
  ['同一车型', '小米 SU7 11 月交付超 4 万辆', '小米 SU7 11 月交付量 4.05 万辆，同比再增 20%', 'IT之家', 'IT之家新闻'],
];
let proofBad = 0;
for (const [label, titleA, titleB, sourceA, sourceB] of samples) {
  const items = [
    { title: titleA, source: sourceA, link: 'https://example.test/a' },
    { title: titleB, source: sourceB, link: 'https://example.test/b' },
  ];
  const clusters = clusterNews(items, o);
  const cluster = clusters.find((c) => c.related.length > 0);
  const related = relatedEntriesFor(cluster, o);
  const reason = related[0]?.reason;
  const ok = reason === 'delivery-quantity';
  if (!ok) proofBad += 1;
  console.log(`${ok ? 'PASS' : '!! FAIL'}\t${label}\t归档 related[0].reason=${reason}（预期 delivery-quantity）`);
}
console.log(`\n补证失败 ${proofBad} 项`);
process.exit(proofBad === 0 ? 0 : 2);

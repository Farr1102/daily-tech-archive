// VTY-12 归档复核（AC-04）：在固定归档内逐对比较不同来源的顶层标题，看有没有新增合并。
// 用法：node scripts/tests/vty12-archive-scan.mjs [归档目录]
// 默认用仓库当前的 daily-tech/；PRD 的冻结输入是 e2abfe1 的 133 份归档，
// 用 `git archive e2abfe1 daily-tech` 解到临时目录后把目录传进来即可。
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { eventMatch, loadFilters } from '../generate-daily-tech.mjs';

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

const files = (await readdir(dir)).filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort();
let days = 0;
let titles = 0;
let pairs = 0;
let merged = 0;
let storedRelated = 0;
const mergedDetail = [];

for (const file of files) {
  const data = JSON.parse(await readFile(path.join(dir, file), 'utf8'));
  const news = data.news || [];
  days += 1;
  titles += news.length;
  for (let i = 0; i < news.length; i += 1) {
    for (let j = i + 1; j < news.length; j += 1) {
      if (news[i].source === news[j].source) continue;
      pairs += 1;
      const r = eventMatch(news[i].title, news[j].title, o);
      if (r.matched) {
        merged += 1;
        mergedDetail.push(
          `MERGE ${file} :: [${news[i].source}] ${news[i].title} || [${news[j].source}] ${news[j].title} :: ${r.reason} bigram=${(r.bigram || 0).toFixed(3)}`,
        );
      }
    }
  }
  storedRelated += news.reduce((sum, item) => sum + ((item.related || []).length), 0);
}

console.log(`归档目录            : ${dir}`);
console.log(`归档期数            : ${days}`);
console.log(`顶层标题数          : ${titles}`);
console.log(`跨源比较对数        : ${pairs}`);
console.log(`新增合并（误并候选）: ${merged}`);
console.log(`归档已存 related 条数: ${storedRelated}`);
if (mergedDetail.length) {
  console.log('\n【新增合并明细】');
  for (const line of mergedDetail) console.log(`  ${line}`);
}
process.exit(merged === 0 ? 0 : 2);

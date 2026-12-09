// VTY-12 固定快照复核（AC-04）：两份 12 月 8 日快照各保留 4 个聚类、5 对关联报道，
// 且每对关联在候选规则下仍然匹配（不被拆散）。
// 用法：node scripts/tests/vty12-snapshot-recheck.mjs <归档文件>
import { readFile } from 'node:fs/promises';
import { eventMatch, loadFilters } from '../generate-daily-tech.mjs';

const file = process.argv[2];
if (!file) {
  console.error('用法：node scripts/tests/vty12-snapshot-recheck.mjs <归档文件>');
  process.exit(2);
}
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

const data = JSON.parse(await readFile(file, 'utf8'));
const groups = (data.news || []).filter((item) => (item.related || []).length > 0);
const relatedCount = groups.reduce((sum, item) => sum + item.related.length, 0);
console.log(`快照文件   : ${file}`);
console.log(`生成时间   : ${data.generatedAt}`);
console.log(`聚类数     : ${groups.length}（预期 4）`);
console.log(`关联对数   : ${relatedCount}（预期 5）`);

let split = 0;
for (const item of groups) {
  for (const rel of item.related || []) {
    const r = eventMatch(item.title, rel.title, o);
    if (!r.matched) split += 1;
    console.log(
      `${r.matched ? 'KEEP ' : 'SPLIT'} [${item.source}] ${item.title.slice(0, 34)} || [${rel.source}] ${rel.title.slice(0, 34)} :: ${r.reason} bigram=${(r.bigram || 0).toFixed(3)}`,
    );
  }
}
const ok = groups.length === 4 && relatedCount === 5 && split === 0;
console.log(`\nrelatedPairs=${relatedCount} split=${split} → ${ok ? '快照保留 4 簇 5 对' : '快照未达预期'}`);
process.exit(ok ? 0 : 2);

// 只验证锚点路径本身：绕开 near-duplicate，用措辞差异大的跨语言样本。
import fs from 'node:fs';
import path from 'node:path';
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const mod = await import(`file://${path.join(REPO, 'scripts/generate-daily-tech.mjs')}?a=${Date.now()}`);
const filters = JSON.parse(fs.readFileSync(path.join(REPO, 'config/news-filters.json'), 'utf8'));
const options = { cnEntities: filters.cnEntities, enEntities: filters.enEntities,
  productFamilies: filters.productFamilies, productQualifiers: filters.productQualifiers,
  productPlatforms: filters.productPlatforms };

// 措辞差异大、锚点相同 → 应合并（reason 必须是 model-anchor）
const ANCHOR_MERGE = [
  { id: 'RTX 5090', a: '英伟达发布 RTX 5090 显卡', b: 'NVIDIA launches the RTX 5090 graphics card' },
  { id: 'iOS 26.2', a: '苹果发布 iOS 26.2 测试版', b: 'Apple releases iOS 26.2 beta to developers' },
  { id: 'Mate 80', a: '华为发布 Mate 80 系列', b: 'Huawei launches Mate 80 series of smartphones' },
  { id: 'H200', a: '英伟达发布 H200 加速卡', b: 'NVIDIA unveils H200 accelerator' },
  { id: 'B200', a: '英伟达发布 B200 芯片', b: 'NVIDIA announces the B200 chip' },
];

// 锚点不同或不存在 → 不得因锚点路径合并
const ANCHOR_NOT_MERGE = [
  { id: '不同型号', a: '英伟达发布 RTX 5090 显卡', b: 'NVIDIA launches the RTX 5080 graphics card' },
  { id: '无锚点纯中文', a: '特斯拉第三季度交付量创纪录', b: 'Tesla reports record third quarter deliveries' },
  { id: '年份不成锚点', a: '苹果 2026 年秋季发布会预告', b: 'Apple 2026 fall event preview' },
  { id: '同前缀不同数字', a: '小米 15 上手体验', b: 'Xiaomi 16 hands-on review' },
];

let bad = 0;
console.log('===== 锚点路径应合并 =====');
for (const p of ANCHOR_MERGE) {
  const r = mod.eventMatch(p.a, p.b, options);
  const ok = r.matched && r.reason === 'model-anchor';
  if (!ok) bad++;
  console.log(`${ok?'PASS':'FAIL'}\t${p.id}\treason=${r.reason}`);
}
console.log('\n===== 锚点路径不得合并 =====');
for (const p of ANCHOR_NOT_MERGE) {
  const r = mod.eventMatch(p.a, p.b, options);
  const ok = !r.matched;
  if (!ok) bad++;
  console.log(`${ok?'PASS':'FAIL'}\t${p.id}\treason=${r.reason}`);
}
console.log(`\n失败 ${bad} 项`);
process.exit(bad===0?0:1);

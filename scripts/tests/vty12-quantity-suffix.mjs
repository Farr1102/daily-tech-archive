// VTY-12 验收脚本（AC-01 数量容差分档 + AC-03 型号后缀）。
// 用法：node scripts/tests/vty12-quantity-suffix.mjs
import { eventMatch, loadFilters, quantityRelativeDifference, quantityTolerance } from '../generate-daily-tech.mjs';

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

let bad = 0;
const check = (label, ok, detail = '') => {
  if (!ok) bad += 1;
  console.log(`${ok ? 'PASS' : '!! FAIL'}\t${label}${detail ? `\t${detail}` : ''}`);
};

// AC-01 第一段：纯数量比较（相对差 |a-b|/max(|a|,|b|)，阈值含等号）。
// 直接用生成器里的档位与相对差实现，避免测试自己算一遍得出不同结论。
const tier = (magnitude) => quantityTolerance(magnitude, o);
const rel = (a, b) => quantityRelativeDifference(a, b);
const QTY = [
  ['1000 万 / 1019 万', 10_000_000, 10_190_000, false],
  ['99 万 / 100 万', 990_000, 1_000_000, true],
  ['98.99 万 / 100 万', 989_900, 1_000_000, false],
  ['50 万 / 50.2 万', 500_000, 502_000, true],
  ['50 万 / 52 万', 500_000, 520_000, false],
  ['100 万 / 101 万', 1_000_000, 1_010_000, true],
  ['100 万 / 102 万', 1_000_000, 1_020_000, false],
];
console.log('===== AC-01 数量分档 =====');
for (const [label, a, b, expected] of QTY) {
  const threshold = tier(Math.max(a, b));
  const close = rel(a, b) <= threshold;
  check(
    label,
    close === expected,
    `rel=${(rel(a, b) * 100).toFixed(3)}% 档=${(threshold * 100).toFixed(1)}% 判定=${close ? '相近' : '分开'}`,
  );
}

// AC-01 第二段：标题匹配。1000 万 / 1019 万要分开，比亚迪两组依次合并、分开。
console.log('\n===== AC-01 标题匹配 =====');
const TITLE_QTY = [
  ['1000 万 / 1019 万', '某厂商用户数达 1000 万', '某厂商用户数达 1019 万', false],
  ['50 万 / 50.2 万', '比亚迪 11 月销量突破 50 万辆', '比亚迪 11 月卖车 50.2 万辆', true],
  ['50 万 / 52 万', '比亚迪 11 月销量 50 万辆', '比亚迪 11 月销量 52 万辆', false],
];
for (const [label, a, b, expected] of TITLE_QTY) {
  const r = eventMatch(a, b, o);
  check(label, r.matched === expected, `reason=${r.reason} bigram=${(r.bigram || 0).toFixed(3)} kw=${(r.keyword || 0).toFixed(3)} ent=${(r.entity || 0).toFixed(3)}`);
}

// AC-03：型号后缀。
console.log('\n===== AC-03 型号后缀 =====');
const SUFFIX = [
  ['5090 / 5090 Ti', '英伟达发布 RTX 5090 显卡', '英伟达发布 RTX 5090 Ti 显卡', false],
  ['5090 / 5090 Super', '英伟达发布 RTX 5090 显卡', '英伟达发布 RTX 5090 Super 显卡', false],
  ['5090 Ti / 5090 Ti Super', '英伟达发布 RTX 5090 Ti 显卡', '英伟达发布 RTX 5090 Ti Super 显卡', false],
  ['5090 / 5090-Ti', '英伟达发布 RTX 5090 显卡', '英伟达发布 RTX 5090-Ti 显卡', false],
  ['5090 Ti / 5090ti', '英伟达发布 RTX 5090 Ti 显卡', '英伟达发布 RTX 5090ti 显卡', true],
  ['5090 Ti / 5090-Ti', '英伟达发布 RTX 5090 Ti 显卡', '英伟达发布 RTX 5090-Ti 显卡', true],
  ['9800 / 9800X3D', 'AMD 发布 9800 处理器', 'AMD 发布 9800X3D 处理器', false],
  ['9070 / 9070 XT', 'AMD 发布 9070 显卡', 'AMD 发布 9070 XT 显卡', false],
  ['9070 XT / 9070 XTX', 'AMD 发布 9070 XT 显卡', 'AMD 发布 9070 XTX 显卡', false],
  ['9070xt / 9070 XT', 'AMD 发布 9070xt 显卡', 'AMD 发布 9070 XT 显卡', true],
  ['Super Bowl / 超级碗', '英伟达发布 RTX 5090 显卡，预告亮相 Super Bowl', '英伟达发布 RTX 5090 显卡，预告亮相超级碗', true],
];
for (const [label, a, b, expected] of SUFFIX) {
  const r = eventMatch(a, b, o);
  check(label, r.matched === expected, `reason=${r.reason} bigram=${(r.bigram || 0).toFixed(3)} kw=${(r.keyword || 0).toFixed(3)} ent=${(r.entity || 0).toFixed(3)}`);
}

console.log(`\n${bad === 0 ? 'VTY-12 数量与后缀验收通过' : `PROBLEMS: ${bad}`}`);
process.exit(bad === 0 ? 0 : 2);

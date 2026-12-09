// VTY-12 验收脚本（AC-02 交付判断）。
// 用法：node scripts/tests/vty12-delivery.mjs
import { eventMatch, loadFilters } from '../generate-daily-tech.mjs';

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
const run = (label, a, b, expected, expectedReason = null) => {
  const r = eventMatch(a, b, o);
  const r2 = eventMatch(b, a, o);
  const ok = r.matched === expected && r2.matched === expected;
  const reasonOk = !expectedReason || r.reason === expectedReason;
  if (!ok || !reasonOk) bad += 1;
  const verdict = r.matched ? 'MERGED' : 'SPLIT';
  const expectedText = expected ? 'MERGED' : 'SPLIT';
  console.log(
    `${ok && reasonOk ? 'PASS' : '!! FAIL'}\t${label}\t${verdict}（预期 ${expectedText}）\treason=${r.reason}\t交换后=${r2.matched ? 'MERGED' : 'SPLIT'}`,
  );
};

// PRD 的 AC-02 交付样本表，逐组核对。
console.log('===== AC-02 交付样本 =====');
run('品牌总量', '小米汽车全系 11 月交付超 4 万辆', '11 月交付破 4.05 万辆，小米汽车全系再创新高', true, 'delivery-quantity');
run('同一车型', '小米 SU7 11 月交付超 4 万辆', '小米 SU7 11 月交付量 4.05 万辆，同比再增 20%', true, 'delivery-quantity');
run('范围冲突', '小米汽车全系 11 月交付超 4 万辆', '小米 SU7 11 月交付超 4 万辆', false);
run('范围不明、既有规则分开', '小米汽车 11 月交付超 4 万辆', '小米 SU7 11 月交付 4.05 万辆', false);
run('范围不明、冻结集正例', '小米汽车 11 月交付超 4 万辆', '小米 SU7 11 月交付破 4 万', true);
run('车型冲突', '小米 SU7 11 月交付超 4 万辆', '小米 YU7 11 月交付 4.05 万辆', false);
run('月份冲突', '小米 SU7 11 月交付超 4 万辆', '小米 SU7 10 月交付超 4 万辆', false);
run('超出容差', '小米 SU7 11 月交付超 4 万辆', '小米 SU7 11 月交付 4.2 万辆', false);
run('统计指标对照·销量', '小米汽车全系 11 月交付超 4 万辆', '11 月销量破 4.05 万辆，小米汽车全系再创新高', false);
run('统计指标对照·订单', '小米汽车全系 11 月交付超 4 万辆', '11 月订单破 4.05 万辆，小米汽车全系再创新高', false);
run('统计指标回归', '特斯拉 11 月交付 50 万辆', '特斯拉 11 月新增订单 50 万辆', true);

// 交付补充判断不应改写既有规则的结论：既有的正例仍按既有原因合并。
console.log('\n===== 既有规则结论不被改写 =====');
const legacy = [
  ['范围不明冻结正例保持既有原因', '小米汽车 11 月交付超 4 万辆', '小米 SU7 11 月交付破 4 万', 'keyword+entity'],
  ['统计指标回归保持既有原因', '特斯拉 11 月交付 50 万辆', '特斯拉 11 月新增订单 50 万辆', 'keyword+entity-strong'],
];
for (const [label, a, b, expectedReason] of legacy) {
  const r = eventMatch(a, b, o);
  const ok = r.matched && r.reason === expectedReason;
  if (!ok) bad += 1;
  console.log(`${ok ? 'PASS' : '!! FAIL'}\t${label}\treason=${r.reason}（预期 ${expectedReason}）`);
}

console.log(`\n${bad === 0 ? 'VTY-12 交付判断验收通过' : `PROBLEMS: ${bad}`}`);
process.exit(bad === 0 ? 0 : 2);

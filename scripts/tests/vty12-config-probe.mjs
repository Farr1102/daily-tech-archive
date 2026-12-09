// VTY-12 配置效果探针（AC-05）：在指定配置下跑两个样本，输出结果供上层脚本比对。
// 用法：NEWS_FILTERS_CONFIG=<配置路径> node scripts/tests/vty12-config-probe.mjs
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

const delivery = eventMatch('小米汽车全系 11 月交付超 4 万辆', '11 月交付破 4.05 万辆，小米汽车全系再创新高', o);
const suffix = eventMatch('英伟达发布 RTX 5090 显卡', '英伟达发布 RTX 5090 VTYPRO 显卡', o);
console.log(
  `delivery=${delivery.matched ? 'MERGED' : 'SPLIT'}(${delivery.reason}) suffix=${suffix.matched ? 'MERGED' : 'SPLIT'}(${suffix.reason})`,
);

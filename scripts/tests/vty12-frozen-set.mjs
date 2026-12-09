// VTY-12 冻结集回归（AC-04）：VTY-8 留下的 37 组样本，26 反例不得合并、11 正例必须合并。
// 样本取自 /Users/farr/OpenBot/Shared/VTY-8-QA-e2abfe1/vty8-check.mjs（QA 冻结集）。
// 用法：node scripts/tests/vty12-frozen-set.mjs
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

// A. 上轮 12 组反例 + 6 组正例
const prevNeg = [
  ['特斯拉 Model 3 vs Model Y', '特斯拉 Model 3 改款发布', '特斯拉 Model Y 全系降价'],
  ['华为 Mate 90 vs Pro', '华为发布 Mate 90 手机', '华为发布 Mate 90 Pro 手机'],
  ['比亚迪海豹 06 vs 07', '比亚迪海豹 06 上市', '比亚迪海豹 07 上市'],
  ['iOS 26 vs macOS 26', '苹果发布 iOS 26 系统', '苹果发布 macOS 26 系统'],
  ['Gemini 4 vs Flash', '谷歌发布 Gemini 4 模型', '谷歌发布 Gemini 4 Flash 模型'],
  ['RTX 6090 vs 6080', '英伟达发布 RTX 6090 显卡', '英伟达发布 RTX 6080 显卡'],
  ['特斯拉停产 vs FSD', '特斯拉上海工厂短暂停产', '特斯拉 FSD 在中国获批'],
  ['AWS 宕机 vs 涨价', '亚马逊 AWS 出现大规模宕机', '亚马逊 Prime 会员费涨价'],
  ['微软更新 vs 收购', '微软为 Copilot 推送新更新', '微软收购一家 AI 安全公司'],
  ['Meta Llama vs 广告', 'Meta 发布 Llama 5 开源模型', 'Meta 广告收入同比下滑'],
  ['iPhone 18 发布 vs 涨价', '苹果发布 iPhone 18 系列', '苹果 iPhone 18 系列涨价 500 元'],
  ['小米 SU7 交付 vs Ultra', '小米 SU7 交付量创新高', '小米 SU7 Ultra 正式上市'],
];
const prevPos = [
  ['阿里 Qwen 4', '阿里发布 Qwen 4 大模型，参数规模翻倍', '阿里推出 Qwen 4，参数规模较上代翻倍'],
  ['比亚迪销量', '比亚迪 11 月销量突破 50 万辆', '比亚迪 11 月卖车 50.2 万辆，同比再增'],
  ['台积电 2nm', '台积电 2nm 工艺进入量产', '台积电宣布 2nm 制程正式量产'],
  ['NASA 火星样本', 'NASA 公布火星样本分析结果', 'NASA 火星样本研究结果出炉'],
  ['iOS 26.2 beta', 'Apple ships iOS 26.2 beta to developers', 'Apple releases iOS 26.2 beta for developers'],
  ['OpenAI 融资', 'OpenAI 完成 400 亿美元融资', 'OpenAI 融资 400 亿美元，估值创新高'],
];

// B. 本轮新样本：14 组反例 + 5 组正例
const freshNeg = [
  ['三星 S26 vs S26 Ultra', '三星发布 Galaxy S26 手机', '三星发布 Galaxy S26 Ultra 手机'],
  ['小米 15 vs 15 Pro', '小米 15 正式发布', '小米 15 Pro 正式发布'],
  ['比亚迪秦 L vs 秦 Plus', '比亚迪秦 L 上市', '比亚迪秦 Plus 上市'],
  ['Model Y 降价 vs 交付', '特斯拉 Model Y 全系降价两万', '特斯拉 Model Y 单月交付破六万'],
  ['Vision Pro 2 发布 vs 停产', '苹果发布 Vision Pro 2', '苹果停产 Vision Pro 2'],
  ['英伟达 H200 vs B200', '英伟达 H200 开始出货', '英伟达 B200 开始出货'],
  ['台积电 3nm vs 2nm 扩产', '台积电 3nm 产能扩建', '台积电 2nm 产能扩建'],
  ['Pixel 11 vs 11 Pro', '谷歌发布 Pixel 11 手机', '谷歌发布 Pixel 11 Pro 手机'],
  ['京东双十一 vs 裁员', '京东双十一销售额创新高', '京东宣布裁员一千人'],
  ['Xbox 涨价 vs 停产', '微软 Xbox 主机涨价', '微软 Xbox 主机停产'],
  ['宁德麒麟 vs 神行', '宁德时代发布麒麟电池', '宁德时代发布神行电池'],
  ['Ryzen 9000 vs 9950X', 'AMD 发布 Ryzen 9000 系列处理器', 'AMD 发布 Ryzen 9950X 处理器'],
  ['OpenAI 开源 vs 融资', 'OpenAI 开源 GPT-6 权重', 'OpenAI 完成 300 亿美元融资'],
  ['鸿蒙 6 vs 5', '华为发布鸿蒙 6 系统', '华为发布鸿蒙 5 系统'],
];
const freshPos = [
  ['华为 Mate 80', '华为发布 Mate 80 系列手机', '华为推出 Mate 80 系列新机'],
  ['三星 S26 发布', '三星 Galaxy S26 正式发布', '三星发布 S26 旗舰机'],
  ['小米 SU7 交付', '小米汽车 11 月交付超 4 万辆', '小米 SU7 11 月交付破 4 万'],
  ['英伟达 RTX 5090', '英伟达发布 RTX 5090 显卡', 'NVIDIA 推出 RTX 5090 显卡'],
  ['字节豆包 2.0', '字节跳动发布豆包 2.0 大模型', '字节推出豆包 2.0 模型'],
];

let bad = 0;
const run = (label, set, expectMatch) => {
  console.log(`\n== ${label} ==`);
  for (const [name, a, b] of set) {
    const r = eventMatch(a, b, o);
    const r2 = eventMatch(b, a, o);
    const ok = r.matched === expectMatch && r2.matched === expectMatch;
    if (!ok) bad += 1;
    const verdict = r.matched ? (expectMatch ? 'PASS' : 'FALSE-MERGE') : (expectMatch ? 'FALSE-SPLIT' : 'PASS');
    console.log(
      `${ok ? '' : '!! '}${verdict} ${name} :: bigram=${(r.bigram || 0).toFixed(3)} kw=${(r.keyword || 0).toFixed(3)} ent=${(r.entity || 0).toFixed(3)} topics=[${(r.topics || []).join(',')}] ${r.reason} 交换后=${r2.matched ? 'MERGED' : 'SPLIT'}`,
    );
  }
};

run('A1 上轮 12 组反例（不得合并）', prevNeg, false);
run('A2 上轮 6 组正例（应合并）', prevPos, true);
run('B1 本轮新反例 14 组（不得合并）', freshNeg, false);
run('B2 本轮新正例 5 组（应合并）', freshPos, true);

console.log(`\n冻结集合计 37 组（26 反例 + 11 正例），失败 ${bad} 项`);
console.log(bad === 0 ? 'FROZEN SET PASS' : `PROBLEMS: ${bad}`);
process.exit(bad === 0 ? 0 : 2);

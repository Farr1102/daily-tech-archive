// VTY-11 复现与验证脚本：跨语言型号锚点合并。
// 用法：node /Users/farr/OpenBot/Shared/VTY-11-verify/probe.mjs
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const SRC = path.join(REPO, 'scripts/generate-daily-tech.mjs');

// 直接从生成器里取出导出的纯函数
const source = fs.readFileSync(SRC, 'utf8');
const mod = await import(`file://${SRC}?probe=${Date.now()}`);

const filters = JSON.parse(fs.readFileSync(path.join(REPO, 'config/news-filters.json'), 'utf8'));
const options = {
  cnEntities: filters.cnEntities,
  enEntities: filters.enEntities,
  productFamilies: filters.productFamilies,
  productQualifiers: filters.productQualifiers,
  productPlatforms: filters.productPlatforms,
};

const PAIRS = [
  { id: 'RTX 5090', zh: '英伟达发布 RTX 5090 显卡', en: 'NVIDIA 推出 RTX 5090 显卡', must: true },
  { id: '豆包 2.0', zh: '字节跳动发布豆包 2.0 大模型', en: '字节推出豆包 2.0 模型', must: true },
  { id: 'iOS 26.2', zh: '苹果发布 iOS 26.2 测试版', en: 'Apple releases iOS 26.2 beta', must: true },
  { id: 'Mate 80', zh: '华为发布 Mate 80 系列', en: 'Huawei launches Mate 80 series', must: true },
  { id: '特斯拉 Q3', zh: '特斯拉第三季度交付量创纪录', en: 'Tesla reports record Q3 deliveries', must: false },
  { id: 'NASA 罗曼', zh: 'NASA 公布罗曼空间望远镜首批图像', en: 'NASA releases first images from Roman Space Telescope', must: false },
];

// 同语言正例：必须保持合并
const SAME_LANG = [
  { id: '苹果发布 iPhone', a: '苹果发布 iPhone 17 Pro', b: 'Apple unveils the iPhone 17 Pro' },
  { id: '特斯拉交付量', a: '特斯拉第三季度交付量创纪录', b: '特斯拉公布第三季度交付量创新高' },
  { id: '英伟达显卡', a: '英伟达发布 RTX 5090 显卡', b: '英伟达正式推出 RTX 5090 显卡' },
];

const detail = (a, b) => {
  const r = mod.eventMatch(a, b, options);
  return {
    matched: r.matched,
    reason: r.reason,
    bigram: Number(r.bigram?.toFixed?.(3) ?? r.bigram),
    keyword: Number(r.keyword?.toFixed?.(3) ?? r.keyword),
    entity: Number(r.entity?.toFixed?.(3) ?? r.entity),
    sharedTopic: r.sharedTopic,
    topics: r.topics,
  };
};

console.log('===== 跨语言 6 组 =====');
for (const p of PAIRS) {
  const d = detail(p.zh, p.en);
  const verdict = p.must ? (d.matched ? 'PASS' : 'FAIL') : (d.matched ? 'FAIL(不应合并)' : 'PASS(不合并)');
  console.log(`${verdict}\t${p.id}\t${JSON.stringify(d)}`);
}

console.log('\n===== 同语言正例（应保持合并）=====');
for (const p of SAME_LANG) {
  const d = detail(p.a, p.b);
  console.log(`${d.matched ? 'PASS' : 'FAIL'}\t${p.id}\t${JSON.stringify(d)}`);
}

export { PAIRS, SAME_LANG, detail, options };

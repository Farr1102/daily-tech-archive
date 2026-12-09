// VTY-12 配置化验收（AC-05）：同一份代码、四份配置，各自启动新进程，观察行为变化。
//   默认                → 交付正例合并、RTX 5090 与 5090 VTYPRO 合并
//   仅低量级阈值 2%→0.5% → 交付正例分开、型号仍合并
//   仅后缀表加 vtypro   → 交付正例合并、型号分开
//   两项都改             → 交付正例分开、型号分开
// 用法：node scripts/tests/vty12-config-effect.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const base = JSON.parse(fs.readFileSync(path.join(REPO, 'config', 'news-filters.json'), 'utf8'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vty12-config-'));

const variants = [
  {
    name: '默认',
    expect: ['MERGED', 'MERGED'],
    patch: (config) => config,
  },
  {
    name: '仅低量级阈值 2%→0.5%',
    expect: ['SPLIT', 'MERGED'],
    patch: (config) => {
      const next = JSON.parse(JSON.stringify(config));
      const low = next.quantityTolerance.tiers.find((tier) => tier.minMagnitude === 0);
      low.threshold = 0.005;
      return next;
    },
  },
  {
    name: '仅后缀表加入 vtypro',
    expect: ['MERGED', 'SPLIT'],
    patch: (config) => {
      const next = JSON.parse(JSON.stringify(config));
      next.modelSuffixes = [...next.modelSuffixes, 'vtypro'];
      return next;
    },
  },
  {
    name: '两项都改',
    expect: ['SPLIT', 'SPLIT'],
    patch: (config) => {
      const next = JSON.parse(JSON.stringify(config));
      const low = next.quantityTolerance.tiers.find((tier) => tier.minMagnitude === 0);
      low.threshold = 0.005;
      next.modelSuffixes = [...next.modelSuffixes, 'vtypro'];
      return next;
    },
  },
];

let bad = 0;
for (const variant of variants) {
  const file = path.join(tmp, `${variant.name.replace(/[^\w-]/g, '_')}.json`);
  fs.writeFileSync(file, `${JSON.stringify(variant.patch(base), null, 2)}\n`);
  // 换配置、启动新进程：观察到的行为变化必须来自配置本身。
  const output = execFileSync('node', [path.join(REPO, 'scripts', 'tests', 'vty12-config-probe.mjs')], {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, NEWS_FILTERS_CONFIG: file },
  }).trim();
  const delivery = /delivery=(\w+)/.exec(output)?.[1];
  const suffix = /suffix=(\w+)/.exec(output)?.[1];
  const ok = delivery === variant.expect[0] && suffix === variant.expect[1];
  if (!ok) bad += 1;
  console.log(
    `${ok ? 'PASS' : '!! FAIL'}\t${variant.name}\t交付=${delivery} 型号=${suffix}（预期 交付=${variant.expect[0]} 型号=${variant.expect[1]}）\t${output}`,
  );
  console.log(`\t配置：${file}`);
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${bad === 0 ? '配置化验收通过' : `PROBLEMS: ${bad}`}`);
process.exit(bad === 0 ? 0 : 2);

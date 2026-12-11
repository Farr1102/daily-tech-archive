// VTY-30 噪音规则单元测试（PRD v1.2 §10 第 1 步）。
//
// 对 136 期归档的 demandSignals 字段套 isNoisyDemand，断言：
//   1. 全量 591、排除 63、过滤后 528（2026-12-11 归档再新增 5 条需求、1 期）；
//   2. E1=49 / E2=47（含于 E1）/ E3=49 / N1=8 / N2=6，E∩N 无交集；
//   3. 归因汇总 reasons={exercise:49, template:8, bot:6}；
//   4. 122 期（含 demand 字段）过滤后每期 ≥1，无一期清零；
//   5. 2026-12-09 过滤后仅 1 条，正是 Inventory: CHANGES（真需求不误杀）；
//   6. §1.5 的 11 条真需求样本全部不被命中。
//
// 用法：node scripts/tests/vty30-demand-noise.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isNoisyDemand, noisyDemandRules, summarizeNoise } from '../../lib/demand-noise.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = path.join(REPO, 'daily-tech');

let pass = 0;
let fail = 0;
function check(condition, label, detail = '') {
  if (condition) {
    pass += 1;
    console.log(`PASS ${label}${detail ? ` :: ${detail}` : ''}`);
  } else {
    fail += 1;
    console.log(`FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  }
}

const files = fs
  .readdirSync(DIR)
  .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
  .sort()
  .reverse();

let total = 0;
let excluded = 0;
let e1 = 0;
let e2 = 0;
let e3 = 0;
let n1 = 0;
let n2 = 0;
let overlap = 0;
let periodsWithDemand = 0;
let clearedPeriods = 0;
const allItems = [];

for (const file of files) {
  const report = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));
  const items = Array.isArray(report.demandSignals) ? report.demandSignals : [];
  if (!items.length) continue;
  periodsWithDemand += 1;
  allItems.push(...items);
  total += items.length;

  const kept = items.filter((item) => !isNoisyDemand(item));
  excluded += items.length - kept.length;
  if (kept.length < 1) clearedPeriods += 1;

  for (const item of items) {
    const rules = noisyDemandRules(item);
    if (rules.includes('exercise')) e1 += 1;
    if (rules.includes('skills')) e2 += 1;
    if (rules.includes('template')) e3 += 1;
    if (rules.includes('featureRequest')) n1 += 1;
    if (rules.includes('bot')) n2 += 1;
    if (rules.some((r) => r === 'exercise' || r === 'skills' || r === 'template') &&
        rules.some((r) => r === 'featureRequest' || r === 'bot')) overlap += 1;
  }
}

const reasons = summarizeNoise(allItems);
check(total === 591, 'demand 全量 591', `实际 ${total}`);
check(excluded === 63, '排除 63', `实际 ${excluded}`);
check(total - excluded === 528, '过滤后 528', `实际 ${total - excluded}`);
check(e1 === 49, 'E1 exercise 49', `实际 ${e1}`);
check(e2 === 47, 'E2 skills 47', `实际 ${e2}`);
check(e3 === 49, 'E3 template 49', `实际 ${e3}`);
check(n1 === 8, 'N1 feature request 8', `实际 ${n1}`);
check(n2 === 6, 'N2 bot 6', `实际 ${n2}`);
check(overlap === 0, 'E 组与 N 组无交集', `实际 ${overlap}`);
check(reasons.exercise === 49 && reasons.template === 8 && reasons.bot === 6,
  'reasons={exercise:49,template:8,bot:6}', JSON.stringify(reasons));
check(periodsWithDemand === 122, '含 demand 的期数 122', `实际 ${periodsWithDemand}`);
check(clearedPeriods === 0, '过滤后清零期数 0', `实际 ${clearedPeriods}`);

// 12-09 真需求不误杀
const d1209 = JSON.parse(fs.readFileSync(path.join(DIR, '2026-12-09.json'), 'utf8'));
const kept1209 = (d1209.demandSignals || []).filter((item) => !isNoisyDemand(item));
check(kept1209.length === 1, '12-09 过滤后 1 条', `实际 ${kept1209.length}`);
check(
  kept1209[0] && kept1209[0].title === 'Inventory: CHANGES entries 1.19–1.31 for change pages',
  '12-09 保留 Inventory: CHANGES',
  kept1209[0] ? kept1209[0].title : 'none',
);

// §1.5 的 11 条真需求样本（按标题关键片段）必须全部不被命中
const trueDemandSamples = [
  'Serve a browser dashboard page at /',
  'Import rewrites metadata.opf',
  'Rebuild WASM wheel for PyMuPDF',
  '这个项目是什么技术栈',
  'Failure-Pattern-Aware Retry Strategy Selection',
  'Termux: design TaskBridge',
  'move boxy to a MINCERAFT tunnel',
  '[HELP] Forward Auth with Authentik',
  'With systemd, WSL',
  'Support custom OpenAI-compatible AI endpoints',
  'Inventory: CHANGES entries 1.19',
];
const keptTitles = allItems.filter((item) => !isNoisyDemand(item)).map((item) => item.title || '');
const missed = trueDemandSamples.filter((s) => !keptTitles.some((t) => t.includes(s)));
check(missed.length === 0, '§1.5 的 11 条真需求全在池', missed.length ? `缺: ${missed.join(' | ')}` : '11/11');

console.log(`\nexcluded=63 reasons={exercise:49, template:8, bot:6}`);
console.log(`DONE vty30-demand-noise pass=${pass} fail=${fail}`);
process.exitCode = fail ? 1 : 0;

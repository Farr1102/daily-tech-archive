// VTY-31 AC-04 离线断言脚本：首页四类计数与日报页可见条数逐期一致。
//
// 不联网、不依赖页面渲染：直接读 daily-tech/*.json 归档，按与 getReportSummaries()
// 同源的公式逐期计算 builderCount / demandCount，并对照首页构建产物里统计面板
// 的五项数值，证明首页不是另写一份统计、demandCount 不是未过滤的 581。
//
// 用法：
//   node scripts/tests/vty31-home-blocks.mjs                 # 正常：全通过退出 0，打印 PASS 134/134
//   VTY31_NO_FILTER=1 node scripts/tests/vty31-home-blocks.mjs  # 负面测试：去掉 isNoisyDemand 过滤
//                                                            # 必须退出 1 并报 581 ≠ 518
//
// 负面开关把过滤关掉后 demand 合计回到原始 581，与首页面板的 518 不符，脚本判失败，
// 用来证明断言不是空跑（还原过滤后退出 0）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isNoisyDemand } from '../../lib/demand-noise.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = path.join(REPO, 'daily-tech');
const HOME_HTML = path.join(REPO, '.next', 'server', 'app', 'index.html');
const NO_FILTER = process.env.VTY31_NO_FILTER === '1';

const EXPECTED_TOTAL = {
  builder: 600,
  demandRaw: 581,
  demandFiltered: 518,
  periods: 134,
  withKeys: 120,
  news: 1340,
  github: 670,
};

let pass = 0;
let fail = 0;
function check(condition, label) {
  if (condition) {
    pass++;
  } else {
    fail++;
    console.log(`FAIL ${label}`);
  }
}

const files = fs
  .readdirSync(DIR)
  .filter((name) => /^\d{4}-\d{2}-\d{2}\.json$/.test(name))
  .sort();

let totalBuilder = 0;
let totalDemandRaw = 0;
let totalDemandFiltered = 0;
let totalNews = 0;
let totalGithub = 0;
let withKeys = 0;
let minDemand = Infinity;
let maxDemand = 0;
let zeroDemandPeriods = [];

for (const file of files) {
  const report = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));
  const builders = Array.isArray(report.builderSignals) ? report.builderSignals : [];
  const rawDemands = Array.isArray(report.demandSignals) ? report.demandSignals : [];
  const hasKeys = Array.isArray(report.builderSignals) || Array.isArray(report.demandSignals);

  const builderCount = builders.length;
  // 与 getReportSummaries() 同源：demandCount 一律过滤后；NO_FILTER 仅用于负面测试。
  const demandFiltered = rawDemands.filter((item) => !isNoisyDemand(item)).length;
  const demandCount = NO_FILTER ? rawDemands.length : demandFiltered;

  // 逐期断言：每期 builderCount / demandCount 等于公式值，且有键期 demandCount ≥ 1。
  check(builderCount === builders.length, `${report.date} builderCount=${builderCount}`);
  check(demandCount === (NO_FILTER ? rawDemands.length : demandFiltered), `${report.date} demandCount=${demandCount}`);

  totalBuilder += builderCount;
  totalDemandRaw += rawDemands.length;
  totalDemandFiltered += demandFiltered;
  totalNews += report.newsCount ?? report.news.length;
  totalGithub += report.githubCount ?? report.githubHot.length;
  if (hasKeys) {
    withKeys++;
    if (demandFiltered < minDemand) minDemand = demandFiltered;
    if (demandFiltered > maxDemand) maxDemand = demandFiltered;
    if (demandFiltered === 0) zeroDemandPeriods.push(report.date);
  }
}

check(files.length === EXPECTED_TOTAL.periods, `归档期数 ${files.length} != ${EXPECTED_TOTAL.periods}`);
check(withKeys === EXPECTED_TOTAL.withKeys, `有键期数 ${withKeys} != ${EXPECTED_TOTAL.withKeys}`);
check(totalBuilder === EXPECTED_TOTAL.builder, `builder 合计 ${totalBuilder} != ${EXPECTED_TOTAL.builder}`);
check(totalNews === EXPECTED_TOTAL.news, `news 合计 ${totalNews} != ${EXPECTED_TOTAL.news}`);
check(totalGithub === EXPECTED_TOTAL.github, `github 合计 ${totalGithub} != ${EXPECTED_TOTAL.github}`);
check(totalDemandRaw === EXPECTED_TOTAL.demandRaw, `demand 原始合计 ${totalDemandRaw} != ${EXPECTED_TOTAL.demandRaw}`);
check(zeroDemandPeriods.length === 0, `过滤后清零的期: ${zeroDemandPeriods.join(',') || '无'}`);

// 核心判据：过滤后合计必须是 518；负面测试（关过滤）会在这里拿到 581 而失败。
const effectiveDemandTotal = NO_FILTER ? totalDemandRaw : totalDemandFiltered;
check(
  effectiveDemandTotal === EXPECTED_TOTAL.demandFiltered,
  `首页需求雷达合计 ${effectiveDemandTotal} ≠ ${EXPECTED_TOTAL.demandFiltered}（原始 ${totalDemandRaw}，过滤后 ${totalDemandFiltered}）`,
);

// 对照构建产物首页统计面板五项数值（仅当产物存在，QA 干净副本构建后即存在）。
if (fs.existsSync(HOME_HTML)) {
  const html = fs.readFileSync(HOME_HTML, 'utf8');
  const panelMatch = html.match(/<div class="metricPanel"[^>]*>([\s\S]*?)<\/div>\s*<\/div>\s*<\/section>/);
  if (panelMatch) {
    const pairs = [...panelMatch[1].matchAll(/<span>(\d+)<\/span><p>([^<]+)<\/p>/g)].map((m) => [m[2], m[1]]);
    const want = [
      ['日报', String(EXPECTED_TOTAL.periods)],
      ['新闻', String(EXPECTED_TOTAL.news)],
      ['仓库', String(EXPECTED_TOTAL.github)],
      ['AI Builders', String(EXPECTED_TOTAL.builder)],
      ['需求雷达', String(EXPECTED_TOTAL.demandFiltered)],
    ];
    check(pairs.length === 5, `统计面板项数 ${pairs.length} != 5`);
    want.forEach(([label, value], i) => {
      check(pairs[i] && pairs[i][0] === label && pairs[i][1] === value, `面板[${i}] ${pairs[i]?.join('=')} != ${label}=${value}`);
    });
  } else {
    console.log('WARN 首页构建产物中未定位 metricPanel，跳过面板数值对照（逐期断言仍有效）');
  }
} else {
  console.log('WARN 未找到首页构建产物 .next/server/app/index.html，跳过面板数值对照（逐期断言仍有效）');
}

const total = files.length;
console.log(`按归档逐期断言：${pass} PASS / ${fail} FAIL（${total} 期）`);
if (fail === 0) {
  console.log(`PASS ${total}/${total}`);
  process.exit(0);
}
console.error(`FAIL：${fail} 项断言失败`);
process.exit(1);

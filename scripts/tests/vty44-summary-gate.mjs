import assert from 'node:assert/strict';
import { cleanSummary, loadFilters, selectNews, summaryMinFromEnv } from '../generate-daily-tech.mjs';

// VTY-44：固定 fixture 离线跑选品门槛，不联网、不写归档。
const SUMMARY_MIN = 20;
const SOURCES = ['S1', 'S2', 'S3', 'S4', 'S5', 'S6'];

function summaryFor(i) {
  return `这是第 ${i} 条候选的可用摘要，长度足够二十个字符以上。`;
}

function makeItem(i, source, { summary = summaryFor(i), lang = 'zh' } = {}) {
  return {
    title: `测试标题 ${i}`,
    link: `https://example.com/item/${i}`,
    source,
    date: '2026-12-10',
    lang,
    summary,
    ts: 1,
  };
}

function makeCluster(i, source, options = {}) {
  return { main: makeItem(i, source, options), related: [] };
}

function baseOptions(overrides = {}) {
  return {
    maxNews: 10,
    maxPerSource: 2,
    zhQuota: 6,
    enQuota: 4,
    summaryMin: SUMMARY_MIN,
    availableSources: SOURCES.length,
    ...overrides,
  };
}

function fixtureA() {
  const clusters = Array.from({ length: 12 }, (_, i) => makeCluster(i + 1, SOURCES[i % SOURCES.length]));
  return { clusters, dedupFill: [], dedupToday: [] };
}

function fixtureB() {
  const clusters = Array.from({ length: 12 }, (_, i) => {
    const empty = i >= 8;
    return makeCluster(i + 1, SOURCES[i % SOURCES.length], { summary: empty ? '' : summaryFor(i + 1) });
  });
  return { clusters, dedupFill: [], dedupToday: [] };
}

function distribution(items) {
  return items.reduce((acc, item) => {
    acc[item.source] = (acc[item.source] || 0) + 1;
    return acc;
  }, {});
}

// A 足量：12 个带摘要候选，选 10 条且不告警。
const a = selectNews(fixtureA(), baseOptions());
assert.equal(a.selected.length, 10, 'A 应选 10 条');
assert.ok(a.selected.every((item) => (item.summary || '').trim().length >= SUMMARY_MIN), 'A 选中项摘要均非空');
assert.equal(a.stats.summaryCandidateCount, 12, 'A summaryCandidateCount 应为 12');
assert.equal(a.stats.relaxedPerSourceCap, false, 'A 不应放宽单源上限');
assert.ok(!a.sourceWarnings.some((warning) => warning.includes('带摘要候选不足')), 'A 不应出现候选不足告警');

// B 不足：8 个带摘要 + 4 个空，仍选 10 条并告警。
const b = selectNews(fixtureB(), baseOptions());
assert.equal(b.selected.length, 10, 'B 应选 10 条');
assert.equal(b.stats.summaryCandidateCount, 8, 'B summaryCandidateCount 应为 8');
assert.ok(
  b.sourceWarnings.some((warning) => warning.includes('带摘要候选不足（8 条）')),
  'B 应出现「带摘要候选不足（8 条）」告警',
);

// C 只看主条：main 无摘要、related 有摘要，不计入候选。
const c = selectNews(
  {
    clusters: [{
      main: makeItem(1, 'S1', { summary: '' }),
      related: [{ ...makeItem(2, 'S2'), summary: summaryFor(2) }],
    }],
    dedupFill: [],
    dedupToday: [],
  },
  baseOptions(),
);
assert.equal(c.stats.summaryCandidateCount, 0, 'C related 摘要不应计入主条候选');
assert.equal(c.selected.length, 1, 'C 仍应选出该簇');

// D 关闭：summaryMin=0 时与 B 同一输入，不告警、按原逻辑选满。
const d = selectNews(fixtureB(), baseOptions({ summaryMin: 0 }));
assert.equal(d.selected.length, 10, 'D 应选 10 条');
assert.equal(d.stats.summaryCandidateCount, 12, 'D summaryMin=0 时按 0 字符门槛计数');
assert.ok(!d.sourceWarnings.some((warning) => warning.includes('带摘要候选不足')), 'D 不应告警');

// VTY-7 的 promo/样板清洗由这条断言覆盖：InfoQ 的「点击查看原文」应清洗为空。
const filters = await loadFilters();
const cleaned = cleanSummary(
  "<div align='right'><a href='https://www.infoq.cn/article/example'>点击查看原文></a></div>",
  filters,
);
assert.equal(cleaned.value, '', 'cleanSummary 应把「点击查看原文」清洗为空');

// SUMMARY_MIN 读取契约：默认 20、0 生效、非法值报错。
assert.equal(summaryMinFromEnv({}), 20, '未设置 SUMMARY_MIN 时应为 20');
assert.equal(summaryMinFromEnv({ SUMMARY_MIN: '' }), 20, '空字符串应按默认 20');
assert.equal(summaryMinFromEnv({ SUMMARY_MIN: '0' }), 0, 'SUMMARY_MIN=0 必须生效');
assert.equal(summaryMinFromEnv({ SUMMARY_MIN: '1000' }), 1000, 'SUMMARY_MIN=1000 应生效');
assert.throws(() => summaryMinFromEnv({ SUMMARY_MIN: '-1' }), /SUMMARY_MIN 非法/, '负数应报错');
assert.throws(() => summaryMinFromEnv({ SUMMARY_MIN: 'abc' }), /SUMMARY_MIN 非法/, '非数字应报错');

// 环境变量驱动的两次运行（AC-05）：0 不告警，1000 走不足分支并告警。
if (process.env.SUMMARY_MIN === '0') {
  const envRun = selectNews(fixtureB(), baseOptions({ summaryMin: summaryMinFromEnv(process.env) }));
  assert.equal(envRun.selected.length, 10, 'SUMMARY_MIN=0 应选满 10 条');
  assert.ok(!envRun.sourceWarnings.some((warning) => warning.includes('带摘要候选不足')), 'SUMMARY_MIN=0 不应告警');
}
if (process.env.SUMMARY_MIN === '1000') {
  const envRun = selectNews(fixtureB(), baseOptions({ summaryMin: summaryMinFromEnv(process.env) }));
  assert.equal(envRun.selected.length, 10, 'SUMMARY_MIN=1000 仍应选满 10 条');
  assert.ok(
    envRun.sourceWarnings.some((warning) => warning.includes('带摘要候选不足')),
    'SUMMARY_MIN=1000 应走不足分支并告警',
  );
}

// VTY-47 AC-02(d)：1204 分支（候选充足但受单源上限/去重限制选不满）的文案三例。
// 12 条带摘要候选只来自 2 个源 + maxPerSource=2，轮询只选出 4 条，其余被单源上限挡住，
// 于是必然落到 1204 未过滤池补齐循环，N / M / K 由该循环前后的 selected.length 决定。
function fixturePooled({ dedupToday = [], dedupFill = [] } = {}) {
  const clusters = Array.from({ length: 12 }, (_, i) => makeCluster(i + 1, SOURCES[i % 2]));
  return { clusters, dedupFill, dedupToday };
}

const blankSummary = '   ';

// E：补齐池在 dedupToday，6 条纯空白摘要 → N=12、M=4、K=6，补齐后 10 条。
const e = selectNews(
  fixturePooled({
    dedupToday: Array.from({ length: 6 }, (_, i) => makeItem(13 + i, 'S3', { summary: blankSummary })),
  }),
  baseOptions(),
);
assert.equal(e.stats.summaryCandidateCount, 12, 'E summaryCandidateCount 应为 12');
assert.equal(e.selected.length, 10, 'E 补齐后应 10 条');
const eWarning = e.sourceWarnings.find((warning) => warning.includes('未选满'));
assert.equal(
  eWarning,
  '带摘要候选受单源上限/去重限制未选满（候选 12 条，选出 4 条），已补齐 6 条',
  'E 应输出 M=4 / K=6 的 1204 文案',
);
assert.ok(!eWarning.includes('不足'), 'E 文案不得出现「不足」');
assert.ok(!eWarning.includes('已用无摘要条目补齐'), 'E 文案不得出现「已用无摘要条目补齐」');

// F：补齐池在 dedupFill（1 条带摘要 + 3 条纯空白）→ N=13、M=5、K=3，补齐后 8 条。
// 那条带摘要的池条目在更早的 last-resort 路径已被选中，1204 分支实补 3 条。
const f = selectNews(
  fixturePooled({
    dedupFill: [
      makeItem(13, 'S3', { summary: summaryFor(13) }),
      ...Array.from({ length: 3 }, (_, i) => makeItem(14 + i, 'S3', { summary: blankSummary })),
    ],
  }),
  baseOptions(),
);
assert.equal(f.stats.summaryCandidateCount, 13, 'F summaryCandidateCount 应为 13');
assert.equal(f.selected.length, 8, 'F 补齐后应 8 条');
const fWarning = f.sourceWarnings.find((warning) => warning.includes('未选满'));
assert.equal(
  fWarning,
  '带摘要候选受单源上限/去重限制未选满（候选 13 条，选出 5 条），已补齐 3 条',
  'F 应输出 M=5 / K=3 的 1204 文案',
);
assert.ok(!fWarning.includes('不足'), 'F 文案不得出现「不足」');
assert.ok(!fWarning.includes('已用无摘要条目补齐'), 'F 文案不得出现「已用无摘要条目补齐」');

// G：两个补齐池皆空 → N=12、M=4、K=0，补齐 0 条就不得宣称补过。
const g = selectNews(fixturePooled(), baseOptions());
assert.equal(g.stats.summaryCandidateCount, 12, 'G summaryCandidateCount 应为 12');
assert.equal(g.selected.length, 4, 'G 应只有 4 条');
const gWarning = g.sourceWarnings.find((warning) => warning.includes('未选满'));
assert.equal(
  gWarning,
  '带摘要候选受单源上限/去重限制未选满（候选 12 条，选出 4 条），未补齐（补齐池无可用条目）',
  'G 应输出 K=0 的 1204 文案',
);
assert.ok(!gWarning.includes('已补齐'), 'G 文案不得出现「已补齐」');
assert.ok(!gWarning.includes('已用无摘要条目补齐'), 'G 文案不得出现「已用无摘要条目补齐」');
assert.ok(!gWarning.includes('不足'), 'G 文案不得出现「不足」');

// 1096 分支（候选真不足，N < maxNews）文案逐字不变，VTY-44 的降级日判据依赖此串。
const shortOfCandidates = selectNews(fixtureB(), baseOptions());
assert.ok(
  shortOfCandidates.sourceWarnings.includes('带摘要候选不足（8 条），已用无摘要条目补齐'),
  'N < maxNews 时 1096 文案须逐字保持',
);

console.log('VTY-44 summary gate: PASS');
console.log(`A summaryCandidateCount=${a.stats.summaryCandidateCount} relaxedPerSourceCap=${a.stats.relaxedPerSourceCap}`);
console.log(`A source distribution=${JSON.stringify(distribution(a.selected))}`);
console.log(`B summaryCandidateCount=${b.stats.summaryCandidateCount} warnings=${JSON.stringify(b.sourceWarnings)}`);
console.log(`B source distribution=${JSON.stringify(distribution(b.selected))}`);
console.log(`C summaryCandidateCount=${c.stats.summaryCandidateCount}`);
console.log(`D summaryCandidateCount=${d.stats.summaryCandidateCount} warnings=${JSON.stringify(d.sourceWarnings)}`);
console.log(`E N=${e.stats.summaryCandidateCount} selected=${e.selected.length} warnings=${JSON.stringify(e.sourceWarnings)}`);
console.log(`F N=${f.stats.summaryCandidateCount} selected=${f.selected.length} warnings=${JSON.stringify(f.sourceWarnings)}`);
console.log(`G N=${g.stats.summaryCandidateCount} selected=${g.selected.length} warnings=${JSON.stringify(g.sourceWarnings)}`);
if (process.env.SUMMARY_MIN !== undefined) {
  console.log(`SUMMARY_MIN=${process.env.SUMMARY_MIN} env contract checked`);
}

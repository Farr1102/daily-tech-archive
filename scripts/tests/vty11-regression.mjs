// VTY-11 差分回归（簇成员口径）：同一候选列表下对比基线逻辑与新逻辑。
//
// 度量口径说明：
//   归档 news 数组的顺序是出报后经 groupBySource 按来源归组重排的结果，
//   不是原始候选顺序。因此不能拿「主条|||相关条」的有序对做度量，
//   应按「簇成员集合」比较：同一事件的所有报道是否仍在同一个簇里。
//
// 判定：
//   1. 拆散：基线的某个簇成员集合被新逻辑分成多个簇（事件被拆成多条主条）；
//   2. 合并：基线的多个簇被新逻辑并成一个簇（跨语言同事件终于合并，属本卡目标）；
//   3. 新增跨源簇：基线无对应簇的新簇，需人工确认是否确为同一事件。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const filters = JSON.parse(fs.readFileSync(path.join(REPO, 'config/news-filters.json'), 'utf8'));
const options = {
  cnEntities: filters.cnEntities, enEntities: filters.enEntities,
  productFamilies: filters.productFamilies, productQualifiers: filters.productQualifiers,
  productPlatforms: filters.productPlatforms,
  nearDuplicate: filters.clusterThreshold || 0.72,
  minKeywordOverlap: filters.clusterMinKeywordOverlap || 0.30,
  minEntityOverlap: filters.clusterMinEntityOverlap || 0.40,
  strongKeywordOverlap: filters.clusterStrongKeywordOverlap || 0.60,
  strongEntityOverlap: filters.clusterStrongEntityOverlap || 0.60,
};

const dir = path.join(REPO, 'daily-tech');
const files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();

function candidatesOf(report) {
  const out = [];
  for (const n of report.news || []) {
    out.push({ title: n.title, source: n.source, link: n.link });
    for (const rel of n.related || []) {
      out.push({ title: rel.title, source: rel.source || n.source, link: rel.link });
    }
  }
  return out;
}

// 只取含相关报道的簇，按成员集合排序后作为签名
function crossSourceClusters(clusters) {
  return clusters
    .filter((c) => c.related.length > 0)
    .map((c) => [c.main.title, ...c.related.map((r) => r.title)].sort().join(' ⧉ '))
    .sort();
}

const mod = await import(`file://${path.join(REPO, 'scripts/generate-daily-tech.mjs')}?diff2=${Date.now()}`);

// 基线固定为 VTY-11 改动之前的提交，不能用 HEAD：
// 否则提交之后 HEAD 就是新逻辑，差分变成自我对比，恒等于零差异。
const BASELINE_REF = process.env.VTY11_BASELINE_REF || '1190c8f';
const baselineSrc = execFileSync('git', ['show', `${BASELINE_REF}:scripts/generate-daily-tech.mjs`], {
  cwd: REPO, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
});
const tmpDir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'vty11-base2-'));
const tmpFile = path.join(tmpDir, 'baseline.mjs');
fs.writeFileSync(tmpFile, baselineSrc.replace(/from "\.\//g, `from "${REPO}/scripts/`));
const baseMod = await import(`file://${tmpFile}?b=${Date.now()}`);

let split = 0;
let merged = 0;
let added = 0;
const splitDetail = [];
const mergedDetail = [];
const addedDetail = [];
let baseTotal = 0;
let newTotal = 0;

for (const f of files) {
  const date = f.replace('.json', '');
  const report = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  const cands = candidatesOf(report);
  const base = crossSourceClusters(baseMod.clusterNews(cands.map((c) => ({ ...c })), options));
  const nw = crossSourceClusters(mod.clusterNews(cands.map((c) => ({ ...c })), options));
  baseTotal += base.length;
  newTotal += nw.length;

  const baseSets = new Set(base);
  const newSets = new Set(nw);

  // 逐个基线簇，看它在新逻辑里是否还完整存在（不被拆散）
  for (const b of base) {
    const members = b.split(' ⧉ ');
    // 该簇的成员在新逻辑里是否都聚在同一个簇中
    const groups = new Map();
    for (const m of members) {
      const hit = nw.find((c) => c.split(' ⧉ ').includes(m));
      const key = hit || '__gone__';
      groups.set(key, (groups.get(key) || 0) + 1);
    }
    if (groups.size > 1) {
      split++;
      splitDetail.push(`${date}  ${b}`);
    }
  }
  // 基线多个簇在新逻辑里并成一个 → 合并
  for (const n of nw) {
    if (baseSets.has(n)) continue;
    const members = n.split(' ⧉ ');
    const covered = base.filter((b) => members.some((m) => b.split(' ⧉ ').includes(m)));
    if (covered.length > 1) {
      merged++;
      mergedDetail.push(`${date}  ${covered.length} 个基线簇并为 1 个新簇：\n      ${n}`);
    } else {
      added++;
      addedDetail.push(`${date}  ${n}`);
    }
  }
}

console.log('===== 差分回归（簇成员集合口径）=====');
console.log(`基线参考提交        : ${BASELINE_REF}`);
console.log(`归档期数              : ${files.length}`);
console.log(`基线跨源簇数          : ${baseTotal}`);
console.log(`新逻辑跨源簇数        : ${newTotal}`);
console.log(`被拆散的簇            : ${split}`);
console.log(`被合并的簇（目标效果）: ${merged}`);
console.log(`全新簇（需人工确认）  : ${added}`);

if (splitDetail.length) {
  console.log('\n【拆散明细】');
  for (const d of splitDetail) console.log('  ✗ ' + d);
}
if (mergedDetail.length) {
  console.log('\n【合并明细】');
  for (const d of mergedDetail) console.log('  ✓ ' + d);
}
if (addedDetail.length) {
  console.log('\n【新簇明细】');
  for (const d of addedDetail) console.log('  + ' + d);
}

fs.rmSync(tmpDir, { recursive: true, force: true });
process.exit(split === 0 && added === 0 ? 0 : 1);

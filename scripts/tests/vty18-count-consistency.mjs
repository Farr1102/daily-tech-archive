// VTY-18 验证：首页描述期数、sitemap loc 条数、首页归档列表行数三处同源。
// 另测：人为制造一期解析失败的归档时，三处数字同步下降且失败记录可见。
import fs from 'node:fs';
import path from 'node:path';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const APP = path.join(REPO, '.next/server/app');

const readPage = (rel) => {
  for (const p of [path.join(APP, rel), path.join(APP, rel, 'index.html')]) {
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8');
  }
  return null;
};

function measure(label) {
  const home = readPage('index.html');
  const sitemap = readPage('sitemap.xml.body') || readPage('sitemap.xml') || '';

  const desc = (home.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '';
  const descCount = (desc.match(/已收录\s*(\d+)\s*期/) || [])[1];
  const rows = (home.match(/class="reportRow"/g) || []).length;
  const hrefs = [...home.matchAll(/href="(\/report\/[^"]+)"/g)].map((m) => m[1]);
  const uniqueHrefs = new Set(hrefs).size;
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  const reportLocs = locs.filter((l) => l.includes('/report/')).length;

  console.log(`\n===== ${label} =====`);
  console.log(`首页描述「已收录 N 期」 : ${descCount}`);
  console.log(`首页 a.reportRow 行数  : ${rows}`);
  console.log(`首页唯一 /report/ href : ${uniqueHrefs}`);
  console.log(`sitemap /report/ loc 数 : ${reportLocs}`);
  console.log(`sitemap 总 loc 数       : ${locs.length}`);

  const nums = [Number(descCount), rows, uniqueHrefs, reportLocs];
  const same = nums.every((n) => n === nums[0]);
  console.log(`三处数字一致            : ${same ? '是' : '否'}（${nums.join(', ')}）`);
  return { same, nums, desc };
}

// 正常态
const before = measure('正常态');

// 模拟一期解析失败：复制一期归档并破坏结构
const brokenDate = '2026-08-10';
const src = path.join(REPO, 'daily-tech', `${brokenDate}.json`);
const backup = fs.readFileSync(src);
fs.writeFileSync(src, '{ "date": "2026-08-10", "news": "not-an-array" }\n');
console.log(`\n已人为破坏 ${brokenDate}.json（news 不是数组），重新构建…`);

const { execFileSync } = await import('node:child_process');
try {
  execFileSync('npm', ['run', 'build'], { cwd: REPO, stdio: 'pipe', encoding: 'utf8' });
} catch (err) {
  console.log('构建失败:', (err.stdout || '').slice(-1500));
}
fs.writeFileSync(src, backup);
console.log(`已还原 ${brokenDate}.json`);

const after = measure('一期解析失败时');

console.log('\n===== 结论 =====');
const ok = before.same && after.same && after.nums[0] === before.nums[0] - 1;
console.log(`正常态三处一致        : ${before.same ? '是' : '否'}`);
console.log(`失败态三处一致        : ${after.same ? '是' : '否'}`);
console.log(`失败态数字同步下降 1  : ${after.nums[0] === before.nums[0] - 1 ? '是' : '否'}`);
console.log(`AC-03 结论            : ${ok ? '通过' : '不通过'}`);
process.exit(ok ? 0 : 1);

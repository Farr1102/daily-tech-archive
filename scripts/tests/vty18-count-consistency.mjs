// VTY-18 验证：首页描述期数、sitemap loc 条数、首页归档列表行数三处同源。
// 另测：人为制造一期解析失败的归档时，三处数字同步下降且失败记录可见。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const APP = path.join(REPO, '.next/server/app');

// 本脚本会重建 .next，与部署并发会互相清理 .next，报 ENOENT / EISDIR。
// 部署锁与 scripts/deploy-daily-tech.sh 共用：/tmp/daily-tech-archive-deploy.lock
const LOCK_FILE = process.env.DAILY_TECH_DEPLOY_LOCK || '/tmp/daily-tech-archive-deploy.lock';
if (fs.existsSync(LOCK_FILE)) {
  console.error(
    `检测到部署在进行（锁 ${LOCK_FILE}），本轮跳过。\n` +
      `本脚本会重建 .next，与 next build / opennext build 并发会命中 ENOENT 或 EISDIR。\n` +
      `确认无部署进程后重跑，或先移除锁：rmdir ${LOCK_FILE}`,
  );
  process.exit(2);
}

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

const { execFileSync: exec } = await import('node:child_process');

// 重建必须在每次测量前跑，并且要能区分「构建失败」与「因锁被占用而跳过」。
// npm run build 在 build 锁被占用时以退出码 75 跳过，此时 .next 保持旧内容，
// 继续测量就会读到上一轮的陈旧数字，得出假结论。
function build(label) {
  try {
    exec('npm', ['run', 'build'], { cwd: REPO, stdio: 'pipe', encoding: 'utf8' });
    return true;
  } catch (err) {
    const status = err.status ?? (err.stdout ? 'see output' : 'unknown');
    const out = (err.stdout || '') + (err.stderr || '');
    if (status === 75) {
      console.error(`构建在「${label}」被跳过（退出码 75，build 锁被占用）。`);
      console.error('本轮结论无效：.next 仍是旧内容，测到的是陈旧数字。请待部署结束后重跑。');
      process.exit(2);
    }
    console.error(`构建失败（${label}，退出码 ${status}）：`);
    console.error(out.slice(-1500));
    process.exit(1);
  }
}

// 先构建一次，确保正常态测的是当前归档而不是上一轮的 .next
console.log('构建当前状态…');
build('正常态');

// 正常态
const before = measure('正常态');

// 模拟一期解析失败：复制一期归档并破坏结构
const brokenDate = '2026-08-10';
const src = path.join(REPO, 'daily-tech', `${brokenDate}.json`);
const backup = fs.readFileSync(src);

// 还原必须可靠：build() 失败或被锁跳过时走的是 process.exit()，
// 而 process.exit() 不会执行 try/finally（Node 的 process.exit 是立即终止，
// 不做栈展开），所以 finally 兜不住。改用 exit 监听器：process.exit()
// 与正常退出都会触发 exit 事件，信号中断也一并处理。
let restoreNeeded = false;
const restoreArchive = () => {
  if (!restoreNeeded) return;
  restoreNeeded = false;
  try {
    fs.writeFileSync(src, backup);
    console.log(`已还原 ${brokenDate}.json`);
  } catch (err) {
    console.error(`还原 ${brokenDate}.json 失败：${err.message}`);
  }
};
process.on('exit', restoreArchive);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    restoreArchive();
    process.exit(1);
  });
}

fs.writeFileSync(src, '{ "date": "2026-08-10", "news": "not-an-array" }\n');
restoreNeeded = true;
console.log(`\n已人为破坏 ${brokenDate}.json（news 不是数组），重新构建…`);

// 测试钩子：在破坏归档之后模拟一次构建失败，用来验证坏归档一定会被还原。
// 正常使用不设这个变量。
if (process.env.VTY18_FAIL_AFTER_BREAK === '1') {
  console.error('测试钩子：在破坏归档之后模拟构建失败。');
  process.exit(1);
}

build('一期解析失败');
restoreArchive();

const after = measure('一期解析失败时');

// 把 .next 恢复到正常态，别把「一期损坏」时的产物留给后续使用
console.log('\n还原后重建，恢复 .next 到正常态…');
build('还原');

console.log('\n===== 结论 =====');
const ok = before.same && after.same && after.nums[0] === before.nums[0] - 1;
console.log(`正常态三处一致        : ${before.same ? '是' : '否'}`);
console.log(`失败态三处一致        : ${after.same ? '是' : '否'}`);
console.log(`失败态数字同步下降 1  : ${after.nums[0] === before.nums[0] - 1 ? '是' : '否'}`);
console.log(`AC-03 结论            : ${ok ? '通过' : '不通过'}`);
process.exit(ok ? 0 : 1);

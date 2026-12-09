// VTY-19 验证：通知失败不阻断归档写入与提交。
//
// 场景：用会失败的 webhook 跑一次完整生成器，确认
//   1. 生成器退出码为 0（工作流不会挂，Commit archive 步骤照常执行）；
//   2. 归档的 .md 与 .json 都被写出；
//   3. 归档 JSON 里的 notification 字段记录了失败原因（AC-02）；
//   4. 仓库里的 daily-tech/ 不被污染；
//   5. 正常路径没回归。
//
// 用法：node scripts/tests/vty19-notification-decoupled.mjs
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const OUT = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'vty19-out-'));

let pass = 0;
let fail = 0;
const check = (name, actual, expected) => {
  const ok = String(actual) === String(expected);
  console.log(`${ok ? 'PASS' : 'FAIL'}\t${name}${ok ? '' : `\t期望 ${expected}，实际 ${actual}`}`);
  ok ? pass++ : fail++;
};

// 假的 webhook 服务：先跑一个返回 500 的，再跑一个业务码非 0 的。
function startWebhook(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

// 用异步 spawn 而不是 execFileSync：execFileSync 会阻塞本进程的事件循环，
// 本地假 webhook 服务就无法响应，请求会一直等到超时。
function runGenerator(webhookUrl) {
  const outDir = fs.mkdtempSync(path.join(OUT, 'run-'));
  return new Promise((resolve) => {
    const child = spawn('node', ['scripts/generate-daily-tech.mjs'], {
      cwd: REPO,
      env: {
        ...process.env,
        DAILY_TECH_OUTPUT_DIR: outDir,
        FEISHU_WEBHOOK_URL: webhookUrl,
        SEND_FEISHU: 'true',
        DAILY_TECH_GENERATED_BY: 'vty19-verify',
      },
    });
    let stdout = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stdout += d.toString(); });
    child.on('close', (status) => resolve({ status: status ?? 1, stdout, outDir }));
  });
}

function readArchive(outDir) {
  const files = fs.readdirSync(outDir).filter((f) => f.endsWith('.json'));
  if (!files.length) return null;
  return JSON.parse(fs.readFileSync(path.join(outDir, files[0]), 'utf8'));
}

const repoDirtyBefore = execFileSync('git', ['status', '--short', 'daily-tech/'], {
  cwd: REPO, encoding: 'utf8',
});

console.log('===== 场景一：webhook 返回 HTTP 500 =====');
{
  const { server, port } = await startWebhook((req, res) => {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ msg: '内部错误' }));
  });
  const result = await runGenerator(`http://127.0.0.1:${port}/hook`);
  server.close();

  check('HTTP 500 时生成器退出码为 0（不阻断工作流）', result.status, '0');
  const archive = readArchive(result.outDir);
  check('HTTP 500 时归档 JSON 仍被写出', archive ? 'yes' : 'no', 'yes');
  check('HTTP 500 时归档 Markdown 仍被写出',
    fs.readdirSync(result.outDir).some((f) => f.endsWith('.md')) ? 'yes' : 'no', 'yes');
  check('HTTP 500 时 notification 记录了 attempted', archive?.notification?.attempted, 'true');
  check('HTTP 500 时 notification 记录了 delivered=false', archive?.notification?.delivered, 'false');
  check('HTTP 500 时 notification 记录了 HTTP 状态码', archive?.notification?.status, '500');
  check('HTTP 500 时 notification 有可读原因',
    String(archive?.notification?.reason || '').includes('500') ? 'yes' : 'no', 'yes');
  check('HTTP 500 时工作流日志里有失败说明',
    result.stdout.includes('Feishu delivery failed') ? 'yes' : 'no', 'yes');
  check('HTTP 500 时工作流日志说明了不影响出报',
    result.stdout.includes('通知失败不影响出报') ? 'yes' : 'no', 'yes');
}

console.log('\n===== 场景二：webhook 业务码非 0 =====');
{
  const { server, port } = await startWebhook((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 19001, msg: '签名校验失败' }));
  });
  const result = await runGenerator(`http://127.0.0.1:${port}/hook`);
  server.close();

  check('业务码非 0 时生成器退出码为 0', result.status, '0');
  const archive = readArchive(result.outDir);
  check('业务码非 0 时归档 JSON 仍被写出', archive ? 'yes' : 'no', 'yes');
  check('业务码非 0 时 notification 记录了 attempted', archive?.notification?.attempted, 'true');
  check('业务码非 0 时 notification 记录了 delivered=false', archive?.notification?.delivered, 'false');
  check('业务码非 0 时 notification 记录了业务码', archive?.notification?.code, '19001');
  check('业务码非 0 时 notification 有可读原因',
    String(archive?.notification?.reason || '').includes('19001') ? 'yes' : 'no', 'yes');
}

console.log('\n===== 场景三：正常路径没回归 =====');
{
  const { server, port } = await startWebhook((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 0, msg: 'ok' }));
  });
  const result = await runGenerator(`http://127.0.0.1:${port}/hook`);
  server.close();

  check('正常路径退出码为 0', result.status, '0');
  const archive = readArchive(result.outDir);
  check('正常路径归档 JSON 被写出', archive ? 'yes' : 'no', 'yes');
  check('正常路径 notification.delivered=true', archive?.notification?.delivered, 'true');
  check('正常路径 notification.attempted=true', archive?.notification?.attempted, 'true');
  check('正常路径日志里有成功提示',
    result.stdout.includes('Feishu delivery succeeded') ? 'yes' : 'no', 'yes');
}

console.log('\n===== 仓库未被污染 =====');
const repoDirtyAfter = execFileSync('git', ['status', '--short', 'daily-tech/'], {
  cwd: REPO, encoding: 'utf8',
});
check('仓库 daily-tech/ 与验证前一致', repoDirtyAfter, repoDirtyBefore);

console.log(`\n失败 ${fail} 项`);
fs.rmSync(OUT, { recursive: true, force: true });
process.exit(fail === 0 ? 0 : 1);

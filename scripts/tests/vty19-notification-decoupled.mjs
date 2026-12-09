// VTY-19 验证：通知失败不阻断归档写入与提交。
//
// 场景：用本地 webhook 跑完整生成器，确认
//   1. 生成器退出码为 0（工作流不会挂，Commit archive 步骤照常执行）；
//   2. 归档的 .md 与 .json 都被写出；
//   3. 归档 JSON 里的 notification 字段记录了失败原因（AC-02）；
//   4. 仓库里的 daily-tech/ 不被污染；
//   5. 正常路径没回归，超时后进程退出且端口可重新绑定。
//
// 用法：node scripts/tests/vty19-notification-decoupled.mjs
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'vty19-out-'));
const fixturePath = path.join(OUT, 'mock-feeds.mjs');
// 保留本地 webhook 的真实连接，其余数据源只返回空夹具。
fs.writeFileSync(fixturePath, `
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (new URL(url).hostname === '127.0.0.1') return realFetch(url, options);
  return new Response('{}');
};
`);

let pass = 0;
let fail = 0;
const check = (name, actual, expected) => {
  const ok = String(actual) === String(expected);
  console.log(`${ok ? 'PASS' : 'FAIL'}\t${name}${ok ? '' : `\t期望 ${expected}，实际 ${actual}`}`);
  ok ? pass++ : fail++;
};

function startWebhook(handler, port = 0) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

function closeWebhook(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
}

// 用异步 spawn 而不是 execFileSync：execFileSync 会阻塞本进程的事件循环，
// 本地假 webhook 服务就无法响应，请求会一直等到超时。
function runGenerator(webhookUrl, feishuTimeoutMs = '') {
  const outDir = fs.mkdtempSync(path.join(OUT, 'run-'));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', fixturePath, 'scripts/generate-daily-tech.mjs'], {
      cwd: REPO,
      timeout: 18_000,
      killSignal: 'SIGKILL',
      env: {
        ...process.env,
        DAILY_TECH_OUTPUT_DIR: outDir,
        FEISHU_WEBHOOK_URL: webhookUrl,
        FEISHU_TIMEOUT_MS: String(feishuTimeoutMs),
        SEND_FEISHU: 'true',
        DAILY_TECH_GENERATED_BY: 'vty19-verify',
      },
    });
    let stdout = '';
    child.stdout.on('data', (d) => { stdout += d.toString(); });
    child.stderr.on('data', (d) => { stdout += d.toString(); });
    child.once('error', reject);
    child.once('close', (status, signal) => resolve({ status, signal, pid: child.pid, stdout, outDir }));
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
  await closeWebhook(server);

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
  await closeWebhook(server);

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
  await closeWebhook(server);

  check('正常路径退出码为 0', result.status, '0');
  const archive = readArchive(result.outDir);
  check('正常路径归档 JSON 被写出', archive ? 'yes' : 'no', 'yes');
  check('正常路径 notification.delivered=true', archive?.notification?.delivered, 'true');
  check('正常路径 notification.attempted=true', archive?.notification?.attempted, 'true');
  check('正常路径日志里有成功提示',
    result.stdout.includes('Feishu delivery succeeded') ? 'yes' : 'no', 'yes');
}

for (const scenario of [
  { name: '连接后无响应', timeoutMs: 10_000, overrideMs: '', sendsPartialBody: false },
  { name: '响应正文未读完', timeoutMs: 400, overrideMs: 400, sendsPartialBody: true },
]) {
  console.log(`\n===== 场景：${scenario.name} =====`);
  let requests = 0;
  let acceptedAt;
  const { server, port } = await startWebhook((request, response) => {
    requests += 1;
    acceptedAt ??= performance.now();
    request.resume();
    if (scenario.sendsPartialBody) {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.write('{"code":');
    }
  });

  let result;
  try {
    result = await runGenerator(`http://127.0.0.1:${port}/hook`, scenario.overrideMs);
  } finally {
    await closeWebhook(server);
  }

  const elapsedMs = Math.round(performance.now() - acceptedAt);
  const archive = readArchive(result.outDir);
  check('收到一次 webhook 请求，无重试', requests, 1);
  check(`超时后自然退出 0（${elapsedMs} ms）`, result.status, 0);
  check('未触发测试进程的强制结束', result.signal, null);
  check('在超时上限及 3 秒退出余量内完成', elapsedMs <= scenario.timeoutMs + 3_000, true);
  check('归档 JSON 仍正常写出', Array.isArray(archive?.news), true);
  check('同日 Markdown 仍正常写出', fs.existsSync(path.join(result.outDir, `${archive?.date}.md`)), true);
  check('notification 记录 attempted=true', archive?.notification?.attempted, true);
  check('notification 记录 delivered=false', archive?.notification?.delivered, false);
  check('超时原因包含配置的上限', archive?.notification?.reason, `飞书 webhook 请求超时（${scenario.timeoutMs} ms）`);
  check('日志记录超时与归档继续', result.stdout.includes('请求超时') && result.stdout.includes('通知失败不影响出报'), true);

  let childExited = false;
  try {
    process.kill(result.pid, 0);
  } catch (error) {
    childExited = error.code === 'ESRCH';
  }
  check('生成器进程已退出', childExited, true);

  const rebound = await startWebhook((_request, response) => response.end(), port);
  check('测试端口可以重新绑定', rebound.port, port);
  await closeWebhook(rebound.server);
}

console.log('\n===== 仓库未被污染 =====');
const repoDirtyAfter = execFileSync('git', ['status', '--short', 'daily-tech/'], {
  cwd: REPO, encoding: 'utf8',
});
check('仓库 daily-tech/ 与验证前一致', repoDirtyAfter, repoDirtyBefore);

console.log(`\n通过 ${pass} 项，失败 ${fail} 项`);
fs.rmSync(OUT, { recursive: true, force: true });
process.exit(fail === 0 ? 0 : 1);

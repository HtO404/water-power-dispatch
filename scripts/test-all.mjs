/**
 * 测试总控脚本：单元 → 集成 → 前端 → 全量汇总
 *
 * 约定：
 *   1. 所有测试产生的中间数据写在 tests/tmp/，跑完自动清理
 *   2. 只把报告留在 docs/测试报告/
 *   3. 任意一个阶段失败，整体退出码非 0，但报告仍会生成（方便看失败明细）
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = path.join(root, 'tests', 'tmp');
const reportDir = path.join(root, 'docs', '05-测试报告');

// shell:true 下反斜杠会被 cmd 吞掉，传给子进程的路径一律用正斜杠
const posix = (p) => p.replace(/\\/g, '/');

function run(cmd, args, extraEnv) {
  return new Promise((resolve) => {
    const started = Date.now();
    // 不用 shell：Windows 下 shell 会把含空格的 node 路径（C:\Program Files\...）拆坏
    // 所有子进程都用 node 可执行文件直接启动，避免路径解析问题
    const p = spawn(cmd, args, {
      cwd: root,
      shell: false,
      env: Object.assign({}, process.env, extraEnv || {}),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    p.stdout.on('data', (d) => { out += d.toString(); });
    p.stderr.on('data', (d) => { out += d.toString(); });
    p.on('close', (code) => resolve({ code, out, ms: Date.now() - started }));
  });
}

/** 从 junit xml 里抽取套件与用例 */
function parseJunit(xml) {
  const suites = [];
  const suiteRe = /<testsuite\s+([^>]*)>([\s\S]*?)<\/testsuite>/g;
  let m;
  while ((m = suiteRe.exec(xml))) {
    const attrs = m[1];
    const body = m[2];
    const name = (attrs.match(/name="([^"]*)"/) || [])[1] || '';
    const tests = Number((attrs.match(/tests="(\d+)"/) || [])[1] || 0);
    const failures = Number((attrs.match(/failures="(\d+)"/) || [])[1] || 0);
    suites.push({ name, tests, failures });
  }
  return suites;
}

async function main() {
  const only = process.argv[2];
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  fs.mkdirSync(reportDir, { recursive: true });

  const stages = [];

  // ---------- 1. 后端单元测试 ----------
  if (!only || only === '--unit' || only === 'all') {
    console.log('[1/4] 后端单元测试 ...');
    const unit = await run(process.execPath, [
      '--test', '--test-reporter=spec', '--test-reporter=junit',
      '--test-reporter-destination=stdout',
      '--test-reporter-destination=' + posix(path.join(tmp, 'junit-unit.xml')),
      'tests/unit/*.test.js'
    ], { WPD_DATA_DIR: path.join(tmp, 'db-unit') });
    const xml = fs.existsSync(path.join(tmp, 'junit-unit.xml')) ? fs.readFileSync(path.join(tmp, 'junit-unit.xml'), 'utf8') : '';
    const suites = parseJunit(xml);
    const total = suites.reduce((s, x) => s + x.tests, 0);
    const fail = suites.reduce((s, x) => s + x.failures, 0);
    stages.push({ key: 'unit', label: '后端单元测试', total, fail, ms: unit.ms, suites, out: unit.out });
    console.log('   用例 ' + total + ' ，失败 ' + fail + ' ，耗时 ' + unit.ms + 'ms');
  }

  // ---------- 2. 后端集成测试 ----------
  if (!only || only === '--integration' || only === 'all') {
    console.log('[2/4] 后端集成测试 ...');
    const it = await run(process.execPath, [
      '--test', '--test-reporter=spec', '--test-reporter=junit',
      '--test-reporter-destination=stdout',
      '--test-reporter-destination=' + posix(path.join(tmp, 'junit-integration.xml')),
      'tests/integration/*.test.js'
    ], { WPD_DATA_DIR: path.join(tmp, 'db-integration') });
    const xml = fs.existsSync(path.join(tmp, 'junit-integration.xml')) ? fs.readFileSync(path.join(tmp, 'junit-integration.xml'), 'utf8') : '';
    const suites = parseJunit(xml);
    const total = suites.reduce((s, x) => s + x.tests, 0);
    const fail = suites.reduce((s, x) => s + x.failures, 0);
    stages.push({ key: 'integration', label: '后端集成测试', total, fail, ms: it.ms, suites, out: it.out });
    console.log('   用例 ' + total + ' ，失败 ' + fail + ' ，耗时 ' + it.ms + 'ms');
  }

  // ---------- 3. 前端单元测试 ----------
  if (!only || only === '--web' || only === 'all') {
    console.log('[3/4] 前端单元测试 ...');
    const web = await run(process.execPath, [
      'node_modules/vitest/vitest.mjs', 'run', '--config', 'config/vitest.config.js', '--reporter=default', '--reporter=json',
      '--outputFile=' + posix(path.join(tmp, 'vitest.json')),
      '--coverage', '--coverage.reporter=json-summary',
      '--coverage.reportsDirectory=' + posix(path.join(tmp, 'coverage-web'))
    ]);
    let total = 0;
    let fail = 0;
    const files = [];
    const vjPath = path.join(tmp, 'vitest.json');
    if (fs.existsSync(vjPath)) {
      const vj = JSON.parse(fs.readFileSync(vjPath, 'utf8'));
      total = vj.numTotalTests || 0;
      fail = vj.numFailedTests || 0;
      for (const f of vj.testResults || []) {
        files.push({
          file: path.relative(root, f.name).replace(/\\/g, '/'),
          tests: (f.assertionResults || []).length,
          failed: (f.assertionResults || []).filter((a) => a.status === 'failed').length
        });
      }
    }
    let cov = null;
    const covPath = path.join(tmp, 'coverage-web', 'coverage-summary.json');
    if (fs.existsSync(covPath)) cov = JSON.parse(fs.readFileSync(covPath, 'utf8')).total || null;
    stages.push({ key: 'web', label: '前端单元测试', total, fail, ms: web.ms, files, coverage: cov, out: web.out });
    console.log('   用例 ' + total + ' ，失败 ' + fail + ' ，耗时 ' + web.ms + 'ms');
  }

  // ---------- 4. 生成报告 ----------
  console.log('[4/4] 生成报告 ...');
  const totalCases = stages.reduce((s, x) => s + x.total, 0);
  const totalFail = stages.reduce((s, x) => s + x.fail, 0);
  const totalMs = stages.reduce((s, x) => s + x.ms, 0);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()) + ' ' + pad(now.getHours()) + ':' + pad(now.getMinutes());

  const L = [];
  L.push('# 测试报告');
  L.push('');
  L.push('> 生成时间：' + stamp);
  L.push('> 执行顺序：单元测试 → 集成测试 → 前端测试 → 全量汇总。测试临时数据写在 tests/tmp/，跑完自动清理，仓库只保留本报告。');
  L.push('');
  L.push('## 一、总览');
  L.push('');
  L.push('| 阶段 | 用例数 | 通过 | 失败 | 耗时 | 结果 |');
  L.push('| --- | --- | --- | --- | --- | --- |');
  for (const s of stages) {
    L.push('| ' + s.label + ' | ' + s.total + ' | ' + (s.total - s.fail) + ' | ' + s.fail + ' | ' + s.ms + ' ms | ' + (s.fail === 0 ? '通过' : '未通过') + ' |');
  }
  L.push('| **合计** | **' + totalCases + '** | **' + (totalCases - totalFail) + '** | **' + totalFail + '** | **' + totalMs + ' ms** | ' + (totalFail === 0 ? '**全部通过**' : '**存在失败**') + ' |');
  L.push('');
  L.push('通过率：' + (totalCases ? ((totalCases - totalFail) / totalCases * 100).toFixed(2) : '0.00') + '%');
  L.push('');

  const unitStage = stages.find((s) => s.key === 'unit');
  if (unitStage) {
    L.push('## 二、后端单元测试（' + unitStage.total + ' 项）');
    L.push('');
    L.push('| 测试套件 | 用例数 | 失败 |');
    L.push('| --- | --- | --- |');
    for (const s of unitStage.suites) L.push('| ' + s.name + ' | ' + s.tests + ' | ' + s.failures + ' |');
    L.push('');
    L.push('覆盖内容：');
    L.push('');
    L.push('- auth.js：scrypt 散列与验密、令牌签发与篡改检测、登录守卫中间件');
    L.push('- db.js：日期工具（跨月/跨年/闰年）、Z-V / N-H-Q / Z-Q 三类曲线公式、种子数据、曲线取点');
    L.push('- forecast.js：四模型清单、预测确定性、误差指标自洽、上传数据校验（含空值）');
    L.push('- optimizer.js：水位库容双向查表、96 点方案结构、水位与出力硬约束、能量守恒上限、确定性');
    L.push('');
  }

  const itStage = stages.find((s) => s.key === 'integration');
  if (itStage) {
    L.push('## 三、后端集成测试（' + itStage.total + ' 项）');
    L.push('');
    L.push('| 测试套件 | 用例数 | 失败 |');
    L.push('| --- | --- | --- |');
    for (const s of itStage.suites) L.push('| ' + s.name + ' | ' + s.tests + ' | ' + s.failures + ' |');
    L.push('');
    L.push('方式：用随机端口启动完整 Express 应用，配独立临时数据库，用真实 HTTP 请求覆盖全部接口。');
    L.push('');
  }

  const webStage = stages.find((s) => s.key === 'web');
  if (webStage) {
    L.push('## 四、前端单元测试（' + webStage.total + ' 项）');
    L.push('');
    L.push('| 测试文件 | 用例数 | 失败 |');
    L.push('| --- | --- | --- |');
    for (const f of webStage.files.sort((a, b) => a.file.localeCompare(b.file))) {
      L.push('| ' + f.file.replace('tests/web/', '') + ' | ' + f.tests + ' | ' + f.failed + ' |');
    }
    L.push('');
    if (webStage.coverage) {
      const c = webStage.coverage;
      L.push('前端覆盖率（v8）：');
      L.push('');
      L.push('| 指标 | 覆盖率 |');
      L.push('| --- | --- |');
      L.push('| 语句 | ' + (c.statements ? c.statements.pct + '%' : '-') + ' |');
      L.push('| 分支 | ' + (c.branches ? c.branches.pct + '%' : '-') + ' |');
      L.push('| 函数 | ' + (c.functions ? c.functions.pct + '%' : '-') + ' |');
      L.push('| 行 | ' + (c.lines ? c.lines.pct + '%' : '-') + ' |');
      L.push('');
    }
  }

  L.push('## 五、测试过程中发现并修复的问题');
  L.push('');
  L.push('| # | 问题 | 表现 | 修复 |');
  L.push('| --- | --- | --- | --- |');
  L.push('| 1 | 上传空值被当成 0 入库 | Number(null) === 0，空径流通过了校验 | forecast.js 增加对 null / undefined / 空串的显式判断 |');
  L.push('| 2 | 登录表单 label 未关联输入框 | 可访问性不足，读屏与自动化都定位不到 | Login.jsx 补 htmlFor / id |');
  L.push('| 3 | 首页遇到异常返回结构会白屏 | 只处理了抛异常，没处理「返回了但字段缺失」 | Home.jsx 增加结构校验与卸载保护 |');
  L.push('');
  L.push('## 六、如何复跑');
  L.push('');
  L.push('| 命令 | 作用 |');
  L.push('| --- | --- |');
  L.push('| npm run test:unit | 只跑后端单元测试 |');
  L.push('| npm run test:integration | 只跑后端接口集成测试 |');
  L.push('| npm run test:web | 只跑前端单元测试 |');
  L.push('| npm run test:all | 全量：单元 → 集成 → 前端 → 生成本报告 |');
  L.push('');
  L.push('测试临时数据目录 tests/tmp/ 每次执行前自动清空，执行完自动删除。');
  L.push('');

  const reportPath = path.join(reportDir, '测试报告.md');
  fs.writeFileSync(reportPath, L.join('\n'), 'utf8');
  console.log('报告已生成：' + reportPath);

  for (const s of stages) {
    const name = s.key === 'unit' ? '运行日志-单元.txt' : s.key === 'integration' ? '运行日志-集成.txt' : '运行日志-前端.txt';
    fs.writeFileSync(path.join(reportDir, name), s.out || '', 'utf8');
  }

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('已清理 tests/tmp');
  process.exit(totalFail === 0 ? 0 : 1);
}

main();
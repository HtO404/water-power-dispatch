/**
 * 打包成品验收（A6）：Playwright 启动 release/win-unpacked 下打包后的 exe（不是开发源码），
 * 全部通过页面导入模型并重新预测；之后把 LSTM B 文件导入，确认无需重新打包/改代码即可使用。
 * 同时断言 exe 与 resources/app.asar 的 sha256、mtime 在整个过程前后不变。
 */
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  ROOT, SAMPLES, ARTIFACTS, expected, seedUserData, launchApp, login,
  importModelViaPage, openForecast, openUpload, forecastSelects, runForecastViaPage,
  readTable, expectTableMatchesOracle, withinTol
} from './helpers.mjs';

test.describe.configure({ mode: 'serial' });

const UNPACKED = path.join(ROOT, 'release', 'win-unpacked');
const EXE = fs.existsSync(UNPACKED) ? path.join(UNPACKED, fs.readdirSync(UNPACKED).find((f) => f.toLowerCase().endsWith('.exe'))) : '';
const ASAR = path.join(UNPACKED, 'resources', 'app.asar');
const LABEL = {
  rnn: 'RNN 日径流预报 · RNN',
  lstm: 'LSTM 日径流预报 · LSTM',
  gru: 'GRU 日径流预报 · GRU',
  transformer: 'Transformer 日径流预报 · Transformer',
  'lstm-alt': 'LSTM 日径流预报 B · LSTM',
  'gru-2var-w8': 'GRU 双变量（水位+径流，8 天窗口） · GRU'
};

let app;
let page;
let tmpBase;
let before;
function fingerprint() {
  const one = (p) => ({ sha256: crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'), size: fs.statSync(p).size, mtimeMs: fs.statSync(p).mtimeMs });
  return { exe: one(EXE), asar: one(ASAR) };
}
function cfgOf(key) { return JSON.parse(fs.readFileSync(path.join(SAMPLES, key + '.onnx.json'), 'utf8')); }

test.skip(!fs.existsSync(EXE) || !fs.existsSync(ASAR), '未找到 release/win-unpacked，先执行 npm run pack:dir');

test.beforeAll(async () => {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  tmpBase = path.join(ROOT, 'tests', 'tmp', 'e2e-packaged');
  const seeded = seedUserData(tmpBase);
  before = fingerprint();
  const launched = await launchApp({ userDataDir: seeded.userDataDir, executablePath: EXE });
  app = launched.app;
  page = launched.page;
  await login(page);
  // 先导入 5 个：四架构里的 rnn/lstm/gru/transformer + 双变量；LSTM B 留到热替换用例里再上传
  for (const key of ['rnn', 'lstm', 'gru', 'transformer', 'gru-2var-w8']) {
    const r = await importModelViaPage(page, key);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
  }
  fs.writeFileSync(path.join(ARTIFACTS, 'packaged-app.json'), JSON.stringify({ executable: EXE, version: '1.2.0', before }, null, 2));
});

test.afterAll(async () => {
  try { if (app) await app.close(); } catch (e) { /* ignore */ }
  try { fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 }); } catch (e) { console.warn('清理临时目录失败：' + e.message); }
});

test('打包版：四个架构均在页面上可选并完成预测，图表/列表与 Python 参考一致', async () => {
  await openForecast(page);
  const { station, model } = forecastSelects(page);
  await expect(station.locator('option', { hasText: 'ONNX样例站' })).toHaveCount(1);
  await station.selectOption({ label: 'ONNX样例站' });
  const summary = {};
  for (const key of ['rnn', 'lstm', 'gru', 'transformer']) {
    await expect(model.locator('option', { hasText: LABEL[key] })).toHaveCount(1);
    const { status, data } = await runForecastViaPage(page, { modelLabel: LABEL[key] });
    expect(status, JSON.stringify(data)).toBe(200);
    expect(data.format).toBe('wpd-onnx-v1');
    expect(data.architecture).toBe(cfgOf(key).architecture);
    const exp = expected.models[key];
    for (let i = 0; i < exp.series.length; i++) {
      if (exp.series[i].predicted !== null) expect(withinTol(data.series[i].predicted, exp.series[i].predicted)).toBe(true);
    }
    const table = await readTable(page);
    const tableMax = await expectTableMatchesOracle(table, exp, key);
    const canvas = page.locator('canvas').first();
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box.width).toBeGreaterThan(150);
    await page.screenshot({ path: path.join(ARTIFACTS, 'packaged-forecast-' + key + '.png') });
    summary[key] = { format: data.format, architecture: data.architecture, rows: table.length, tableMaxAbsDiff: tableMax, metrics: data.metrics };
  }
  fs.writeFileSync(path.join(ARTIFACTS, 'packaged-four-architectures.json'), JSON.stringify(summary, null, 2));
});

test('打包版：双变量窗口 8 模型页面可选并匹配参考（配置顺序 [level, inflow]）', async () => {
  const key = 'gru-2var-w8';
  const { status, data } = await runForecastViaPage(page, { modelLabel: LABEL[key] });
  expect(status, JSON.stringify(data)).toBe(200);
  expect(data.window).toBe(8);
  expect(data.variables).toEqual(['level', 'inflow']);
  expect(data.future).toEqual([]);
  const table = await readTable(page);
  await expectTableMatchesOracle(table, expected.models[key], key);
  fs.writeFileSync(path.join(ARTIFACTS, 'packaged-two-variable.json'), JSON.stringify({ window: data.window, variables: data.variables, future: data.future, note: data.note }, null, 2));
});

test('A6 打包版热替换：页面导入同接口的 LSTM B → 重新预测成功且匹配 B；exe 与 asar 哈希/修改时间不变', async () => {
  const expA = expected.models.lstm;
  const expB = expected.models['lstm-alt'];
  // 用 A 再预测一次，拿页面结果当对照（响应数值从表格读取）
  let r = await runForecastViaPage(page, { modelLabel: LABEL.lstm });
  expect(r.status).toBe(200);
  const tableA = await readTable(page);
  await expectTableMatchesOracle(tableA, expA, 'lstm');

  // 在页面「数据上传 → 加载模型」导入 LSTM B（与 A 同输入输出契约、不同权重与输出归一化参数）
  r = await importModelViaPage(page, 'lstm-alt');
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  expect(r.data.model.format).toBe('wpd-onnx-v1');
  const refs = await page.evaluate(async () => (await fetch('/api/forecast/models', { headers: { Authorization: 'Bearer ' + localStorage.getItem('wpd_token') } })).json());
  expect(refs.models.filter((m) => m.format === 'wpd-onnx-v1').length).toBe(6);

  await openForecast(page);
  const resultB = await runForecastViaPage(page, { stationLabel: 'ONNX样例站', modelLabel: LABEL['lstm-alt'] });
  expect(resultB.status, JSON.stringify(resultB.data)).toBe(200);
  expect(resultB.data.modelLabel).toContain('LSTM 日径流预报 B');
  const tableB = await readTable(page);
  const tableMax = await expectTableMatchesOracle(tableB, expB, 'lstm-alt');
  let maxAltVsBase = 0;
  for (let i = 0; i < expB.series.length; i++) {
    if (expB.series[i].predicted !== null) maxAltVsBase = Math.max(maxAltVsBase, Math.abs(expB.series[i].predicted - expA.series[i].predicted));
  }
  expect(maxAltVsBase).toBeGreaterThan(1e-3);
  await page.screenshot({ path: path.join(ARTIFACTS, 'packaged-hot-swap-lstm-alt.png') });

  const after = fingerprint();
  expect(after.exe.sha256).toBe(before.exe.sha256);
  expect(after.exe.mtimeMs).toBe(before.exe.mtimeMs);
  expect(after.asar.sha256).toBe(before.asar.sha256);
  expect(after.asar.mtimeMs).toBe(before.asar.mtimeMs);
  const userModels = fs.readdirSync(path.join(tmpBase, 'userData', 'data', 'models'));
  expect(userModels.length).toBeGreaterThanOrEqual(6);
  fs.writeFileSync(path.join(ARTIFACTS, 'hot-swap-packaged.json'), JSON.stringify({
    executable: EXE, before, after, exeUnchanged: after.exe.sha256 === before.exe.sha256, asarUnchanged: after.asar.sha256 === before.asar.sha256,
    tableMaxAbsDiffVsB: tableMax, maxAltVsBase, userModels
  }, null, 2));
  expect(after).toEqual(before);
});

test('打包版：缺水位站在页面上报「缺少输入变量 level」', async () => {
  await openForecast(page);
  const { status, data } = await runForecastViaPage(page, { stationLabel: 'ONNX缺水位站', modelLabel: LABEL['gru-2var-w8'] });
  expect(status).toBe(400);
  expect(data.code).toBe('ONNX_MISSING_INPUT');
  expect(data.error).toMatch(/缺少输入变量/);
  await expect(page.locator('div.tiny', { hasText: data.error }).last()).toBeVisible();
});

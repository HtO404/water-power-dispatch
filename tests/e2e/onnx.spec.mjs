/**
 * 页面级验收：Playwright 驱动真实 Electron 窗口，所有被测动作都走页面。
 * 覆盖 A1 四架构导入→下拉→重新预测→图表/表格；A2/A3/A4 与 Python 参考逐点一致；
 * A5 报错在页面可见；A6 的「更换模型」在开发构建里验证同接口不同权重（打包成品版见 packaged.spec.mjs）。
 * 造数：临时用户目录 + 种子库副本；真实用户目录不碰。
 */
import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT, SAMPLES, ARTIFACTS, expected, seedUserData, launchApp, login,
  importModelViaPage, openForecast, openUpload, forecastSelects, runForecastViaPage,
  readTable, expectTableMatchesOracle, withinTol, escapeRe
} from './helpers.mjs';

test.describe.configure({ mode: 'serial' });

const VALID = ['rnn', 'lstm', 'gru', 'transformer', 'lstm-alt', 'gru-2var-w8'];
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

function cfgOf(key) { return JSON.parse(fs.readFileSync(path.join(SAMPLES, key + '.onnx.json'), 'utf8')); }
function reportFile(name, obj) { fs.writeFileSync(path.join(ARTIFACTS, name), JSON.stringify(obj, null, 2)); }

test.beforeAll(async () => {
  fs.mkdirSync(ARTIFACTS, { recursive: true });
  tmpBase = path.join(ROOT, 'tests', 'tmp', 'e2e-run');
  const seeded = seedUserData(tmpBase);
  const launched = await launchApp({ userDataDir: seeded.userDataDir });
  app = launched.app;
  page = launched.page;
  await login(page);
  // 通过「数据上传 → 选择模型文件 → 加载模型」页面操作导入 6 个样例（4 架构 + 替换模型 + 双变量）
  for (const key of VALID) {
    const r = await importModelViaPage(page, key);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.model.format).toBe('wpd-onnx-v1');
  }
});

test.afterAll(async () => {
  try { if (app) await app.close(); } catch (e) { /* ignore */ }
  try { fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 }); } catch (e) { console.warn('清理临时目录失败：' + e.message); }
});

test('A1 四个架构：导入后出现在预报下拉，选中并点重新预测，图表/列表/指标都展示且响应 format=wpd-onnx-v1', async () => {
  await openForecast(page);
  const { station, model } = forecastSelects(page);
  await expect(station.locator('option', { hasText: 'ONNX样例站' })).toHaveCount(1);
  await station.selectOption({ label: 'ONNX样例站' });
  const summary = {};
  for (const key of ['rnn', 'lstm', 'gru', 'transformer']) {
    const cfg = cfgOf(key);
    await expect(model.locator('option', { hasText: LABEL[key] })).toHaveCount(1);
    const { status, data } = await runForecastViaPage(page, { modelLabel: LABEL[key] });
    expect(status, JSON.stringify(data)).toBe(200);
    expect(data.ok).toBe(true);
    expect(data.format).toBe('wpd-onnx-v1');
    expect(data.model).toMatch(/^file:\d+$/);
    expect(data.architecture).toBe(cfg.architecture);
    expect(data.modelLabel).toContain(cfg.name);
    const exp = expected.models[key];
    // 响应逐点对照 Python
    expect(data.series.length).toBe(exp.series.length);
    let apiMax = 0;
    for (let i = 0; i < exp.series.length; i++) {
      if (exp.series[i].predicted !== null) {
        const d = Math.abs(data.series[i].predicted - exp.series[i].predicted);
        apiMax = Math.max(apiMax, d);
        expect(withinTol(data.series[i].predicted, exp.series[i].predicted), key + ' 响应第 ' + i + ' 点超限').toBe(true);
      }
    }
    expect(data.future.length).toBe(exp.future.length);
    for (let i = 0; i < exp.future.length; i++) expect(withinTol(data.future[i], exp.future[i])).toBe(true);
    // 页面文案、指标、表格
    const doneMsg = page.locator('div.tiny', { hasText: '预测完成：' + cfg.name }).last();
    await expect(doneMsg).toBeVisible();
    await expect(doneMsg).toContainText('ONNX · ' + cfg.architecture + ' · 窗口 ' + cfg.window + ' 天');
    await expect(page.locator('div.tiny.muted', { hasText: '拟合准确度' }).last()).toBeVisible();
    const table = await readTable(page);
    const tableMax = await expectTableMatchesOracle(table, exp, key);
    // 图表 canvas 实际渲染出来（数据正确性以同一次响应的 series 与表格为准）
    const canvas = page.locator('canvas').first();
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    expect(box.width).toBeGreaterThan(150);
    expect(box.height).toBeGreaterThan(80);
    await page.screenshot({ path: path.join(ARTIFACTS, 'forecast-' + key + '.png') });
    summary[key] = { architecture: data.architecture, format: data.format, modelLabel: data.modelLabel, rows: table.length, apiMaxAbsDiff: apiMax, tableMaxAbsDiff: tableMax, metrics: data.metrics };
  }
  reportFile('four-architectures.json', summary);
  console.log('[E2E] 四架构结果：' + JSON.stringify(summary));
});

test('A3/A4 双变量 8 天窗口：按配置顺序 [level, inflow] 计算，匹配 Python；future 为空并提示', async () => {
  const key = 'gru-2var-w8';
  const exp = expected.models[key];
  const { status, data } = await runForecastViaPage(page, { modelLabel: LABEL[key] });
  expect(status, JSON.stringify(data)).toBe(200);
  expect(data.format).toBe('wpd-onnx-v1');
  expect(data.window).toBe(8);
  expect(data.variables).toEqual(['level', 'inflow']);
  expect(data.future).toEqual([]);
  expect(data.note).toMatch(/2 个输入变量/);
  for (let i = 0; i < exp.series.length; i++) {
    if (exp.series[i].predicted !== null) expect(withinTol(data.series[i].predicted, exp.series[i].predicted), '双变量第 ' + i + ' 点').toBe(true);
  }
  const table = await readTable(page);
  const tableMax = await expectTableMatchesOracle(table, exp, key);
  await expect(page.locator('div.tiny', { hasText: '不递推' }).last()).toBeVisible();
  await page.screenshot({ path: path.join(ARTIFACTS, 'forecast-gru-2var-w8.png') });
  reportFile('two-variable-window8.json', { status, window: data.window, variables: data.variables, future: data.future, note: data.note, tableMaxAbsDiff: tableMax, metrics: data.metrics });
});

test('A6(开发构建) 替换同接口模型 LSTM B：预测匹配 B 的参考值，且与 LSTM A 明显不同', async () => {
  const key = 'lstm-alt';
  const exp = expected.models[key];
  const { status, data } = await runForecastViaPage(page, { modelLabel: LABEL[key] });
  expect(status, JSON.stringify(data)).toBe(200);
  let maxVsAlt = 0;
  let maxAltVsBase = 0;
  for (let i = 0; i < exp.series.length; i++) {
    const p = exp.series[i].predicted;
    const base = expected.models.lstm.series[i].predicted;
    if (p === null) continue;
    expect(withinTol(data.series[i].predicted, p), 'B 模型第 ' + i + ' 点').toBe(true);
    maxVsAlt = Math.max(maxVsAlt, Math.abs(data.series[i].predicted - p));
    maxAltVsBase = Math.max(maxAltVsBase, Math.abs(p - base));
  }
  expect(maxVsAlt).toBeLessThanOrEqual(1e-3);
  expect(maxAltVsBase).toBeGreaterThan(1e-3);
  const table = await readTable(page);
  await expectTableMatchesOracle(table, exp, key);
  await page.screenshot({ path: path.join(ARTIFACTS, 'forecast-lstm-alt.png') });
  reportFile('hot-swap-dev.json', { maxVsAlt, maxAltVsBase, rows: table.length });
});

test('A5 运行时错误：缺输入变量、数据量不足、日期断档都在页面上显示具体原因，且清掉旧指标', async () => {
  await openForecast(page);
  const cases = [
    { name: '缺输入变量', stationLabel: 'ONNX缺水位站', modelLabel: LABEL['gru-2var-w8'], code: 'ONNX_MISSING_INPUT', re: /缺少输入变量/, extra: /level/ },
    { name: '数据量不足', stationLabel: 'ONNX短序列站', modelLabel: LABEL.rnn, code: 'ONNX_INSUFFICIENT_DATA', re: /数据量不足/, extra: /只有 5 天/ },
    { name: '日期不连续', stationLabel: 'ONNX断档站', modelLabel: LABEL.rnn, code: 'ONNX_DATA_GAP', re: /日期不连续/, extra: /2026-02-10/ }
  ];
  const out = [];
  for (const c of cases) {
    const { status, data } = await runForecastViaPage(page, { stationLabel: c.stationLabel, modelLabel: c.modelLabel });
    expect(status, JSON.stringify(data)).toBe(400);
    expect(data.ok).toBe(false);
    expect(data.code).toBe(c.code);
    expect(data.error).toMatch(c.re);
    expect(data.error).toMatch(c.extra);
    // 页面显示的就是后端的原始原因（不吞掉、不换成泛泛的“预测失败”）
    await expect(page.locator('div.tiny', { hasText: data.error }).last()).toBeVisible();
    await expect(page.getByText(/拟合准确度/)).toHaveCount(0);
    await page.screenshot({ path: path.join(ARTIFACTS, 'error-' + c.name + '.png') });
    out.push({ name: c.name, status, code: data.code, error: data.error });
  }
  reportFile('runtime-errors.json', out);
});

test('A5 导入阶段错误：缺配置/二维输入/双输入/多值输出/不支持的算子，页面显示具体原因', async () => {
  await openUpload(page);
  const input = page.locator('input[type=file][accept*=".onnx"]');
  // 只选 .onnx：前端直接提示缺配套配置，不发请求
  await input.setInputFiles([path.join(SAMPLES, 'rnn.onnx')]);
  await expect(page.getByText('已选择模型文件：rnn.onnx，点「加载模型」解析并登记', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '加载模型', exact: true }).click();
  await expect(page.getByText(/缺少模型配套配置：请把「rnn\.onnx」/)).toBeVisible();
  await page.screenshot({ path: path.join(ARTIFACTS, 'upload-error-missing-config.png') });

  const cases = [
    ['bad-rank2', /三维/],
    ['bad-two-inputs', /只支持 1 个输入张量/],
    ['bad-multi-output', /输出 3 个值/],
    ['bad-unsupported-op', /无法加载该文件|不兼容/]
  ];
  const out = [];
  for (const [key, re] of cases) {
    await input.setInputFiles([path.join(SAMPLES, key + '.onnx'), path.join(SAMPLES, key + '.onnx.json')]);
    await expect(page.getByText('已选择 2 个文件：' + key + '.onnx、' + key + '.onnx.json，点「加载模型」解析并登记', { exact: true })).toBeVisible();
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith('/api/models') && r.request().method() === 'POST'),
      page.getByRole('button', { name: '加载模型', exact: true }).click()
    ]);
    const data = await resp.json();
    expect(resp.status(), JSON.stringify(data)).toBe(400);
    expect(data.error).toMatch(re);
    await expect(page.locator('div.tiny', { hasText: '加载失败：' }).last()).toBeVisible();
    await expect(page.locator('div.tiny', { hasText: '加载失败：' }).last()).toContainText(data.error.slice(0, 24));
    await page.screenshot({ path: path.join(ARTIFACTS, 'upload-error-' + key + '.png') });
    out.push({ key, status: resp.status(), error: data.error });
  }
  reportFile('import-errors.json', out);

  // 失败导入不应出现在预报下拉里：仍然只有内置 4 个 + 之前成功的 6 个 ONNX
  await openForecast(page);
  const { model } = forecastSelects(page);
  await expect(model.locator('option')).toHaveCount(10);
  await expect(model.locator('option', { hasText: 'bad-' })).toHaveCount(0);
});

/**
 * Playwright × Electron 端到端验收的公共夹具：
 *   - 从 samples/onnx/expected.json 与 sample-inflow.csv 读「同一份原始输入 + Python 参考结果」
 *   - 造临时 Electron 用户目录：复制种子库 → 直接写 4 个测试电站与日数据（不改真实数据目录）
 *   - 启动真实 Electron 窗口（开发构建或打包后的 win-unpacked exe）并登录
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron } from '@playwright/test';
import { expect } from '@playwright/test';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..', '..');
export const SAMPLES = path.join(ROOT, 'samples', 'onnx');
export const ARTIFACTS = path.join(ROOT, 'tests', 'tmp', 'e2e-artifacts');
export const expected = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'expected.json'), 'utf8'));

export function loadRows() {
  const text = fs.readFileSync(path.join(SAMPLES, expected.csv), 'utf8').trim().split(/\r?\n/);
  const head = text[0].split(',');
  return text.slice(1).map((line) => {
    const cells = line.split(',');
    const row = {};
    head.forEach((k, i) => { row[k] = k === 'date' ? cells[i] : (cells[i] === '' ? null : Number(cells[i])); });
    return row;
  });
}
export const withinTol = (got, ref) => Math.abs(got - ref) <= 1e-4 * Math.max(1, Math.abs(ref));
export const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 造一份隔离的 Electron 用户目录（数据库、localStorage 都在临时目录）。
 * @returns {{userDataDir:string, baseDir:string, stationIds:object}}
 */
export function seedUserData(baseDir) {
  const userDataDir = path.join(baseDir, 'userData');
  const dataDir = path.join(userDataDir, 'data');
  fs.rmSync(baseDir, { recursive: true, force: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'data', 'seed', 'app.db'), path.join(dataDir, 'app.db'));
  const db = new DatabaseSync(path.join(dataDir, 'app.db'));
  const now = new Date().toISOString();
  const insSt = db.prepare('INSERT INTO stations (code,name,capacity_mw,normal_level,dead_level,sort_order) VALUES (?,?,?,?,?,?)');
  const insRow = db.prepare('INSERT INTO inflow_daily (station_id,date,inflow,level,output_mw,flow,source,created_at) VALUES (?,?,?,?,?,?,?,?)');
  const rows = loadRows();
  const stationIds = {};
  function addStation(code, name, dataRows) {
    const info = insSt.run(code, name, 20, 108, 100, 90);
    const id = Number(info.lastInsertRowid);
    for (const r of dataRows) insRow.run(id, r.date, r.inflow, r.level, r.output_mw, r.flow, 'e2e', now);
    stationIds[code] = id;
  }
  addStation('ONNXE2E1', 'ONNX样例站', rows);
  addStation('ONNXE2E2', 'ONNX短序列站', rows.slice(0, 5));
  addStation('ONNXE2E3', 'ONNX断档站', rows.filter((r) => r.date !== '2026-02-10'));
  addStation('ONNXE2E4', 'ONNX缺水位站', rows.map((r) => ({ ...r, level: null })));
  db.close();
  return { userDataDir, baseDir, stationIds };
}

/** 启动真实 Electron 应用；executablePath 留空=开发构建（electron .），传路径=打包后的 exe */
export async function launchApp({ userDataDir, executablePath }) {
  const opts = {
    env: Object.assign({}, process.env, { WPD_E2E_USER_DATA: userDataDir }),
    timeout: 45000
  };
  if (executablePath) {
    opts.executablePath = executablePath;
    opts.cwd = path.dirname(executablePath);
    opts.args = [];
  } else {
    opts.args = [ROOT];
    opts.cwd = ROOT;
  }
  const app = await electron.launch(opts);
  const page = await app.firstWindow({ timeout: 45000 });
  await page.waitForLoadState('domcontentloaded');
  return { app, page };
}

/** 用种子账号 admin / admin123 在登录页登录（与真人操作同一路径） */
export async function login(page) {
  await page.waitForSelector('#wpd-username', { timeout: 20000 });
  await page.fill('#wpd-username', 'admin');
  await page.fill('#wpd-password', 'admin123');
  await page.locator('button.submit').click();
  // 应用用 HashRouter：地址形如 http://127.0.0.1:<port>/#/forecast
  await page.waitForFunction(() => !location.hash.startsWith('#/login') && location.hash.length > 1, null, { timeout: 20000 });
  await page.getByRole('link', { name: '数据上传', exact: true }).waitFor({ timeout: 15000 });
}

export async function openUpload(page) {
  await page.getByRole('link', { name: '数据上传', exact: true }).click();
  await page.waitForFunction(() => location.hash === '#/upload', null, { timeout: 15000 });
  await page.locator('input[type=file][accept*=".onnx"]').waitFor({ state: 'attached' });
}

/**
 * 在「数据上传 → 加载模型」页面上选中 .onnx + 配套 .json，点「加载模型」，等真实接口返回。
 * 返回 {status, data}；成功时再确认页面出现「模型已加载：<文件名>」。
 */
export async function importModelViaPage(page, key, { expectOk = true } = {}) {
  await openUpload(page);
  const input = page.locator('input[type=file][accept*=".onnx"]');
  await input.setInputFiles([path.join(SAMPLES, key + '.onnx'), path.join(SAMPLES, key + '.onnx.json')]);
  await expect(page.getByText('已选择 2 个文件：' + key + '.onnx、' + key + '.onnx.json，点「加载模型」解析并登记', { exact: true })).toBeVisible();
  const [resp] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/models') && r.request().method() === 'POST'),
    page.getByRole('button', { name: '加载模型', exact: true }).click()
  ]);
  const data = await resp.json();
  if (expectOk) {
    expect(resp.status(), JSON.stringify(data)).toBe(200);
    expect(data.ok).toBe(true);
    await expect(page.locator('div.tiny', { hasText: '模型已加载：' + key + '.onnx · ' }).last()).toBeVisible();
  }
  return { status: resp.status(), data };
}

export async function openForecast(page) {
  await page.getByRole('link', { name: '径流预报服务', exact: true }).click();
  await page.waitForFunction(() => location.hash === '#/forecast', null, { timeout: 15000 });
  await page.locator('.layout-2-wide select').first().waitFor();
}

/** 预报页的两个下拉：第 0 个是电站，第 1 个是模型 */
export function forecastSelects(page) {
  const selects = page.locator('.layout-2-wide select');
  return { station: selects.nth(0), model: selects.nth(1) };
}

/**
 * 在预报页选电站、选模型、点「重新预测」，等真实 /api/forecast/run 响应。
 * 返回 {status, data, response}。
 */
export async function runForecastViaPage(page, { stationLabel, modelLabel }) {
  const { station, model } = forecastSelects(page);
  if (stationLabel) {
    await expect(station.locator('option', { hasText: stationLabel })).toHaveCount(1);
    await station.selectOption({ label: stationLabel });
  }
  await expect(model.locator('option', { hasText: modelLabel })).toHaveCount(1);
  await model.selectOption({ label: modelLabel });
  const [resp] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/forecast/run') && r.request().method() === 'POST'),
    page.getByRole('button', { name: '重新预测', exact: true }).click()
  ]);
  const data = await resp.json();
  return { status: resp.status(), data, response: resp };
}

/** 读取页面上的 31 行明细表（日期 / 实际值 / 预测值三列） */
export async function readTable(page) {
  return page.locator('table.grid-table tbody tr').evaluateAll((trs) => trs.map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent.trim())));
}

/** 断言页面表格与 Python 参考一致（表格预测值显示 6 位小数，容差按接口约定） */
export async function expectTableMatchesOracle(table, exp, key) {
  expect(table.length, key + ' 明细表行数应为 31').toBe(exp.series.length);
  let maxDiff = 0;
  for (let i = 0; i < exp.series.length; i++) {
    const row = table[i];
    expect(row[0], key + ' 第 ' + i + ' 行日期').toBe(exp.series[i].date);
    const ref = exp.series[i].predicted;
    if (ref === null) {
      expect(row[2]).toBe('-');
    } else {
      expect(row[2], key + ' 第 ' + i + ' 行应有预测值').not.toBe('-');
      const got = Number(row[2]);
      expect(Number.isFinite(got), key + ' 预测值不是数字：' + row[2]).toBe(true);
      const d = Math.abs(got - ref);
      maxDiff = Math.max(maxDiff, d);
      expect(withinTol(got, ref), key + ' 第 ' + i + ' 行页面值 ' + got + ' 与 Python ' + ref + ' 相差 ' + d).toBe(true);
    }
  }
  return maxDiff;
}

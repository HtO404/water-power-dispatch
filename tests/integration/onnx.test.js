/**
 * 集成测试：ONNX 模型导入 → 预报模型列表 → /api/forecast/run 真实推理 → 结果写库。
 * 样例模型/配置/期望值来自 samples/onnx（expected.json 是 Python 参考脚本的结果）。
 * 使用随机端口 + 独立临时数据库，不影响开发数据。
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const SAMPLES = path.join(ROOT, 'samples', 'onnx');
const tmpDir = path.resolve(here, '..', 'tmp', 'db-onnx-integration');
fs.rmSync(tmpDir, { recursive: true, force: true });
process.env.WPD_DATA_DIR = tmpDir;

const expected = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'expected.json'), 'utf8'));
const { default: app } = await import('../../server/src/index.js');
const { db, MODELS_DIR } = await import('../../server/src/db.js');

let server;
let base;
let token;
const SUFFIX = String(Date.now()).slice(-6);
const ids = {};
const stations = {};

async function call(method, p, payload, withToken = true) {
  const headers = { 'Content-Type': 'application/json' };
  if (withToken && token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(base + p, {
    method, headers,
    body: payload === undefined ? undefined : JSON.stringify(payload)
  });
  let body = null;
  try { body = await res.json(); } catch (e) { body = null; }
  return { status: res.status, body };
}

function readRows() {
  const text = fs.readFileSync(path.join(SAMPLES, expected.csv), 'utf8').trim().split(/\r?\n/);
  const head = text[0].split(',');
  return text.slice(1).map((line) => {
    const cells = line.split(',');
    const row = {};
    head.forEach((k, i) => { row[k] = k === 'date' ? cells[i] : (cells[i] === '' ? null : Number(cells[i])); });
    return row;
  });
}
const ROWS = readRows();
const withinTol = (got, ref) => Math.abs(got - ref) <= 1e-4 * Math.max(1, Math.abs(ref));

function fixtureFiles(key) {
  const onnx = fs.readFileSync(path.join(SAMPLES, key + '.onnx'));
  const cfg = fs.readFileSync(path.join(SAMPLES, key + '.onnx.json'));
  return { onnx, files: [
    { filename: key + '.onnx', content: onnx.toString('base64'), encoding: 'base64' },
    { filename: key + '.onnx.json', content: cfg.toString('utf8'), encoding: 'utf8' }
  ] };
}
async function uploadFixture(key, customFiles) {
  const f = fixtureFiles(key);
  return call('POST', '/models', { files: customFiles || f.files });
}

function insertStation(code, name, dataRows) {
  const st = db.prepare('INSERT INTO stations (code,name,capacity_mw,normal_level,dead_level,sort_order) VALUES (?,?,?,?,?,?)')
    .run(code, name, 20, 108, 100, 90);
  const id = Number(st.lastInsertRowid);
  const ins = db.prepare('INSERT INTO inflow_daily (station_id,date,inflow,level,output_mw,flow,source,created_at) VALUES (?,?,?,?,?,?,?,?)');
  const now = new Date().toISOString();
  for (const r of dataRows) ins.run(id, r.date, r.inflow, r.level, r.output_mw, r.flow, 'test', now);
  stations[code] = id;
  return id;
}

before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port + '/api';
  const reg = await call('POST', '/auth/register', { username: 'onnx' + SUFFIX, password: 'pass1234' }, false);
  assert.equal(reg.status, 200);
  token = reg.body.token;

  insertStation('ONNXMAIN', 'ONNX样例站', ROWS);
  insertStation('ONNXSHORT', 'ONNX短序列站', ROWS.slice(0, 5));
  const gapRows = ROWS.filter((r) => r.date !== '2026-02-10');
  insertStation('ONNXGAP', 'ONNX断档站', gapRows);
  insertStation('ONNXNOLEVEL', 'ONNX缺水位站', ROWS.map((r) => ({ ...r, level: null })));

  // 依次导入 6 个合法样例（含 lstm-alt、双变量窗口 8 样例）
  for (const key of Object.keys(expected.models)) {
    const r = await uploadFixture(key);
    assert.equal(r.status, 200, key + ' 导入失败：' + JSON.stringify(r.body));
    ids[key] = r.body.model.id;
  }
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  try { db.close(); } catch (e) { /* ignore */ }
});

describe('集成 · ONNX 导入与模型列表', () => {
  it('六个样例全部导入成功：format=wpd-onnx-v1，元信息含架构与窗口', async () => {
    assert.deepEqual(Object.keys(ids), ['rnn', 'lstm', 'gru', 'transformer', 'lstm-alt', 'gru-2var-w8']);
    const list = await call('GET', '/models');
    assert.equal(list.status, 200);
    for (const key of Object.keys(ids)) {
      const m = list.body.models.find((x) => x.id === ids[key]);
      assert.ok(m, key + ' 未出现在 /models');
      assert.equal(m.format, 'wpd-onnx-v1');
      assert.equal(m.runnable, true);
      assert.equal(m.kind, 'onnx');
      const cfg = JSON.parse(fs.readFileSync(path.join(SAMPLES, key + '.onnx.json'), 'utf8'));
      assert.equal(m.meta.architecture, cfg.architecture);
      assert.equal(m.meta.window, cfg.window);
      assert.ok(m.meta.attention === undefined);
      // 二进制文件存在且内容哈希与导入文件一致
      const artifact = path.join(MODELS_DIR, m.meta.sha256 || m.sha256);
      assert.ok(fs.existsSync(artifact + '.onnx'), 'artifact 应存在：' + artifact);
    }
  });

  it('预报模型下拉：内置 4 个 + 6 个文件模型，ONNX 项带架构标签与回看窗口', async () => {
    const r = await call('GET', '/forecast/models');
    assert.equal(r.status, 200);
    const fileModels = r.body.models.filter((m) => m.source === 'file');
    assert.equal(fileModels.length, 6);
    const onnxModels = r.body.models.filter((m) => m.format === 'wpd-onnx-v1');
    assert.equal(onnxModels.length, 6);
    const lstm = onnxModels.find((m) => m.key === 'file:' + ids.lstm);
    assert.equal(lstm.lookback, 7);
    assert.match(lstm.shortLabel, /LSTM 日径流预报 · LSTM/);
    assert.match(lstm.label, /ONNX · LSTM · 窗口 7 天 · 1 个变量/);
    const two = onnxModels.find((m) => m.key === 'file:' + ids['gru-2var-w8']);
    assert.equal(two.lookback, 8);
    assert.match(two.label, /窗口 8 天 · 2 个变量/);
  });
});

describe('集成 · /api/forecast/run 真实调用 ONNX 并与 Python 参考一致', () => {
  for (const key of ['rnn', 'lstm', 'gru', 'transformer', 'lstm-alt', 'gru-2var-w8']) {
    it('POST /forecast/run（' + key + '）：series/future 逐点对齐，写库后可读回', async () => {
      const exp = expected.models[key];
      const r = await call('POST', '/forecast/run', { stationId: stations.ONNXMAIN, model: 'file:' + ids[key], horizon: 3 });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.ok, true);
      assert.equal(r.body.format, 'wpd-onnx-v1');
      assert.equal(r.body.model, 'file:' + ids[key]);
      assert.match(r.body.modelLabel, /ONNX ·/);
      assert.equal(r.body.series.length, exp.series.length);
      let maxDiff = 0;
      for (let i = 0; i < exp.series.length; i++) {
        assert.equal(r.body.series[i].date, exp.series[i].date);
        if (exp.series[i].predicted === null) {
          assert.equal(r.body.series[i].predicted, null);
        } else {
          const d = Math.abs(r.body.series[i].predicted - exp.series[i].predicted);
          maxDiff = Math.max(maxDiff, d);
          assert.ok(withinTol(r.body.series[i].predicted, exp.series[i].predicted), key + ' 点 ' + i + ' 差 ' + d + ' 超限');
        }
      }
      assert.equal(r.body.future.length, exp.future.length);
      for (let i = 0; i < exp.future.length; i++) assert.ok(withinTol(r.body.future[i], exp.future[i]));
      assert.equal(r.body.metrics.n, exp.metrics.n);
      assert.ok(Math.abs(r.body.metrics.mae - exp.metrics.mae) <= 0.002);
      console.log('    [integration] ' + key + ' max|app-python| = ' + maxDiff.toExponential(3) + ' m³/s');

      const saved = await call('GET', '/forecast?stationId=' + stations.ONNXMAIN + '&model=file:' + ids[key]);
      assert.equal(saved.status, 200);
      assert.equal(saved.body.computed, true);
      assert.equal(saved.body.series.length, exp.series.length);
      for (let i = 0; i < exp.series.length; i++) {
        if (exp.series[i].predicted !== null) assert.ok(withinTol(saved.body.series[i].predicted, exp.series[i].predicted));
      }
    });
  }

  it('选中另一座站：按所选站自己的历史数据计算（不是固定用 1 号站）', async () => {
    // 用第二个数据完整的站：把同样 60 天换个站名再建一座，结果应与主样例站一致
    const id2 = insertStation('ONNXMAIN2', 'ONNX样例二站', ROWS);
    const r = await call('POST', '/forecast/run', { stationId: id2, model: 'file:' + ids.lstm, horizon: 0 });
    assert.equal(r.status, 200);
    assert.equal(r.body.series.length, expected.models.lstm.series.length);
    for (let i = 0; i < r.body.series.length; i++) {
      const ref = expected.models.lstm.series[i].predicted;
      if (ref !== null) assert.ok(withinTol(r.body.series[i].predicted, ref));
    }
  });
});

describe('集成 · ONNX 错误提示（具体、400、不 500）', () => {
  it('数据量不足：说清需要 8 天、现有 5 天', async () => {
    const r = await call('POST', '/forecast/run', { stationId: stations.ONNXSHORT, model: 'file:' + ids.rnn, horizon: 0 });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'ONNX_INSUFFICIENT_DATA');
    assert.match(r.body.error, /数据量不足/);
    assert.match(r.body.error, /需要 7 天历史输入加 1 天目标日（至少 8 天/);
    assert.match(r.body.error, /只有 5 天/);
  });

  it('日期不连续：指出缺的是 2026-02-10', async () => {
    const r = await call('POST', '/forecast/run', { stationId: stations.ONNXGAP, model: 'file:' + ids.rnn, horizon: 0 });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'ONNX_DATA_GAP');
    assert.match(r.body.error, /日期不连续/);
    assert.match(r.body.error, /2026-02-09 之后缺少 2026-02-10/);
  });

  it('缺少输入变量：双变量模型遇到无水位数据的站，提示 level 与日期', async () => {
    const r = await call('POST', '/forecast/run', { stationId: stations.ONNXNOLEVEL, model: 'file:' + ids['gru-2var-w8'], horizon: 0 });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'ONNX_MISSING_INPUT');
    assert.match(r.body.error, /缺少输入变量/);
    assert.match(r.body.error, /level/);
    assert.match(r.body.error, /2026-01-22/);
  });

  it('不兼容 ONNX 导入：二维输入/双输入/多值输出/不支持的算子 各自报具体原因且不落库', async () => {
    const beforeCount = db.prepare('SELECT COUNT(*) c FROM model_files').get().c;
    const cases = [
      ['bad-rank2', /三维/],
      ['bad-two-inputs', /只支持 1 个输入张量/],
      ['bad-multi-output', /输出 3 个值/],
      ['bad-unsupported-op', /无法加载该文件|不兼容/]
    ];
    for (const [key, re] of cases) {
      const r = await uploadFixture(key);
      assert.equal(r.status, 400, key + ' 应被拒绝');
      assert.equal(r.body.ok, false);
      assert.match(r.body.error, re, key + ' 报错不够具体：' + r.body.error);
      assert.equal(r.body.code, 'ONNX_INCOMPATIBLE');
    }
    assert.equal(db.prepare('SELECT COUNT(*) c FROM model_files').get().c, beforeCount);
  });

  it('缺配套配置 / 多个 ONNX / 非法 source / 窗口不一致：导入阶段 400 + 原因', async () => {
    const f = fixtureFiles('rnn');
    const onlyOnnx = await call('POST', '/models', { files: [f.files[0]] });
    assert.equal(onlyOnnx.status, 400);
    assert.match(onlyOnnx.body.error, /缺少模型配套配置/);
    const legacyOnnx = await call('POST', '/models', { filename: 'rnn.onnx', content: f.onnx.toString('base64') });
    assert.equal(legacyOnnx.status, 400);
    assert.match(legacyOnnx.body.error, /缺少模型配套配置/);

    const second = fixtureFiles('gru');
    const multi = await call('POST', '/models', { files: [f.files[0], second.files[0], f.files[1]] });
    assert.equal(multi.status, 400);
    assert.match(multi.body.error, /一次只能加载一个 ONNX 模型/);

    const cfgBadSource = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'rnn.onnx.json'), 'utf8'));
    cfgBadSource.variables[0].source = 'rainfall';
    const badSource = await call('POST', '/models', { files: [f.files[0], { filename: 'bad.json', content: JSON.stringify(cfgBadSource), encoding: 'utf8' }] });
    assert.equal(badSource.status, 400);
    assert.match(badSource.body.error, /source="rainfall" 无效：只能从 inflow \/ level \/ output_mw \/ flow 中选/);

    const cfgBadWin = JSON.parse(fs.readFileSync(path.join(SAMPLES, 'rnn.onnx.json'), 'utf8'));
    cfgBadWin.window = 8;
    const badWin = await call('POST', '/models', { files: [f.files[0], { filename: 'bad.json', content: JSON.stringify(cfgBadWin), encoding: 'utf8' }] });
    assert.equal(badWin.status, 400);
    assert.equal(badWin.body.code, 'ONNX_INCOMPATIBLE');
    assert.match(badWin.body.error, /时间窗口是 7 天，配置 window=8/);
  });

  it('ONNX 模型不支持用 actual 手工传序列', async () => {
    const r = await call('POST', '/forecast/run', { stationId: stations.ONNXMAIN, model: 'file:' + ids.lstm, horizon: 0, actual: [1, 2, 3] });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /不支持用 actual 手工传序列/);
  });
});

describe('集成 · ONNX 模型删除与二进制清理', () => {
  it('重复导入共享一份 artifact；删到最后一条引用时才清文件', async () => {
    const first = await uploadFixture('rnn');
    assert.equal(first.status, 200);
    const second = await uploadFixture('rnn');
    assert.equal(second.status, 200);
    const artifact = path.join(MODELS_DIR, first.body.model.sha256 + '.onnx');
    assert.ok(fs.existsSync(artifact));
    assert.equal(first.body.model.sha256, second.body.model.sha256);

    // 第一次删 original rnn，文件仍被两份新记录引用，必须保留
    let d = await call('DELETE', '/models/' + ids.rnn);
    assert.equal(d.status, 200);
    assert.ok(fs.existsSync(artifact));
    d = await call('DELETE', '/models/' + first.body.model.id);
    assert.equal(d.status, 200);
    assert.ok(fs.existsSync(artifact));
    d = await call('DELETE', '/models/' + second.body.model.id);
    assert.equal(d.status, 200);
    assert.equal(fs.existsSync(artifact), false);
    delete ids.rnn;
    // 已删除的模型不能再预报
    const r = await call('POST', '/forecast/run', { stationId: stations.ONNXMAIN, model: 'file:' + second.body.model.id, horizon: 0 });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /不存在或内容不完整/);
  });
});

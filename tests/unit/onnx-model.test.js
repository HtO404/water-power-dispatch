/**
 * 单元测试：ONNX 模型契约与推理（server/src/services/onnx-model.js）
 * 不依赖数据库/HTTP：直接拿 samples/onnx 下 PyTorch 导出的样例 + expected.json（Python 参考结果）对照。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ONNX_FORMAT, validateOnnxConfig, parseOnnxConfig, describeOnnxModel,
  normalizeValue, denormalizeValue, preflightOnnx, forecastWithOnnx, isOnnxUserError
} from '../../server/src/services/onnx-model.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const DIR = path.join(ROOT, 'samples', 'onnx');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const expected = readJson(path.join(DIR, 'expected.json'));
const baseCfg = readJson(path.join(DIR, 'rnn.onnx.json'));
const twoVarCfg = readJson(path.join(DIR, 'gru-2var-w8.onnx.json'));
const rnnBuf = fs.readFileSync(path.join(DIR, 'rnn.onnx'));

/** 解析样例 CSV 成与数据库行相同的结构 */
function loadRows() {
  const text = fs.readFileSync(path.join(DIR, expected.csv), 'utf8').trim().split(/\r?\n/);
  const head = text[0].split(',');
  return text.slice(1).map((line) => {
    const cells = line.split(',');
    const row = {};
    head.forEach((k, i) => { row[k] = k === 'date' ? cells[i] : (cells[i] === '' ? null : Number(cells[i])); });
    return row;
  });
}
const rows = loadRows();
const withinTol = (got, ref) => Math.abs(got - ref) <= 1e-4 * Math.max(1, Math.abs(ref));

describe('单元 · ONNX 配置契约 wpd-onnx-v1', () => {
  it('样例配置合法，描述信息含架构/窗口/变量数', () => {
    assert.equal(validateOnnxConfig(baseCfg), null);
    assert.equal(validateOnnxConfig(twoVarCfg), null);
    const meta = describeOnnxModel(baseCfg, 'rnn.onnx');
    assert.equal(meta.format, ONNX_FORMAT);
    assert.equal(meta.architecture, 'RNN');
    assert.equal(meta.lookback, 7);
    assert.equal(meta.featureCount, 1);
    assert.match(meta.label, /ONNX · RNN · 窗口 7 天 · 1 个变量/);
  });

  it('配置错误都能指出具体字段', () => {
    const bads = [
      [(c) => { c.format = 'wpd-model'; }, /format/],
      [(c) => { c.window = 0; }, /window/],
      [(c) => { c.window = 2.5; }, /window/],
      [(c) => { c.variables = []; }, /variables/],
      [(c) => { c.variables[0].source = 'rainfall'; }, /source.*rainfall.*inflow \/ level \/ output_mw \/ flow/],
      [(c) => { c.variables[0].normalize = { method: 'zscore', mean: 1, std: 0 }; }, /std/],
      [(c) => { c.variables[0].normalize = { method: 'minmax', min: 5, max: 5 }; }, /max/],
      [(c) => { c.variables[0].normalize = { method: 'log1p' }; }, /method/],
      [(c) => { delete c.input.name; }, /input\.name/],
      [(c) => { delete c.output.name; }, /output\.name/],
      [(c) => { c.output.normalize = { method: 'zscore', mean: 1, std: -1 }; }, /std/],
      [(c) => { c.output.unit = 'mm'; }, /unit/],
      [(c) => { c.input.dtype = 'float16'; }, /float32/]
    ];
    for (const [mutate, re] of bads) {
      const c = structuredClone(baseCfg);
      mutate(c);
      const problem = validateOnnxConfig(c);
      assert.ok(problem, '应判定为非法配置');
      assert.match(problem, re);
    }
  });

  it('parseOnnxConfig 拒绝非 JSON、非 wpd-onnx-v1 配置', () => {
    assert.match(parseOnnxConfig('{bad json', 'x.json').error, /不是合法的 JSON/);
    assert.match(parseOnnxConfig(JSON.stringify({ format: 'wpd-model', kind: 'lstm' }), 'x.json').error, /不是 ONNX 模型配套配置/);
    assert.equal(parseOnnxConfig(JSON.stringify(baseCfg), 'x.json').ok, true);
  });

  it('三种归一化与还原可逆', () => {
    const z = { method: 'zscore', mean: 42.6, std: 12.3 };
    const m = { method: 'minmax', min: 10, max: 90 };
    for (const n of [z, m, { method: 'none' }]) {
      const v = normalizeValue(57.25, n);
      assert.ok(Math.abs(denormalizeValue(v, n) - 57.25) < 1e-9);
    }
    assert.ok(Math.abs(normalizeValue(55.3, z) - (55.3 - 42.6) / 12.3) < 1e-12);
    assert.ok(Math.abs(normalizeValue(50, m) - 0.5) < 1e-12);
  });
});

describe('单元 · ONNX 导入预检与不兼容样例', () => {
  it('合法样例通过预检并给出实际张量名/形状', async () => {
    const info = await preflightOnnx(baseCfg, rnnBuf);
    assert.deepEqual(info.inputNames, ['input']);
    assert.equal(info.inputNames.length, 1);
    assert.ok(info.outputNames.includes('output'));
    assert.equal(info.inputShape.length, 3);
    assert.equal(Number(info.inputShape[1]), 7);
    assert.equal(Number(info.inputShape[2]), 1);
  });

  it('不兼容样例：二维输入 / 双输入 / 多值输出 / 不支持的算子', async () => {
    const cases = [
      ['bad-rank2', /三维/],
      ['bad-two-inputs', /只支持 1 个输入张量/],
      ['bad-multi-output', /输出 3 个值/],
      ['bad-unsupported-op', /无法加载该文件|不兼容/]
    ];
    for (const [key, re] of cases) {
      const cfg = readJson(path.join(DIR, key + '.onnx.json'));
      const buf = fs.readFileSync(path.join(DIR, key + '.onnx'));
      await assert.rejects(preflightOnnx(cfg, buf), (e) => {
        assert.ok(isOnnxUserError(e), key + ' 应抛出 OnnxUserError');
        assert.equal(e.code, 'ONNX_INCOMPATIBLE');
        assert.match(e.message, re);
        return true;
      });
    }
  });

  it('配置与模型张量名不一致时明确指出', async () => {
    const c = structuredClone(baseCfg);
    c.input.name = 'wrong_in';
    await assert.rejects(preflightOnnx(c, rnnBuf), /配置 input\.name="wrong_in".*模型实际输入名 "input"/);
    const c2 = structuredClone(baseCfg);
    c2.output.name = 'wrong_out';
    await assert.rejects(preflightOnnx(c2, rnnBuf), /output\.name="wrong_out".*模型输出有：output/);
  });

  it('配置 window 与模型固定窗口不一致时在导入阶段报出', async () => {
    const c = structuredClone(baseCfg);
    c.window = 8;
    await assert.rejects(preflightOnnx(c, rnnBuf), /时间窗口是 7 天，配置 window=8/);
  });
});

describe('单元 · ONNX 推理结果与 Python 参考逐点一致', () => {
  for (const key of Object.keys(expected.models)) {
    it('架构样例 ' + key + '：series / future / metrics 对齐 Python', async () => {
      const cfg = readJson(path.join(DIR, key + '.onnx.json'));
      const model = fs.readFileSync(path.join(DIR, key + '.onnx'));
      const exp = expected.models[key];
      const r = await forecastWithOnnx({ spec: cfg, model, rows, horizon: expected.horizon, stationName: '样例站' });
      assert.equal(r.format, ONNX_FORMAT);
      assert.equal(r.series.length, exp.series.length);
      let maxDiff = 0;
      for (let i = 0; i < exp.series.length; i++) {
        assert.equal(r.series[i].date, exp.series[i].date);
        if (exp.series[i].predicted === null) {
          assert.equal(r.series[i].predicted, null);
        } else {
          const d = Math.abs(r.series[i].predicted - exp.series[i].predicted);
          maxDiff = Math.max(maxDiff, d);
          assert.ok(withinTol(r.series[i].predicted, exp.series[i].predicted),
            key + ' 第 ' + i + ' 点差 ' + d + ' 超限：应用 ' + r.series[i].predicted + '，参考 ' + exp.series[i].predicted);
        }
      }
      assert.equal(r.future.length, exp.future.length);
      for (let i = 0; i < exp.future.length; i++) {
        assert.ok(withinTol(r.future[i], exp.future[i]), key + ' future 第 ' + i + ' 点不一致：' + r.future[i] + ' vs ' + exp.future[i]);
      }
      assert.equal(r.metrics.n, exp.metrics.n);
      assert.ok(Math.abs(r.metrics.mae - exp.metrics.mae) <= 0.002);
      assert.ok(Math.abs(r.metrics.rmse - exp.metrics.rmse) <= 0.002);
      assert.ok(Math.abs(r.metrics.mape - exp.metrics.mape) <= 0.02);
      assert.ok(Math.abs(r.metrics.accuracy - exp.metrics.accuracy) <= 0.02);
      console.log('    [onnx] ' + key + ' max|app-python| = ' + maxDiff.toExponential(3) + ' m³/s');
    });
  }

  it('variables 顺序真的参与计算：把双变量配置反序后结果明显不同', async () => {
    const model = fs.readFileSync(path.join(DIR, 'gru-2var-w8.onnx'));
    const swapped = structuredClone(twoVarCfg);
    swapped.variables = swapped.variables.slice().reverse();
    const r = await forecastWithOnnx({ spec: swapped, model, rows, horizon: 0 });
    const base = expected.models['gru-2var-w8'];
    let maxDiff = 0;
    for (let i = 0; i < base.series.length; i++) {
      if (base.series[i].predicted !== null) maxDiff = Math.max(maxDiff, Math.abs(r.series[i].predicted - base.series[i].predicted));
    }
    assert.ok(maxDiff > 1e-3, '反序后结果应明显不同，实际 maxDiff=' + maxDiff);
    assert.ok(Math.abs(maxDiff - expected.probes.swappedVariablesMaxAbsDiff) <= 0.01);
  });

  it('双变量模型不递推 future，并给出 note', async () => {
    const r = await forecastWithOnnx({ spec: twoVarCfg, model: fs.readFileSync(path.join(DIR, 'gru-2var-w8.onnx')), rows, horizon: 3 });
    assert.deepEqual(r.future, []);
    assert.match(r.note, /2 个输入变量/);
  });

  it('同接口不同权重的 LSTM B 与 A 结果不同（换模型有效）', async () => {
    const a = expected.models.lstm;
    const b = expected.models['lstm-alt'];
    const diffs = a.series.filter((s) => s.predicted !== null).map((s, i) => Math.abs(s.predicted - b.series[i].predicted));
    assert.ok(Math.max(...diffs) > 1e-3);
    assert.ok(expected.probes.lstmAltVsLstmMaxAbsDiff > 1e-3);
  });
});

describe('单元 · ONNX 取数类错误提示具体', () => {
  it('数据量不足：给出需要多少天、现有多少天', async () => {
    await assert.rejects(
      forecastWithOnnx({ spec: baseCfg, model: rnnBuf, rows: rows.slice(0, 5), horizon: 0, stationName: '五里亭' }),
      (e) => e.code === 'ONNX_INSUFFICIENT_DATA' && /需要 7 天历史输入加 1 天目标日（至少 8 天/.test(e.message) && /只有 5 天/.test(e.message) && /五里亭/.test(e.message)
    );
  });

  it('日期不连续：指出缺的是哪一天', async () => {
    const broken = rows.map((r) => ({ ...r }));
    broken.splice(40, 1); // 2026-02-10
    await assert.rejects(
      forecastWithOnnx({ spec: baseCfg, model: rnnBuf, rows: broken, horizon: 0 }),
      (e) => e.code === 'ONNX_DATA_GAP' && /2026-02-09 之后缺少 2026-02-10/.test(e.message)
    );
  });

  it('缺少输入变量：指出日期与字段 level', async () => {
    const noLevel = rows.map((r) => ({ ...r, level: null }));
    await assert.rejects(
      forecastWithOnnx({ spec: twoVarCfg, model: fs.readFileSync(path.join(DIR, 'gru-2var-w8.onnx')), rows: noLevel, horizon: 0 }),
      (e) => e.code === 'ONNX_MISSING_INPUT' && /缺少输入变量/.test(e.message) && /2026-01-01/.test(e.message) && /level/.test(e.message)
    );
  });
});

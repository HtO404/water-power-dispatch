/**
 * 单元测试：server/src/services/forecast.js
 * 覆盖：模型清单、四模型预测、确定性、误差指标、上传数据校验
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { listModels, predictSeries, validateRecords } from '../../server/src/services/forecast.js';

const ACTUAL = [78.1, 67.3, 64.1, 65.7, 76.2, 84.7, 94.1, 84.2, 72.8, 74.6, 75.6, 75.3, 71.6, 66.4, 61.2];

describe('forecast.listModels 模型清单', () => {
  it('提供四个模型，每个都有 key 和中文 label', () => {
    const list = listModels();
    assert.equal(list.length, 4);
    const keys = list.map((m) => m.key).sort();
    assert.deepEqual(keys, ['arima', 'holt_winters', 'lstm_model', 'xgboost_model']);
    for (const m of list) assert.ok(m.label && m.label.length > 2);
  });
});

describe('forecast.predictSeries 预测', () => {
  it('预测序列与输入等长', () => {
    const r = predictSeries(ACTUAL, 'xgboost_model');
    assert.equal(r.points.length, ACTUAL.length);
    assert.equal(r.series, undefined);
  });

  it('同一输入同一模型，两次结果完全一致（确定性，便于验收）', () => {
    const a = predictSeries(ACTUAL, 'lstm_model', { seed: 7 });
    const b = predictSeries(ACTUAL, 'lstm_model', { seed: 7 });
    assert.deepEqual(a.points, b.points);
  });

  it('换模型会得到不同结果', () => {
    const a = predictSeries(ACTUAL, 'xgboost_model');
    const b = predictSeries(ACTUAL, 'arima');
    assert.notDeepEqual(a.points, b.points);
  });

  it('不同随机种子会得到不同结果', () => {
    const a = predictSeries(ACTUAL, 'xgboost_model', { seed: 1 });
    const b = predictSeries(ACTUAL, 'xgboost_model', { seed: 2 });
    assert.notDeepEqual(a.points, b.points);
  });

  it('误差指标数值合理：MAE/RMSE 为正，MAPE 在 0~1 之间，准确度 = 100-MAPE×100', () => {
    const r = predictSeries(ACTUAL, 'xgboost_model');
    assert.ok(r.metrics.mae > 0);
    assert.ok(r.metrics.rmse > 0);
    assert.ok(r.metrics.mape >= 0 && r.metrics.mape <= 100);
    assert.ok(Math.abs(r.metrics.accuracy - (100 - r.metrics.mape)) < 1e-9);
    assert.equal(r.metrics.n, ACTUAL.length);
  });

  it('horizon 大于 0 时输出未来外推值', () => {
    const r = predictSeries(ACTUAL, 'arima', { horizon: 3 });
    assert.equal(r.future.length, 3);
    for (const v of r.future) assert.equal(typeof v, 'number');
  });

  it('horizon 为 0 时不外推', () => {
    assert.equal(predictSeries(ACTUAL, 'arima').future.length, 0);
  });

  it('未知模型名回退到默认模型而不是报错', () => {
    const r = predictSeries(ACTUAL, 'not-exist-model');
    assert.equal(r.points.length, ACTUAL.length);
    assert.ok(r.modelLabel.includes('XGBoost'));
  });
});

describe('forecast.validateRecords 上传数据校验', () => {
  it('正常数据通过校验', () => {
    const v = validateRecords([{ date: '2026-12-01', inflow: 78.5 }, { date: '2026-12-02', inflow: 80 }]);
    assert.equal(v.ok, true);
    assert.equal(v.records.length, 2);
    assert.equal(v.duplicates.length, 0);
    assert.equal(v.invalid.length, 0);
  });

  it('批内重复日期被识别', () => {
    const v = validateRecords([{ date: '2026-12-01', inflow: 1 }, { date: '2026-12-01', inflow: 2 }]);
    assert.equal(v.ok, false);
    assert.deepEqual(v.duplicates, ['2026-12-01']);
    assert.equal(v.records.length, 1);
  });

  it('日期格式非法被拒绝并给出原因', () => {
    const v = validateRecords([{ date: '2026/12/01', inflow: 1 }, { date: '', inflow: 2 }]);
    assert.equal(v.ok, false);
    assert.equal(v.invalid.length, 2);
    assert.ok(v.invalid[0].reason.includes('日期'));
  });

  it('入库径流为空或为负被拒绝', () => {
    const v = validateRecords([
      { date: '2026-12-01', inflow: -1 },
      { date: '2026-12-02', inflow: 'abc' },
      { date: '2026-12-03', inflow: null }
    ]);
    assert.equal(v.ok, false);
    assert.equal(v.invalid.length, 3);
  });

  it('空数组通过（无数据可校验）', () => {
    const v = validateRecords([]);
    assert.equal(v.ok, true);
    assert.equal(v.records.length, 0);
  });
});

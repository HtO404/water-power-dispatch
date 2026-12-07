/**
 * 单元测试：模型文件解析与推理（server/src/services/modeling.js）
 *
 * 重点验的是「软件算的 = 模型单独跑的」这条验收标准：
 * 用 scripts/train-sample-model.py 训练并导出的真实 XGBoost 模型，
 * 拿 Python 自己的预测结果逐点比对。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  detectFormat,
  toNumber,
  parseModelFile,
  buildLagFeatures,
  treeValue,
  applyObjective,
  predictXgbJson,
  predictWithLoadedModel,
  listAvailableModels,
  describeModel
} from '../../server/src/services/modeling.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const modelsDir = path.resolve(here, '..', '..', 'samples', 'models');
const modelPath = path.join(modelsDir, 'inflow-xgboost.json');
const expectPath = path.join(modelsDir, 'inflow-xgboost.expected.json');

describe('单元 · 模型文件格式识别', () => {
  it('recognises wpd-model 与 xgboost-json', () => {
    assert.equal(detectFormat({ format: 'wpd-model', kind: 'xgboost' }), 'wpd-model');
    assert.equal(detectFormat({ version: [1, 7, 0], learner: {} }), 'xgboost-json');
    assert.equal(detectFormat({ hello: 1 }), null);
    assert.equal(detectFormat(null), null);
  });

  it('toNumber 能处理字符串与带方括号的数组写法', () => {
    assert.equal(toNumber('5E-1', 0), 0.5);
    assert.equal(toNumber('[7.192725E1]', 0), 71.92725);
    assert.equal(toNumber(3.5, 0), 3.5);
    assert.equal(toNumber(undefined, 9), 9);
    assert.equal(toNumber('abc', 7), 7);
  });
});

describe('单元 · 模型文件解析（失败要给出具体原因）', () => {
  it('空文件', () => {
    const r = parseModelFile(Buffer.alloc(0), 'a.json');
    assert.equal(r.ok, false);
    assert.ok(r.error.includes('空'));
  });

  it('不是 JSON', () => {
    const r = parseModelFile(Buffer.from('not json at all'), 'a.json');
    assert.equal(r.ok, false);
    assert.ok(r.error.includes('JSON'));
  });

  it('JSON 但不是模型', () => {
    const r = parseModelFile(Buffer.from(JSON.stringify({ foo: 1 })), 'a.json');
    assert.equal(r.ok, false);
    assert.ok(r.error.includes('无法识别'));
  });

  it('XGBoost 文件缺 gradient_booster', () => {
    const raw = JSON.stringify({ version: [1, 7, 0], learner: { learner_model_param: { num_feature: '3' } } });
    const r = parseModelFile(Buffer.from(raw), 'a.json');
    assert.equal(r.ok, false);
    assert.ok(r.error.includes('gradient_booster'));
  });

  it('XGBoost 文件一棵树都没有', () => {
    const raw = JSON.stringify({
      version: [1, 7, 0],
      learner: {
        learner_model_param: { num_feature: '3' },
        gradient_booster: { name: 'gbtree', model: { trees: [] } }
      }
    });
    const r = parseModelFile(Buffer.from(raw), 'a.json');
    assert.equal(r.ok, false);
    assert.ok(r.error.includes('树'));
  });

  it('wpd-model 的 kind 不受支持时给出可选值', () => {
    const r = parseModelFile(Buffer.from(JSON.stringify({ format: 'wpd-model', kind: 'transformer' })), 'a.json');
    assert.equal(r.ok, false);
    assert.ok(r.error.includes('xgboost_model'));
  });

  it('真实 XGBoost 模型可以解析，并带上 sha256', () => {
    const r = parseModelFile(fs.readFileSync(modelPath), 'inflow-xgboost.json');
    assert.equal(r.ok, true);
    assert.equal(r.format, 'xgboost-json');
    assert.equal(r.sha256.length, 64);
    assert.ok(r.meta.trees > 0);
    assert.ok(r.meta.featureCount > 0);
  });
});

describe('单元 · 推理基础件', () => {
  it('buildLagFeatures 用前 L 个点，前面的不足时用首值填', () => {
    const seq = [10, 20, 30, 40];
    assert.deepEqual(buildLagFeatures(seq, 3, 2), [30, 20]);
    assert.deepEqual(buildLagFeatures(seq, 0, 3), [10, 10, 10]);
  });

  it('treeValue 按阈值走左右分支', () => {
    // 根节点用特征 0 判断 < 5 走左（节点1），否则走右（节点2）
    const tree = {
      left_children: [1, -1, -1],
      right_children: [2, -1, -1],
      split_indices: [0, 0, 0],
      split_conditions: [5, 1.5, 9.5],
      base_weights: [0, 100, 200]
    };
    assert.equal(treeValue(tree, [3]), 1.5);
    assert.equal(treeValue(tree, [7]), 9.5);
  });

  it('applyObjective 按目标函数变换', () => {
    assert.equal(applyObjective(2.5, 'reg:squarederror'), 2.5);
    assert.ok(Math.abs(applyObjective(0, 'binary:logistic') - 0.5) < 1e-12);
    assert.ok(applyObjective(0, 'count:poisson') === 1);
  });

  it('describeModel 给出树木数与滞后阶数', () => {
    const spec = JSON.parse(fs.readFileSync(modelPath, 'utf8'));
    const meta = describeModel('xgboost-json', spec, 'x.json');
    assert.ok(meta.trees > 0);
    assert.equal(meta.lookback, meta.featureCount);
  });
});

describe('单元 · 与 Python/XGBoost 单独运行的结果一致', () => {
  it('400 个点的最大偏差小于 1e-4', () => {
    const spec = JSON.parse(fs.readFileSync(modelPath, 'utf8'));
    const exp = JSON.parse(fs.readFileSync(expectPath, 'utf8'));
    const pred = predictXgbJson(spec, exp.input);

    assert.equal(pred.length, exp.predicted.length);
    let maxDiff = 0;
    for (let i = 0; i < pred.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(pred[i] - exp.predicted[i]));
    }
    assert.ok(maxDiff < 1e-4, '最大偏差 ' + maxDiff);
  });

  it('predictWithLoadedModel 返回同样口径的结果与指标', () => {
    const spec = JSON.parse(fs.readFileSync(modelPath, 'utf8'));
    const exp = JSON.parse(fs.readFileSync(expectPath, 'utf8'));
    const r = predictWithLoadedModel({ name: 'x.json', format: 'xgboost-json', spec }, exp.input, { horizon: 2 });

    assert.equal(r.points.length, exp.predicted.length);
    assert.equal(r.format, 'xgboost-json');
    assert.equal(r.future.length, 2);
    assert.ok(r.metrics.mae >= 0);
    assert.ok(r.metrics.accuracy > 0);
  });
});

describe('单元 · 自有格式（wpd-model）', () => {
  it('可以用 params 覆盖内置模型参数，并叠加残差与偏移', () => {
    const seq = [70, 72, 74, 76, 78, 80, 82, 84];
    const base = { name: '自定义A', kind: 'xgboost_model' };
    const plain = predictWithLoadedModel({ format: 'wpd-model', spec: base }, seq, { horizon: 0 });
    const shifted = predictWithLoadedModel(
      { format: 'wpd-model', spec: Object.assign({ bias: 0.5 }, base) },
      seq,
      { horizon: 0 }
    );
    assert.ok(shifted.points.every((v, i) => Math.abs(v - plain.points[i] - 0.5) < 1e-9));
  });

  it('残差数组按位置循环叠加', () => {
    const seq = [70, 72, 74, 76];
    const r = predictWithLoadedModel(
      { format: 'wpd-model', spec: { kind: 'xgboost_model', residuals: [1, 2] } },
      seq,
      { horizon: 0 }
    );
    const plain = predictWithLoadedModel({ format: 'wpd-model', spec: { kind: 'xgboost_model' } }, seq, { horizon: 0 });
    assert.ok(Math.abs(r.points[0] - plain.points[0] - 1) < 1e-9);
    assert.ok(Math.abs(r.points[1] - plain.points[1] - 2) < 1e-9);
    assert.ok(Math.abs(r.points[2] - plain.points[2] - 1) < 1e-9);
  });
});

describe('单元 · 可用模型清单', () => {
  it('内置 4 个在前，已加载模型以 file:<id> 追加在后', () => {
    const spec = JSON.parse(fs.readFileSync(modelPath, 'utf8'));
    const list = listAvailableModels([{ id: 12, name: 'xgb', filename: 'xgb.json', format: 'xgboost-json', spec: JSON.stringify(spec) }]);
    assert.ok(list.length >= 5);
    assert.equal(list[0].source, 'builtin');
    const custom = list.find((m) => m.key === 'file:12');
    assert.ok(custom);
    assert.equal(custom.shortLabel, 'xgb.json');
    assert.ok(custom.lookback > 0);
  });

  it('内容损坏的记录不会让清单整体报错', () => {
    const list = listAvailableModels([{ id: 5, name: 'broken', filename: 'b.json', format: 'xgboost-json', spec: '{oops' }]);
    const broken = list.find((m) => m.key === 'file:5');
    assert.ok(broken);
    assert.ok(broken.label.includes('损坏'));
  });
});

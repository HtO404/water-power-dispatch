/**
 * ============================================================================
 * 文件：server/src/services/modeling.js
 * 作用：把「用户加载的模型文件」变成真正能参与计算的模型。
 *
 * 为什么需要这个文件？
 *   上传页的「加载模型」以前只是往数据库记一行文件名，从不读文件内容，
 *   所以预报页永远只能用代码里写死的 4 个模型。
 *   这里补上两件事：
 *     ① 把文件内容解析成「模型描述」（格式不对就报清楚哪里不对）
 *     ② 用这个描述做推理，输出与「模型单独运行」一致的结果
 *
 * 支持两种模型文件：
 *   ┌─────────────────┬──────────────────────────────────────────────┐
 *   │ wpd-model       │ 本软件自定义的 JSON 描述文件（可读、轻量）    │
 *   │ xgboost-json    │ XGBoost 官方 booster.save_model('xgb.json')   │
 *   └─────────────────┴──────────────────────────────────────────────┘
 *
 * 新人理解要点：
 *   - 模型文件不是"黑盒二进制"，它最终都是一组数字 + 运算规则
 *   - 只要能按同样的规则把数字算一遍，结果就和训练框架里跑出来的一样
 *   - 所以这里用纯 JS 复现了 XGBoost 的树推理（不依赖 Python）
 * ============================================================================
 */
import { createHash } from 'node:crypto';
import { predictSeries, MODEL_PRESETS } from './forecast.js';
import { describeOnnxModel, ONNX_FORMAT } from './onnx-model.js';

/** 文件大小上限：模型描述一般几十 KB，超过 32 MB 说明选错文件了 */
export const MAX_MODEL_BYTES = 32 * 1024 * 1024;

/**
 * 判断这段 JSON 属于哪种模型格式。
 * @returns {'wpd-model'|'xgboost-json'|null}
 */
export function detectFormat(obj) {
  if (!obj || typeof obj !== 'object') return null;
  // 本软件自有格式：顶层有 format: 'wpd-model'
  if (obj.format === 'wpd-model') return 'wpd-model';
  // ONNX 的配套配置：顶层 format: 'wpd-onnx-v1'（真正的模型在 .onnx 二进制里）
  if (obj.format === ONNX_FORMAT) return ONNX_FORMAT;
  // XGBoost 官方导出：顶层 version 数组 + learner 对象
  if (Array.isArray(obj.version) && obj.learner && typeof obj.learner === 'object') return 'xgboost-json';
  return null;
}

/**
 * 把 XGBoost JSON 里的"字符串数字"转成数字。
 *
 * 为什么要专门写：不同版本的 XGBoost 写法不一样——
 *   1.x  ： "base_score": "5E-1"
 *   2.x  ： "base_score": "5E-1"
 *   3.x  ： "base_score": "[7.192725E1]"   ← 带方括号的数组字符串
 * 直接 Number() 会得到 NaN，模型就会算错（差出几十个 m³/s）。
 */
export function toNumber(v, fallback) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : fallback;
  if (Array.isArray(v)) return v.length ? toNumber(v[0], fallback) : fallback;
  if (typeof v === 'string') {
    const m = v.match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/);
    if (m) {
      const n = Number(m[0]);
      if (Number.isFinite(n)) return n;
    }
  }
  return fallback;
}

/** 给一小段 JSON 生成摘要，出错时放进错误信息里，方便用户对照 */
function preview(obj) {
  try {
    const s = JSON.stringify(obj);
    return s.length > 160 ? s.slice(0, 160) + '...' : s;
  } catch (e) {
    return String(obj);
  }
}

/**
 * 校验 XGBoost 官方 JSON 的结构，把缺的字段名指出来。
 * @returns {string|null} 有问题返回原因，没问题返回 null
 */
function validateXgbJson(learner) {
  const mp = learner.learner_model_param;
  if (!mp || typeof mp !== 'object') return '缺少 learner.learner_model_param（模型参数区）';
  const numFeature = toNumber(mp.num_feature, 0);
  if (!Number.isFinite(numFeature) || numFeature <= 0) return 'learner_model_param.num_feature 不是正整数，无法确定输入特征个数';

  const gb = learner.gradient_booster;
  if (!gb || typeof gb !== 'object') return '缺少 learner.gradient_booster（梯度提升部分）';
  if (gb.name !== 'gbtree') return '目前只支持 gbtree（树模型），该文件是 ' + String(gb.name) + '，请改用树模型导出';

  const model = gb.model;
  if (!model || !Array.isArray(model.trees)) return '缺少 learner.gradient_booster.model.trees（树的集合）';
  if (!model.trees.length) return '模型里一棵树都没有，请检查导出是否完整';

  for (let i = 0; i < model.trees.length; i++) {
    const t = model.trees[i];
    const need = ['left_children', 'right_children', 'split_indices', 'split_conditions', 'base_weights'];
    const miss = need.filter((k) => !Array.isArray(t[k]));
    if (miss.length) return '第 ' + (i + 1) + ' 棵树缺少字段：' + miss.join('、');
    if (t.left_children.length !== t.base_weights.length) return '第 ' + (i + 1) + ' 棵树的节点数与权重数不一致，文件可能被截断';
  }
  return null;
}

/**
 * 校验本软件自有格式（wpd-model）。
 * @returns {string|null}
 */
function validateWpdModel(obj) {
  const kinds = Object.keys(MODEL_PRESETS);
  if (!obj.kind) return '缺少 kind 字段（应为 ' + kinds.join(' / ') + ' 之一）';
  if (!kinds.includes(obj.kind)) return 'kind="' + obj.kind + '" 不受支持，可选：' + kinds.join(' / ');
  if (obj.params !== undefined) {
    if (typeof obj.params !== 'object' || obj.params === null) return 'params 必须是对象';
    for (const k of ['depth', 'lr', 'lag', 'jitter']) {
      if (obj.params[k] !== undefined && !Number.isFinite(Number(obj.params[k]))) {
        return 'params.' + k + ' 必须是数字';
      }
    }
    if (obj.params.lag !== undefined && Number(obj.params.lag) < 1) return 'params.lag 至少为 1';
  }
  if (obj.residuals !== undefined && !Array.isArray(obj.residuals)) return 'residuals 必须是数组';
  if (obj.bias !== undefined && !Number.isFinite(Number(obj.bias))) return 'bias 必须是数字';
  return null;
}

/**
 * 把一个模型文件的内容解析成可运行的模型描述。
 *
 * @param {Buffer|string} raw 文件原始内容
 * @param {string} filename 文件名（仅用于提示与展示）
 * @returns {{ok:true, format:string, spec:object, meta:object, sha256:string}
 *          |{ok:false, error:string}}
 */
export function parseModelFile(raw, filename) {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw || ''), 'utf8');
  if (!buf.length) return { ok: false, error: '文件是空的（0 字节）' };
  if (buf.length > MAX_MODEL_BYTES) {
    return { ok: false, error: '文件过大（' + (buf.length / 1024 / 1024).toFixed(1) + ' MB），上限 ' + (MAX_MODEL_BYTES / 1024 / 1024) + ' MB' };
  }

  let obj;
  try {
    obj = JSON.parse(buf.toString('utf8'));
  } catch (e) {
    return {
      ok: false,
      error: '不是合法的 JSON 文件：' + e.message + '。目前支持 .json 格式的模型（XGBoost 请用 booster.save_model("xxx.json") 导出，本软件也可以读 .h5 以外的 JSON 描述文件）'
    };
  }

  const format = detectFormat(obj);
  if (!format) {
    return {
      ok: false,
      error: '无法识别的模型格式。期望顶层含 "format":"wpd-model"，或含 "version" + "learner"（XGBoost 官方导出）。实际内容开头：' + preview(obj)
    };
  }
  if (format === ONNX_FORMAT) {
    return { ok: false, error: '这是 ONNX 模型的配套配置文件，不能单独加载：请回到「数据上传」，在「选择模型文件」时把 ' + filename + ' 和对应的 .onnx 模型文件一起选中，再点「加载模型」。' };
  }

  const problem = format === 'xgboost-json' ? validateXgbJson(obj.learner) : validateWpdModel(obj);
  if (problem) return { ok: false, error: problem };

  return {
    ok: true,
    format,
    spec: obj,
    meta: describeModel(format, obj, filename),
    sha256: createHash('sha256').update(buf).digest('hex')
  };
}

/**
 * 从模型描述里抽出给人看的元信息（预报页下拉、日志、列表都用它）。
 */
export function describeModel(format, spec, filename) {
  if (format === ONNX_FORMAT) return describeOnnxModel(spec, filename);
  if (format === 'xgboost-json') {
    const learner = spec.learner;
    const trees = learner.gradient_booster.model.trees;
    const numFeature = toNumber(learner.learner_model_param.num_feature, 0);
    const objective = (learner.objective && learner.objective.name) || 'reg:squarederror';
    return {
      kind: 'xgboost',
      format,
      label: (filename || 'XGBoost 模型') + '（XGBoost · ' + trees.length + ' 棵树 · ' + numFeature + ' 个滞后特征）',
      trees: trees.length,
      featureCount: numFeature,
      objective,
      lookback: numFeature
    };
  }
  const preset = MODEL_PRESETS[spec.kind];
  return {
    kind: spec.kind,
    format,
    label: (spec.name || filename || preset.label) + '（自定义模型）',
    trees: 0,
    featureCount: 0,
    objective: spec.kind,
    lookback: Number((spec.params && spec.params.lag) || preset.lag)
  };
}

/**
 * 构造 XGBoost 的输入特征。
 *
 * 约定（必须和训练脚本一致，否则结果对不上）：
 *   第 i 个预测点的特征 = [q(i-1), q(i-2), ..., q(i-L)]
 *   L = 模型的 num_feature；i 之前的点不够时用序列最早的值填。
 *
 * @param {number[]} seq 实测径流序列
 * @param {number} i 当前时刻
 * @param {number} L 滞后阶数
 * @returns {number[]}
 */
export function buildLagFeatures(seq, i, L) {
  const f = new Array(L);
  for (let k = 1; k <= L; k++) {
    const idx = i - k;
    f[k - 1] = Number(seq[idx >= 0 ? idx : 0]) || 0;
  }
  return f;
}

/**
 * 一棵树的推理：从根节点往下走，走到叶子就返回叶子的值。
 *
 * XGBoost 的树是用数组存的：
 *   left_children[i]  第 i 个节点的左孩子下标，-1 表示 i 自己是叶子
 *   split_indices[i]  用第几个特征做判断
 *   split_conditions[i] 判断阈值（左走 x < 阈值）
 *   base_weights[i]   节点权重，叶子节点的这个值就是输出
 */
export function treeValue(tree, feats) {
  const left = tree.left_children;
  const right = tree.right_children;
  const splitIdx = tree.split_indices;
  const cond = tree.split_conditions;
  const weights = tree.base_weights;
  let node = 0;
  let guard = 0;
  while (left[node] !== -1 && guard++ < 4096) {
    const fv = Number(feats[splitIdx[node]]) || 0;
    node = fv < cond[node] ? left[node] : right[node];
  }
  // 叶子值存在哪，不同 XGBoost 版本不一样：
  //   1.x / 2.x —— base_weights[叶子] 是最终输出，split_conditions[叶子] 是 0
  //   3.x       —— split_conditions[叶子] 是「已乘学习率」的输出，base_weights 是未乘的原始值
  // 直接取 base_weights 会让结果放大 1/eta 倍（实测差 6.67 倍），所以先看 split_conditions。
  const leafCond = cond[node];
  const raw = Number.isFinite(leafCond) && leafCond !== 0 ? leafCond : weights[node];
  return Number.isFinite(raw) ? raw : 0;
}

/** 按目标函数把原始输出变换成预测值 */
export function applyObjective(raw, objective) {
  const name = String(objective || 'reg:squarederror');
  if (name === 'reg:logistic' || name === 'binary:logistic') return 1 / (1 + Math.exp(-raw));
  if (name === 'count:poisson' || name === 'reg:gamma' || name === 'reg:tweedie') return Math.exp(raw);
  return raw;
}

/**
 * 跑 XGBoost 模型推理（纯 JS，不依赖 Python）。
 * @returns {number[]} 与 seq 等长的预测值
 */
export function predictXgbJson(spec, seq) {
  const learner = spec.learner;
  const trees = learner.gradient_booster.model.trees;
  const L = toNumber(learner.learner_model_param.num_feature, 0);
  const base = toNumber(learner.learner_model_param.base_score, 0.5);
  const objective = (learner.objective && learner.objective.name) || 'reg:squarederror';

  const out = new Array(seq.length);
  for (let i = 0; i < seq.length; i++) {
    const feats = buildLagFeatures(seq, i, L);
    let raw = base;
    for (let t = 0; t < trees.length; t++) raw += treeValue(trees[t], feats);
    out[i] = applyObjective(raw, objective);
  }
  return out;
}

/** 四个误差指标（与 forecast.js 口径一致，便于横向比较） */
function metrics(actual, pred) {
  let sae = 0;
  let sse = 0;
  let smape = 0;
  let n = 0;
  for (let i = 0; i < actual.length; i++) {
    const d = pred[i] - actual[i];
    sae += Math.abs(d);
    sse += d * d;
    if (Math.abs(actual[i]) > 1e-6) {
      smape += Math.abs(d / actual[i]);
      n++;
    }
  }
  const mapeVal = n ? smape / n : 0;
  return {
    mae: Number((sae / (actual.length || 1)).toFixed(4)),
    rmse: Number(Math.sqrt(sse / (actual.length || 1)).toFixed(4)),
    mape: Number((mapeVal * 100).toFixed(2)),
    accuracy: Number((100 - mapeVal * 100).toFixed(2)),
    n: actual.length
  };
}

/**
 * 用已加载的模型跑一遍预测——预报接口最终调的就是这个函数。
 *
 * @param {object} loaded 从数据库读出的模型行 { format, spec(JSON 字符串或对象), name }
 * @param {number[]} actual 实测径流序列
 * @param {object} opts { horizon, seed }
 * @returns {{points:number[], future:number[], metrics:object, modelLabel:string, format:string}}
 */
export function predictWithLoadedModel(loaded, actual, opts) {
  const spec = typeof loaded.spec === 'string' ? JSON.parse(loaded.spec) : loaded.spec;
  const format = loaded.format || detectFormat(spec);
  const seq = actual.map(Number);

  if (format === 'xgboost-json') {
    const points = predictXgbJson(spec, seq).map((v) => Number(v.toFixed(4)));
    const meta = describeModel(format, spec, loaded.name);
    // 未来预报：把预测值塞回序列继续外推，与内置模型的做法保持一致
    const horizon = Number((opts && opts.horizon) || 0);
    const future = [];
    const buf = seq.slice();
    for (let h = 1; h <= horizon; h++) {
      buf.push(points[points.length - 1]);
      const refreshed = predictXgbJson(spec, buf);
      const v = Number(refreshed[refreshed.length - 1].toFixed(4));
      future.push(v);
      buf[buf.length - 1] = v;
    }
    return { points, future, metrics: metrics(seq, points), modelLabel: meta.label, format };
  }

  // 自有格式：复用内置算法的骨架，只把该模型"性格参数"换成文件里写的
  const params = (spec.params || {});
  const r = predictSeries(seq, spec.kind, {
    horizon: Number((opts && opts.horizon) || 0),
    seed: spec.seed !== undefined ? Number(spec.seed) : 7,
    params
  });

  // 逐点残差修正 + 整体偏移：让外部训练结果能"搬"进本软件
  const res = Array.isArray(spec.residuals) ? spec.residuals : null;
  const bias = Number(spec.bias || 0);
  const adjusted = r.points.map((v, i) => {
    const e = res && res.length ? Number(res[i % res.length]) || 0 : 0;
    return Number((v + e + bias).toFixed(4));
  });
  const future = r.future.map((v) => Number((v + bias).toFixed(4)));

  return {
    points: adjusted,
    future,
    metrics: metrics(seq, adjusted),
    modelLabel: (spec.name || loaded.name || MODEL_PRESETS[spec.kind].label) + '（自定义模型）',
    format: 'wpd-model'
  };
}

/**
 * 列出"可用的预报模型"：内置 4 个 + 数据库里已加载的模型文件。
 * 前端下拉框直接用它渲染。
 */
export function listAvailableModels(loadedRows) {
  const builtin = Object.entries(MODEL_PRESETS).map(([key, v]) => ({
    key,
    label: v.label,
    shortLabel: v.label,
    source: 'builtin',
    format: 'builtin'
  }));
  const custom = (loadedRows || []).map((r) => {
    let meta = { label: r.name, format: r.format, lookback: 0 };
    try {
      const spec = typeof r.spec === 'string' ? JSON.parse(r.spec) : r.spec;
      meta = describeModel(r.format || detectFormat(spec), spec, r.name);
    } catch (e) {
      meta = { label: r.name + '（模型内容损坏）', format: r.format, lookback: 0 };
    }
    return {
      key: 'file:' + r.id,
      label: meta.label,
      shortLabel: meta.shortLabel || r.filename || r.name,
      source: 'file',
      format: r.format,
      modelFileId: r.id,
      lookback: meta.lookback
    };
  });
  return builtin.concat(custom);
}

/**
 * ============================================================================
 * 文件：server/src/services/onnx-model.js
 * 作用：wpd-onnx-v1 模型契约——校验配套配置、导入预检、按配置取数推理。
 *
 * 和其他模型格式的分工：
 *   - wpd-model / xgboost-json：上一版已有的 JSON 模型（modeling.js）。
 *   - wpd-onnx-v1：本文件。.onnx 负责算，配套的 .onnx.json 负责说清「怎么算」：
 *       window      回看多少天
 *       variables   按顺序取哪几列数据、每列怎么归一化
 *       input.name / output.name   ONNX 图里的输入、输出张量名
 *       output.normalize / unit   预测值怎么还原成 m³/s
 * 架构（RNN/LSTM/GRU/Transformer）只是配置里的展示文字，代码不按架构分支。
 * ============================================================================
 */
import { createOnnxSession, loadOnnxRuntime, describeOrtError } from './onnx-runtime.js';

export const ONNX_FORMAT = 'wpd-onnx-v1';
/** 单个 .onnx 文件上限：64 MB（含外生变量的时序小模型一般远小于此） */
export const MAX_ONNX_BYTES = 64 * 1024 * 1024;
/** 配置里变量可以取的数据源（与 inflow_daily 表的列名一致） */
export const ONNX_SOURCES = ['inflow', 'level', 'output_mw', 'flow'];
export const NORMALIZE_METHODS = ['none', 'zscore', 'minmax'];

/** 业务错误：带机器可读的 code，路由统一转成 400 + { error } */
export class OnnxUserError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'OnnxUserError';
    this.isOnnxUserError = true;
    this.code = code || 'ONNX_ERROR';
  }
}
export const isOnnxUserError = (e) => !!(e && e.isOnnxUserError);

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const round6 = (v) => Number(v.toFixed(6));

/** 日期 +1 天（UTC 计算，避免本地时区把日期推错） */
function nextDate(iso) {
  const p = String(iso).split('-').map(Number);
  const d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  d.setUTCDate(d.getUTCDate() + 1);
  const pad = (n) => String(n).padStart(2, '0');
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
}

/** 校验一个 normalize 配置块；返回 null 表示通过 */
export function validateNormalize(n, label) {
  if (!n || typeof n !== 'object' || Array.isArray(n)) return label + ' 缺失：必须是 { method: none | zscore | minmax, ... }';
  if (!NORMALIZE_METHODS.includes(n.method)) {
    return label + '.method=' + JSON.stringify(n.method) + ' 不支持，可选：none / zscore / minmax';
  }
  if (n.method === 'zscore') {
    if (!isNum(n.mean)) return label + '.mean 必须是数字（训练集均值）';
    if (!isNum(n.std) || n.std <= 0) return label + '.std 必须是大于 0 的数字（训练集标准差）';
  }
  if (n.method === 'minmax') {
    if (!isNum(n.min)) return label + '.min 必须是数字';
    if (!isNum(n.max)) return label + '.max 必须是数字';
    if (n.max <= n.min) return label + '.max 必须大于 .min';
  }
  return null;
}

/** 校验整套 wpd-onnx-v1 配置；返回 null 表示通过 */
export function validateOnnxConfig(cfg) {
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return '模型配置必须是 JSON 对象';
  if (cfg.format !== ONNX_FORMAT) return 'format 必须是 "' + ONNX_FORMAT + '"（实际为 ' + JSON.stringify(cfg.format) + '）';
  if (cfg.name !== undefined && (typeof cfg.name !== 'string' || !cfg.name.trim())) return 'name 必须是非空字符串';
  if (cfg.architecture !== undefined && (typeof cfg.architecture !== 'string' || !cfg.architecture.trim())) return 'architecture 必须是非空字符串（如 RNN / LSTM / GRU / Transformer）';
  if (!Number.isInteger(cfg.window) || cfg.window < 1) return 'window 必须是正整数（训练时模型回看的天数，例如 7）';
  if (cfg.window > 3660) return 'window 过大（上限 3660 天）';
  if (!Array.isArray(cfg.variables) || !cfg.variables.length) return 'variables 必须是非空数组，并按训练时的变量顺序列出';
  if (cfg.variables.length > 32) return 'variables 最多 32 个';
  if (cfg.input !== undefined && (typeof cfg.input !== 'object' || cfg.input === null)) return 'input 必须是 { name: "输入张量名" }';
  if (cfg.output !== undefined && (typeof cfg.output !== 'object' || cfg.output === null)) return 'output 必须是 { name, normalize, unit }';
  const names = new Set();
  for (let j = 0; j < cfg.variables.length; j++) {
    const v = cfg.variables[j];
    if (!v || typeof v !== 'object' || Array.isArray(v)) return 'variables[' + j + '] 必须是对象';
    if (typeof v.name !== 'string' || !v.name.trim()) return 'variables[' + j + '].name 缺失（变量展示名）';
    if (names.has(v.name)) return 'variables 中变量名重复：' + v.name;
    names.add(v.name);
    if (!ONNX_SOURCES.includes(v.source)) {
      return 'variables[' + j + '].source=' + JSON.stringify(v.source) + ' 无效：只能从 ' + ONNX_SOURCES.join(' / ') + ' 中选（对应数据库同名字段）';
    }
    const p = validateNormalize(v.normalize, 'variables[' + j + '].normalize');
    if (p) return p;
  }
  if (!cfg.input || typeof cfg.input.name !== 'string' || !cfg.input.name.trim()) {
    return 'input.name 缺失：必须填 ONNX 模型的输入张量名（可用 Netron 打开 .onnx 查看）';
  }
  if (cfg.input.dtype !== undefined && cfg.input.dtype !== 'float32') return 'input.dtype 只支持 float32';
  if (!cfg.output || typeof cfg.output.name !== 'string' || !cfg.output.name.trim()) {
    return 'output.name 缺失：必须填要读取的 ONNX 输出张量名（可用 Netron 查看）';
  }
  const pn = validateNormalize(cfg.output.normalize, 'output.normalize');
  if (pn) return pn;
  const unit = String(cfg.output.unit || '').trim();
  if (unit !== 'm3/s' && unit !== 'm³/s') {
    return 'output.unit=' + JSON.stringify(cfg.output.unit) + ' 不支持：当前预报页面单位是 m³/s，配置必须写 "m3/s" 或 "m³/s"';
  }
  return null;
}

/** 解析并校验配套配置文本 */
export function parseOnnxConfig(text, filename) {
  let obj;
  try {
    obj = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: '模型配置文件 ' + (filename || '') + ' 不是合法的 JSON：' + e.message };
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || obj.format !== ONNX_FORMAT) {
    return { ok: false, error: '这不是 ONNX 模型配套配置：format 应为 "' + ONNX_FORMAT + '"。XGBoost 等其他模型请单独选择对应的 .json 文件。' };
  }
  const problem = validateOnnxConfig(obj);
  if (problem) return { ok: false, error: '模型配置有误：' + problem };
  return { ok: true, spec: obj };
}

/** 给界面、日志、列表用的模型描述 */
export function describeOnnxModel(spec, filename) {
  const arch = (spec.architecture && String(spec.architecture).trim()) || '时序模型';
  const name = (spec.name && String(spec.name).trim()) || String(filename || 'ONNX 模型').replace(/\.onnx$/i, '');
  return {
    kind: 'onnx',
    format: ONNX_FORMAT,
    architecture: arch,
    label: name + '（ONNX · ' + arch + ' · 窗口 ' + spec.window + ' 天 · ' + spec.variables.length + ' 个变量）',
    shortLabel: name + ' · ' + arch,
    trees: 0,
    featureCount: spec.variables.length,
    objective: 'onnx',
    lookback: spec.window,
    window: spec.window,
    inputName: spec.input.name,
    outputName: spec.output.name,
    unit: spec.output.unit
  };
}

/** 按配置把原始值变成喂给模型的 float32 值 */
export function normalizeValue(value, n) {
  if (!n || n.method === 'none') return value;
  if (n.method === 'zscore') return (value - n.mean) / n.std;
  if (n.method === 'minmax') return (value - n.min) / (n.max - n.min);
  throw new Error('不支持的归一化方式：' + (n && n.method));
}

/** 把模型输出值还原成真实单位（m³/s） */
export function denormalizeValue(value, n) {
  if (!n || n.method === 'none') return value;
  if (n.method === 'zscore') return value * n.std + n.mean;
  if (n.method === 'minmax') return value * (n.max - n.min) + n.min;
  throw new Error('不支持的还原方式：' + (n && n.method));
}

/** 取某张量的元数据（inputMetadata 与 inputNames 同序） */
function tensorMeta(session, kind, name) {
  const names = kind === 'input' ? session.inputNames : session.outputNames;
  const metas = kind === 'input' ? session.inputMetadata : session.outputMetadata;
  const i = Array.from(names || []).indexOf(name);
  return i >= 0 && metas ? metas[i] : null;
}

const isF32Type = (t) => ['float32', 'float'].includes(String(t || '').toLowerCase());

/**
 * 导入预检：建 session → 核对张量名、输入 dtype/形状、输出个数 → 用零张量试跑一次。
 * 这样「不兼容」在加载模型那一刻就暴露，并带出具体是哪一个张量/维度不对。
 * @returns {Promise<{inputShape:any, outputShape:any, inputNames:string[], outputNames:string[]}>}
 */
export async function preflightOnnx(spec, onnxBuffer) {
  const ort = loadOnnxRuntime();
  let session;
  try {
    session = await createOnnxSession(onnxBuffer);
  } catch (e) {
    throw new OnnxUserError('模型不兼容，ONNX Runtime 无法加载该文件。' + describeOrtError(e), 'ONNX_INCOMPATIBLE');
  }
  try {
    const inputNames = Array.from(session.inputNames || []);
    const outputNames = Array.from(session.outputNames || []);
    if (inputNames.length !== 1) {
      throw new OnnxUserError('模型不兼容：v1 只支持 1 个输入张量的模型，该模型有 ' + inputNames.length + ' 个输入：' + (inputNames.join('、') || '（无）') + '。常见原因：把 LSTM 的 h0/c0 或 Transformer 的 attention_mask 当成额外输入导出了；请只保留一个输入张量重新导出。', 'ONNX_INCOMPATIBLE');
    }
    if (inputNames[0] !== spec.input.name) {
      throw new OnnxUserError('模型不兼容：配置 input.name="' + spec.input.name + '" 与模型实际输入名 "' + inputNames[0] + '" 不一致。模型输入有：' + inputNames.join('、') + '；请把配置的 input.name 改成模型实际输入名。', 'ONNX_INCOMPATIBLE');
    }
    if (!outputNames.includes(spec.output.name)) {
      throw new OnnxUserError('模型不兼容：配置 output.name="' + spec.output.name + '" 不在模型输出里。模型输出有：' + (outputNames.join('、') || '（无）') + '；请把配置的 output.name 改成其中一个输出名。', 'ONNX_INCOMPATIBLE');
    }
    const W = spec.window;
    const J = spec.variables.length;
    const inMeta = tensorMeta(session, 'input', spec.input.name);
    if (inMeta) {
      if (inMeta.isTensor === false) throw new OnnxUserError('模型不兼容：模型输入 "' + spec.input.name + '" 不是张量（Tensor），无法输入时序数据。', 'ONNX_INCOMPATIBLE');
      if (!isF32Type(inMeta.type)) throw new OnnxUserError('模型不兼容：输入 "' + spec.input.name + '" 的数据类型是 ' + String(inMeta.type) + '，v1 只支持 float32。请在导出时把输入转为 float32。', 'ONNX_INCOMPATIBLE');
      const dims = Array.from(inMeta.shape || []);
      if (dims.length !== 3) {
        throw new OnnxUserError('模型不兼容：输入张量必须是三维 [batch, window, 变量数]，模型实际 shape 为 [' + dims.join(', ') + ']。请把模型导成 [batch, 回看天数, 变量数] 的输入。', 'ONNX_INCOMPATIBLE');
      }
      if (typeof dims[0] === 'number' && dims[0] !== 1) {
        throw new OnnxUserError('模型不兼容：输入第 1 维（batch）固定为 ' + dims[0] + '，必须是 1 或动态维。请用 dynamic_axes 把 batch 维设为动态后重新导出。', 'ONNX_INCOMPATIBLE');
      }
      if (typeof dims[1] === 'number' && dims[1] !== W) {
        throw new OnnxUserError('模型不兼容：模型输入的时间窗口是 ' + dims[1] + ' 天，配置 window=' + W + ' 不一致。请把配置 window 改成 ' + dims[1] + '（或使用按该窗口训练的模型）。', 'ONNX_INCOMPATIBLE');
      }
      if (typeof dims[2] === 'number' && dims[2] !== J) {
        throw new OnnxUserError('模型不兼容：模型输入的变量数是 ' + dims[2] + '，配置 variables 有 ' + J + ' 项，不一致。请按训练时顺序补全 variables。', 'ONNX_INCOMPATIBLE');
      }
    }
    // 试运行：既验证张量形状真的能喂进去，也立刻发现不支持的算子/数据类型
    let out;
    try {
      const zeros = new Float32Array(W * J);
      out = await session.run({ [spec.input.name]: new ort.Tensor('float32', zeros, [1, W, J]) });
    } catch (e) {
      throw new OnnxUserError('模型不兼容：按配置形状 [1, ' + W + ', ' + J + '] 试运行失败。' + describeOrtError(e), 'ONNX_INCOMPATIBLE');
    }
    const t = out[spec.output.name];
    if (!t || !t.data) {
      throw new OnnxUserError('模型不兼容：输出 "' + spec.output.name + '" 没有返回可读的张量数据。', 'ONNX_INCOMPATIBLE');
    }
    if (t.data.length !== 1) {
      throw new OnnxUserError('模型输出不兼容：模型对 1 个样本输出 ' + t.data.length + ' 个值（输出 "' + spec.output.name + '"）。v1 只支持每个样本输出 1 个预测值；直接输出多天结果的 seq2seq 模型暂不支持，请改成只输出下一天的一个值。', 'ONNX_INCOMPATIBLE');
    }
    const outMeta = tensorMeta(session, 'output', spec.output.name);
    return {
      inputNames,
      outputNames,
      inputShape: inMeta && inMeta.shape ? Array.from(inMeta.shape) : null,
      outputShape: outMeta && outMeta.shape ? Array.from(outMeta.shape) : null
    };
  } finally {
    try { await session.release(); } catch (e) { /* 释放失败不影响主流程 */ }
  }
}

/** 与 modeling.js 口径一致的误差指标（mae/rmse 4 位，mape 2 位） */
function calcMetrics(actual, pred) {
  let sae = 0;
  let sse = 0;
  let smape = 0;
  let cnt = 0;
  for (let i = 0; i < actual.length; i++) {
    const d = pred[i] - actual[i];
    sae += Math.abs(d);
    sse += d * d;
    if (Math.abs(actual[i]) > 1e-6) { smape += Math.abs(d / actual[i]); cnt++; }
  }
  const mapeVal = cnt ? smape / cnt : 0;
  return {
    mae: Number((sae / (actual.length || 1)).toFixed(4)),
    rmse: Number(Math.sqrt(sse / (actual.length || 1)).toFixed(4)),
    mape: Number((mapeVal * 100).toFixed(2)),
    accuracy: Number((100 - mapeVal * 100).toFixed(2)),
    n: actual.length
  };
}

/** 读一个原始值并解释为数字；空值给出「哪个日期、哪一列」 */
function readSource(row, variable) {
  const raw = row[variable.source];
  if (raw === null || raw === undefined || raw === '') {
    throw new OnnxUserError('缺少输入变量：日期 ' + row.date + ' 的 ' + variable.source + ' 为空（模型需要变量 ' + variable.name + '，取自字段 ' + variable.source + '）。请先在「数据上传」补齐该站 ' + row.date + ' 的 ' + variable.source + ' 数据。', 'ONNX_MISSING_INPUT');
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) {
    throw new OnnxUserError('输入数据异常：日期 ' + row.date + ' 的 ' + variable.source + '=' + JSON.stringify(raw) + ' 不是有效数字（模型需要变量 ' + variable.name + '）。', 'ONNX_MISSING_INPUT');
  }
  return num;
}

/**
 * 用上传的 ONNX 模型对所选电站的历史行做预测（服务端主流程）。
 *
 * 对齐现有预报页语义：序列最近 31 行，每行尽量给出「用之前 window 天预测这一天」的值；
 * 前 window 天没有足够历史时 predicted=null。horizon>0 且模型只有一个变量时，
 * 再把预测值当历史递归外推 horizon 天。
 *
 * @param {object} opts { spec, model: Buffer|string, rows, horizon, modelLabel, stationName }
 * @returns {Promise<{series:Array, future:number[], metrics:object, modelLabel:string, format:string, note?:string}>}
 */
export async function forecastWithOnnx(opts) {
  const spec = opts.spec;
  const rows = (opts.rows || []).slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const W = spec.window;
  const J = spec.variables.length;
  const horizon = Math.max(0, Math.floor(Number(opts.horizon) || 0));
  const modelLabel = opts.modelLabel || describeOnnxModel(spec).label;
  const stationTxt = opts.stationName ? '电站「' + opts.stationName + '」' : '所选电站';
  const n = rows.length;
  if (n < W + 1) {
    throw new OnnxUserError('数据量不足：模型「' + (spec.name || 'ONNX 模型') + '」需要 ' + W + ' 天历史输入加 1 天目标日（至少 ' + (W + 1) + ' 天连续数据），' + stationTxt + '当前只有 ' + n + ' 天可用数据。', 'ONNX_INSUFFICIENT_DATA');
  }
  for (let i = 1; i < n; i++) {
    const expect = nextDate(rows[i - 1].date);
    if (rows[i].date !== expect) {
      throw new OnnxUserError('日期不连续：' + rows[i - 1].date + ' 之后缺少 ' + expect + '（下一条是 ' + rows[i].date + '）。模型需要连续按天的历史数据，请先在「数据上传」补齐缺失日期的数据。', 'ONNX_DATA_GAP');
    }
  }
  // 先检查所有要用的原始值都有，不把问题拖到一半推理才报
  for (const row of rows) {
    for (const v of spec.variables) readSource(row, v);
  }
  const ort = loadOnnxRuntime();
  let session;
  try {
    session = await createOnnxSession(opts.model);
  } catch (e) {
    throw new OnnxUserError('ONNX 模型无法加载：' + describeOrtError(e), 'ONNX_INCOMPATIBLE');
  }
  try {
    /** 用原始值窗口算一次预测，返回未取整的还原值（m³/s） */
    async function runRaw(rawWindow) {
      const data = new Float32Array(W * J);
      let p = 0;
      for (let t = 0; t < W; t++) {
        for (let j = 0; j < J; j++) {
          const value = normalizeValue(rawWindow[t][j], spec.variables[j].normalize);
          if (!Number.isFinite(value)) throw new OnnxUserError('输入数据或归一化参数异常：变量 ' + spec.variables[j].name + ' 归一化后不是有效数字，请检查配置里的 mean/std/min/max。', 'ONNX_CONFIG');
          data[p++] = value;
        }
      }
      let out;
      try {
        out = await session.run({ [spec.input.name]: new ort.Tensor('float32', data, [1, W, J]) });
      } catch (e) {
        throw new OnnxUserError('模型推理失败：' + describeOrtError(e), 'ONNX_INFERENCE');
      }
      const t = out[spec.output.name];
      if (!t || !t.data || t.data.length !== 1) {
        throw new OnnxUserError('模型输出不兼容：预期每个样本输出 1 个值，实际得到 ' + (t && t.data ? t.data.length : '空') + ' 个值。', 'ONNX_INCOMPATIBLE');
      }
      const rawOut = Number(t.data[0]);
      if (!Number.isFinite(rawOut)) throw new OnnxUserError('模型推理结果不是有效数字（NaN 或 Infinity），请检查模型是否完整、输入是否超出训练范围。', 'ONNX_INFERENCE');
      const y = denormalizeValue(rawOut, spec.output.normalize);
      if (!Number.isFinite(y)) throw new OnnxUserError('预测值还原后不是有效数字，请检查 output.normalize 的 mean/std/min/max。', 'ONNX_CONFIG');
      return y;
    }
    function rawWindowAt(start) {
      const w = [];
      for (let t = 0; t < W; t++) {
        const row = rows[start + t];
        const vals = new Array(J);
        for (let j = 0; j < J; j++) vals[j] = readSource(row, spec.variables[j]);
        w.push(vals);
      }
      return w;
    }
    const startIdx = Math.max(0, n - 31);
    const series = [];
    for (let i = startIdx; i < n; i++) {
      let predicted = null;
      if (i >= W) {
        const y = await runRaw(rawWindowAt(i - W));
        predicted = round6(y);
      }
      series.push({ date: rows[i].date, actual: rows[i].inflow, predicted });
    }
    // 实测值缺失时无法算误差，只对两者都有值的点计算
    const pairs = [];
    for (let i = startIdx; i < n; i++) {
      const s = series[i - startIdx];
      if (s.predicted !== null && s.actual !== null && s.actual !== undefined && Number.isFinite(Number(s.actual))) {
        pairs.push([Number(s.actual), s.predicted]);
      }
    }
    const metrics = pairs.length ? calcMetrics(pairs.map((x) => x[0]), pairs.map((x) => x[1])) : { mae: 0, rmse: 0, mape: 0, accuracy: 0, n: 0 };
    const future = [];
    let note;
    if (horizon > 0) {
      if (J > 1) {
        note = '模型有 ' + J + ' 个输入变量，未来几天的外生变量没有预报值，因此只返回历史回测序列，不递推未来 ' + horizon + ' 天。';
      } else {
        const v = spec.variables[0];
        const hist = rows.map((r) => readSource(r, v));
        for (let h = 1; h <= horizon; h++) {
          const win = [];
          for (let t = hist.length - W; t < hist.length; t++) win.push([hist[t]]);
          const y = await runRaw(win);
          hist.push(y);
          future.push(round6(y));
        }
      }
    }
    return {
      series, future, metrics, modelLabel: modelLabel,
      format: ONNX_FORMAT,
      architecture: (spec.architecture && String(spec.architecture)) || '时序模型',
      window: W,
      variables: spec.variables.map((v) => v.name),
      note: note || undefined
    };
  } finally {
    try { await session.release(); } catch (e) { /* 忽略释放错误 */ }
  }
}

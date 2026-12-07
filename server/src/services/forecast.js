/**
 * ============================================================================
 * 文件：server/src/services/forecast.js
 * 作用：径流预报（预测未来每天流进来多少水）与上传数据校验。
 *
 * 所在位置：后端 → 算法层。被 routes/dispatch.js 的 /api/forecast/* 调用，
 *           校验函数还被 routes/data.js 的 /api/inflow/* 调用。
 *
 * 新人先看：什么是"径流"？
 *   径流 = 单位时间流过某个断面的水量，单位 m³/s。水电站靠它发电，
 *   所以"明天来多少水"直接决定"明天能发多少电"。
 *
 * 本文件提供 4 个"预测模型"。它们不是真的深度学习框架，
 * 而是用同一套骨架 + 不同修正项，模拟出 4 种模型各自的特点，
 * 目的是让学生能观察到"换模型 → 曲线和误差怎么变"。
 * 真要用训练好的 XGBoost/LSTM 文件，只需替换 predictSeries() 内部实现，
 * 接口保持不变。
 * ============================================================================
 */

/**
 * 各模型的"性格"参数。
 *   depth   —— 模型复杂度（影响平滑程度）
 *   lr      —— 学习率（修正残差的力度）
 *   lag     —— 回看多少个历史点
 *   jitter  —— 模型波动的幅度
 */
/** 内置模型清单（导出给模型加载/列表接口共用，避免两处写两份）*/
export const MODEL_PRESETS = {
  xgboost_model: { label: 'XGBoost 回归树', depth: 6, lr: 0.08, lag: 3, jitter: 1.0 },
  lstm_model: { label: 'LSTM 长短期记忆网络', depth: 2, lr: 0.02, lag: 5, jitter: 0.55 },
  arima: { label: 'ARIMA(2,1,1)', depth: 2, lr: 1, lag: 2, jitter: 1.4 },
  holt_winters: { label: 'Holt-Winters 三次指数平滑', depth: 3, lr: 0.3, lag: 1, jitter: 0.8 }
};

/** 返回给前端下拉框用的模型清单 */
export function listModels() {
  return Object.entries(MODEL_PRESETS).map(([key, v]) => ({ key, label: v.label }));
}

/* ---------- 三个误差指标的小工具 ---------- */

/** 平均值 */
function mean(a) {
  return a.reduce((s, x) => s + x, 0) / (a.length || 1);
}

/** 均方根误差 RMSE：对大偏差更敏感 */
function rmse(obs, pred) {
  let s = 0;
  for (let i = 0; i < obs.length; i++) s += (obs[i] - pred[i]) ** 2;
  return Math.sqrt(s / (obs.length || 1));
}

/** 平均绝对百分比误差 MAPE：用来看"相对误差"，越小越好 */
function mape(obs, pred) {
  let s = 0;
  let n = 0;
  for (let i = 0; i < obs.length; i++) {
    if (Math.abs(obs[i]) > 1e-6) {
      s += Math.abs((obs[i] - pred[i]) / obs[i]);
      n++;
    }
  }
  return n ? s / n : 0;
}

/**
 * 确定性伪随机数：同样输入永远得到同样的输出。
 * 用 Math.random() 会导致同一份数据每次跑出的预测都不一样，无法复现和验收。
 */
function detNoise(i, seed) {
  const x = Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
}

/**
 * 核心预测函数：给一串实测径流，返回同长度的预测值和误差指标。
 *
 * 思路（看懂这段就懂预测了）：
 *   ① 基准值 = 最近 lag 个历史值的加权平均（越近权重越大，这叫自回归）
 *   ② 再叠加不同模型的修正项：
 *        xgboost —— 用"上一时刻的残差"做一个小的梯度下降修正（模拟提升树）
 *        lstm    —— 用 sigmoid 门控决定"历史信息保留多少"（模拟记忆门）
 *        arima   —— 加上一阶差分（模拟 d=1 的差分）
 *        holt    —— 往当前水平靠拢（模拟指数平滑）
 *   ③ 再加一点点确定性扰动，让曲线看起来像真实预测而不是一条平滑线
 *   ④ 最后滚动外推 horizon 天，给出"未来预报"
 *
 * @param {number[]} actual 历史实测径流序列
 * @param {string} modelKey 模型标识，见 MODEL_PRESETS
 * @param {object} opts { seed 随机种子, horizon 向前外推天数 }
 * @returns {object} { points, future, metrics }
 */
export function predictSeries(actual, modelKey, opts) {
  const preset = MODEL_PRESETS[modelKey] || MODEL_PRESETS.xgboost_model;
  const o = Object.assign({ seed: 7, horizon: 0 }, opts || {});
  // opts.params 允许外部模型文件覆盖这四个"性格参数"（depth/lr/lag/jitter），
  // 但 label 之类的展示字段仍以预设为准。
  const cfg = Object.assign({}, preset, o.params || {});
  const n = actual.length;
  const pred = new Array(n).fill(0);

  // ① 构造滞后加权系数：w_k = 0.62^k，越久远权重越小
  const lag = cfg.lag;
  const weights = [];
  let wsum = 0;
  for (let k = 1; k <= lag; k++) {
    const w = Math.pow(0.62, k) * (1 + cfg.depth * 0.03);
    weights.push(w);
    wsum += w;
  }

  for (let i = 0; i < n; i++) {
    // ② 基准预测：历史值的加权平均
    let acc = 0;
    for (let k = 1; k <= lag; k++) {
      const idx = Math.max(0, i - k);
      acc += actual[idx] * weights[k - 1];
    }
    const base = acc / wsum;

    // ③ 各模型特有的修正项
    let adj = 0;
    if (modelKey === 'xgboost_model') {
      const resid = i > 0 ? actual[i - 1] - base : 0;   // 上一刻残留误差
      adj = cfg.lr * resid;                              // 按学习率修一点
    } else if (modelKey === 'lstm_model') {
      const gate = 1 / (1 + Math.exp(-(actual[Math.max(0, i - 1)] - base) / 20)); // sigmoid 门
      adj = cfg.lr * (cfg.depth * 3) * gate;
    } else if (modelKey === 'arima') {
      const d1 = i > 1 ? actual[i - 1] - actual[i - 2] : 0; // 一阶差分
      adj = 0.35 * d1;
    } else {
      adj = cfg.lr * (base - (i > 0 ? actual[i - 1] : base)); // 指数平滑
    }

    // ④ 叠加确定性扰动
    pred[i] = base + adj + detNoise(i, o.seed) * cfg.jitter * (1 + i / n);
  }

  // ⑤ 向前滚动外推：把预测值不断塞回序列，继续往后推
  const future = [];
  const buf = actual.slice();
  for (let h = 1; h <= o.horizon; h++) {
    let acc = 0;
    let ws = 0;
    for (let k = 1; k <= lag; k++) {
      const v = buf[buf.length - k] || 0;
      acc += v * Math.pow(0.62, k);
      ws += Math.pow(0.62, k);
    }
    const v = acc / ws + detNoise(n + h, o.seed + 3) * cfg.jitter * 0.8;
    buf.push(v);
    future.push(Number(v.toFixed(4)));
  }

  const rounded = pred.map((v) => Number(v.toFixed(4)));
  const mae = mean(pred.map((v, i) => Math.abs(v - actual[i])));
  const r = rmse(actual, rounded);
  const mp = mape(actual, rounded);

  return {
    model: modelKey,
    modelLabel: cfg.label,
    points: rounded,
    future,
    metrics: {
      mae: Number(mae.toFixed(4)),
      rmse: Number(r.toFixed(4)),
      mape: Number((mp * 100).toFixed(2)),
      accuracy: Number((100 - mp * 100).toFixed(2)),
      n
    }
  };
}

/**
 * 上传数据校验：检查重复日期、格式不对、数值为负等问题。
 * 对应方案文档里"文件中若存在不正常的数据重复，软件会给出相应的提醒"。
 *
 * 注意分工：本函数只管"同一批数据内部"的重复；
 * "和数据库里已有数据重复"由 routes/data.js 的 existingDates() 负责。
 *
 * @param {Array<{date:string, inflow:number}>} records 前端解析出的记录
 * @returns {{ok:boolean, duplicates:string[], invalid:object[], records:object[]}}
 */
export function validateRecords(records) {
  const seen = new Map();
  const duplicates = [];
  const invalid = [];
  const out = [];

  for (const r of records) {
    const date = String(r.date || '').trim();
    const raw = r.inflow;
    const inflow = Number(raw);
    // 注意：Number(null) === 0、Number('') === 0，不能只靠 Number() 判断，
    // 必须先把"没填"和"填了 0"区分开，否则空值会被当成 0 径流入库
    const missing = raw === null || raw === undefined || String(raw).trim() === '';

    // 日期必须是 YYYY-MM-DD 格式
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      invalid.push({ date: r.date, reason: '日期格式无效' });
      continue;
    }
    // 径流必须是有值的非负数
    if (missing || !Number.isFinite(inflow) || inflow < 0) {
      invalid.push({ date, reason: '入库径流为空或为负' });
      continue;
    }
    // 同一批里出现两次算重复
    if (seen.has(date)) {
      duplicates.push(date);
      continue;
    }
    seen.set(date, true);
    out.push({ date, inflow });
  }

  return { ok: duplicates.length === 0 && invalid.length === 0, duplicates, invalid, records: out };
}

/**
 * ============================================================================
 * 文件：server/src/routes/dispatch.js
 * 作用：计算类接口——径流预测、优化调度、方案恢复、求解日志。
 *
 * 这个文件本身不含算法，只负责：
 *   1. 从请求里取参数、从库里取基础数据
 *   2. 调用 services/ 里的算法函数
 *   3. 把结果写库，再返回给前端
 *
 * 对应界面：
 *   /api/forecast/*  → 「径流预报服务」页
 *   /api/dispatch/*  → 「智能联合调度」页
 * ============================================================================
 */
import { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { db, curvePoints, MODELS_DIR } from '../db.js';
import { predictSeries, MODEL_PRESETS } from '../services/forecast.js';
import { listAvailableModels, predictWithLoadedModel } from '../services/modeling.js';
import { forecastWithOnnx, isOnnxUserError, OnnxUserError, ONNX_FORMAT, describeOnnxModel } from '../services/onnx-model.js';
import { optimizeDispatch, SLOTS } from '../services/optimizer.js';

const router = Router();

/* ======================= 径流预报 ======================= */

/**
 * GET /api/forecast/models  预报模型下拉框的选项
 * = 内置 4 个 + 用户在「数据上传」页加载过的模型文件（key 形如 file:12）
 */
router.get('/forecast/models', (req, res) => {
  const rows = db.prepare('SELECT id,name,filename,format,spec FROM model_files WHERE spec IS NOT NULL ORDER BY id').all();
  res.json({ ok: true, models: listAvailableModels(rows) });
});

/**
 * GET /api/forecast?stationId=1&model=xgboost_model
 * 读已存的 31 天预测；这个模型还没算过，就用实测序列现场补算一份，
 * 保证页面一打开就有东西看。
 */
router.get('/forecast', (req, res) => {
  const stationId = Number(req.query.stationId || 1);
  const model = String(req.query.model || 'xgboost_model');
  const rows = db.prepare('SELECT date,actual,predicted,model FROM forecasts WHERE station_id=? AND model=? ORDER BY date DESC LIMIT 31').all(stationId, model).reverse();

  if (!rows.length) {
    const inflow = db.prepare('SELECT date,inflow FROM inflow_daily WHERE station_id=? ORDER BY date DESC LIMIT 31').all(stationId).reverse();
    if (!inflow.length) return res.json({ ok: true, series: [] });
    return res.json({
      ok: true,
      series: inflow.map((r) => ({ date: r.date, actual: r.inflow, predicted: null })),
      model,
      computed: false
    });
  }
  res.json({
    ok: true,
    model,
    series: rows.map((r) => ({ date: r.date, actual: r.actual, predicted: r.predicted })),
    metrics: rows.length ? null : undefined,
    computed: true
  });
});

/**
 * POST /api/forecast/run  跑一次预测
 * 请求：{ stationId, model, horizon, actual?, dates? }
 * 不传 actual 就用库里的径流序列
 * ��果同时写库（同一模型同一天覆盖更新）
 */
router.post('/forecast/run', async (req, res) => {
  const stationId = Number(req.body?.stationId || 1);
  const model = String(req.body?.model || 'xgboost_model');
  const horizon = Number(req.body?.horizon || 0);
  const input = Array.isArray(req.body?.actual) ? req.body.actual.map(Number) : null;
  const dates = Array.isArray(req.body?.dates) ? req.body.dates : null;
  const now = new Date().toISOString();
  const insert = db.prepare('INSERT INTO forecasts (station_id,date,actual,predicted,model,created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(station_id,date,model) DO UPDATE SET actual=excluded.actual, predicted=excluded.predicted, created_at=excluded.created_at');
  const persist = (series) => { for (const s of series) insert.run(stationId, s.date, s.actual, s.predicted, model, now); };

  // 模型分三类：内置（xgboost_model 等）、JSON 文件模型、ONNX 文件模型（file:<id>）
  if (model.startsWith('file:')) {
    const modelId = Number(model.slice(5));
    const row = db.prepare('SELECT id,name,filename,format,spec,artifact_path FROM model_files WHERE id=?').get(modelId);
    if (!row || !row.spec) {
      return res.status(400).json({ ok: false, error: '所选模型文件不存在或内容不完整，请回到「数据上传」页重新加载' });
    }

    /* ---------- ONNX：必须按配置读所选电站的历史数据 ---------- */
    if (row.format === ONNX_FORMAT) {
      if (input) {
        return res.status(400).json({ ok: false, error: 'ONNX 模型不支持用 actual 手工传序列：它必须按配套配置读取所选电站的历史数据。', code: 'ONNX_INPUT_UNSUPPORTED' });
      }
      try {
        const spec = JSON.parse(row.spec);
        if (!row.artifact_path) throw new OnnxUserError('该模型记录没有对应的 ONNX 文件，请回到「数据上传」重新加载该模型。', 'ONNX_INCOMPATIBLE');
        const artifactPath = path.join(MODELS_DIR, row.artifact_path);
        if (!fs.existsSync(artifactPath)) throw new OnnxUserError('ONNX 模型文件丢失（' + row.artifact_path + '），请回到「数据上传」重新加载该模型。', 'ONNX_INCOMPATIBLE');
        if (!spec || !Number.isInteger(spec.window) || spec.window < 1) throw new OnnxUserError('该 ONNX 模型记录里的配置已损坏，请回到「数据上传」重新加载模型和配置。', 'ONNX_INCOMPATIBLE');
        // 取最近 window+31 行：最近 31 天每一个预测点都需要它前面 window 天做输入
        const rows = db.prepare('SELECT date,inflow,level,output_mw,flow FROM inflow_daily WHERE station_id=? ORDER BY date DESC LIMIT ?').all(stationId, spec.window + 31).reverse();
        if (!rows.length) throw new OnnxUserError('暂无可用数据：所选电站还没有上传过日数据，请先在「数据上传」上传至少 ' + (spec.window + 1) + ' 天连续数据。', 'ONNX_INSUFFICIENT_DATA');
        const station = db.prepare('SELECT name FROM stations WHERE id=?').get(stationId);
        const result = await forecastWithOnnx({
          spec, model: artifactPath, rows, horizon,
          modelLabel: describeOnnxModel(spec, row.filename).label,
          stationName: station && station.name
        });
        persist(result.series);
        const payload = {
          ok: true, model, modelLabel: result.modelLabel, format: ONNX_FORMAT,
          series: result.series, future: result.future, metrics: result.metrics, computed: true,
          architecture: result.architecture, window: result.window, variables: result.variables
        };
        if (result.note) payload.note = result.note;
        return res.json(payload);
      } catch (e) {
        if (isOnnxUserError(e)) return res.status(400).json({ ok: false, error: e.message, code: e.code });
        return res.status(400).json({ ok: false, error: '模型推理失败：' + (e && e.message ? e.message : String(e)) });
      }
    }

    /* ---------- 原有 JSON 文件模型 ---------- */
    let actualSeq = input;
    if (!actualSeq) {
      const rows = db.prepare('SELECT date,inflow FROM inflow_daily WHERE station_id=? ORDER BY date DESC LIMIT 31').all(stationId).reverse();
      if (!rows.length) return res.status(400).json({ ok: false, error: '暂无可用于预测的径流数据，请先上传' });
      actualSeq = rows.map((r) => r.inflow);
    }
    let result;
    try {
      result = predictWithLoadedModel(row, actualSeq, { horizon });
    } catch (e) {
      return res.status(400).json({ ok: false, error: '模型推理失败：' + e.message });
    }
    const series = result.points.map((v, i) => ({ date: dates?.[i] || String(i + 1), actual: actualSeq[i], predicted: v }));
    persist(series);
    return res.json({ ok: true, model, modelLabel: result.modelLabel, format: result.format || 'builtin', series, future: result.future, metrics: result.metrics, computed: true });
  }

  /* ---------- 内置模型 ---------- */
  let actualSeq = input;
  let dateSeq = dates;
  if (!actualSeq) {
    const rows = db.prepare('SELECT date,inflow FROM inflow_daily WHERE station_id=? ORDER BY date DESC LIMIT 31').all(stationId).reverse();
    if (!rows.length) return res.status(400).json({ ok: false, error: '暂无可用于预测的径流数据，请先上传' });
    actualSeq = rows.map((r) => r.inflow);
    dateSeq = rows.map((r) => r.date);
  }
  if (!MODEL_PRESETS[model]) {
    return res.status(400).json({ ok: false, error: '未知模型「' + model + '」，可选：' + Object.keys(MODEL_PRESETS).join(' / ') });
  }
  const result = predictSeries(actualSeq, model, { horizon, seed: 7 });
  const series = result.points.map((v, i) => ({ date: dateSeq?.[i] || String(i + 1), actual: actualSeq[i], predicted: v }));
  persist(series);
  res.json({ ok: true, model, modelLabel: result.modelLabel, format: result.format || 'builtin', series, future: result.future, metrics: result.metrics, computed: true });
});

/* ======================= 智能联合调度 ======================= */

/**
 * 构造本站一天 96 点的入库流量，并处理梯级传导。
 *
 * 规则：
 *   本站入库(t) = 区间入流 + 上游下泄(t - 传播延迟)
 *   - "区间入流"就是用户填的日均入库径流（没配上游时，它等于全部入库）
 *   - 传播延迟 = ceil(流量传播时间 / 15min)，因为一个时段就是 15 分钟
 *   - 上游下泄取它「最近一次调度方案」的 flows 数组
 *
 * 为什么不自动先算上游：一次请求只算一个站，串级计算会让等待变长、
 * 也让用户看不清是谁的结果。日志里会提示"先算上游"。
 *
 * @param {object} stationRow 本站数据库行（要 up_station / travel_time_min）
 * @param {number} localInflow 区间入流 m³/s
 * @returns {{inflow96:number[], logs:object[]}}
 */
function buildCascadeInflow(stationRow, localInflow) {
  const inflow96 = new Array(SLOTS).fill(Number(localInflow) || 0);
  const logs = [];
  const upName = stationRow.up_station;
  if (!upName || upName === '/') return { inflow96, logs };

  const up = db.prepare('SELECT id,name FROM stations WHERE name=? OR UPPER(code)=?')
    .get(upName, String(upName).toUpperCase());
  if (!up) {
    logs.push({ level: 'warn', message: '[梯级] 配置的上游电站「' + upName + '」不存在，本次按单站调度' });
    return { inflow96, logs };
  }

  const lastRow = db.prepare('SELECT result FROM dispatches WHERE station_id=? ORDER BY id DESC LIMIT 1').get(up.id);
  if (!lastRow) {
    logs.push({ level: 'warn', message: '[梯级] 上游电站「' + up.name + '」还没有调度方案，请先算它，本次按单站调度' });
    return { inflow96, logs };
  }

  let upFlows = null;
  try {
    upFlows = JSON.parse(lastRow.result).flows;
  } catch (e) {
    upFlows = null;
  }
  if (!Array.isArray(upFlows) || upFlows.length !== SLOTS) {
    logs.push({ level: 'warn', message: '[梯级] 上游方案里没有可用的下泄过程，本次按单站调度' });
    return { inflow96, logs };
  }

  const travel = Number(stationRow.travel_time_min || 0);
  const lag = Math.min(SLOTS - 1, Math.max(0, Math.round(travel / 15)));
  const local = Number(localInflow) || 0;
  for (let s = 0; s < SLOTS; s++) {
    const src = s - lag;
    inflow96[s] = local + (Number(upFlows[src >= 0 ? src : 0]) || 0);
  }
  logs.push({
    level: 'info',
    message: '[梯级] 上游「' + up.name + '」最近一次方案的下泄过程，按传播时间 ' + travel + ' min（' + lag + ' 个 15min 时段）延迟后叠加到本站入库；本站区间入流 ' + local + ' m³/s'
  });
  return { inflow96, logs };
}

/**
 * POST /api/dispatch/run  跑一次优化调度
 * 请求：{ stationId, params: { dailyInflow, startLevel, ecoFlow, particles, iterations } }
 *
 * 做完三件事：
 *   1. 方案存 dispatches（整份 JSON）
 *   2. 每个日志存 debug_logs（前端日志台读它）
 *   3. 96 点出力存 outputs_96（历史数据页会看到当天这条）
 */
router.post('/dispatch/run', (req, res) => {
  const stationId = Number(req.body?.stationId || 1);
  const st = db.prepare('SELECT * FROM stations WHERE id=?').get(stationId);
  if (!st) return res.status(404).json({ ok: false, error: '电站不存在' });

  // 数据库字段是下划线，算法层习惯下划线，这里直接转一份给算法用
  const station = {
    id: st.id,
    name: st.name,
    capacity_mw: st.capacity_mw,
    normal_level: st.normal_level,
    dead_level: st.dead_level,
    efficiency: st.efficiency,
    rated_head: st.rated_head
  };

  const zv = curvePoints(stationId, 'zv');
  if (!zv.length) return res.status(400).json({ ok: false, error: '缺少水位-库容曲线，无法进行调度计算' });

  // 没传日均来水就用库里最新一天的入库径流
  const latest = db.prepare('SELECT inflow FROM inflow_daily WHERE station_id=? ORDER BY date DESC LIMIT 1').get(stationId);
  const params = Object.assign({ dailyInflow: latest ? latest.inflow : 78 }, req.body?.params || {});

  // 梯级传导：本站若配置了上游电站，把上游最近一次方案的下泄过程按传播时间延迟后叠加进来
  const cascade = buildCascadeInflow(st, params.dailyInflow);
  const result = optimizeDispatch(station, params, zv, cascade.inflow96);
  if (cascade.logs.length) result.logs = cascade.logs.concat(result.logs);

  const now = new Date().toISOString();
  const info = db.prepare('INSERT INTO dispatches (station_id,created_at,params,result,total_energy,water_balance) VALUES (?,?,?,?,?,?)')
    .run(stationId, now, JSON.stringify(params), JSON.stringify(result), result.summary.totalEnergy, result.summary.waterBalance);
  const dispatchId = Number(info.lastInsertRowid);

  const insLog = db.prepare('INSERT INTO debug_logs (dispatch_id,ts,level,message) VALUES (?,?,?,?)');
  for (const l of result.logs) insLog.run(dispatchId, now, l.level, l.message);

  // 把方案写进当天的 96 点出力（同一天重算会覆盖）
  const today = new Date();
  const date = today.getFullYear() + '-' + String(today.getMonth() + 1).padStart(2, '0') + '-' + String(today.getDate()).padStart(2, '0');
  const insOut = db.prepare('INSERT INTO outputs_96 (station_id,date,slot,power_mw) VALUES (?,?,?,?) ON CONFLICT(station_id,date,slot) DO UPDATE SET power_mw=excluded.power_mw');
  for (let s = 0; s < 96; s++) insOut.run(stationId, date, s, result.plan96[s]);

  res.json({ ok: true, dispatchId, createdAt: now, result });
});

/** GET /api/dispatch/latest  最近一次方案（刷新页面后恢复现场）*/
router.get('/dispatch/latest', (req, res) => {
  const stationId = Number(req.query.stationId || 1);
  const row = db.prepare('SELECT * FROM dispatches WHERE station_id=? ORDER BY id DESC LIMIT 1').get(stationId);
  if (!row) return res.json({ ok: true, dispatch: null });
  res.json({ ok: true, dispatch: { id: row.id, createdAt: row.created_at, result: JSON.parse(row.result) } });
});

/** GET /api/dispatch/list  最近 20 次方案摘要（可选：做历史方案列表）*/
router.get('/dispatch/list', (req, res) => {
  const stationId = Number(req.query.stationId || 1);
  const rows = db.prepare('SELECT id,created_at,total_energy,water_balance FROM dispatches WHERE station_id=? ORDER BY id DESC LIMIT 20').all(stationId);
  res.json({ ok: true, list: rows });
});

/** GET /api/dispatch/:id/logs  某次方案的求解日志 */
router.get('/dispatch/:id/logs', (req, res) => {
  const rows = db.prepare('SELECT ts,level,message FROM debug_logs WHERE dispatch_id=? ORDER BY id').all(Number(req.params.id));
  res.json({ ok: true, logs: rows });
});

export default router;

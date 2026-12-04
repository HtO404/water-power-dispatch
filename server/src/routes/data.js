/**
 * ============================================================================
 * 文件：server/src/routes/data.js
 * 作用：数据类接口——电站信息、参数曲线、径流入库（含重复校验）、历史数据、模型文件。
 *
 * 这一组路由都挂在 /api 下，且都经过 authRequired（要先登录）。
 *
 * 新人注意一个设计点：
 *   数据库里存的是下划线命名（station_id、normal_level），
 *   前端习惯驼峰命名（stationId、normalLevel）。
 *   所以这里有个 stationOut() 专门做「翻译」，接口返回一律用驼峰，
 *   前端就不用记住数据库字段怎么拼了。
 * ============================================================================
 */
import { Router } from 'express';
import { db, addDays, zvCurve, nhqCurve, zqCurve } from '../db.js';
import { validateRecords } from '../services/forecast.js';

const router = Router();

/** 把数据库行转换成前端用的驼峰结构 */
function stationOut(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    capacityMw: row.capacity_mw,
    normalLevel: row.normal_level,
    deadLevel: row.dead_level,
    upStation: row.up_station,
    downStation: row.down_station,
    travelTimeMin: row.travel_time_min,
    checkLevel: row.check_level,
    designFloodLevel: row.design_flood_level,
    floodLevel: row.flood_level,
    floodLimitLevel: row.flood_limit_level,
    installedUnits: row.installed_units,
    ratedHead: row.rated_head,
    efficiency: row.efficiency
  };
}

/** GET /api/stations  全部电站（首页用）*/
router.get('/stations', (req, res) => {
  const rows = db.prepare('SELECT * FROM stations ORDER BY sort_order').all();
  res.json({ ok: true, stations: rows.map(stationOut) });
});

/** GET /api/stations/:id  单座电站详情 */
router.get('/stations/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM stations WHERE id=?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ ok: false, error: '电站不存在' });
  res.json({ ok: true, station: stationOut(row) });
});

/**
 * GET /api/curves?stationId=1  三类参数曲线（参数曲线页用）
 * 库里没有就现场按公式补算一份返回，保证页面永远不空。
 */
router.get('/curves', (req, res) => {
  const stationId = Number(req.query.stationId || 1);
  const st = db.prepare('SELECT * FROM stations WHERE id=?').get(stationId);
  if (!st) return res.status(404).json({ ok: false, error: '电站不存在' });
  const rows = db.prepare('SELECT kind,payload,unit FROM curves WHERE station_id=?').all(stationId);
  const map = {};
  for (const r of rows) map[r.kind] = Object.assign(JSON.parse(r.payload), { unit: r.unit });
  if (!map.zv) map.zv = zvCurve(st);
  if (!map.nhq) map.nhq = nhqCurve(st);
  if (!map.zq) map.zq = zqCurve(st);
  res.json({ ok: true, station: stationOut(st), curves: map });
});

/** GET /api/inflow  某站最近 N 天日入库径流 */
router.get('/inflow', (req, res) => {
  const stationId = Number(req.query.stationId || 1);
  const limit = Number(req.query.limit || 31);
  const rows = db.prepare('SELECT date,inflow,level,output_mw,flow,source FROM inflow_daily WHERE station_id=? ORDER BY date DESC LIMIT ?').all(stationId, limit);
  res.json({ ok: true, records: rows.reverse() });
});

/**
 * 查出这批日期里，"数据库里已经存在"的有哪些。
 * 这是重复上传提醒的第二道检查（第一道是 validateRecords 查批内重复）。
 *
 * 为什么要逐个查而不是一条 SQL 查完？
 * 批数据一般几十条，逐个查更直观；数据量大时可以改成 IN (...) 一次查完。
 */
function existingDates(stationId, dates) {
  const stmt = db.prepare('SELECT 1 AS x FROM inflow_daily WHERE station_id=? AND date=?');
  const hit = [];
  for (const d of dates) {
    if (stmt.get(stationId, d)) hit.push(d);
  }
  return hit;
}

/**
 * POST /api/inflow/validate  上传前校验（不入库）
 * 请求：{ stationId, records: [{ date, inflow }] }
 * 返回：{ validation: { ok, duplicates, invalid, dbDuplicates, records } }
 *   duplicates   —— 这一批里自己重复的日期
 *   dbDuplicates —— 数据库里已经有的日期
 *   invalid      —— 格式不对的记录
 */
router.post('/inflow/validate', (req, res) => {
  const stationId = Number(req.body?.stationId || 1);
  const records = Array.isArray(req.body?.records) ? req.body.records : [];
  const v = validateRecords(records);
  v.dbDuplicates = existingDates(stationId, v.records.map((r) => r.date));
  v.ok = v.ok && v.dbDuplicates.length === 0;
  res.json({ ok: true, validation: v });
});

/**
 * POST /api/inflow/save  真正入库
 * 请求：{ stationId, records, extra: { level, output, flow } }
 * 有任何重复或非法 → 返回 409 + validation，前端据此弹窗
 * 全部通过 → 逐条 UPSERT（有则更新、无则插入）
 */
router.post('/inflow/save', (req, res) => {
  const stationId = Number(req.body?.stationId || 1);
  const records = Array.isArray(req.body?.records) ? req.body.records : [];
  const extra = req.body?.extra || {};
  const v = validateRecords(records);
  v.dbDuplicates = existingDates(stationId, v.records.map((r) => r.date));
  v.ok = v.ok && v.dbDuplicates.length === 0;
  if (!v.ok) {
    return res.status(409).json({ ok: false, error: '上传失败', validation: v });
  }

  const now = new Date().toISOString();
  // ON CONFLICT ... DO UPDATE：同一站同一天已有记录时改成新值，而不是插两条
  const stmt = db.prepare('INSERT INTO inflow_daily (station_id,date,inflow,level,output_mw,flow,source,created_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(station_id,date) DO UPDATE SET inflow=excluded.inflow, level=COALESCE(excluded.level, level), output_mw=COALESCE(excluded.output_mw, output_mw), flow=COALESCE(excluded.flow, flow), source=excluded.source');
  let saved = 0;
  for (const r of v.records) {
    stmt.run(stationId, r.date, r.inflow, extra.level ?? null, extra.output ?? null, extra.flow ?? null, 'manual', now);
    saved++;
  }
  res.json({ ok: true, saved, validation: v });
});

/** GET /api/history/outputs  近 N 天 × 96 点出力（历史数据页右上角表格）*/
router.get('/history/outputs', (req, res) => {
  const stationId = Number(req.query.stationId || 1);
  const days = Number(req.query.days || 7);
  const rows = db.prepare('SELECT DISTINCT date FROM outputs_96 WHERE station_id=? ORDER BY date DESC LIMIT ?').all(stationId, days);
  const dates = rows.map((r) => r.date).sort();
  const result = dates.map((date) => {
    const slots = db.prepare('SELECT slot,power_mw FROM outputs_96 WHERE station_id=? AND date=? ORDER BY slot').all(stationId, date);
    return { date, powers: slots.map((s) => s.power_mw) };
  });
  res.json({ ok: true, days: result });
});

/** GET /api/history/daily  近 N 天电站日数据（历史数据页右下/左下）*/
router.get('/history/daily', (req, res) => {
  const stationId = Number(req.query.stationId || 1);
  const days = Number(req.query.days || 7);
  const rows = db.prepare('SELECT date,inflow,level,output_mw,flow FROM inflow_daily WHERE station_id=? ORDER BY date DESC LIMIT ?').all(stationId, days);
  const sorted = rows.sort((a, b) => (a.date < b.date ? -1 : 1));
  res.json({
    ok: true,
    days: sorted.map((r) => ({
      date: r.date,
      inflow: r.inflow,
      level: r.level,
      output: r.output_mw,
      flow: r.flow
    }))
  });
});

/** GET /api/models  已登记的模型文件清单 */
router.get('/models', (req, res) => {
  const rows = db.prepare('SELECT id,name,filename,kind,created_at FROM model_files ORDER BY id').all();
  res.json({ ok: true, models: rows });
});

/** POST /api/models  登记一个新模型文件（对应图 5-16 的"选择模型文件 + 加载模型"）*/
router.post('/models', (req, res) => {
  const name = String(req.body?.name || '入库径流模型');
  const filename = String(req.body?.filename || 'model');
  const kind = String(req.body?.kind || 'xgboost');
  const now = new Date().toISOString();
  const info = db.prepare('INSERT INTO model_files (user_id,name,filename,kind,created_at) VALUES (?,?,?,?,?)')
    .run(req.user?.id ?? null, name, filename, kind, now);
  res.json({ ok: true, model: { id: Number(info.lastInsertRowid), name, filename, kind, created_at: now } });
});

export default router;

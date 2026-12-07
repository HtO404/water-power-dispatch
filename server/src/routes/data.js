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
import { parseModelFile } from '../services/modeling.js';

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

/**
 * GET /api/models  已加载的模型文件清单
 * runnable 表示这条记录有没有真正的文件内容：v1.0 只记名字的老记录为 false。
 */
router.get('/models', (req, res) => {
  const rows = db.prepare('SELECT * FROM model_files ORDER BY id').all();
  res.json({
    ok: true,
    models: rows.map((r) => ({
      id: r.id,
      name: r.name,
      filename: r.filename,
      kind: r.kind,
      format: r.format,
      sha256: r.sha256,
      sizeBytes: r.size_bytes,
      meta: r.model_meta ? safeJson(r.model_meta) : null,
      loadedAt: r.loaded_at,
      createdAt: r.created_at,
      runnable: !!r.spec
    }))
  });
});

/** JSON.parse 的安全版本：库里的内容被人手工改坏了也不能让接口 500 */
function safeJson(s) {
  try {
    return JSON.parse(s);
  } catch (e) {
    return null;
  }
}

/**
 * POST /api/models  加载一个模型文件（图 5-16 的"选择模型文件 + 加载模型"）
 *
 * 请求体：
 *   { name?, filename: 'xgb.json', content: '<base64 或纯文本>', encoding?: 'base64'|'utf8' }
 *
 * 与 v1.0 的区别：以前只登记名字，现在还解析文件并保存内容，
 * 所以加载完就能在「径流预报服务」的下拉框里选到它并真的参与计算。
 * 解析失败一律 400，并把具体原因放在 error 里（前端直接显示）。
 */
router.post('/models', (req, res) => {
  const filename = String(req.body?.filename || '').trim();
  if (!filename) return res.status(400).json({ ok: false, error: '没有收到文件名' });

  const rawContent = req.body?.content;
  if (typeof rawContent !== 'string' || !rawContent) {
    return res.status(400).json({ ok: false, error: '没有收到模型文件内容，请重新选择文件' });
  }

  const encoding = String(req.body?.encoding || 'base64');
  let buf;
  if (encoding === 'base64') {
    buf = Buffer.from(rawContent, 'base64');
  } else {
    buf = Buffer.from(rawContent, 'utf8');
  }
  if (!buf.length) return res.status(400).json({ ok: false, error: '文件内容为空，请确认选对了文件' });

  const parsed = parseModelFile(buf, filename);
  if (!parsed.ok) return res.status(400).json({ ok: false, error: parsed.error });

  const name = String(req.body?.name || '').trim() || filename.replace(/\.json$/i, '');
  const now = new Date().toISOString();
  const info = db.prepare(
    'INSERT INTO model_files (user_id,name,filename,kind,format,spec,sha256,size_bytes,model_meta,loaded_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)'
  ).run(req.user?.id ?? null, name, filename, parsed.meta.kind, parsed.format, JSON.stringify(parsed.spec), parsed.sha256, buf.length, JSON.stringify(parsed.meta), now, now);

  res.json({
    ok: true,
    model: {
      id: Number(info.lastInsertRowid),
      name,
      filename,
      kind: parsed.meta.kind,
      format: parsed.format,
      sha256: parsed.sha256,
      sizeBytes: buf.length,
      meta: parsed.meta,
      loadedAt: now,
      runnable: true
    }
  });
});

/** DELETE /api/models/:id  删掉一个加载过的模型（下拉框里同步消失）*/
router.delete('/models/:id', (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT id FROM model_files WHERE id=?').get(id);
  if (!row) return res.status(404).json({ ok: false, error: '模型不存在' });
  db.prepare('DELETE FROM model_files WHERE id=?').run(id);
  res.json({ ok: true, deleted: id });
});

/* ======================= 电站管理 ======================= */

/** 某站已有多少业务数据（删除前检查用）*/
function stationDataCount(stationId) {
  const one = (sql) => db.prepare(sql).get(stationId).c;
  return {
    inflow: one('SELECT COUNT(*) c FROM inflow_daily WHERE station_id=?'),
    outputs: one('SELECT COUNT(*) c FROM outputs_96 WHERE station_id=?'),
    forecasts: one('SELECT COUNT(*) c FROM forecasts WHERE station_id=?'),
    dispatches: one('SELECT COUNT(*) c FROM dispatches WHERE station_id=?')
  };
}

/** 按电站参数重新生成三类曲线（新增电站时必须做，否则调度找不到 Z-V 曲线）*/
function regenerateCurves(st) {
  const upsert = db.prepare(
    'INSERT INTO curves (station_id,kind,payload,unit) VALUES (?,?,?,?) ON CONFLICT(station_id,kind) DO UPDATE SET payload=excluded.payload, unit=excluded.unit'
  );
  upsert.run(st.id, 'zv', JSON.stringify(zvCurve(st)), 'm');
  upsert.run(st.id, 'nhq', JSON.stringify(nhqCurve(st)), 'm');
  upsert.run(st.id, 'zq', JSON.stringify(zqCurve(st)), 'm');
}

/**
 * 校验电站表单。新增和修改共用同一份规则，避免两处口径不一致。
 * @param {object} body 前端提交的表单
 * @param {number} [selfId] 修改时传自己的 id，用于排除"上下游指向自己"
 * @returns {{ok:true, data:object}|{ok:false, error:string}}
 */
function validateStation(body, selfId) {
  const b = body || {};
  const str = (k) => String(b[k] === undefined || b[k] === null ? '' : b[k]).trim();
  const num = (k) => Number(b[k]);
  const orNull = (k) => (b[k] === undefined || b[k] === null || b[k] === '' ? null : Number(b[k]));
  const errors = [];

  const code = str('code').toUpperCase();
  const name = str('name');
  const capacityMw = num('capacityMw');
  const normalLevel = num('normalLevel');
  const deadLevel = num('deadLevel');
  const ratedHead = num('ratedHead');
  const efficiency = b.efficiency === undefined || b.efficiency === '' ? 0.85 : num('efficiency');
  const installedUnits = b.installedUnits === undefined || b.installedUnits === '' ? 2 : num('installedUnits');
  const travelTimeMin = orNull('travelTimeMin');
  const upStation = str('upStation') || null;
  const downStation = str('downStation') || null;

  if (!code) errors.push('电站编码不能为空');
  else if (!/^[A-Z0-9_-]{2,16}$/.test(code)) errors.push('电站编码只能由 2~16 位字母/数字/下划线组成');
  if (!name) errors.push('电站名称不能为空');
  else if (name.length > 32) errors.push('电站名称不超过 32 个字');
  if (!Number.isFinite(capacityMw) || capacityMw <= 0) errors.push('装机容量必须大于 0');
  if (!Number.isFinite(normalLevel)) errors.push('正常蓄水位必须是数字');
  if (!Number.isFinite(deadLevel)) errors.push('死水位必须是数字');
  if (Number.isFinite(normalLevel) && Number.isFinite(deadLevel) && deadLevel >= normalLevel) {
    errors.push('死水位必须低于正常蓄水位');
  }
  if (!Number.isFinite(ratedHead) || ratedHead <= 0) errors.push('额定水头必须大于 0');
  if (!Number.isFinite(efficiency) || efficiency <= 0.3 || efficiency > 1) errors.push('综合效率应在 0.3~1 之间');
  if (!Number.isFinite(installedUnits) || installedUnits < 1) errors.push('机组台数至少 1 台');
  if (travelTimeMin !== null && (!Number.isFinite(travelTimeMin) || travelTimeMin < 0)) errors.push('流量传播时间不能为负');

  // 梯级关系：填了就必须是已有电站，且不能指向自己
  for (const [label, val] of [['上游电站', upStation], ['下游电站', downStation]]) {
    if (!val) continue;
    const hit = db.prepare('SELECT id FROM stations WHERE name=? OR UPPER(code)=?').get(val, String(val).toUpperCase());
    if (!hit) errors.push(label + '「' + val + '」不存在，请先新增该电站');
    else if (selfId && hit.id === selfId) errors.push(label + '不能指向当前电站自己');
  }
  if (upStation && downStation && upStation === downStation) errors.push('上游和下游不能是同一座电站');

  if (errors.length) return { ok: false, error: errors.join('；') };
  return {
    ok: true,
    data: {
      code, name, capacityMw, normalLevel, deadLevel, ratedHead, efficiency, installedUnits,
      travelTimeMin, upStation, downStation,
      checkLevel: orNull('checkLevel'),
      designFloodLevel: orNull('designFloodLevel'),
      floodLevel: orNull('floodLevel'),
      floodLimitLevel: orNull('floodLimitLevel')
    }
  };
}

const STATION_COLUMNS = 'code,name,capacity_mw,normal_level,dead_level,up_station,down_station,travel_time_min,check_level,design_flood_level,flood_level,flood_limit_level,installed_units,rated_head,efficiency';

/**
 * POST /api/stations  新增电站
 * 新增时会自动按公式生成 Z-V / N-H-Q / Z-Q 三条曲线，
 * 所以建完就能在参数曲线页看到图、在调度页直接算。
 */
router.post('/stations', (req, res) => {
  const v = validateStation(req.body);
  if (!v.ok) return res.status(400).json({ ok: false, error: v.error });
  const d = v.data;

  if (db.prepare('SELECT 1 x FROM stations WHERE UPPER(code)=?').get(d.code)) {
    return res.status(409).json({ ok: false, error: '电站编码 ' + d.code + ' 已被占用' });
  }
  if (db.prepare('SELECT 1 x FROM stations WHERE name=?').get(d.name)) {
    return res.status(409).json({ ok: false, error: '电站名称「' + d.name + '」已存在' });
  }

  const order = db.prepare('SELECT COALESCE(MAX(sort_order),0) m FROM stations').get().m + 1;
  const info = db.prepare('INSERT INTO stations (' + STATION_COLUMNS + ',sort_order) VALUES (' + '?,'.repeat(15) + '?)')
    .run(d.code, d.name, d.capacityMw, d.normalLevel, d.deadLevel, d.upStation, d.downStation, d.travelTimeMin,
      d.checkLevel, d.designFloodLevel, d.floodLevel, d.floodLimitLevel, d.installedUnits, d.ratedHead, d.efficiency, order);

  const row = db.prepare('SELECT * FROM stations WHERE id=?').get(Number(info.lastInsertRowid));
  regenerateCurves(row);
  res.json({ ok: true, station: stationOut(row) });
});

/** PUT /api/stations/:id  修改电站（改名字会同步更新上下游引用）*/
router.put('/stations/:id', (req, res) => {
  const id = Number(req.params.id);
  const old = db.prepare('SELECT * FROM stations WHERE id=?').get(id);
  if (!old) return res.status(404).json({ ok: false, error: '电站不存在' });

  const v = validateStation(req.body, id);
  if (!v.ok) return res.status(400).json({ ok: false, error: v.error });
  const d = v.data;

  const dupCode = db.prepare('SELECT id FROM stations WHERE UPPER(code)=? AND id<>?').get(d.code, id);
  if (dupCode) return res.status(409).json({ ok: false, error: '电站编码 ' + d.code + ' 已被占用' });
  const dupName = db.prepare('SELECT id FROM stations WHERE name=? AND id<>?').get(d.name, id);
  if (dupName) return res.status(409).json({ ok: false, error: '电站名称「' + d.name + '」已存在' });

  db.prepare('UPDATE stations SET ' + STATION_COLUMNS.split(',').map((c) => c + '=?').join(',') + ' WHERE id=?')
    .run(d.code, d.name, d.capacityMw, d.normalLevel, d.deadLevel, d.upStation, d.downStation, d.travelTimeMin,
      d.checkLevel, d.designFloodLevel, d.floodLevel, d.floodLimitLevel, d.installedUnits, d.ratedHead, d.efficiency, id);

  // 改名后，别处写的"上游/下游=旧名字"要跟着改，否则梯级关系会断
  if (old.name !== d.name) {
    db.prepare('UPDATE stations SET up_station=? WHERE up_station=?').run(d.name, old.name);
    db.prepare('UPDATE stations SET down_station=? WHERE down_station=?').run(d.name, old.name);
  }

  const row = db.prepare('SELECT * FROM stations WHERE id=?').get(id);
  regenerateCurves(row);
  res.json({ ok: true, station: stationOut(row) });
});

/**
 * DELETE /api/stations/:id  删除电站
 * 有业务数据时拒绝删除（避免误删掉上传的径流和跑过的方案）；
 * 必须至少保留一座电站，否则整个系统就没东西可看了。
 */
router.delete('/stations/:id', (req, res) => {
  const id = Number(req.params.id);
  const row = db.prepare('SELECT * FROM stations WHERE id=?').get(id);
  if (!row) return res.status(404).json({ ok: false, error: '电站不存在' });

  const total = db.prepare('SELECT COUNT(*) c FROM stations').get().c;
  if (total <= 1) return res.status(400).json({ ok: false, error: '至少要保留一座电站' });

  const cnt = stationDataCount(id);
  const used = cnt.inflow + cnt.outputs + cnt.forecasts + cnt.dispatches;
  if (used > 0) {
    return res.status(409).json({
      ok: false,
      error: '该电站还有 ' + used + ' 条业务数据（径流 ' + cnt.inflow + ' / 出力 ' + cnt.outputs + ' / 预测 ' + cnt.forecasts + ' / 方案 ' + cnt.dispatches + '），请先清理后再删除',
      counts: cnt
    });
  }

  db.prepare('DELETE FROM curves WHERE station_id=?').run(id);
  db.prepare('DELETE FROM stations WHERE id=?').run(id);
  // 其他站原来指向它的上下游关系置空
  db.prepare('UPDATE stations SET up_station=NULL WHERE up_station=?').run(row.name);
  db.prepare('UPDATE stations SET down_station=NULL WHERE down_station=?').run(row.name);
  res.json({ ok: true, deleted: id });
});

export default router;

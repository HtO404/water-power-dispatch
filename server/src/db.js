/**
 * ============================================================================
 * 文件：server/src/db.js
 * 作用：数据层的全部内容——建表、种子数据、三类曲线的数学公式、日期小工具。
 *
 * 用的数据库是 Node 24 自带的 node:sqlite（不用装任何东西，也不用编译）。
 * 数据只有一个文件：server/data/app.db，删掉它下次启动会自动重建。
 *
 * 新人理解顺序：
 *   1）先看下面一长串 CREATE TABLE，搞清有哪些表、字段什么意思
 *   2）再看三个曲线函数（zvCurve / nhqCurve / zqCurve），那是电站的"长相"
 *   3）最后看 seed()，那是第一次启动时写的演示数据
 * ============================================================================
 */
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from './auth.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = (() => {
  try {
    return path.dirname(fileURLToPath(import.meta.url));
  } catch (e) {
    return process.cwd();
  }
})();
// 数据目录可通过 WPD_DATA_DIR 覆盖：自动化测试用它把库指到 tmp/，跑完即删，
// 不影响开发环境正在使用的 server/data/app.db
// 默认运行库放在项目根的 data/ 下（与源码目录分开），可用 WPD_DATA_DIR 覆盖
const dataDir = process.env.WPD_DATA_DIR || path.resolve(here, '..', '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });
// ONNX 等二进制模型文件放在数据目录的 models/ 下；数据库 model_files.artifact_path 只存文件名。
// 这样安装目录（Program Files / asar）只读也没关系，用户数据跟着 WPD_DATA_DIR 走。
export const MODELS_DIR = path.join(dataDir, 'models');
const dbFile = process.env.WPD_DB_FILE || 'app.db';
const dbPath = path.join(dataDir, dbFile);
// 仓库里随带一份"干净的演示库"（只含 admin 与演示数据），
// 首次启动且本地还没有运行库时，先复制它，省得 clone 下来是空的。
const seedPath = path.join(dataDir, 'seed', dbFile);
if (!fs.existsSync(dbPath) && fs.existsSync(seedPath)) {
  fs.copyFileSync(seedPath, dbPath);
  console.log('[WPD] 首次启动：已从 data/seed/app.db 导入预置演示数据');
}

/** 数据库连接（单文件 SQLite）*/
export const db = new DatabaseSync(dbPath);

// ---------------------------------------------------------------------------
// 建表
// 所有建表语句都写成 IF NOT EXISTS：已存在就跳过，所以重复启动不会报错。
// ---------------------------------------------------------------------------
db.exec([
  'PRAGMA journal_mode = WAL;',
  // 账号表：密码只存盐 + scrypt 散列，绝不存明文
  'CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, salt TEXT NOT NULL, password_hash TEXT NOT NULL, display_name TEXT, role TEXT NOT NULL DEFAULT \'operator\', created_at TEXT NOT NULL);',
  // 电站表：一座水电站的全部静态参数
  'CREATE TABLE IF NOT EXISTS stations (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL, capacity_mw REAL NOT NULL, normal_level REAL NOT NULL, dead_level REAL NOT NULL, up_station TEXT, down_station TEXT, travel_time_min REAL, check_level REAL, design_flood_level REAL, flood_level REAL, flood_limit_level REAL, installed_units INTEGER DEFAULT 2, rated_head REAL, efficiency REAL DEFAULT 0.85, sort_order INTEGER DEFAULT 0);',
  // 参数曲线表：每座电站三类曲线（zv 水位库容 / nhq 机组特性 / zq 下游流量），点集按 JSON 存
  'CREATE TABLE IF NOT EXISTS curves (id INTEGER PRIMARY KEY AUTOINCREMENT, station_id INTEGER NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL, unit TEXT, UNIQUE(station_id, kind));',
  // 日入库径流与实测数据：UNIQUE(station_id,date) 就是"上传重复检测"的底层依据
  'CREATE TABLE IF NOT EXISTS inflow_daily (id INTEGER PRIMARY KEY AUTOINCREMENT, station_id INTEGER NOT NULL, date TEXT NOT NULL, inflow REAL, level REAL, output_mw REAL, flow REAL, source TEXT DEFAULT \'manual\', created_at TEXT NOT NULL, UNIQUE(station_id, date));',
  // 96 点出力：一天切成 96 个 15 分钟，slot 取值 0~95
  'CREATE TABLE IF NOT EXISTS outputs_96 (id INTEGER PRIMARY KEY AUTOINCREMENT, station_id INTEGER NOT NULL, date TEXT NOT NULL, slot INTEGER NOT NULL, power_mw REAL NOT NULL, UNIQUE(station_id, date, slot));',
  // 预测结果：同一模型同一天只留一条，重算就覆盖
  'CREATE TABLE IF NOT EXISTS forecasts (id INTEGER PRIMARY KEY AUTOINCREMENT, station_id INTEGER NOT NULL, date TEXT NOT NULL, actual REAL, predicted REAL, model TEXT, created_at TEXT NOT NULL, UNIQUE(station_id, date, model));',
  // 调度方案存档：result 存整份 JSON（96 点出力/水位/流量/指标/日志），刷新页面能恢复
  'CREATE TABLE IF NOT EXISTS dispatches (id INTEGER PRIMARY KEY AUTOINCREMENT, station_id INTEGER NOT NULL, created_at TEXT NOT NULL, params TEXT NOT NULL, result TEXT NOT NULL, total_energy REAL, water_balance REAL);',
  // 模型文件：v1.0 只记了文件名，v1.1 起同时存下文件内容（spec），预报页才能真正跑它
  'CREATE TABLE IF NOT EXISTS model_files (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, name TEXT NOT NULL, filename TEXT, kind TEXT, format TEXT, spec TEXT, sha256 TEXT, size_bytes INTEGER, model_meta TEXT, loaded_at TEXT, created_at TEXT NOT NULL);',
  // 求解日志：前端"调度方案代码调试"面板读的就是这张表
  'CREATE TABLE IF NOT EXISTS debug_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, dispatch_id INTEGER, ts TEXT NOT NULL, level TEXT NOT NULL, message TEXT NOT NULL);'
].join('\n'));

/**
 * 老库补列：v1.0 的数据库里 model_files 只有 id/name/filename/kind/created_at。
 * ALTER TABLE ADD COLUMN 只加空列，不动已有行，所以老实例升级后：
 *   - 之前登记过的模型仍能列出来（只是没有文件内容，不能参与计算）
 *   - 再加载的新模型会带完整内容，可以正常预测
 * 不需要删库重建，也不会丢任何数据。
 */
function ensureColumns(table, columns) {
  const have = new Set(db.prepare('PRAGMA table_info(' + table + ')').all().map((c) => c.name));
  for (const col of Object.keys(columns)) {
    if (have.has(col)) continue;
    db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + col + ' ' + columns[col]);
    console.log('[WPD] 数据库迁移：' + table + '.' + col + ' 已补齐');
  }
}

ensureColumns('model_files', {
  format: 'TEXT',
  spec: 'TEXT',
  sha256: 'TEXT',
  size_bytes: 'INTEGER',
  model_meta: 'TEXT',
  loaded_at: 'TEXT',
  // v1.2：ONNX 二进制存到 MODELS_DIR/<sha256>.onnx，这里只记文件名（旧的 JSON 模型为空）
  artifact_path: 'TEXT'
});

// ---------------------------------------------------------------------------
// 日期小工具
// ---------------------------------------------------------------------------
const pad = (n) => String(n).padStart(2, '0');

/** 取今天，格式 YYYY-MM-DD */
export const todayStr = (d = new Date()) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());

/** 给定日期往后推 n 天，返回 YYYY-MM-DD（用 UTC 计算避免时区漂移）*/
export const addDays = (iso, n) => {
  const p = iso.split('-').map(Number);
  const dt = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.getUTCFullYear() + '-' + pad(dt.getUTCMonth() + 1) + '-' + pad(dt.getUTCDate());
};

// ---------------------------------------------------------------------------
// 三类参数曲线
// 本质都是"用几个控制点 + 线性插值"画出一条物理上讲得通的曲线。
// ---------------------------------------------------------------------------

/**
 * 水位—库容曲线（Z-V）。
 * 物理含义：水位越高，水库能装的水越多，而且越往上截面越宽，所以曲线是上凸的。
 * 单位：水位 m，库容 10^6 m³。
 */
export function zvCurve(station) {
  const z0 = station.dead_level;
  const z1 = station.normal_level;
  const k = z1 - z0;
  // 控制点：从死水位以下 8m（库容 0）一路到正常蓄水位以上 1.4m
  const raw = [
    [z0 - 8, 0], [z0 - 6, 6], [z0 - 4, 21], [z0 - 2, 46],
    [z0 - 0.9, 72], [z0 - 0.2, 88], [z0, 95], [z0 + k * 0.5, 100],
    [z1, 108], [z1 + 0.8, 118], [z1 + 1.4, 122]
  ];
  const pts = raw.map(([z, v]) => [Number(z.toFixed(2)), Number(v.toFixed(1))]);
  return { xName: 'Z(m)', yName: 'V(10^6m3)', title: 'Z-V曲线', points: pts };
}

/**
 * 机组流量特性曲线（N-H-Q），三维曲面。
 * 物理含义：同样放水量，水头越高发电越多；同样水头，放水越多发电越多。
 * 这里用一个幂函数近似：P = (Q/4300)^0.62 × (H/25) × 装机 × 0.53
 * 返回的是 [水头 h, 流量 Q, 出力 P] 的点阵，前端画成三维曲面。
 */
export function nhqCurve(station) {
  const rows = [];
  for (let h = 10; h <= 25; h += 1) {
    for (let q = 50; q <= 4300; q += 170) {
      const p = Math.pow(q / 4300, 0.62) * (h / 25) * station.capacity_mw * 0.53;
      rows.push([h, q, Number(p.toFixed(3))]);
    }
  }
  return { xName: 'h(m)', yName: 'Q(m3/s)', zName: 'P(MW)', title: 'N-H-Q曲线', points: rows };
}

/**
 * 下游水位—下泄流量曲线（Z-Q）。
 * 物理含义：往下游放的水越多，下游水位越高，而且是三次方增长（河道断面特性）。
 * Q = 2700 × ((Z − Z0)/7)^3.05
 */
export function zqCurve(station) {
  const z0 = station.dead_level - 1;
  const pts = [];
  for (let i = 0; i <= 26; i++) {
    const z = z0 + (7 * i) / 26;
    const t = (z - z0) / 7;
    const q = 2700 * Math.pow(Math.max(t, 0), 3.05);
    pts.push([Number(z.toFixed(2)), Number(q.toFixed(1))]);
  }
  return { xName: 'Z(m)', yName: 'Q(m3/s)', title: 'Z-Q曲线', points: pts };
}

// ---------------------------------------------------------------------------
// 种子数据：第一次启动（库是空的）时自动写入演示数据
// 数据刻意与方案文档里的截图对齐，方便直接对照验收
// ---------------------------------------------------------------------------
function seed() {
  const now = new Date().toISOString();

  // ① 两座梯级电站
  const stmt = db.prepare('INSERT INTO stations (code,name,capacity_mw,normal_level,dead_level,up_station,down_station,travel_time_min,check_level,design_flood_level,flood_level,flood_limit_level,installed_units,rated_head,efficiency,sort_order) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  stmt.run('WLT', '五里亭', 42, 36.5, 36, '开谭', '外雄', 30, 40.2, 39.1, 38.4, 37.6, 2, 22, 0.86, 1);
  stmt.run('WX', '外雄', 48, 28, 27.5, '五里亭', '/', 20, 31.4, 30.6, 30.0, 29.3, 2, 18, 0.85, 2);

  // ② 每座电站生成三类曲线并入库
  const stations = db.prepare('SELECT * FROM stations ORDER BY sort_order').all();
  for (const st of stations) {
    db.prepare('INSERT INTO curves (station_id,kind,payload,unit) VALUES (?,?,?,?)').run(st.id, 'zv', JSON.stringify(zvCurve(st)), 'm');
    db.prepare('INSERT INTO curves (station_id,kind,payload,unit) VALUES (?,?,?,?)').run(st.id, 'nhq', JSON.stringify(nhqCurve(st)), 'm');
    db.prepare('INSERT INTO curves (station_id,kind,payload,unit) VALUES (?,?,?,?)').run(st.id, 'zq', JSON.stringify(zqCurve(st)), 'm');
  }

  // ③ 31 天径流：日期与图 5-25 一致
  const inflowStart = '2016-01-28';
  const measured = [78.1, 67.3, 64.1, 65.7, 76.2, 84.7, 94.1, 84.2, 72.8, 74.6, 75.6, 75.3, 71.6, 66.4, 61.2, 60.1, 64.6, 67.6, 55.4, 48.9, 43.1, 60.2, 68.4, 74.9, 73.2, 70.4, 66.9, 62.8, 70.1, 78.5, 82.3];
  const predicted = [69.1978, 87.746, 65.2856, 69.4568, 71.5127, 85.1526, 90.6972, 98.7646, 80.7688, 77.3201, 81.9344, 81.3165, 80.9238, 76.0688, 69.5011, 65.9763, 67.0323, 71.4433, 72.5251, 55.7231, 56.2474, 61.8821, 70.4402, 76.1135, 74.8021, 72.5563, 68.4471, 64.8829, 71.9032, 80.1244, 83.9011];
  const st0 = stations[0].id;
  const insInflow = db.prepare('INSERT INTO inflow_daily (station_id,date,inflow,level,output_mw,flow,source,created_at) VALUES (?,?,?,?,?,?,?,?)');
  const insFc = db.prepare('INSERT INTO forecasts (station_id,date,actual,predicted,model,created_at) VALUES (?,?,?,?,?,?)');
  for (let i = 0; i < measured.length; i++) {
    const d = addDays(inflowStart, i);
    insInflow.run(st0, d, measured[i], Number((36.2 + Math.sin(i / 3) * 0.12).toFixed(3)), Number((28 + Math.cos(i / 4) * 5).toFixed(3)), Number((measured[i] * 0.92).toFixed(3)), 'seed', now);
    insFc.run(st0, d, measured[i], predicted[i], 'xgboost_model', now);
  }

  // ④ 7 天 × 96 点出力：日期与图 5-26 一致
  const histStart = '2023-01-09';
  const insOut = db.prepare('INSERT INTO outputs_96 (station_id,date,slot,power_mw) VALUES (?,?,?,?)');
  for (let d = 0; d < 7; d++) {
    const date = addDays(histStart, d);
    for (const st of stations) {
      for (let s = 0; s < 96; s++) {
        const hour = s / 4;
        // 用正弦波模拟"白天高、夜里低"的出力形状
        const peak = Math.pow(Math.sin(((hour - 6) / 24) * Math.PI * 2), 2);
        const load = st.id === st0 ? 47.33 : 51.2;
        const value = Math.max(0, load * (0.35 + 0.65 * peak) * (0.92 + 0.08 * Math.cos(s / 5 + d)));
        insOut.run(st.id, date, s, Number(value.toFixed(4)));
      }
      // 当天的合计出力写成日数据一行
      const total = db.prepare('SELECT SUM(power_mw) v FROM outputs_96 WHERE station_id=? AND date=?').get(st.id, date).v;
      insInflow.run(st.id, date, Number((72 + 6 * Math.sin(d)).toFixed(3)), 36.4, Number(Number(total || 0).toFixed(2)), Number((26 + 4 * Math.cos(d / 2)).toFixed(3)), 'seed', now);
    }
  }

  // ⑤ 两个模型文件登记
  db.prepare('INSERT INTO model_files (user_id,name,filename,kind,created_at) VALUES (?,?,?,?,?)').run(null, '入库径流-xgboost', 'xgboost_model', 'xgboost', now);
  db.prepare('INSERT INTO model_files (user_id,name,filename,kind,created_at) VALUES (?,?,?,?,?)').run(null, '入库径流-lstm', 'lstm_model.h5', 'lstm', now);
}

// 只有一座电站都没有时才灌种子数据，避免每次启动重复插入
if (!db.prepare('SELECT COUNT(*) c FROM stations').get().c) seed();

/**
 * 保证系统至少有一个能登录的账号。
 *
 * 为什么要单独做：seed() 只负责业务数据（电站、曲线、径流），不负责账号。
 * 数据库一旦被重置（删 app.db、换机器、重装），users 表就是空的，
 * 此时谁都登录不了，界面上只会提示"用户名或密码错误"，很难看出是数据问题。
 * 这里做成幂等：表里有用户就什么都不做。
 */
function ensureDefaultAdmin() {
  const count = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (count > 0) return;
  const { salt, hash } = hashPassword('admin123');
  db.prepare('INSERT INTO users (username,salt,password_hash,display_name,role,created_at) VALUES (?,?,?,?,?,?)')
    .run('admin', salt, hash, '管理员', 'admin', new Date().toISOString());
  console.log('[WPD] users 表为空，已自动创建默认账号 admin / admin123');
}

ensureDefaultAdmin();

/**
 * 取某座电站的三类曲线控制点（供调度算法换算水位用）。
 * @param {number} stationId 电站 id
 * @param {string} kind 'zv' | 'nhq' | 'zq'
 * @returns {number[][]} 曲线点集
 */
export function curvePoints(stationId, kind) {
  const row = db.prepare('SELECT payload FROM curves WHERE station_id=? AND kind=?').get(stationId, kind);
  return row ? JSON.parse(row.payload).points : [];
}

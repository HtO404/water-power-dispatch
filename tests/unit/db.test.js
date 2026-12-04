/**
 * 单元测试：server/src/db.js
 * 覆盖：日期工具、三类曲线公式、种子数据、曲线取点
 * 测试库指到 tests/tmp 下，跑完删除，不污染开发库
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmpDir = path.resolve(here, '..', 'tmp', 'db-unit');
fs.rmSync(tmpDir, { recursive: true, force: true });
process.env.WPD_DATA_DIR = tmpDir;

const db = await import('../../server/src/db.js');

describe('db 日期工具', () => {
  it('addDays 正常跨日', () => {
    assert.equal(db.addDays('2026-12-01', 1), '2026-12-02');
    assert.equal(db.addDays('2026-12-01', 0), '2026-12-01');
    assert.equal(db.addDays('2026-12-01', -1), '2026-11-30');
  });

  it('addDays 跨月、跨年、闰年都正确', () => {
    assert.equal(db.addDays('2026-01-31', 1), '2026-02-01');
    assert.equal(db.addDays('2025-12-31', 1), '2026-01-01');
    assert.equal(db.addDays('2028-02-28', 1), '2028-02-29');
    assert.equal(db.addDays('2026-02-28', 1), '2026-03-01');
  });

  it('todayStr 返回 YYYY-MM-DD', () => {
    assert.match(db.todayStr(), /^\d{4}-\d{2}-\d{2}$/);
    assert.match(db.todayStr(new Date(2026, 0, 5)), /^2026-01-05$/);
  });
});

describe('db Z-V 曲线（水位—库容）', () => {
  const station = { dead_level: 36, normal_level: 36.5 };
  const c = db.zvCurve(station);

  it('返回 11 个控制点、坐标轴名与标题齐全', () => {
    assert.equal(c.points.length, 11);
    assert.equal(c.xName, 'Z(m)');
    assert.equal(c.yName, 'V(10^6m3)');
    assert.ok(c.title.includes('Z-V'));
  });

  it('水位与库容均严格递增（物理上水越多库容越大）', () => {
    for (let i = 1; i < c.points.length; i++) {
      assert.ok(c.points[i][0] > c.points[i - 1][0], '水位应递增');
      assert.ok(c.points[i][1] > c.points[i - 1][1], '库容应递增');
    }
  });

  it('死水位以下库容从 0 起算', () => {
    assert.equal(c.points[0][1], 0);
  });
});

describe('db N-H-Q 曲线（机组流量特性）', () => {
  const station = { capacity_mw: 42 };
  const c = db.nhqCurve(station);

  it('生成 16 档水头 × 26 档流量的曲面点阵', () => {
    assert.equal(c.points.length, 416);
    assert.equal(c.zName, 'P(MW)');
  });

  it('水头越高出力越大；流量越大出力越大', () => {
    const at = (h, q) => c.points.find((p) => p[0] === h && p[1] === q)[2];
    assert.ok(at(25, 4300) > at(10, 4300), '同流量下高水头出力更大');
    assert.ok(at(25, 4300) > at(25, 50), '同水头下大流量出力更大');
  });

  it('出力不超过装机的 53%（本模型的标定系数）', () => {
    const max = Math.max(...c.points.map((p) => p[2]));
    assert.ok(max <= 42 * 0.53 + 1e-6, 'max=' + max);
  });
});

describe('db Z-Q 曲线（下游水位—下泄流量）', () => {
  const c = db.zqCurve({ dead_level: 36 });

  it('返回 27 个点，水位与流量均递增', () => {
    assert.equal(c.points.length, 27);
    for (let i = 1; i < c.points.length; i++) {
      assert.ok(c.points[i][0] > c.points[i - 1][0]);
      assert.ok(c.points[i][1] >= c.points[i - 1][1]);
    }
  });
});

describe('db 种子数据与取点', () => {
  it('首次启动自动写入两座电站', () => {
    const rows = db.db.prepare('SELECT * FROM stations ORDER BY sort_order').all();
    assert.equal(rows.length, 2);
    assert.equal(rows[0].name, '五里亭');
    assert.equal(rows[0].capacity_mw, 42);
    assert.equal(rows[1].name, '外雄');
  });

  it('每座电站三类曲线都已入库', () => {
    const rows = db.db.prepare('SELECT station_id, kind FROM curves WHERE station_id=1').all();
    const kinds = rows.map((r) => r.kind).sort();
    assert.deepEqual(kinds, ['nhq', 'zq', 'zv']);
  });

  it('curvePoints 能按类型取出控制点', () => {
    const pts = db.curvePoints(1, 'zv');
    assert.ok(Array.isArray(pts));
    assert.equal(pts.length, 11);
    assert.equal(db.curvePoints(1, 'not-exist').length, 0);
  });

  it('种子径流为 31 天、预测值同为 31 条', () => {
    const n = db.db.prepare('SELECT COUNT(*) c FROM inflow_daily WHERE station_id=1 AND source=\'seed\' AND date < \'2020-01-01\'').get().c;
    assert.equal(n, 31);
    const m = db.db.prepare('SELECT COUNT(*) c FROM forecasts WHERE station_id=1').get().c;
    assert.equal(m, 31);
  });

  it('outputs_96 每个历史日都有 96 个点', () => {
    const rows = db.db.prepare('SELECT date, COUNT(*) c FROM outputs_96 WHERE station_id=1 GROUP BY date').all();
    assert.ok(rows.length >= 7);
    for (const r of rows) assert.equal(r.c, 96, r.date + ' 应为 96 点');
  });
});

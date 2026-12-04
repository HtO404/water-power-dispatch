/**
 * 集成测试（集合测试）：把 Express 应用整体拉起来，用真实 HTTP 请求走完所有接口。
 * 覆盖：认证 → 电站/曲线 → 数据上传（含重复拒绝）→ 预测 → 调度 → 历史 → 模型
 * 使用随机端口 + 独立的临时数据库，不影响开发环境。
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmpDir = path.resolve(here, '..', 'tmp', 'db-integration');
fs.rmSync(tmpDir, { recursive: true, force: true });
process.env.WPD_DATA_DIR = tmpDir;

const { default: app } = await import('../../server/src/index.js');

let server;
let base;
let token;
const SUFFIX = String(Date.now()).slice(-6);

/** 统一的请求封装：自动带令牌、返回 { status, body } */
async function call(method, p, payload, withToken = true) {
  const headers = { 'Content-Type': 'application/json' };
  if (withToken && token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(base + p, {
    method,
    headers,
    body: payload === undefined ? undefined : JSON.stringify(payload)
  });
  let body = null;
  try { body = await res.json(); } catch (e) { body = null; }
  return { status: res.status, body };
}

before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port + '/api';
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

describe('集成 · 健康检查', () => {
  it('GET /health 返回 ok 与服务名', async () => {
    const r = await call('GET', '/health');
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.ok(r.body.service.includes('小水电'));
  });
});

describe('集成 · 认证', () => {
  it('注册新账号返回令牌', async () => {
    const r = await call('POST', '/auth/register', { username: 'stu' + SUFFIX, password: 'pass1234' }, false);
    assert.equal(r.status, 200);
    assert.ok(r.body.token);
    token = r.body.token;
  });

  it('重复注册同名账号返回 409', async () => {
    const r = await call('POST', '/auth/register', { username: 'stu' + SUFFIX, password: 'pass1234' }, false);
    assert.equal(r.status, 409);
    assert.equal(r.body.ok, false);
  });

  it('用户名过短返回 400', async () => {
    const r = await call('POST', '/auth/register', { username: 'a', password: 'pass1234' }, false);
    assert.equal(r.status, 400);
  });

  it('正确密码登录成功，并带回模型清单', async () => {
    const r = await call('POST', '/auth/login', { username: 'stu' + SUFFIX, password: 'pass1234' }, false);
    assert.equal(r.status, 200);
    assert.ok(r.body.token);
    assert.ok(Array.isArray(r.body.models));
    token = r.body.token;
  });

  it('错误密码登录返回 401', async () => {
    const r = await call('POST', '/auth/login', { username: 'stu' + SUFFIX, password: 'wrong' }, false);
    assert.equal(r.status, 401);
  });

  it('无令牌访问业务接口返回 401', async () => {
    const r = await call('GET', '/stations', undefined, false);
    assert.equal(r.status, 401);
  });

  it('GET /me 返回当前用户', async () => {
    const r = await call('GET', '/auth/me');
    assert.equal(r.status, 200);
    assert.equal(r.body.user.username, 'stu' + SUFFIX);
  });
});

describe('集成 · 电站与曲线', () => {
  it('GET /stations 返回两座梯级电站', async () => {
    const r = await call('GET', '/stations');
    assert.equal(r.status, 200);
    assert.equal(r.body.stations.length, 2);
    assert.equal(r.body.stations[0].name, '五里亭');
    assert.equal(r.body.stations[0].capacityMw, 42);
  });

  it('GET /stations/:id 返回单站；不存在返回 404', async () => {
    const ok = await call('GET', '/stations/1');
    assert.equal(ok.status, 200);
    assert.equal(ok.body.station.code, 'WLT');
    const miss = await call('GET', '/stations/999');
    assert.equal(miss.status, 404);
  });

  it('GET /curves 返回三类曲线', async () => {
    const r = await call('GET', '/curves?stationId=1');
    assert.equal(r.status, 200);
    assert.ok(r.body.curves.zv.points.length > 5);
    assert.ok(r.body.curves.nhq.points.length > 100);
    assert.ok(r.body.curves.zq.points.length > 5);
  });
});

describe('集成 · 数据上传与重复校验', () => {
  const NEW_DATE = '2027-03-15';

  it('POST /inflow/validate 能识别批内重复', async () => {
    const r = await call('POST', '/inflow/validate', {
      stationId: 1,
      records: [{ date: NEW_DATE, inflow: 70 }, { date: NEW_DATE, inflow: 71 }]
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.validation.ok, false);
    assert.deepEqual(r.body.validation.duplicates, [NEW_DATE]);
  });

  it('POST /inflow/save 正常入库', async () => {
    const r = await call('POST', '/inflow/save', {
      stationId: 1,
      records: [{ date: NEW_DATE, inflow: 75.5 }],
      extra: { level: 36.2, output: 28, flow: 70 }
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.saved, 1);
  });

  it('同一天再次上传被拒绝（库内重复 → 409）', async () => {
    const r = await call('POST', '/inflow/save', {
      stationId: 1,
      records: [{ date: NEW_DATE, inflow: 80 }],
      extra: {}
    });
    assert.equal(r.status, 409);
    assert.ok(r.body.validation.dbDuplicates.includes(NEW_DATE));
  });

  it('非法日期返回 409 并在 invalid 中说明原因', async () => {
    const r = await call('POST', '/inflow/save', {
      stationId: 1,
      records: [{ date: 'not-a-date', inflow: 10 }],
      extra: {}
    });
    assert.equal(r.status, 409);
    assert.ok(r.body.validation.invalid.length >= 1);
  });
});

describe('集成 · 径流预报', () => {
  it('GET /forecast/models 返回四个模型', async () => {
    const r = await call('GET', '/forecast/models');
    assert.equal(r.status, 200);
    assert.equal(r.body.models.length, 4);
  });

  it('POST /forecast/run 返回序列、指标与外推值', async () => {
    const r = await call('POST', '/forecast/run', { stationId: 1, model: 'xgboost_model', horizon: 2 });
    assert.equal(r.status, 200);
    assert.ok(r.body.series.length >= 31);
    assert.ok(r.body.metrics.accuracy > 0);
    assert.equal(r.body.future.length, 2);
  });

  it('GET /forecast 能读回已存的预测序列', async () => {
    const r = await call('GET', '/forecast?stationId=1&model=xgboost_model');
    assert.equal(r.status, 200);
    assert.ok(r.body.series.length >= 31);
    assert.ok(r.body.series[0].predicted !== null);
  });
});

describe('集成 · 智能联合调度', () => {
  let dispatchId;

  it('POST /dispatch/run 生成方案并落库', async () => {
    const r = await call('POST', '/dispatch/run', { stationId: 1, params: { particles: 10, iterations: 20 } });
    assert.equal(r.status, 200);
    assert.ok(r.body.dispatchId > 0);
    assert.equal(r.body.result.plan96.length, 96);
    assert.ok(r.body.result.summary.totalEnergy > 0);
    // 水位硬约束
    assert.ok(r.body.result.summary.minLevel >= 36 - 1e-9);
    assert.ok(r.body.result.summary.maxLevel <= 36.5 + 1e-9);
    dispatchId = r.body.dispatchId;
  });

  it('GET /dispatch/latest 能恢复上一次方案（刷新不丢现场）', async () => {
    const r = await call('GET', '/dispatch/latest?stationId=1');
    assert.equal(r.status, 200);
    assert.equal(r.body.dispatch.id, dispatchId);
    assert.equal(r.body.dispatch.result.plan96.length, 96);
  });

  it('GET /dispatch/:id/logs 返回求解日志', async () => {
    const r = await call('GET', '/dispatch/' + dispatchId + '/logs');
    assert.equal(r.status, 200);
    assert.ok(r.body.logs.length >= 10);
    assert.ok(r.body.logs[0].message.includes('算法初始化'));
  });

  it('GET /dispatch/list 返回方案列表', async () => {
    const r = await call('GET', '/dispatch/list?stationId=1');
    assert.equal(r.status, 200);
    assert.ok(r.body.list.length >= 1);
  });

  it('对不存在的电站调度返回 404', async () => {
    const r = await call('POST', '/dispatch/run', { stationId: 999, params: {} });
    assert.equal(r.status, 404);
  });
});

describe('集成 · 历史数据', () => {
  it('GET /history/outputs 每天 96 点', async () => {
    const r = await call('GET', '/history/outputs?stationId=1&days=7');
    assert.equal(r.status, 200);
    assert.ok(r.body.days.length >= 1);
    for (const d of r.body.days) assert.equal(d.powers.length, 96);
  });

  it('GET /history/daily 返回按日期升序的日数据', async () => {
    const r = await call('GET', '/history/daily?stationId=1&days=7');
    assert.equal(r.status, 200);
    assert.ok(r.body.days.length >= 1);
    const dates = r.body.days.map((d) => d.date);
    assert.deepEqual(dates, dates.slice().sort());
  });
});

describe('集成 · 模型文件', () => {
  it('GET /models 返回已有模型', async () => {
    const r = await call('GET', '/models');
    assert.equal(r.status, 200);
    assert.ok(r.body.models.length >= 2);
  });

  it('POST /models 能登记新模型并带上用户', async () => {
    const r = await call('POST', '/models', { name: '集成测试模型', filename: 'it_model.h5', kind: 'lstm' });
    assert.equal(r.status, 200);
    assert.equal(r.body.model.filename, 'it_model.h5');
    const list = await call('GET', '/models');
    assert.ok(list.body.models.some((m) => m.filename === 'it_model.h5'));
  });
});

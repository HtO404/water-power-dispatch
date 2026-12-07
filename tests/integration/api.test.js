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
    // 日志第一条可能是梯级传导的提示（五里亭配置的上游「开谭」不在系统内），
    // 所以这里判断"有算法初始化这一行"而不是"第一行就是它"
    assert.ok(r.body.logs.some((l) => l.message.includes('算法初始化')));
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
  const modelPath = path.resolve(here, '..', '..', 'samples', 'models', 'inflow-xgboost.json');
  const expectPath = path.resolve(here, '..', '..', 'samples', 'models', 'inflow-xgboost.expected.json');
  let loadedModelId = null;

  it('GET /models 返回已有模型', async () => {
    const r = await call('GET', '/models');
    assert.equal(r.status, 200);
    assert.ok(r.body.models.length >= 2);
  });

  it('POST /models 会真正解析文件内容（不再是只记文件名）', async () => {
    const content = fs.readFileSync(modelPath).toString('base64');
    const r = await call('POST', '/models', { filename: 'inflow-xgboost.json', content, encoding: 'base64' });
    assert.equal(r.status, 200);
    assert.equal(r.body.model.format, 'xgboost-json');
    assert.equal(r.body.model.sha256.length, 64);
    assert.ok(r.body.model.meta.trees > 0);
    loadedModelId = r.body.model.id;

    const list = await call('GET', '/models');
    const hit = list.body.models.find((m) => m.id === loadedModelId);
    assert.ok(hit, '新模型应该出现在列表里');
    assert.equal(hit.runnable, true);
  });

  it('不传文件内容返回 400 并说明原因', async () => {
    const r = await call('POST', '/models', { filename: 'empty.json' });
    assert.equal(r.status, 400);
    assert.ok(r.body.error.includes('没有收到模型文件内容'));
  });

  it('不是 JSON 的文件返回 400 并说明原因', async () => {
    const content = Buffer.from('这不是模型文件', 'utf8').toString('base64');
    const r = await call('POST', '/models', { filename: 'bad.json', content, encoding: 'base64' });
    assert.equal(r.status, 400);
    assert.ok(r.body.error.includes('JSON'));
  });

  it('结构不完整的 XGBoost 文件返回 400 并指出缺哪个字段', async () => {
    const broken = JSON.stringify({ version: [1, 7, 0], learner: { learner_model_param: { num_feature: '3' }, gradient_booster: { name: 'gbtree' } } });
    const r = await call('POST', '/models', { filename: 'broken.json', content: Buffer.from(broken).toString('base64'), encoding: 'base64' });
    assert.equal(r.status, 400);
    assert.ok(r.body.error.includes('gradient_booster'));
  });

  it('加载后的模型会出现在预报模型下拉框里', async () => {
    const r = await call('GET', '/forecast/models');
    assert.equal(r.status, 200);
    const custom = r.body.models.find((m) => m.key === 'file:' + loadedModelId);
    assert.ok(custom, '下拉框应包含 file:<id> 形式的新模型');
    assert.equal(custom.source, 'file');
  });

  it('用加载的模型预测，结果与模型单独运行一致（误差 < 1e-4）', async () => {
    const exp = JSON.parse(fs.readFileSync(expectPath, 'utf8'));
    const r = await call('POST', '/forecast/run', {
      stationId: 1,
      model: 'file:' + loadedModelId,
      actual: exp.input,
      dates: exp.input.map((v, i) => '2026-01-' + String((i % 28) + 1).padStart(2, '0') + '-' + i),
      horizon: 0
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.format, 'xgboost-json');
    assert.equal(r.body.series.length, exp.input.length);

    let maxDiff = 0;
    for (let i = 0; i < exp.predicted.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(r.body.series[i].predicted - exp.predicted[i]));
    }
    assert.ok(maxDiff < 1e-4, '与 Python/XGBoost 单独运行的最大偏差应小于 1e-4，实际 ' + maxDiff);
  });

  it('未知模型不再静默回退，而是 400 说明可选值', async () => {
    const r = await call('POST', '/forecast/run', { stationId: 1, model: 'not_exists_model' });
    assert.equal(r.status, 400);
    assert.ok(r.body.error.includes('未知模型'));
  });

  it('不存在的 file: 模型返回 400', async () => {
    const r = await call('POST', '/forecast/run', { stationId: 1, model: 'file:99999' });
    assert.equal(r.status, 400);
    assert.ok(r.body.error.includes('不存在'));
  });
});

describe('集成 · 电站管理', () => {
  let newId = null;

  it('POST /stations 新增第三座电站并自动生成三条曲线', async () => {
    const r = await call('POST', '/stations', {
      code: 'ITST',
      name: '集成测试站',
      capacityMw: 20,
      normalLevel: 50,
      deadLevel: 47,
      ratedHead: 15,
      efficiency: 0.86,
      installedUnits: 2,
      upStation: '外雄',
      travelTimeMin: 25
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.station.name, '集成测试站');
    newId = r.body.station.id;

    const curves = await call('GET', '/curves?stationId=' + newId);
    assert.equal(curves.status, 200);
    assert.ok(curves.body.curves.zv.points.length > 0, '应自动生成 Z-V 曲线');
    assert.ok(curves.body.curves.nhq.points.length > 0, '应自动生成 N-H-Q 曲线');
    assert.ok(curves.body.curves.zq.points.length > 0, '应自动生成 Z-Q 曲线');

    const list = await call('GET', '/stations');
    assert.ok(list.body.stations.some((s) => s.id === newId));
  });

  it('新增后可以给新电站传数据、跑预测、跑调度', async () => {
    const up = await call('POST', '/inflow/save', {
      stationId: newId,
      records: [{ date: '2026-03-01', inflow: 55 }, { date: '2026-03-02', inflow: 61 }]
    });
    assert.equal(up.status, 200);

    const fc = await call('POST', '/forecast/run', { stationId: newId, model: 'xgboost_model', horizon: 1 });
    assert.equal(fc.status, 200);
    assert.ok(fc.body.series.length >= 2);

    const dp = await call('POST', '/dispatch/run', { stationId: newId, params: { particles: 8, iterations: 10 } });
    assert.equal(dp.status, 200);
    assert.equal(dp.body.result.plan96.length, 96);
    assert.equal(dp.body.result.stationId, newId);
  });

  it('梯级联合调度会读取上下游关系与传播时间', async () => {
    // 集成测试站的上游是外雄；外雄刚跑过调度，应该有下泄过程
    const r = await call('POST', '/dispatch/run', { stationId: newId, params: { particles: 8, iterations: 10 } });
    assert.equal(r.status, 200);
    const logs = r.body.result.logs.map((l) => l.message).join('\n');
    assert.ok(logs.includes('[梯级]'), '日志里应出现梯级传导说明');
  });

  it('编码或名称重复返回 409', async () => {
    const a = await call('POST', '/stations', { code: 'WLT', name: '重名测试A', capacityMw: 10, normalLevel: 40, deadLevel: 38, ratedHead: 12 });
    assert.equal(a.status, 409);
    const b = await call('POST', '/stations', { code: 'NEWONE', name: '外雄', capacityMw: 10, normalLevel: 40, deadLevel: 38, ratedHead: 12 });
    assert.equal(b.status, 409);
  });

  it('死水位不低于正常蓄水位时返回 400', async () => {
    const r = await call('POST', '/stations', { code: 'BADLVL', name: '水位非法站', capacityMw: 10, normalLevel: 40, deadLevel: 41, ratedHead: 12 });
    assert.equal(r.status, 400);
    assert.ok(r.body.error.includes('死水位'));
  });

  it('上下游指向不存在的电站返回 400', async () => {
    const r = await call('POST', '/stations', { code: 'BADUP', name: '上游非法站', capacityMw: 10, normalLevel: 40, deadLevel: 38, ratedHead: 12, upStation: '不存在的站' });
    assert.equal(r.status, 400);
    assert.ok(r.body.error.includes('不存在'));
  });

  it('PUT /stations/:id 能改参数并同步上下游引用', async () => {
    const r = await call('PUT', '/stations/' + newId, {
      code: 'ITST',
      name: '集成测试站改名',
      capacityMw: 22,
      normalLevel: 50,
      deadLevel: 47,
      ratedHead: 15,
      upStation: '外雄',
      travelTimeMin: 30
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.station.name, '集成测试站改名');
    assert.equal(r.body.station.travelTimeMin, 30);
  });

  it('有业务数据的电站不允许删除', async () => {
    const r = await call('DELETE', '/stations/' + newId);
    assert.equal(r.status, 409);
    assert.ok(r.body.error.includes('业务数据'));
  });
});

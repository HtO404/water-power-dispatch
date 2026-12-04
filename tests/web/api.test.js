/**
 * 单元测试：web/src/api.js
 * 覆盖：本地存储读写、请求封装（带头/401/异常）、所有接口的 URL 与方法
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { getToken, setSession, clearSession, getUser, api } from '../../web/src/api.js';

describe('api 本地会话存储', () => {
  beforeEach(() => localStorage.clear());

  it('setSession 写入后 getToken / getUser 能读回', () => {
    setSession('tk-123', { username: 'admin', id: 1 });
    expect(getToken()).toBe('tk-123');
    expect(getUser().username).toBe('admin');
  });

  it('clearSession 清空令牌与用户', () => {
    setSession('tk-123', { username: 'admin' });
    clearSession();
    expect(getToken()).toBe('');
    expect(getUser()).toEqual({});
  });

  it('localStorage 里是脏数据时 getUser 返回空对象而不是抛异常', () => {
    localStorage.setItem('wpd_user', 'not-json{{');
    expect(getUser()).toEqual({});
  });
});

describe('api 请求封装', () => {
  beforeEach(() => {
    localStorage.clear();
    globalThis.fetch = vi.fn();
  });

  it('自动带 Bearer 令牌与 JSON 头', async () => {
    setSession('tk-abc', { username: 'admin' });
    fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true, stations: [] }) });

    await api.stations();

    const [url, opts] = fetch.mock.calls[0];
    expect(url).toBe('/api/stations');
    expect(opts.headers.Authorization).toBe('Bearer tk-abc');
    expect(opts.headers['Content-Type']).toBe('application/json');
  });

  it('没有令牌时不带 Authorization 头', async () => {
    fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });
    await api.stations();
    expect(fetch.mock.calls[0][1].headers.Authorization).toBeUndefined();
  });

  it('401 时清空会话并跳登录页', async () => {
    setSession('tk-expired', { username: 'admin' });
    fetch.mockResolvedValue({ ok: false, status: 401, json: async () => ({ ok: false, error: '未登录' }) });

    await expect(api.stations()).rejects.toThrow('未登录');
    expect(getToken()).toBe('');
    expect(location.hash).toBe('#/login');
  });

  it('非 2xx 抛出带 message 的异常，并把后端明细挂在 err.data 上', async () => {
    fetch.mockResolvedValue({
      ok: false, status: 409,
      json: async () => ({ ok: false, error: '上传失败', validation: { duplicateDates: ['2026-12-01'] } })
    });
    try {
      await api.saveInflow({ records: [] });
      throw new Error('应当抛错');
    } catch (e) {
      expect(e.message).toBe('上传失败');
      expect(e.status).toBe(409);
      expect(e.data.validation.duplicateDates).toEqual(['2026-12-01']);
    }
  });

  it('响应体不是 JSON 时给出兜底错误文案', async () => {
    fetch.mockResolvedValue({ ok: false, status: 500, json: async () => { throw new Error('bad json'); } });
    await expect(api.stations()).rejects.toThrow(/请求失败|响应解析失败/);
  });
});

describe('api 接口 URL 与方法', () => {
  beforeEach(() => {
    localStorage.clear();
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });
  });

  const cases = [
    ['login', () => api.login('u', 'p'), '/api/auth/login', 'POST'],
    ['register', () => api.register('u', 'p'), '/api/auth/register', 'POST'],
    ['me', () => api.me(), '/api/auth/me', undefined],
    ['station', () => api.station(2), '/api/stations/2', undefined],
    ['curves', () => api.curves(3), '/api/curves?stationId=3', undefined],
    ['inflow', () => api.inflow(1, 31), '/api/inflow?stationId=1&limit=31', undefined],
    ['forecastModels', () => api.forecastModels(), '/api/forecast/models', undefined],
    ['forecastRun', () => api.forecastRun({ stationId: 1 }), '/api/forecast/run', 'POST'],
    ['dispatchRun', () => api.dispatchRun({ stationId: 1 }), '/api/dispatch/run', 'POST'],
    ['dispatchLatest', () => api.dispatchLatest(1), '/api/dispatch/latest?stationId=1', undefined],
    ['dispatchLogs', () => api.dispatchLogs(5), '/api/dispatch/5/logs', undefined],
    ['historyOutputs', () => api.historyOutputs(1, 7), '/api/history/outputs?stationId=1&days=7', undefined],
    ['historyDaily', () => api.historyDaily(2, 7), '/api/history/daily?stationId=2&days=7', undefined],
    ['models', () => api.models(), '/api/models', undefined],
    ['addModel', () => api.addModel({ name: 'm' }), '/api/models', 'POST']
  ];

  for (const [name, fn, url, method] of cases) {
    it(name + ' 请求地址与方��正确', async () => {
      await fn();
      const [actualUrl, opts] = fetch.mock.calls[fetch.mock.calls.length - 1];
      expect(actualUrl).toBe(url);
      expect(opts.method || 'GET').toBe(method || 'GET');
    });
  }

  it('POST 请求把参数序列化进 body', async () => {
    await api.login('admin', 'admin123');
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body).toEqual({ username: 'admin', password: 'admin123' });
  });

  it('validateInflow 会把 stationId 一起带上', async () => {
    await api.validateInflow([{ date: '2026-12-01', inflow: 1 }], 2);
    const body = JSON.parse(fetch.mock.calls[0][1].body);
    expect(body.stationId).toBe(2);
    expect(body.records).toHaveLength(1);
  });
});

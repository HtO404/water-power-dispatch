/**
 * ============================================================================
 * 文件：web/src/api.js
 * 作用：把所有"敲后端门"的请求集中到一个文件。
 *
 * 好处：页面里不用重复写 fetch、不用记每个接口的 URL，
 *       改接口地址也只改这一个文件。
 *
 * 令牌怎么流转：
 *   登录成功 → setSession(token, user) → 存进 localStorage
 *   每次请求 → request() 自动从 localStorage 取出来塞进 Authorization 头
 *   过期/失效 → 后端返回 401 → request() 清掉令牌并跳登录页
 * ============================================================================
 */
const BASE = '/api';

/** 取本地存的令牌 */
export function getToken() {
  return localStorage.getItem('wpd_token') || '';
}

/** 登录成功后保存令牌和用户信息 */
export function setSession(token, user) {
  localStorage.setItem('wpd_token', token);
  localStorage.setItem('wpd_user', JSON.stringify(user || {}));
}

/** 退出登录 / 令牌失效时清空 */
export function clearSession() {
  localStorage.removeItem('wpd_token');
  localStorage.removeItem('wpd_user');
}

/** 取本地存的用户信息（顶栏显示"用户：xxx"用）*/
export function getUser() {
  try {
    return JSON.parse(localStorage.getItem('wpd_user') || '{}');
  } catch (e) {
    return {};
  }
}

/**
 * 统一的请求函数。
 * @param {string} path 形如 '/stations' 或 '/curves?stationId=1'
 * @param {object} options fetch 的第二个参数（method、body 等）
 * @returns {Promise<object>} 后端返回的 JSON
 * @throws {Error} 网络错、非 2xx、返回体不是 JSON 都会抛错，页面用 try/catch 接
 */
async function request(path, options = {}) {
  const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
  const token = getToken();
  if (token) headers.Authorization = 'Bearer ' + token;

  const res = await fetch(BASE + path, Object.assign({}, options, { headers }));

  let data = null;
  try {
    data = await res.json();
  } catch (e) {
    data = { ok: false, error: '响应解析失败' };
  }

  // 401 表示令牌没了或过期：直接踢回登录页
  if (res.status === 401) {
    clearSession();
    if (!location.hash.includes('/login')) location.hash = '#/login';
  }
  if (!res.ok) {
    const err = new Error(data.error || '请求失败(' + res.status + ')');
    err.status = res.status;
    err.data = data; // 409 时页面需要读 err.data.validation 里的重复日期
    throw err;
  }
  return data;
}

/**
 * 所有接口的清单。命名规则：动作 + 资源，和 docs/接口文档.md 一一对应。
 * 注意 POST 请求要把参数 JSON.stringify 成字符串塞进 body。
 */
export const api = {
  // 认证
  login: (username, password) => request('/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  register: (username, password) => request('/auth/register', { method: 'POST', body: JSON.stringify({ username, password }) }),
  me: () => request('/auth/me'),

  // 电站与曲线
  stations: () => request('/stations'),
  station: (id) => request('/stations/' + id),
  curves: (stationId) => request('/curves?stationId=' + stationId),
  createStation: (payload) => request('/stations', { method: 'POST', body: JSON.stringify(payload) }),
  updateStation: (id, payload) => request('/stations/' + id, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteStation: (id) => request('/stations/' + id, { method: 'DELETE' }),

  // 径流数据
  inflow: (stationId, limit = 31) => request('/inflow?stationId=' + stationId + '&limit=' + limit),
  validateInflow: (records, stationId = 1) => request('/inflow/validate', { method: 'POST', body: JSON.stringify({ records, stationId }) }),
  saveInflow: (payload) => request('/inflow/save', { method: 'POST', body: JSON.stringify(payload) }),

  // 预测
  forecastGet: (stationId, model) => request('/forecast?stationId=' + stationId + '&model=' + encodeURIComponent(model)),
  forecastRun: (payload) => request('/forecast/run', { method: 'POST', body: JSON.stringify(payload) }),
  forecastModels: () => request('/forecast/models'),

  // 调度
  dispatchRun: (payload) => request('/dispatch/run', { method: 'POST', body: JSON.stringify(payload) }),
  dispatchLatest: (stationId) => request('/dispatch/latest?stationId=' + stationId),
  dispatchList: (stationId) => request('/dispatch/list?stationId=' + stationId),
  dispatchLogs: (id) => request('/dispatch/' + id + '/logs'),

  // 历史数据
  historyOutputs: (stationId, days = 7) => request('/history/outputs?stationId=' + stationId + '&days=' + days),
  historyDaily: (stationId, days = 7) => request('/history/daily?stationId=' + stationId + '&days=' + days),

  // 模型文件（addModel 现在要把文件内容一起带上去，后端会真正解析）
  models: () => request('/models'),
  addModel: (payload) => request('/models', { method: 'POST', body: JSON.stringify(payload) }),
  deleteModel: (id) => request('/models/' + id, { method: 'DELETE' })
};

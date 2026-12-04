/**
 * ============================================================================
 * 文件：server/src/auth.js
 * 作用：账号安全相关的三个能力——密码怎么存、登录令牌怎么发、接口怎么验令牌。
 *
 * 三个关键概念（面试也常问）：
 *   1）为什么密码不能明文存？
 *      数据库一旦泄露，明文密码等于把用户所有账号送出去。
 *   2）scrypt 是什么？
 *      一种专门用来算密码散列的慢函数：故意算得慢，让暴力破解成本极高。
 *      加盐（salt）是为了同样的密码算出不同的散列，防彩虹表。
 *   3）JWT 令牌是怎么做到「服务端不存也能验」的？
 *      令牌 = 头.载荷.签名。签名 = HMAC(头.载荷, 密钥)。
 *      服务端只要用同一个密钥重算一次签名，对得上就说明内容没被改过。
 *      所以服务端不需要存 session，天然适合多实例部署。
 * ============================================================================
 */
import crypto from 'node:crypto';

// 生产环境务必用环境变量覆盖这个密钥；这里给默认值是为了本地开箱即用
const SECRET = process.env.WPD_SECRET || 'wpd-local-dev-secret-2026';
// 令牌有效期：12 小时（超时要重新登录）
const TTL_MS = 12 * 60 * 60 * 1000;

/**
 * 把明文密码变成「盐 + 散列」。
 * @param {string} password 明文密码
 * @param {string} [salt] 已有盐（校验时传入），不传就随机生成
 * @returns {{salt: string, hash: string}}
 */
export function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  return { salt: s, hash: crypto.scryptSync(password, s, 32).toString('hex') };
}

/**
 * 校验密码是否正确。
 * 用 timingSafeEqual 而不是 === ，是为了防止「时序攻击」
 * （=== 会提前短路，攻击者能根据耗时猜出前几位对不对）。
 */
export function verifyPassword(password, salt, hash) {
  const h = crypto.scryptSync(password, salt, 32).toString('hex');
  const a = Buffer.from(h, 'hex');
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** 把对象转成 base64url（JWT 标准要求的编码方式，比 base64 更适合放 URL）*/
const b64 = (v) => Buffer.from(v).toString('base64url');

/**
 * 签发令牌：{ ...用户信息, exp: 过期时间戳 } 签名后返回。
 * @param {object} payload 用户信息（id / username / role）
 */
export function signToken(payload) {
  const body = Object.assign({}, payload, { exp: Date.now() + TTL_MS });
  const head = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const data = b64(JSON.stringify(body));
  const sig = crypto.createHmac('sha256', SECRET).update(head + '.' + data).digest('base64url');
  return head + '.' + data + '.' + sig;
}

/**
 * 校验令牌：签名对不上、格式不对、过期了，一律返回 null。
 * @returns {object|null} 校验通过返回载荷，否则 null
 */
export function verifyToken(token) {
  if (!token) return null;
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  const expect = crypto.createHmac('sha256', SECRET).update(parts[0] + '.' + parts[1]).digest('base64url');
  if (parts[2].length !== expect.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(parts[2]), Buffer.from(expect))) return null;
  try {
    const body = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!body.exp || body.exp < Date.now()) return null;
    return body;
  } catch (e) {
    return null;
  }
}

/**
 * Express 中间件：挂在需要登录的路由前面。
 * 通过 → 把用户信息挂到 req.user，继续往后走；
 * 不通过 → 直接 401 结束，后面的处理函数根本不会执行。
 */
export function authRequired(req, res, next) {
  const raw = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const user = verifyToken(raw);
  if (!user) return res.status(401).json({ ok: false, error: '未登录或登录已过期' });
  req.user = user;
  next();
}

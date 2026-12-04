/**
 * ============================================================================
 * 文件：server/src/routes/auth.js
 * 作用：账号相关的三个接口——注册、登录、查当前用户。
 *
 * 这三个接口挂在 /api/auth 下，**不需要令牌**：
 * 登录时用户还没有令牌，如果也要求令牌就会死循环。
 * ============================================================================
 */
import { Router } from 'express';
import { db } from '../db.js';
import { hashPassword, verifyPassword, signToken, authRequired } from '../auth.js';

const router = Router();

/**
 * POST /api/auth/register  注册
 * 请求：{ username, password }
 * 规则：用户名至少 2 个字符、密码至少 4 个字符、不能重名
 */
router.post('/register', (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');

  if (username.length < 2) return res.status(400).json({ ok: false, error: '用户名至少 2 个字符' });
  if (password.length < 4) return res.status(400).json({ ok: false, error: '密码至少 4 个字符' });

  const exists = db.prepare('SELECT id FROM users WHERE username=?').get(username);
  if (exists) return res.status(409).json({ ok: false, error: '该用户名已注册' });

  const { salt, hash } = hashPassword(password);
  const info = db.prepare('INSERT INTO users (username,salt,password_hash,display_name,role,created_at) VALUES (?,?,?,?,?,?)')
    .run(username, salt, hash, username, 'operator', new Date().toISOString());

  const user = { id: Number(info.lastInsertRowid), username, role: 'operator' };
  // 注册完直接发令牌，省一次登录
  res.json({ ok: true, token: signToken(user), user });
});

/**
 * POST /api/auth/login  登录
 * 请求：{ username, password }
 * 响应：{ token, user, models }
 *
 * 注意响应里多带了一个 models：
 * 这一步对应方案文档里的「用户通过凭证登录后，系统自动加载用户专属预测模型」。
 */
router.post('/login', (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');

  const row = db.prepare('SELECT * FROM users WHERE username=?').get(username);
  // 用户名不存在和密码错误返回同一句话，避免被人用来枚举有哪些账号
  if (!row || !verifyPassword(password, row.salt, row.password_hash)) {
    return res.status(401).json({ ok: false, error: '用户名或密码错误' });
  }

  const user = { id: row.id, username: row.username, role: row.role };
  // 公共模型（user_id 为空）和这个用户自己的模型都返回
  const models = db.prepare('SELECT id,name,filename,kind FROM model_files WHERE user_id IS NULL OR user_id=?').all(row.id);
  res.json({ ok: true, token: signToken(user), user, models });
});

/** GET /api/auth/me  查当前登录用户（前端刷新时用来确认令牌是否还有效）*/
router.get('/me', authRequired, (req, res) => {
  const row = db.prepare('SELECT id,username,display_name,role,created_at FROM users WHERE id=?').get(req.user.id);
  res.json({ ok: true, user: row });
});

export default router;

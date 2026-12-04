/**
 * 单元测试：server/src/auth.js
 * 覆盖：密码散列与校验、令牌签发与校验、登录守卫中间件
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  hashPassword, verifyPassword, signToken, verifyToken, authRequired
} from '../../server/src/auth.js';

describe('auth.hashPassword 密码散列', () => {
  it('返回 32 字节散列（64 位十六进制）和 16 字节盐', () => {
    const { salt, hash } = hashPassword('admin123');
    assert.equal(salt.length, 32);
    assert.equal(hash.length, 64);
    assert.match(hash, /^[0-9a-f]+$/);
  });

  it('同一密码配不同盐，散列必然不同（防彩虹表）', () => {
    const a = hashPassword('admin123');
    const b = hashPassword('admin123');
    assert.notEqual(a.salt, b.salt);
    assert.notEqual(a.hash, b.hash);
  });

  it('同一密码配同一盐，散列可复现', () => {
    const a = hashPassword('admin123');
    const b = hashPassword('admin123', a.salt);
    assert.equal(a.hash, b.hash);
  });
});

describe('auth.verifyPassword 密码校验', () => {
  it('正确密码返回 true', () => {
    const { salt, hash } = hashPassword('admin123');
    assert.equal(verifyPassword('admin123', salt, hash), true);
  });

  it('错误密码返回 false', () => {
    const { salt, hash } = hashPassword('admin123');
    assert.equal(verifyPassword('admin124', salt, hash), false);
  });

  it('散列被篡改时返回 false 而不是抛异常', () => {
    const { salt } = hashPassword('admin123');
    assert.equal(verifyPassword('admin123', salt, 'deadbeef'), false);
  });
});

describe('auth.signToken / verifyToken 令牌', () => {
  it('签发的令牌可以原样解出载荷', () => {
    const token = signToken({ id: 1, username: 'admin', role: 'operator' });
    const payload = verifyToken(token);
    assert.equal(payload.id, 1);
    assert.equal(payload.username, 'admin');
    assert.ok(payload.exp > Date.now(), '过期时间应在当前之后');
  });

  it('令牌是三段式结构', () => {
    const token = signToken({ id: 2, username: 'u' });
    assert.equal(token.split('.').length, 3);
  });

  it('篡改载荷会导致签名校验失败', () => {
    const token = signToken({ id: 1, username: 'admin' });
    const parts = token.split('.');
    const forged = Buffer.from(JSON.stringify({ id: 999, username: 'hacker', exp: Date.now() + 1e7 })).toString('base64url');
    assert.equal(verifyToken(parts[0] + '.' + forged + '.' + parts[2]), null);
  });

  it('空值、格式错误、签名长度不符一律返回 null', () => {
    assert.equal(verifyToken(''), null);
    assert.equal(verifyToken(null), null);
    assert.equal(verifyToken('abc'), null);
    assert.equal(verifyToken('a.b.c.d'), null);
    assert.equal(verifyToken('head.payload.sig'), null);
  });
});

describe('auth.authRequired 登录守卫', () => {
  it('没有令牌时返回 401', () => {
    const req = { headers: {} };
    let statusCode = null;
    let body = null;
    const res = {
      status(code) { statusCode = code; return this; },
      json(payload) { body = payload; return this; }
    };
    let called = false;
    authRequired(req, res, () => { called = true; });
    assert.equal(statusCode, 401);
    assert.equal(body.ok, false);
    assert.equal(called, false, '未通过时不应继续往下走');
  });

  it('令牌合法时挂载 req.user 并放行', () => {
    const token = signToken({ id: 7, username: 'ht', role: 'operator' });
    const req = { headers: { authorization: 'Bearer ' + token } };
    const res = {};
    let passed = false;
    authRequired(req, res, () => { passed = true; });
    assert.equal(passed, true);
    assert.equal(req.user.id, 7);
    assert.equal(req.user.username, 'ht');
  });
});

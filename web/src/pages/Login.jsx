/**
 * ============================================================================
 * 文件：web/src/pages/Login.jsx
 * 作用：登录 / 注册页，对应方案文档图 5-12「设计软件登录界面」。
 *
 * 版式说明（为什么这么写）：
 *   左边一张卡片放标题（海浪渐变背景是 CSS 画的，没有用图片），
 *   右边一张卡片放表单，整体居中。
 *
 * 交互：同一个表单，mode 在 'login' 和 'register' 之间切换，
 *       底部链接用来切换「登录 / 注册」模式，标题和主按钮文案会跟着变，
 *       避免出现"点了注册没反应"的误解。
 * ============================================================================
 */
import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, setSession } from '../api.js';

export default function Login() {
  const nav = useNavigate();
  const [mode, setMode] = useState('login');          // 'login' | 'register'
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('admin123');
  const [msg, setMsg] = useState({ text: '', ok: false });
  const [busy, setBusy] = useState(false);

  /**
   * 提交表单：登录或注册。
   * 成功后把令牌存进 localStorage（setSession），再跳首页。
   * 延迟 380ms 是为了让"登录成功"这句提示能被看见，不是技术需要。
   */
  /** 切换登录/注册模式：清空提示；切到注册时清掉默认账号，避免直接撞"已注册" */
  function switchMode(next) {
    setMode(next);
    setMsg({ text: '', ok: false });
    if (next === 'register') {
      setUsername('');
      setPassword('');
    }
  }

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setMsg({ text: '', ok: false });
    try {
      const res = mode === 'login'
        ? await api.login(username, password)
        : await api.register(username, password);
      setSession(res.token, res.user);
      setMsg({ text: mode === 'login' ? '登录成功，正在加载用户专属预测模型...' : '注册成功，正在进入系统...', ok: true });
      setTimeout(() => nav('/'), 380);
    } catch (err) {
      setMsg({ text: err.message, ok: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-bg">
      <div className="login-card">
        {/* 左半：标题卡（渐变背景在 styles.css 的 .login-art 里）*/}
        <div className="login-art">
          <h1>区域小水电发电量预测与<br />优化调度应用软件</h1>
          {/* 校标：放在标题文字下方居中 */}
          <img className="login-logo" src="/school-logo.png" alt="西北农林科技大学" />
        </div>

        {/* 右半：表单卡 */}
        <form className="login-form" onSubmit={submit}>
          <button type="button" className="close-x" onClick={() => setMsg({ text: '', ok: false })}>×</button>

          {/* 当前是登录还是注册，标题一眼能看出来 */}
          <div className="login-mode-title">{mode === 'login' ? '账号登录' : '注册新账号'}</div>

          <div className="field">
            <label htmlFor="wpd-username">用户名：</label>
            <input id="wpd-username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" />
          </div>

          <div className="field">
            <label htmlFor="wpd-password">密码：</label>
            <input id="wpd-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
          </div>

          {/* 错误/成功提示 */}
          <div className={'login-msg' + (msg.ok ? ' ok' : '')}>{msg.text}</div>

          {/* 按钮文案跟着模式走，避免"点了注册没反应"的误解 */}
          <button className="submit" type="submit" disabled={busy}>
            {busy ? '处理中...' : (mode === 'login' ? '登 录' : '注 册')}
          </button>

          <div className="links">
            <button type="button" onClick={() => switchMode(mode === 'login' ? 'register' : 'login')}>
              {mode === 'login' ? '没有账号？点这里注册' : '已有账号？点这里登录'}
            </button>
          </div>

          <div className="tiny muted" style={{ color: '#888' }}>
            默认账号 admin / admin123（首次使用可直接注册新账号）
          </div>
        </form>
      </div>
    </div>
  );
}
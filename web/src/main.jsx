/**
 * ============================================================================
 * 文件：web/src/main.jsx
 * 作用：前端总入口。把 React 挂到 index.html 的 #root 上，并包一层路由。
 *
 * 两个细节：
 *   1）HashRouter：网址是 #/curves 这种形式，刷新不会 404，
 *      因为 # 后面的部分浏览器不会发给服务器。
 *   2）支持通过 #/xxx?tk=<令牌> 注入登录态：
 *      这是给自动化截图和本地演示用的通道，
 *      正常使用还是走登录页（用户名密码）。
 * ============================================================================
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import App from './App.jsx';
import './styles.css';

// 从网址里取 ?tk= 令牌，塞进 localStorage，实现"免登录直接看某页"
// 只在本地演示 / 自动化截图时用，不代表免登录开放接口
try {
  const hash = location.hash || '';
  const qi = hash.indexOf('?');
  if (qi > -1) {
    const sp = new URLSearchParams(hash.slice(qi + 1));
    const tk = sp.get('tk');
    if (tk) {
      localStorage.setItem('wpd_token', tk);
      if (!localStorage.getItem('wpd_user')) localStorage.setItem('wpd_user', JSON.stringify({ username: 'admin' }));
    }
  }
} catch (e) {
  /* 解析失败就忽略，正常走登录 */
}

createRoot(document.getElementById('root')).render(
  <HashRouter>
    <App />
  </HashRouter>
);

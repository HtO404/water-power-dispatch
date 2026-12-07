/**
 * ============================================================================
 * 文件：web/src/components/TopBar.jsx
 * 作用：所有登录后页面的顶栏——左侧软件名、右侧实时日期时间、最右用户与退出。
 *
 * 细节：时间是每秒更新的，用 setInterval 实现；
 * 组件卸载时必须 clearInterval，否则页面切走之后定时器还在跑（内存泄漏）。
 * ============================================================================
 */
import React, { useEffect, useState } from 'react';
import { getUser, clearSession } from '../api.js';

/** 补零：把 9 变成 '09' */
function two(n) {
  return String(n).padStart(2, '0');
}

export default function TopBar() {
  const [now, setNow] = useState(new Date());
  const user = getUser();

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, []);

  const date = now.getFullYear() + '-' + two(now.getMonth() + 1) + '-' + two(now.getDate());
  const time = two(now.getHours()) + ':' + two(now.getMinutes()) + ':' + two(now.getSeconds());

  return (
    <div className="topbar">
      {/* 校标常驻左上角，每个页面都能看到 */}
      <img className="topbar-logo" src="/school-logo.png" alt="西北农林科技大学" />
      <div className="brand">区域小水电发电量预测与优化调度应用软件1.1(调度侧)</div>
      <div className="clock">
        <span>{date}</span>
        <span>{time}</span>
      </div>
      <div className="userbox">
        <span>用户：{user.username || 'admin'}</span>
        <button className="btn ghost small" onClick={() => { clearSession(); location.hash = '#/login'; }}>退出</button>
      </div>
    </div>
  );
}
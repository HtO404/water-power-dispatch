/**
 * ============================================================================
 * 文件：web/src/pages/Layout.jsx
 * 作用：登录后所有页面共用的外框——顶栏 + 一排导航 + 内容区。
 *
 * <Outlet /> 是 React Router 的占位符：
 * 当前网址匹配到 /curves 时，CurvesPage 就会渲染在 <Outlet /> 的位置。
 * ============================================================================
 */
import React from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import TopBar from '../components/TopBar.jsx';

// 导航配置：改这里就能加/减页签
const tabs = [
  { to: '/', label: '首页', end: true },          // end: true 表示必须完全匹配 '/'，否则所有路径都是 active
  { to: '/stations', label: '电站管理' },
  { to: '/curves', label: '电站参数曲线' },
  { to: '/forecast', label: '径流预报服务' },
  { to: '/dispatch', label: '智能联合调度' },
  { to: '/history', label: '历史数据管理' },
  { to: '/upload', label: '数据上传' }
];

export default function Layout() {
  return (
    <div className="app-shell">
      <TopBar />
      <div className="navbar">
        {tabs.map((t) => (
          <NavLink
            key={t.to}
            to={t.to}
            end={t.end}
            className={({ isActive }) => 'nav-item' + (isActive ? ' active' : '')}
          >
            {t.label}
          </NavLink>
        ))}
      </div>
      <div className="page-body">
        <Outlet />
      </div>
    </div>
  );
}

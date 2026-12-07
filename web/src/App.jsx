/**
 * ============================================================================
 * 文件：web/src/App.jsx
 * 作用：前端的"路由表"——哪个网址该显示哪个页面。
 *
 * 结构：
 *   /login      → 登录页（不需要登录）
 *   /           → Layout（顶栏+导航），里面再嵌套五个子页面
 *     /         首页
 *     /curves   电站参数曲线
 *     /forecast 径流预报服务
 *     /dispatch 智能联合调度
 *     /history  历史数据管理
 *     /upload   数据上传
 *   其他任何路径 → 跳回首页
 *
 * Guard 组件是所有"要登录"页面的门卫：localStorage 里没令牌就直接甩到 /login。
 * ============================================================================
 */
import React from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import Login from './pages/Login.jsx';
import Layout from './pages/Layout.jsx';
import Home from './pages/Home.jsx';
import StationManagePage from './pages/StationManagePage.jsx';
import CurvesPage from './pages/CurvesPage.jsx';
import ForecastPage from './pages/ForecastPage.jsx';
import DispatchPage from './pages/DispatchPage.jsx';
import HistoryPage from './pages/HistoryPage.jsx';
import UploadPage from './pages/UploadPage.jsx';
import { getToken } from './api.js';

/** 门卫：没登录就送去登录页（replace 表示不留历史记录，防止按返回键来回跳） */
function Guard({ children }) {
  return getToken() ? children : <Navigate to="/login" replace />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route
        path="/"
        element={
          <Guard>
            <Layout />
          </Guard>
        }
      >
        <Route index element={<Home />} />
        <Route path="stations" element={<StationManagePage />} />
        <Route path="curves" element={<CurvesPage />} />
        <Route path="forecast" element={<ForecastPage />} />
        <Route path="dispatch" element={<DispatchPage />} />
        <Route path="history" element={<HistoryPage />} />
        <Route path="upload" element={<UploadPage />} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

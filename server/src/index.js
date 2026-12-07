/**
 * ============================================================================
 * 文件：server/src/index.js
 * 作用：整个后端的总入口。负责创建 Web 服务、挂载接口、托管前端页面、监听端口。
 *
 * 启动顺序（重要，照着看）：
 *   1. 读环境变量里的端口（没设就用 3001）
 *   2. 开跨域、开 JSON 解析
 *   3. 挂三组接口：
 *        /api/auth/*  → 不需要登录（还没令牌的时候就得能调）
 *        /api/*       → 需要登录（挂 authRequired 中间件）
 *   4. 如果前端已经构建过（web/dist 存在），把静态文件也发出去
 *   5. 监听端口，打印启动信息
 *
 * 新人常问：为什么同一个 /api 前缀挂了两次？
 *   答：Express 按注册顺序匹配。不带 authRequired 的先处理 auth 路由，
 *       剩下的 /api 请求才会走到需要登录的那两个路由上。
 * ============================================================================
 */
import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import authRoutes from './routes/auth.js';
import dataRoutes from './routes/data.js';
import dispatchRoutes from './routes/dispatch.js';
import { authRequired } from './auth.js';

// ESM 里没有 __dirname，这样取当前文件所在目录。
// 打包成 CJS bundle 后 import.meta 不可用，所以加 try/catch 兜底。
const here = (() => {
  try {
    return path.dirname(fileURLToPath(import.meta.url));
  } catch (e) {
    return process.cwd();
  }
})();
const app = express();
const PORT = Number(process.env.PORT || 3001);

// 允许跨域：开发时前端跑 5173、后端跑 3001，不放开浏览器会拦住请求
app.use(cors());
// 解析请求体里的 JSON，不写这行 req.body 永远是 undefined。
// 上限 64MB 是为了「加载模型文件」那条接口：文件先转成 base64 再放进 JSON，
// 体积会涨约 1/3（32MB 的模型 → 约 43MB 请求体），留足余量。
app.use(express.json({ limit: '64mb' }));

/** 健康检查：运维探活用，也方便确认服务到底起没起来 */
app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: '区域小水电发电量预测与优化调度应用软件', time: new Date().toISOString() });
});

// 认证路由（登录、注册不需要令牌）
app.use('/api/auth', authRoutes);
// 业务路由（都要先通过 authRequired 验令牌）
app.use('/api', authRequired, dataRoutes);
app.use('/api', authRequired, dispatchRoutes);

// 生产模式：把打包好的前端当静态文件发出去，前后端同端口，现场只要开一个服务
// 桌面版（Electron）由主进程用 WPD_WEB_DIST 指定前端产物位置
const dist = process.env.WPD_WEB_DIST || path.resolve(here, '..', '..', 'web', 'dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  // 单页应用兜底：刷新 #/curves 这类地址时，服务器上其实没有这个文件，
  // 统一返回 index.html 让前端路由自己处理，否则会 404
  app.get(/^(?!\/api).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')));
}

/** 统一错误处理：任何路由里抛出的异常都会落到这里，避免服务直接崩掉 */
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ ok: false, error: err.message || '服务内部错误' });
});

// 只有"直接运行本文件"时才监听端口；
// 被测试 import 时只导出 app，由测试自己用随机端口启动，避免和开发环境抢 3001。
export default app;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  app.listen(PORT, () => {
    console.log('[WPD] server listening on http://127.0.0.1:' + PORT);
    console.log('[WPD] static dist:', fs.existsSync(dist) ? dist : '(未构建，使用 vite dev)');
  });
}

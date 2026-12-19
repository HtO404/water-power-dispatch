/**
 * Electron 主进程：把「后端服务 + 前端页面」装进一个桌面程序。
 *
 * 启动流程：
 *   1. 数据库目录指到用户 AppData（Program Files 下不可写）
 *   2. 前端产物目录指到 asar 内的 web/dist
 *   3. require 打包好的后端 bundle（express/cors 已内联，不依赖 node_modules）
 *   4. 后端监听随机端口，窗口加载 http://127.0.0.1:<端口>
 *
 * 为什么后端要提前 bundle：
 *   electron-builder 在 workspace 项目里收集不到 node_modules，
 *   用 esbuild 把 server 打成单文件后，安装包里不再需要 node_modules。
 */
const { app, BrowserWindow, Menu, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

// 固定应用名，避免 userData 目录名带中文
app.setName('WPD');

// 自动化端到端测试（Playwright）用：把整个 Electron 用户目录（数据库、localStorage）指到临时目录，
// 既不会碰用户的真实数据，临时目录不同也让单实例锁互不干扰。正常启动不设这个变量，行为不变。
if (process.env.WPD_E2E_USER_DATA) {
  const e2eUserData = path.resolve(process.env.WPD_E2E_USER_DATA);
  fs.mkdirSync(e2eUserData, { recursive: true });
  app.setPath('userData', e2eUserData);
}

// 数据库与运行期文件放用户目录，避免安装到 Program Files 后无写权限
const dataDir = path.join(app.getPath('userData'), 'data');
fs.mkdirSync(dataDir, { recursive: true });
process.env.WPD_DATA_DIR = dataDir;

// 前端产物在 asar 内的位置：app.asar/web/dist
process.env.WPD_WEB_DIST = path.join(__dirname, '..', 'web', 'dist');

// 打包后 onnxruntime-node 放在 resources/onnxruntime-node（见 config/electron-builder.yml 的 extraResources）；
// 开发时没有这个目录，server 里的加载器会退回 node_modules 解析。
const bundledOrt = process.resourcesPath ? path.join(process.resourcesPath, 'onnxruntime-node') : '';
if (!process.env.WPD_ORT_DIR && bundledOrt && fs.existsSync(bundledOrt)) process.env.WPD_ORT_DIR = bundledOrt;

let httpServer = null;
let mainWindow = null;

function startBackend() {
  const bundlePath = path.join(__dirname, '..', 'build', 'server.bundle.cjs');
  if (!fs.existsSync(bundlePath)) {
    throw new Error('缺少后端 bundle：' + bundlePath + '（打包前请先执行 npm run build:bundle）');
  }
  const mod = require(bundlePath);
  const expressApp = mod && (mod.default || mod);
  if (typeof expressApp !== 'function') throw new Error('后端 bundle 没有导出 Express 应用');

  httpServer = expressApp.listen(0, '127.0.0.1');
  return new Promise((resolve, reject) => {
    httpServer.once('listening', () => resolve(httpServer.address().port));
    httpServer.once('error', reject);
  });
}

function createWindow(port) {
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 820,
    minWidth: 1150,
    minHeight: 700,
    title: '区域小水电发电量预测与优化调度系统 V1.2',
    autoHideMenuBar: true,
    backgroundColor: '#1b4b65',
    show: false,
    icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
    webPreferences: { contextIsolation: true, nodeIntegration: false }
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadURL('http://127.0.0.1:' + port);
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });
}

// 单实例：重复双击时聚焦已有窗口
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    try {
      const port = await startBackend();
      createWindow(port);
    } catch (err) {
      dialog.showErrorBox('启动失败', String(err && err.stack ? err.stack : err));
      app.quit();
    }
  });

  app.on('window-all-closed', () => {
    if (httpServer) httpServer.close();
    app.quit();
  });
}

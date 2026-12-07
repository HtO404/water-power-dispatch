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

// 数据库与运行期文件放用户目录，避免安装到 Program Files 后无写权限
const dataDir = path.join(app.getPath('userData'), 'data');
fs.mkdirSync(dataDir, { recursive: true });
process.env.WPD_DATA_DIR = dataDir;

// 前端产物在 asar 内的位置：app.asar/web/dist
process.env.WPD_WEB_DIST = path.join(__dirname, '..', 'web', 'dist');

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
    title: '区域小水电发电量预测与优化调度系统 V1.1',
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

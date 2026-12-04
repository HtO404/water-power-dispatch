/**
 * 生成随仓库分发的预置数据库 data/seed/app.db
 *
 * 为什么需要：
 *   运行库 data/app.db 里会有本地注册的账号、跑过的调度方案，属于个人数据，不入库。
 *   但别人 clone 下来应该立刻能看到演示数据（电站、曲线、31 天径流、7 天出力），
 *   所以这里导出一份"干净的种子库"：只保留 admin 账号和演示数据。
 *
 * 用法：node scripts/make-seed.mjs
 *   前提：本地已有一个可用的 data/app.db（直接启动一次系统即可生成）
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'data', 'app.db');
const outDir = path.join(root, 'data', 'seed');
const out = path.join(outDir, 'app.db');

if (!fs.existsSync(src)) {
  console.error('找不到运行库 data/app.db，请先启动一次系统（npm start）再执行本脚本');
  process.exit(1);
}

fs.mkdirSync(outDir, { recursive: true });
fs.rmSync(out, { force: true });

// 第一步：从运行库导出完整快照。
// 不能直接复制 app.db —— 数据库开着 WAL，未合并的数据还在 app.db-wal 里，
// 只拷 .db 会得到一份缺数据甚至缺表的库。
const srcDb = new DatabaseSync(src);
srcDb.exec("VACUUM INTO '" + out.replace(/\\/g, '/') + "'");
srcDb.close();

// 第二步：清掉个人数据，只留 admin 与演示数据
const db = new DatabaseSync(out);
const removed = db.prepare('DELETE FROM users WHERE username <> ?').run('admin').changes;
db.exec('DELETE FROM debug_logs');
db.exec('DELETE FROM dispatches');
db.exec('VACUUM');
const users = db.prepare('SELECT username, role FROM users').all();
const inflow = db.prepare('SELECT COUNT(*) c FROM inflow_daily').get().c;
const outputs = db.prepare('SELECT COUNT(*) c FROM outputs_96').get().c;
db.close();

console.log('种子库已生成：' + out);
console.log('  移除的其他账号：' + removed);
console.log('  保留账号：' + JSON.stringify(users));
console.log('  日数据 ' + inflow + ' 条，96 点出力 ' + outputs + ' 条');
console.log('  文件大小：' + (fs.statSync(out).size / 1024).toFixed(0) + ' KB');

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function run(name, cmd, args, cwd) {
  const p = spawn(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  p.on('exit', (code) => console.log('[' + name + '] exit', code));
  return p;
}
run('server', process.execPath, [path.join(root, 'server', 'src', 'index.js')], root);
run('web', 'npm', ['--prefix', 'web', 'run', 'dev'], root);

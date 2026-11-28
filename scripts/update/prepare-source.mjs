import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = process.cwd();
const desktop = path.resolve(root, '../NexoOps-Desktop');
const stage = path.join(root, '.runtime/update-1.0.3');
const source = path.join(stage, 'source');
fs.mkdirSync(stage, { recursive: true });
if (fs.existsSync(source)) throw new Error('Staging already exists; do not overwrite an inspected merge.');
fs.cpSync(path.join(desktop, 'app'), source, { recursive: true, filter: p => !p.split(path.sep).some(x => ['node_modules', '.git', '.runtime', 'dist', '.next', '.vinext', '.wrangler', 'backups'].includes(x)) });
const changed = execFileSync('git', ['diff', '--name-only'], { cwd: root, encoding: 'utf8' }).trim().split(/\r?\n/).filter(p => /^(app\/|orchestrator\/src\/)/.test(p));
const conflicts = [];
for (const relative of changed) {
  const base = path.join(stage, 'merge-base', relative);
  fs.mkdirSync(path.dirname(base), { recursive: true });
  fs.writeFileSync(base, execFileSync('git', ['show', `HEAD:${relative}`], { cwd: root }).toString().replace(/\r\n/g, '\n'));
  const target = path.join(source, relative);
  let output;
  try { output = execFileSync('git', ['merge-file', '-p', '--diff3', target, base, path.join(root, relative)], { encoding: 'utf8' }); }
  catch (error) { if (error.status < 1 || error.status > 127 || !error.stdout) throw error; output = error.stdout; conflicts.push(relative); }
  fs.writeFileSync(target, output);
}
for (const name of ['contact-identity-service.test.ts', 'media-service.test.ts', 'inbox-audio.test.ts']) fs.copyFileSync(path.join(root, 'orchestrator/test', name), path.join(source, 'orchestrator/test', name));
console.log(JSON.stringify({ source, changed, conflicts }, null, 2));

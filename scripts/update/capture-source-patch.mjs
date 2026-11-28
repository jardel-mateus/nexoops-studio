import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const baseline = path.resolve('../NexoOps-Desktop/app');
const release = path.resolve('.runtime/update-1.0.3/source');
const files = [
  'app/page.tsx',
  'app/globals.css',
  'orchestrator/src/application/contact-identity-service.ts',
  'orchestrator/src/application/contact-service.ts',
  'orchestrator/src/application/inbox-service.ts',
  'orchestrator/src/application/media-service.ts',
  'orchestrator/src/application/whatsapp-directory-service.ts',
  'orchestrator/src/infrastructure/baileys/session-manager.ts',
  'orchestrator/src/presentation/http-api.ts',
  'orchestrator/src/application/dashboard-query-service.ts',
  'orchestrator/src/presentation/dashboard-serializer.ts',
  'orchestrator/src/domain/types.ts',
  'orchestrator/docker-entrypoint.sh',
  'orchestrator/prisma/schema.prisma',
  'orchestrator/prisma/migrations/20261007140000_account_bootstrap/migration.sql',
];
let patch = '';
const hashes = {};
for (const file of files) {
  const before = path.join(baseline, file);
  const after = path.join(release, file);
  const added = !fs.existsSync(before);
  const result = spawnSync('git', ['diff', '--no-index', '--no-ext-diff', '--', added ? '/dev/null' : before, after], { encoding: 'utf8' });
  if (![0, 1].includes(result.status)) throw new Error(result.stderr);
  patch += result.stdout.split('\n').map(line => line.startsWith('diff --git ') ? `diff --git a/${file} b/${file}` : line.startsWith('--- ') ? (added ? '--- /dev/null' : `--- a/${file}`) : line.startsWith('+++ ') ? `+++ b/${file}` : line).join('\n');
  hashes[file] = createHash('sha256').update(fs.readFileSync(after)).digest('hex');
}
fs.writeFileSync('scripts/update/nexo-1.0.3-source.patch', patch);
fs.writeFileSync('.runtime/update-1.0.3/source-fingerprints.json', JSON.stringify({ baseline, release, hashes }, null, 2));
console.log(JSON.stringify({ patch: path.resolve('scripts/update/nexo-1.0.3-source.patch'), files: files.length }));

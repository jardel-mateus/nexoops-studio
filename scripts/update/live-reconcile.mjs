import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const env = Object.fromEntries(fs.readFileSync('C:/ProgramData/NexoOps/config/.env', 'utf8').split(/\r?\n/).filter(line => line.includes('=')).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
const base = `http://127.0.0.1:${env.NEXO_DESKTOP_DASHBOARD_PORT}`;
const bootstrap = await fetch(base + '/api/desktop/bootstrap-auth', { method: 'POST', headers: { 'content-type': 'application/json', 'x-nexo-desktop': 'electron' }, body: JSON.stringify({ secret: env.DESKTOP_BOOTSTRAP_SECRET }) });
if (!bootstrap.ok) throw new Error(`Local authentication failed: ${bootstrap.status}`);
const cookie = bootstrap.headers.get('set-cookie')?.split(';')[0];
if (!cookie) throw new Error('No local session cookie');
const before = JSON.parse(fs.readFileSync('.runtime/update-1.0.3/live-before.json', 'utf8'));
const results = [];
for (const instance of before.rows.filter(row => ['11A', '1A', '2A', '2B'].includes(row.code))) {
  const response = await fetch(base + `/api/orchestrator/v1/instances/${instance.id}/contacts/sync-names`, { method: 'POST', headers: { cookie } });
  const data = await response.json();
  results.push({ code: instance.code, httpStatus: response.status, data });
  console.log(JSON.stringify({ code: instance.code, httpStatus: response.status, scanned: data.scanned, unnamedBefore: data.unnamedBefore, recovered: data.recovered, remainingUnnamed: data.remainingUnnamed, bySource: data.bySource }));
  if (!response.ok) throw new Error(`Reconciliation failed for ${instance.code}`);
}
const id = before.rows.find(row => row.code === '11A').id;
const directory = await fetch(base + `/api/orchestrator/v1/instances/${id}/directory?query=4063&take=50&skip=0`, { headers: { cookie } });
const target = await directory.json();
console.log(JSON.stringify({ slot: '11A', directoryHttpStatus: directory.status, contacts: target.contacts?.map(contact => ({ displayName: contact.displayName, pnJid: contact.pnJid, lid: contact.lid, source: contact.source })) }));
fs.writeFileSync('.runtime/update-1.0.3/live-reconcile.json', JSON.stringify({ results, target }, null, 2));

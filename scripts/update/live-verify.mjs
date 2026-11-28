import fs from 'node:fs';
import assert from 'node:assert/strict';
const before = JSON.parse(fs.readFileSync('.runtime/update-1.0.3/live-before.json', 'utf8'));
const after = JSON.parse(fs.readFileSync('.runtime/update-1.0.3/live-after.json', 'utf8'));
assert.equal(after.slots, 66);
assert.equal(after.contacts, before.contacts);
assert.deepEqual(after.sessions.map(row => row.instanceId).sort(), before.sessions.map(row => row.instanceId).sort());
for (const prior of before.rows.filter(row => ['1A', '2A', '2B', '11A'].includes(row.code))) {
  const current = after.rows.find(row => row.id === prior.id);
  assert.equal(current.connectedAccountJid, prior.connectedAccountJid);
  assert.equal(current.status, 'READY');
  const ids = new Set(current.conversations.map(row => row.id));
  assert.ok(prior.conversations.every(row => ids.has(row.id)), `Conversation lost: ${prior.code}`);
}
for (const service of after.services) {
  assert.equal(service.health, 'healthy');
  const prior = before.services.find(row => row.name === service.name);
  assert.deepEqual(service.mounts, prior.mounts);
  if (/postgres|redis/.test(service.name)) assert.equal(service.id, prior.id);
}
const env = Object.fromEntries(fs.readFileSync('C:/ProgramData/NexoOps/config/.env', 'utf8').split(/\r?\n/).filter(line => line.includes('=')).map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
const base = `http://127.0.0.1:${env.NEXO_DESKTOP_DASHBOARD_PORT}`;
const auth = await fetch(base + '/api/desktop/bootstrap-auth', { method: 'POST', headers: { 'content-type': 'application/json', 'x-nexo-desktop': 'electron' }, body: JSON.stringify({ secret: env.DESKTOP_BOOTSTRAP_SECRET }) });
assert.equal(auth.status, 200);
const cookie = auth.headers.get('set-cookie')?.split(';')[0];
assert.ok(cookie);
const accounts = [];
for (const row of after.rows.filter(row => row.status === 'READY')) {
  const groups = await fetch(base + `/api/orchestrator/v1/inbox/groups?instanceId=${row.id}&take=50&skip=0`, { headers: { cookie } });
  assert.equal(groups.status, 200);
  const page = await groups.json();
  assert.ok(page.groups.length <= 50);
  const privateResponse = await fetch(base + `/api/orchestrator/v1/inbox/conversations?instanceId=${row.id}&take=50&skip=0`, { headers: { cookie } });
  assert.equal(privateResponse.status, 200);
  const privatePage = await privateResponse.json();
  assert.equal(privatePage.total, row.conversations.length);
  assert.ok(privatePage.conversations.every(item => item.instanceId === row.id));
  accounts.push({ code: row.code, private: row.conversations.length, groups: page.total, providerObservedChats: row.provider, withoutName: row.names.filter(name => !name.displayName).length });
}
const result = { slots: 66, contacts: after.contacts, sessions: 4, allServicesHealthy: true, postgresRedisContainerIdsPreserved: true, existingConversationIdsPreserved: true, accountJidsPreserved: true, mountsPreserved: true, accounts };
fs.writeFileSync('.runtime/update-1.0.3/live-preservation.json', JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));

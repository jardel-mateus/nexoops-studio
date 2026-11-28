import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
const phase = process.argv[2] ?? 'before';
if (!['before','after'].includes(phase)) throw new Error('Invalid QA phase');
const environment = Object.fromEntries(fs.readFileSync('C:/ProgramData/NexoOps/config/.env','utf8').split(/\r?\n/).filter(line=>line.includes('=')).map(line=>[line.slice(0,line.indexOf('=')),line.slice(line.indexOf('=')+1)]));
const base = `http://127.0.0.1:${environment.NEXO_DESKTOP_DASHBOARD_PORT ?? 3100}`;
const bootstrap = await fetch(base+'/api/desktop/bootstrap-auth',{method:'POST',headers:{'content-type':'application/json','x-nexo-desktop':'electron'},body:JSON.stringify({secret:environment.DESKTOP_BOOTSTRAP_SECRET})});
if (!bootstrap.ok) throw new Error('Local desktop authentication failed: '+bootstrap.status);
const cookie = bootstrap.headers.get('set-cookie')?.split(';')[0];
if (!cookie) throw new Error('Local authentication did not return a cookie');
const code = `import {PrismaClient} from '@prisma/client';
const db=new PrismaClient();
const instances=await db.instance.findMany({where:{enabled:true},select:{id:true,code:true,status:true,connectedAccountJid:true}});
const rows=[];
for(const i of instances){
const scope={instanceId:i.id,accountIdentityJid:i.connectedAccountJid??'__NO_ACCOUNT__'};
const names=await db.accountContactIdentity.findMany({where:scope,select:{canonicalJid:true,displayName:true,phoneE164:true,nameSource:true}});
rows.push({...i,names,conversations:await db.conversation.findMany({where:scope,select:{id:true,contactJid:true}}),messages:await db.inboundMessage.count({where:{instanceId:i.id,conversation:{accountIdentityJid:i.connectedAccountJid??'__NO_ACCOUNT__'}}})});
}
console.log(JSON.stringify({slots:await db.instance.count(),contacts:await db.contact.count(),sessions:await db.sessionAuthState.findMany({select:{instanceId:true}}),rows}));await db.$disconnect();`;
const snapshot=JSON.parse(execFileSync('docker',['exec','nexo-desktop-orchestrator-1','node','--input-type=module','-e',code],{encoding:'utf8'}));
for(const row of snapshot.rows){
 const response=await fetch(base+`/api/orchestrator/v1/instances/${row.id}/sync-status`,{headers:{cookie}});
 row.provider=response.ok?(await response.json()).providerChats??null:null;
}
snapshot.services=JSON.parse(execFileSync('docker',['inspect','nexo-desktop-postgres-1','nexo-desktop-redis-1','nexo-desktop-orchestrator-1','nexo-desktop-dashboard-1'],{encoding:'utf8'})).map(c=>({name:c.Name,id:c.Id,image:c.Image,health:c.State.Health?.Status,mounts:c.Mounts.map(m=>({source:m.Source,destination:m.Destination}))}));
const output=path.resolve(`.runtime/update-1.0.3/live-${phase}.json`);
fs.writeFileSync(output,JSON.stringify(snapshot,null,2));
console.log(JSON.stringify({phase,output,slots:snapshot.slots,contacts:snapshot.contacts,sessions:snapshot.sessions.length,accounts:snapshot.rows.map(row=>({code:row.code,status:row.status,conversations:row.conversations.length,identities:row.names.length,withoutName:row.names.filter(n=>!n.displayName).length,provider:row.provider})),services:snapshot.services.map(s=>({name:s.name,health:s.health}))},null,2));

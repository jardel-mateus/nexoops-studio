import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
const query = `import {PrismaClient} from '@prisma/client';
const db=new PrismaClient();
const rows=[];
for(const i of await db.instance.findMany({where:{enabled:true,status:'READY'},select:{id:true,code:true,connectedAccountJid:true}})){
const scope={instanceId:i.id,accountIdentityJid:i.connectedAccountJid};
const state=await db.whatsAppAccountSync.findUnique({where:{instanceId_accountIdentityJid:scope}});
rows.push({code:i.code,accountIdentityJid:i.connectedAccountJid,state,
contacts:await db.whatsAppContact.count({where:{instanceId:i.id,sourceAccountJid:i.connectedAccountJid,enabled:true}}),
conversations:await db.conversation.count({where:scope}),groups:await db.whatsAppAccountGroup.count({where:{...scope,active:true}}),
namesResolved:await db.accountContactIdentity.count({where:{...scope,displayName:{not:null}}}),
withoutName:await db.accountContactIdentity.count({where:{...scope,displayName:null}})});
}
console.log(JSON.stringify({at:new Date().toISOString(),slots:await db.instance.count(),authStates:await db.sessionAuthState.count(),rows}));await db.$disconnect();`;
const report=JSON.parse(execFileSync('docker',['exec','nexo-desktop-orchestrator-1','node','--input-type=module','-e',query],{encoding:'utf8'}));
fs.writeFileSync(path.resolve('.runtime/update-1.0.3/bootstrap-after.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({at:report.at,slots:report.slots,authStates:report.authStates,
  accounts:report.rows.map(r=>({code:r.code,state:r.state?.syncState,initialSyncCompletedAt:r.state?.initialSyncCompletedAt,
    provider:r.state?.providerSummary,contacts:r.contacts,conversations:r.conversations,groups:r.groups}))},null,2));
if(process.argv.includes('--assert')){
 assert.equal(report.slots,66); assert.equal(report.authStates,4);
 assert.equal(report.rows.length,4);
 for(const row of report.rows){
  assert.equal(row.state?.syncState,'READY',row.code);
  assert.ok(row.state.initialSyncCompletedAt,row.code);
  assert.equal(row.state.providerSummary.providerGroups,row.groups,row.code+' roster');
  const initialPath=path.resolve('.runtime/update-1.0.3/bootstrap-initial.json');
  if(fs.existsSync(initialPath)&&row.state.providerSummary.mode==='INCREMENTAL'){
   const initial=JSON.parse(fs.readFileSync(initialPath,'utf8')).rows.find(r=>r.code===row.code);
   assert.equal(row.state.initialSyncCompletedAt,initial.state.initialSyncCompletedAt,row.code+' initial bootstrap must not repeat');
  }
 }
}

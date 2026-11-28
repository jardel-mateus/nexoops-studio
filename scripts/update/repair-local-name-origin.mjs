import fs from 'node:fs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
const auditPhase=process.argv.includes('--current')?'after':'before';
const input=JSON.parse(fs.readFileSync(`.runtime/update-1.0.3/name-origin-${auditPhase}.json`,'utf8'));
const slotCode=process.argv.find(x=>x.startsWith('--slot='))?.slice(7)??'2A';
const slot=input.find(x=>x.instance.code===slotCode);
assert.ok(slot,'Account-scoped audit snapshot required');
const plan=[];
for(const row of slot.catalog){
 if(row.displayName!==slot.instance.connectedAccountName || row.metadata?.source!=='PRIVATE_CHAT' || row.metadata?.pushName!==slot.instance.connectedAccountName || !row.metadata?.aliasJid || !row.phoneE164)continue;
 const alternative=slot.catalog.find(x=>x.jid===row.metadata.aliasJid && x.phoneE164===row.phoneE164 && x.displayName && x.displayName!==row.displayName)
  ?? slot.identities.filter(x=>x.phoneE164===row.phoneE164 && x.canonicalJid===row.jid && x.nameSource==='WHATSAPP_CONTACT' && x.displayName && x.displayName!==row.displayName).map(x=>({jid:x.canonicalJid,displayName:x.displayName,metadata:{nameSource:x.nameSource}}))[0];
 const conv=slot.conversations.find(x=>x.contactJid===row.jid);
 const identity=slot.identities.find(x=>x.canonicalJid===row.jid);
 const evidenceTimes=[row.lastSeenAt,identity?.createdAt].filter(Boolean).map(x=>new Date(x).getTime());
 const outgoing=conv?.messages.find(x=>x.fromMe && x.remoteJid===row.metadata.aliasJid && evidenceTimes.some(t=>Math.abs(t-new Date(x.timestamp).getTime())<5000));
 // Equality alone never authorizes repair. Require the wrong sender field,
 // exact outgoing message timing, confirmed scoped PN/LID and preserved remote name.
 if(!alternative || !outgoing)continue;
 plan.push({id:row.id,jid:row.jid,phone:row.phoneE164,previous:row.displayName,name:alternative.displayName,source:alternative.metadata?.nameSource??'WHATSAPP_CONTACT',lid:alternative.jid,providerMessageId:outgoing.providerMessageId,updatedAt:slot.identities.find(x=>x.canonicalJid===row.jid)?.updatedAt,contact:conv.contact});
}
const evidencePrefix=`.runtime/update-1.0.3/local-name-repair-${slotCode}-${auditPhase}`;
fs.writeFileSync(evidencePrefix+'-plan.json',JSON.stringify(plan,null,2));
console.log(JSON.stringify({mode:process.argv.includes('--apply')?'APPLY':'PLAN',slot:slotCode,beforeMatching:slot.catalog.filter(x=>x.displayName===slot.instance.connectedAccountName).length,provenContaminated:plan.length,recoverableNames:plan.length,unnamed:0,suffixes:plan.map(x=>x.phone.slice(-4))}));
if(!process.argv.includes('--apply'))process.exit(0);
const expected=Number(process.argv.find(x=>x.startsWith('--expected='))?.slice(11));
assert.equal(plan.length,expected,'Supply the exact reviewed plan count before applying');
const env=Object.fromEntries(fs.readFileSync('C:/ProgramData/NexoOps/config/.env','utf8').split(/\r?\n/).filter(l=>l.includes('=')).map(l=>[l.slice(0,l.indexOf('=')),l.slice(l.indexOf('=')+1)]));
const databaseUrl=`postgresql://${env.POSTGRES_USER??'orchestrator'}:${env.POSTGRES_PASSWORD}@postgres:5432/${env.POSTGRES_DB??'orchestrator'}?schema=public`;
const runDb=code=>execFileSync('docker',['run','--rm','-i','--network','nexo-desktop-network','-e',`DATABASE_URL=${databaseUrl}`,'--entrypoint','node','nexoops/orchestrator:name-origin-global-candidate','--input-type=module'],{input:code,encoding:'utf8',maxBuffer:4*1024*1024});
const code=`import {PrismaClient} from '@prisma/client';const db=new PrismaClient();const plan=${JSON.stringify(plan)};const owner=${JSON.stringify(slot.instance.connectedAccountJid)};const instanceId=${JSON.stringify(slot.instance.id)};
const backup=[];
for(const p of plan){backup.push({provider:await db.whatsAppContact.findUnique({where:{id:p.id}}),identities:await db.accountContactIdentity.findMany({where:{instanceId,accountIdentityJid:owner,canonicalJid:p.jid}}),contact:await db.contact.findUnique({where:{id:p.contact.id}})});}
console.log(JSON.stringify({backup}));
await db.$transaction(async tx=>{
 const instance=await tx.instance.findUniqueOrThrow({where:{id:instanceId}});if(instance.connectedAccountJid!==owner)throw Error('Account changed');
 for(const p of plan){
  const row=await tx.whatsAppContact.findUniqueOrThrow({where:{id:p.id}});if(row.sourceAccountJid!==owner||row.displayName!==p.previous||row.metadata?.pushName!==p.previous)throw Error('Repair precondition changed');
  const metadata={...row.metadata};delete metadata.pushName;
  metadata.identityRepair={reason:'OUTGOING_SENDER_PUSH_NAME_USED_AS_RECIPIENT',providerMessageId:p.providerMessageId,remoteNameJid:p.lid,at:new Date().toISOString()};metadata.nameSource=p.source;
  await tx.whatsAppContact.update({where:{id:p.id},data:{displayName:p.name,metadata}});
  await tx.accountContactIdentity.updateMany({where:{instanceId,accountIdentityJid:owner,canonicalJid:p.jid,displayName:p.previous},data:{displayName:p.name,nameSource:p.source}});
  const global=await tx.contact.findUniqueOrThrow({where:{id:p.contact.id}});
  const otherScopes=await tx.recipientListMember.count({where:{contactId:global.id,sourceAccountJid:{not:owner}}});
  if(global.firstName===p.previous && global.metadata?.pushName===p.previous && global.preferredInstanceId===instanceId && otherScopes===0){const cm={...global.metadata};delete cm.pushName;cm.identityRepair=metadata.identityRepair;cm.nameSource=p.source;await tx.contact.update({where:{id:global.id},data:{firstName:p.name,metadata:cm}});}
 }
},{timeout:30000});console.log(JSON.stringify({repaired:plan.length}));await db.$disconnect();`;
try{
 const backupCode=code.slice(0,code.indexOf('await db.$transaction'))+'await db.$disconnect();';
 const saved=JSON.parse(runDb(backupCode));
 fs.writeFileSync(evidencePrefix+'-backup.json',JSON.stringify(saved,null,2));
 const output=runDb(code);
 const lines=output.trim().split('\n').map(x=>JSON.parse(x));
 console.log(JSON.stringify(lines.at(-1)));
}catch(e){console.error('Scoped name repair failed:',e.stderr?.toString().slice(0,1500)||e.message.split('\n')[0]);process.exitCode=1;}

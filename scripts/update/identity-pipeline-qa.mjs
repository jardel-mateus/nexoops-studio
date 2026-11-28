import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
const fixture=path.resolve('.runtime/update-1.0.3/qa');
if(!fs.existsSync(path.join(fixture,'update-qa.marker')))throw Error('Isolated QA fixture required');
const env=Object.fromEntries(fs.readFileSync(path.join(fixture,'state/config/.env'),'utf8').split(/\r?\n/).filter(l=>l.includes('=')).map(l=>[l.slice(0,l.indexOf('=')),l.slice(l.indexOf('=')+1)]));
const code=String.raw`import assert from 'node:assert/strict';
import {PrismaClient} from '@prisma/client';
import {SessionManager,validateRemoteContactIdentity,remoteMessageContactName} from './dist/infrastructure/baileys/session-manager.js';
import {ContactIdentityService} from './dist/application/contact-identity-service.js';
const db=new PrismaClient();const slot=await db.instance.findFirstOrThrow({where:{code:'33A'}});
const manager=Object.create(SessionManager.prototype);manager.db=db;manager.identities=new ContactIdentityService(db);manager.sessions=new Map();
manager.logger={warn:()=>{},info:()=>{}};manager.audit={record:async()=>{}};
const seed=String(Date.now()).slice(-7);const contacts=Array.from({length:100},(_,n)=>'5554'+seed+String(n).padStart(2,'0')+'@s.whatsapp.net');
const results=[];let oldManaged;
for(const [index,localName] of ['EMPRESA A','EMPRESA B','FUTURA CONTA C'].entries()){
 const owner='555499980000'+index+'@s.whatsapp.net';await db.instance.update({where:{id:slot.id},data:{connectedAccountJid:owner,accountName:localName,connectedAccountName:localName}});
 const managed={isReady:true,isStopping:false,generation:index+1,accountIdentityJid:owner,knownContacts:new Map(),socket:{user:{id:owner,name:localName}}};
 manager.sessions.set(slot.id,managed);const guard={generation:managed.generation,accountIdentityJid:owner};
 for(const id of contacts){const raw={id,name:localName,pushName:localName,nameSource:'LOCAL_ACCOUNT',nameOrigin:{origin:'LOCAL_ACCOUNT',originJid:owner,accountIdentityJid:owner}};
  const safe=validateRemoteContactIdentity(raw);assert.equal(safe.name,undefined);assert.equal(safe.pushName,undefined);
  manager.rememberContact(managed,raw);assert.equal(managed.knownContacts.get(id).name,null);assert.equal(managed.knownContacts.get(id).pushName,null);
  await manager.persistPrivateContact(slot.id,raw,'WHATSAPP_CONTACT',guard);
 }
 const initial=await manager.identities.resolveMany(slot.id,contacts.map(jid=>({jid,accountIdentityJid:owner})));
 assert.equal(initial.filter(x=>x.hasName).length,0);assert.ok(initial.every(x=>x.displayName.startsWith('Contato sem nome')));
 assert.equal(await db.accountContactIdentity.count({where:{instanceId:slot.id,accountIdentityJid:owner,canonicalJid:{in:contacts},displayName:localName}}),0);
 for(const [n,id] of contacts.slice(0,10).entries()){
  const incoming={key:{remoteJid:id,fromMe:false},pushName:'Pessoa '+n};const name=remoteMessageContactName(incoming,owner);
  const snapshot={id,pushName:name,nameOrigin:{origin:'REMOTE_PROVIDER',originJid:id,accountIdentityJid:owner}};
  manager.rememberContact(managed,snapshot);await manager.persistPrivateContact(slot.id,snapshot,'PRIVATE_CHAT',guard);
  assert.equal(remoteMessageContactName({key:{remoteJid:id,fromMe:true},pushName:localName},owner),null);
 }
 const after=await manager.identities.resolveMany(slot.id,contacts.map(jid=>({jid,accountIdentityJid:owner})));
 assert.equal(after.filter(x=>x.hasName).length,10);assert.equal(after.filter(x=>!x.hasName).length,90);assert.equal(after.filter(x=>x.displayName===localName).length,0);
 if(oldManaged){assert.equal(manager.isCurrentSession(slot.id,oldManaged,oldManaged.generation,oldManaged.accountIdentityJid),false);assert.notEqual(oldManaged.knownContacts,managed.knownContacts);}
 oldManaged=managed;results.push({localName,contacts:100,realNames:10,unnamed:90,localLeak:0});
}
console.log(JSON.stringify({scope:'ISOLATED_DATABASE_AND_SYNTHETIC_PROVIDER_NOT_REAL_WHATSAPP_LOGIN',accounts:results,accountSwitchStaleContextRejected:true,newAccountGenericProtection:true}));await db.$disconnect();`;
try{
 const output=execFileSync('docker',['run','--rm','--network','nexo-update-qa-network','-e',`DATABASE_URL=postgresql://orchestrator:${env.POSTGRES_PASSWORD}@postgres:5432/orchestrator`,'--entrypoint','node','nexoops/orchestrator:name-origin-global-candidate','--input-type=module','-e',code],{encoding:'utf8',maxBuffer:2*1024*1024});
 const report=JSON.parse(output.trim());fs.writeFileSync('.runtime/update-1.0.3/identity-pipeline-qa.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));
}catch(e){console.error('Isolated identity pipeline QA failed:',e.stderr?.toString().slice(0,2500)||e.message.split('\n')[0]);process.exitCode=1;}

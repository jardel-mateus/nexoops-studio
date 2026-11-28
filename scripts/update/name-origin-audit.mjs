import fs from 'node:fs';
import {execFileSync} from 'node:child_process';
const code = `import {PrismaClient} from '@prisma/client';
const db=new PrismaClient();
const result=[];
for(const slot of ['2A','1A','11A']) {
 const i=await db.instance.findFirst({where:{code:slot},select:{id:true,code:true,accountName:true,connectedAccountName:true,connectedAccountJid:true,status:true}});
 if(!i) continue;
 const identities=await db.accountContactIdentity.findMany({where:{instanceId:i.id,accountIdentityJid:i.connectedAccountJid}});
 const catalog=await db.whatsAppContact.findMany({where:{instanceId:i.id,sourceAccountJid:i.connectedAccountJid}});
 const conversations=await db.conversation.findMany({where:{instanceId:i.id,accountIdentityJid:i.connectedAccountJid},include:{contact:{select:{id:true,phoneE164:true,firstName:true,metadata:true}},messages:{select:{providerMessageId:true,fromMe:true,remoteJid:true,senderJid:true,timestamp:true},orderBy:{timestamp:'desc'},take:100}}});
 result.push({instance:i,identities,catalog,conversations});
}
console.log(JSON.stringify(result));await db.$disconnect();`;
try {
 const result=JSON.parse(execFileSync('docker',['exec','nexo-desktop-orchestrator-1','node','--input-type=module','-e',code],{encoding:'utf8',maxBuffer:16*1024*1024}));
 const phase=process.argv[2]??'before';
 if(!['before','after','restart','docker-restart'].includes(phase))throw Error('Invalid audit phase');
 fs.writeFileSync(`.runtime/update-1.0.3/name-origin-${phase}.json`,JSON.stringify(result,null,2));
 for(const r of result){
  console.log(JSON.stringify({instance:r.instance,matchingIdentities:r.identities.filter(x=>x.displayName==='Almeida ~ Emed').length,matchingCatalog:r.catalog.filter(x=>x.displayName==='Almeida ~ Emed').length}));
  if(r.instance.code==='2A') for(const suffix of ['2098','0779','4090','1198','0077','3843']){
   const identities=r.identities.filter(x=>x.phoneE164?.endsWith(suffix)||x.canonicalJid.split('@')[0].endsWith(suffix));
   const catalog=r.catalog.filter(x=>x.phoneE164?.endsWith(suffix)||x.jid.split('@')[0].endsWith(suffix));
   const conversations=r.conversations.filter(x=>x.contact?.phoneE164?.endsWith(suffix)||x.contactJid.split('@')[0].endsWith(suffix)||identities.some(i=>i.canonicalJid===x.contactJid));
   console.log(JSON.stringify({suffix,rows:identities.map(x=>({phone:x.phoneE164,contactJid:x.canonicalJid,storedName:conversations.find(c=>c.contact?.phoneE164===x.phoneE164)?.contact?.firstName??null,resolvedName:x.displayName,resolvedSource:x.nameSource,metadata:catalog.find(c=>c.jid===x.canonicalJid)?.metadata})),conversationCount:conversations.length}));
  }
 }
} catch(error){ console.error('Name origin audit failed:',error.stderr?.toString().slice(0,2000)||error.message.split('\n')[0]);process.exitCode=1; }

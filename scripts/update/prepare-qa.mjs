import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {randomBytes,createCipheriv} from 'node:crypto';
const root=path.resolve('.runtime/update-1.0.3/qa'), install=path.join(root,'install'), state=path.join(root,'state');
if(fs.existsSync(root)) throw new Error('Existing QA fixture: inspect before overwriting');
fs.mkdirSync(path.join(install,'resources/deploy'),{recursive:true});
for(const f of ['NexoOps.exe','resources/app.asar','resources/deploy/docker-compose.desktop.yml','resources/deploy/build-info.json','resources/deploy/images/manifest.json']){
 const target=path.join(install,f);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(path.join('C:/Program Files/NexoOps',f),target);
}
fs.writeFileSync(path.join(root,'update-qa.marker'),'NexoOpsUpdateQA');
for(const d of ['config','data/postgres','data/redis','data/whatsapp','data/media','data/ai-models','data/logs']) fs.mkdirSync(path.join(state,d),{recursive:true});
const secret=()=>randomBytes(32).toString('hex'), key=randomBytes(32);
const env={POSTGRES_DB:'orchestrator',POSTGRES_USER:'orchestrator',POSTGRES_PASSWORD:secret(),API_TOKEN:secret(),SESSION_ENCRYPTION_KEY:key.toString('base64'),DASHBOARD_ADMIN_PASSWORD_HASH:'scrypt$'+secret(),DASHBOARD_SESSION_SECRET:secret(),DESKTOP_BOOTSTRAP_SECRET:secret(),NEXO_DESKTOP_MODE:'true',NEXOOPS_IMAGE_VERSION:'1.0.2',NEXO_DESKTOP_DATA_DIR:path.join(state,'data').replaceAll('\\','/'),NEXO_DESKTOP_PROJECT_NAME:'nexo-update-qa',NEXO_DESKTOP_NETWORK_NAME:'nexo-update-qa-network',NEXO_DESKTOP_DASHBOARD_PORT:'3203'};
fs.writeFileSync(path.join(state,'config/.env'),Object.entries(env).map(([k,v])=>`${k}=${v}`).join('\n')+'\n');
fs.writeFileSync(path.join(state,'data/whatsapp/preservation-sentinel.json'),JSON.stringify({auth:'isolated-test-only',neverConnect:true}));
fs.writeFileSync(path.join(state,'data/media/preservation-sentinel.txt'),'persistent QA media');
const args=['compose','--project-name','nexo-update-qa','--env-file',path.join(state,'config/.env'),'-f',path.join(install,'resources/deploy/docker-compose.desktop.yml')];
const docker=a=>execFileSync('docker',a,{stdio:'inherit'});
docker([...args,'up','-d','--pull','never','postgres','redis']);
const postgresId=execFileSync('docker',[...args,'ps','-q','postgres'],{encoding:'utf8'}).trim();
for(let attempt=0;attempt<60;attempt++) {
  if(execFileSync('docker',['inspect','--format','{{.State.Health.Status}}',postgresId],{encoding:'utf8'}).trim()==='healthy') break;
  if(attempt===59) throw new Error('QA PostgreSQL failed to become healthy');
  await new Promise(r=>setTimeout(r,2000));
}
docker([...args,'run','--rm','--no-deps','--entrypoint','sh','orchestrator','-c','npx prisma migrate deploy && npm run seed:regions']);
fs.writeFileSync(path.join(state,'data/whatsapp/.bootstrap-1.0.2'),'');
const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
const ciphertext=Buffer.concat([cipher.update(JSON.stringify({qa:'preserved',registered:false})),cipher.final()]);
const auth={version:1,iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),ciphertext:ciphertext.toString('base64')};
const sql=`INSERT INTO "Contact" (id,"phoneE164","firstName","updatedAt") VALUES ('77777777-7777-4777-8777-777777777777','+5554999991234','Contato QA preservado',now());
INSERT INTO "SessionAuthState" ("instanceId",credentials,"updatedAt") SELECT id,'${JSON.stringify(auth)}'::jsonb,now() FROM "Instance" WHERE code='1A';
INSERT INTO "SessionAuthKey" (id,"instanceId",category,"keyId",value,"updatedAt") SELECT '88888888-8888-4888-8888-888888888888',id,'qa-preserve','sentinel','${JSON.stringify(auth)}'::jsonb,now() FROM "Instance" WHERE code='1A';`;
const pg=execFileSync('docker',[...args,'ps','-q','postgres'],{encoding:'utf8'}).trim();
execFileSync('docker',['exec','-i',pg,'psql','-U','orchestrator','-d','orchestrator','-v','ON_ERROR_STOP=1'],{input:sql,stdio:['pipe','inherit','inherit']});
docker([...args,'up','-d','--pull','never','orchestrator','dashboard']);
const infrastructure=Object.fromEntries(['postgres','redis'].map(s=>[s,execFileSync('docker',[...args,'ps','-q',s],{encoding:'utf8'}).trim()]));
fs.writeFileSync(path.join(root,'expected.json'),JSON.stringify({auth,env,infrastructure,contactId:'77777777-7777-4777-8777-777777777777'},null,2));
console.log('QA fixture prepared: '+root+'; fake auth only, disabled slots, no live WhatsApp copied.');

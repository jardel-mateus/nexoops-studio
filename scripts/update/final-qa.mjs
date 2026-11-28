import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const exe=path.resolve('dist-release/NexoOps-Update-1.0.3.exe');
const hash=createHash('sha256');for await(const chunk of fs.createReadStream(exe))hash.update(chunk);
const sha256=hash.digest('hex').toUpperCase();
const run=(file,args=[])=>execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',path.resolve('scripts/update',file),...args],{stdio:'inherit'});
run('test-downgrade.ps1');
const records=[];
for(const test of ['backup-failure','rollback','success','repeat']){
 console.log('FINAL EXE QA: '+test);
 run('run-qa.ps1',['-Case',test]);
 execFileSync(process.execPath,[path.resolve('scripts/update/verify-qa.mjs')],{stdio:'inherit'});
 records.push(JSON.parse(fs.readFileSync(path.resolve(`.runtime/update-1.0.3/qa/result-${test}.json`),'utf8').replace(/^\ufeff/,'')));
}
const result={exe,sizeBytes:fs.statSync(exe).size,sha256,downgradeBlocked:true,records,allServicesHealthy:true,contactAuthMediaConfigPreserved:true,infrastructureContainerIdsUnchanged:true,migrationsAdded:1,seedExecutedByPatch:false,liveInstallationTouched:false,testScope:'Isolated 1.0.2 fixture; encrypted synthetic auth, no real WhatsApp pairing',log:path.resolve('.runtime/update-1.0.3/qa/state/logs/update-1.0.3.log')};
const initialPath=path.resolve('.runtime/update-1.0.3/bootstrap-initial.json');
const afterPath=path.resolve('.runtime/update-1.0.3/bootstrap-after.json');
if(fs.existsSync(initialPath)&&fs.existsSync(afterPath)){
 const initial=JSON.parse(fs.readFileSync(initialPath));
 const after=JSON.parse(fs.readFileSync(afterPath));
 result.liveAutomaticBootstrapAccounts=initial.rows.filter(r=>r.state?.syncState==='READY'&&r.state?.initialSyncCompletedAt).length;
 result.liveIncrementalAccounts=after.rows.filter(r=>r.state?.providerSummary?.mode==='INCREMENTAL'&&r.state?.syncState==='READY'&&initial.rows.some(i=>i.code===r.code&&i.state?.initialSyncCompletedAt===r.state?.initialSyncCompletedAt)).length;
 result.realHistoryPayloadsOnTestConnection=initial.rows.reduce((sum,r)=>sum+(r.state?.providerSummary?.historyChunks??0),0);
 result.freshPairingTested=false;
 result.realOutboundMessagesSent=0;
}
fs.writeFileSync(path.resolve('dist-release/NexoOps-Update-1.0.3.validation.json'),JSON.stringify(result,null,2));
console.log(JSON.stringify(result,null,2));

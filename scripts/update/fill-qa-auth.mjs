import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
const file=path.resolve('.runtime/update-1.0.3/qa/expected.json'),expected=JSON.parse(fs.readFileSync(file));
const json=JSON.stringify(expected.auth);
const sql=`INSERT INTO "SessionAuthState" ("instanceId",credentials,"updatedAt") SELECT id,'${json}'::jsonb,now() FROM "Instance" WHERE code='1A' ON CONFLICT DO NOTHING;
INSERT INTO "SessionAuthKey" (id,"instanceId",category,"keyId",value,"updatedAt") SELECT '88888888-8888-4888-8888-888888888888',id,'qa-preserve','sentinel','${json}'::jsonb,now() FROM "Instance" WHERE code='1A' ON CONFLICT DO NOTHING;`;
execFileSync('docker',['exec','-i','nexo-update-qa-postgres-1','psql','-U','orchestrator','-d','orchestrator','-v','ON_ERROR_STOP=1'],{input:sql,stdio:['pipe','inherit','inherit']});

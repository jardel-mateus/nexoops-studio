import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createGzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
const root = process.cwd(), stage = path.join(root, '.runtime/update-1.0.3');
const desktop = path.resolve('../NexoOps-Desktop'), installed = 'C:/Program Files/NexoOps';
const payload = path.join(stage,'payload'), files = path.join(payload,'files'), deploy = path.join(files,'resources/deploy');
fs.mkdirSync(deploy,{recursive:true});
const shell = path.join(stage,'shell'); fs.mkdirSync(shell,{recursive:true});
for (const name of ['main.mjs','preload.mjs','whatsapp-web-security.mjs','splash.html','nexo.ico','package.json']) fs.copyFileSync(path.join(desktop,'desktop',name),path.join(shell,name));
const mainPath = path.join(shell,'main.mjs');
const originalMain = fs.readFileSync(mainPath,'utf8');
if (!originalMain.includes('const defaultImageVersion = "1.0.2"')) throw new Error('Launcher version declaration changed; inspect first');
fs.writeFileSync(mainPath,originalMain.replace('const defaultImageVersion = "1.0.2"', 'const defaultImageVersion = "1.0.3"'));
const pkgPath = path.join(shell,'package.json'), pkg = JSON.parse(fs.readFileSync(pkgPath)); pkg.version='1.0.3'; fs.writeFileSync(pkgPath,JSON.stringify(pkg,null,2));
execFileSync(process.execPath,[path.join(desktop,'desktop/node_modules/@electron/asar/bin/asar.js'),'pack',shell,path.join(files,'resources/app.asar')],{stdio:'inherit'});
fs.copyFileSync(path.join(installed,'NexoOps.exe'),path.join(files,'NexoOps.exe'));
execFileSync(path.join(desktop,'desktop/node_modules/electron-winstaller/vendor/rcedit.exe'),[path.join(files,'NexoOps.exe'),'--set-file-version','1.0.3.0','--set-product-version','1.0.3.0']);
let compose = fs.readFileSync(path.join(desktop,'deploy/docker-compose.desktop.yml'),'utf8').replaceAll(':-1.0.2',':-1.0.3');
compose = compose.replace('      NEXO_BOOTSTRAP_VERSION:', '      NEXO_SKIP_BOOTSTRAP: "true"\n      NEXO_BOOTSTRAP_VERSION:');
fs.writeFileSync(path.join(deploy,'docker-compose.desktop.yml'),compose);
const images = ['orchestrator','dashboard'].map(service=>{
  const tag = `nexoops/${service}:1.0.3`;
  const info=JSON.parse(execFileSync('docker',['image','inspect',tag],{encoding:'utf8'}))[0];
  const buildIdentityEnv = (info.Config?.Env ?? []).filter(value => /^(NEXO_BUILD_VERSION|NEXO_BUILD_COMMIT|NEXO_BUILD_TIMESTAMP)=/.test(value));
  return {tag,id:info.Id,sizeBytes:info.Size,rootfsDiffIds:info.RootFS?.Layers ?? [],buildIdentityEnv};
});
const releasePatch = path.join(root, 'scripts/update/nexo-1.0.3-source.patch');
const sourcePatchSha256 = createHash('sha256').update(fs.readFileSync(releasePatch)).digest('hex');
fs.writeFileSync(path.join(deploy,'build-info.json'),JSON.stringify({version:'1.0.3',baseline:'235da18',sourcePatchSha256,builtAt:new Date().toISOString()},null,2));
fs.mkdirSync(path.join(deploy,'images'),{recursive:true});
const bundle = path.join(deploy,'images/nexoops-images.tar.gz'), tar=path.join(stage,'images.tar');
const bundledManifest = path.join(deploy,'images/manifest.json');
const previousImages = fs.existsSync(bundledManifest) ? JSON.parse(fs.readFileSync(bundledManifest,'utf8')).images : [];
const bundleMatches = images.every(image => previousImages.some(previous => previous.id === image.id));
if (!fs.existsSync(bundle) || !bundleMatches) {
  console.log('Saving prebuilt Docker images...');
  execFileSync('docker',['save','-o',tar,...images.map(i=>i.tag)],{stdio:'inherit'});
  console.log('Compressing offline bundle...');
  await pipeline(fs.createReadStream(tar),createGzip({level:6}),fs.createWriteStream(bundle));
}
fs.writeFileSync(path.join(deploy,'images/manifest.json'),JSON.stringify({version:'1.0.3',bundle:'images/nexoops-images.tar.gz',images:images.map(i=>({name:i.tag,id:i.id,sizeBytes:i.sizeBytes}))},null,2));
function walk(directory) {return fs.readdirSync(directory,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(directory,e.name)):[path.join(directory,e.name)]);}
async function sha(file) { const hash=createHash('sha256'); for await(const chunk of fs.createReadStream(file)) hash.update(chunk);return hash.digest('hex').toUpperCase(); }
const entries=[];for(const f of walk(files)) entries.push({path:path.relative(files,f).replaceAll('\\','/'),sha256:await sha(f),sizeBytes:fs.statSync(f).size});
fs.writeFileSync(path.join(payload,'manifest.json'),JSON.stringify({version:'1.0.3.0',bundle:'resources/deploy/images/nexoops-images.tar.gz',images,files:entries},null,2));
// Windows PowerShell 5.1 needs BOM to interpret Portuguese safely.
fs.writeFileSync(path.join(payload,'update.ps1'),'\ufeff'+fs.readFileSync(path.join(root,'scripts/update/update.ps1'),'utf8').replace(/^\ufeff/,''));
if (process.argv.includes('--payload-only')) {
  console.log(JSON.stringify({payload,images,packagedExe:false}));
  process.exit(0);
}
const compiler='C:/Users/Pc/AppData/Local/electron-builder/Cache/nsis-3.0.4.1/nsis-3.0.4.1-1mx3n/makensis.exe';
const output=path.join(root,'dist-release/NexoOps-Update-1.0.3.exe');
fs.mkdirSync(path.dirname(output),{recursive:true});
console.log('Compiling standalone updater...');
execFileSync(compiler,['/V2',`/DPAYLOAD=${payload}`,`/DOUTPUT=${output}`,`/DICON=${path.join(shell,'nexo.ico')}`,path.join(root,'scripts/update/updater.nsi')],{stdio:'inherit'});
console.log(JSON.stringify({output,size:fs.statSync(output).size,sha256:await sha(output),images},null,2));

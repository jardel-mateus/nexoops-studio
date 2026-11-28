import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createGzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';

const version = '1.0.3.1';
const baseVersion = '1.0.2';
const baseCommit = '235da18d522264f079b54317e2a994b83c792270';
const root = process.cwd();
const source = path.join(root, '.runtime', 'update-1.0.3.1', 'source');
const install = 'C:/Program Files/NexoOps';
const desktopDeps = path.resolve(root, '..', 'NexoOps-Desktop', 'desktop', 'node_modules');
const stage = process.env.NEXO_HOTFIX_BUILD_ROOT
  ? path.resolve(process.env.NEXO_HOTFIX_BUILD_ROOT)
  : path.join(root, '.runtime', 'hotfix-nomes-1.0.3.1-build7');
const packageRoot = path.join(stage, 'package');
const filesRoot = path.join(packageRoot, 'payload', 'files');
const resourcesRoot = path.join(filesRoot, 'resources');
const deployRoot = path.join(resourcesRoot, 'deploy');
const shellRoot = path.join(stage, 'electron-shell');
const output = path.join(root, 'dist-release', 'NexoOps-Hotfix-Nomes-1.0.3.1.zip');
const asarCli = path.join(desktopDeps, '@electron', 'asar', 'bin', 'asar.js');
const rcedit = path.join(desktopDeps, 'electron-winstaller', 'vendor', 'rcedit.exe');

function requireFile(file) {
  if (!fs.existsSync(file)) throw new Error('Arquivo necessário ausente: ' + file);
}
function sha256(value) {
  return createHash('sha256').update(value).digest('hex').toUpperCase();
}
async function hashFile(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex').toUpperCase();
}
function walk(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}
function docker(args, parse = true) {
  const result = execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return parse ? result.trim() : '';
}
function count(text, value) {
  return text.split(value).length - 1;
}

if (fs.existsSync(stage)) throw new Error('Build-stage já existe; não vou sobrescrever: ' + stage);
if (fs.existsSync(output)) throw new Error('O destino já existe; não vou sobrescrever: ' + output);
for (const file of [
  path.join(source, 'desktop', 'main.mjs'),
  path.join(source, 'desktop', 'preload.mjs'),
  path.join(source, 'desktop', 'splash.html'),
  path.join(source, 'desktop', 'nexo.ico'),
  path.join(source, 'desktop', 'package.json'),
  path.join(source, 'deploy', 'docker-compose.desktop.yml'),
  path.join(source, 'app', 'orchestrator', 'src', 'application', 'contact-service.ts'),
  path.join(source, 'app', 'orchestrator', 'src', 'application', 'contact-identity-service.ts'),
  path.join(source, 'app', 'orchestrator', 'src', 'infrastructure', 'baileys', 'provider-contact-name.ts'),
  path.join(source, 'app', 'app', 'page.tsx'),
  path.join(install, 'NexoOps.exe'),
  asarCli,
  rcedit,
  path.join(root, 'scripts', 'hotfix', 'Hotfix.ps1'),
  path.join(root, 'scripts', 'hotfix', 'APLICAR_HOTFIX.bat'),
  path.join(root, 'scripts', 'hotfix', 'REVERTER_HOTFIX.bat'),
  path.join(root, 'scripts', 'hotfix', 'README.txt'),
  path.join(root, 'scripts', 'hotfix', 'zip-field-package.ps1'),
]) requireFile(file);

const installedVersion = execFileSync('powershell.exe', [
  '-NoProfile','-Command',"(Get-Item 'C:/Program Files/NexoOps/NexoOps.exe').VersionInfo.ProductVersion",
], { encoding: 'utf8' }).trim();
if (installedVersion !== '1.0.2.0') throw new Error('A base instalada mudou (' + installedVersion + '); pacote interrompido.');
for (const name of ['orchestrator','dashboard']) {
  docker(['image','inspect','nexoops/' + name + ':' + version]);
}

fs.mkdirSync(stage, { recursive: true });
fs.mkdirSync(packageRoot, { recursive: true });
fs.mkdirSync(filesRoot, { recursive: true });
fs.mkdirSync(deployRoot, { recursive: true });
fs.mkdirSync(shellRoot, { recursive: true });
fs.mkdirSync(path.join(packageRoot, 'logs'), { recursive: true });
fs.writeFileSync(path.join(packageRoot, 'logs', '.keep'), '', 'utf8');
for (const name of ['main.mjs','preload.mjs','splash.html','nexo.ico','package.json']) {
  fs.copyFileSync(path.join(source, 'desktop', name), path.join(shellRoot, name));
}
const mainPath = path.join(shellRoot, 'main.mjs');
let main = fs.readFileSync(mainPath, 'utf8');
const oldDefault = 'const defaultImageVersion = "1.0.2"';
if (!main.includes(oldDefault)) throw new Error('O shell RC1 mudou; ajuste de versão precisa ser revisto.');
main = main.replace(oldDefault, 'const defaultImageVersion = "' + version + '"');
fs.writeFileSync(mainPath, main, 'utf8');
const shellPackagePath = path.join(shellRoot, 'package.json');
const shellPackage = JSON.parse(fs.readFileSync(shellPackagePath, 'utf8'));
if (shellPackage.version !== baseVersion) throw new Error('Versão-base do shell inesperada.');
shellPackage.version = version;
fs.writeFileSync(shellPackagePath, JSON.stringify(shellPackage, null, 2) + '\n', 'utf8');
execFileSync(process.execPath, [asarCli, 'pack', shellRoot, path.join(resourcesRoot, 'app.asar')], { stdio: 'inherit' });

const exeOut = path.join(filesRoot, 'NexoOps.exe');
fs.copyFileSync(path.join(install, 'NexoOps.exe'), exeOut);
execFileSync(rcedit, [exeOut,'--set-file-version',version,'--set-product-version',version], { stdio: 'inherit' });

let compose = fs.readFileSync(path.join(source, 'deploy', 'docker-compose.desktop.yml'), 'utf8');
if (count(compose, ':-1.0.2') !== 5) throw new Error('A estrutura do compose RC1 mudou; pacote interrompido.');
compose = compose.replaceAll(':-1.0.2', ':-' + version);
const marker = 'NEXO_BOOTSTRAP_VERSION: ' + '$' + '{NEXOOPS_IMAGE_VERSION:-' + version + '}';
if (count(compose, marker) !== 1) throw new Error('O marcador de bootstrap RC1 mudou.');
compose = compose.replace(marker, 'NEXO_BOOTSTRAP_VERSION: 1.0.2');
if (compose.includes('NEXO_SKIP_BOOTSTRAP')) throw new Error('Compose contém configuração de bootstrap não suportada.');
fs.writeFileSync(path.join(deployRoot, 'docker-compose.desktop.yml'), compose, 'utf8');

const touched = [
  'app/orchestrator/src/application/contact-service.ts',
  'app/orchestrator/src/application/contact-identity-service.ts',
  'app/orchestrator/src/infrastructure/baileys/provider-contact-name.ts',
  'app/app/page.tsx',
];
const sourceHashes = {};
for (const relative of touched) sourceHashes[relative] = await hashFile(path.join(source, ...relative.split('/')));
const sourceIdentityHash = sha256(JSON.stringify(sourceHashes));
fs.writeFileSync(path.join(deployRoot, 'build-info.json'), JSON.stringify({
  version,
  baseVersion,
  baseCommit,
  sourceIdentity: 'local-' + version + '-' + sourceIdentityHash.slice(0, 16).toLowerCase(),
  sourceHashes,
  vcfRealDataValidation: 'PENDING_USER_FILE',
  builtAt: new Date().toISOString(),
}, null, 2));

const images = [];
for (const name of ['orchestrator','dashboard']) {
  const tag = 'nexoops/' + name + ':' + version;
  const info = JSON.parse(docker(['image','inspect',tag]))[0];
  const buildIdentityEnv = (info.Config?.Env ?? []).filter(value =>
    /^(NEXO_BUILD_VERSION|NEXO_BUILD_COMMIT|NEXO_BUILD_TIMESTAMP)=/.test(value));
  if (!buildIdentityEnv.some(value => value === 'NEXO_BUILD_VERSION=' + version)) {
    throw new Error('Versão de build divergente na imagem ' + tag);
  }
  images.push({
    tag,
    id: info.Id,
    sizeBytes: info.Size,
    rootfsDiffIds: info.RootFS?.Layers ?? [],
    buildIdentityEnv,
  });
}

const imageDir = path.join(deployRoot, 'images');
fs.mkdirSync(imageDir, { recursive: true });
const bundle = path.join(imageDir, 'nexoops-images.tar.gz');
let reusedBundle = false;
const previousPackage = process.env.NEXO_HOTFIX_PREVIOUS_PACKAGE
  ? path.resolve(process.env.NEXO_HOTFIX_PREVIOUS_PACKAGE)
  : path.join(root,'.runtime','hotfix-nomes-1.0.3.1-build5','package');
try {
  const previousManifest = JSON.parse(fs.readFileSync(path.join(previousPackage,'payload','manifest.json'),'utf8'));
  const previousImagesMatch = images.every(image =>
    previousManifest.images.some(candidate => candidate.tag === image.tag && candidate.id === image.id));
  const previousBundle = path.join(previousPackage,'payload','files','resources','deploy','images','nexoops-images.tar.gz');
  const previousBundleEntry = previousManifest.files.find(file =>
    file.path === 'resources/deploy/images/nexoops-images.tar.gz');
  if (previousImagesMatch && previousBundleEntry && (await hashFile(previousBundle)) === previousBundleEntry.sha256) {
    fs.copyFileSync(previousBundle,bundle);
    reusedBundle = true;
    console.log('Reutilizando bundle offline verificado com os mesmos IDs de imagem.');
  }
} catch {}
if (!reusedBundle) {
  const tar = path.join(stage, 'nexoops-images.tar');
  console.log('Empacotando somente as imagens Orchestrator e Dashboard...');
  docker(['save','-o',tar,...images.map(image => image.tag)], false);
  await pipeline(fs.createReadStream(tar), createGzip({ level: 6 }), fs.createWriteStream(bundle));
  fs.unlinkSync(tar);
}
fs.writeFileSync(path.join(imageDir, 'manifest.json'), JSON.stringify({
  version,
  bundle: 'nexoops-images.tar.gz',
  images: images.map(image => ({ name:image.tag,id:image.id,sizeBytes:image.sizeBytes })),
}, null, 2));

for (const name of ['APLICAR_HOTFIX.bat','REVERTER_HOTFIX.bat','Hotfix.ps1','README.txt']) {
  const sourceFile = path.join(root, 'scripts', 'hotfix', name);
  const destination = path.join(packageRoot, name);
  if (name.endsWith('.ps1')) {
    const text = fs.readFileSync(sourceFile,'utf8').replace(/^\uFEFF/,'');
    fs.writeFileSync(destination,'\uFEFF' + text,'utf8');
  } else {
    fs.copyFileSync(sourceFile,destination);
  }
}

const payloadFiles = [];
for (const file of walk(filesRoot)) {
  payloadFiles.push({
    path: path.relative(filesRoot, file).split(path.sep).join('/'),
    sha256: await hashFile(file),
    sizeBytes: fs.statSync(file).size,
  });
}
const payloadManifest = {
  version,
  baseVersion,
  baseCommit,
  bundle: 'resources/deploy/images/nexoops-images.tar.gz',
  scope: ['contact-name-reconciliation','VCF-contact-name-update'],
  databaseSchemaChanged: false,
  bootstrapVersion: baseVersion,
  vcfRealDataValidation: 'PENDING_USER_FILE',
  images,
  files: payloadFiles,
};
fs.writeFileSync(path.join(packageRoot, 'payload', 'manifest.json'), JSON.stringify(payloadManifest, null, 2));

fs.mkdirSync(path.dirname(output), { recursive: true });
execFileSync('powershell.exe', [
  '-NoProfile','-ExecutionPolicy','Bypass','-File',
  path.join(root,'scripts','hotfix','zip-field-package.ps1'),
  '-SourceRoot',packageRoot,'-OutputFile',output,'-PackageFolder','NexoOps-Hotfix-Nomes-1.0.3.1',
], { stdio: 'inherit' });
console.log(JSON.stringify({
  output,
  version,
  baseVersion,
  bytes: fs.statSync(output).size,
  sha256: await hashFile(output),
  images: images.map(image => ({ tag:image.tag,id:image.id,sizeBytes:image.sizeBytes })),
  imageBundleBytes: fs.statSync(bundle).size,
  vcfRealDataValidation: 'PENDING_USER_FILE',
  bootstrapVersion: baseVersion,
}, null, 2));

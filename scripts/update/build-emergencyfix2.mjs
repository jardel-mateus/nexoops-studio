import { createHash } from 'node:crypto';
import { createGzip } from 'node:zlib';
import { pipeline } from 'node:stream/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReadStream, createWriteStream } from 'node:fs';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const version = '1.0.2-emergencyfix2';
const tags = [`nexoops/orchestrator:${version}`, `nexoops/dashboard:${version}`];
const outputDir = join(root, 'dist-release', 'updates');
const outputExe = join(outputDir, 'NexoOps-1.0.2-EmergencyFix2.exe');
const updateScript = join(root, 'scripts', 'update', 'apply-emergencyfix2.ps1');
const buildDir = join(root, '.runtime', `emergencyfix2-build-${Date.now()}`);
const packageDir = join(buildDir, 'package');
const payloadDir = join(packageDir, 'payload');
const imagesTar = join(buildDir, 'nexoops-images.tar');
const imagesBundle = join(payloadDir, 'nexoops-images.tar.gz');
const packageZip = join(buildDir, 'package.zip');
const runner = join(buildDir, 'run-emergencyfix2.cmd');
const sedFile = join(buildDir, 'emergencyfix2.sed');

function fail(message) {
  throw new Error(message);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', windowsHide: true, ...options });
  if (result.status !== 0) fail(`${command} falhou com código ${result.status ?? 'desconhecido'}.`);
}

function capture(command, args) {
  return execFileSync(command, args, { encoding: 'utf8', windowsHide: true }).trim();
}

function sha256(path) {
  const hash = createHash('sha256');
  hash.update(readFileSync(path));
  return hash.digest('hex');
}

function psQuote(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

function imageMetadata(tag) {
  const raw = capture('docker', ['image', 'inspect', tag]);
  const item = JSON.parse(raw)[0];
  if (!item?.Id || !item?.RepoTags?.includes(tag)) fail(`Imagem ausente ou sem tag esperada: ${tag}`);
  return { tag, id: item.Id, sizeBytes: item.Size, architecture: item.Architecture, os: item.Os };
}

function buildManifest(images) {
  const bundleSizeBytes = statSync(imagesBundle).size;
  return {
    version,
    createdAt: new Date().toISOString(),
    images,
    bundle: 'nexoops-images.tar.gz',
    bundleSizeBytes,
    bundleSha256: sha256(imagesBundle),
    scope: 'orchestrator + dashboard only; PostgreSQL, Redis, volumes and WhatsApp sessions are untouched',
    databaseSchemaChanged: false,
    requiresPostgresImage: false,
    requiresRedisImage: false,
  };
}

function writeRunner() {
  const contents = `@echo off\r\nsetlocal EnableExtensions\r\nfltmc >nul 2>&1\r\nif errorlevel 1 (\r\n  powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%ComSpec%' -ArgumentList '/d /c ""%~f0""' -Verb RunAs -Wait"\r\n  exit /b 0\r\n)\r\nset "PAYLOAD=%TEMP%\\NexoOps-EmergencyFix2-%RANDOM%-%RANDOM%"\r\nmkdir "%PAYLOAD%" >nul 2>&1\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath '%~dp0package.zip' -DestinationPath '%PAYLOAD%' -Force"\r\nif errorlevel 1 exit /b %errorlevel%\r\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "%PAYLOAD%\\apply-emergencyfix2.ps1" -Payload "%PAYLOAD%\\payload"\r\nset "RC=%errorlevel%"\r\nif "%RC%"=="0" rmdir /s /q "%PAYLOAD%" >nul 2>&1\r\nexit /b %RC%\r\n`;
  writeFileSync(runner, contents, 'ascii');
}

function writeSed() {
  const target = outputExe;
  const source = buildDir;
  const sed = `[Version]\r\nClass=IEXPRESS\r\nSEDVersion=3\r\n[Options]\r\nPackagePurpose=InstallApp\r\nShowInstallProgramWindow=1\r\nHideExtractAnimation=1\r\nUseLongFileName=1\r\nInsideCompressed=1\r\nCAB_FixedSize=0\r\nCAB_ResvCodeSigning=0\r\nRebootMode=N\r\nRequireElevation=1\r\nInstallPrompt=%InstallPrompt%\r\nDisplayInstallProgram=%DisplayInstallProgram%\r\nFinishMessage=%FinishMessage%\r\nTargetName=${target}\r\nFriendlyName=Nexo Ops EmergencyFix2\r\nAppLaunched=run-emergencyfix2.cmd\r\nPostInstallCmd=<None>\r\nAdminQuietInstCmd=run-emergencyfix2.cmd\r\nUserQuietInstCmd=run-emergencyfix2.cmd\r\nSourceFiles=SourceFiles\r\n[SourceFiles]\r\nSourceFiles0=${source}\r\n[SourceFiles0]\r\n%FILE0%=\r\n%FILE1%=\r\n[Strings]\r\nInstallPrompt=Esta atualizacao aplica somente Orchestrator e Dashboard EmergencyFix2.\r\nDisplayInstallProgram=Aplicar Nexo Ops EmergencyFix2\r\nFinishMessage=Atualizacao finalizada. Verifique o log em ProgramData\\NexoOps\\logs.\r\nFILE0=run-emergencyfix2.cmd\r\nFILE1=package.zip\r\n`;
  writeFileSync(sedFile, sed, 'ascii');
}

async function main() {
  if (existsSync(outputExe)) fail(`O arquivo de saída já existe: ${outputExe}`);
  if (!existsSync(updateScript)) fail(`Script do updater ausente: ${updateScript}`);
  mkdirSync(payloadDir, { recursive: true });
  const images = tags.map(imageMetadata);
  console.log('Imagens confirmadas:', images.map((image) => `${image.tag} ${image.id}`).join(' | '));

  console.log('Exportando somente Orchestrator e Dashboard...');
  run('docker', ['save', '-o', imagesTar, ...tags]);
  await pipeline(createReadStream(imagesTar), createGzip({ level: 6 }), createWriteStream(imagesBundle));
  rmSync(imagesTar, { force: true });

  const manifest = buildManifest(images);
  writeFileSync(join(payloadDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  cpSync(updateScript, join(packageDir, 'apply-emergencyfix2.ps1'));
  writeRunner();

  // Validate the payload without touching Docker, Program Files, volumes or sessions.
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', updateScript, '-Payload', payloadDir, '-ValidateOnly']);

  const ps = `$ErrorActionPreference='Stop'; Compress-Archive -Path ${psQuote(join(packageDir, '*'))} -DestinationPath ${psQuote(packageZip)} -CompressionLevel Fastest -Force`;
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps]);
  writeSed();
  mkdirSync(outputDir, { recursive: true });
  run('C:\\Windows\\System32\\iexpress.exe', ['/N', '/Q', sedFile]);
  if (!existsSync(outputExe) || statSync(outputExe).size < 1024) fail('IExpress não gerou um executável válido.');

  const result = { file: outputExe, sizeBytes: statSync(outputExe).size, sha256: sha256(outputExe), version, images, payload: manifest };
  writeFileSync(join(outputDir, 'NexoOps-1.0.2-EmergencyFix2.validation.json'), JSON.stringify(result, null, 2) + '\n', 'utf8');
  console.log(JSON.stringify(result, null, 2));
  rmSync(buildDir, { recursive: true, force: true });
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exitCode = 1;
});

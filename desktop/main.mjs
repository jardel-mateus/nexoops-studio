import { app, BrowserWindow, dialog, ipcMain, Menu, shell, session, WebContentsView } from "electron";
import crypto from "node:crypto";
import { appendFileSync, createReadStream, createWriteStream, existsSync, mkdirSync } from "node:fs";
import { appendFile, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  clampWhatsAppViewBounds,
  isSafeExternalUrl,
  isWhatsAppWebNavigationUrl,
  isWhatsAppWebPermissionOrigin,
  normalizeWhatsAppSlotCode,
} from "./whatsapp-web-security.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const isPackaged = app.isPackaged;
const resourcesRoot = isPackaged ? process.resourcesPath : path.resolve(__dirname, "..");
const dataRoot = process.env.NEXO_DESKTOP_DATA_DIR
  ? path.resolve(process.env.NEXO_DESKTOP_DATA_DIR)
  : isPackaged
    ? path.join(process.env.ProgramData ?? "C:\\ProgramData", "NexoOps")
    : path.join(resourcesRoot, ".runtime-data");
const dataDir = path.join(dataRoot, "data");
const configDir = path.join(dataRoot, "config");
const envFile = path.join(configDir, ".env");
const pendingInstallationFile = path.join(dataRoot, "runtime", "installation-pending.json");
const runtimeImageMarkerFile = path.join(dataRoot, "runtime", "loaded-image-bundle.json");
const composeFile = path.join(resourcesRoot, "deploy", "docker-compose.desktop.yml");
const imageBundleFile = path.join(resourcesRoot, "deploy", "images", "nexoops-images.tar.gz");
const buildInfoFile = path.join(resourcesRoot, "deploy", "build-info.json");
const defaultImageVersion = "1.0.3-full-r1";
const bundledImages = [
  "postgres:16-alpine",
  "redis:7.4-alpine",
  `nexoops/dashboard:${defaultImageVersion}`,
  `nexoops/orchestrator:${defaultImageVersion}`,
];
let dockerCli = "docker";
let dashboardPort = Number(process.env.NEXO_DESKTOP_DASHBOARD_PORT ?? 3100);
let dashboardUrl = `http://127.0.0.1:${dashboardPort}`;
const projectName = process.env.NEXO_DESKTOP_PROJECT_NAME ?? "nexo-desktop";
const postgresVolumeName = process.env.NEXO_DESKTOP_POSTGRES_VOLUME_NAME ?? "nexo-desktop-postgres-data";
const redisVolumeName = process.env.NEXO_DESKTOP_REDIS_VOLUME_NAME ?? "nexo-desktop-redis-data";
const mainLogFile = path.join(dataRoot, "logs", "desktop-main.log");

let mainWindow;
let startupPromise;
let startupError = null;
let startupMode = "cold";
let startupStartedAt = 0;
let startupStage = "BOOT 01 main loaded";
const whatsappWebViews = new Map();
const whatsappWebPermissionGrants = new Map();
const configuredWhatsAppWebPartitions = new Set();
const maxCachedWhatsAppWebViews = 2;
let activeWhatsAppWebSlot = null;

function sanitizeDiagnostic(value) {
  return String(value)
    .replace(/(secret|token|password|cookie)\s*[=:]\s*[^\s,;]+/gi, "$1=<redacted>")
    .replace(/(authorization\s*:\s*bearer\s+)[^\s,;]+/gi, "$1<redacted>");
}

function appendMainLog(message) {
  try {
    mkdirSync(path.dirname(mainLogFile), { recursive: true });
    appendFileSync(mainLogFile, `[${new Date().toISOString()}] ${sanitizeDiagnostic(message)}\n`, "utf8");
  } catch {
    // Diagnostics must never prevent the application from starting.
  }
}

function setStartupStage(stage, details = "") {
  startupStage = stage;
  appendMainLog(`${stage}${details ? ` ${details}` : ""}`);
}

function earlyRuntimeDetails() {
  const readPath = (reader, fallback) => {
    try { return reader(); } catch { return fallback; }
  };
  return [
    "BOOT 01 main loaded",
    `version=${readPath(() => app.getVersion(), "unknown")}`,
    `execPath=${process.execPath}`,
    `cwd=${process.cwd()}`,
    `resourcesPath=${process.resourcesPath}`,
    `appPath=${readPath(() => app.getAppPath(), "unavailable")}`,
    `userData=${readPath(() => app.getPath("userData"), "unavailable")}`,
    `isPackaged=${isPackaged}`,
    `argv=${JSON.stringify(process.argv.map((value) => sanitizeDiagnostic(value)))}`,
    `configPath=${envFile}`,
    `composePath=${composeFile}`,
    `imageBundlePath=${imageBundleFile}`,
  ].join(" ");
}

appendMainLog(earlyRuntimeDetails());

process.on("uncaughtException", (error) => {
  appendMainLog(`uncaughtException stage=${startupStage} message=${error instanceof Error ? error.message : String(error)} stack=${error instanceof Error ? error.stack ?? "" : ""}`);
  if (mainWindow && !mainWindow.isDestroyed()) {
    void setSplashError("Nexo Ops não conseguiu iniciar. Abra Diagnóstico para consultar o log.");
    mainWindow.show();
  }
});

process.on("unhandledRejection", (reason) => {
  appendMainLog(`unhandledRejection stage=${startupStage} reason=${reason instanceof Error ? reason.stack ?? reason.message : String(reason)}`);
  if (mainWindow && !mainWindow.isDestroyed()) {
    void setSplashError("Nexo Ops encontrou um erro inesperado. Abra Diagnóstico para consultar o log.");
    mainWindow.show();
  }
});

async function appendDesktopLog(message) {
  appendMainLog(message);
  try {
    const logDir = path.join(dataRoot, "logs");
    await mkdir(logDir, { recursive: true });
    await appendFile(path.join(logDir, "desktop.log"), `[${new Date().toISOString()}] ${message}\n`, "utf8");
  } catch {
    // Startup diagnostics must never prevent the app from opening.
  }
}

function randomBase64(bytes) {
  return crypto.randomBytes(bytes).toString("base64");
}

function passwordHash(password) {
  const iterations = 310000;
  const salt = crypto.randomBytes(16);
  const derived = crypto.pbkdf2Sync(password, salt, iterations, 32, "sha256");
  return `pbkdf2-sha256:${iterations}:${salt.toString("base64")}:${derived.toString("base64")}`;
}

async function ensureDesktopConfig() {
  try {
    const buildInfo = JSON.parse(await readFile(buildInfoFile, "utf8"));
    if (buildInfo?.version === defaultImageVersion) {
      process.env.NEXOOPS_BUILD_COMMIT = typeof buildInfo.commit === "string" ? buildInfo.commit : "unknown";
      process.env.NEXOOPS_BUILD_TIMESTAMP = typeof buildInfo.builtAt === "string" ? buildInfo.builtAt : "unknown";
    }
  } catch {
    // Development and recovery builds may omit the optional release fingerprint.
  }
  await mkdir(configDir, { recursive: true });
  await mkdir(dataDir, { recursive: true });
  await mkdir(path.join(dataRoot, "backups"), { recursive: true });
  await mkdir(path.join(dataRoot, "runtime"), { recursive: true });
  await mkdir(path.join(dataRoot, "logs"), { recursive: true });
  await Promise.all([
    path.join(dataDir, "postgres"),
    path.join(dataDir, "redis"),
    path.join(dataDir, "media"),
    path.join(dataDir, "whatsapp"),
    path.join(dataDir, "logs"),
    path.join(dataDir, "ai-models"),
  ].map((directory) => mkdir(directory, { recursive: true })));
  if (existsSync(envFile)) {
    const original = await readFile(envFile, "utf8");
    const lines = original.split(/\r?\n/);
    const versionLine = lines.findIndex((line) => line.startsWith("NEXOOPS_IMAGE_VERSION="));
    const currentVersion = versionLine >= 0 ? lines[versionLine].slice("NEXOOPS_IMAGE_VERSION=".length).trim() : "";
    if (currentVersion !== defaultImageVersion) {
      if (versionLine >= 0) lines[versionLine] = `NEXOOPS_IMAGE_VERSION=${defaultImageVersion}`;
      else lines.push(`NEXOOPS_IMAGE_VERSION=${defaultImageVersion}`);
      const newline = original.includes("\r\n") ? "\r\n" : "\n";
      const tempFile = `${envFile}.upgrade-${process.pid}`;
      await writeFile(tempFile, lines.join(newline), { encoding: "utf8", flag: "wx", mode: 0o600 });
      try {
        await rename(tempFile, envFile);
      } catch (error) {
        await unlink(tempFile).catch(() => undefined);
        throw error;
      }
      await appendDesktopLog(`runtime image version migrated ${currentVersion || "unset"}->${defaultImageVersion}`);
    }
    return;
  }
  const adminPassword = `Nexo-${randomBase64(30).replaceAll("+", "A").replaceAll("/", "B").replaceAll("=", "").slice(0, 24)}`;
  const desktopSecret = randomBase64(48);
  const postgresPassword = crypto.randomBytes(32).toString("hex");
  const normalizedDataDir = dataDir.replaceAll("\\", "/");
  const lines = [
    "POSTGRES_DB=orchestrator",
    "POSTGRES_USER=orchestrator",
    `POSTGRES_PASSWORD=${postgresPassword}`,
    `API_TOKEN=${randomBase64(48)}`,
    `SESSION_ENCRYPTION_KEY=${randomBase64(32)}`,
    `DASHBOARD_SESSION_SECRET=${randomBase64(48)}`,
    `DASHBOARD_ADMIN_PASSWORD_HASH=${passwordHash(adminPassword)}`,
    `DESKTOP_BOOTSTRAP_SECRET=${desktopSecret}`,
    `NEXOOPS_IMAGE_VERSION=${defaultImageVersion}`,
    "NEXO_DESKTOP_MODE=true",
    `NEXO_DESKTOP_DATA_DIR=${normalizedDataDir}`,
    `NEXO_DESKTOP_DASHBOARD_PORT=${dashboardPort}`,
  ];
  await writeFile(envFile, `${lines.join("\n")}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
}

async function registerInstallationResume(reason) {
  await mkdir(path.dirname(pendingInstallationFile), { recursive: true });
  await writeFile(pendingInstallationFile, JSON.stringify({ reason, createdAt: new Date().toISOString() }), "utf8");
  if (!isPackaged) return;
  try {
    const resumeCommand = `"${process.execPath}" --resume-installation`;
    await runProcess("reg.exe", [
      "ADD",
      "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce",
      "/v",
      "NexoOpsSetupResume",
      "/t",
      "REG_SZ",
      "/d",
      resumeCommand,
      "/f",
    ], 15000);
    await appendDesktopLog(`installation resume registered reason=${reason}`);
  } catch (error) {
    await appendDesktopLog(`installation resume registration unavailable reason=${reason} error=${error instanceof Error ? error.message : String(error)}`);
  }
}

async function clearInstallationResume() {
  try {
    await unlink(pendingInstallationFile);
  } catch {
    // No pending installation marker is the normal daily-start state.
  }
  if (!isPackaged) return;
  try {
    await runProcess("reg.exe", [
      "DELETE",
      "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\RunOnce",
      "/v",
      "NexoOpsSetupResume",
      "/f",
    ], 15000);
  } catch {
    // RunOnce is consumed by Windows after the first resumed launch.
  }
}

async function readDesktopConfigValue(name) {
  const text = await readFile(envFile, "utf8");
  const line = text.split(/\r?\n/).find((value) => value.startsWith(`${name}=`));
  return line?.slice(name.length + 1).trim() || "";
}

async function loadDesktopRuntimeConfig() {
  const configuredPort = Number(await readDesktopConfigValue("NEXO_DESKTOP_DASHBOARD_PORT"));
  if (Number.isInteger(configuredPort) && configuredPort >= 1 && configuredPort <= 65535) {
    dashboardPort = configuredPort;
    dashboardUrl = `http://127.0.0.1:${dashboardPort}`;
  }
  await appendDesktopLog(`runtime config loaded dashboard=${dashboardUrl}`);
}

async function readDesktopSecret() {
  const value = await readDesktopConfigValue("DESKTOP_BOOTSTRAP_SECRET");
  if (!value) throw new Error("Segredo de bootstrap do Desktop não configurado.");
  return value;
}

function runDocker(argumentsList, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    // `NEXO_DESKTOP_DATA_DIR` is a runtime-root hint for Electron, while the
    // compose file expects it to point at the data directory itself. Keep the
    // child Docker process deterministic even when the launcher supplied the
    // parent runtime root through the environment.
    const dockerEnv = {
      ...process.env,
      NEXO_DESKTOP_DATA_DIR: dataDir.replaceAll("\\", "/"),
    };
    const child = spawn(dockerCli, argumentsList, { cwd: resourcesRoot, env: dockerEnv, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Docker não respondeu em ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error((stderr || stdout || `docker terminou com código ${code}`).trim()));
    });
  });
}

function dockerCandidates() {
  return [
    process.env.NEXO_DOCKER_CLI,
    path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Docker", "Docker", "resources", "bin", "docker.exe"),
    path.join(process.env.ProgramData ?? "C:\\ProgramData", "DockerDesktop", "version-bin", "docker.exe"),
    path.join(process.env.LOCALAPPDATA ?? "", "Docker", "resources", "bin", "docker.exe"),
    "docker",
  ].filter(Boolean);
}

async function resolveDockerCli() {
  for (const candidate of dockerCandidates()) {
    const previous = dockerCli;
    dockerCli = candidate;
    try {
      await runDocker(["--version"], 10000);
      await appendDesktopLog(`docker cli resolved path=${candidate}`);
      return candidate;
    } catch {
      dockerCli = previous;
    }
  }
  dockerCli = "docker";
  throw new Error("Docker CLI não encontrado.");
}

function runProcess(command, argumentsList, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, argumentsList, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${command} não respondeu em ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error((stderr || stdout || `${command} terminou com código ${code}`).trim()));
    });
  });
}

async function checkWindowsVirtualization() {
  try {
    const value = await runProcess("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "(Get-CimInstance Win32_Processor | Select-Object -ExpandProperty VirtualizationFirmwareEnabled) -join ','"], 15000);
    if (/false/i.test(value)) {
      throw new Error("A virtualização do computador está desativada e precisa ser habilitada.");
    }
    await appendDesktopLog(`virtualization probe=${value || "unknown"}`);
  } catch (error) {
    if (error instanceof Error && error.message.includes("virtualização")) throw error;
    await appendDesktopLog("virtualization probe unavailable; continuing with Docker Desktop prerequisite checks");
  }
}

async function ensureWslBackend() {
  try {
    const status = await runProcess("wsl.exe", ["--status"], 15000);
    await appendDesktopLog(`wsl backend status=${status.replace(/\s+/g, " ").slice(0, 300)}`);
  } catch {
    await appendDesktopLog("wsl backend not ready; requesting supported WSL installation");
    try {
      await runProcess("wsl.exe", ["--install", "--no-distribution"], 120000);
    } catch (error) {
      throw new Error(`Não foi possível preparar o WSL2 automaticamente: ${error instanceof Error ? error.message : String(error)}`);
    }
    await registerInstallationResume("wsl-reboot-required");
    throw new Error("É necessário reiniciar o computador para concluir a preparação do WSL2.");
  }
}

async function downloadDockerInstaller(destination) {
  const url = "https://desktop.docker.com/win/main/amd64/Docker%20Desktop%20Installer.exe";
  await setSplashStatus("orchestrator", "baixando mecanismo…", false);
  await appendDesktopLog(`docker installer download started url=${url}`);
  const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15 * 60 * 1000) });
  if (!response.ok || !response.body) throw new Error(`Não foi possível baixar o Docker Desktop (HTTP ${response.status}).`);
  const expected = Number(response.headers.get("content-length") ?? 0);
  const output = createWriteStream(destination, { flags: "w" });
  let received = 0;
  try {
    for await (const chunk of response.body) {
      output.write(chunk);
      received += chunk.length;
      if (expected > 0) await setSplashStatus("orchestrator", `baixando mecanismo ${Math.round(received / expected * 100)}%`, false);
    }
  } finally {
    output.end();
    await once(output, "close").catch(() => undefined);
  }
  await appendDesktopLog(`docker installer download completed bytes=${received}`);
}

async function installDockerDesktop() {
  await checkWindowsVirtualization();
  await ensureWslBackend();
  const installerPath = path.join(dataRoot, "runtime", "DockerDesktopInstaller.exe");
  await mkdir(path.dirname(installerPath), { recursive: true });
  if (!existsSync(installerPath)) await downloadDockerInstaller(installerPath);
  await setSplashStatus("orchestrator", "instalando mecanismo…", false);
  await appendDesktopLog("launching official Docker Desktop installer; elevation may be requested by Windows");
  const result = await new Promise((resolve, reject) => {
    const child = spawn(installerPath, ["install", "--quiet", "--accept-license"], { windowsHide: false, stdio: "ignore" });
    child.on("error", reject);
    child.on("close", (code) => resolve(code ?? 1));
  });
  if (result !== 0 && result !== 3010) throw new Error(`A instalação do Docker Desktop terminou com código ${result}.`);
  if (result === 3010) {
    await registerInstallationResume("docker-reboot-required");
    throw new Error("É necessário reiniciar o computador para continuar a instalação do Nexo Ops.");
  }
  await appendDesktopLog("official Docker Desktop installer completed");
}

async function inspectBundledImages() {
  const missing = [];
  for (const image of bundledImages) {
    try {
      await runDocker(["image", "inspect", image], 30000);
    } catch {
      missing.push(image);
    }
  }
  return missing;
}

async function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

async function bundledImageIdentity() {
  let buildInfo = {};
  try {
    buildInfo = JSON.parse(await readFile(buildInfoFile, "utf8"));
  } catch {
    // Older development packages may not include build-info.json.
  }
  return [
    defaultImageVersion,
    typeof buildInfo.commit === "string" ? buildInfo.commit : "unknown",
    typeof buildInfo.builtAt === "string" ? buildInfo.builtAt : "unknown",
  ].join("|");
}

async function loadedImageMarkerMatches(identity) {
  try {
    const marker = JSON.parse(await readFile(runtimeImageMarkerFile, "utf8"));
    return marker?.identity === identity;
  } catch {
    return false;
  }
}

async function markBundledImagesReady(identity) {
  await mkdir(path.dirname(runtimeImageMarkerFile), { recursive: true });
  await writeFile(runtimeImageMarkerFile, JSON.stringify({
    version: defaultImageVersion,
    identity,
    markedAt: new Date().toISOString(),
  }, null, 2), { encoding: "utf8", mode: 0o600 });
}

async function verifiedUsbRuntimeBundle() {
  const releaseDir = process.env.NEXOOPS_USB_RELEASE_DIR;
  if (!releaseDir) return null;
  const manifestPath = path.join(path.resolve(releaseDir), "release-manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const expectedBundleName = `NexoOps-Runtime-Images-${defaultImageVersion}.tar`;
  const descriptor = manifest?.runtimeBundle;
  if (manifest?.version !== defaultImageVersion || descriptor?.fileName !== expectedBundleName || !/^[a-f0-9]{64}$/i.test(String(descriptor?.sha256 ?? ""))) {
    throw new Error("O manifesto e o runtime bundle do pendrive não correspondem a esta versão do Nexo Ops.");
  }
  const expectedImages = {
    dashboard: `nexoops/dashboard:${defaultImageVersion}`,
    orchestrator: `nexoops/orchestrator:${defaultImageVersion}`,
    postgres: "postgres:16-alpine",
    redis: "redis:7.4-alpine",
  };
  for (const [name, tag] of Object.entries(expectedImages)) {
    if (manifest?.images?.[name] !== tag) throw new Error(`A imagem ${name} do manifesto não corresponde à release ${defaultImageVersion}.`);
  }
  const bundlePath = path.join(path.resolve(releaseDir), expectedBundleName);
  const actualHash = await sha256File(bundlePath);
  if (actualHash.toLowerCase() !== String(descriptor.sha256).toLowerCase()) {
    throw new Error("A verificação SHA-256 do runtime bundle falhou. Nenhuma imagem Docker foi carregada.");
  }
  return bundlePath;
}

function runDockerLoad(bundleFile) {
  return new Promise((resolve, reject) => {
    const child = spawn(dockerCli, ["load", "--input", bundleFile], {
      cwd: resourcesRoot,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let errorOutput = "";
    child.stdout.on("data", (chunk) => { output += chunk.toString(); });
    child.stderr.on("data", (chunk) => { errorOutput += chunk.toString(); });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(output.trim());
      else reject(new Error((errorOutput || output || `docker load terminou com código ${code}`).trim()));
    });
  });
}

async function ensureBundledImages() {
  setStartupStage("BOOT 06 images check");
  const identity = await bundledImageIdentity();
  const missing = await inspectBundledImages();
  const markerMatches = await loadedImageMarkerMatches(identity);
  if (missing.length === 0 && markerMatches) {
    await appendDesktopLog("bundled images already available for this bundle; skipped docker load");
    return { identity, forceRecreate: false };
  }
  const usbBundleFile = await verifiedUsbRuntimeBundle();
  const bundleFile = usbBundleFile ?? imageBundleFile;
  if (!existsSync(bundleFile)) {
    throw new Error("O bundle de imagens do Nexo não foi encontrado na instalação.");
  }
  await setSplashStatus("orchestrator", "preparando serviços…", false);
  const reason = missing.length > 0 ? `missing=${missing.length}` : "bundle identity changed";
  await appendDesktopLog(`loading bundled images reason=${reason} bundle=${bundleFile}`);
  const output = await runDockerLoad(bundleFile);
  await appendDesktopLog(`docker load completed output=${output.slice(0, 300)}`);
  const remaining = await inspectBundledImages();
  if (remaining.length > 0) throw new Error(`Imagens Docker ausentes após o carregamento: ${remaining.join(", ")}`);
  return { identity, forceRecreate: true };
}

function composeArgs(...rest) {
  return ["compose", "--project-name", projectName, "--env-file", envFile, "-f", composeFile, ...rest];
}

function parseComposeRows(output) {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
}

async function composeSnapshot() {
  try {
    return parseComposeRows(await runDocker(composeArgs("ps", "--all", "--format", "json"), 30000));
  } catch {
    return [];
  }
}

async function ensureDockerVolume(volumeName) {
  try {
    await runDocker(["volume", "inspect", volumeName], 30000);
  } catch {
    await runDocker(["volume", "create", volumeName], 30000);
  }
}

async function dockerVolumeHasData(volumeName, checkCommand) {
  try {
    await runDocker([
      "run", "--rm", "--entrypoint", "/bin/sh",
      "-v", `${volumeName}:/to`,
      "postgres:16-alpine", "-lc", checkCommand,
    ], 30000);
    return true;
  } catch {
    return false;
  }
}

async function copyBindDataIntoVolume({ volumeName, sourceDir, checkPath, owner }) {
  if (!existsSync(checkPath)) return false;
  await ensureDockerVolume(volumeName);
  if (await dockerVolumeHasData(volumeName, 'test -f /to/PG_VERSION || test -n "$(find /to -mindepth 1 -maxdepth 1 -print -quit)"')) return false;
  const copyScript = [
    "set -eu",
    "cp -a /from/. /to/",
    `chown -R ${owner} /to`,
  ].join("\n");
  await runDocker([
    "run", "--rm", "--user", "0:0", "--entrypoint", "/bin/sh",
    "-v", `${sourceDir}:/from`,
    "-v", `${volumeName}:/to`,
    "postgres:16-alpine", "-lc", copyScript,
  ], 10 * 60 * 1000);
  return true;
}

/**
 * Existing releases used Windows bind mounts for PostgreSQL and Redis.  Keep
 * their data, but move it once into Docker-managed volumes so Linux file
 * ownership/rename semantics are restored without resetting the database.
 */
async function migrateLegacyBindData(rows) {
  const postgresSource = path.join(dataDir, "postgres");
  const redisSource = path.join(dataDir, "redis");
  const postgresNeedsCopy = existsSync(path.join(postgresSource, "PG_VERSION")) && !(await dockerVolumeHasData(postgresVolumeName, "test -f /to/PG_VERSION"));
  const redisNeedsCopy = existsSync(redisSource) && !(await dockerVolumeHasData(redisVolumeName, 'test -n "$(find /to -mindepth 1 -maxdepth 1 -print -quit)"'));
  if (!postgresNeedsCopy && !redisNeedsCopy) {
    await ensureDockerVolume(postgresVolumeName);
    await ensureDockerVolume(redisVolumeName);
    return;
  }
  if (rows.length > 0) await runDocker(composeArgs("stop", "postgres", "redis"), 120000).catch(() => undefined);
  if (postgresNeedsCopy) {
    await copyBindDataIntoVolume({
      volumeName: postgresVolumeName,
      sourceDir: postgresSource,
      checkPath: path.join(postgresSource, "PG_VERSION"),
      owner: "70:70",
    });
    await appendDesktopLog(`migrated legacy PostgreSQL bind data into Docker volume ${postgresVolumeName}`);
  } else await ensureDockerVolume(postgresVolumeName);
  if (redisNeedsCopy) {
    await copyBindDataIntoVolume({
      volumeName: redisVolumeName,
      sourceDir: redisSource,
      checkPath: redisSource,
      owner: "999:1000",
    });
    await appendDesktopLog(`migrated legacy Redis bind data into Docker volume ${redisVolumeName}`);
  } else await ensureDockerVolume(redisVolumeName);
}

/**
 * PostgreSQL keeps two tiny logical-replication checkpoint files below
 * pg_logical.  On Windows bind mounts can preserve an ACL that prevents the
 * checkpointer from replacing one of them after an interrupted shutdown.  Do
 * not touch a healthy database; when the official log proves this exact
 * failure, stop only postgres, copy the files to the Nexo backup directory,
 * and let PostgreSQL recreate them on its next start.
 */
async function repairPostgresRecovery(rows) {
  const postgres = rows.find((row) => String(row.Service ?? "").toLowerCase() === "postgres");
  if (!postgres) return;
  const state = String(postgres.State ?? "").toLowerCase();
  const health = String(postgres.Health ?? "").toLowerCase();
  if (state === "running" && health === "healthy") return;
  let logs = "";
  try {
    logs = await runDocker(composeArgs("logs", "--no-color", "--tail", "160", "postgres"), 30000);
  } catch {
    return;
  }
  if (!/replorigin_checkpoint/i.test(logs) || !/permission denied/i.test(logs)) return;

  const postgresData = path.join(dataDir, "postgres");
  if (!existsSync(path.join(postgresData, "PG_VERSION"))) return;
  const backupDir = path.join(dataRoot, "backups", "postgres-recovery");
  await mkdir(backupDir, { recursive: true });
  await runDocker(composeArgs("stop", "postgres"), 120000).catch(() => undefined);
  const stamp = new Date().toISOString().replace(/[^0-9]/g, "");
  const repairScript = [
    "set -eu",
    "for file in /data/pg_logical/replorigin_checkpoint /data/pg_logical/replorigin_checkpoint.tmp; do",
    '  if [ -f "$file" ]; then',
    `    base=$(basename "$file"); cp -p "$file" "/backup/${stamp}-$base"; rm -f "$file";`,
    "  fi",
    "done",
  ].join("\n");
  await runDocker([
    "run", "--rm", "--user", "0:0", "--entrypoint", "/bin/sh",
    "-v", `${postgresData}:/data`,
    "-v", `${backupDir}:/backup`,
    "postgres:16-alpine", "-lc", repairScript,
  ], 120000);
  await appendDesktopLog(`postgres recovery checkpoint repaired; backup=${backupDir}`);
}

function composeIsHealthy(rows) {
  const required = new Set(["postgres", "redis", "orchestrator", "dashboard"]);
  const dashboard = rows.find((row) => String(row.Service ?? "").toLowerCase() === "dashboard");
  const dashboardPortReady = String(dashboard?.Ports ?? "").includes(`127.0.0.1:${dashboardPort}->3000`);
  return dashboardPortReady && required.size === rows.length && rows.every((row) => {
    const state = String(row.State ?? "").toLowerCase();
    const health = String(row.Health ?? "").toLowerCase();
    return required.has(String(row.Service ?? "").toLowerCase()) && state === "running" && health === "healthy";
  });
}

function composeUsesBundledImages(rows) {
  const expected = new Map([
    ["postgres", "postgres:16-alpine"],
    ["redis", "redis:7.4-alpine"],
    ["orchestrator", `nexoops/orchestrator:${defaultImageVersion}`],
    ["dashboard", `nexoops/dashboard:${defaultImageVersion}`],
  ]);
  return rows.every((row) => expected.get(String(row.Service ?? "").toLowerCase()) === String(row.Image ?? ""));
}

async function setSplashStatus(id, value, ready = false) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const safeId = JSON.stringify(id);
  const safeValue = JSON.stringify(value);
  await mainWindow.webContents.executeJavaScript(`window.setStatus?.(${safeId}, ${safeValue}, ${ready});`, true).catch(() => undefined);
}

async function setSplashError(message) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  await mainWindow.webContents.executeJavaScript(`window.showError?.(${JSON.stringify(message)});`, true).catch(() => undefined);
}

async function ensureDocker() {
  await setSplashStatus("postgres", "verificando…", false);
  setStartupStage("BOOT 06 docker detection");
  const startedAt = Date.now();
  let cliAvailable = true;
  try {
    await resolveDockerCli();
  } catch {
    cliAvailable = false;
  }
  try {
    await runDocker(["info"], 30000);
    await appendDesktopLog(`docker READY in ${Date.now() - startedAt}ms`);
    return;
  } catch {
    const candidates = [
      path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Docker", "Docker", "Docker Desktop.exe"),
      path.join(process.env.LOCALAPPDATA ?? "", "Docker", "Docker Desktop.exe"),
    ];
    const candidate = candidates.find((value) => value && existsSync(value));
    if (candidate) {
      await appendDesktopLog(`docker INSTALLED_BUT_STOPPED candidate=${candidate}`);
      try {
        spawn(candidate, [], { detached: true, windowsHide: true, stdio: "ignore" }).unref();
        await appendDesktopLog("Docker Desktop was not ready; launch requested.");
      } catch {
        // The final error below remains actionable without exposing host details in the UI.
      }
      try { await resolveDockerCli(); } catch { /* Docker Desktop may still be installing its CLI. */ }
    }
    if (!cliAvailable && !candidate) {
      await appendDesktopLog("docker NOT_INSTALLED; preparing official Docker Desktop installer");
      await installDockerDesktop();
      await resolveDockerCli();
      const installationDeadline = Date.now() + 180000;
      while (Date.now() < installationDeadline) {
        try {
          await runDocker(["info"], 5000);
          await appendDesktopLog(`docker READY after installation in ${Date.now() - startedAt}ms`);
          return;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
      }
      throw new Error("O Docker Desktop foi instalado, mas o mecanismo ainda não respondeu. Reinicie o Windows se solicitado.");
    }
    if (cliAvailable && !candidate) {
      await appendDesktopLog("docker BROKEN: cli exists but Docker Engine/Desktop is unavailable");
    }
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      try {
        if (!cliAvailable) await resolveDockerCli();
        await runDocker(["info"], 5000);
        await appendDesktopLog(`docker became available in ${Date.now() - startedAt}ms`);
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    throw new Error("Não foi possível iniciar os serviços internos. Verifique se o mecanismo de containers está instalado.");
  }
}

async function refreshComposeStatus() {
  try {
    const rows = await composeSnapshot();
    for (const row of rows) {
      const id = String(row.Service ?? "").toLowerCase();
      const health = String(row.Health ?? row.State ?? "").toLowerCase();
      const label = health.includes("healthy") ? "Online" : health || "iniciando…";
      await setSplashStatus(id, label, health.includes("healthy"));
    }
  } catch {
    // The health endpoint below remains the authoritative startup check.
  }
}

async function startCompose(forceRecreate = false) {
  setStartupStage("BOOT 07 compose located", `path=${composeFile}`);
  const startedAt = Date.now();
  const existing = await composeSnapshot();
  if (!forceRecreate && composeIsHealthy(existing) && composeUsesBundledImages(existing)) {
    startupMode = "warm";
    await appendDesktopLog(`compose already healthy after ${Date.now() - startedAt}ms; skipped start/rebuild/migrations`);
    await refreshComposeStatus();
    return;
  }
  startupMode = "cold";
  const existingDashboard = existing.find((row) => String(row.Service ?? "").toLowerCase() === "dashboard");
  const portMismatch = existingDashboard && !String(existingDashboard.Ports ?? "").includes(`127.0.0.1:${dashboardPort}->3000`);
  if (!forceRecreate && existing.length > 0 && !portMismatch && composeUsesBundledImages(existing)) {
    try {
      await runDocker(composeArgs("start"), 10 * 60 * 1000);
      await appendDesktopLog(`compose containers existed; resumed with start in ${Date.now() - startedAt}ms`);
    } catch {
      await runDocker(composeArgs("up", "-d"), 10 * 60 * 1000);
      await appendDesktopLog(`compose start failed; reconciled with up -d in ${Date.now() - startedAt}ms`);
    }
  } else {
    const reason = forceRecreate
      ? "runtime images refreshed"
      : (portMismatch ? "compose port mismatch" : (existing.length > 0 ? "image version changed" : "compose created from scratch"));
    await runDocker(composeArgs("up", "-d", ...(existing.length > 0 || forceRecreate ? ["--force-recreate"] : [])), 10 * 60 * 1000);
    await appendDesktopLog(`${reason}; reconciled with bundled images in ${Date.now() - startedAt}ms`);
  }
  await refreshComposeStatus();
}

async function waitForDashboard() {
  setStartupStage("BOOT 10 services check");
  const timeoutMs = startupMode === "warm" ? 30000 : 180000;
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  const loggedHealth = new Set();
  while (Date.now() < deadline) {
    const rows = await composeSnapshot();
    for (const row of rows) {
      const service = String(row.Service ?? "").toLowerCase();
      const health = String(row.Health ?? "").toLowerCase();
      if (health === "healthy" && !loggedHealth.has(service)) {
        loggedHealth.add(service);
        await appendDesktopLog(`${service} healthy in ${Date.now() - startedAt}ms`);
      }
    }
    try {
      const response = await fetch(`${dashboardUrl}/api/health`, { signal: AbortSignal.timeout(4000) });
      if (response.ok) {
        await setSplashStatus("postgres", "Online", true);
        await setSplashStatus("redis", "Online", true);
        await setSplashStatus("orchestrator", "Online", true);
        await setSplashStatus("dashboard", "Online", true);
        await appendDesktopLog(`dashboard /api/health ready in ${Date.now() - startedAt}ms (${startupMode} start)`);
        return;
      }
    } catch {
      // Continue polling while containers finish migrations and seed.
    }
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
  throw new Error("A interface não ficou pronta dentro do tempo esperado. Abra Diagnóstico para consultar os detalhes.");
}

async function reconcileBootstrapStack() {
  await appendDesktopLog("bootstrap returned HTTP 401; reconciling the Desktop compose stack from the persisted config before one retry");
  startupMode = "cold";
  await runDocker(composeArgs("up", "-d"), 10 * 60 * 1000);
  await waitForDashboard();
}

async function bootstrapSession(allowReconcile = true) {
  setStartupStage("BOOT 11 auth");
  const secret = await readDesktopSecret();
  const bootstrapUrl = `${dashboardUrl}/api/desktop/bootstrap-auth`;
  await appendDesktopLog(`bootstrap request url=${bootstrapUrl} method=POST headers=content-type,x-nexo-desktop body={secret:present,length:${secret.length}}`);
  const response = await fetch(`${dashboardUrl}/api/desktop/bootstrap-auth`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-nexo-desktop": "electron" },
    body: JSON.stringify({ secret }),
    signal: AbortSignal.timeout(10000),
  });
  const responseBody = await response.text();
  let safeResponseBody = responseBody ? `<non-json length=${responseBody.length}>` : "<empty>";
  try {
    const parsed = JSON.parse(responseBody);
    safeResponseBody = JSON.stringify({
      ...(typeof parsed.error === "string" ? { error: parsed.error } : {}),
      ...(typeof parsed.authenticated === "boolean" ? { authenticated: parsed.authenticated } : {}),
    });
  } catch {
    // Never copy an unexpected response body into the local diagnostic log.
  }
  await appendDesktopLog(`bootstrap response url=${bootstrapUrl} status=${response.status} body=${safeResponseBody}`);
  if (response.status === 401 && allowReconcile) {
    await reconcileBootstrapStack();
    return bootstrapSession(false);
  }
  if (!response.ok) throw new Error(`Não foi possível autenticar o Desktop automaticamente (HTTP ${response.status}).`);
  const cookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [response.headers.get("set-cookie") ?? ""];
  const header = cookies.find((value) => value.startsWith("nexo_admin_session="));
  const value = header?.split(";", 1)[0]?.slice("nexo_admin_session=".length);
  if (!value) throw new Error("O bootstrap-auth não devolveu uma sessão segura.");
  const secure = new URL(dashboardUrl).protocol === "https:";
  await session.defaultSession.cookies.set({ url: dashboardUrl, name: "nexo_admin_session", value, path: "/", httpOnly: true, sameSite: "strict", secure });
  await appendDesktopLog(`bootstrap cookie stored name=nexo_admin_session host=${new URL(dashboardUrl).hostname} path=/ httpOnly=true sameSite=strict secure=${secure}`);
}

async function startServicesAndOpen() {
  startupError = null;
  startupStartedAt = Date.now();
  await appendDesktopLog(`startup begin resourcesRoot=${resourcesRoot} compose=${composeFile} dashboard=${dashboardUrl}`);
  try {
    await ensureDesktopConfig();
    setStartupStage("BOOT 05 config initialized", `path=${envFile}`);
    await loadDesktopRuntimeConfig();
    await ensureDocker();
    const imageState = await ensureBundledImages();
    const existingCompose = await composeSnapshot();
    await migrateLegacyBindData(existingCompose);
    await repairPostgresRecovery(existingCompose);
    await startCompose(imageState.forceRecreate);
    await waitForDashboard();
    await markBundledImagesReady(imageState.identity);
    await bootstrapSession();
    await clearInstallationResume();
    setStartupStage("BOOT 12 main window");
    await mainWindow.loadURL(dashboardUrl);
    mainWindow.show();
    setStartupStage("BOOT 13 dashboard loaded", `url=${dashboardUrl}`);
    await appendDesktopLog(`startup complete: dashboard loaded and window shown in ${Date.now() - startupStartedAt}ms`);
    if (process.env.NEXO_DESKTOP_DEVTOOLS === "true") mainWindow.webContents.openDevTools({ mode: "detach" });
  } catch (error) {
    startupError = error instanceof Error ? error.message : "Falha desconhecida na inicialização.";
    await appendDesktopLog(`startup failed: ${startupError}`);
    await setSplashError(startupError);
    mainWindow.show();
  }
}

function allowedUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.origin === dashboardUrl;
  } catch {
    return false;
  }
}

function isTrustedDashboardSender(event) {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return false;
  return allowedUrl(event.senderFrame?.url ?? "");
}

function reportWhatsAppWebStatus(entry, status, message) {
  entry.status = status;
  if (!mainWindow || mainWindow.isDestroyed() || activeWhatsAppWebSlot !== entry.slotCode) return;
  mainWindow.webContents.send("whatsapp-web:status", { slotCode: entry.slotCode, status, message });
}

function destroyWhatsAppWebView(slotCode) {
  const entry = whatsappWebViews.get(slotCode);
  if (!entry) return;
  whatsappWebViews.delete(slotCode);
  if (activeWhatsAppWebSlot === slotCode) activeWhatsAppWebSlot = null;
  try {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(entry.view);
  } catch {
    // Window teardown may already have detached the child view.
  }
  try {
    if (!entry.view.webContents.isDestroyed()) entry.view.webContents.destroy();
  } catch {
    // Closing a remote renderer must not prevent application shutdown.
  }
  appendMainLog(`whatsapp web view destroyed slot=${slotCode} partition=${entry.partition}`);
}

function destroyAllWhatsAppWebViews() {
  for (const slotCode of [...whatsappWebViews.keys()]) destroyWhatsAppWebView(slotCode);
}

function hideWhatsAppWebView(slotCode) {
  const entry = whatsappWebViews.get(slotCode);
  if (!entry || activeWhatsAppWebSlot !== slotCode) return false;
  entry.view.setVisible(false);
  activeWhatsAppWebSlot = null;
  appendMainLog(`whatsapp web view suspended slot=${slotCode} partition=${entry.partition}`);
  return true;
}

function configureWhatsAppWebSession(slotCode, partition) {
  const webSession = session.fromPartition(partition, { cache: true });
  if (configuredWhatsAppWebPartitions.has(partition)) return webSession;

  const permissionGrants = new Set();
  whatsappWebPermissionGrants.set(partition, permissionGrants);
  webSession.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const entry = whatsappWebViews.get(slotCode);
    if (!entry || entry.view.webContents !== webContents || activeWhatsAppWebSlot !== slotCode) return false;
    if (permission !== "media" || details?.isMainFrame === false) return false;
    const origin = details?.securityOrigin ?? requestingOrigin;
    if (!isWhatsAppWebPermissionOrigin(origin)) return false;
    const mediaTypes = Array.isArray(details?.mediaTypes) ? details.mediaTypes : [];
    return mediaTypes.length > 0 && mediaTypes.every((mediaType) => permissionGrants.has(mediaType));
  });
  webSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const entry = whatsappWebViews.get(slotCode);
    const origin = details?.securityOrigin ?? details?.requestingUrl ?? "";
    const mediaTypes = Array.isArray(details?.mediaTypes)
      ? [...new Set(details.mediaTypes.filter((mediaType) => mediaType === "audio" || mediaType === "video"))]
      : [];
    if (
      !entry || entry.view.webContents !== webContents || activeWhatsAppWebSlot !== slotCode ||
      permission !== "media" || details?.isMainFrame !== true ||
      !isWhatsAppWebPermissionOrigin(origin) || mediaTypes.length === 0
    ) {
      callback(false);
      return;
    }

    if (mediaTypes.every((mediaType) => permissionGrants.has(mediaType))) {
      callback(true);
      return;
    }

    const requestedDevices = mediaTypes.map((mediaType) => mediaType === "video" ? "câmera" : "microfone").join(" e ");
    if (!mainWindow || mainWindow.isDestroyed()) {
      callback(false);
      return;
    }
    void dialog.showMessageBox(mainWindow, {
      type: "question",
      title: "Permissão do WhatsApp Web",
      message: `Permitir acesso ao ${requestedDevices}?`,
      detail: `Somente o WhatsApp Web da conta ${slotCode} solicitou esse acesso. A permissão vale para esta sessão do Nexo Ops.`,
      buttons: ["Permitir", "Bloquear"],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    }).then(({ response }) => {
      if (response !== 0) {
        callback(false);
        return;
      }
      for (const mediaType of mediaTypes) permissionGrants.add(mediaType);
      appendMainLog(`whatsapp web media permission granted slot=${slotCode} types=${mediaTypes.join(",")}`);
      callback(true);
    }).catch(() => callback(false));
  });

  const downloadDir = path.join(dataRoot, "downloads", "whatsapp-web", slotCode);
  mkdirSync(downloadDir, { recursive: true });
  webSession.setDownloadPath(downloadDir);
  configuredWhatsAppWebPartitions.add(partition);
  appendMainLog(`whatsapp web partition configured slot=${slotCode} partition=${partition} downloadDir=${downloadDir}`);
  return webSession;
}

function createWhatsAppWebView(slotCode) {
  const partition = `persist:nexo-whatsapp-${slotCode}`;
  const webSession = configureWhatsAppWebSession(slotCode, partition);
  const view = new WebContentsView({
    webPreferences: {
      session: webSession,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: true,
      devTools: false,
    },
  });
  const entry = { slotCode, partition, view, status: "loading", lastUsedAt: Date.now() };
  whatsappWebViews.set(slotCode, entry);
  mainWindow.contentView.addChildView(view);
  view.setVisible(false);

  view.webContents.setWindowOpenHandler(({ url }) => {
    if (isWhatsAppWebNavigationUrl(url)) {
      void view.webContents.loadURL(url).catch((error) => {
        reportWhatsAppWebStatus(entry, "error", "Não foi possível abrir o WhatsApp Web.");
        appendMainLog(`whatsapp web popup navigation failed slot=${slotCode} message=${error instanceof Error ? error.message : String(error)}`);
      });
    } else if (isSafeExternalUrl(url)) {
      void shell.openExternal(url).catch((error) => appendMainLog(`whatsapp web external link failed: ${error instanceof Error ? error.message : String(error)}`));
    }
    return { action: "deny" };
  });
  view.webContents.on("will-navigate", (event, url, _isInPlace, isMainFrame) => {
    if (!isMainFrame || isWhatsAppWebNavigationUrl(url)) return;
    event.preventDefault();
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url).catch((error) => appendMainLog(`whatsapp web external link failed: ${error instanceof Error ? error.message : String(error)}`));
    }
  });
  view.webContents.on("will-redirect", (event, url, _isInPlace, isMainFrame) => {
    if (isMainFrame && !isWhatsAppWebNavigationUrl(url)) event.preventDefault();
  });
  view.webContents.on("did-finish-load", () => {
    reportWhatsAppWebStatus(entry, "loaded", "WhatsApp Web carregado. Se o QR aparecer, conecte esta conta.");
    appendMainLog(`whatsapp web page loaded slot=${slotCode} partition=${partition}`);
  });
  view.webContents.on("did-fail-load", (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    reportWhatsAppWebStatus(entry, "error", "Falha ao carregar o WhatsApp Web. Verifique a conexão e tente trocar de conta ou reabrir a Central.");
    appendMainLog(`whatsapp web load failed slot=${slotCode} code=${errorCode} description=${errorDescription}`);
  });
  view.webContents.on("render-process-gone", (_event, details) => {
    reportWhatsAppWebStatus(entry, "error", "A sessão do WhatsApp Web foi interrompida. Reabra a Central para tentar novamente.");
    appendMainLog(`whatsapp web renderer gone slot=${slotCode} reason=${details.reason}`);
  });

  return entry;
}

function activateWhatsAppWebView(slotCode, bounds) {
  let entry = whatsappWebViews.get(slotCode);
  for (const [otherSlotCode, otherEntry] of whatsappWebViews) {
    if (otherSlotCode !== slotCode) otherEntry.view.setVisible(false);
  }
  activeWhatsAppWebSlot = slotCode;
  if (!entry) entry = createWhatsAppWebView(slotCode);
  entry.lastUsedAt = Date.now();
  entry.view.setBounds(bounds);
  entry.view.setVisible(true);

  while (whatsappWebViews.size > maxCachedWhatsAppWebViews) {
    const oldest = [...whatsappWebViews.values()]
      .filter((candidate) => candidate.slotCode !== activeWhatsAppWebSlot)
      .sort((left, right) => left.lastUsedAt - right.lastUsedAt)[0];
    if (!oldest) break;
    destroyWhatsAppWebView(oldest.slotCode);
  }

  if (entry.status === "loading" && entry.view.webContents.isLoadingMainFrame()) {
    reportWhatsAppWebStatus(entry, "loading", "Carregando WhatsApp...");
  } else if (entry.status === "error" && !entry.view.webContents.isLoadingMainFrame()) {
    reportWhatsAppWebStatus(entry, "loading", "Tentando carregar o WhatsApp Web...");
    void entry.view.webContents.loadURL("https://web.whatsapp.com/").catch((error) => {
      reportWhatsAppWebStatus(entry, "error", "Não foi possível abrir o WhatsApp Web.");
      appendMainLog(`whatsapp web reload failed slot=${slotCode} message=${error instanceof Error ? error.message : String(error)}`);
    });
  } else {
    const message = entry.status === "loaded"
      ? "WhatsApp Web carregado. Se o QR aparecer, conecte esta conta."
      : "Carregando WhatsApp...";
    reportWhatsAppWebStatus(entry, entry.status, message);
  }

  if (entry.status === "loading" && entry.view.webContents.getURL() === "") {
    void entry.view.webContents.loadURL("https://web.whatsapp.com/").catch((error) => {
      reportWhatsAppWebStatus(entry, "error", "Não foi possível abrir o WhatsApp Web.");
      appendMainLog(`whatsapp web navigation failed slot=${slotCode} message=${error instanceof Error ? error.message : String(error)}`);
    });
  }
  appendMainLog(`whatsapp web active slot=${slotCode} partition=${entry.partition} cachedViews=${whatsappWebViews.size}`);
  return entry;
}

function createWindow() {
  setStartupStage("BOOT 08 splash creating");
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1120,
    minHeight: 700,
    show: true,
    backgroundColor: "#f5f8f7",
    title: "Nexo Ops",
    webPreferences: {
      preload: path.join(__dirname, "preload.mjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
    },
  });
  mainWindow.webContents.session.setSpellCheckerLanguages(["pt-BR"]);
  mainWindow.show();
  setStartupStage("BOOT 09 splash visible");
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (allowedUrl(url)) {
      void mainWindow.loadURL(url);
    } else {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });
  // Right click: spelling suggestions in text fields (like the browser) plus
  // cut/copy/paste; copy for selected text elsewhere. Chat images have their
  // own menu inside the page (it cancels this one).
  mainWindow.webContents.on("context-menu", (_event, params) => {
    const items = [];
    if (params.isEditable) {
      if (params.misspelledWord) {
        const suggestions = params.dictionarySuggestions ?? [];
        for (const suggestion of suggestions.slice(0, 6)) {
          items.push({ label: suggestion, click: () => mainWindow?.webContents.replaceMisspelling(suggestion) });
        }
        if (suggestions.length === 0) items.push({ label: "Nenhuma sugestão", enabled: false });
        items.push({
          label: "Adicionar ao dicionário",
          click: () => mainWindow?.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
        });
        items.push({ type: "separator" });
      }
      items.push(
        { label: "Recortar", role: "cut", enabled: params.editFlags.canCut },
        { label: "Copiar", role: "copy", enabled: params.editFlags.canCopy },
        { label: "Colar", role: "paste", enabled: params.editFlags.canPaste },
        { type: "separator" },
        { label: "Selecionar tudo", role: "selectAll" },
      );
    } else if (params.selectionText?.trim()) {
      items.push({ label: "Copiar", role: "copy" });
    }
    if (items.length > 0) Menu.buildFromTemplate(items).popup({ window: mainWindow });
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!allowedUrl(url)) {
      event.preventDefault();
      void shell.openExternal(url);
    }
  });
  void mainWindow.loadFile(path.join(__dirname, "splash.html"));
  startupPromise = startServicesAndOpen();
  mainWindow.on("closed", () => {
    destroyAllWhatsAppWebViews();
    mainWindow = undefined;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  setStartupStage("BOOT 02 single instance rejected");
  app.quit();
} else {
  setStartupStage("BOOT 02 single instance acquired");
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(() => {
    setStartupStage("BOOT 03 app ready");
    Menu.setApplicationMenu(null);
    ipcMain.handle("desktop:close", () => app.quit());
    ipcMain.handle("desktop:status", () => ({
      desktop: true,
      starting: Boolean(startupPromise && !startupError),
      error: startupError,
      mode: startupMode,
      elapsedMs: startupStartedAt ? Date.now() - startupStartedAt : 0,
    }));
    ipcMain.handle("desktop:retry", async () => {
      if (!startupPromise || startupError) startupPromise = startServicesAndOpen();
      return { started: true };
    });
    ipcMain.handle("desktop:reauth", async () => {
      await bootstrapSession();
      return { authenticated: true };
    });
    ipcMain.handle("whatsapp-web:open", (event, request) => {
      if (!isTrustedDashboardSender(event)) throw new Error("Origem não autorizada para abrir o WhatsApp Web.");
      const slotCode = normalizeWhatsAppSlotCode(request?.slotCode);
      if (!mainWindow || mainWindow.isDestroyed()) throw new Error("A janela do Nexo Ops não está disponível.");

      if (activeWhatsAppWebSlot && activeWhatsAppWebSlot !== slotCode) {
        const previousEntry = whatsappWebViews.get(activeWhatsAppWebSlot);
        previousEntry?.view.setVisible(false);
        activeWhatsAppWebSlot = null;
      }

      const viewport = mainWindow.getContentBounds();
      const bounds = clampWhatsAppViewBounds(request?.bounds, viewport);
      if (!bounds) {
        const hiddenEntry = whatsappWebViews.get(slotCode);
        hiddenEntry?.view.setVisible(false);
        return { slotCode, status: hiddenEntry?.status ?? "loading", message: "Aguardando a área da Central de Conversas." };
      }

      const entry = activateWhatsAppWebView(slotCode, bounds);
      return {
        slotCode,
        status: entry.status,
        message: entry.status === "loaded"
          ? "WhatsApp Web carregado. Se o QR aparecer, conecte esta conta."
          : entry.status === "error"
            ? "Falha ao carregar o WhatsApp Web."
            : "Carregando WhatsApp...",
      };
    });
    ipcMain.handle("whatsapp-web:close", (event, requestedSlotCode) => {
      if (!isTrustedDashboardSender(event)) throw new Error("Origem não autorizada para fechar a sessão do WhatsApp Web.");
      const slotCode = normalizeWhatsAppSlotCode(requestedSlotCode);
      return { hidden: hideWhatsAppWebView(slotCode) };
    });
    // "Baixar" in the Central: ask where to save (Windows "Salvar como"),
    // starting in the user's Downloads folder, like a browser. Setting the
    // dialog options synchronously is what makes Electron show it.
    session.defaultSession.on("will-download", (_event, item) => {
      item.setSaveDialogOptions({
        title: "Salvar arquivo",
        defaultPath: path.join(app.getPath("downloads"), item.getFilename()),
        buttonLabel: "Salvar",
      });
      item.once("done", (_doneEvent, state) => {
        appendMainLog(`dashboard download ${state} file=${item.getFilename()}`);
      });
    });
    setStartupStage("BOOT 04 paths resolved", `resources=${resourcesRoot}`);
    createWindow();
  });
  app.on("before-quit", destroyAllWhatsAppWebViews);
  app.on("window-all-closed", () => app.quit());
}

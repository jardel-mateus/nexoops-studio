import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createGzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const version = "1.0.3.3";
const rootDir = path.dirname(root);
const desktopSource = path.join(rootDir, "NexoOps-Desktop");
const installDir = "C:/Program Files/NexoOps";
const installedAsar = path.join(installDir, "resources/app.asar");
const installedExe = path.join(installDir, "NexoOps.exe");
const output = "J:/NexoDist/NexoOps-Update-1.0.3.x-TEST-FIX2.exe";
const runtimeDir = path.join(root, ".runtime");
const stage = path.join(runtimeDir, `update-${version}-name-integrated-${Date.now()}`);
const payload = path.join(stage, "payload");
const files = path.join(payload, "files");
const deploy = path.join(files, "resources/deploy");
const imageDir = path.join(deploy, "images");
const dockerContext = path.join(stage, "docker-context");
const asarCli = path.join(desktopSource, "desktop/node_modules/@electron/asar/bin/asar.js");
const rcedit = path.join(desktopSource, "desktop/node_modules/electron-winstaller/vendor/rcedit.exe");
const compiler = "C:/Users/Pc/AppData/Local/electron-builder/Cache/nsis-3.0.4.1/nsis-3.0.4.1-1mx3n/makensis.exe";

const requirePath = (candidate, label) => {
  if (!fs.existsSync(candidate)) throw new Error(`${label} não encontrado: ${candidate}`);
};
const hash = (data) => createHash("sha256").update(data).digest("hex").toUpperCase();
const hashFile = async (file) => {
  const digest = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
  return digest.digest("hex").toUpperCase();
};
const walk = (directory) => fs.readdirSync(directory, { withFileTypes: true })
  .flatMap((entry) => entry.isDirectory() ? walk(path.join(directory, entry.name)) : [path.join(directory, entry.name)]);
const copyTree = (source, target, omit = new Set()) => {
  fs.mkdirSync(target, { recursive: true });
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    if (omit.has(entry.name)) continue;
    const from = path.join(source, entry.name);
    const to = path.join(target, entry.name);
    if (entry.isDirectory()) copyTree(from, to);
    else if (entry.isFile()) fs.copyFileSync(from, to);
    else throw new Error(`Entrada não suportada no pacote: ${from}`);
  }
};
const run = (command, args, options = {}) => execFileSync(command, args, { stdio: "inherit", ...options });

for (const candidate of [
  "J:/NexoDist",
  installedAsar,
  installedExe,
  asarCli,
  rcedit,
  compiler,
  path.join(desktopSource, "deploy/docker-compose.desktop.yml"),
  path.join(desktopSource, "app/orchestrator/docker-entrypoint.sh"),
]) requirePath(candidate, "Dependência do pacote");
if (fs.existsSync(output)) throw new Error(`O arquivo de destino já existe; não será sobrescrito: ${output}`);
if (fs.existsSync(stage)) throw new Error(`Pasta de build já existe; não será reutilizada: ${stage}`);
fs.mkdirSync(runtimeDir, { recursive: true });
fs.mkdirSync(stage, { recursive: false });

try {
  const exeVersion = execFileSync("powershell.exe", ["-NoProfile", "-Command", `(Get-Item '${installedExe.replaceAll("'", "''")}').VersionInfo.ProductVersion`], { encoding: "utf8" }).trim();
  if (!/^1\.0\.(?:2|3)(?:\.\d+)?$/.test(exeVersion)) throw new Error(`Versão instalada não permitida para o patch: ${exeVersion}`);
  if (exeVersion.localeCompare(version, undefined, { numeric: true }) >= 0) throw new Error(`A instalação (${exeVersion}) já está na versão alvo ou superior.`);

  fs.mkdirSync(files, { recursive: true });
  fs.mkdirSync(deploy, { recursive: true });
  const shell = path.join(stage, "shell");
  run(process.execPath, [asarCli, "extract", installedAsar, shell]);
  const mainPath = path.join(shell, "main.mjs");
  const main = fs.readFileSync(mainPath, "utf8");
  const launcherVersion = main.match(/const defaultImageVersion = "(1\.0\.3\.\d+)"/);
  if (!launcherVersion || launcherVersion[1] !== "1.0.3.2") {
    throw new Error(`Versão do launcher não corresponde à instalação 1.0.3.2; encontrado=${launcherVersion?.[1] ?? "ausente"}.`);
  }
  fs.writeFileSync(mainPath, main.replace(launcherVersion[0], `const defaultImageVersion = "${version}"`));
  const appPackagePath = path.join(shell, "package.json");
  const appPackage = JSON.parse(fs.readFileSync(appPackagePath, "utf8"));
  appPackage.version = version;
  fs.writeFileSync(appPackagePath, `${JSON.stringify(appPackage, null, 2)}\n`);
  run(process.execPath, [asarCli, "pack", shell, path.join(files, "resources/app.asar")]);
  fs.copyFileSync(installedExe, path.join(files, "NexoOps.exe"));
  run(rcedit, [path.join(files, "NexoOps.exe"), "--set-file-version", version, "--set-product-version", version]);

  const composePath = path.join(desktopSource, "deploy/docker-compose.desktop.yml");
  let compose = fs.readFileSync(composePath, "utf8");
  const imageRefCount = (compose.match(/:\$\{NEXOOPS_IMAGE_VERSION:-1\.0\.2\}/g) ?? []).length;
  if (imageRefCount !== 2) throw new Error(`Compose base inesperado: referências de imagem encontradas=${imageRefCount}, esperado=2.`);
  compose = compose.replaceAll(":${NEXOOPS_IMAGE_VERSION:-1.0.2}", `:${version}`);
  const bootstrapLine = "      NEXO_BOOTSTRAP_VERSION: ${NEXOOPS_IMAGE_VERSION:-1.0.2}";
  if (!compose.includes(bootstrapLine)) throw new Error("Compose não contém o bootstrap version esperado; alteração de schema não autorizada.");
  compose = compose.replace(bootstrapLine, "      NEXO_BOOTSTRAP_VERSION: 1.0.2");
  fs.writeFileSync(path.join(deploy, "docker-compose.desktop.yml"), compose);

  fs.mkdirSync(dockerContext, { recursive: true });
  const ignoredDashboardEntries = new Set([
    ".git", ".openai", ".runtime", ".vinext", ".wrangler", "backups", "dist", "dist-release",
    "docs", "examples", "node_modules", "orchestrator", "tests", "orchestrator.zip", "tsconfig.tsbuildinfo",
    ".env", ".env.local", ".env.production", ".env.development",
  ]);
  copyTree(root, dockerContext, ignoredDashboardEntries);
  // The build config imports this tool-owned metadata file. Use empty optional
  // bindings in the image build rather than packaging the workspace project ID.
  fs.mkdirSync(path.join(dockerContext, ".openai"), { recursive: true });
  fs.writeFileSync(path.join(dockerContext, ".openai/hosting.json"), '{"project_id":null,"d1":null,"r2":null}\n');

  const orchestratorContext = path.join(dockerContext, "orchestrator");
  fs.mkdirSync(orchestratorContext, { recursive: true });
  for (const name of ["Dockerfile", "package.json", "package-lock.json", "tsconfig.json", "tsconfig.build.json"]) {
    fs.copyFileSync(path.join(root, "orchestrator", name), path.join(orchestratorContext, name));
  }
  for (const name of ["prisma", "src", "scripts"]) {
    copyTree(path.join(root, "orchestrator", name), path.join(orchestratorContext, name));
  }
  // Update-only image: this is an existing installation with an existing schema.
  // Never run migrations or seed while applying this contact-name feature update.
  fs.writeFileSync(path.join(orchestratorContext, "docker-entrypoint.sh"), "#!/usr/bin/env sh\nset -eu\nexec node dist/main.js\n");

  const imageTags = ["orchestrator", "dashboard"].map((service) => `nexoops/${service}:${version}`);
  run("docker.exe", ["build", "-f", "orchestrator/Dockerfile", "-t", imageTags[0], dockerContext]);
  run("docker.exe", ["build", "-f", "Dockerfile", "-t", imageTags[1], dockerContext]);

  const images = imageTags.map((tag) => {
    const image = JSON.parse(execFileSync("docker.exe", ["image", "inspect", tag], { encoding: "utf8" }))[0];
    return {
      tag,
      id: image.Id,
      sizeBytes: image.Size,
      rootfsDiffIds: image.RootFS?.Layers ?? [],
      buildIdentityEnv: [],
    };
  });
  fs.mkdirSync(imageDir, { recursive: true });
  const tarPath = path.join(stage, "images.tar");
  const bundlePath = path.join(imageDir, "nexoops-images.tar.gz");
  run("docker.exe", ["save", "-o", tarPath, ...imageTags]);
  await pipeline(fs.createReadStream(tarPath), createGzip({ level: 6 }), fs.createWriteStream(bundlePath));
  fs.rmSync(tarPath, { force: true });
  fs.writeFileSync(path.join(imageDir, "manifest.json"), `${JSON.stringify({ version, bundle: "images/nexoops-images.tar.gz", images: images.map(({ tag, id, sizeBytes }) => ({ name: tag, id, sizeBytes })) }, null, 2)}\n`);

  const identityFiles = [
    "app/page.tsx",
    "app/globals.css",
    "app/api/desktop/bootstrap-auth/route.ts",
    "app/lib/dashboard-auth.ts",
    "app/lib/runtime-env.ts",
    "Dockerfile",
    "orchestrator/Dockerfile",
    "orchestrator/package.json",
    "orchestrator/package-lock.json",
    "orchestrator/src/application/contact-name-source.ts",
    "orchestrator/src/application/contact-service.ts",
    "orchestrator/src/application/contact-identity-service.ts",
    "orchestrator/src/infrastructure/name-enrichment/internal-name-enrichment-worker.ts",
    "orchestrator/src/infrastructure/name-enrichment/worker.mjs",
    "orchestrator/src/infrastructure/name-enrichment/identity.mjs",
    "orchestrator/src/infrastructure/name-enrichment/enrichment-core.mjs",
    "orchestrator/scripts/build-name-enrichment-worker.mjs",
  ];
  const sourceIdentity = hash(identityFiles.map((file) => `${file}\0${fs.readFileSync(path.join(root, file))}`).join("\0"));
  fs.writeFileSync(path.join(deploy, "build-info.json"), `${JSON.stringify({ version, baseline: "NexoOps-1.0.2-compatible", sourceIdentity, databaseSchemaChanged: false, builtAt: new Date().toISOString() }, null, 2)}\n`);

  const manifestFiles = [];
  for (const file of walk(files)) {
    manifestFiles.push({
      path: path.relative(files, file).replaceAll("\\", "/"),
      sha256: await hashFile(file),
      sizeBytes: fs.statSync(file).size,
    });
  }
  const manifest = { version, bundle: "resources/deploy/images/nexoops-images.tar.gz", images, files: manifestFiles };
  fs.writeFileSync(path.join(payload, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  const updatePath = path.join(root, "scripts/update/update.ps1");
  let updateScript = fs.readFileSync(updatePath, "utf8").replace(/^\uFEFF/, "");
  const sentinel = "__NEXO_TARGET_VERSION__";
  updateScript = updateScript.replaceAll("1.0.3.0", sentinel).replaceAll("1.0.3", sentinel).replaceAll(sentinel, version);
  if (!updateScript.includes(`$targetVersion = [version]'${version}'`) || !updateScript.includes(`NEXOOPS_IMAGE_VERSION=${version}`)) {
    throw new Error("Versão alvo não propagada corretamente ao script de update.");
  }
  fs.writeFileSync(path.join(payload, "update.ps1"), `\uFEFF${updateScript}`, "utf8");

  const nsiPath = path.join(root, "scripts/update/updater.nsi");
  let nsi = fs.readFileSync(nsiPath, "utf8").replace(/^\uFEFF/, "");
  nsi = nsi.replaceAll("1.0.3.0", sentinel).replaceAll("1.0.3", sentinel).replaceAll(sentinel, version);
  fs.writeFileSync(path.join(stage, "updater.nsi"), nsi, "utf8");

  fs.mkdirSync(path.dirname(output), { recursive: true });
  run(compiler, ["/V2", `/DPAYLOAD=${payload}`, `/DOUTPUT=${output}`, `/DICON=${path.join(shell, "nexo.ico")}`, path.join(stage, "updater.nsi")]);
  const outputHash = await hashFile(output);
  const outputSize = fs.statSync(output).size;
  console.log(JSON.stringify({ output, version, outputSizeBytes: outputSize, sha256: outputHash, images }, null, 2));
  fs.rmSync(stage, { recursive: true, force: true });
} catch (error) {
  console.error(`Build do update integrado falhou. Staging preservado para diagnóstico: ${stage}`);
  throw error;
}

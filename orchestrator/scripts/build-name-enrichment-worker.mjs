import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const result = await build({
  entryPoints: [path.join(root, "src/infrastructure/name-enrichment/worker.mjs")],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: ["@wppconnect-team/wppconnect"],
  metafile: true,
  sourcemap: false,
  outfile: path.join(root, "dist/name-enrichment-worker.mjs"),
});

const inputs = Object.keys(result.metafile.inputs);
for (const required of ["identity.mjs", "enrichment-core.mjs", "worker.mjs"]) {
  if (!inputs.some((input) => input.endsWith(required))) {
    throw new Error(`Módulo obrigatório ausente do bundle interno: ${required}`);
  }
}
const bundle = await fs.readFile(path.join(root, "dist/name-enrichment-worker.mjs"), "utf8");
if (bundle.includes('from "./identity.mjs"') || bundle.includes('from "./enrichment-core.mjs"')) {
  throw new Error("Bundle do worker deixou dependências internas locais sem empacotar.");
}
console.log("Worker interno de nomes empacotado com enrichment-core e identity.");

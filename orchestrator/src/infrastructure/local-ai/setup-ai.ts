import { mkdir } from "node:fs/promises";
import { readEnvironment } from "../../config/environment.js";

const environment = readEnvironment();
await mkdir(environment.LOCAL_AI_MODEL_DIR, { recursive: true });
const transformers = await import("@huggingface/transformers");
transformers.env.allowRemoteModels = true;
transformers.env.allowLocalModels = true;
transformers.env.useFSCache = true;
await transformers.pipeline("text-generation", environment.LOCAL_AI_MODEL_ID, {
  dtype: environment.LOCAL_AI_DTYPE,
  cache_dir: environment.LOCAL_AI_MODEL_DIR,
});
console.log(`Modelo local pronto: ${environment.LOCAL_AI_MODEL_ID}`);

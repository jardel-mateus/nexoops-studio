import { randomUUID } from "node:crypto";
import { z } from "zod";

const environmentSchema = z.object({
  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),
  AUTH_ENCRYPTION_KEY: z.string().min(1),
  CONTROL_API_TOKEN: z.string().min(32),
  LOCAL_AI_MODEL_ID: z.string().min(1).default("onnx-community/Qwen2.5-0.5B-Instruct"),
  LOCAL_AI_MODEL_DIR: z.string().min(1).default("/app/models/text-rewrite"),
  LOCAL_AI_DTYPE: z.enum(["q4f16", "q4", "q8"]).default("q4f16"),
  LOCAL_AI_MODEL_SHA256: z.string().regex(/^[a-fA-F0-9]{64}$/).default("b11c1dd99efd57e6c6e5bc4443a019931a5fbd5dd500d48644d8225f5ce0b2cb"),
  GLOBAL_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(8),
  GROUP_SEND_INTERVAL_MS: z.coerce.number().int().min(5_000).max(300_000).default(30_000),
  PRIVATE_SEND_INTERVAL_MS: z.coerce.number().int().min(5_000).max(300_000).default(5_000),
  API_HOST: z.string().min(1).default("0.0.0.0"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  WORKER_ID: z.string().min(1).default(`worker-${randomUUID()}`),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  INSTANCE_LEASE_TTL_MS: z.coerce.number().int().min(10_000).default(30_000),
  INSTANCE_LEASE_RENEW_MS: z.coerce.number().int().min(1_000).default(10_000),
  PROCESSING_TIMEOUT_MS: z.coerce.number().int().min(30_000).default(120_000),
  MAX_BATCH_DELAY_MS: z.coerce.number().int().min(5_000).default(180_000),
});

export type Environment = z.infer<typeof environmentSchema>;

export function readEnvironment(source: NodeJS.ProcessEnv = process.env): Environment {
  const result = environmentSchema.safeParse({
    ...source,
    // Keep the original names for deployed installations while accepting the operational names used by bootstrap.
    AUTH_ENCRYPTION_KEY: source.AUTH_ENCRYPTION_KEY || source.SESSION_ENCRYPTION_KEY,
    CONTROL_API_TOKEN: source.CONTROL_API_TOKEN || source.API_TOKEN,
  });

  if (!result.success) {
    throw new Error(`Ambiente inválido: ${result.error.issues.map((issue) => issue.message).join(", ")}`);
  }

  if (result.data.INSTANCE_LEASE_RENEW_MS >= result.data.INSTANCE_LEASE_TTL_MS) {
    throw new Error("INSTANCE_LEASE_RENEW_MS deve ser menor que INSTANCE_LEASE_TTL_MS.");
  }

  return result.data;
}

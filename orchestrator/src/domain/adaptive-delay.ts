import { randomInt } from "node:crypto";

export type DelayInput = {
  minDelayMs: number;
  maxDelayMs: number;
  maxAllowedDelayMs: number;
  latencyEwmaMs: number | null;
  consecutiveFailures: number;
};

export function calculateAdaptiveDelay(input: DelayInput): number {
  if (input.minDelayMs < 0 || input.maxDelayMs < input.minDelayMs) {
    throw new RangeError("Faixa de delay inválida.");
  }

  const lower = Math.min(input.minDelayMs, input.maxAllowedDelayMs);
  const upper = Math.min(Math.max(lower, input.maxDelayMs), input.maxAllowedDelayMs);
  const jitteredBase = lower === upper ? lower : randomInt(lower, upper + 1);
  const latencyPenalty = Math.max(0, (input.latencyEwmaMs ?? 0) - 1_000) * 0.35;
  const failureMultiplier = 1 + Math.min(input.consecutiveFailures, 6) * 0.3;

  return Math.min(input.maxAllowedDelayMs, Math.round((jitteredBase + latencyPenalty) * failureMultiplier));
}

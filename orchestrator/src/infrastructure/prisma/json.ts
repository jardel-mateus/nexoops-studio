import { BufferJSON } from "@whiskeysockets/baileys";
import type { Prisma } from "@prisma/client";

export function toPrismaJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value, BufferJSON.replacer)) as Prisma.InputJsonValue;
}

export function fromPrismaJson<T>(value: Prisma.JsonValue): T {
  return JSON.parse(JSON.stringify(value), BufferJSON.reviver) as T;
}

export function asStringRecord(value: Prisma.JsonValue | null): Record<string, string | number | boolean | null> {
  if (value === null || Array.isArray(value) || typeof value !== "object") {
    return {};
  }

  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string | number | boolean | null] =>
        entry[1] === null || ["string", "number", "boolean"].includes(typeof entry[1]),
    ),
  );
}

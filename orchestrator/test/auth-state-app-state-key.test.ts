import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { proto } from "@whiskeysockets/baileys";
import type { PrismaClient } from "@prisma/client";
import { AuthCrypto } from "../src/infrastructure/prisma/auth-crypto.js";
import { PrismaAuthStateRepository } from "../src/infrastructure/prisma/auth-state-repository.js";

test("app-state sync keys come back as bytes, not the base64 text JSON stores", async () => {
  const crypto = new AuthCrypto(randomBytes(32).toString("base64"));
  const keyData = randomBytes(32);
  const stored = crypto.encrypt(proto.Message.AppStateSyncKeyData.fromObject({ keyData, timestamp: 1 }));
  const db = {
    sessionAuthKey: { findMany: async () => [{ keyId: "AAAAAIqo", value: stored }] },
    sessionAuthState: { findUnique: async () => null },
  } as unknown as PrismaClient;

  const { state } = await new PrismaAuthStateRepository(db, crypto).load("instance");
  const { AAAAAIqo: key } = await state.keys.get("app-state-sync-key", ["AAAAAIqo"]);

  assert.ok(key?.keyData instanceof Uint8Array);
  assert.equal(Buffer.compare(Buffer.from(key.keyData), keyData), 0);
});

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { BufferJSON } from "@whiskeysockets/baileys";
import type { Prisma } from "@prisma/client";

type EncryptedPayload = {
  version: 1;
  iv: string;
  tag: string;
  ciphertext: string;
};

function isEncryptedPayload(value: Prisma.JsonValue): value is Prisma.JsonObject & EncryptedPayload {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    value.version === 1 &&
    typeof value.iv === "string" &&
    typeof value.tag === "string" &&
    typeof value.ciphertext === "string"
  );
}

/** Encrypts Baileys credential material before it reaches PostgreSQL. */
export class AuthCrypto {
  private readonly key: Buffer;

  public constructor(encodedKey: string) {
    const key = Buffer.from(encodedKey, "base64");
    if (key.length !== 32) {
      throw new Error("AUTH_ENCRYPTION_KEY deve ser uma chave base64 de 32 bytes para AES-256-GCM.");
    }
    this.key = key;
  }

  public encrypt(value: unknown): Prisma.InputJsonValue {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const plaintext = Buffer.from(JSON.stringify(value, BufferJSON.replacer), "utf8");
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const payload: EncryptedPayload = {
      version: 1,
      iv: iv.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
      ciphertext: ciphertext.toString("base64"),
    };
    return payload;
  }

  public decrypt<T>(value: Prisma.JsonValue): T {
    if (!isEncryptedPayload(value)) {
      throw new Error("Estado de autenticação não está criptografado ou possui formato inválido.");
    }
    const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(value.iv, "base64"));
    decipher.setAuthTag(Buffer.from(value.tag, "base64"));
    const plaintext = Buffer.concat([
      decipher.update(Buffer.from(value.ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
    return JSON.parse(plaintext, BufferJSON.reviver) as T;
  }
}

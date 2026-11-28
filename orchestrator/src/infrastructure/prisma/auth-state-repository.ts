import { initAuthCreds, proto } from "@whiskeysockets/baileys";
import type { AuthenticationState, SignalDataSet, SignalDataTypeMap, SignalKeyStore } from "@whiskeysockets/baileys";
import type { Prisma, PrismaClient } from "@prisma/client";
import { AuthCrypto } from "./auth-crypto.js";

export type PersistedAuthState = {
  state: AuthenticationState;
  saveCreds: () => Promise<void>;
};

export class PrismaAuthStateRepository {
  public constructor(
    private readonly db: PrismaClient,
    private readonly crypto: AuthCrypto,
  ) {}

  public async load(instanceId: string): Promise<PersistedAuthState> {
    const persisted = await this.db.sessionAuthState.findUnique({ where: { instanceId } });
    const creds = persisted
      ? this.crypto.decrypt<AuthenticationState["creds"]>(persisted.credentials)
      : initAuthCreds();
    const keys = this.createKeyStore(instanceId);

    return {
      state: { creds, keys },
      saveCreds: async () => {
        await this.db.sessionAuthState.upsert({
          where: { instanceId },
          create: { instanceId, credentials: this.crypto.encrypt(creds) },
          update: { credentials: this.crypto.encrypt(creds) },
        });
      },
    };
  }

  private createKeyStore(instanceId: string): SignalKeyStore {
    return {
      get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
        if (ids.length === 0) return {} as Record<string, SignalDataTypeMap[T]>;
        const rows = await this.db.sessionAuthKey.findMany({
          where: { instanceId, category: type, keyId: { in: ids } },
          select: { keyId: true, value: true },
        });

        // App-state sync keys are protobuf messages: JSON keeps `keyData` as a
        // base64 string, and Baileys would derive the mutation keys from that
        // text (wrong MACs → the phone unlinks the device on the next patch).
        // Same revival as Baileys' useMultiFileAuthState.
        return Object.fromEntries(
          rows.map((row) => {
            const value = this.crypto.decrypt<SignalDataTypeMap[T]>(row.value);
            return [row.keyId, type === "app-state-sync-key" && value ? proto.Message.AppStateSyncKeyData.fromObject(value as object) : value];
          }),
        ) as Record<string, SignalDataTypeMap[T]>;
      },
      set: async (data: SignalDataSet) => {
        const writes: Prisma.PrismaPromise<unknown>[] = [];

        for (const [category, entries] of Object.entries(data)) {
          if (!entries) continue;

          for (const [keyId, value] of Object.entries(entries)) {
            if (value === null) {
              writes.push(
                this.db.sessionAuthKey.deleteMany({ where: { instanceId, category, keyId } }),
              );
              continue;
            }

            writes.push(
              this.db.sessionAuthKey.upsert({
                where: { instanceId_category_keyId: { instanceId, category, keyId } },
                create: { instanceId, category, keyId, value: this.crypto.encrypt(value) },
                update: { value: this.crypto.encrypt(value) },
              }),
            );
          }
        }

        if (writes.length > 0) await this.db.$transaction(writes);
      },
      clear: async () => {
        await this.db.sessionAuthKey.deleteMany({ where: { instanceId } });
      },
    };
  }
}

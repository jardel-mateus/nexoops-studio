import assert from "node:assert/strict";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import type { ContactIdentityService } from "../src/application/contact-identity-service.js";
import { RecipientRepository } from "../src/infrastructure/prisma/recipient-repository.js";

test("campaign interpolation gets only the current account's resolved identity", async () => {
  const claimedRow = {
    id: "recipient-1",
    campaignId: "campaign-1",
    instanceId: "slot-1a",
    ordinal: 1,
    attempts: 1,
    contactId: "contact-1",
    phoneE164: "+5554999999999",
    externalRef: "5554999999999@s.whatsapp.net",
    firstName: "GLOBAL LABEL FROM ANOTHER SLOT",
    locale: null,
    metadata: null,
  };
  const prisma = {
    $transaction: async (operation: (tx: unknown) => Promise<unknown>) => operation({
      $executeRaw: async () => 1,
      $queryRaw: async () => [claimedRow],
    }),
  } as unknown as PrismaClient;
  const identities = {
    resolveMany: async (_instanceId: string, inputs: Array<{ accountIdentityJid?: string | null }>) => {
      assert.equal(inputs[0]?.accountIdentityJid, "5554111111111@s.whatsapp.net");
      return [{
        jid: claimedRow.externalRef,
        phone: claimedRow.phoneE164,
        formattedPhone: "+55 54 99999-9999",
        displayName: "NOME SALVO DA CONTA 1A",
        avatarUrl: null,
        initials: "NS",
        source: "WHATSAPP_CONTACT",
        isResolved: true,
      }];
    },
  } as unknown as ContactIdentityService;

  const repo = new RecipientRepository(prisma, 30_000, identities);
  const [recipient] = await repo.claimNextBatch(
    "campaign-1",
    "slot-1a",
    1,
    "5554111111111@s.whatsapp.net",
  );

  assert.equal(recipient?.firstName, "NOME SALVO DA CONTA 1A");
});

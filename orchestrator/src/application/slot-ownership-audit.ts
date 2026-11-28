import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import type { WhatsAppProvider } from "./whatsapp-provider.js";
import {
  CurrentAccountContext,
  matchesInstanceOwner,
  type InstanceOwner,
} from "./current-account-context.js";

type OwnershipRow = {
  instanceId: string;
  accountIdentityJid?: string | null;
  accountIdentityPhone?: string | null;
  sourceAccountJid?: string | null;
};

type TableAudit = {
  total: number;
  ownerMatch: number;
  ownerMismatch: number;
};

export type SlotOwnershipAuditAccount = {
  instanceId: string;
  code: string | null;
  status: string;
  accountPhone: string | null;
  accountJid: string | null;
  connected: boolean;
  conversations: TableAudit;
  contacts: TableAudit;
  accountContactIdentities: TableAudit;
  groups: TableAudit;
  notifications: TableAudit;
  mismatches: Array<{ table: string; rowId: string }>;
};

export type SlotOwnershipAudit = {
  generatedAt: string;
  status: "PASS" | "OWNER_MISMATCH" | "NO_CONNECTED_INSTANCES";
  accounts: SlotOwnershipAuditAccount[];
};

function summarize(rows: OwnershipRow[]): TableAudit {
  return { total: rows.length, ownerMatch: 0, ownerMismatch: 0 };
}

/**
 * Read-only audit of ownership at the persistence boundary. It never repairs,
 * deletes or reassigns rows; mismatches are deliberately reported so an
 * operator can distinguish historical contamination from a served-row leak.
 */
export async function auditSlotOwnership(
  db: PrismaClient,
  sessions: WhatsAppProvider,
  logger?: Pick<Logger, "warn">,
): Promise<SlotOwnershipAudit> {
  const context = new CurrentAccountContext(sessions);
  const instances = await db.instance.findMany({
    orderBy: [{ regionNumber: "asc" }, { slot: "asc" }],
    select: { id: true, code: true, status: true },
  });
  let connectedCount = 0;
  let mismatchCount = 0;
  const accounts: SlotOwnershipAuditAccount[] = [];

  for (const instance of instances) {
    const owner: InstanceOwner = context.getInstanceOwner(instance.id);
    const connected = Boolean(owner.accountJid || owner.accountPhone);
    if (connected) connectedCount += 1;
    const [conversations, contacts, identities, sourceMessages, defaultGroups, monitoredGroups, notifications] = await Promise.all([
      db.conversation.findMany({ where: { instanceId: instance.id }, select: { id: true, instanceId: true, accountIdentityJid: true, accountIdentityPhone: true } }),
      db.whatsAppContact.findMany({ where: { instanceId: instance.id }, select: { id: true, instanceId: true, sourceAccountJid: true } }),
      db.accountContactIdentity.findMany({ where: { instanceId: instance.id }, select: { id: true, instanceId: true, accountIdentityJid: true } }),
      db.promotionSourceMessage.findMany({ where: { instanceId: instance.id }, select: { id: true, instanceId: true, accountIdentityJid: true } }),
      db.instanceDefaultGroup.findMany({ where: { instanceId: instance.id }, select: { id: true, instanceId: true, sourceAccountJid: true } }),
      db.instanceMonitoredGroup.findMany({ where: { instanceId: instance.id }, select: { id: true, instanceId: true, sourceAccountJid: true } }),
      db.operationalNotification.findMany({ where: { instanceId: instance.id }, select: { id: true, instanceId: true, accountIdentityJid: true } }),
    ]);
    const groupRows = [...sourceMessages, ...defaultGroups, ...monitoredGroups];
    if (!connected) {
      // A disconnected slot has no trustworthy owner to compare against. Keep
      // its persisted totals visible, but do not misclassify historical rows
      // as an OWNER_MISMATCH for a socket that is not connected.
      const unowned = (total: number): TableAudit => ({ total, ownerMatch: 0, ownerMismatch: 0 });
      accounts.push({
        instanceId: instance.id,
        code: instance.code,
        status: instance.status,
        accountPhone: null,
        accountJid: null,
        connected: false,
        conversations: unowned(conversations.length),
        contacts: unowned(contacts.length),
        accountContactIdentities: unowned(identities.length),
        groups: unowned(groupRows.length),
        notifications: unowned(notifications.length),
        mismatches: [],
      });
      continue;
    }
    const tables: Array<[string, Array<OwnershipRow & { id: string }>]> = [
      ["Conversation", conversations],
      ["WhatsAppContact", contacts],
      ["AccountContactIdentity", identities],
      ["Group", groupRows],
      ["OperationalNotification", notifications],
    ];
    const mismatches: Array<{ table: string; rowId: string }> = [];
    const tableResults = new Map<string, TableAudit>();
    for (const [table, rows] of tables) {
      const result = summarize(rows);
      for (const row of rows) {
        if (matchesInstanceOwner(owner, row)) result.ownerMatch += 1;
        else {
          result.ownerMismatch += 1;
          mismatches.push({ table, rowId: row.id });
        }
      }
      tableResults.set(table, result);
    }
    mismatchCount += mismatches.length;
    if (mismatches.length > 0) {
      logger?.warn({
        event: "OWNER_MISMATCH",
        instanceId: instance.id,
        accountJid: owner.accountJid,
        accountPhone: owner.accountPhone,
        mismatchCount: mismatches.length,
      }, "slot ownership mismatch detected (rows preserved)");
    }
    accounts.push({
      instanceId: instance.id,
      code: instance.code,
      status: instance.status,
      accountPhone: owner.accountPhone,
      accountJid: owner.accountJid,
      connected,
      conversations: tableResults.get("Conversation")!,
      contacts: tableResults.get("WhatsAppContact")!,
      accountContactIdentities: tableResults.get("AccountContactIdentity")!,
      groups: tableResults.get("Group")!,
      notifications: tableResults.get("OperationalNotification")!,
      mismatches,
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    status: connectedCount === 0 ? "NO_CONNECTED_INSTANCES" : mismatchCount === 0 ? "PASS" : "OWNER_MISMATCH",
    accounts,
  };
}

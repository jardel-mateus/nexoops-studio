import { seedRegionalPositions } from "./application/regional-position-seed-service.js";
import type { RegionalPosition } from "./domain/regional-positions.js";
import { prisma } from "./infrastructure/prisma/client.js";

/**
 * Nexo Studio: accounts are user-managed (create, rename, delete). The seed
 * must never recreate an account the user removed or overwrite a name the
 * user changed, so it only runs on an empty database and only when asked.
 *
 *   NEXO_ACCOUNT_PRESET=none      (default) start with no regional accounts
 *   NEXO_ACCOUNT_PRESET=regional  first boot creates the 33 regions x A/B
 */
const preset = (process.env.NEXO_ACCOUNT_PRESET ?? "none").trim().toLowerCase();

async function upsertPosition(position: RegionalPosition): Promise<{ id: string }> {
  return prisma.instance.upsert({
    where: {
      regionNumber_slot: {
        regionNumber: position.regionNumber,
        slot: position.slot,
      },
    },
    create: {
      name: position.code,
      region: position.code,
      regionNumber: position.regionNumber,
      slot: position.slot,
      code: position.code,
      city: position.city,
      displayName: position.displayName,
      sortOrder: position.regionNumber * 2 + (position.slot === "B" ? 1 : 0),
      enabled: false,
      status: "PROVISIONING",
    },
    // User edits win: never rewrite an existing account.
    update: {},
    select: { id: true },
  });
}

async function main(): Promise<void> {
  if (preset !== "regional") {
    console.info("Seed: NEXO_ACCOUNT_PRESET=none — contas são criadas pelo usuário no painel.");
    return;
  }
  const existing = await prisma.instance.count({ where: { regionNumber: { not: null } } });
  if (existing > 0) {
    console.info(`Seed: ${existing} conta(s) já existem — modelo regional não reaplicado.`);
    return;
  }
  const workspace = await prisma.workspace.create({ data: { name: "Regiões", color: "#22c55e", icon: "map", sortOrder: 0 } });
  const result = await seedRegionalPositions({
    upsertPosition,
    upsertOwnedRecipientList: async ({ instanceId, code, city }) => {
      await prisma.instance.update({ where: { id: instanceId }, data: { workspaceId: workspace.id } });
      await prisma.recipientList.upsert({
        where: { instanceId },
        create: {
          instanceId,
          name: `Lista ${code} — ${city}`,
          description: `Lista independente da conta ${code}.`,
        },
        update: {},
      });
    },
  });
  console.info(`Seed concluído: ${result.positions} contas e ${result.lists} listas independentes.`);
}

void main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => prisma.$disconnect());

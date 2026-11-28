import { REGIONAL_POSITIONS } from "../domain/regional-positions.js";

export type SeededInstance = { id: string };

export interface RegionalPositionStore {
  upsertPosition(position: (typeof REGIONAL_POSITIONS)[number]): Promise<SeededInstance>;
  upsertOwnedRecipientList(input: {
    instanceId: string;
    code: string;
    city: string;
  }): Promise<void>;
}

/** Creates slots and their independent empty lists, never a Baileys session. */
export async function seedRegionalPositions(store: RegionalPositionStore): Promise<{ positions: number; lists: number }> {
  let lists = 0;
  for (const position of REGIONAL_POSITIONS) {
    const instance = await store.upsertPosition(position);
    await store.upsertOwnedRecipientList({
      instanceId: instance.id,
      code: position.code,
      city: position.city,
    });
    lists += 1;
  }
  return { positions: REGIONAL_POSITIONS.length, lists };
}

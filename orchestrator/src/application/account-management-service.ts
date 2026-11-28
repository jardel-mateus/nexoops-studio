import { Prisma, type PrismaClient } from "@prisma/client";
import { DomainError } from "../domain/errors.js";
import type { WhatsAppProvider } from "./whatsapp-provider.js";

/**
 * Nexo Studio: user-managed WhatsApp accounts and panels (containers).
 *
 * A free account is still a regular Instance with an internal sequential
 * `regionNumber` and slot "A". That keeps every existing rule untouched
 * (dashboard, multi-send, queue, contacts, notifications all key on
 * instanceId/regionNumber). What the user sees and edits is the name,
 * subtitle, short tag, color and panel.
 */

type Opt<T> = T | null | undefined;
export type WorkspaceInput = { name: string; color?: Opt<string>; icon?: Opt<string> };
export type WorkspacePatch = { name?: string | undefined; color?: Opt<string>; icon?: Opt<string>; collapsed?: boolean | undefined };
export type AccountInput = {
  name: string;
  subtitle?: Opt<string>;
  tag?: Opt<string>;
  workspaceId?: Opt<string>;
  accentColor?: Opt<string>;
};
export type AccountPatch = { [K in keyof AccountInput]?: AccountInput[K] | undefined };

const RESERVED_TAGS = new Set(["ADM"]);

export class AccountManagementService {
  public constructor(
    private readonly db: PrismaClient,
    private readonly sessions: WhatsAppProvider,
  ) {}

  public async listWorkspaces() {
    return this.db.workspace.findMany({
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: { id: true, name: true, color: true, icon: true, sortOrder: true, collapsed: true },
    });
  }

  public async createWorkspace(input: WorkspaceInput) {
    const last = await this.db.workspace.aggregate({ _max: { sortOrder: true } });
    return this.db.workspace.create({
      data: {
        name: input.name.trim(),
        color: input.color ?? null,
        icon: input.icon ?? null,
        sortOrder: (last._max.sortOrder ?? -1) + 1,
      },
      select: { id: true, name: true, color: true, icon: true, sortOrder: true, collapsed: true },
    });
  }

  public async updateWorkspace(id: string, input: WorkspacePatch) {
    return this.db.workspace.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.color !== undefined ? { color: input.color } : {}),
        ...(input.icon !== undefined ? { icon: input.icon } : {}),
        ...(input.collapsed !== undefined ? { collapsed: input.collapsed } : {}),
      },
      select: { id: true, name: true, color: true, icon: true, sortOrder: true, collapsed: true },
    });
  }

  /** Deleting a panel never deletes accounts: they move to "Sem painel". */
  public async deleteWorkspace(id: string) {
    await this.db.$transaction([
      this.db.instance.updateMany({ where: { workspaceId: id }, data: { workspaceId: null } }),
      this.db.workspace.delete({ where: { id } }),
    ]);
    return { deleted: true, id };
  }

  public async reorderWorkspaces(ids: readonly string[]) {
    await this.db.$transaction(ids.map((id, index) => this.db.workspace.update({ where: { id }, data: { sortOrder: index } })));
    return this.listWorkspaces();
  }

  /** Places accounts in a panel, in the given order. */
  public async arrangeAccounts(workspaceId: string | null, instanceIds: readonly string[]) {
    if (workspaceId) await this.db.workspace.findUniqueOrThrow({ where: { id: workspaceId }, select: { id: true } });
    await this.db.$transaction(
      instanceIds.map((id, index) =>
        this.db.instance.update({ where: { id }, data: { workspaceId, sortOrder: index } }),
      ),
    );
    return { arranged: instanceIds.length };
  }

  public async createAccount(input: AccountInput) {
    const name = input.name.trim();
    if (!name) throw new DomainError("Informe o nome da conta.", "ACCOUNT_NAME_REQUIRED");
    const tag = await this.uniqueTag(input.tag?.trim() || this.tagFromName(name));
    const [maxRegion, maxOrder] = await Promise.all([
      this.db.instance.aggregate({ _max: { regionNumber: true } }),
      this.db.instance.aggregate({ where: { workspaceId: input.workspaceId ?? null }, _max: { sortOrder: true } }),
    ]);
    const regionNumber = (maxRegion._max.regionNumber ?? 0) + 1;
    const instance = await this.db.instance.create({
      data: {
        // `name` is a unique internal key; the visible name is displayName.
        name: `conta-${regionNumber}-${Date.now().toString(36)}`,
        region: tag,
        regionNumber,
        slot: "A",
        code: tag,
        city: input.subtitle?.trim() || "",
        displayName: name,
        workspaceId: input.workspaceId ?? null,
        accentColor: input.accentColor ?? null,
        sortOrder: (maxOrder._max.sortOrder ?? -1) + 1,
        // Free accounts have no "1A"-style marker in contact names, so the
        // multi-send uses every eligible contact until the user sets a rule.
        campaignAudienceMode: "ALL_ELIGIBLE",
        enabled: false,
        status: "PROVISIONING",
      },
      select: { id: true },
    });
    await this.db.recipientList.upsert({
      where: { instanceId: instance.id },
      create: { instanceId: instance.id, name: `Lista ${tag} — ${name}`.slice(0, 120), description: `Lista independente da conta ${name}.`.slice(0, 500) },
      update: {},
    });
    return { instanceId: instance.id, code: tag };
  }

  public async updateAccount(id: string, input: AccountPatch) {
    const current = await this.db.instance.findUniqueOrThrow({ where: { id }, select: { code: true } });
    if (current.code === "ADM" && input.tag !== undefined && input.tag !== "ADM") {
      throw new DomainError("A conta Administrador mantém a etiqueta ADM.", "ADMIN_TAG_LOCKED");
    }
    const tag = input.tag !== undefined && input.tag?.trim() && input.tag.trim().toUpperCase() !== current.code
      ? await this.uniqueTag(input.tag.trim(), id)
      : undefined;
    await this.db.instance.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { displayName: input.name.trim() } : {}),
        ...(input.subtitle !== undefined ? { city: input.subtitle?.trim() ?? "" } : {}),
        ...(tag ? { code: tag, region: tag } : {}),
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
        ...(input.accentColor !== undefined ? { accentColor: input.accentColor } : {}),
      },
    });
    return { updated: true, instanceId: id };
  }

  /**
   * Disconnects WhatsApp, wipes the encrypted credentials and removes the
   * account. When campaign history protects the row (FK RESTRICT), the
   * account is archived instead: hidden everywhere and never reconnected.
   */
  public async deleteAccount(id: string): Promise<{ deleted: boolean; archived: boolean }> {
    const current = await this.db.instance.findUniqueOrThrow({ where: { id }, select: { code: true } });
    if (current.code === "ADM") throw new DomainError("A conta Administrador não pode ser excluída; use Remover conta.", "ADMIN_NOT_DELETABLE");
    await this.sessions.removeAccount(id);
    try {
      await this.db.$transaction([
        this.db.recipientList.deleteMany({ where: { instanceId: id } }),
        this.db.instance.delete({ where: { id } }),
      ]);
      return { deleted: true, archived: false };
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2003") throw error;
      await this.db.instance.update({
        where: { id },
        data: { archivedAt: new Date(), enabled: false, workspaceId: null, code: `X${id.replace(/-/g, "").slice(0, 15)}`.toUpperCase() },
      });
      return { deleted: false, archived: true };
    }
  }

  private tagFromName(name: string): string {
    const letters = name
      .normalize("NFKD")
      .replace(/\p{M}+/gu, "")
      .toUpperCase()
      .split(/[^A-Z0-9]+/u)
      .filter(Boolean);
    const tag = letters.length > 1 ? letters.map((word) => word[0]).join("") : letters[0] ?? "CT";
    return tag.slice(0, 6) || "CT";
  }

  private async uniqueTag(raw: string, exceptId?: string): Promise<string> {
    const base = raw.toUpperCase().replace(/\s+/g, "").slice(0, 12);
    if (!base) throw new DomainError("Etiqueta inválida.", "ACCOUNT_TAG_INVALID");
    if (RESERVED_TAGS.has(base)) throw new DomainError("A etiqueta ADM é reservada.", "ACCOUNT_TAG_RESERVED");
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const candidate = attempt === 0 ? base : `${base}${attempt + 1}`.slice(0, 16);
      const owner = await this.db.instance.findFirst({ where: { code: candidate }, select: { id: true } });
      if (!owner || owner.id === exceptId) return candidate;
    }
    throw new DomainError("Não foi possível gerar uma etiqueta única.", "ACCOUNT_TAG_EXHAUSTED");
  }
}

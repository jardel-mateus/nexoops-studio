import { Prisma, type PrismaClient } from "@prisma/client";
import { DomainError } from "../domain/errors.js";

const DEFAULT_STAGES: ReadonlyArray<{ name: string; color: string; outcome: string | null }> = [
  { name: "Novo contato", color: "#3b82f6", outcome: null },
  { name: "Em atendimento", color: "#f59e0b", outcome: null },
  { name: "Orçamento enviado", color: "#8b5cf6", outcome: null },
  { name: "Fechado", color: "#22c55e", outcome: "WON" },
  { name: "Perdido", color: "#94a3b8", outcome: "LOST" },
];

type Opt<T> = T | null | undefined;
export type CrmCardInput = {
  instanceId: string;
  contactJid?: Opt<string>;
  phone?: Opt<string>;
  name: string;
  email?: Opt<string>;
  stageId?: Opt<string>;
  tags?: string[] | undefined;
  value?: Opt<number>;
  assignee?: Opt<string>;
  notes?: Opt<string>;
  conversationId?: Opt<string>;
};
export type CrmCardPatch = { [K in keyof CrmCardInput]?: CrmCardInput[K] | undefined };

const cardSelect = {
  id: true,
  instanceId: true,
  contactJid: true,
  conversationId: true,
  name: true,
  phone: true,
  email: true,
  stageId: true,
  tags: true,
  value: true,
  assignee: true,
  notes: true,
  sortOrder: true,
  lastActivityAt: true,
  closedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.CrmCardSelect;

function serializeCard<T extends { value: Prisma.Decimal | null; lastActivityAt: Date; closedAt: Date | null; createdAt: Date; updatedAt: Date }>(card: T) {
  return {
    ...card,
    value: card.value === null ? null : Number(card.value),
    lastActivityAt: card.lastActivityAt.toISOString(),
    closedAt: card.closedAt?.toISOString() ?? null,
    createdAt: card.createdAt.toISOString(),
    updatedAt: card.updatedAt.toISOString(),
  };
}

function jidFromPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 8) throw new DomainError("Telefone inválido.", "CRM_INVALID_PHONE");
  return `${digits}@s.whatsapp.net`;
}

export class CrmService {
  public constructor(private readonly db: PrismaClient) {}

  public async listStages() {
    let stages = await this.db.crmStage.findMany({ orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] });
    if (stages.length === 0) {
      await this.db.crmStage.createMany({ data: DEFAULT_STAGES.map((stage, index) => ({ ...stage, sortOrder: index })) });
      stages = await this.db.crmStage.findMany({ orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] });
    }
    return stages.map((stage) => ({ id: stage.id, name: stage.name, color: stage.color, sortOrder: stage.sortOrder, outcome: stage.outcome }));
  }

  public async createStage(input: { name: string; color?: Opt<string>; outcome?: Opt<string> }) {
    const last = await this.db.crmStage.aggregate({ _max: { sortOrder: true } });
    return this.db.crmStage.create({ data: { name: input.name.trim(), color: input.color ?? null, outcome: input.outcome ?? null, sortOrder: (last._max.sortOrder ?? -1) + 1 } });
  }

  public async updateStage(id: string, input: { name?: string | undefined; color?: Opt<string>; outcome?: Opt<string> }) {
    return this.db.crmStage.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.color !== undefined ? { color: input.color } : {}),
        ...(input.outcome !== undefined ? { outcome: input.outcome } : {}),
      },
    });
  }

  /** Cards of a deleted column move to the first remaining column. */
  public async deleteStage(id: string) {
    const fallback = await this.db.crmStage.findFirst({ where: { id: { not: id } }, orderBy: { sortOrder: "asc" }, select: { id: true } });
    await this.db.$transaction([
      this.db.crmCard.updateMany({ where: { stageId: id }, data: { stageId: fallback?.id ?? null } }),
      this.db.crmStage.delete({ where: { id } }),
    ]);
    return { deleted: true };
  }

  public async reorderStages(ids: readonly string[]) {
    await this.db.$transaction(ids.map((id, index) => this.db.crmStage.update({ where: { id }, data: { sortOrder: index } })));
    return this.listStages();
  }

  public async listCards(filters: { instanceId?: string | undefined; search?: string | undefined; tag?: string | undefined }) {
    const search = filters.search?.trim();
    const cards = await this.db.crmCard.findMany({
      where: {
        ...(filters.instanceId ? { instanceId: filters.instanceId } : {}),
        ...(filters.tag ? { tags: { has: filters.tag } } : {}),
        ...(search
          ? { OR: [
              { name: { contains: search, mode: "insensitive" } },
              { phone: { contains: search.replace(/\D/g, "") || search } },
              { notes: { contains: search, mode: "insensitive" } },
            ] }
          : {}),
      },
      orderBy: [{ sortOrder: "asc" }, { lastActivityAt: "desc" }],
      take: 2_000,
      select: cardSelect,
    });
    return cards.map(serializeCard);
  }

  public async getCard(id: string) {
    const card = await this.db.crmCard.findUniqueOrThrow({ where: { id }, select: cardSelect });
    const [orders, messages] = await Promise.all([
      this.db.salesOrder.findMany({
        where: { instanceId: card.instanceId, contactJid: card.contactJid },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: { id: true, number: true, status: true, total: true, createdAt: true },
      }),
      this.db.inboundMessage.findMany({
        where: { instanceId: card.instanceId, contactJid: card.contactJid, groupJid: null },
        orderBy: { timestamp: "desc" },
        take: 30,
        select: { id: true, fromMe: true, text: true, caption: true, messageType: true, timestamp: true },
      }),
    ]);
    return {
      ...serializeCard(card),
      orders: orders.map((order) => ({ ...order, total: Number(order.total), createdAt: order.createdAt.toISOString() })),
      history: messages.reverse().map((message) => ({
        id: message.id,
        fromMe: message.fromMe,
        text: message.text ?? message.caption ?? (message.messageType === "text" ? "" : `[${message.messageType}]`),
        timestamp: message.timestamp.toISOString(),
      })),
    };
  }

  public async upsertCard(input: CrmCardInput) {
    const contactJid = input.contactJid?.trim() || (input.phone ? jidFromPhone(input.phone) : null);
    if (!contactJid) throw new DomainError("Informe o telefone do cliente.", "CRM_CONTACT_REQUIRED");
    const stageId = input.stageId ?? (await this.listStages())[0]?.id ?? null;
    const phone = input.phone?.replace(/\D/g, "") || contactJid.split("@")[0]?.replace(/\D/g, "") || null;
    const data = {
      name: input.name.trim(),
      phone,
      email: input.email ?? null,
      tags: (input.tags ?? []).map((tag) => tag.trim()).filter(Boolean).slice(0, 20),
      value: input.value ?? null,
      assignee: input.assignee ?? null,
      notes: input.notes ?? null,
      conversationId: input.conversationId ?? null,
    };
    const card = await this.db.crmCard.upsert({
      where: { instanceId_contactJid: { instanceId: input.instanceId, contactJid } },
      create: { instanceId: input.instanceId, contactJid, stageId, ...data },
      update: { ...data, lastActivityAt: new Date() },
      select: cardSelect,
    });
    return serializeCard(card);
  }

  public async updateCard(id: string, input: CrmCardPatch) {
    const data: Prisma.CrmCardUpdateInput = { lastActivityAt: new Date() };
    if (input.name !== undefined) data.name = input.name.trim();
    if (input.phone !== undefined) data.phone = input.phone?.replace(/\D/g, "") || null;
    if (input.email !== undefined) data.email = input.email;
    if (input.tags !== undefined) data.tags = input.tags.map((tag) => tag.trim()).filter(Boolean).slice(0, 20);
    if (input.value !== undefined) data.value = input.value;
    if (input.assignee !== undefined) data.assignee = input.assignee;
    if (input.notes !== undefined) data.notes = input.notes;
    if (input.stageId !== undefined) {
      const stage = input.stageId ? await this.db.crmStage.findUnique({ where: { id: input.stageId }, select: { outcome: true } }) : null;
      data.stage = input.stageId ? { connect: { id: input.stageId } } : { disconnect: true };
      data.closedAt = stage?.outcome ? new Date() : null;
    }
    return serializeCard(await this.db.crmCard.update({ where: { id }, data, select: cardSelect }));
  }

  /** Drag & drop: places a card in a column at a position. */
  public async moveCard(id: string, stageId: string, index: number) {
    const stage = await this.db.crmStage.findUniqueOrThrow({ where: { id: stageId }, select: { outcome: true } });
    const siblings = await this.db.crmCard.findMany({ where: { stageId, id: { not: id } }, orderBy: [{ sortOrder: "asc" }, { lastActivityAt: "desc" }], select: { id: true } });
    const ordered = siblings.map((card) => card.id);
    ordered.splice(Math.max(0, Math.min(index, ordered.length)), 0, id);
    await this.db.$transaction([
      this.db.crmCard.update({ where: { id }, data: { stageId, closedAt: stage.outcome ? new Date() : null, lastActivityAt: new Date() } }),
      ...ordered.map((cardId, position) => this.db.crmCard.update({ where: { id: cardId }, data: { sortOrder: position } })),
    ]);
    return { moved: true };
  }

  public async deleteCard(id: string) {
    await this.db.crmCard.delete({ where: { id } });
    return { deleted: true };
  }

  /** Creates the CRM card of a conversation (from the inbox), or returns the existing one. */
  public async cardFromConversation(conversationId: string) {
    const conversation = await this.db.conversation.findUniqueOrThrow({
      where: { id: conversationId },
      select: { id: true, instanceId: true, contactJid: true, contact: { select: { firstName: true, phoneE164: true } } },
    });
    const existing = await this.db.crmCard.findUnique({
      where: { instanceId_contactJid: { instanceId: conversation.instanceId, contactJid: conversation.contactJid } },
      select: cardSelect,
    });
    if (existing) return serializeCard(existing);
    const identity = await this.db.accountContactIdentity.findFirst({
      where: { instanceId: conversation.instanceId, canonicalJid: conversation.contactJid },
      orderBy: { updatedAt: "desc" },
      select: { displayName: true, phoneE164: true },
    });
    const phone = identity?.phoneE164 ?? conversation.contact?.phoneE164 ?? conversation.contactJid.split("@")[0] ?? null;
    return this.upsertCard({
      instanceId: conversation.instanceId,
      contactJid: conversation.contactJid,
      conversationId: conversation.id,
      name: identity?.displayName ?? conversation.contact?.firstName ?? (phone ? `+${phone.replace(/\D/g, "")}` : "Cliente"),
      phone,
    });
  }

  /** Keeps lastActivityAt fresh and creates cards automatically for new private chats. */
  public async touch(instanceId: string, contactJid: string, name: string | null, conversationId: string, autoCreate: boolean) {
    const updated = await this.db.crmCard.updateMany({ where: { instanceId, contactJid }, data: { lastActivityAt: new Date(), conversationId } });
    if (updated.count > 0 || !autoCreate) return;
    const stageId = (await this.listStages())[0]?.id ?? null;
    const phone = contactJid.endsWith("@s.whatsapp.net") ? contactJid.split("@")[0] ?? null : null;
    await this.db.crmCard.create({
      data: { instanceId, contactJid, conversationId, stageId, name: name ?? (phone ? `+${phone}` : "Cliente"), phone },
    }).catch((error: unknown) => {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002")) throw error;
    });
  }
}

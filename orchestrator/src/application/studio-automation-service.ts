import type { PrismaClient } from "@prisma/client";
import type { Logger } from "pino";
import type { InboxEventHub } from "./inbox-event-hub.js";
import type { CrmService } from "./crm-service.js";
import type { SalesService } from "./sales-service.js";
import type { StudioAiService } from "./studio-ai-service.js";
import { accountAttendanceMode, configForAccount, type AttendanceConfig, type StudioSettingsService } from "./studio-settings-service.js";

/**
 * Nexo Studio automation: 24h attendance bot + CRM activity.
 *
 * It never touches the WhatsApp ingest path. The session manager persists a
 * message and publishes "messages" for the account; this service then reads
 * the newest private inbound messages from PostgreSQL and decides what to do.
 * Replies go through the normal inbox reply (same persistence as a human reply).
 */

type SendReply = (conversationId: string, instanceId: string, text: string, actor: string) => Promise<unknown>;

const BOT_ACTOR = "studio-bot";
const MAX_MESSAGE_AGE_MS = 15 * 60_000;
/** A reply typed by a person this long after the bot's last message means a human took over. */
const HUMAN_GRACE_MS = 20_000;

export function normalizeText(value: string): string {
  return value.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function isWithinBusinessHours(config: Pick<AttendanceConfig, "businessHours" | "timezone">, now = new Date()): boolean {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-US", { timeZone: config.timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  } catch {
    parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Sao_Paulo", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  }
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.find((part) => part.type === "weekday")?.value ?? "");
  const minutes = Number(parts.find((part) => part.type === "hour")?.value ?? 0) * 60 + Number(parts.find((part) => part.type === "minute")?.value ?? 0);
  const today = config.businessHours.find((entry) => entry.day === weekday);
  if (!today?.enabled) return false;
  const toMinutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
  const open = toMinutes(today.open);
  const close = toMinutes(today.close);
  return close > open ? minutes >= open && minutes < close : minutes >= open || minutes < close;
}

export type BotDecision = {
  replies: string[];
  menuNode: string | null;
  handoff: boolean;
  useAi: boolean;
  approveQuote: boolean;
};

/** Pure decision logic (unit-tested): what the bot answers to one inbound text. */
export function decideBotReply(input: {
  config: AttendanceConfig;
  text: string;
  inHours: boolean;
  greetingDue: boolean;
  menuNode: string | null;
  hasPendingQuote: boolean;
  aiAvailable: boolean;
}): BotDecision {
  const { config } = input;
  const normalized = normalizeText(input.text);
  const replies: string[] = [];
  const menuText = () => [config.menu.intro, ...config.menu.options.map((option) => `*${option.key}* — ${option.label}`)].join("\n");

  if (input.hasPendingQuote && /^(aprovo|aprovado|aprovar|ok aprovo|pode fechar|fechado)$/u.test(normalized)) {
    return { replies: [], menuNode: null, handoff: false, useAi: false, approveQuote: true };
  }
  if (normalized && config.handoff.keywords.some((keyword) => normalized.includes(normalizeText(keyword)))) {
    return { replies: [config.handoff.text], menuNode: null, handoff: true, useAi: false, approveQuote: false };
  }
  if (config.menu.enabled && input.menuNode === "root") {
    const option = config.menu.options.find((item) => normalizeText(item.key) === normalized || normalizeText(item.label) === normalized);
    if (option) {
      if (option.reply.trim()) replies.push(option.reply);
      return { replies, menuNode: null, handoff: option.handoff, useAi: false, approveQuote: false };
    }
  }
  if (input.greetingDue) {
    if (config.greeting.enabled && config.greeting.text.trim()) replies.push(config.greeting.text);
    if (!input.inHours && config.away.enabled && config.away.text.trim()) replies.push(config.away.text);
    if (config.menu.enabled && config.menu.options.length > 0) {
      replies.push(menuText());
      return { replies, menuNode: "root", handoff: false, useAi: false, approveQuote: false };
    }
    const aiNow = input.aiAvailable && (config.ai.when === "ALWAYS" || !input.inHours);
    return { replies, menuNode: null, handoff: false, useAi: aiNow, approveQuote: false };
  }
  if (config.menu.enabled && input.menuNode === "root") {
    // Free text while the menu is open: AI when allowed, otherwise repeat the menu.
    const aiNow = input.aiAvailable && (config.ai.when === "ALWAYS" || !input.inHours);
    if (aiNow) return { replies: [], menuNode: null, handoff: false, useAi: true, approveQuote: false };
    return { replies: [[config.menu.invalidText, ...config.menu.options.map((option) => `*${option.key}* — ${option.label}`)].join("\n")], menuNode: "root", handoff: false, useAi: false, approveQuote: false };
  }
  const aiNow = input.aiAvailable && (config.ai.when === "ALWAYS" || !input.inHours);
  return { replies: [], menuNode: input.menuNode, handoff: false, useAi: aiNow, approveQuote: false };
}

export class StudioAutomationService {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly running = new Set<string>();
  private readonly startedAt = new Date();
  /** Per account: newest stored message already looked at. */
  private readonly watermarks = new Map<string, Date>();
  private unsubscribe: (() => void) | null = null;

  public constructor(
    private readonly db: PrismaClient,
    private readonly events: InboxEventHub,
    private readonly settings: StudioSettingsService,
    private readonly crm: CrmService,
    private readonly sales: SalesService,
    private readonly ai: StudioAiService,
    private readonly sendReply: SendReply,
    private readonly logger: Logger,
  ) {}

  public start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = this.events.subscribe((event) => {
      if (event.kind !== "messages") return;
      const existing = this.timers.get(event.instanceId);
      if (existing) clearTimeout(existing);
      // Debounce bursts (history sync, albums) into one pass per account.
      this.timers.set(event.instanceId, setTimeout(() => {
        this.timers.delete(event.instanceId);
        void this.process(event.instanceId).catch((error: unknown) => this.logger.warn({ err: error, instanceId: event.instanceId }, "automação do Studio falhou"));
      }, 1_500));
    });
  }

  public stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private async process(instanceId: string): Promise<void> {
    if (this.running.has(instanceId)) {
      // Run again right after the current pass so no message is skipped.
      this.timers.set(instanceId, setTimeout(() => void this.process(instanceId).catch(() => undefined), 2_000));
      return;
    }
    this.running.add(instanceId);
    try {
      const modules = await this.settings.getModules();
      if (!modules.crm && !modules.attendance) return;
      const config = modules.attendance ? await this.settings.getAttendance() : null;
      const botEnabled = Boolean(config?.enabled && config.instanceIds.includes(instanceId));

      const since = new Date(Math.max(this.startedAt.getTime(), Date.now() - MAX_MESSAGE_AGE_MS));
      // Only rows stored since the previous pass: group-heavy accounts fire
      // "messages" constantly, and re-checking every recent chat each time
      // competed with the Conversas screen for the database.
      const watermark = this.watermarks.get(instanceId) ?? this.startedAt;
      const recent = await this.db.inboundMessage.findMany({
        where: { instanceId, fromMe: false, groupJid: null, timestamp: { gte: since }, createdAt: { gt: watermark } },
        orderBy: { timestamp: "desc" },
        take: 200,
        select: { id: true, conversationId: true, contactJid: true, remoteJid: true, text: true, caption: true, timestamp: true, createdAt: true },
      });
      if (recent.length === 0) return;
      this.watermarks.set(instanceId, recent.reduce((max, message) => (message.createdAt > max ? message.createdAt : max), watermark));
      const latestByConversation = new Map<string, (typeof recent)[number]>();
      for (const message of recent) {
        if (!/@(s\.whatsapp\.net|lid)$/u.test(message.contactJid)) continue;
        if (!latestByConversation.has(message.conversationId)) latestByConversation.set(message.conversationId, message);
      }
      for (const message of [...latestByConversation.values()].slice(0, 40)) {
        if (modules.crm) {
          const name = await this.contactName(instanceId, message.contactJid);
          await this.crm.touch(instanceId, message.contactJid, name, message.conversationId, true).catch(() => undefined);
        }
        if (botEnabled && config) await this.handleBot(instanceId, message, configForAccount(config, instanceId), modules.ai, modules.catalog);
      }
    } finally {
      this.running.delete(instanceId);
    }
  }

  private async handleBot(
    instanceId: string,
    message: { id: string; conversationId: string; contactJid: string; text: string | null; caption: string | null; timestamp: Date },
    config: AttendanceConfig,
    aiModule: boolean,
    catalogModule: boolean,
  ): Promise<void> {
    const state = await this.db.attendanceState.upsert({
      where: { instanceId_contactJid: { instanceId, contactJid: message.contactJid } },
      create: { instanceId, contactJid: message.contactJid },
      update: {},
    });
    if (state.lastSeenMessageAt && state.lastSeenMessageAt >= message.timestamp) return;
    // Claim atomically: two passes never answer the same message.
    const claimed = await this.db.attendanceState.updateMany({
      where: { id: state.id, OR: [{ lastSeenMessageAt: null }, { lastSeenMessageAt: { lt: message.timestamp } }] },
      data: { lastSeenMessageAt: message.timestamp },
    });
    if (claimed.count === 0) return;
    if (state.mode === "PAUSED") return;
    if (config.onlyUnsavedContacts && (await this.isSavedContact(instanceId, message.contactJid))) return;

    const quietMs = config.handoff.quietHours * 3_600_000;
    const now = Date.now();
    const human = await this.humanActivity(message.conversationId, state, quietMs, now);
    if (human) {
      if (state.mode !== "HUMAN") await this.db.attendanceState.update({ where: { id: state.id }, data: { mode: "HUMAN", humanSince: human, menuNode: null } });
      return;
    }
    if (state.mode === "HUMAN" && state.humanSince && now - state.humanSince.getTime() < quietMs) return;

    const greetingDue = !state.lastBotAt || now - state.lastBotAt.getTime() > config.greeting.cooldownHours * 3_600_000 || state.mode === "HUMAN";
    const pendingQuote = catalogModule
      ? await this.db.salesOrder.findFirst({ where: { instanceId, contactJid: message.contactJid, status: "SENT" }, orderBy: { createdAt: "desc" }, select: { id: true, number: true } })
      : null;
    const aiAvailable = aiModule && config.ai.enabled;
    const decision = decideBotReply({
      config,
      text: message.text ?? message.caption ?? "",
      inHours: isWithinBusinessHours(config),
      greetingDue,
      menuNode: state.mode === "HUMAN" ? null : state.menuNode,
      hasPendingQuote: Boolean(pendingQuote),
      aiAvailable,
    });

    const replies = [...decision.replies];
    if (decision.approveQuote && pendingQuote) {
      await this.sales.updateOrder(pendingQuote.id, { status: "APPROVED" });
      replies.push(`Orçamento #${pendingQuote.number} aprovado! ✅ Obrigado. Em instantes um atendente confirma os próximos passos.`);
    }
    if (decision.useAi) {
      try {
        replies.push(await this.ai.replyForConversation(message.conversationId));
      } catch (error) {
        this.logger.warn({ err: error, instanceId }, "IA do atendimento indisponível");
      }
    }
    if (replies.length === 0) {
      await this.db.attendanceState.update({ where: { id: state.id }, data: { menuNode: decision.menuNode, mode: "BOT" } });
      return;
    }
    const name = await this.contactName(instanceId, message.contactJid);
    const firstName = name?.split(/\s+/u)[0] ?? "";
    const catalog = replies.some((text) => text.includes("{catalogo}")) ? await this.sales.catalogText() : "";
    for (const [index, raw] of replies.entries()) {
      const text = raw
        .replaceAll("{nome}", firstName)
        .replaceAll("{catalogo}", catalog)
        .replace(/,\s*!/gu, "!")
        .replace(/\s{2,}!/gu, "!")
        .trim();
      if (!text) continue;
      if (index > 0) await new Promise((resolve) => setTimeout(resolve, 1_200));
      await this.sendReply(message.conversationId, instanceId, text, BOT_ACTOR);
    }
    await this.db.attendanceState.update({
      where: { id: state.id },
      data: {
        lastBotAt: new Date(),
        menuNode: decision.handoff ? null : decision.menuNode,
        mode: decision.handoff || decision.approveQuote ? "HUMAN" : "BOT",
        humanSince: decision.handoff || decision.approveQuote ? new Date() : null,
      },
    });
  }

  /** When a person (not the bot) replied recently, returns that moment. */
  private async humanActivity(
    conversationId: string,
    state: { lastBotAt: Date | null; resumedAt: Date | null },
    quietMs: number,
    now: number,
  ): Promise<Date | null> {
    const lastOutbound = await this.db.inboundMessage.findFirst({
      where: { conversationId, fromMe: true },
      orderBy: { timestamp: "desc" },
      select: { timestamp: true },
    });
    if (!lastOutbound) return null;
    const botAt = Math.max(state.lastBotAt?.getTime() ?? 0, state.resumedAt?.getTime() ?? 0);
    const at = lastOutbound.timestamp.getTime();
    return at > botAt + HUMAN_GRACE_MS && now - at < quietMs ? lastOutbound.timestamp : null;
  }

  private async conversationContext(conversationId: string) {
    const conversation = await this.db.conversation.findUniqueOrThrow({ where: { id: conversationId }, select: { id: true, instanceId: true, contactJid: true } });
    const [modules, attendance] = await Promise.all([this.settings.getModules(), this.settings.getAttendance()]);
    const mode = modules.attendance ? accountAttendanceMode(attendance, conversation.instanceId) : "OFF";
    return { conversation, modules, attendance, mode };
  }

  /** Bot state of one conversation, for the indicator in the conversation header. */
  public async conversationStatus(conversationId: string): Promise<{ accountMode: string; state: "OFF" | "ACTIVE" | "HUMAN" | "PAUSED"; resumesAt: string | null; lastBotAt: string | null }> {
    const { conversation, attendance, mode } = await this.conversationContext(conversationId);
    if (mode === "OFF") return { accountMode: mode, state: "OFF", resumesAt: null, lastBotAt: null };
    const state = await this.db.attendanceState.findUnique({ where: { instanceId_contactJid: { instanceId: conversation.instanceId, contactJid: conversation.contactJid } } });
    const lastBotAt = state?.lastBotAt?.toISOString() ?? null;
    if (state?.mode === "PAUSED") return { accountMode: mode, state: "PAUSED", resumesAt: null, lastBotAt };
    const quietMs = attendance.handoff.quietHours * 3_600_000;
    const now = Date.now();
    const human = await this.humanActivity(conversation.id, { lastBotAt: state?.lastBotAt ?? null, resumedAt: state?.resumedAt ?? null }, quietMs, now);
    const since = human ?? (state?.mode === "HUMAN" && state.humanSince && now - state.humanSince.getTime() < quietMs ? state.humanSince : null);
    if (since) return { accountMode: mode, state: "HUMAN", resumesAt: new Date(since.getTime() + quietMs).toISOString(), lastBotAt };
    return { accountMode: mode, state: "ACTIVE", resumesAt: null, lastBotAt };
  }

  public async pauseConversation(conversationId: string) {
    const { conversation } = await this.conversationContext(conversationId);
    await this.db.attendanceState.upsert({
      where: { instanceId_contactJid: { instanceId: conversation.instanceId, contactJid: conversation.contactJid } },
      create: { instanceId: conversation.instanceId, contactJid: conversation.contactJid, mode: "PAUSED" },
      update: { mode: "PAUSED", menuNode: null },
    });
    return this.conversationStatus(conversationId);
  }

  /** Reactivates the bot in a conversation and answers the customer's last message right away. */
  public async resumeConversation(conversationId: string) {
    const { conversation, modules, attendance, mode } = await this.conversationContext(conversationId);
    await this.db.attendanceState.upsert({
      where: { instanceId_contactJid: { instanceId: conversation.instanceId, contactJid: conversation.contactJid } },
      create: { instanceId: conversation.instanceId, contactJid: conversation.contactJid, mode: "BOT", resumedAt: new Date() },
      update: { mode: "BOT", humanSince: null, resumedAt: new Date(), lastSeenMessageAt: null, menuNode: null },
    });
    if (mode !== "OFF") {
      const latest = await this.db.inboundMessage.findFirst({
        where: { conversationId: conversation.id, groupJid: null },
        orderBy: { timestamp: "desc" },
        select: { id: true, conversationId: true, contactJid: true, text: true, caption: true, timestamp: true, fromMe: true },
      });
      // Only answer when the customer spoke last (never talk over our own reply).
      if (latest && !latest.fromMe) {
        await this.handleBot(conversation.instanceId, latest, configForAccount(attendance, conversation.instanceId), modules.ai, modules.catalog)
          .catch((error: unknown) => this.logger.warn({ err: error, conversationId }, "resposta ao reativar falhou"));
      }
    }
    return this.conversationStatus(conversationId);
  }

  /** Saved in the phone's address book (synced by WhatsApp) or named by hand in the platform. */
  private async isSavedContact(instanceId: string, contactJid: string): Promise<boolean> {
    const saved = await this.db.accountContactIdentity.findFirst({
      where: { instanceId, canonicalJid: contactJid, nameSource: { in: ["SAVED_CONTACT", "ADDRESS_BOOK", "MANUAL", "MANUAL_NEXO"] } },
      select: { id: true },
    });
    return Boolean(saved);
  }

  private async contactName(instanceId: string, contactJid: string): Promise<string | null> {
    const identity = await this.db.accountContactIdentity.findFirst({
      where: { instanceId, canonicalJid: contactJid },
      orderBy: { updatedAt: "desc" },
      select: { displayName: true },
    });
    return identity?.displayName?.trim() || null;
  }
}

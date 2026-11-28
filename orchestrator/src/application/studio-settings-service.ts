import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";

/**
 * Nexo Studio settings live in the existing IntegrationSetting key/value table,
 * so optional modules need no extra schema to be switched on or off.
 */

export const studioModulesSchema = z.object({
  // Off by default: the core is Conversas + Multi-envio; these are opt-in.
  crm: z.boolean().default(false),
  catalog: z.boolean().default(false),
  productivity: z.boolean().default(false),
  // Both send messages / download a model on their own: off until the user turns them on.
  attendance: z.boolean().default(false),
  ai: z.boolean().default(false),
});
export type StudioModules = z.infer<typeof studioModulesSchema>;
/**
 * Partial updates must NOT fill defaults: `.partial()` on a schema with
 * `.default()` turns every missing key into its default, so switching one
 * module on silently switched the others off.
 */
export const studioModulesPatchSchema = z.object({
  crm: z.boolean().optional(),
  catalog: z.boolean().optional(),
  productivity: z.boolean().optional(),
  attendance: z.boolean().optional(),
  ai: z.boolean().optional(),
}).strict();

const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u);
export const attendanceConfigSchema = z.object({
  enabled: z.boolean().default(false),
  /** Accounts the automation answers for. Empty = none. */
  instanceIds: z.array(z.string().uuid()).max(500).default([]),
  /**
   * Per-account mode: MENU (greeting + numbered menu), MENU_AI (menu, AI for
   * free questions), AI (the AI talks for you, no menu). Missing = MENU, or
   * MENU_AI when the global "Respostas com IA" switch is on.
   */
  accountModes: z.record(z.string().uuid(), z.enum(["MENU", "MENU_AI", "AI"])).default({}),
  /**
   * Personal numbers: answer only people NOT saved in the phone's address
   * book (new customers). Friends and family saved in the phone are ignored.
   */
  onlyUnsavedContacts: z.boolean().default(true),
  timezone: z.string().max(60).default("America/Sao_Paulo"),
  businessHours: z
    .array(z.object({ day: z.number().int().min(0).max(6), enabled: z.boolean(), open: timeSchema, close: timeSchema }))
    .length(7)
    .default([
      { day: 0, enabled: false, open: "09:00", close: "13:00" },
      { day: 1, enabled: true, open: "08:00", close: "18:00" },
      { day: 2, enabled: true, open: "08:00", close: "18:00" },
      { day: 3, enabled: true, open: "08:00", close: "18:00" },
      { day: 4, enabled: true, open: "08:00", close: "18:00" },
      { day: 5, enabled: true, open: "08:00", close: "18:00" },
      { day: 6, enabled: true, open: "08:00", close: "12:00" },
    ]),
  greeting: z.object({
    enabled: z.boolean().default(true),
    text: z.string().max(2_000).default("Olá, {nome}! 👋 Obrigado por falar com a gente."),
    /** A new greeting only after this many hours without bot contact. */
    cooldownHours: z.number().min(1).max(720).default(12),
  }).default({ enabled: true, text: "Olá, {nome}! 👋 Obrigado por falar com a gente.", cooldownHours: 12 }),
  away: z.object({
    enabled: z.boolean().default(true),
    text: z.string().max(2_000).default("No momento estamos fora do horário de atendimento. Deixe sua mensagem que respondemos assim que possível. 🕐"),
  }).default({ enabled: true, text: "No momento estamos fora do horário de atendimento. Deixe sua mensagem que respondemos assim que possível. 🕐" }),
  menu: z.object({
    enabled: z.boolean().default(true),
    intro: z.string().max(1_000).default("Como podemos ajudar? Responda com o número:"),
    options: z
      .array(z.object({
        key: z.string().trim().min(1).max(4),
        label: z.string().trim().min(1).max(80),
        reply: z.string().max(2_000).default(""),
        handoff: z.boolean().default(false),
      }))
      .max(12)
      .default([
        { key: "1", label: "Fazer um orçamento", reply: "Perfeito! Me conte o que você precisa (produto e quantidade) que já preparamos seu orçamento. 📝", handoff: true },
        { key: "2", label: "Ver produtos e preços", reply: "{catalogo}", handoff: false },
        { key: "3", label: "Acompanhar meu pedido", reply: "Me informe o número do pedido que eu verifico para você. 📦", handoff: true },
        { key: "4", label: "Falar com um atendente", reply: "Certo! Já chamei um atendente, só um instante. 🙋", handoff: true },
      ]),
    invalidText: z.string().max(1_000).default("Não entendi. 🤔 Responda só com o número de uma das opções:"),
  }).default({
    enabled: true,
    intro: "Como podemos ajudar? Responda com o número:",
    options: [
      { key: "1", label: "Fazer um orçamento", reply: "Perfeito! Me conte o que você precisa (produto e quantidade) que já preparamos seu orçamento. 📝", handoff: true },
      { key: "2", label: "Ver produtos e preços", reply: "{catalogo}", handoff: false },
      { key: "3", label: "Acompanhar meu pedido", reply: "Me informe o número do pedido que eu verifico para você. 📦", handoff: true },
      { key: "4", label: "Falar com um atendente", reply: "Certo! Já chamei um atendente, só um instante. 🙋", handoff: true },
    ],
    invalidText: "Não entendi. 🤔 Responda só com o número de uma das opções:",
  }),
  handoff: z.object({
    keywords: z.array(z.string().trim().min(2).max(40)).max(20).default(["atendente", "humano", "pessoa"]),
    text: z.string().max(1_000).default("Certo! Já chamei um atendente, só um instante. 🙋"),
    /** After a handoff (or a reply typed by a person) the bot stays quiet this long. */
    quietHours: z.number().min(0.25).max(720).default(4),
  }).default({ keywords: ["atendente", "humano", "pessoa"], text: "Certo! Já chamei um atendente, só um instante. 🙋", quietHours: 4 }),
  ai: z.object({
    enabled: z.boolean().default(false),
    /** ALWAYS: AI answers free questions; OUTSIDE_HOURS: only outside business hours. */
    when: z.enum(["ALWAYS", "OUTSIDE_HOURS"]).default("OUTSIDE_HOURS"),
  }).default({ enabled: false, when: "OUTSIDE_HOURS" }),
});
export type AttendanceConfig = z.infer<typeof attendanceConfigSchema>;
export type AccountAttendanceMode = "OFF" | "MENU" | "MENU_AI" | "AI";

export function accountAttendanceMode(config: AttendanceConfig, instanceId: string): AccountAttendanceMode {
  if (!config.enabled || !config.instanceIds.includes(instanceId)) return "OFF";
  return config.accountModes[instanceId] ?? (config.ai.enabled ? "MENU_AI" : "MENU");
}

/** The attendance config as one account sees it (its mode decides menu/AI). */
export function configForAccount(config: AttendanceConfig, instanceId: string): AttendanceConfig {
  const mode = accountAttendanceMode(config, instanceId);
  if (mode === "AI") {
    return {
      ...config,
      greeting: { ...config.greeting, enabled: false },
      away: { ...config.away, enabled: false },
      menu: { ...config.menu, enabled: false },
      ai: { enabled: true, when: "ALWAYS" },
    };
  }
  if (mode === "MENU") return { ...config, ai: { ...config.ai, enabled: false } };
  if (mode === "MENU_AI") return { ...config, ai: { ...config.ai, enabled: true } };
  return config;
}

export const aiConfigSchema = z.object({
  baseUrl: z.string().url().default("http://127.0.0.1:35434"),
  model: z.string().trim().min(1).max(120).default("qwen2.5:7b"),
  temperature: z.number().min(0).max(1.5).default(0.4),
  businessName: z.string().max(120).default(""),
  /** Free text the AI uses as the source of truth: what the business does, prices, policies, address... */
  knowledge: z.string().max(20_000).default(""),
  tone: z.string().max(300).default("Cordial, objetivo e em português do Brasil. Use no máximo 1 emoji."),
  maxReplyChars: z.number().int().min(80).max(2_000).default(600),
  includeCatalog: z.boolean().default(true),
});
export type AiConfig = z.infer<typeof aiConfigSchema>;
export const aiConfigPatchSchema = z.object({
  baseUrl: z.string().url().optional(),
  model: z.string().trim().min(1).max(120).optional(),
  temperature: z.number().min(0).max(1.5).optional(),
  businessName: z.string().max(120).optional(),
  knowledge: z.string().max(20_000).optional(),
  tone: z.string().max(300).optional(),
  maxReplyChars: z.number().int().min(80).max(2_000).optional(),
  includeCatalog: z.boolean().optional(),
});

type Patch<T> = { [K in keyof T]?: T[K] | undefined };

const KEYS = {
  modules: "studio.modules",
  attendance: "studio.attendance",
  ai: "studio.ai",
} as const;

export class StudioSettingsService {
  private cache = new Map<string, { at: number; value: unknown }>();

  public constructor(private readonly db: PrismaClient) {}

  public getModules(): Promise<StudioModules> {
    return this.read(KEYS.modules, studioModulesSchema);
  }
  public setModules(patch: Patch<StudioModules>): Promise<StudioModules> {
    return this.patch(KEYS.modules, studioModulesSchema, patch);
  }
  public getAttendance(): Promise<AttendanceConfig> {
    return this.read(KEYS.attendance, attendanceConfigSchema);
  }
  public setAttendance(value: unknown): Promise<AttendanceConfig> {
    return this.write(KEYS.attendance, attendanceConfigSchema, value);
  }
  /** One-click: sets an account's automatic attendance and turns on whatever it needs. */
  public async setAccountMode(instanceId: string, mode: AccountAttendanceMode): Promise<{ attendance: AttendanceConfig; modules: StudioModules }> {
    const current = await this.getAttendance();
    const instanceIds = current.instanceIds.filter((id) => id !== instanceId);
    const accountModes = { ...current.accountModes };
    delete accountModes[instanceId];
    if (mode !== "OFF") {
      instanceIds.push(instanceId);
      accountModes[instanceId] = mode;
    }
    const attendance = await this.setAttendance({ ...current, instanceIds, accountModes, enabled: current.enabled || mode !== "OFF" });
    const modules = mode === "OFF"
      ? await this.getModules()
      : await this.setModules({ attendance: true, ...(mode !== "MENU" ? { ai: true } : {}) });
    return { attendance, modules };
  }

  public getAi(): Promise<AiConfig> {
    return this.read(KEYS.ai, aiConfigSchema);
  }
  public setAi(patch: Patch<AiConfig>): Promise<AiConfig> {
    return this.patch(KEYS.ai, aiConfigSchema, patch);
  }

  private async read<T>(key: string, schema: z.ZodType<T>): Promise<T> {
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < 3_000) return cached.value as T;
    const row = await this.db.integrationSetting.findUnique({ where: { key } });
    const parsed = schema.safeParse(row?.value ?? {});
    const value = parsed.success ? parsed.data : schema.parse({});
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  private async write<T>(key: string, schema: z.ZodType<T>, input: unknown): Promise<T> {
    const value = schema.parse(input);
    await this.db.integrationSetting.upsert({
      where: { key },
      create: { key, value: value as Prisma.InputJsonValue },
      update: { value: value as Prisma.InputJsonValue },
    });
    this.cache.set(key, { at: Date.now(), value });
    return value;
  }

  private async patch<T extends object>(key: string, schema: z.ZodType<T>, patch: Patch<T>): Promise<T> {
    const current = await this.read(key, schema);
    const defined = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
    return this.write(key, schema, { ...current, ...defined });
  }
}

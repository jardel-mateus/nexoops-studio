import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError } from "../domain/errors.js";
import type { CrmService } from "../application/crm-service.js";
import type { InboxService } from "../application/inbox-service.js";
import type { ProductivityService } from "../application/productivity-service.js";
import type { StudioAutomationService } from "../application/studio-automation-service.js";
import type { CatalogImportService } from "../application/catalog-import-service.js";
import { ORDER_STATUSES, type SalesService } from "../application/sales-service.js";
import { SUGGESTED_MODELS, type StudioAiService } from "../application/studio-ai-service.js";
import { accountAttendanceMode, aiConfigPatchSchema, attendanceConfigSchema, studioModulesPatchSchema, type StudioSettingsService } from "../application/studio-settings-service.js";

export type StudioDependencies = {
  settings: StudioSettingsService;
  crm: CrmService;
  sales: SalesService;
  ai: StudioAiService;
  productivity: ProductivityService;
  inbox?: InboxService | undefined;
  automation?: StudioAutomationService | undefined;
  catalogImport?: CatalogImportService | undefined;
};

const idSchema = z.string().uuid();
const optText = (max: number) => z.string().trim().max(max).nullable().optional();
const colorSchema = z.string().trim().regex(/^#[0-9a-fA-F]{3,8}$/u).nullable().optional();

async function requireModule(deps: StudioDependencies, key: "crm" | "catalog" | "attendance" | "productivity" | "ai") {
  const modules = await deps.settings.getModules();
  if (!modules[key]) throw new DomainError("Este módulo está desligado. Ligue em Configurações › Módulos.", "MODULE_DISABLED");
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any logger/server flavor of the app
export function registerStudioRoutes<App extends FastifyInstance<any, any, any, any>>(app: App, deps: StudioDependencies): void {
  // ---------- Modules ----------
  app.get("/v1/studio/modules", async () => deps.settings.getModules());
  app.put("/v1/studio/modules", async (request) => {
    const modules = await deps.settings.setModules(studioModulesPatchSchema.parse(request.body));
    // Turning the AI on starts the model download right away.
    if (modules.ai) void deps.ai.ensureModel().catch(() => undefined);
    return modules;
  });

  // ---------- 24h attendance ----------
  app.get("/v1/studio/attendance", async () => deps.settings.getAttendance());
  app.put("/v1/studio/attendance", async (request) => deps.settings.setAttendance(attendanceConfigSchema.parse(request.body)));
  const automation = () => {
    if (!deps.automation) throw new DomainError("Atendimento automático indisponível.", "AUTOMATION_UNAVAILABLE", true);
    return deps.automation;
  };
  app.get("/v1/studio/attendance/conversation/:conversationId", async (request) => {
    const { conversationId } = z.object({ conversationId: idSchema }).parse(request.params);
    return automation().conversationStatus(conversationId);
  });
  app.post("/v1/studio/attendance/conversation/:conversationId/resume", async (request) => {
    const { conversationId } = z.object({ conversationId: idSchema }).parse(request.params);
    return automation().resumeConversation(conversationId);
  });
  app.post("/v1/studio/attendance/conversation/:conversationId/pause", async (request) => {
    const { conversationId } = z.object({ conversationId: idSchema }).parse(request.params);
    return automation().pauseConversation(conversationId);
  });
  app.get("/v1/studio/attendance/account/:instanceId", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    const [config, modules, ai] = await Promise.all([deps.settings.getAttendance(), deps.settings.getModules(), deps.settings.getAi()]);
    return { mode: accountAttendanceMode(config, instanceId), modules, knowledgeFilled: ai.knowledge.trim().length > 0, onlyUnsavedContacts: config.onlyUnsavedContacts };
  });
  app.put("/v1/studio/attendance/options", async (request) => {
    const { onlyUnsavedContacts } = z.object({ onlyUnsavedContacts: z.boolean() }).parse(request.body);
    const current = await deps.settings.getAttendance();
    const saved = await deps.settings.setAttendance({ ...current, onlyUnsavedContacts });
    return { onlyUnsavedContacts: saved.onlyUnsavedContacts };
  });
  app.put("/v1/studio/attendance/account/:instanceId", async (request) => {
    const { instanceId } = z.object({ instanceId: idSchema }).parse(request.params);
    const { mode } = z.object({ mode: z.enum(["OFF", "MENU", "MENU_AI", "AI"]) }).parse(request.body);
    const result = await deps.settings.setAccountMode(instanceId, mode);
    if (mode === "MENU_AI" || mode === "AI") void deps.ai.ensureModel().catch(() => undefined);
    return { mode: accountAttendanceMode(result.attendance, instanceId), modules: result.modules };
  });

  // ---------- AI ----------
  app.get("/v1/studio/ai", async () => ({ config: await deps.settings.getAi(), status: await deps.ai.status(), suggested: SUGGESTED_MODELS }));
  app.put("/v1/studio/ai", async (request) => {
    const config = await deps.settings.setAi(aiConfigPatchSchema.parse(request.body));
    // Choosing another model downloads it automatically.
    void deps.ai.ensureModel().catch(() => undefined);
    return config;
  });
  app.post("/v1/studio/ai/pull", async (request) => {
    const { model } = z.object({ model: z.string().trim().max(120).optional() }).parse(request.body ?? {});
    return deps.ai.pull(model);
  });
  app.post("/v1/studio/ai/retry-gpu", async () => ({ processor: await deps.ai.retryGpu() }));
  app.post("/v1/studio/ai/test", async (request) => {
    await requireModule(deps, "ai");
    const { question } = z.object({ question: z.string().trim().min(1).max(2_000) }).parse(request.body);
    return deps.ai.test(question);
  });
  app.post("/v1/studio/ai/suggest", async (request) => {
    await requireModule(deps, "ai");
    const { conversationId } = z.object({ conversationId: idSchema }).parse(request.body);
    return { text: await deps.ai.replyForConversation(conversationId) };
  });

  // ---------- CRM ----------
  const stageBody = z.object({ name: z.string().trim().min(1).max(60), color: colorSchema, outcome: z.enum(["WON", "LOST"]).nullable().optional() });
  const cardBody = z.object({
    instanceId: idSchema,
    contactJid: optText(160),
    phone: optText(32),
    name: z.string().trim().min(1).max(160),
    email: optText(160),
    stageId: idSchema.nullable().optional(),
    tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    value: z.number().min(0).max(1e10).nullable().optional(),
    assignee: optText(80),
    notes: optText(10_000),
    conversationId: idSchema.nullable().optional(),
  });
  app.get("/v1/studio/crm/stages", async () => { await requireModule(deps, "crm"); return { stages: await deps.crm.listStages() }; });
  app.post("/v1/studio/crm/stages", async (request) => { await requireModule(deps, "crm"); return deps.crm.createStage(stageBody.parse(request.body)); });
  app.put("/v1/studio/crm/stages/order", async (request) => {
    await requireModule(deps, "crm");
    const { ids } = z.object({ ids: z.array(idSchema).max(50) }).parse(request.body);
    return { stages: await deps.crm.reorderStages(ids) };
  });
  app.put("/v1/studio/crm/stages/:id", async (request) => {
    await requireModule(deps, "crm");
    const { id } = z.object({ id: idSchema }).parse(request.params);
    return deps.crm.updateStage(id, stageBody.partial().parse(request.body));
  });
  app.delete("/v1/studio/crm/stages/:id", async (request) => {
    await requireModule(deps, "crm");
    const { id } = z.object({ id: idSchema }).parse(request.params);
    return deps.crm.deleteStage(id);
  });
  app.get("/v1/studio/crm/cards", async (request) => {
    await requireModule(deps, "crm");
    const query = z.object({ instanceId: idSchema.optional(), search: z.string().trim().max(120).optional(), tag: z.string().trim().max(40).optional() }).parse(request.query);
    return { cards: await deps.crm.listCards(query) };
  });
  app.post("/v1/studio/crm/cards", async (request) => { await requireModule(deps, "crm"); return deps.crm.upsertCard(cardBody.parse(request.body)); });
  app.post("/v1/studio/crm/cards/from-conversation", async (request) => {
    await requireModule(deps, "crm");
    const { conversationId } = z.object({ conversationId: idSchema }).parse(request.body);
    return deps.crm.cardFromConversation(conversationId);
  });
  app.get("/v1/studio/crm/cards/:id", async (request) => {
    await requireModule(deps, "crm");
    const { id } = z.object({ id: idSchema }).parse(request.params);
    return deps.crm.getCard(id);
  });
  app.put("/v1/studio/crm/cards/:id", async (request) => {
    await requireModule(deps, "crm");
    const { id } = z.object({ id: idSchema }).parse(request.params);
    return deps.crm.updateCard(id, cardBody.omit({ instanceId: true, contactJid: true, conversationId: true }).partial().parse(request.body));
  });
  app.put("/v1/studio/crm/cards/:id/move", async (request) => {
    await requireModule(deps, "crm");
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const { stageId, index } = z.object({ stageId: idSchema, index: z.number().int().min(0).max(100_000) }).parse(request.body);
    return deps.crm.moveCard(id, stageId, index);
  });
  app.delete("/v1/studio/crm/cards/:id", async (request) => {
    await requireModule(deps, "crm");
    const { id } = z.object({ id: idSchema }).parse(request.params);
    return deps.crm.deleteCard(id);
  });

  // ---------- Catalog ----------
  const imageBody = z.object({ dataBase64: z.string().min(16).max(5_000_000), mimeType: z.string().trim().max(60) }).nullable().optional();
  const productBody = z.object({
    name: z.string().trim().min(1).max(160),
    description: optText(4_000),
    sku: optText(60),
    category: optText(80),
    price: z.number().min(0).max(1e9),
    unit: optText(20),
    active: z.boolean().optional(),
    image: imageBody,
  });
  app.get("/v1/studio/products", async (request) => {
    await requireModule(deps, "catalog");
    const query = z.object({ search: z.string().trim().max(120).optional(), all: z.enum(["1", "0"]).optional() }).parse(request.query);
    return { products: await deps.sales.listProducts({ search: query.search, includeInactive: query.all === "1" }) };
  });
  app.post("/v1/studio/products", async (request) => { await requireModule(deps, "catalog"); return deps.sales.createProduct(productBody.parse(request.body)); });
  app.put("/v1/studio/products/:id", async (request) => {
    await requireModule(deps, "catalog");
    const { id } = z.object({ id: idSchema }).parse(request.params);
    return deps.sales.updateProduct(id, productBody.partial().extend({ unlockFields: z.array(z.string().max(20)).max(10).optional() }).parse(request.body));
  });
  app.delete("/v1/studio/products/:id", async (request) => {
    await requireModule(deps, "catalog");
    const { id } = z.object({ id: idSchema }).parse(request.params);
    return deps.sales.deleteProduct(id);
  });
  app.get("/v1/studio/products/:id/image", async (request, reply) => {
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const image = await deps.sales.productImage(id);
    if (!image) return reply.code(404).send({ error: "NOT_FOUND" });
    return reply
      .header("content-type", image.mime)
      .header("cache-control", "private, max-age=300")
      .header("x-content-type-options", "nosniff")
      .send(image.data);
  });
  // ---------- Catalog import (public store link / spreadsheet) ----------
  const importer = () => {
    if (!deps.catalogImport) throw new DomainError("Importação indisponível.", "CATALOG_IMPORT_UNAVAILABLE", true);
    return deps.catalogImport;
  };
  const importedProduct = z.object({
    sourceKey: z.string().trim().min(1).max(300),
    name: z.string().trim().min(1).max(300),
    price: z.number().min(0).max(1e9).nullable(),
    description: z.string().max(10_000).nullable().optional(),
    imageUrl: z.string().url().max(2_000).nullable().optional(),
    category: z.string().max(200).nullable().optional(),
    sku: z.string().max(100).nullable().optional(),
    url: z.string().max(2_000).nullable().optional(),
    unit: z.string().max(20).nullable().optional(),
  });
  const roundingSchema = z.enum(["NONE", "C90", "C99", "INT"]);
  app.post("/v1/studio/catalog/preview", async (request) => {
    await requireModule(deps, "catalog");
    const { url } = z.object({ url: z.string().trim().min(4).max(2_000) }).parse(request.body);
    return importer().preview(url);
  });
  app.post("/v1/studio/catalog/import", async (request) => {
    await requireModule(deps, "catalog");
    const body = z.object({
      source: z.object({
        sourceId: idSchema.optional(),
        kind: z.enum(["URL", "SHEET"]),
        name: z.string().trim().min(1).max(120),
        url: z.string().trim().max(2_000).nullable().optional(),
        marginPercent: z.number().min(-90).max(1_000).optional(),
        rounding: roundingSchema.optional(),
        autoSync: z.boolean().optional(),
      }),
      products: z.array(importedProduct.extend({ name: z.string().trim().min(1).max(300).transform((value) => value.slice(0, 160)) })).min(1).max(1_000),
    }).parse(request.body);
    // Truncate long text fields instead of rejecting a whole spreadsheet.
    const products = body.products.map((product) => ({
      ...product,
      description: product.description?.slice(0, 4_000) ?? null,
      category: product.category?.slice(0, 80) ?? null,
      sku: product.sku?.slice(0, 60) ?? null,
    }));
    return importer().importProducts(body.source, products);
  });
  app.get("/v1/studio/catalog/sources", async () => { await requireModule(deps, "catalog"); return { sources: await importer().listSources() }; });
  app.put("/v1/studio/catalog/sources/:id", async (request) => {
    await requireModule(deps, "catalog");
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const body = z.object({ name: z.string().trim().min(1).max(120).optional(), marginPercent: z.number().min(-90).max(1_000).optional(), rounding: roundingSchema.optional(), autoSync: z.boolean().optional() }).parse(request.body);
    return importer().updateSource(id, body);
  });
  app.post("/v1/studio/catalog/sources/:id/sync", async (request) => {
    await requireModule(deps, "catalog");
    const { id } = z.object({ id: idSchema }).parse(request.params);
    return importer().syncSource(id);
  });
  app.delete("/v1/studio/catalog/sources/:id", async (request) => {
    await requireModule(deps, "catalog");
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const { keep } = z.object({ keep: z.enum(["1", "0"]).optional() }).parse(request.query);
    return importer().deleteSource(id, keep === "1");
  });

  app.get("/v1/studio/catalog-text", async () => { await requireModule(deps, "catalog"); return { text: await deps.sales.catalogText(60) }; });

  // ---------- Quotes / orders ----------
  const itemBody = z.object({ productId: idSchema.nullable().optional(), name: z.string().trim().min(1).max(160), quantity: z.number().positive().max(1e6), unitPrice: z.number().min(0).max(1e9) });
  const orderBody = z.object({
    instanceId: idSchema.nullable().optional(),
    conversationId: idSchema.nullable().optional(),
    contactJid: optText(160),
    customerName: z.string().trim().min(1).max(160),
    customerPhone: optText(32),
    status: z.enum(ORDER_STATUSES).optional(),
    items: z.array(itemBody).min(1).max(200),
    discount: z.number().min(0).max(1e9).optional(),
    shipping: z.number().min(0).max(1e9).optional(),
    notes: optText(4_000),
    validUntil: z.string().datetime().nullable().optional(),
  });
  app.get("/v1/studio/orders", async (request) => {
    await requireModule(deps, "catalog");
    const query = z.object({ status: z.enum(ORDER_STATUSES).optional(), search: z.string().trim().max(120).optional(), instanceId: idSchema.optional(), contactJid: z.string().trim().max(160).optional() }).parse(request.query);
    return { orders: await deps.sales.listOrders(query) };
  });
  app.post("/v1/studio/orders", async (request) => { await requireModule(deps, "catalog"); return deps.sales.createOrder(orderBody.parse(request.body)); });
  app.get("/v1/studio/orders/:id", async (request) => {
    await requireModule(deps, "catalog");
    const { id } = z.object({ id: idSchema }).parse(request.params);
    return deps.sales.getOrder(id);
  });
  app.put("/v1/studio/orders/:id", async (request) => {
    await requireModule(deps, "catalog");
    const { id } = z.object({ id: idSchema }).parse(request.params);
    return deps.sales.updateOrder(id, orderBody.partial().parse(request.body));
  });
  app.delete("/v1/studio/orders/:id", async (request) => {
    await requireModule(deps, "catalog");
    const { id } = z.object({ id: idSchema }).parse(request.params);
    return deps.sales.deleteOrder(id);
  });
  app.get("/v1/studio/orders/:id/text", async (request) => {
    await requireModule(deps, "catalog");
    const { id } = z.object({ id: idSchema }).parse(request.params);
    const ai = await deps.settings.getAi();
    return { text: await deps.sales.renderOrderText(id, ai.businessName) };
  });
  /** Sends the quote/order to the customer's WhatsApp through the normal inbox reply/start flow. */
  app.post("/v1/studio/orders/:id/send", async (request) => {
    await requireModule(deps, "catalog");
    const { id } = z.object({ id: idSchema }).parse(request.params);
    if (!deps.inbox) throw new DomainError("Conversas indisponíveis.", "INBOX_UNAVAILABLE", true);
    const order = await deps.sales.getOrder(id);
    if (!order.instanceId) throw new DomainError("Escolha a conta de WhatsApp que vai enviar.", "ORDER_ACCOUNT_REQUIRED");
    const ai = await deps.settings.getAi();
    const text = await deps.sales.renderOrderText(id, ai.businessName);
    if (order.conversationId) {
      await deps.inbox.sendReply(order.conversationId, order.instanceId, text, "studio-orders");
    } else {
      if (!order.customerPhone && !order.contactJid) throw new DomainError("Informe o telefone do cliente.", "ORDER_PHONE_REQUIRED");
      const started = await deps.inbox.startConversation({
        instanceId: order.instanceId,
        ...(order.contactJid ? { jid: order.contactJid } : { phone: order.customerPhone ?? "" }),
        text,
      }, "studio-orders");
      await deps.sales.updateOrder(id, { conversationId: started.conversationId });
    }
    await deps.sales.markSent(id);
    return deps.sales.getOrder(id);
  });

  // ---------- Productivity ----------
  app.get("/v1/studio/productivity", async (request) => {
    await requireModule(deps, "productivity");
    const query = z.object({ range: z.enum(["today", "7d", "30d"]).default("7d"), instanceId: idSchema.optional() }).parse(request.query);
    return deps.productivity.summary(query.range, query.instanceId ? [query.instanceId] : undefined);
  });
}

import type { Prisma, PrismaClient } from "@prisma/client";
import { DomainError } from "../domain/errors.js";

type Opt<T> = T | null | undefined;

export const ORDER_STATUSES = ["QUOTE", "SENT", "APPROVED", "ORDER", "PAID", "DELIVERED", "CANCELLED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const ORDER_STATUS_LABEL: Record<OrderStatus, string> = {
  QUOTE: "Orçamento",
  SENT: "Orçamento enviado",
  APPROVED: "Aprovado",
  ORDER: "Pedido",
  PAID: "Pago",
  DELIVERED: "Entregue",
  CANCELLED: "Cancelado",
};

export type ProductInput = {
  name: string;
  description?: Opt<string>;
  sku?: Opt<string>;
  category?: Opt<string>;
  price: number;
  unit?: Opt<string>;
  active?: boolean | undefined;
  image?: Opt<{ dataBase64: string; mimeType: string }>;
};
export type ProductPatch = { [K in keyof ProductInput]?: ProductInput[K] | undefined };

export type OrderItemInput = { productId?: Opt<string>; name: string; quantity: number; unitPrice: number };
export type OrderInput = {
  instanceId?: Opt<string>;
  conversationId?: Opt<string>;
  contactJid?: Opt<string>;
  customerName: string;
  customerPhone?: Opt<string>;
  status?: OrderStatus | undefined;
  items: OrderItemInput[];
  discount?: number | undefined;
  shipping?: number | undefined;
  notes?: Opt<string>;
  validUntil?: Opt<string>;
};
export type OrderPatch = { [K in keyof OrderInput]?: OrderInput[K] | undefined };

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const round2 = (value: number) => Math.round(value * 100) / 100;

const productSelect = {
  id: true, name: true, description: true, sku: true, category: true, price: true, unit: true, active: true, imageMime: true, createdAt: true, updatedAt: true,
  imageUrl: true, sourceId: true, sourceUrl: true, basePrice: true, lockedFields: true, lastSyncedAt: true,
  source: { select: { name: true } },
} satisfies Prisma.ProductSelect;

function serializeProduct(product: Prisma.ProductGetPayload<{ select: typeof productSelect }>) {
  const { source, ...rest } = product;
  return {
    ...rest,
    price: Number(product.price),
    basePrice: product.basePrice === null ? null : Number(product.basePrice),
    hasImage: Boolean(product.imageMime),
    /** Uploaded image wins; otherwise the store image (imported products). */
    remoteImageUrl: product.imageMime ? null : product.imageUrl,
    sourceName: source?.name ?? null,
    lastSyncedAt: product.lastSyncedAt?.toISOString() ?? null,
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString(),
  };
}

/** Product fields a re-import may overwrite unless the user edited them. */
const LOCKABLE_FIELDS = ["name", "price", "description", "image", "category", "sku", "unit"] as const;

function normalizeItems(items: readonly OrderItemInput[]) {
  if (items.length === 0) throw new DomainError("Adicione ao menos um item.", "ORDER_ITEMS_REQUIRED");
  return items.map((item) => {
    const quantity = Number(item.quantity);
    const unitPrice = Number(item.unitPrice);
    if (!Number.isFinite(quantity) || quantity <= 0) throw new DomainError(`Quantidade inválida em "${item.name}".`, "ORDER_INVALID_QUANTITY");
    if (!Number.isFinite(unitPrice) || unitPrice < 0) throw new DomainError(`Preço inválido em "${item.name}".`, "ORDER_INVALID_PRICE");
    return { productId: item.productId ?? null, name: item.name.trim().slice(0, 160), quantity, unitPrice: round2(unitPrice), subtotal: round2(quantity * unitPrice) };
  });
}

type StoredItem = ReturnType<typeof normalizeItems>[number];

export class SalesService {
  public constructor(private readonly db: PrismaClient) {}

  // ---------- Catalog ----------
  public async listProducts(filters: { search?: string | undefined; includeInactive?: boolean | undefined } = {}) {
    const search = filters.search?.trim();
    const products = await this.db.product.findMany({
      where: {
        ...(filters.includeInactive ? {} : { active: true }),
        ...(search ? { OR: [
          { name: { contains: search, mode: "insensitive" } },
          { sku: { contains: search, mode: "insensitive" } },
          { category: { contains: search, mode: "insensitive" } },
        ] } : {}),
      },
      orderBy: [{ category: "asc" }, { name: "asc" }],
      take: 2_000,
      select: productSelect,
    });
    return products.map(serializeProduct);
  }

  public async createProduct(input: ProductInput) {
    const image = this.decodeImage(input.image);
    const product = await this.db.product.create({
      data: {
        name: input.name.trim(),
        description: input.description ?? null,
        sku: input.sku ?? null,
        category: input.category?.trim() || null,
        price: round2(input.price),
        unit: input.unit ?? null,
        active: input.active ?? true,
        ...(image ? { imageData: image.data, imageMime: image.mime } : {}),
      },
      select: productSelect,
    });
    return serializeProduct(product);
  }

  public async updateProduct(id: string, input: ProductPatch & { unlockFields?: string[] | undefined }) {
    const image = input.image === null ? null : this.decodeImage(input.image);
    const current = await this.db.product.findUniqueOrThrow({ where: { id }, select: { sourceId: true, lockedFields: true } });
    // Imported product edited by hand: lock the changed fields so the next
    // import keeps the user's version. "unlockFields" gives them back to the source.
    let lockedFields: string[] | undefined;
    if (current.sourceId) {
      const locked = new Set(current.lockedFields);
      const changed: Record<(typeof LOCKABLE_FIELDS)[number], boolean> = {
        name: input.name !== undefined,
        price: input.price !== undefined,
        description: input.description !== undefined,
        image: input.image !== undefined,
        category: input.category !== undefined,
        sku: input.sku !== undefined,
        unit: input.unit !== undefined,
      };
      for (const field of LOCKABLE_FIELDS) if (changed[field]) locked.add(field);
      for (const field of input.unlockFields ?? []) locked.delete(field);
      lockedFields = [...locked];
    }
    const product = await this.db.product.update({
      where: { id },
      data: {
        ...(lockedFields ? { lockedFields } : {}),
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        ...(input.sku !== undefined ? { sku: input.sku } : {}),
        ...(input.category !== undefined ? { category: input.category?.trim() || null } : {}),
        ...(input.price !== undefined ? { price: round2(input.price) } : {}),
        ...(input.unit !== undefined ? { unit: input.unit } : {}),
        ...(input.active !== undefined ? { active: input.active } : {}),
        ...(input.image === null ? { imageData: null, imageMime: null, imageUrl: null } : image ? { imageData: image.data, imageMime: image.mime } : {}),
      },
      select: productSelect,
    });
    return serializeProduct(product);
  }

  public async deleteProduct(id: string) {
    await this.db.product.delete({ where: { id } });
    return { deleted: true };
  }

  public async productImage(id: string) {
    const product = await this.db.product.findUnique({ where: { id }, select: { imageData: true, imageMime: true } });
    if (!product?.imageData || !product.imageMime) return null;
    return { data: Buffer.from(product.imageData), mime: product.imageMime };
  }

  /** Short catalog text used by the bot ({catalogo}) and the AI context. */
  public async catalogText(limit = 25): Promise<string> {
    const products = await this.db.product.findMany({ where: { active: true }, orderBy: [{ category: "asc" }, { name: "asc" }], take: limit, select: { name: true, price: true, unit: true, category: true } });
    if (products.length === 0) return "Nosso catálogo está sendo atualizado. Me diga o que procura que eu verifico para você!";
    let category: string | null = null;
    const lines: string[] = ["*Nossos produtos* 🛍️"];
    for (const product of products) {
      if (product.category && product.category !== category) {
        category = product.category;
        lines.push("", `*${category}*`);
      }
      lines.push(`• ${product.name} — ${money.format(Number(product.price))}${product.unit ? `/${product.unit}` : ""}`);
    }
    return lines.join("\n");
  }

  private decodeImage(image: Opt<{ dataBase64: string; mimeType: string }>) {
    if (!image) return null;
    if (!/^image\/(png|jpe?g|webp)$/u.test(image.mimeType)) throw new DomainError("Use uma imagem PNG, JPG ou WEBP.", "PRODUCT_IMAGE_TYPE");
    const data = Buffer.from(image.dataBase64.replace(/^data:[^,]+,/u, ""), "base64");
    if (data.length > 3 * 1024 * 1024) throw new DomainError("A imagem deve ter até 3 MB.", "PRODUCT_IMAGE_SIZE");
    return { data, mime: image.mimeType };
  }

  // ---------- Quotes / orders ----------
  public async listOrders(filters: { status?: string | undefined; search?: string | undefined; instanceId?: string | undefined; contactJid?: string | undefined } = {}) {
    const search = filters.search?.trim();
    const number = search && /^#?\d+$/u.test(search) ? Number(search.replace("#", "")) : null;
    const orders = await this.db.salesOrder.findMany({
      where: {
        ...(filters.status ? { status: filters.status } : {}),
        ...(filters.instanceId ? { instanceId: filters.instanceId } : {}),
        ...(filters.contactJid ? { contactJid: filters.contactJid } : {}),
        ...(search ? { OR: [
          ...(number !== null ? [{ number }] : []),
          { customerName: { contains: search, mode: "insensitive" as const } },
          { customerPhone: { contains: search.replace(/\D/g, "") || search } },
        ] } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    return orders.map((order) => this.serializeOrder(order));
  }

  public async getOrder(id: string) {
    return this.serializeOrder(await this.db.salesOrder.findUniqueOrThrow({ where: { id } }));
  }

  public async createOrder(input: OrderInput) {
    const items = normalizeItems(input.items);
    const discount = round2(input.discount ?? 0);
    const shipping = round2(input.shipping ?? 0);
    const total = round2(items.reduce((sum, item) => sum + item.subtotal, 0) - discount + shipping);
    if (total < 0) throw new DomainError("O desconto não pode ser maior que o total.", "ORDER_NEGATIVE_TOTAL");
    const order = await this.db.salesOrder.create({
      data: {
        instanceId: input.instanceId ?? null,
        conversationId: input.conversationId ?? null,
        contactJid: input.contactJid ?? (input.customerPhone ? `${input.customerPhone.replace(/\D/g, "")}@s.whatsapp.net` : null),
        customerName: input.customerName.trim(),
        customerPhone: input.customerPhone?.replace(/\D/g, "") || null,
        status: input.status ?? "QUOTE",
        items: items as unknown as Prisma.InputJsonValue,
        discount,
        shipping,
        total,
        notes: input.notes ?? null,
        validUntil: input.validUntil ? new Date(input.validUntil) : null,
      },
    });
    return this.serializeOrder(order);
  }

  public async updateOrder(id: string, input: OrderPatch) {
    const current = await this.db.salesOrder.findUniqueOrThrow({ where: { id } });
    const items = input.items ? normalizeItems(input.items) : (current.items as unknown as StoredItem[]);
    const discount = round2(input.discount ?? Number(current.discount));
    const shipping = round2(input.shipping ?? Number(current.shipping));
    const total = round2(items.reduce((sum, item) => sum + item.subtotal, 0) - discount + shipping);
    if (total < 0) throw new DomainError("O desconto não pode ser maior que o total.", "ORDER_NEGATIVE_TOTAL");
    const status = input.status ?? (current.status as OrderStatus);
    const order = await this.db.salesOrder.update({
      where: { id },
      data: {
        ...(input.customerName !== undefined ? { customerName: input.customerName.trim() } : {}),
        ...(input.customerPhone !== undefined ? { customerPhone: input.customerPhone?.replace(/\D/g, "") || null } : {}),
        ...(input.instanceId !== undefined ? { instanceId: input.instanceId } : {}),
        ...(input.contactJid !== undefined ? { contactJid: input.contactJid } : {}),
        ...(input.conversationId !== undefined ? { conversationId: input.conversationId } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.validUntil !== undefined ? { validUntil: input.validUntil ? new Date(input.validUntil) : null } : {}),
        items: items as unknown as Prisma.InputJsonValue,
        discount,
        shipping,
        total,
        status,
        ...(status === "APPROVED" && !current.approvedAt ? { approvedAt: new Date() } : {}),
      },
    });
    return this.serializeOrder(order);
  }

  public async deleteOrder(id: string) {
    await this.db.salesOrder.delete({ where: { id } });
    return { deleted: true };
  }

  public async markSent(id: string) {
    const current = await this.db.salesOrder.findUniqueOrThrow({ where: { id }, select: { status: true } });
    await this.db.salesOrder.update({ where: { id }, data: { sentAt: new Date(), ...(current.status === "QUOTE" ? { status: "SENT" } : {}) } });
  }

  /** WhatsApp-formatted text of a quote/order. */
  public async renderOrderText(id: string, businessName = ""): Promise<string> {
    const order = await this.getOrder(id);
    const isQuote = ["QUOTE", "SENT"].includes(order.status);
    const lines = [
      `*${isQuote ? "Orçamento" : "Pedido"} #${order.number}*${businessName ? ` — ${businessName}` : ""}`,
      `Cliente: ${order.customerName}`,
      "",
      ...order.items.map((item) => `• ${item.quantity} × ${item.name} — ${money.format(item.subtotal)}`),
      "",
    ];
    if (order.discount > 0) lines.push(`Desconto: −${money.format(order.discount)}`);
    if (order.shipping > 0) lines.push(`Frete: ${money.format(order.shipping)}`);
    lines.push(`*Total: ${money.format(order.total)}*`);
    if (order.validUntil && isQuote) lines.push(`Válido até ${new Date(order.validUntil).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })}`);
    if (order.notes) lines.push("", order.notes);
    if (isQuote) lines.push("", "Para aprovar, é só responder *APROVO* 👍");
    return lines.join("\n");
  }

  private serializeOrder(order: Prisma.SalesOrderGetPayload<object>) {
    const items = (Array.isArray(order.items) ? order.items : []) as unknown as StoredItem[];
    return {
      id: order.id,
      number: order.number,
      instanceId: order.instanceId,
      conversationId: order.conversationId,
      contactJid: order.contactJid,
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      status: order.status as OrderStatus,
      statusLabel: ORDER_STATUS_LABEL[order.status as OrderStatus] ?? order.status,
      items,
      discount: Number(order.discount),
      shipping: Number(order.shipping),
      total: Number(order.total),
      notes: order.notes,
      validUntil: order.validUntil?.toISOString() ?? null,
      sentAt: order.sentAt?.toISOString() ?? null,
      approvedAt: order.approvedAt?.toISOString() ?? null,
      createdAt: order.createdAt.toISOString(),
      updatedAt: order.updatedAt.toISOString(),
    };
  }
}

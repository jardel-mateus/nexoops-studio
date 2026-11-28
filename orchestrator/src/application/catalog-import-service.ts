import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Prisma, type PrismaClient } from "@prisma/client";
import { DomainError } from "../domain/errors.js";

/**
 * Nexo Studio catalog import.
 *
 * Public store links: tries the platform APIs first (Shopify, WooCommerce,
 * VTEX), then schema.org Product data (JSON-LD, used by Nuvemshop, Tray,
 * Loja Integrada, Wix, Magento…) on the page itself and on the product pages
 * listed in the sitemap. Spreadsheets arrive as already-parsed rows.
 *
 * Imported products keep the original price (basePrice); the selling price
 * applies the source margin and rounding. Fields the user edited by hand
 * (lockedFields) are never overwritten by a re-import.
 */

type Opt<T> = T | null | undefined;
export type ImportedProduct = {
  sourceKey: string;
  name: string;
  price: number | null;
  description?: Opt<string>;
  imageUrl?: Opt<string>;
  category?: Opt<string>;
  sku?: Opt<string>;
  url?: Opt<string>;
  unit?: Opt<string>;
};

export type ImportPreview = {
  strategy: string;
  storeName: string | null;
  products: ImportedProduct[];
  truncated: boolean;
  warnings: string[];
};

const MAX_PRODUCTS = 1_000;
const MAX_PAGE_BYTES = 6 * 1024 * 1024;
const TOTAL_BUDGET_MS = 120_000;
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Safari/537.36 NexoStudioCatalog/1.0";

// ---------- Safe fetch (no access to the local network) ----------
function privateAddress(address: string): boolean {
  if (isIP(address) === 6) {
    const value = address.toLowerCase();
    if (value === "::1" || value === "::") return true;
    if (value.startsWith("fc") || value.startsWith("fd") || value.startsWith("fe80")) return true;
    const mapped = /::ffff:(\d+\.\d+\.\d+\.\d+)$/u.exec(value);
    return mapped ? privateAddress(mapped[1]!) : false;
  }
  const [a, b] = address.split(".").map(Number) as [number, number];
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

async function assertPublicUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new DomainError("Link inválido.", "CATALOG_URL_INVALID");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new DomainError("Use um link http ou https.", "CATALOG_URL_INVALID");
  if (url.username || url.password) throw new DomainError("O link não pode conter usuário e senha.", "CATALOG_URL_INVALID");
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) throw new DomainError("Só é possível importar de sites públicos.", "CATALOG_URL_PRIVATE");
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true }).catch(() => []);
  if (addresses.length === 0) throw new DomainError("Não foi possível encontrar esse site.", "CATALOG_URL_DNS");
  if (addresses.some((entry) => privateAddress(entry.address))) throw new DomainError("Só é possível importar de sites públicos.", "CATALOG_URL_PRIVATE");
  return url;
}

async function safeFetch(raw: string, deadline: number, accept = "text/html,application/json;q=0.9,*/*;q=0.5"): Promise<{ url: URL; status: number; contentType: string; body: string }> {
  let current = await assertPublicUrl(raw);
  for (let redirect = 0; redirect < 5; redirect += 1) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new DomainError("O site demorou demais para responder.", "CATALOG_TIMEOUT");
    const response = await fetch(current, {
      redirect: "manual",
      headers: { "user-agent": USER_AGENT, accept, "accept-language": "pt-BR,pt;q=0.9" },
      signal: AbortSignal.timeout(Math.min(20_000, remaining)),
    });
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
      current = await assertPublicUrl(new URL(response.headers.get("location")!, current).toString());
      continue;
    }
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > MAX_PAGE_BYTES) { await reader.cancel(); break; }
        chunks.push(value);
      }
    }
    return { url: current, status: response.status, contentType: response.headers.get("content-type") ?? "", body: Buffer.concat(chunks).toString("utf8") };
  }
  throw new DomainError("O site redirecionou vezes demais.", "CATALOG_REDIRECTS");
}

async function fetchJson<T>(url: string, deadline: number): Promise<T | null> {
  try {
    const response = await safeFetch(url, deadline, "application/json");
    if (response.status !== 200 || !/json/iu.test(response.contentType)) return null;
    return JSON.parse(response.body) as T;
  } catch (error) {
    if (error instanceof DomainError && error.code === "CATALOG_URL_PRIVATE") throw error;
    return null;
  }
}

// ---------- Parsing helpers ----------
export function parsePrice(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0 ? value : null;
  if (typeof value !== "string") return null;
  let text = value.replace(/[^\d.,-]/gu, "");
  if (!text) return null;
  // "1.234,56" (pt-BR) vs "1,234.56" (en) vs "1234.56"
  const lastComma = text.lastIndexOf(",");
  const lastDot = text.lastIndexOf(".");
  if (lastComma > lastDot) text = text.replace(/\./gu, "").replace(",", ".");
  else text = text.replace(/,/gu, "");
  const number = Number(text);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

const decodeEntities = (value: string) => value
  .replace(/&amp;/giu, "&").replace(/&quot;/giu, "\"").replace(/&#39;|&apos;/giu, "'")
  .replace(/&lt;/giu, "<").replace(/&gt;/giu, ">").replace(/&nbsp;/giu, " ")
  .replace(/&#(\d+);/gu, (_, code: string) => String.fromCodePoint(Number(code)));
const stripHtml = (value: string) => decodeEntities(value.replace(/<[^>]+>/gu, " ")).replace(/\s+/gu, " ").trim();
const clip = (value: string | null | undefined, max: number) => (value ? value.slice(0, max) : null);

function metaContent(html: string, key: string): string | null {
  const pattern = new RegExp(`<meta[^>]+(?:property|name)=["']${key.replace(/\./gu, "\\.")}["'][^>]*>`, "iu");
  const tag = pattern.exec(html)?.[0];
  const content = tag ? /content=["']([^"']*)["']/iu.exec(tag)?.[1] : null;
  return content ? decodeEntities(content).trim() : null;
}

function jsonLdBlocks(html: string): unknown[] {
  const blocks: unknown[] = [];
  for (const match of html.matchAll(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/giu)) {
    try {
      blocks.push(JSON.parse(match[1]!.trim()));
    } catch {
      // Malformed JSON-LD is common; skip it.
    }
  }
  return blocks;
}

function walk(node: unknown, visit: (value: Record<string, unknown>) => void): void {
  if (Array.isArray(node)) { node.forEach((item) => walk(item, visit)); return; }
  if (!node || typeof node !== "object") return;
  const record = node as Record<string, unknown>;
  visit(record);
  for (const value of Object.values(record)) if (value && typeof value === "object") walk(value, visit);
}

const isType = (record: Record<string, unknown>, type: string) => {
  const value = record["@type"];
  return value === type || (Array.isArray(value) && value.includes(type));
};

function imageOf(value: unknown, base: URL): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  const text = typeof raw === "string" ? raw : raw && typeof raw === "object" ? (raw as Record<string, unknown>).url ?? (raw as Record<string, unknown>).contentUrl : null;
  if (typeof text !== "string" || !text) return null;
  try { return new URL(text, base).toString(); } catch { return null; }
}

function productFromJsonLd(record: Record<string, unknown>, base: URL): ImportedProduct | null {
  const name = typeof record.name === "string" ? stripHtml(record.name) : null;
  if (!name) return null;
  const offersRaw = Array.isArray(record.offers) ? record.offers[0] : record.offers;
  const offers = offersRaw && typeof offersRaw === "object" ? offersRaw as Record<string, unknown> : {};
  const price = parsePrice(offers.price ?? offers.lowPrice ?? (offers.priceSpecification as Record<string, unknown> | undefined)?.price);
  const url = typeof record.url === "string" ? record.url : typeof offers.url === "string" ? offers.url : null;
  const sku = typeof record.sku === "string" ? record.sku : typeof record.mpn === "string" ? record.mpn : typeof record.productID === "string" ? record.productID : null;
  const category = typeof record.category === "string" ? record.category.split(">").pop()?.trim() ?? null : null;
  let absoluteUrl: string | null = null;
  try { absoluteUrl = url ? new URL(url, base).toString() : null; } catch { absoluteUrl = null; }
  return {
    sourceKey: (sku || absoluteUrl || name).slice(0, 300),
    name: name.slice(0, 160),
    price,
    description: clip(typeof record.description === "string" ? stripHtml(record.description) : null, 4_000),
    imageUrl: imageOf(record.image, base),
    category: clip(category, 80),
    sku: clip(sku, 60),
    url: absoluteUrl,
  };
}

function productsFromHtml(html: string, base: URL): ImportedProduct[] {
  const found: ImportedProduct[] = [];
  for (const block of jsonLdBlocks(html)) {
    walk(block, (record) => {
      if (isType(record, "Product")) {
        const product = productFromJsonLd(record, base);
        if (product) found.push(product);
      }
    });
  }
  if (found.length === 0) {
    // OpenGraph product page fallback (og:type product + price meta).
    const title = metaContent(html, "og:title");
    const price = parsePrice(metaContent(html, "product:price:amount") ?? metaContent(html, "og:price:amount"));
    if (title && price !== null) {
      found.push({
        sourceKey: base.toString().slice(0, 300),
        name: title.slice(0, 160),
        price,
        description: clip(metaContent(html, "og:description"), 4_000),
        imageUrl: (() => { const image = metaContent(html, "og:image"); try { return image ? new URL(image, base).toString() : null; } catch { return null; } })(),
        url: base.toString(),
      });
    }
  }
  return found;
}

function locs(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/giu)].map((match) => decodeEntities(match[1]!));
}

const looksLikeProductUrl = (value: string) => /\/(produto|produtos|product|products|p|item|loja\/produto)\/|\/p$|-p\d+|\/prod\//iu.test(value);

// ---------- Platform strategies ----------
type Strategy = (start: URL, deadline: number, warnings: string[]) => Promise<ImportedProduct[] | null>;

const shopify: Strategy = async (start, deadline) => {
  const products: ImportedProduct[] = [];
  for (let page = 1; page <= 10 && products.length < MAX_PRODUCTS; page += 1) {
    const data = await fetchJson<{ products?: Array<Record<string, unknown>> }>(`${start.origin}/products.json?limit=250&page=${page}`, deadline);
    if (!data?.products) return page === 1 ? null : products;
    if (data.products.length === 0) break;
    for (const item of data.products) {
      const variants = Array.isArray(item.variants) ? item.variants as Array<Record<string, unknown>> : [];
      const images = Array.isArray(item.images) ? item.images as Array<Record<string, unknown>> : [];
      products.push({
        sourceKey: String(item.id ?? item.handle ?? item.title).slice(0, 300),
        name: String(item.title ?? "").slice(0, 160),
        price: parsePrice(variants[0]?.price),
        description: clip(typeof item.body_html === "string" ? stripHtml(item.body_html) : null, 4_000),
        imageUrl: typeof images[0]?.src === "string" ? images[0].src : null,
        category: clip(typeof item.product_type === "string" && item.product_type ? item.product_type : null, 80),
        sku: clip(typeof variants[0]?.sku === "string" && variants[0].sku ? variants[0].sku as string : null, 60),
        url: typeof item.handle === "string" ? `${start.origin}/products/${item.handle}` : null,
      });
    }
  }
  return products;
};

const woocommerce: Strategy = async (start, deadline) => {
  const products: ImportedProduct[] = [];
  for (let page = 1; page <= 10 && products.length < MAX_PRODUCTS; page += 1) {
    const data = await fetchJson<Array<Record<string, unknown>>>(`${start.origin}/wp-json/wc/store/v1/products?per_page=100&page=${page}`, deadline);
    if (!Array.isArray(data)) return page === 1 ? null : products;
    if (data.length === 0) break;
    for (const item of data) {
      const prices = (item.prices ?? {}) as Record<string, unknown>;
      const minor = Number(prices.currency_minor_unit ?? 2);
      const raw = parsePrice(prices.price);
      const images = Array.isArray(item.images) ? item.images as Array<Record<string, unknown>> : [];
      const categories = Array.isArray(item.categories) ? item.categories as Array<Record<string, unknown>> : [];
      products.push({
        sourceKey: String(item.id ?? item.slug).slice(0, 300),
        name: stripHtml(String(item.name ?? "")).slice(0, 160),
        price: raw === null ? null : raw / 10 ** minor,
        description: clip(typeof item.short_description === "string" ? stripHtml(item.short_description) : null, 4_000),
        imageUrl: typeof images[0]?.src === "string" ? images[0].src : null,
        category: clip(typeof categories[0]?.name === "string" ? stripHtml(categories[0].name) : null, 80),
        sku: clip(typeof item.sku === "string" && item.sku ? item.sku : null, 60),
        url: typeof item.permalink === "string" ? item.permalink : null,
      });
    }
  }
  return products;
};

const vtex: Strategy = async (start, deadline) => {
  const products: ImportedProduct[] = [];
  for (let from = 0; from < 1_000 && products.length < MAX_PRODUCTS; from += 50) {
    const data = await fetchJson<Array<Record<string, unknown>>>(`${start.origin}/api/catalog_system/pub/products/search?_from=${from}&_to=${from + 49}`, deadline);
    if (!Array.isArray(data)) return from === 0 ? null : products;
    if (data.length === 0) break;
    for (const item of data) {
      const items = Array.isArray(item.items) ? item.items as Array<Record<string, unknown>> : [];
      const sellers = Array.isArray(items[0]?.sellers) ? items[0]!.sellers as Array<Record<string, unknown>> : [];
      const offer = (sellers[0]?.commertialOffer ?? {}) as Record<string, unknown>;
      const images = Array.isArray(items[0]?.images) ? items[0]!.images as Array<Record<string, unknown>> : [];
      const categories = Array.isArray(item.categories) ? item.categories as string[] : [];
      products.push({
        sourceKey: String(item.productId ?? item.productReference ?? item.productName).slice(0, 300),
        name: String(item.productName ?? "").slice(0, 160),
        price: parsePrice(offer.Price),
        description: clip(typeof item.description === "string" ? stripHtml(item.description) : null, 4_000),
        imageUrl: typeof images[0]?.imageUrl === "string" ? images[0].imageUrl : null,
        category: clip(categories[0]?.split("/").filter(Boolean).pop() ?? null, 80),
        sku: clip(typeof item.productReference === "string" && item.productReference ? item.productReference : null, 60),
        url: typeof item.link === "string" ? item.link : null,
      });
    }
  }
  return products;
};

const pageAndSitemap: Strategy = async (start, deadline, warnings) => {
  const first = await safeFetch(start.toString(), deadline);
  if (first.status === 401 || first.status === 403) throw new DomainError("Esse site exige login. Use a importação por planilha (exporte a tabela de produtos do portal).", "CATALOG_LOGIN_REQUIRED");
  if (/type=["']password["']/iu.test(first.body) && /login|entrar|acesso|senha/iu.test(first.body) && productsFromHtml(first.body, first.url).length === 0) {
    throw new DomainError("Esse site exige login para ver os produtos. Use a importação por planilha (exporte a tabela de produtos do portal).", "CATALOG_LOGIN_REQUIRED");
  }
  const byKey = new Map<string, ImportedProduct>();
  for (const product of productsFromHtml(first.body, first.url)) byKey.set(product.sourceKey, product);

  // Product pages from the sitemap (and links on the start page as a fallback).
  let candidates: string[] = [];
  const robots = await safeFetch(`${start.origin}/robots.txt`, deadline).catch(() => null);
  const sitemapUrls = robots?.status === 200 ? [...robots.body.matchAll(/^sitemap:\s*(\S+)/gimu)].map((match) => match[1]!) : [];
  if (sitemapUrls.length === 0) sitemapUrls.push(`${start.origin}/sitemap.xml`);
  for (const sitemapUrl of sitemapUrls.slice(0, 3)) {
    const sitemap = await safeFetch(sitemapUrl, deadline).catch(() => null);
    if (!sitemap || sitemap.status !== 200) continue;
    const entries = locs(sitemap.body);
    if (/<sitemapindex/iu.test(sitemap.body)) {
      const children = entries.sort((a, b) => Number(/product|produto/iu.test(b)) - Number(/product|produto/iu.test(a))).slice(0, 4);
      for (const child of children) {
        const childMap = await safeFetch(child, deadline).catch(() => null);
        if (childMap?.status === 200) candidates.push(...locs(childMap.body).filter((loc) => /product|produto/iu.test(child) || looksLikeProductUrl(loc)));
      }
    } else {
      candidates.push(...entries.filter(looksLikeProductUrl));
    }
  }
  if (candidates.length === 0) {
    candidates = [...first.body.matchAll(/href=["']([^"'#]+)["']/giu)]
      .map((match) => { try { return new URL(decodeEntities(match[1]!), first.url).toString(); } catch { return null; } })
      .filter((value): value is string => Boolean(value && value.startsWith(start.origin) && looksLikeProductUrl(value)));
  }
  candidates = [...new Set(candidates)].slice(0, 300);
  if (candidates.length > 0 && byKey.size < 2) {
    let index = 0;
    const worker = async () => {
      while (index < candidates.length && Date.now() < deadline - 3_000 && byKey.size < MAX_PRODUCTS) {
        const url = candidates[index++]!;
        const page = await safeFetch(url, deadline).catch(() => null);
        if (!page || page.status !== 200) continue;
        for (const product of productsFromHtml(page.body, page.url)) byKey.set(product.sourceKey, product);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (index < candidates.length) warnings.push(`Foram lidas ${index} de ${candidates.length} páginas de produto (limite de tempo). Use "Atualizar" para continuar depois.`);
  }
  return [...byKey.values()];
};

// ---------- Service ----------
function applyMargin(base: number | null, marginPercent: number, rounding: string): number {
  if (base === null) return 0;
  let price = base * (1 + marginPercent / 100);
  if (rounding === "INT") price = Math.ceil(price);
  else if (rounding === "C90") price = Math.floor(price) + 0.9 < price ? Math.floor(price) + 1.9 : Math.floor(price) + 0.9;
  else if (rounding === "C99") price = Math.floor(price) + 0.99 < price ? Math.floor(price) + 1.99 : Math.floor(price) + 0.99;
  return Math.round(price * 100) / 100;
}

export type SourceInput = { kind: "URL" | "SHEET"; name: string; url?: string | null | undefined; marginPercent?: number | undefined; rounding?: string | undefined; autoSync?: boolean | undefined };

export class CatalogImportService {
  private syncTimer: NodeJS.Timeout | null = null;

  public constructor(private readonly db: PrismaClient) {}

  /** Reads a public store link and returns what would be imported (nothing is saved). */
  public async preview(rawUrl: string): Promise<ImportPreview> {
    const start = await assertPublicUrl(rawUrl.trim());
    const deadline = Date.now() + TOTAL_BUDGET_MS;
    const warnings: string[] = [];
    let strategy = "";
    let products: ImportedProduct[] = [];
    for (const [name, run] of [["Shopify", shopify], ["WooCommerce", woocommerce], ["VTEX", vtex], ["Páginas do site", pageAndSitemap]] as const) {
      const result = await run(start, deadline, warnings);
      if (result && result.length > 0) {
        strategy = name;
        products = result;
        break;
      }
    }
    if (products.length === 0) {
      throw new DomainError("Não encontramos produtos nesse link. Tente o link da página inicial da loja, de uma categoria, ou use a importação por planilha.", "CATALOG_NOTHING_FOUND");
    }
    const unique = [...new Map(products.filter((product) => product.name).map((product) => [product.sourceKey, product])).values()];
    const page = await safeFetch(start.origin, Date.now() + 10_000).catch(() => null);
    const storeName = page ? metaContent(page.body, "og:site_name") ?? stripHtml(/<title>([^<]*)<\/title>/iu.exec(page.body)?.[1] ?? "").slice(0, 120) : null;
    return { strategy, storeName: storeName || start.hostname, products: unique.slice(0, MAX_PRODUCTS), truncated: unique.length > MAX_PRODUCTS, warnings };
  }

  public async listSources() {
    const sources = await this.db.catalogSource.findMany({ orderBy: { createdAt: "asc" }, include: { _count: { select: { products: true } } } });
    return sources.map((source) => ({
      id: source.id,
      kind: source.kind,
      name: source.name,
      url: source.url,
      marginPercent: Number(source.marginPercent),
      rounding: source.rounding,
      autoSync: source.autoSync,
      lastRunAt: source.lastRunAt?.toISOString() ?? null,
      lastStatus: source.lastStatus,
      lastMessage: source.lastMessage,
      productCount: source._count.products,
    }));
  }

  public async updateSource(id: string, input: { name?: string | undefined; marginPercent?: number | undefined; rounding?: string | undefined; autoSync?: boolean | undefined }) {
    const source = await this.db.catalogSource.update({
      where: { id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.marginPercent !== undefined ? { marginPercent: input.marginPercent } : {}),
        ...(input.rounding !== undefined ? { rounding: input.rounding } : {}),
        ...(input.autoSync !== undefined ? { autoSync: input.autoSync } : {}),
      },
    });
    // A new margin re-prices the products whose price the user didn't lock.
    if (input.marginPercent !== undefined || input.rounding !== undefined) await this.reprice(source.id);
    return (await this.listSources()).find((item) => item.id === id);
  }

  /** Removes a source; its products are deleted too unless keepProducts. */
  public async deleteSource(id: string, keepProducts: boolean) {
    if (!keepProducts) await this.db.product.deleteMany({ where: { sourceId: id } });
    await this.db.catalogSource.delete({ where: { id } });
    return { deleted: true };
  }

  /** Creates (or reuses) a source and saves the given products into it. */
  public async importProducts(input: SourceInput & { sourceId?: string | undefined }, products: readonly ImportedProduct[]) {
    const source = input.sourceId
      ? await this.db.catalogSource.findUniqueOrThrow({ where: { id: input.sourceId } })
      : await this.db.catalogSource.create({
          data: {
            kind: input.kind,
            name: input.name.slice(0, 120),
            url: input.url ?? null,
            marginPercent: input.marginPercent ?? 0,
            rounding: input.rounding ?? "NONE",
            autoSync: input.autoSync ?? false,
          },
        });
    const margin = Number(source.marginPercent);
    let created = 0;
    let updated = 0;
    const now = new Date();
    for (const item of products.slice(0, MAX_PRODUCTS)) {
      if (!item.name?.trim()) continue;
      const key = (item.sourceKey || item.name).slice(0, 300);
      const existing = await this.db.product.findUnique({ where: { sourceId_sourceKey: { sourceId: source.id, sourceKey: key } }, select: { id: true, lockedFields: true } });
      const locked = new Set(existing?.lockedFields ?? []);
      const fields: Prisma.ProductUncheckedUpdateInput = { basePrice: item.price, sourceUrl: item.url ?? null, lastSyncedAt: now };
      if (!locked.has("name")) fields.name = item.name.trim().slice(0, 160);
      if (!locked.has("price")) fields.price = applyMargin(item.price, margin, source.rounding);
      if (!locked.has("description") && item.description !== undefined) fields.description = item.description;
      if (!locked.has("image") && item.imageUrl) fields.imageUrl = item.imageUrl;
      if (!locked.has("category") && item.category !== undefined) fields.category = item.category;
      if (!locked.has("sku") && item.sku !== undefined) fields.sku = item.sku;
      if (!locked.has("unit") && item.unit !== undefined) fields.unit = item.unit;
      if (existing) {
        await this.db.product.update({ where: { id: existing.id }, data: fields });
        updated += 1;
      } else {
        await this.db.product.create({
          data: {
            sourceId: source.id,
            sourceKey: key,
            name: item.name.trim().slice(0, 160),
            price: applyMargin(item.price, margin, source.rounding),
            basePrice: item.price,
            description: item.description ?? null,
            imageUrl: item.imageUrl ?? null,
            category: item.category ?? null,
            sku: item.sku ?? null,
            unit: item.unit ?? null,
            sourceUrl: item.url ?? null,
            lastSyncedAt: now,
          },
        });
        created += 1;
      }
    }
    const message = `${created} novo(s), ${updated} atualizado(s).`;
    await this.db.catalogSource.update({ where: { id: source.id }, data: { lastRunAt: now, lastStatus: "OK", lastMessage: message } });
    return { sourceId: source.id, created, updated, message };
  }

  /** Re-reads a link source and updates its products. */
  public async syncSource(id: string) {
    const source = await this.db.catalogSource.findUniqueOrThrow({ where: { id } });
    if (source.kind !== "URL" || !source.url) throw new DomainError("Fontes de planilha são atualizadas enviando a planilha de novo.", "CATALOG_SHEET_SYNC");
    try {
      const preview = await this.preview(source.url);
      const result = await this.importProducts({ kind: "URL", name: source.name, sourceId: source.id }, preview.products);
      if (preview.warnings.length) await this.db.catalogSource.update({ where: { id }, data: { lastMessage: `${result.message} ${preview.warnings.join(" ")}` } });
      return result;
    } catch (error) {
      await this.db.catalogSource.update({ where: { id }, data: { lastRunAt: new Date(), lastStatus: "ERROR", lastMessage: error instanceof Error ? error.message : "Falha" } });
      throw error;
    }
  }

  private async reprice(sourceId: string) {
    const source = await this.db.catalogSource.findUniqueOrThrow({ where: { id: sourceId } });
    const products = await this.db.product.findMany({ where: { sourceId, NOT: { lockedFields: { has: "price" } } }, select: { id: true, basePrice: true } });
    for (const product of products) {
      if (product.basePrice === null) continue;
      await this.db.product.update({ where: { id: product.id }, data: { price: applyMargin(Number(product.basePrice), Number(source.marginPercent), source.rounding) } });
    }
  }

  /** Daily refresh of link sources marked "atualizar todo dia". */
  public startAutoSync(onError: (error: unknown, sourceId: string) => void): void {
    if (this.syncTimer) return;
    const tick = async () => {
      const due = await this.db.catalogSource.findMany({
        where: { kind: "URL", autoSync: true, OR: [{ lastRunAt: null }, { lastRunAt: { lt: new Date(Date.now() - 24 * 3_600_000) } }] },
        select: { id: true },
      }).catch(() => []);
      for (const { id } of due) await this.syncSource(id).catch((error: unknown) => onError(error, id));
    };
    this.syncTimer = setInterval(() => void tick(), 30 * 60_000);
  }

  public stopAutoSync(): void {
    if (this.syncTimer) clearInterval(this.syncTimer);
    this.syncTimer = null;
  }
}

export const __test = { applyMargin, productsFromHtml, privateAddress };

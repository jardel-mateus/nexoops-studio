"use client";

import { FileSpreadsheet, Link2, Package, RefreshCw, Trash2, UploadCloud } from "lucide-react";
import { useMemo, useState } from "react";
import type { DragEvent } from "react";
import * as XLSX from "xlsx";
import { jsonBody, studioApi } from "./api";
import { money, parseMoney, relative } from "./format";
import { ConfirmDialog, StudioDialog } from "./workspace-board";

export type ImportedProduct = {
  sourceKey: string;
  name: string;
  price: number | null;
  description?: string | null;
  imageUrl?: string | null;
  category?: string | null;
  sku?: string | null;
  url?: string | null;
  unit?: string | null;
};
export type CatalogSource = {
  id: string;
  kind: "URL" | "SHEET";
  name: string;
  url: string | null;
  marginPercent: number;
  rounding: string;
  autoSync: boolean;
  lastRunAt: string | null;
  lastStatus: string | null;
  lastMessage: string | null;
  productCount: number;
};

const ROUNDING = [
  { key: "NONE", label: "Sem arredondar" },
  { key: "C90", label: "Terminar em ,90" },
  { key: "C99", label: "Terminar em ,99" },
  { key: "INT", label: "Valor inteiro" },
] as const;

/** Same rule as the server (catalog-import-service applyMargin), for the preview only. */
export function applyMargin(base: number | null, margin: number, rounding: string): number | null {
  if (base === null) return null;
  let price = base * (1 + margin / 100);
  if (rounding === "INT") price = Math.ceil(price);
  else if (rounding === "C90") price = Math.floor(price) + 0.9 < price ? Math.floor(price) + 1.9 : Math.floor(price) + 0.9;
  else if (rounding === "C99") price = Math.floor(price) + 0.99 < price ? Math.floor(price) + 1.99 : Math.floor(price) + 0.99;
  return Math.round(price * 100) / 100;
}

// ---------- Spreadsheet column detection ----------
type Field = "name" | "price" | "imageUrl" | "category" | "sku" | "description" | "unit";
const FIELD_LABEL: Record<Field, string> = { name: "Nome do produto", price: "Preço", imageUrl: "Link da foto", category: "Categoria", sku: "Código", description: "Descrição", unit: "Unidade" };
const FIELD_PATTERNS: Record<Field, RegExp> = {
  name: /^(nome|produto|nome do produto|descri[cç][aã]o do produto|item|title|titulo|título|mercadoria)$/iu,
  price: /(pre[cç]o|valor|price|venda|pre[cç]o unit|vlr)/iu,
  imageUrl: /(imagem|foto|image|img|picture)/iu,
  category: /(categoria|grupo|departamento|category|se[cç][aã]o|linha|familia|família)/iu,
  sku: /^(c[oó]d|codigo|código|sku|ref|refer[eê]ncia|ean|gtin|cod\.? ?produto)/iu,
  description: /^(descri[cç][aã]o|detalhes|description|obs)/iu,
  unit: /^(unidade|un|und|unid|embalagem|medida)$/iu,
};
const normalizeHeader = (value: string) => value.normalize("NFKD").replace(/\p{M}+/gu, "").trim().toLowerCase();

function detectColumns(headers: string[]): Partial<Record<Field, string>> {
  const map: Partial<Record<Field, string>> = {};
  const used = new Set<string>();
  for (const field of ["sku", "price", "imageUrl", "category", "unit", "name", "description"] as Field[]) {
    const header = headers.find((candidate) => !used.has(candidate) && FIELD_PATTERNS[field].test(normalizeHeader(candidate)));
    if (header) { map[field] = header; used.add(header); }
  }
  // No explicit "nome" column: a lone "descrição" is the product name.
  if (!map.name && map.description) { map.name = map.description; delete map.description; }
  return map;
}

function rowsToProducts(rows: Array<Record<string, unknown>>, map: Partial<Record<Field, string>>): ImportedProduct[] {
  const text = (row: Record<string, unknown>, field: Field) => {
    const column = map[field];
    const value = column ? row[column] : undefined;
    return value === undefined || value === null ? "" : String(value).trim();
  };
  return rows
    .map((row) => {
      const name = text(row, "name");
      if (!name) return null;
      const rawPrice = map.price ? row[map.price] : undefined;
      const price = typeof rawPrice === "number" ? rawPrice : text(row, "price") ? parseMoney(text(row, "price")) : null;
      const image = text(row, "imageUrl");
      return {
        sourceKey: (text(row, "sku") || name).slice(0, 300),
        name: name.slice(0, 160),
        price,
        description: text(row, "description") || null,
        imageUrl: /^https?:\/\//iu.test(image) ? image : null,
        category: text(row, "category") || null,
        sku: text(row, "sku") || null,
        unit: text(row, "unit").slice(0, 20) || null,
      } satisfies ImportedProduct;
    })
    .filter((product): product is NonNullable<typeof product> => product !== null);
}

// ---------- Import dialog ----------
export function CatalogImportDialog({ onClose, onImported }: { onClose: () => void; onImported: (message: string) => void }) {
  const [tab, setTab] = useState<"URL" | "SHEET">("URL");
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [margin, setMargin] = useState("0");
  const [rounding, setRounding] = useState("NONE");
  const [autoSync, setAutoSync] = useState(true);
  const [products, setProducts] = useState<ImportedProduct[] | null>(null);
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);
  const [error, setError] = useState("");
  const [sheet, setSheet] = useState<{ fileName: string; headers: string[]; rows: Array<Record<string, unknown>> } | null>(null);
  const [columns, setColumns] = useState<Partial<Record<Field, string>>>({});
  const [dragging, setDragging] = useState(false);

  const sheetProducts = useMemo(() => (sheet ? rowsToProducts(sheet.rows, columns) : []), [sheet, columns]);
  const list = tab === "URL" ? products ?? [] : sheetProducts;
  const marginNumber = parseMoney(margin || "0");

  const previewUrl = async () => {
    setBusy("preview");
    setError("");
    setProducts(null);
    try {
      const result = await studioApi<{ strategy: string; storeName: string | null; products: ImportedProduct[]; warnings: string[] }>("/v1/studio/catalog/preview", { method: "POST", body: jsonBody({ url }) });
      setProducts(result.products);
      if (!name.trim()) setName(result.storeName ?? new URL(url).hostname);
      setInfo(`${result.products.length} produtos encontrados (${result.strategy}).${result.warnings.length ? ` ${result.warnings.join(" ")}` : ""}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível ler o site.");
    } finally {
      setBusy(null);
    }
  };

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    setError("");
    try {
      const workbook = XLSX.read(await file.arrayBuffer(), { type: "array" });
      const first = workbook.Sheets[workbook.SheetNames[0] ?? ""];
      if (!first) throw new Error("A planilha está vazia.");
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(first, { defval: "", raw: true });
      const headers = Object.keys(rows[0] ?? {});
      if (rows.length === 0 || headers.length === 0) throw new Error("Não encontramos linhas na primeira aba da planilha.");
      setSheet({ fileName: file.name, headers, rows });
      setColumns(detectColumns(headers));
      if (!name.trim()) setName(file.name.replace(/\.[^.]+$/u, ""));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível ler a planilha.");
    }
  };

  const doImport = async () => {
    if (list.length === 0) return;
    setBusy("import");
    setError("");
    try {
      let sourceId: string | undefined;
      let created = 0;
      let updated = 0;
      for (let index = 0; index < list.length; index += 1_000) {
        const result = await studioApi<{ sourceId: string; created: number; updated: number }>("/v1/studio/catalog/import", {
          method: "POST",
          body: jsonBody({
            source: { ...(sourceId ? { sourceId } : {}), kind: tab, name: name.trim() || "Importação", url: tab === "URL" ? url : null, marginPercent: marginNumber, rounding, autoSync: tab === "URL" && autoSync },
            products: list.slice(index, index + 1_000),
          }),
        });
        sourceId = result.sourceId;
        created += result.created;
        updated += result.updated;
      }
      onImported(`${created} produto(s) importado(s)${updated ? `, ${updated} atualizado(s)` : ""}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao importar.");
      setBusy(null);
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    void readFile(event.dataTransfer.files[0]);
  };

  return (
    <StudioDialog title="Importar produtos" eyebrow="CATÁLOGO" onClose={onClose} width={860}>
      <div className="studio-form">
        <nav className="studio-chips" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "URL"} className={tab === "URL" ? "is-active" : ""} onClick={() => setTab("URL")}><Link2 size={14} /> Link do site</button>
          <button type="button" role="tab" aria-selected={tab === "SHEET"} className={tab === "SHEET" ? "is-active" : ""} onClick={() => setTab("SHEET")}><FileSpreadsheet size={14} /> Planilha (Excel / CSV)</button>
        </nav>

        {tab === "URL" ? (
          <>
            <p className="studio-hint">Cole o link de uma loja virtual pública (Shopify, WooCommerce, VTEX, Nuvemshop, Tray, Loja Integrada…). Portais com login, como o ePed, não deixam ler os produtos: nesse caso exporte a tabela de produtos e use a aba <b>Planilha</b>.</p>
            <div className="studio-product-picker">
              <label className="studio-search" style={{ flex: "1 1 auto", minWidth: 0 }}>
                <Link2 size={15} />
                <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://www.sualoja.com.br" inputMode="url" onKeyDown={(event) => { if (event.key === "Enter") void previewUrl(); }} />
              </label>
              <button type="button" className="studio-btn is-primary" disabled={!/^https?:\/\/\S+\.\S+/u.test(url.trim()) || busy !== null} onClick={() => void previewUrl()}>
                {busy === "preview" ? "Lendo o site… (até 2 min)" : "Buscar produtos"}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="studio-hint">Arraste a planilha de produtos (Excel .xlsx/.xls ou .csv). A primeira linha deve ter os nomes das colunas — nós reconhecemos nome, preço, foto (link), categoria, código e unidade.</p>
            <label className={`studio-dropzone${dragging ? " is-drag" : ""}`} onDragOver={(event) => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
              <UploadCloud size={26} />
              <span>{sheet ? <><b>{sheet.fileName}</b> · {sheet.rows.length} linhas</> : <>Arraste a planilha aqui ou <b>clique para escolher</b></>}</span>
              <input type="file" accept=".xlsx,.xls,.csv,.ods" onChange={(event) => void readFile(event.target.files?.[0])} />
            </label>
            {sheet && (
              <div className="studio-columns">
                {(Object.keys(FIELD_LABEL) as Field[]).map((field) => (
                  <label key={field}>
                    <span>{FIELD_LABEL[field]}{field === "name" ? " *" : ""}</span>
                    <select value={columns[field] ?? ""} onChange={(event) => setColumns((current) => ({ ...current, [field]: event.target.value || undefined }))}>
                      <option value="">— não usar —</option>
                      {sheet.headers.map((header) => <option key={header} value={header}>{header}</option>)}
                    </select>
                  </label>
                ))}
              </div>
            )}
          </>
        )}

        {error && <div className="studio-alert" role="alert"><span>{error}</span></div>}

        {list.length > 0 && (
          <>
            <div className="studio-import-settings">
              <label><span>Nome da fonte</span><input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} /></label>
              <label><span>Margem sobre o preço (%)</span><input value={margin} onChange={(event) => setMargin(event.target.value)} inputMode="decimal" placeholder="0" /></label>
              <label><span>Arredondamento</span>
                <select value={rounding} onChange={(event) => setRounding(event.target.value)}>
                  {ROUNDING.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
                </select>
              </label>
              {tab === "URL" && <label className="studio-check" style={{ alignSelf: "end" }}><input type="checkbox" checked={autoSync} onChange={(event) => setAutoSync(event.target.checked)} /> <span>Atualizar sozinho todo dia</span></label>}
            </div>
            {info && tab === "URL" && <p className="studio-hint">{info}</p>}
            <div className="studio-import-preview">
              {list.slice(0, 12).map((product) => (
                <div key={product.sourceKey} className="studio-import-item">
                  <div className="studio-import-img">{product.imageUrl ? <img src={product.imageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <Package size={18} />}</div>
                  <strong title={product.name}>{product.name}</strong>
                  <small>
                    {product.price === null ? "sem preço" : (
                      <>
                        {marginNumber ? <s>{money.format(product.price)}</s> : null} <b>{money.format(applyMargin(product.price, marginNumber, rounding) ?? 0)}</b>
                      </>
                    )}
                  </small>
                </div>
              ))}
            </div>
            {list.length > 12 && <p className="studio-hint">…e mais {list.length - 12} produto(s).</p>}
          </>
        )}

        <footer>
          <button type="button" className="studio-btn" onClick={onClose}>Cancelar</button>
          <button type="button" className="studio-btn is-primary" disabled={list.length === 0 || busy !== null || (tab === "SHEET" && !columns.name)} onClick={() => void doImport()}>
            {busy === "import" ? "Importando…" : `Importar ${list.length || ""} produto${list.length === 1 ? "" : "s"}`}
          </button>
        </footer>
      </div>
    </StudioDialog>
  );
}

// ---------- Saved sources ----------
export function CatalogSources({ sources, onChanged }: { sources: CatalogSource[]; onChanged: (message?: string) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<CatalogSource | null>(null);
  const [error, setError] = useState("");
  if (sources.length === 0) return null;
  const sync = async (source: CatalogSource) => {
    setBusy(source.id);
    setError("");
    try {
      const result = await studioApi<{ message: string }>(`/v1/studio/catalog/sources/${source.id}/sync`, { method: "POST" });
      onChanged(`${source.name}: ${result.message}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao atualizar.");
      onChanged();
    } finally {
      setBusy(null);
    }
  };
  const update = async (source: CatalogSource, patch: Partial<Pick<CatalogSource, "marginPercent" | "rounding" | "autoSync">>) => {
    setBusy(source.id);
    try {
      await studioApi(`/v1/studio/catalog/sources/${source.id}`, { method: "PUT", body: jsonBody(patch) });
      onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao salvar.");
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="studio-card studio-sources">
      <header><strong>Fontes de produtos</strong><span className="studio-muted">Atualizar mantém o que você editou à mão (🔒).</span></header>
      {error && <div className="studio-alert" role="alert"><span>{error}</span></div>}
      {sources.map((source) => (
        <div key={source.id} className="studio-source-row">
          <span className="studio-kpi-icon" style={{ width: 34, height: 34 }}>{source.kind === "URL" ? <Link2 size={16} /> : <FileSpreadsheet size={16} />}</span>
          <div className="studio-source-main">
            <strong>{source.name}</strong>
            <small>
              {source.productCount} produto(s) · margem {source.marginPercent}% · {source.lastRunAt ? `atualizado ${relative(source.lastRunAt)}` : "nunca atualizado"}
              {source.lastStatus === "ERROR" && <em style={{ color: "var(--danger-text)" }}> · erro: {source.lastMessage}</em>}
            </small>
          </div>
          <label className="studio-source-margin" title="Margem (%) — reprecifica os produtos sem 🔒 no preço">
            <input
              defaultValue={String(source.marginPercent)}
              inputMode="decimal"
              onBlur={(event) => { const value = parseMoney(event.target.value || "0"); if (value !== source.marginPercent) void update(source, { marginPercent: value }); }}
              aria-label="Margem"
            />%
          </label>
          {source.kind === "URL" && (
            <>
              <label className="studio-check" title="Atualizar sozinho todo dia"><input type="checkbox" checked={source.autoSync} onChange={(event) => void update(source, { autoSync: event.target.checked })} /> <span>diário</span></label>
              <button type="button" className="studio-btn" disabled={busy !== null} onClick={() => void sync(source)}><RefreshCw size={14} className={busy === source.id ? "spin" : ""} /> {busy === source.id ? "Atualizando…" : "Atualizar"}</button>
            </>
          )}
          <button type="button" className="studio-icon-btn" aria-label="Remover fonte" onClick={() => setRemoving(source)}><Trash2 size={15} /></button>
        </div>
      ))}
      {removing && (
        <ConfirmDialog
          title={`Remover a fonte "${removing.name}"?`}
          description={`Os ${removing.productCount} produto(s) importados dela também saem do catálogo. Orçamentos já feitos não mudam.`}
          confirmLabel="Remover fonte e produtos"
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            await studioApi(`/v1/studio/catalog/sources/${removing.id}`, { method: "DELETE" });
            setRemoving(null);
            onChanged("Fonte removida.");
            return true;
          }}
        />
      )}
    </section>
  );
}

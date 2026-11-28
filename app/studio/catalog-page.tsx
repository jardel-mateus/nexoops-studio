"use client";

import { Download, ImagePlus, Package, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { CatalogImportDialog, CatalogSources, type CatalogSource } from "./catalog-import";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { jsonBody, studioApi, studioApiBase } from "./api";
import { fileToBase64, money, parseMoney } from "./format";
import { ConfirmDialog, StudioDialog } from "./workspace-board";

export type Product = {
  id: string;
  name: string;
  description: string | null;
  sku: string | null;
  category: string | null;
  price: number;
  unit: string | null;
  active: boolean;
  hasImage: boolean;
  remoteImageUrl?: string | null;
  sourceId?: string | null;
  sourceName?: string | null;
  sourceUrl?: string | null;
  basePrice?: number | null;
  lockedFields?: string[];
  updatedAt: string;
};

export const productImageUrl = (product: Pick<Product, "id" | "updatedAt">) => `${studioApiBase}/v1/studio/products/${product.id}/image?v=${encodeURIComponent(product.updatedAt)}`;
/** Uploaded photo first, then the store photo of an imported product. */
const productPhoto = (product: Product) => (product.hasImage ? productImageUrl(product) : product.remoteImageUrl ?? null);
const LOCK_LABEL: Record<string, string> = { name: "nome", price: "preço", description: "descrição", image: "foto", category: "categoria", sku: "código", unit: "unidade" };

export function CatalogPage() {
  const [products, setProducts] = useState<Product[]>([]);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<Product | "new" | null>(null);
  const [removing, setRemoving] = useState<Product | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [importing, setImporting] = useState(false);
  const [sources, setSources] = useState<CatalogSource[]>([]);
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    try {
      const [data, sourceData] = await Promise.all([
        studioApi<{ products: Product[] }>(`/v1/studio/products?all=1${search.trim() ? `&search=${encodeURIComponent(search.trim())}` : ""}`),
        studioApi<{ sources: CatalogSource[] }>("/v1/studio/catalog/sources").catch(() => ({ sources: [] })),
      ]);
      setProducts(data.products);
      setSources(sourceData.sources);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao carregar o catálogo.");
    } finally {
      setLoading(false);
    }
  }, [search]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), search ? 300 : 0);
    return () => window.clearTimeout(timer);
  }, [load, search]);

  const categories = useMemo(() => [...new Set(products.map((product) => product.category).filter((value): value is string => Boolean(value)))].sort((a, b) => a.localeCompare(b, "pt-BR")), [products]);
  const visible = products.filter((product) => (showInactive || product.active) && (!category || product.category === category));

  const toggleActive = async (product: Product) => {
    setProducts((current) => current.map((item) => (item.id === product.id ? { ...item, active: !item.active } : item)));
    try {
      await studioApi(`/v1/studio/products/${product.id}`, { method: "PUT", body: jsonBody({ active: !product.active }) });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao salvar.");
      void load();
    }
  };

  return (
    <section>
      <div className="studio-page-head">
        <div>
          <h2>Catálogo</h2>
          <p>Produtos e serviços usados nos orçamentos, no menu automático (“Ver produtos e preços”) e pela IA.</p>
        </div>
        <button type="button" className="studio-btn" onClick={() => setImporting(true)}><Download size={15} /> Importar de site ou planilha</button>
        <button type="button" className="studio-btn is-primary" onClick={() => setEditing("new")}><Plus size={15} /> Novo produto</button>
      </div>
      {notice && <div className="studio-notice" role="status"><span>{notice}</span><button type="button" onClick={() => setNotice("")} aria-label="Fechar"><X size={14} /></button></div>}
      <CatalogSources sources={sources} onChanged={(message) => { if (message) setNotice(message); void load(); }} />
      <div className="studio-board-row" style={{ marginBottom: 16 }}>
        <label className="studio-search">
          <Search size={15} />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar produto, código ou categoria" />
          {search && <button type="button" aria-label="Limpar" onClick={() => setSearch("")}><X size={14} /></button>}
        </label>
        {categories.length > 0 && (
          <div className="studio-chips">
            <button type="button" className={!category ? "is-active" : ""} onClick={() => setCategory("")}>Todas</button>
            {categories.map((item) => <button key={item} type="button" className={category === item ? "is-active" : ""} onClick={() => setCategory(item)}>{item}</button>)}
          </div>
        )}
        <label className="studio-check"><input type="checkbox" checked={showInactive} onChange={(event) => setShowInactive(event.target.checked)} /> Mostrar desativados</label>
      </div>
      {error && <div className="studio-alert" role="alert" style={{ marginBottom: 14 }}><span>{error}</span><button type="button" onClick={() => setError("")}><X size={14} /></button></div>}
      {loading ? <p className="studio-muted">Carregando…</p> : visible.length === 0 ? (
        <div className="studio-empty">
          <div className="studio-empty-art" aria-hidden="true"><Package size={30} /></div>
          <h3>{products.length === 0 ? "Seu catálogo está vazio" : "Nenhum produto encontrado"}</h3>
          <p>{products.length === 0 ? "Cadastre seus produtos ou serviços com preço e foto para montar orçamentos em segundos." : "Ajuste a busca ou os filtros."}</p>
          {products.length === 0 && (
            <div className="studio-empty-actions">
              <button type="button" className="studio-btn" onClick={() => setImporting(true)}><Download size={15} /> Importar de site ou planilha</button>
              <button type="button" className="studio-btn is-primary" onClick={() => setEditing("new")}><Plus size={15} /> Cadastrar produto</button>
            </div>
          )}
        </div>
      ) : (
        <div className="studio-product-grid">
          {visible.map((product) => (
            <article key={product.id} className={`studio-card studio-product${product.active ? "" : " is-inactive"}`}>
              <div className="studio-product-img">
                {productPhoto(product) ? <img src={productPhoto(product)!} alt="" loading="lazy" referrerPolicy="no-referrer" /> : <Package size={28} />}
                {!product.active && <span className="studio-product-flag">Desativado</span>}
                {product.sourceName && <span className="studio-product-source" title={`Importado de ${product.sourceName}`}>{product.sourceName}{product.lockedFields?.length ? " · 🔒" : ""}</span>}
              </div>
              <div className="studio-product-body">
                {product.category && <small>{product.category}</small>}
                <strong title={product.name}>{product.name}</strong>
                {product.description && <p>{product.description}</p>}
                <div className="studio-product-foot">
                  <b>{money.format(product.price)}{product.unit ? <em>/{product.unit}</em> : null}</b>
                  {product.sku && <span className="studio-mini-tag">{product.sku}</span>}
                </div>
              </div>
              <div className="studio-product-actions">
                <label className="studio-switch is-small" title={product.active ? "Desativar" : "Ativar"}>
                  <input type="checkbox" checked={product.active} onChange={() => void toggleActive(product)} />
                  <span aria-hidden="true" />
                </label>
                <button type="button" className="studio-icon-btn" aria-label="Editar" onClick={() => setEditing(product)}><Pencil size={15} /></button>
                <button type="button" className="studio-icon-btn" aria-label="Excluir" onClick={() => setRemoving(product)}><Trash2 size={15} /></button>
              </div>
            </article>
          ))}
        </div>
      )}
      {importing && (
        <CatalogImportDialog
          onClose={() => setImporting(false)}
          onImported={(message) => { setImporting(false); setNotice(message); void load(); }}
        />
      )}
      {editing && (
        <ProductDialog
          product={editing === "new" ? null : editing}
          categories={categories}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); void load(); }}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Excluir "${removing.name}"?`}
          description="Orçamentos e pedidos já feitos guardam uma cópia do item e não mudam. Se quiser só esconder, use o botão de ativar/desativar."
          confirmLabel="Excluir produto"
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            try {
              await studioApi(`/v1/studio/products/${removing.id}`, { method: "DELETE" });
              setRemoving(null);
              void load();
              return true;
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : "Falha ao excluir.");
              return false;
            }
          }}
        />
      )}
    </section>
  );
}

function ProductDialog({ product, categories, onClose, onSaved }: { product: Product | null; categories: string[]; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(product?.name ?? "");
  const [price, setPrice] = useState(product ? product.price.toFixed(2).replace(".", ",") : "");
  const [unit, setUnit] = useState(product?.unit ?? "");
  const [category, setCategory] = useState(product?.category ?? "");
  const [sku, setSku] = useState(product?.sku ?? "");
  const [description, setDescription] = useState(product?.description ?? "");
  const [image, setImage] = useState<{ dataBase64: string; mimeType: string; preview: string } | null>(null);
  const [removeImage, setRemoveImage] = useState(false);
  const [unlock, setUnlock] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const pickImage = async (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp)$/.test(file.type)) { setError("Use uma imagem PNG, JPG ou WEBP."); return; }
    if (file.size > 3 * 1024 * 1024) { setError("A imagem deve ter até 3 MB."); return; }
    const dataBase64 = await fileToBase64(file);
    setImage({ dataBase64, mimeType: file.type, preview: `data:${file.type};base64,${dataBase64}` });
    setRemoveImage(false);
    setError("");
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const full: Record<string, unknown> = {
        name,
        price: parseMoney(price),
        unit: unit || null,
        category: category || null,
        sku: sku || null,
        description: description || null,
      };
      if (product) {
        // Send only what changed: on imported products every changed field
        // gets a 🔒, so untouched fields must keep following the source.
        const original: Record<string, unknown> = { name: product.name, price: product.price, unit: product.unit ?? null, category: product.category ?? null, sku: product.sku ?? null, description: product.description ?? null };
        const body: Record<string, unknown> = Object.fromEntries(Object.entries(full).filter(([key, value]) => value !== original[key]));
        if (image) body.image = { dataBase64: image.dataBase64, mimeType: image.mimeType };
        else if (removeImage) body.image = null;
        if (unlock.length) body.unlockFields = unlock;
        if (Object.keys(body).length > 0) await studioApi(`/v1/studio/products/${product.id}`, { method: "PUT", body: jsonBody(body) });
      } else {
        await studioApi("/v1/studio/products", { method: "POST", body: jsonBody({ ...full, ...(image ? { image: { dataBase64: image.dataBase64, mimeType: image.mimeType } } : {}) }) });
      }
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao salvar.");
      setSaving(false);
    }
  };
  const currentImage = image?.preview ?? (product && !removeImage ? productPhoto(product) : null);
  return (
    <StudioDialog title={product ? "Editar produto" : "Novo produto"} eyebrow="CATÁLOGO" onClose={onClose} width={560}>
      <form className="studio-form" onSubmit={submit}>
        <div className="studio-product-form">
          <label className="studio-image-pick">
            {currentImage ? <img src={currentImage} alt="" /> : <span><ImagePlus size={22} />Foto</span>}
            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => void pickImage(event.target.files?.[0])} />
          </label>
          <div style={{ display: "grid", gap: 12, minWidth: 0 }}>
            <label><span>Nome</span><input value={name} onChange={(event) => setName(event.target.value)} maxLength={160} required autoFocus /></label>
            <div className="studio-form-row">
              <label><span>Preço (R$)</span><input value={price} onChange={(event) => setPrice(event.target.value)} inputMode="decimal" placeholder="0,00" required /></label>
              <label className="is-narrow"><span>Unidade</span><input value={unit} onChange={(event) => setUnit(event.target.value)} maxLength={20} placeholder="un, kg, m²" /></label>
            </div>
          </div>
        </div>
        {currentImage && <button type="button" className="studio-btn is-ghost" style={{ justifySelf: "start" }} onClick={() => { setImage(null); setRemoveImage(true); }}><X size={14} /> Remover foto</button>}
        <div className="studio-form-row">
          <label><span>Categoria</span><input value={category} onChange={(event) => setCategory(event.target.value)} list="studio-categories" maxLength={80} placeholder="Ex.: Bebidas" /></label>
          <label className="is-narrow"><span>Código</span><input value={sku} onChange={(event) => setSku(event.target.value)} maxLength={60} /></label>
        </div>
        <datalist id="studio-categories">{categories.map((item) => <option key={item} value={item} />)}</datalist>
        <label><span>Descrição <small>(opcional)</small></span><textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={3} maxLength={4000} /></label>
        {product?.sourceId && (
          <div className="studio-lock-box">
            <p className="studio-hint">
              Importado de <b>{product.sourceName ?? "uma fonte"}</b>
              {product.basePrice !== null && product.basePrice !== undefined ? <> · preço na origem {money.format(product.basePrice)}</> : null}
              {product.sourceUrl ? <> · <a href={product.sourceUrl} target="_blank" rel="noreferrer noopener">ver no site</a></> : null}
            </p>
            {(product.lockedFields ?? []).length > 0 ? (
              <div className="studio-tags">
                {(product.lockedFields ?? []).map((field) => (
                  <span key={field} style={unlock.includes(field) ? { opacity: 0.45, textDecoration: "line-through" } : undefined}>
                    🔒 {LOCK_LABEL[field] ?? field}
                    <button type="button" title="Voltar a seguir a origem" onClick={() => setUnlock((current) => current.includes(field) ? current.filter((item) => item !== field) : [...current, field])}><X size={11} /></button>
                  </span>
                ))}
              </div>
            ) : <p className="studio-hint">Nada travado: tudo segue a origem nas atualizações. O que você mudar aqui fica com 🔒.</p>}
            {unlock.length > 0 && <p className="studio-hint">Ao salvar, {unlock.map((field) => LOCK_LABEL[field] ?? field).join(", ")} volta(m) a seguir a origem na próxima atualização.</p>}
          </div>
        )}
        {error && <p className="studio-hint" style={{ color: "var(--danger-text)" }}>{error}</p>}
        <footer>
          <button type="button" className="studio-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="studio-btn is-primary" disabled={saving || !name.trim() || !price.trim()}>{saving ? "Salvando…" : "Salvar"}</button>
        </footer>
      </form>
    </StudioDialog>
  );
}

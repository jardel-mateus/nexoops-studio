"use client";

import { Copy, FileText, Pencil, Plus, Search, Send, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { jsonBody, studioApi } from "./api";
import type { Product } from "./catalog-page";
import { dateTime, money, parseMoney, phoneLabel } from "./format";
import { ConfirmDialog, StudioDialog } from "./workspace-board";

export const ORDER_STATUS: ReadonlyArray<{ key: string; label: string; tone: string }> = [
  { key: "QUOTE", label: "Orçamento", tone: "#64748b" },
  { key: "SENT", label: "Enviado", tone: "#3b82f6" },
  { key: "APPROVED", label: "Aprovado", tone: "#8b5cf6" },
  { key: "ORDER", label: "Pedido", tone: "#f59e0b" },
  { key: "PAID", label: "Pago", tone: "#10b981" },
  { key: "DELIVERED", label: "Entregue", tone: "#22c55e" },
  { key: "CANCELLED", label: "Cancelado", tone: "#ef4444" },
];
const statusInfo = (key: string) => ORDER_STATUS.find((item) => item.key === key) ?? { key, label: key, tone: "#64748b" };

type Item = { productId: string | null; name: string; quantity: number; unitPrice: number; subtotal?: number };
type Order = {
  id: string;
  number: number;
  instanceId: string | null;
  conversationId: string | null;
  contactJid: string | null;
  customerName: string;
  customerPhone: string | null;
  status: string;
  items: Item[];
  discount: number;
  shipping: number;
  total: number;
  notes: string | null;
  validUntil: string | null;
  sentAt: string | null;
  createdAt: string;
};
export type OrderAccount = { instanceId: string; code: string; displayName: string; ready: boolean };
export type OrderPrefill = { instanceId?: string; conversationId?: string; contactJid?: string; customerName?: string; customerPhone?: string };

export function OrdersPage({ accounts, prefill, onPrefillUsed }: { accounts: OrderAccount[]; prefill?: OrderPrefill | null; onPrefillUsed?: () => void }) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<Order | "new" | null>(null);
  const [initial, setInitial] = useState<OrderPrefill | null>(null);
  const [preview, setPreview] = useState<Order | null>(null);
  const [removing, setRemoving] = useState<Order | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  // A prefill from another screen (e.g. a conversation) opens the dialog once.
  const [usedPrefill, setUsedPrefill] = useState<OrderPrefill | null>(null);
  if (prefill && prefill !== usedPrefill) {
    setUsedPrefill(prefill);
    setInitial(prefill);
    setEditing("new");
  }

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams();
      if (status) query.set("status", status);
      if (search.trim()) query.set("search", search.trim());
      setOrders((await studioApi<{ orders: Order[] }>(`/v1/studio/orders?${query}`)).orders);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao carregar.");
    } finally {
      setLoading(false);
    }
  }, [status, search]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), search ? 300 : 0);
    const poll = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 20_000);
    return () => { window.clearTimeout(timer); window.clearInterval(poll); };
  }, [load, search]);

  const setOrderStatus = async (order: Order, next: string) => {
    try {
      await studioApi(`/v1/studio/orders/${order.id}`, { method: "PUT", body: jsonBody({ status: next }) });
      void load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao atualizar.");
    }
  };
  const accountCode = useMemo(() => new Map(accounts.map((account) => [account.instanceId, account.code])), [accounts]);

  return (
    <section>
      <div className="studio-page-head">
        <div>
          <h2>Orçamentos e pedidos</h2>
          <p>Monte o orçamento, envie pelo WhatsApp e acompanhe até a entrega. O cliente pode aprovar respondendo “APROVO”.</p>
        </div>
        <button type="button" className="studio-btn is-primary" onClick={() => { setInitial(null); setEditing("new"); }}><Plus size={15} /> Novo orçamento</button>
      </div>
      <div className="studio-board-row" style={{ marginBottom: 16 }}>
        <label className="studio-search">
          <Search size={15} />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Nº, cliente ou telefone" />
          {search && <button type="button" aria-label="Limpar" onClick={() => setSearch("")}><X size={14} /></button>}
        </label>
        <div className="studio-chips">
          <button type="button" className={!status ? "is-active" : ""} onClick={() => setStatus("")}>Todos</button>
          {ORDER_STATUS.map((item) => <button key={item.key} type="button" className={status === item.key ? "is-active" : ""} onClick={() => setStatus(item.key)}>{item.label}</button>)}
        </div>
      </div>
      {error && <div className="studio-alert" role="alert" style={{ marginBottom: 14 }}><span>{error}</span><button type="button" onClick={() => setError("")}><X size={14} /></button></div>}
      {loading ? <p className="studio-muted">Carregando…</p> : orders.length === 0 ? (
        <div className="studio-empty">
          <div className="studio-empty-art" aria-hidden="true"><FileText size={30} /></div>
          <h3>Nenhum orçamento {status ? "com este status" : "ainda"}</h3>
          <p>Crie um orçamento com os produtos do catálogo e envie direto para o WhatsApp do cliente.</p>
        </div>
      ) : (
        <div className="studio-card studio-table-wrap">
          <table className="studio-table">
            <thead>
              <tr><th>Nº</th><th>Cliente</th><th>Itens</th><th className="is-num">Total</th><th>Status</th><th>Criado</th><th /></tr>
            </thead>
            <tbody>
              {orders.map((order) => {
                const info = statusInfo(order.status);
                return (
                  <tr key={order.id}>
                    <td><b>#{order.number}</b></td>
                    <td>
                      <div className="studio-cell-main">{order.customerName}</div>
                      <div className="studio-cell-sub">{order.customerPhone ? phoneLabel(order.customerPhone) : "sem telefone"}{order.instanceId && accountCode.get(order.instanceId) ? ` · ${accountCode.get(order.instanceId)}` : ""}</div>
                    </td>
                    <td className="studio-cell-sub">{order.items.length} ite{order.items.length === 1 ? "m" : "ns"}</td>
                    <td className="is-num"><b>{money.format(order.total)}</b></td>
                    <td>
                      <select className="studio-status-select" style={{ "--tone": info.tone } as React.CSSProperties} value={order.status} onChange={(event) => void setOrderStatus(order, event.target.value)} aria-label="Status">
                        {ORDER_STATUS.map((item) => <option key={item.key} value={item.key}>{item.label}</option>)}
                      </select>
                    </td>
                    <td className="studio-cell-sub">{dateTime.format(new Date(order.createdAt))}</td>
                    <td>
                      <div className="studio-row-actions">
                        <button type="button" className="studio-icon-btn" title="Ver e enviar" onClick={() => setPreview(order)}><Send size={15} /></button>
                        <button type="button" className="studio-icon-btn" title="Editar" onClick={() => { setInitial(null); setEditing(order); }}><Pencil size={15} /></button>
                        <button type="button" className="studio-icon-btn" title="Excluir" onClick={() => setRemoving(order)}><Trash2 size={15} /></button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {editing && (
        <OrderDialog
          order={editing === "new" ? null : editing}
          prefill={editing === "new" ? initial : null}
          accounts={accounts}
          onClose={() => { setEditing(null); onPrefillUsed?.(); }}
          onSaved={(saved) => { setEditing(null); onPrefillUsed?.(); void load(); setPreview(saved); }}
        />
      )}
      {preview && <SendDialog order={preview} accounts={accounts} onClose={() => setPreview(null)} onSent={() => void load()} />}
      {removing && (
        <ConfirmDialog
          title={`Excluir o orçamento #${removing.number}?`}
          description="Esta ação não pode ser desfeita. Mensagens já enviadas ao cliente continuam no WhatsApp."
          confirmLabel="Excluir"
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            await studioApi(`/v1/studio/orders/${removing.id}`, { method: "DELETE" });
            setRemoving(null);
            void load();
            return true;
          }}
        />
      )}
    </section>
  );
}

function OrderDialog({ order, prefill, accounts, onClose, onSaved }: { order: Order | null; prefill: OrderPrefill | null; accounts: OrderAccount[]; onClose: () => void; onSaved: (order: Order) => void }) {
  const [customerName, setCustomerName] = useState(order?.customerName ?? prefill?.customerName ?? "");
  const [customerPhone, setCustomerPhone] = useState(order?.customerPhone ?? prefill?.customerPhone ?? "");
  const [instanceId, setInstanceId] = useState(order?.instanceId ?? prefill?.instanceId ?? accounts.find((account) => account.ready)?.instanceId ?? "");
  const [items, setItems] = useState<Item[]>(order?.items.map((item) => ({ productId: item.productId, name: item.name, quantity: item.quantity, unitPrice: item.unitPrice })) ?? []);
  const [discount, setDiscount] = useState(order?.discount ? String(order.discount).replace(".", ",") : "");
  const [shipping, setShipping] = useState(order?.shipping ? String(order.shipping).replace(".", ",") : "");
  const [notes, setNotes] = useState(order?.notes ?? "");
  const [validDays, setValidDays] = useState(order?.validUntil ? "" : "7");
  const [products, setProducts] = useState<Product[]>([]);
  const [productSearch, setProductSearch] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    void studioApi<{ products: Product[] }>("/v1/studio/products").then((data) => setProducts(data.products)).catch(() => undefined);
  }, []);
  const matches = productSearch.trim()
    ? products.filter((product) => `${product.name} ${product.sku ?? ""} ${product.category ?? ""}`.toLowerCase().includes(productSearch.trim().toLowerCase())).slice(0, 8)
    : [];
  const subtotal = items.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0);
  const total = subtotal - parseMoney(discount || "0") + parseMoney(shipping || "0");
  const addProduct = (product: Product) => {
    setItems((current) => {
      const existing = current.findIndex((item) => item.productId === product.id);
      if (existing >= 0) return current.map((item, index) => (index === existing ? { ...item, quantity: item.quantity + 1 } : item));
      return [...current, { productId: product.id, name: product.name, quantity: 1, unitPrice: product.price }];
    });
    setProductSearch("");
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (items.length === 0) { setError("Adicione ao menos um item."); return; }
    setSaving(true);
    setError("");
    try {
      const body = {
        customerName,
        customerPhone: customerPhone || null,
        instanceId: instanceId || null,
        ...(prefill?.conversationId && !order ? { conversationId: prefill.conversationId } : {}),
        ...(prefill?.contactJid && !order ? { contactJid: prefill.contactJid } : {}),
        items: items.map((item) => ({ productId: item.productId, name: item.name, quantity: item.quantity, unitPrice: item.unitPrice })),
        discount: parseMoney(discount || "0"),
        shipping: parseMoney(shipping || "0"),
        notes: notes || null,
        ...(validDays ? { validUntil: new Date(Date.now() + Number(validDays) * 86_400_000).toISOString() } : {}),
      };
      const saved = order
        ? await studioApi<Order>(`/v1/studio/orders/${order.id}`, { method: "PUT", body: jsonBody(body) })
        : await studioApi<Order>("/v1/studio/orders", { method: "POST", body: jsonBody(body) });
      onSaved(saved);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao salvar.");
      setSaving(false);
    }
  };
  return (
    <StudioDialog title={order ? `Orçamento #${order.number}` : "Novo orçamento"} eyebrow="VENDAS" onClose={onClose} width={720}>
      <form className="studio-form" onSubmit={submit}>
        <div className="studio-form-row">
          <label><span>Cliente</span><input value={customerName} onChange={(event) => setCustomerName(event.target.value)} required maxLength={160} autoFocus={!prefill} /></label>
          <label className="is-narrow" style={{ minWidth: 190 }}><span>WhatsApp</span><input value={customerPhone} onChange={(event) => setCustomerPhone(event.target.value)} inputMode="tel" placeholder="55 54 99999-0000" disabled={Boolean(prefill?.contactJid && !order)} /></label>
        </div>
        <label>
          <span>Enviar pela conta</span>
          <select value={instanceId} onChange={(event) => setInstanceId(event.target.value)}>
            <option value="">Escolher depois</option>
            {accounts.map((account) => <option key={account.instanceId} value={account.instanceId}>{account.code} · {account.displayName}{account.ready ? "" : " (desconectada)"}</option>)}
          </select>
        </label>
        <div className="studio-field">
          <span>Itens</span>
          <div className="studio-product-picker">
            <label className="studio-search" style={{ flex: "1 1 auto", minWidth: 0 }}>
              <Search size={15} />
              <input value={productSearch} onChange={(event) => setProductSearch(event.target.value)} placeholder={products.length ? "Buscar no catálogo…" : "Catálogo vazio — use “Item livre”"} />
            </label>
            <button type="button" className="studio-btn" onClick={() => setItems((current) => [...current, { productId: null, name: "", quantity: 1, unitPrice: 0 }])}><Plus size={14} /> Item livre</button>
            {matches.length > 0 && (
              <div className="studio-menu studio-picker-menu">
                {matches.map((product) => (
                  <button key={product.id} type="button" onClick={() => addProduct(product)}>
                    <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis" }}>{product.name}</span><b>{money.format(product.price)}</b>
                  </button>
                ))}
              </div>
            )}
          </div>
          {items.length > 0 && (
            <div className="studio-items">
              {items.map((item, index) => (
                <div key={index} className="studio-item-row">
                  <input value={item.name} onChange={(event) => setItems((current) => current.map((value, position) => (position === index ? { ...value, name: event.target.value } : value)))} placeholder="Descrição" required aria-label="Descrição" />
                  <input value={item.quantity} onChange={(event) => setItems((current) => current.map((value, position) => (position === index ? { ...value, quantity: Math.max(0, parseMoney(event.target.value)) } : value)))} inputMode="decimal" aria-label="Quantidade" className="is-qty" />
                  <input value={String(item.unitPrice).replace(".", ",")} onChange={(event) => setItems((current) => current.map((value, position) => (position === index ? { ...value, unitPrice: parseMoney(event.target.value) } : value)))} inputMode="decimal" aria-label="Preço unitário" className="is-price" />
                  <b>{money.format(item.quantity * item.unitPrice)}</b>
                  <button type="button" className="studio-icon-btn" aria-label="Remover item" onClick={() => setItems((current) => current.filter((_, position) => position !== index))}><X size={14} /></button>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="studio-form-row" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
          <label><span>Desconto (R$)</span><input value={discount} onChange={(event) => setDiscount(event.target.value)} inputMode="decimal" placeholder="0,00" /></label>
          <label><span>Frete (R$)</span><input value={shipping} onChange={(event) => setShipping(event.target.value)} inputMode="decimal" placeholder="0,00" /></label>
          <label><span>Validade</span>
            <select value={validDays} onChange={(event) => setValidDays(event.target.value)}>
              <option value="">{order?.validUntil ? `Até ${new Date(order.validUntil).toLocaleDateString("pt-BR")}` : "Sem validade"}</option>
              <option value="1">1 dia</option>
              <option value="3">3 dias</option>
              <option value="7">7 dias</option>
              <option value="15">15 dias</option>
              <option value="30">30 dias</option>
            </select>
          </label>
        </div>
        <label><span>Observações <small>(aparecem para o cliente)</small></span><textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={2} maxLength={4000} placeholder="Forma de pagamento, prazo de entrega…" /></label>
        <div className="studio-total-bar"><span>Total</span><strong>{money.format(Math.max(0, total))}</strong></div>
        {error && <p className="studio-hint" style={{ color: "var(--danger-text)" }}>{error}</p>}
        <footer>
          <button type="button" className="studio-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="studio-btn is-primary" disabled={saving || !customerName.trim() || items.length === 0}>{saving ? "Salvando…" : "Salvar e ver mensagem"}</button>
        </footer>
      </form>
    </StudioDialog>
  );
}

function SendDialog({ order, accounts, onClose, onSent }: { order: Order; accounts: OrderAccount[]; onClose: () => void; onSent: () => void }) {
  const [text, setText] = useState("");
  const [instanceId, setInstanceId] = useState(order.instanceId ?? accounts.find((account) => account.ready)?.instanceId ?? "");
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    void studioApi<{ text: string }>(`/v1/studio/orders/${order.id}/text`).then((data) => setText(data.text)).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Falha."));
  }, [order.id]);
  const account = accounts.find((item) => item.instanceId === instanceId);
  const send = async () => {
    setState("sending");
    setError("");
    try {
      if (instanceId !== order.instanceId) await studioApi(`/v1/studio/orders/${order.id}`, { method: "PUT", body: jsonBody({ instanceId }) });
      await studioApi(`/v1/studio/orders/${order.id}/send`, { method: "POST" });
      setState("sent");
      onSent();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao enviar.");
      setState("idle");
    }
  };
  return (
    <StudioDialog title={`Enviar orçamento #${order.number}`} eyebrow={order.customerName} onClose={onClose} width={520}>
      <div className="studio-form">
        <div className="studio-wa-preview"><pre>{text || "Gerando mensagem…"}</pre></div>
        <label>
          <span>Enviar pela conta</span>
          <select value={instanceId} onChange={(event) => setInstanceId(event.target.value)} disabled={state !== "idle"}>
            <option value="">Escolha uma conta</option>
            {accounts.map((item) => <option key={item.instanceId} value={item.instanceId} disabled={!item.ready}>{item.code} · {item.displayName}{item.ready ? "" : " (desconectada)"}</option>)}
          </select>
        </label>
        {!order.customerPhone && !order.contactJid && <p className="studio-hint" style={{ color: "var(--warning-text)" }}>Este orçamento não tem telefone. Edite e informe o WhatsApp do cliente, ou copie a mensagem.</p>}
        {state === "sent" && <p className="studio-hint" style={{ color: "var(--success-text)" }}>✓ Enviado para {phoneLabel(order.customerPhone) || order.customerName}.</p>}
        {error && <p className="studio-hint" style={{ color: "var(--danger-text)" }}>{error}</p>}
        <footer>
          <button type="button" className="studio-btn" onClick={() => { void navigator.clipboard.writeText(text).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1500); }); }} disabled={!text}><Copy size={14} /> {copied ? "Copiado!" : "Copiar texto"}</button>
          {state === "sent"
            ? <button type="button" className="studio-btn is-primary" onClick={onClose}>Concluir</button>
            : <button type="button" className="studio-btn is-primary" onClick={() => void send()} disabled={!text || !account?.ready || state !== "idle" || (!order.customerPhone && !order.contactJid)}><Send size={14} /> {state === "sending" ? "Enviando…" : "Enviar no WhatsApp"}</button>}
        </footer>
      </div>
    </StudioDialog>
  );
}

"use client";

import { MessageSquareText, MoreHorizontal, Pencil, Plus, Search, Tag, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { DragEvent, FormEvent } from "react";
import { jsonBody, studioApi } from "./api";
import { dateTime, money, parseMoney, phoneLabel, relative } from "./format";
import { ColorPicker, ConfirmDialog, StudioDialog } from "./workspace-board";

type Stage = { id: string; name: string; color: string | null; sortOrder: number; outcome: string | null };
type Card = {
  id: string;
  instanceId: string;
  contactJid: string;
  conversationId: string | null;
  name: string;
  phone: string | null;
  email: string | null;
  stageId: string | null;
  tags: string[];
  value: number | null;
  assignee: string | null;
  notes: string | null;
  sortOrder: number;
  lastActivityAt: string;
};
type CardDetail = Card & {
  orders: Array<{ id: string; number: number; status: string; total: number; createdAt: string }>;
  history: Array<{ id: string; fromMe: boolean; text: string; timestamp: string }>;
};
export type CrmAccount = { instanceId: string; code: string; displayName: string };

export function CrmPage({
  accounts,
  onOpenConversation,
  initialCardId,
  onInitialCardUsed,
}: {
  accounts: CrmAccount[];
  onOpenConversation: (instanceId: string, conversationId: string | null) => void;
  initialCardId?: string | null;
  onInitialCardUsed?: () => void;
}) {
  const [stages, setStages] = useState<Stage[]>([]);
  const [cards, setCards] = useState<Card[]>([]);
  const [instanceId, setInstanceId] = useState("");
  const [search, setSearch] = useState("");
  const [tag, setTag] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [dragId, setDragId] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ stageId: string; index: number } | null>(null);
  const [openCard, setOpenCard] = useState<string | null>(null);
  const [newCard, setNewCard] = useState<string | null>(null);
  const [stageDialog, setStageDialog] = useState<Stage | "new" | null>(null);
  const [deleteStage, setDeleteStage] = useState<Stage | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  // A card requested from another screen (conversation header) opens once.
  const [usedInitial, setUsedInitial] = useState<string | null>(null);
  if (initialCardId && initialCardId !== usedInitial) {
    setUsedInitial(initialCardId);
    setOpenCard(initialCardId);
  }

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams();
      if (instanceId) query.set("instanceId", instanceId);
      if (search.trim()) query.set("search", search.trim());
      if (tag) query.set("tag", tag);
      const [stageData, cardData] = await Promise.all([
        studioApi<{ stages: Stage[] }>("/v1/studio/crm/stages"),
        studioApi<{ cards: Card[] }>(`/v1/studio/crm/cards?${query}`),
      ]);
      setStages(stageData.stages);
      setCards(cardData.cards);
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao carregar o CRM.");
    } finally {
      setLoading(false);
    }
  }, [instanceId, search, tag]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), search ? 300 : 0);
    const poll = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 15_000);
    return () => { window.clearTimeout(timer); window.clearInterval(poll); };
  }, [load, search]);
  useEffect(() => {
    if (!menu) return;
    const close = (event: globalThis.MouseEvent) => {
      if (!(event.target as HTMLElement).closest(".studio-menu, .studio-menu-trigger")) setMenu(null);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menu]);

  const allTags = useMemo(() => [...new Set(cards.flatMap((card) => card.tags))].sort((a, b) => a.localeCompare(b, "pt-BR")), [cards]);
  const accountLabel = useMemo(() => new Map(accounts.map((account) => [account.instanceId, account.code])), [accounts]);
  const columns = stages.map((stage) => ({
    stage,
    cards: cards.filter((card) => card.stageId === stage.id).sort((a, b) => a.sortOrder - b.sortOrder || b.lastActivityAt.localeCompare(a.lastActivityAt)),
  }));
  const orphan = cards.filter((card) => !card.stageId || !stages.some((stage) => stage.id === card.stageId));
  if (orphan.length && columns[0]) columns[0].cards.unshift(...orphan);

  const moveCard = async (cardId: string, stageId: string, index: number) => {
    setCards((current) => current.map((card) => (card.id === cardId ? { ...card, stageId, sortOrder: index - 0.5 } : card)));
    try {
      await studioApi(`/v1/studio/crm/cards/${cardId}/move`, { method: "PUT", body: jsonBody({ stageId, index }) });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível mover.");
    }
    void load();
  };

  const onDrop = (event: DragEvent, stageId: string, fallback: number) => {
    event.preventDefault();
    const id = dragId ?? event.dataTransfer.getData("text/plain");
    const index = drop?.stageId === stageId ? drop.index : fallback;
    setDragId(null);
    setDrop(null);
    if (id) void moveCard(id, stageId, index);
  };

  return (
    <section className="studio-crm">
      <div className="studio-page-head">
        <div>
          <h2>CRM</h2>
          <p>Arraste os clientes entre as colunas. Conversas novas entram sozinhas em “{stages[0]?.name ?? "Novo contato"}”.</p>
        </div>
        <button type="button" className="studio-btn" onClick={() => setStageDialog("new")}><Plus size={15} /> Nova coluna</button>
        <button type="button" className="studio-btn is-primary" onClick={() => setNewCard(stages[0]?.id ?? "")} disabled={accounts.length === 0}><Plus size={15} /> Novo cliente</button>
      </div>
      <div className="studio-board-row" style={{ marginBottom: 16 }}>
        <label className="studio-search">
          <Search size={15} />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar nome, telefone ou nota" />
          {search && <button type="button" aria-label="Limpar" onClick={() => setSearch("")}><X size={14} /></button>}
        </label>
        <select className="studio-select" value={instanceId} onChange={(event) => setInstanceId(event.target.value)} aria-label="Conta">
          <option value="">Todas as contas</option>
          {accounts.map((account) => <option key={account.instanceId} value={account.instanceId}>{account.code} · {account.displayName}</option>)}
        </select>
        {allTags.length > 0 && (
          <select className="studio-select" value={tag} onChange={(event) => setTag(event.target.value)} aria-label="Etiqueta">
            <option value="">Todas as etiquetas</option>
            {allTags.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        )}
      </div>
      {error && <div className="studio-alert" role="alert" style={{ marginBottom: 14 }}><span>{error}</span><button type="button" onClick={() => setError("")}><X size={14} /></button></div>}
      {loading ? <p className="studio-muted">Carregando…</p> : (
        <div className="studio-kanban">
          {columns.map(({ stage, cards: stageCards }) => {
            const total = stageCards.reduce((sum, card) => sum + (card.value ?? 0), 0);
            const menuKey = `st:${stage.id}`;
            return (
              <section
                key={stage.id}
                className={`studio-kanban-col${drop?.stageId === stage.id ? " is-drop" : ""}`}
                style={{ "--ws-color": stage.color ?? "var(--studio-accent)" } as React.CSSProperties}
                onDragOver={(event) => {
                  if (!dragId) return;
                  event.preventDefault();
                  if (drop?.stageId !== stage.id) setDrop({ stageId: stage.id, index: stageCards.length });
                }}
                onDrop={(event) => onDrop(event, stage.id, stageCards.length)}
              >
                <header>
                  <i />
                  <strong>{stage.name}</strong>
                  <em>{stageCards.length}</em>
                  <div className="studio-menu-wrap" style={{ marginLeft: "auto" }}>
                    <button type="button" className="studio-icon-btn studio-menu-trigger" aria-label="Opções da coluna" onClick={() => setMenu(menu === menuKey ? null : menuKey)}><MoreHorizontal size={15} /></button>
                    {menu === menuKey && (
                      <div className="studio-menu" role="menu">
                        <button type="button" onClick={() => { setMenu(null); setNewCard(stage.id); }}><Plus size={14} /> Adicionar cliente</button>
                        <button type="button" onClick={() => { setMenu(null); setStageDialog(stage); }}><Pencil size={14} /> Renomear e cor</button>
                        <hr />
                        <button type="button" className="is-danger" disabled={stages.length <= 1} onClick={() => { setMenu(null); setDeleteStage(stage); }}><Trash2 size={14} /> Excluir coluna</button>
                      </div>
                    )}
                  </div>
                </header>
                {total > 0 && <small className="studio-kanban-total">{money.format(total)}</small>}
                <div className="studio-kanban-cards">
                  {stageCards.map((card, index) => (
                    <article
                      key={card.id}
                      className={`studio-crm-card${dragId === card.id ? " is-dragging" : ""}${drop?.stageId === stage.id && drop.index === index && dragId !== card.id ? " drop-before" : ""}`}
                      draggable
                      onDragStart={(event) => { event.dataTransfer.setData("text/plain", card.id); setDragId(card.id); }}
                      onDragEnd={() => { setDragId(null); setDrop(null); }}
                      onDragOver={(event) => {
                        if (!dragId) return;
                        event.preventDefault();
                        event.stopPropagation();
                        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
                        setDrop({ stageId: stage.id, index: index + (event.clientY > rect.top + rect.height / 2 ? 1 : 0) });
                      }}
                      onDrop={(event) => { event.stopPropagation(); onDrop(event, stage.id, index); }}
                      onClick={() => setOpenCard(card.id)}
                    >
                      <div className="studio-crm-card-top">
                        <strong>{card.name}</strong>
                        {accountLabel.get(card.instanceId) && <span className="studio-mini-tag">{accountLabel.get(card.instanceId)}</span>}
                      </div>
                      {card.phone && <small>{phoneLabel(card.phone)}</small>}
                      {card.tags.length > 0 && (
                        <div className="studio-tags">{card.tags.slice(0, 4).map((item) => <span key={item}>{item}</span>)}</div>
                      )}
                      <footer>
                        {card.value !== null && card.value > 0 ? <b>{money.format(card.value)}</b> : <span />}
                        <time title={dateTime.format(new Date(card.lastActivityAt))}>{relative(card.lastActivityAt)}</time>
                      </footer>
                    </article>
                  ))}
                  {stageCards.length === 0 && <div className="studio-drop-hint">{dragId ? "Solte aqui" : "Nenhum cliente"}</div>}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {openCard && (
        <CardDrawer
          id={openCard}
          stages={stages}
          accounts={accounts}
          onClose={() => { setOpenCard(null); onInitialCardUsed?.(); }}
          onChanged={() => void load()}
          onOpenConversation={onOpenConversation}
        />
      )}
      {newCard !== null && (
        <NewCardDialog
          stages={stages}
          accounts={accounts}
          initialStageId={newCard}
          onClose={() => setNewCard(null)}
          onCreated={() => { setNewCard(null); void load(); }}
        />
      )}
      {stageDialog && (
        <StageDialog
          stage={stageDialog === "new" ? null : stageDialog}
          onClose={() => setStageDialog(null)}
          onSaved={() => { setStageDialog(null); void load(); }}
        />
      )}
      {deleteStage && (
        <ConfirmDialog
          title={`Excluir a coluna "${deleteStage.name}"?`}
          description="Os clientes desta coluna vão para a primeira coluna do funil. Nenhum cliente é apagado."
          confirmLabel="Excluir coluna"
          onClose={() => setDeleteStage(null)}
          onConfirm={async () => {
            try {
              await studioApi(`/v1/studio/crm/stages/${deleteStage.id}`, { method: "DELETE" });
              setDeleteStage(null);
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

function StageDialog({ stage, onClose, onSaved }: { stage: Stage | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(stage?.name ?? "");
  const [color, setColor] = useState<string | null>(stage?.color ?? "#3b82f6");
  const [outcome, setOutcome] = useState<string>(stage?.outcome ?? "");
  const [error, setError] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      const body = jsonBody({ name, color, outcome: outcome || null });
      if (stage) await studioApi(`/v1/studio/crm/stages/${stage.id}`, { method: "PUT", body });
      else await studioApi("/v1/studio/crm/stages", { method: "POST", body });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao salvar.");
    }
  };
  return (
    <StudioDialog title={stage ? "Editar coluna" : "Nova coluna"} eyebrow="FUNIL" onClose={onClose}>
      <form className="studio-form" onSubmit={submit}>
        <label><span>Nome</span><input value={name} onChange={(event) => setName(event.target.value)} maxLength={60} required autoFocus /></label>
        <div className="studio-field"><span>Cor</span><ColorPicker value={color} onChange={setColor} allowNone={false} /></div>
        <label>
          <span>Esta coluna significa</span>
          <select value={outcome} onChange={(event) => setOutcome(event.target.value)}>
            <option value="">Em andamento</option>
            <option value="WON">Venda fechada (ganho)</option>
            <option value="LOST">Venda perdida</option>
          </select>
        </label>
        {error && <p className="studio-hint" style={{ color: "var(--danger-text)" }}>{error}</p>}
        <footer>
          <button type="button" className="studio-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="studio-btn is-primary" disabled={!name.trim()}>Salvar</button>
        </footer>
      </form>
    </StudioDialog>
  );
}

function NewCardDialog({ stages, accounts, initialStageId, onClose, onCreated }: { stages: Stage[]; accounts: CrmAccount[]; initialStageId: string; onClose: () => void; onCreated: () => void }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [instanceId, setInstanceId] = useState(accounts[0]?.instanceId ?? "");
  const [stageId, setStageId] = useState(initialStageId || stages[0]?.id || "");
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      await studioApi("/v1/studio/crm/cards", { method: "POST", body: jsonBody({ name, phone, instanceId, stageId: stageId || null, value: value ? parseMoney(value) : null }) });
      onCreated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao salvar.");
    }
  };
  return (
    <StudioDialog title="Novo cliente" eyebrow="CRM" onClose={onClose}>
      <form className="studio-form" onSubmit={submit}>
        <label><span>Nome</span><input value={name} onChange={(event) => setName(event.target.value)} maxLength={160} required autoFocus /></label>
        <div className="studio-form-row">
          <label><span>WhatsApp (com DDD)</span><input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="55 54 99999-0000" required inputMode="tel" /></label>
          <label className="is-narrow"><span>Valor (R$)</span><input value={value} onChange={(event) => setValue(event.target.value)} placeholder="0,00" inputMode="decimal" /></label>
        </div>
        <div className="studio-form-row">
          <label><span>Conta</span>
            <select value={instanceId} onChange={(event) => setInstanceId(event.target.value)}>
              {accounts.map((account) => <option key={account.instanceId} value={account.instanceId}>{account.code} · {account.displayName}</option>)}
            </select>
          </label>
          <label className="is-narrow"><span>Coluna</span>
            <select value={stageId} onChange={(event) => setStageId(event.target.value)}>
              {stages.map((stage) => <option key={stage.id} value={stage.id}>{stage.name}</option>)}
            </select>
          </label>
        </div>
        {error && <p className="studio-hint" style={{ color: "var(--danger-text)" }}>{error}</p>}
        <footer>
          <button type="button" className="studio-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="studio-btn is-primary" disabled={!name.trim() || !phone.trim() || !instanceId}>Adicionar</button>
        </footer>
      </form>
    </StudioDialog>
  );
}

function CardDrawer({
  id,
  stages,
  accounts,
  onClose,
  onChanged,
  onOpenConversation,
}: {
  id: string;
  stages: Stage[];
  accounts: CrmAccount[];
  onClose: () => void;
  onChanged: () => void;
  onOpenConversation: (instanceId: string, conversationId: string | null) => void;
}) {
  const [card, setCard] = useState<CardDetail | null>(null);
  const [draft, setDraft] = useState<{ name: string; email: string; value: string; assignee: string; notes: string; tags: string[]; stageId: string }>({ name: "", email: "", value: "", assignee: "", notes: "", tags: [], stageId: "" });
  const [tagInput, setTagInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    void studioApi<CardDetail>(`/v1/studio/crm/cards/${id}`).then((data) => {
      if (cancelled) return;
      setCard(data);
      setDraft({ name: data.name, email: data.email ?? "", value: data.value ? String(data.value).replace(".", ",") : "", assignee: data.assignee ?? "", notes: data.notes ?? "", tags: data.tags, stageId: data.stageId ?? "" });
    }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Falha ao abrir."));
    return () => { cancelled = true; };
  }, [id]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const save = async () => {
    setSaving(true);
    setError("");
    try {
      await studioApi(`/v1/studio/crm/cards/${id}`, {
        method: "PUT",
        body: jsonBody({ name: draft.name, email: draft.email || null, value: draft.value ? parseMoney(draft.value) : null, assignee: draft.assignee || null, notes: draft.notes || null, tags: draft.tags, stageId: draft.stageId || null }),
      });
      onChanged();
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao salvar.");
      setSaving(false);
    }
  };
  const addTag = () => {
    const value = tagInput.trim();
    if (value && !draft.tags.includes(value)) setDraft((current) => ({ ...current, tags: [...current.tags, value].slice(0, 20) }));
    setTagInput("");
  };
  const account = card ? accounts.find((item) => item.instanceId === card.instanceId) : null;
  return (
    <div className="studio-drawer-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <aside className="studio-drawer" role="dialog" aria-modal="true" aria-label="Ficha do cliente">
        <header>
          <div>
            <p>FICHA DO CLIENTE{account ? ` · ${account.code}` : ""}</p>
            <h2>{card?.name ?? "Carregando…"}</h2>
            {card?.phone && <span>{phoneLabel(card.phone)}</span>}
          </div>
          <button type="button" className="studio-icon-btn" onClick={onClose} aria-label="Fechar"><X size={18} /></button>
        </header>
        {card && (
          <div className="studio-drawer-body">
            <div className="studio-drawer-actions">
              <button type="button" className="studio-btn is-primary" onClick={() => onOpenConversation(card.instanceId, card.conversationId)}><MessageSquareText size={15} /> Abrir conversa</button>
            </div>
            <div className="studio-form" style={{ padding: 0 }}>
              <label><span>Nome</span><input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} /></label>
              <div className="studio-form-row">
                <label><span>Etapa</span>
                  <select value={draft.stageId} onChange={(event) => setDraft({ ...draft, stageId: event.target.value })}>
                    {stages.map((stage) => <option key={stage.id} value={stage.id}>{stage.name}</option>)}
                  </select>
                </label>
                <label className="is-narrow"><span>Valor (R$)</span><input value={draft.value} onChange={(event) => setDraft({ ...draft, value: event.target.value })} inputMode="decimal" placeholder="0,00" /></label>
              </div>
              <div className="studio-form-row">
                <label><span>E-mail</span><input value={draft.email} onChange={(event) => setDraft({ ...draft, email: event.target.value })} type="email" /></label>
                <label className="is-narrow"><span>Responsável</span><input value={draft.assignee} onChange={(event) => setDraft({ ...draft, assignee: event.target.value })} maxLength={80} /></label>
              </div>
              <div className="studio-field">
                <span>Etiquetas</span>
                <div className="studio-tags is-editable">
                  {draft.tags.map((item) => (
                    <span key={item}>{item}<button type="button" aria-label={`Remover ${item}`} onClick={() => setDraft({ ...draft, tags: draft.tags.filter((value) => value !== item) })}><X size={11} /></button></span>
                  ))}
                  <label className="studio-tag-input">
                    <Tag size={12} />
                    <input value={tagInput} onChange={(event) => setTagInput(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === ",") { event.preventDefault(); addTag(); } }} onBlur={addTag} placeholder="Nova etiqueta" maxLength={40} />
                  </label>
                </div>
              </div>
              <label><span>Notas</span><textarea value={draft.notes} onChange={(event) => setDraft({ ...draft, notes: event.target.value })} rows={4} placeholder="Preferências, combinados, observações…" /></label>
            </div>
            {card.orders.length > 0 && (
              <div className="studio-drawer-section">
                <h3>Orçamentos e pedidos</h3>
                <ul className="studio-simple-list">
                  {card.orders.map((order) => (
                    <li key={order.id}><b>#{order.number}</b><span>{order.status}</span><em>{money.format(order.total)}</em></li>
                  ))}
                </ul>
              </div>
            )}
            <div className="studio-drawer-section">
              <h3>Últimas mensagens</h3>
              {card.history.length === 0 ? <p className="studio-muted">Sem mensagens registradas.</p> : (
                <div className="studio-history">
                  {card.history.map((message) => (
                    <div key={message.id} className={message.fromMe ? "is-out" : "is-in"}>
                      <p>{message.text || "—"}</p>
                      <time>{dateTime.format(new Date(message.timestamp))}</time>
                    </div>
                  ))}
                </div>
              )}
            </div>
            {error && <p className="studio-hint" style={{ color: "var(--danger-text)" }}>{error}</p>}
          </div>
        )}
        {card && (
          <footer>
            <button type="button" className="studio-btn is-ghost" style={{ color: "var(--danger-text)", marginRight: "auto" }} onClick={() => setConfirmDelete(true)}><Trash2 size={15} /> Remover do CRM</button>
            <button type="button" className="studio-btn" onClick={onClose}>Cancelar</button>
            <button type="button" className="studio-btn is-primary" onClick={() => void save()} disabled={saving || !draft.name.trim()}>{saving ? "Salvando…" : "Salvar"}</button>
          </footer>
        )}
        {!card && error && <p className="studio-hint" style={{ padding: 20, color: "var(--danger-text)" }}>{error}</p>}
      </aside>
      {confirmDelete && (
        <ConfirmDialog
          title="Remover este cliente do CRM?"
          description="Só a ficha do CRM é removida. A conversa e as mensagens no WhatsApp continuam."
          confirmLabel="Remover"
          onClose={() => setConfirmDelete(false)}
          onConfirm={async () => {
            await studioApi(`/v1/studio/crm/cards/${id}`, { method: "DELETE" });
            onChanged();
            onClose();
            return true;
          }}
        />
      )}
    </div>
  );
}

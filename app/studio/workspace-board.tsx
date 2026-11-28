"use client";

import {
  ArrowDown,
  ArrowUp,
  Briefcase,
  Building2,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Grid3x3,
  FolderPlus,
  GripVertical,
  Headphones,
  Heart,
  LayoutGrid,
  List,
  Map as MapIcon,
  Megaphone,
  MessageSquareText,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Star,
  Store,
  Trash2,
  Truck,
  Users,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { DragEvent, FormEvent, ReactNode } from "react";
import { ACCENT_SWATCHES, jsonBody, studioApi, type StudioAccount, type StudioWorkspace } from "./api";

export const WORKSPACE_ICONS = {
  store: { label: "Loja", Icon: Store },
  headset: { label: "Atendimento", Icon: Headphones },
  megaphone: { label: "Marketing", Icon: Megaphone },
  map: { label: "Regiões", Icon: MapIcon },
  users: { label: "Equipe", Icon: Users },
  briefcase: { label: "Comercial", Icon: Briefcase },
  building: { label: "Empresa", Icon: Building2 },
  truck: { label: "Entregas", Icon: Truck },
  star: { label: "Destaque", Icon: Star },
  heart: { label: "Clientes", Icon: Heart },
} as const;
type WorkspaceIconKey = keyof typeof WORKSPACE_ICONS;

function WorkspaceGlyph({ icon, size = 16 }: { icon: string | null; size?: number }) {
  const entry = WORKSPACE_ICONS[(icon ?? "") as WorkspaceIconKey] ?? WORKSPACE_ICONS.building;
  return <entry.Icon size={size} />;
}

type Tone = "ready" | "offline" | "connecting" | "down";
function accountTone(account: StudioAccount): Tone {
  if (["READY", "PAUSED"].includes(account.sessionStatus)) return "ready";
  if (account.sessionStatus === "PROVISIONING" && !account.enabled) return "offline";
  if (["CONNECTING", "QR_REQUIRED"].includes(account.sessionStatus)) return "connecting";
  return "down";
}
const toneLabel: Record<Tone, string> = {
  ready: "Conectado",
  offline: "Não conectado",
  connecting: "Conectando",
  down: "Desconectado",
};

type StatusFilter = "all" | "ready" | "down" | "unread";
type BoardView = "compact" | "grid" | "list";
type Dialog =
  | { kind: "account"; account: StudioAccount | null; workspaceId: string | null }
  | { kind: "workspace"; workspace: StudioWorkspace | null }
  | { kind: "delete-account"; account: StudioAccount }
  | { kind: "delete-workspace"; workspace: StudioWorkspace }
  | null;

const NONE = "none";

export function WorkspaceBoard({
  accounts,
  workspaces,
  adminCard,
  onOpenAccount,
  onConversations,
  onRefresh,
}: {
  accounts: StudioAccount[];
  workspaces: StudioWorkspace[];
  adminCard?: ReactNode;
  onOpenAccount: (instanceId: string) => void;
  onConversations: (instanceId: string) => void;
  onRefresh: () => Promise<void> | void;
}) {
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [view, setView] = useState<BoardView>(() => {
    if (typeof window === "undefined") return "compact";
    try {
      const stored = window.localStorage.getItem("studio.boardView");
      if (stored === "grid" || stored === "list" || stored === "compact") return stored;
    } catch {
      // Storage blocked: fall through to the default.
    }
    // Many accounts read best as a map; few accounts as full cards.
    return accounts.length > 12 ? "compact" : "grid";
  });
  const [dialog, setDialog] = useState<Dialog>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [error, setError] = useState("");
  // Optimistic placement while the API call and the next dashboard poll land.
  const [placement, setPlacement] = useState<Record<string, { workspaceId: string | null; sortOrder: number }>>({});
  const [collapsedOverride, setCollapsedOverride] = useState<Record<string, boolean>>({});
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ workspaceId: string; index: number } | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem("studio.boardView", view);
    } catch {
      // Storage blocked: the view still applies to this tab.
    }
  }, [view]);
  // Fresh server data replaces optimistic placement (reset during render,
  // the React-recommended way to derive state from a changed prop).
  const [placementSource, setPlacementSource] = useState(accounts);
  if (placementSource !== accounts) {
    setPlacementSource(accounts);
    setPlacement({});
  }
  useEffect(() => {
    if (!menu) return;
    const close = (event: globalThis.MouseEvent) => {
      if (!(event.target as HTMLElement).closest(".studio-menu, .studio-menu-trigger")) setMenu(null);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [menu]);

  const workspaceIds = useMemo(() => new Set(workspaces.map((workspace) => workspace.id)), [workspaces]);
  const placed = useMemo(
    () =>
      accounts.map((account) => {
        const override = placement[account.instanceId];
        const workspaceId = override ? override.workspaceId : account.workspaceId ?? null;
        return {
          ...account,
          workspaceId: workspaceId && workspaceIds.has(workspaceId) ? workspaceId : null,
          sortOrder: override ? override.sortOrder : account.sortOrder ?? 0,
        };
      }),
    [accounts, placement, workspaceIds],
  );
  const needle = search.trim().toLocaleLowerCase("pt-BR");
  const matches = (account: StudioAccount) => {
    const tone = accountTone(account);
    if (statusFilter === "ready" && tone !== "ready") return false;
    if (statusFilter === "down" && tone === "ready") return false;
    if (statusFilter === "unread" && account.unreadMessageCount <= 0) return false;
    if (!needle) return true;
    return [account.displayName, account.city, account.code, account.accountName, account.phoneNumber]
      .some((value) => value?.toLocaleLowerCase("pt-BR").includes(needle));
  };
  const byWorkspace = (workspaceId: string | null) =>
    placed
      .filter((account) => (account.workspaceId ?? null) === workspaceId)
      .sort((left, right) => left.sortOrder - right.sortOrder || left.displayName.localeCompare(right.displayName, "pt-BR"));

  const sections: Array<{ id: string; workspace: StudioWorkspace | null; accounts: StudioAccount[] }> = [
    ...workspaces.map((workspace) => ({ id: workspace.id, workspace, accounts: byWorkspace(workspace.id) })),
  ];
  const unassigned = byWorkspace(null);
  if (unassigned.length > 0 || workspaces.length === 0) sections.push({ id: NONE, workspace: null, accounts: unassigned });

  const totals = useMemo(() => ({
    all: accounts.length,
    ready: accounts.filter((account) => accountTone(account) === "ready").length,
    down: accounts.filter((account) => accountTone(account) !== "ready").length,
    unread: accounts.filter((account) => account.unreadMessageCount > 0).length,
  }), [accounts]);

  const run = async (operation: () => Promise<unknown>) => {
    setError("");
    try {
      await operation();
      await onRefresh();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível concluir.");
      return false;
    }
  };

  const moveAccount = async (instanceId: string, workspaceId: string, index: number) => {
    const target = workspaceId === NONE ? null : workspaceId;
    const ordered = byWorkspace(target).filter((account) => account.instanceId !== instanceId).map((account) => account.instanceId);
    ordered.splice(Math.max(0, Math.min(index, ordered.length)), 0, instanceId);
    setPlacement((current) => {
      const next = { ...current };
      ordered.forEach((id, position) => { next[id] = { workspaceId: target, sortOrder: position }; });
      return next;
    });
    await run(() => studioApi(`/v1/workspaces/${workspaceId}/accounts`, { method: "PUT", body: jsonBody({ instanceIds: ordered }) }));
  };

  const moveWorkspace = async (workspaceId: string, delta: -1 | 1) => {
    const ids = workspaces.map((workspace) => workspace.id);
    const from = ids.indexOf(workspaceId);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to]!, ids[from]!];
    await run(() => studioApi("/v1/workspaces/order", { method: "PUT", body: jsonBody({ ids }) }));
  };

  const isCollapsed = (workspace: StudioWorkspace) => collapsedOverride[workspace.id] ?? workspace.collapsed;
  const allCollapsed = workspaces.length > 0 && workspaces.every(isCollapsed);
  const setAllCollapsed = () => {
    const next = !allCollapsed;
    setCollapsedOverride(Object.fromEntries(workspaces.map((workspace) => [workspace.id, next])));
    for (const workspace of workspaces) {
      if (isCollapsed(workspace) !== next) {
        void studioApi(`/v1/workspaces/${workspace.id}`, { method: "PUT", body: jsonBody({ collapsed: next }) }).catch(() => undefined);
      }
    }
  };
  const toggleCollapsed = (workspace: StudioWorkspace) => {
    const next = !(collapsedOverride[workspace.id] ?? workspace.collapsed);
    setCollapsedOverride((current) => ({ ...current, [workspace.id]: next }));
    void studioApi(`/v1/workspaces/${workspace.id}`, { method: "PUT", body: jsonBody({ collapsed: next }) }).catch(() => undefined);
  };

  const onDragOverCard = (event: DragEvent, workspaceId: string, index: number) => {
    if (!dragId) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const after = view === "list" ? event.clientY > rect.top + rect.height / 2 : event.clientX > rect.left + rect.width / 2;
    setDropTarget({ workspaceId, index: index + (after ? 1 : 0) });
  };
  const onDrop = (event: DragEvent, workspaceId: string, fallbackIndex: number) => {
    event.preventDefault();
    const id = dragId ?? event.dataTransfer.getData("text/plain");
    const index = dropTarget?.workspaceId === workspaceId ? dropTarget.index : fallbackIndex;
    setDragId(null);
    setDropTarget(null);
    if (id) void moveAccount(id, workspaceId, index);
  };

  const hasAnyAccount = accounts.length > 0;

  return (
    <section className="studio-board" aria-label="Painéis de contas">
      <div className="studio-board-toolbar">
        <div className="studio-board-row">
        <div className="studio-board-title">
          <h2>Painéis</h2>
          <span>{totals.all} conta{totals.all === 1 ? "" : "s"} · {totals.ready} conectada{totals.ready === 1 ? "" : "s"}</span>
        </div>
        <div className="studio-board-actions">
          {workspaces.length > 1 && (
            <button type="button" className="studio-btn is-ghost" onClick={setAllCollapsed} title={allCollapsed ? "Expandir todos os painéis" : "Recolher todos os painéis"}>
              {allCollapsed ? <ChevronsUpDown size={15} /> : <ChevronsDownUp size={15} />} {allCollapsed ? "Expandir todos" : "Recolher todos"}
            </button>
          )}
          <div className="studio-segmented" aria-label="Modo de exibição">
            <button type="button" className={view === "compact" ? "is-active" : ""} onClick={() => setView("compact")} aria-label="Mapa compacto" title="Mapa compacto (ver tudo)"><Grid3x3 size={15} /></button>
            <button type="button" className={view === "grid" ? "is-active" : ""} onClick={() => setView("grid")} aria-label="Cartões" title="Cartões"><LayoutGrid size={15} /></button>
            <button type="button" className={view === "list" ? "is-active" : ""} onClick={() => setView("list")} aria-label="Lista" title="Lista"><List size={15} /></button>
          </div>
          <button type="button" className="studio-btn" onClick={() => setDialog({ kind: "workspace", workspace: null })}><FolderPlus size={15} /> Novo painel</button>
          <button type="button" className="studio-btn is-primary" onClick={() => setDialog({ kind: "account", account: null, workspaceId: workspaces[0]?.id ?? null })}><Plus size={15} /> Nova conta</button>
        </div>
        </div>
        <div className="studio-board-row">
        <label className="studio-search">
          <Search size={15} />
          <input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar conta, etiqueta ou telefone" />
          {search && <button type="button" aria-label="Limpar busca" onClick={() => setSearch("")}><X size={14} /></button>}
        </label>
        <div className="studio-chips" role="tablist" aria-label="Filtrar contas">
          {([
            ["all", "Todas", totals.all],
            ["ready", "Conectadas", totals.ready],
            ["down", "Desconectadas", totals.down],
            ["unread", "Com novas", totals.unread],
          ] as const).map(([key, label, count]) => (
            <button key={key} type="button" role="tab" aria-selected={statusFilter === key} className={statusFilter === key ? "is-active" : ""} onClick={() => setStatusFilter(key)}>
              {label} <em>{count}</em>
            </button>
          ))}
        </div>
        </div>
      </div>

      {error && (
        <div className="studio-alert" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError("")} aria-label="Fechar aviso"><X size={14} /></button>
        </div>
      )}

      {adminCard}

      {!hasAnyAccount ? (
        <div className="studio-empty">
          <div className="studio-empty-art" aria-hidden="true"><FolderPlus size={30} /></div>
          <h3>Monte sua operação do seu jeito</h3>
          <p>Crie painéis (ex.: <b>Vendas</b>, <b>Suporte</b>, <b>Loja Centro</b>) e adicione as contas de WhatsApp com o nome que quiser. Depois é só arrastar as contas entre os painéis.</p>
          <div className="studio-empty-actions">
            <button type="button" className="studio-btn" onClick={() => setDialog({ kind: "workspace", workspace: null })}><FolderPlus size={15} /> Criar painel</button>
            <button type="button" className="studio-btn is-primary" onClick={() => setDialog({ kind: "account", account: null, workspaceId: workspaces[0]?.id ?? null })}><Plus size={15} /> Adicionar conta</button>
          </div>
        </div>
      ) : (
        <div className={`studio-sections is-${view}`}>
          {sections.map((section, sectionIndex) => {
            const workspace = section.workspace;
            const color = workspace?.color ?? "var(--studio-accent)";
            const collapsed = workspace ? collapsedOverride[workspace.id] ?? workspace.collapsed : false;
            const visible = section.accounts.filter(matches);
            const ready = section.accounts.filter((account) => accountTone(account) === "ready").length;
            const unread = section.accounts.reduce((sum, account) => sum + Math.max(0, account.unreadMessageCount), 0);
            if ((needle || statusFilter !== "all") && visible.length === 0) return null;
            const menuKey = `ws:${section.id}`;
            return (
              <article
                key={section.id}
                className={`studio-section${collapsed ? " is-collapsed" : ""}${dropTarget?.workspaceId === section.id ? " is-drop" : ""}`}
                style={{ "--ws-color": color } as React.CSSProperties}
                onDragOver={(event) => {
                  if (!dragId) return;
                  event.preventDefault();
                  if (dropTarget?.workspaceId !== section.id) setDropTarget({ workspaceId: section.id, index: section.accounts.length });
                }}
                onDrop={(event) => onDrop(event, section.id, section.accounts.length)}
              >
                <header className="studio-section-head">
                  {workspace ? (
                    <button type="button" className="studio-collapse" onClick={() => toggleCollapsed(workspace)} aria-label={collapsed ? "Expandir painel" : "Recolher painel"}>
                      {collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
                    </button>
                  ) : <span className="studio-collapse is-static" />}
                  <span className="studio-section-icon"><WorkspaceGlyph icon={workspace?.icon ?? null} /></span>
                  <div className="studio-section-name">
                    <h3>{workspace?.name ?? "Sem painel"}</h3>
                    <span>{section.accounts.length} conta{section.accounts.length === 1 ? "" : "s"} · {ready} conectada{ready === 1 ? "" : "s"}{unread > 0 ? ` · ${unread} nova${unread === 1 ? "" : "s"}` : ""}</span>
                  </div>
                  {collapsed && section.accounts.length > 0 && (
                    <div className="studio-mini-chips" aria-label="Contas do painel">
                      {section.accounts.map((account) => {
                        const tone = accountTone(account);
                        return (
                          <button
                            key={account.instanceId}
                            type="button"
                            className={`studio-mini-chip is-${tone}`}
                            title={`${account.code} · ${account.displayName} · ${toneLabel[tone]}${account.unreadMessageCount > 0 ? ` · ${account.unreadMessageCount} nova(s)` : ""}`}
                            onClick={() => onOpenAccount(account.instanceId)}
                          >
                            <i aria-hidden="true" />
                            {account.code}
                            {account.unreadMessageCount > 0 && <em>{account.unreadMessageCount > 99 ? "99+" : account.unreadMessageCount}</em>}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  <div className="studio-section-tools">
                    <button type="button" className="studio-icon-btn" title="Adicionar conta neste painel" onClick={() => setDialog({ kind: "account", account: null, workspaceId: workspace?.id ?? null })}><Plus size={16} /></button>
                    {workspace && (
                      <div className="studio-menu-wrap">
                        <button type="button" className="studio-icon-btn studio-menu-trigger" aria-label="Opções do painel" aria-expanded={menu === menuKey} onClick={() => setMenu(menu === menuKey ? null : menuKey)}><MoreHorizontal size={16} /></button>
                        {menu === menuKey && (
                          <div className="studio-menu" role="menu">
                            <button type="button" role="menuitem" onClick={() => { setMenu(null); setDialog({ kind: "workspace", workspace }); }}><Pencil size={14} /> Renomear e personalizar</button>
                            <button type="button" role="menuitem" disabled={sectionIndex === 0} onClick={() => { setMenu(null); void moveWorkspace(workspace.id, -1); }}><ArrowUp size={14} /> Mover para cima</button>
                            <button type="button" role="menuitem" disabled={sectionIndex >= workspaces.length - 1} onClick={() => { setMenu(null); void moveWorkspace(workspace.id, 1); }}><ArrowDown size={14} /> Mover para baixo</button>
                            <hr />
                            <button type="button" role="menuitem" className="is-danger" onClick={() => { setMenu(null); setDialog({ kind: "delete-workspace", workspace }); }}><Trash2 size={14} /> Excluir painel</button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </header>
                {!collapsed && (
                  <div className={`studio-accounts is-${view}`}>
                    {visible.map((account, index) => {
                      const tone = accountTone(account);
                      const accent = account.accentColor ?? workspace?.color ?? null;
                      const cardMenu = `ac:${account.instanceId}`;
                      const phoneTail = account.phoneNumber ? account.phoneNumber.replace(/\D/g, "").slice(-4) : null;
                      const showDropBefore = dropTarget?.workspaceId === section.id && dropTarget.index === index && dragId !== account.instanceId;
                      if (view === "compact") {
                        return (
                          <button
                            key={account.instanceId}
                            type="button"
                            className={`studio-chip is-${tone}${dragId === account.instanceId ? " is-dragging" : ""}${showDropBefore ? " drop-before" : ""}`}
                            style={accent ? ({ "--acc-color": accent } as React.CSSProperties) : undefined}
                            title={`${account.code} · ${account.displayName} · ${toneLabel[tone]}${phoneTail && tone === "ready" ? ` · ••${phoneTail}` : ""}\nClique: abrir · Botão direito: editar · Arraste para mover`}
                            draggable
                            onDragStart={(event) => {
                              event.dataTransfer.setData("text/plain", account.instanceId);
                              event.dataTransfer.effectAllowed = "move";
                              setDragId(account.instanceId);
                            }}
                            onDragEnd={() => { setDragId(null); setDropTarget(null); }}
                            onDragOver={(event) => onDragOverCard(event, section.id, index)}
                            onDrop={(event) => { event.stopPropagation(); onDrop(event, section.id, index); }}
                            onClick={() => onOpenAccount(account.instanceId)}
                            onContextMenu={(event) => { event.preventDefault(); setDialog({ kind: "account", account, workspaceId: account.workspaceId ?? null }); }}
                          >
                            <i className="studio-chip-dot" aria-hidden="true" />
                            <b>{account.code}</b>
                            <span>{account.displayName}</span>
                            {account.unreadMessageCount > 0 && <em aria-label={`${account.unreadMessageCount} novas`}>{account.unreadMessageCount > 99 ? "99+" : account.unreadMessageCount}</em>}
                          </button>
                        );
                      }
                      return (
                        <div
                          key={account.instanceId}
                          className={`studio-account is-${tone}${dragId === account.instanceId ? " is-dragging" : ""}${showDropBefore ? " drop-before" : ""}`}
                          style={accent ? ({ "--acc-color": accent } as React.CSSProperties) : undefined}
                          draggable
                          onDragStart={(event) => {
                            event.dataTransfer.setData("text/plain", account.instanceId);
                            event.dataTransfer.effectAllowed = "move";
                            setDragId(account.instanceId);
                          }}
                          onDragEnd={() => { setDragId(null); setDropTarget(null); }}
                          onDragOver={(event) => onDragOverCard(event, section.id, index)}
                          onDrop={(event) => { event.stopPropagation(); onDrop(event, section.id, index); }}
                        >
                          <button type="button" className="studio-account-main" onClick={() => onOpenAccount(account.instanceId)} title="Abrir conta">
                            <span className="studio-drag" aria-hidden="true"><GripVertical size={14} /></span>
                            <span className="studio-tag">{account.code}</span>
                            <span className="studio-account-text">
                              <strong>{account.displayName}</strong>
                              <small>{(account.city && account.city !== account.displayName ? account.city : null) || (tone === "ready" ? account.accountName ?? "Conta conectada" : "Sem descrição")}</small>
                            </span>
                            {account.unreadMessageCount > 0 && <em className="studio-unread" aria-label={`${account.unreadMessageCount} novas`}>{account.unreadMessageCount > 99 ? "99+" : account.unreadMessageCount}</em>}
                          </button>
                          <div className="studio-account-foot">
                            <span className={`studio-pill is-${tone}`}><i />{toneLabel[tone]}{tone === "ready" && phoneTail ? ` · ••${phoneTail}` : ""}</span>
                            {view === "list" && (
                              <span className="studio-account-stats">{account.contactCount} contatos · {account.configuredGroupCount} grupos</span>
                            )}
                            {account.campaign && ["RUNNING", "PAUSED"].includes(account.campaign.status) && (
                              <span className="studio-progress" title={account.campaign.name}><i style={{ width: `${account.progressPercent}%` }} /></span>
                            )}
                            <div className="studio-account-actions">
                              <button type="button" className="studio-icon-btn" title="Conversas" disabled={tone !== "ready"} onClick={() => onConversations(account.instanceId)}><MessageSquareText size={15} /></button>
                              <div className="studio-menu-wrap">
                                <button type="button" className="studio-icon-btn studio-menu-trigger" aria-label="Opções da conta" aria-expanded={menu === cardMenu} onClick={() => setMenu(menu === cardMenu ? null : cardMenu)}><MoreHorizontal size={15} /></button>
                                {menu === cardMenu && (
                                  <div className="studio-menu" role="menu">
                                    <button type="button" role="menuitem" onClick={() => { setMenu(null); setDialog({ kind: "account", account, workspaceId: account.workspaceId ?? null }); }}><Pencil size={14} /> Editar nome, etiqueta e cor</button>
                                    {workspaces.length > 0 && <span className="studio-menu-label">Mover para</span>}
                                    {workspaces.filter((item) => item.id !== account.workspaceId).map((item) => (
                                      <button key={item.id} type="button" role="menuitem" onClick={() => { setMenu(null); void moveAccount(account.instanceId, item.id, Number.MAX_SAFE_INTEGER); }}>
                                        <span className="studio-dot" style={{ background: item.color ?? "var(--studio-accent)" }} /> {item.name}
                                      </button>
                                    ))}
                                    {account.workspaceId && (
                                      <button type="button" role="menuitem" onClick={() => { setMenu(null); void moveAccount(account.instanceId, NONE, Number.MAX_SAFE_INTEGER); }}><X size={14} /> Tirar do painel</button>
                                    )}
                                    <hr />
                                    <button type="button" role="menuitem" className="is-danger" onClick={() => { setMenu(null); setDialog({ kind: "delete-account", account }); }}><Trash2 size={14} /> Excluir conta</button>
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                    {visible.length === 0 && (
                      <div className="studio-drop-hint">
                        {dragId ? "Solte a conta aqui" : (
                          <button type="button" onClick={() => setDialog({ kind: "account", account: null, workspaceId: workspace?.id ?? null })}><Plus size={14} /> Adicionar conta</button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {dialog?.kind === "account" && (
        <AccountDialog
          account={dialog.account}
          initialWorkspaceId={dialog.workspaceId}
          workspaces={workspaces}
          onClose={() => setDialog(null)}
          onSubmit={async (values) => {
            const ok = await run(() =>
              dialog.account
                ? studioApi(`/v1/accounts/${dialog.account.instanceId}`, { method: "PUT", body: jsonBody(values) })
                : studioApi("/v1/accounts", { method: "POST", body: jsonBody(values) }),
            );
            if (ok) setDialog(null);
            return ok;
          }}
        />
      )}
      {dialog?.kind === "workspace" && (
        <WorkspaceDialog
          workspace={dialog.workspace}
          onClose={() => setDialog(null)}
          onSubmit={async (values) => {
            const ok = await run(() =>
              dialog.workspace
                ? studioApi(`/v1/workspaces/${dialog.workspace.id}`, { method: "PUT", body: jsonBody(values) })
                : studioApi("/v1/workspaces", { method: "POST", body: jsonBody(values) }),
            );
            if (ok) setDialog(null);
            return ok;
          }}
        />
      )}
      {dialog?.kind === "delete-workspace" && (
        <ConfirmDialog
          title={`Excluir o painel "${dialog.workspace.name}"?`}
          description="As contas deste painel não são apagadas: elas vão para “Sem painel”."
          confirmLabel="Excluir painel"
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const ok = await run(() => studioApi(`/v1/workspaces/${dialog.workspace.id}`, { method: "DELETE" }));
            if (ok) setDialog(null);
            return ok;
          }}
        />
      )}
      {dialog?.kind === "delete-account" && (
        <ConfirmDialog
          title={`Excluir a conta "${dialog.account.displayName}"?`}
          description="O WhatsApp é desconectado e as credenciais desta conta são apagadas. Conversas e contatos dela deixam de aparecer. Se houver histórico de envios, a conta é arquivada para preservar os relatórios."
          confirmLabel="Excluir conta"
          requireText={`EXCLUIR ${dialog.account.code}`}
          onClose={() => setDialog(null)}
          onConfirm={async (typed) => {
            const ok = await run(() => studioApi(`/v1/accounts/${dialog.account.instanceId}`, { method: "DELETE", body: jsonBody({ confirmation: typed }) }));
            if (ok) setDialog(null);
            return ok;
          }}
        />
      )}
    </section>
  );
}

export function StudioDialog({ title, eyebrow, onClose, children, width = 460 }: { title: string; eyebrow?: string; onClose: () => void; children: ReactNode; width?: number }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="studio-dialog-backdrop" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="studio-dialog" style={{ maxWidth: width }}>
        <header>
          <div>
            {eyebrow && <p>{eyebrow}</p>}
            <h2>{title}</h2>
          </div>
          <button type="button" className="studio-icon-btn" onClick={onClose} aria-label="Fechar"><X size={17} /></button>
        </header>
        {children}
      </section>
    </div>
  );
}

export function ColorPicker({ value, onChange, allowNone = true }: { value: string | null; onChange: (value: string | null) => void; allowNone?: boolean }) {
  return (
    <div className="studio-swatches" role="radiogroup" aria-label="Cor">
      {allowNone && (
        <button type="button" role="radio" aria-checked={value === null} className={`is-none${value === null ? " is-active" : ""}`} onClick={() => onChange(null)} title="Automática">A</button>
      )}
      {ACCENT_SWATCHES.map((swatch) => (
        <button key={swatch} type="button" role="radio" aria-checked={value === swatch} className={value === swatch ? "is-active" : ""} style={{ background: swatch }} onClick={() => onChange(swatch)} title={swatch} />
      ))}
      <label className="studio-swatch-custom" title="Cor personalizada">
        <input type="color" value={value ?? "#22c55e"} onChange={(event) => onChange(event.target.value)} />
      </label>
    </div>
  );
}

function AccountDialog({
  account,
  initialWorkspaceId,
  workspaces,
  onClose,
  onSubmit,
}: {
  account: StudioAccount | null;
  initialWorkspaceId: string | null;
  workspaces: StudioWorkspace[];
  onClose: () => void;
  onSubmit: (values: { name: string; subtitle: string; tag?: string; workspaceId: string | null; accentColor: string | null }) => Promise<boolean>;
}) {
  const [name, setName] = useState(account?.displayName ?? "");
  const [subtitle, setSubtitle] = useState(account?.city && account.city !== account.displayName ? account.city : "");
  const [tag, setTag] = useState(account?.code ?? "");
  const [workspaceId, setWorkspaceId] = useState<string | null>(account ? account.workspaceId ?? null : initialWorkspaceId);
  const [accentColor, setAccentColor] = useState<string | null>(account?.accentColor ?? null);
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => nameRef.current?.focus(), []);
  const isAdmin = account?.code === "ADM";
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    const ok = await onSubmit({
      name: name.trim(),
      subtitle: subtitle.trim(),
      ...(tag.trim() && !isAdmin ? { tag: tag.trim().toUpperCase() } : {}),
      workspaceId,
      accentColor,
    });
    if (!ok) setSaving(false);
  };
  return (
    <StudioDialog title={account ? "Editar conta" : "Nova conta de WhatsApp"} eyebrow={account ? account.code : "CONTA"} onClose={onClose}>
      <form className="studio-form" onSubmit={submit}>
        <label>
          <span>Nome da conta</span>
          <input ref={nameRef} value={name} onChange={(event) => setName(event.target.value)} maxLength={140} placeholder="Ex.: Vendas Loja Centro" required />
        </label>
        <div className="studio-form-row">
          <label>
            <span>Descrição <small>(opcional)</small></span>
            <input value={subtitle} onChange={(event) => setSubtitle(event.target.value)} maxLength={100} placeholder="Ex.: Atendente Ana · Caxias" />
          </label>
          <label className="is-narrow">
            <span>Etiqueta</span>
            <input value={tag} onChange={(event) => setTag(event.target.value.toUpperCase().replace(/\s+/g, ""))} maxLength={12} placeholder="Auto" disabled={isAdmin} />
          </label>
        </div>
        <label>
          <span>Painel</span>
          <select value={workspaceId ?? ""} onChange={(event) => setWorkspaceId(event.target.value || null)}>
            <option value="">Sem painel</option>
            {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
          </select>
        </label>
        <div className="studio-field">
          <span>Cor do cartão</span>
          <ColorPicker value={accentColor} onChange={setAccentColor} />
        </div>
        {!account && <p className="studio-hint">Depois de criar, clique na conta para conectar o WhatsApp pelo QR Code.</p>}
        <footer>
          <button type="button" className="studio-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="studio-btn is-primary" disabled={!name.trim() || saving}>{saving ? "Salvando…" : account ? "Salvar" : "Criar conta"}</button>
        </footer>
      </form>
    </StudioDialog>
  );
}

function WorkspaceDialog({
  workspace,
  onClose,
  onSubmit,
}: {
  workspace: StudioWorkspace | null;
  onClose: () => void;
  onSubmit: (values: { name: string; color: string | null; icon: string | null }) => Promise<boolean>;
}) {
  const [name, setName] = useState(workspace?.name ?? "");
  const [color, setColor] = useState<string | null>(workspace?.color ?? ACCENT_SWATCHES[4]);
  const [icon, setIcon] = useState<string | null>(workspace?.icon ?? "store");
  const [saving, setSaving] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => nameRef.current?.focus(), []);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    const ok = await onSubmit({ name: name.trim(), color, icon });
    if (!ok) setSaving(false);
  };
  return (
    <StudioDialog title={workspace ? "Personalizar painel" : "Novo painel"} eyebrow="PAINEL" onClose={onClose}>
      <form className="studio-form" onSubmit={submit}>
        <label>
          <span>Nome do painel</span>
          <input ref={nameRef} value={name} onChange={(event) => setName(event.target.value)} maxLength={80} placeholder="Ex.: Vendas, Suporte, Filial Norte" required />
        </label>
        <div className="studio-field">
          <span>Ícone</span>
          <div className="studio-icon-grid" role="radiogroup" aria-label="Ícone do painel">
            {(Object.keys(WORKSPACE_ICONS) as WorkspaceIconKey[]).map((key) => {
              const entry = WORKSPACE_ICONS[key];
              return (
                <button key={key} type="button" role="radio" aria-checked={icon === key} className={icon === key ? "is-active" : ""} onClick={() => setIcon(key)} title={entry.label}>
                  <entry.Icon size={17} />
                </button>
              );
            })}
          </div>
        </div>
        <div className="studio-field">
          <span>Cor</span>
          <ColorPicker value={color} onChange={setColor} allowNone={false} />
        </div>
        <div className="studio-ws-preview" style={{ "--ws-color": color ?? "var(--studio-accent)" } as React.CSSProperties}>
          <span className="studio-section-icon"><WorkspaceGlyph icon={icon} /></span>
          <strong>{name.trim() || "Nome do painel"}</strong>
        </div>
        <footer>
          <button type="button" className="studio-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="studio-btn is-primary" disabled={!name.trim() || saving}>{saving ? "Salvando…" : workspace ? "Salvar" : "Criar painel"}</button>
        </footer>
      </form>
    </StudioDialog>
  );
}

export function ConfirmDialog({
  title,
  description,
  confirmLabel,
  requireText,
  onClose,
  onConfirm,
}: {
  title: string;
  description: string;
  confirmLabel: string;
  requireText?: string;
  onClose: () => void;
  onConfirm: (typed: string) => Promise<boolean>;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const allowed = !requireText || typed.trim().toUpperCase() === requireText.toUpperCase();
  return (
    <StudioDialog title={title} eyebrow="CONFIRMAR" onClose={onClose} width={440}>
      <form
        className="studio-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (!allowed || busy) return;
          setBusy(true);
          const ok = await onConfirm(typed.trim());
          if (!ok) setBusy(false);
        }}
      >
        <p className="studio-hint">{description}</p>
        {requireText && (
          <label>
            <span>Digite <b>{requireText}</b> para confirmar</span>
            <input value={typed} onChange={(event) => setTyped(event.target.value)} autoFocus />
          </label>
        )}
        <footer>
          <button type="button" className="studio-btn" onClick={onClose}>Cancelar</button>
          <button type="submit" className="studio-btn is-danger" disabled={!allowed || busy}>{busy ? "Aguarde…" : confirmLabel}</button>
        </footer>
      </form>
    </StudioDialog>
  );
}

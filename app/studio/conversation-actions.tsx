"use client";

import { Bot, FileText, Kanban, Pause, Send, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";
import { jsonBody, studioApi } from "./api";
import type { StudioModules } from "./modules-page";

/** Event the Home screen listens to, to open a module screen from anywhere. */
export type StudioGoDetail =
  | { view: "ai" | "attendance" }
  | { view: "crm"; crmCardId?: string }
  | { view: "orders"; prefill: { instanceId?: string; conversationId?: string; customerName?: string; customerPhone?: string } };
export const STUDIO_GO_EVENT = "nexo:studio-go";
export function studioGo(detail: StudioGoDetail): void {
  window.dispatchEvent(new CustomEvent<StudioGoDetail>(STUDIO_GO_EVENT, { detail }));
}

let modulesCache: { at: number; value: StudioModules } | null = null;

type BotStatus = { accountMode: string; state: "OFF" | "ACTIVE" | "HUMAN" | "PAUSED"; resumesAt: string | null };
const timeLabel = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });
const modeLabel: Record<string, string> = { MENU: "Menu", MENU_AI: "Menu + IA", AI: "IA" };

/** Shows whether the automatic attendance is answering this conversation, with pause / resume. */
function ConversationBotStatus({ conversationId }: { conversationId: string }) {
  const [status, setStatus] = useState<BotStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    const load = () => void studioApi<BotStatus>(`/v1/studio/attendance/conversation/${conversationId}`)
      .then((value) => { if (!cancelled) setStatus(value); })
      .catch(() => undefined);
    const first = window.setTimeout(load, 0);
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") load(); }, 10_000);
    return () => { cancelled = true; window.clearTimeout(first); window.clearInterval(timer); };
  }, [conversationId]);
  if (!status || status.state === "OFF") return null;
  const act = async (action: "pause" | "resume") => {
    setBusy(true);
    setError("");
    try {
      setStatus(await studioApi<BotStatus>(`/v1/studio/attendance/conversation/${conversationId}/${action}`, { method: "POST" }));
      if (action === "resume") window.dispatchEvent(new CustomEvent("nexo:inbox-refresh"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falhou.");
    } finally {
      setBusy(false);
    }
  };
  const label = modeLabel[status.accountMode] ?? "Robô";
  if (status.state === "ACTIVE") {
    return (
      <button type="button" className="studio-bot-chip is-active" disabled={busy} onClick={() => void act("pause")} title="O robô está respondendo esta conversa. Clique para pausar só aqui.">
        <Bot size={14} /> {label} ativa <span>· pausar</span>
      </button>
    );
  }
  return (
    <button
      type="button"
      className="studio-bot-chip is-paused"
      disabled={busy}
      onClick={() => void act("resume")}
      title={status.state === "HUMAN"
        ? `Você respondeu nesta conversa, então o robô ficou em silêncio${status.resumesAt ? ` até ${timeLabel.format(new Date(status.resumesAt))}` : ""}. Clique para reativar e responder a última mensagem agora.`
        : "Robô pausado nesta conversa. Clique para reativar e responder a última mensagem agora."}
    >
      <Pause size={13} /> {label} pausada{status.state === "HUMAN" && status.resumesAt ? ` até ${timeLabel.format(new Date(status.resumesAt))}` : ""} <span>· {busy ? "reativando…" : "reativar"}</span>
      {error && <em>{error}</em>}
    </button>
  );
}

/** CRM / quote / AI buttons in the header of an open private conversation. */
export function ConversationStudioActions({
  conversationId,
  instanceId,
  customerName,
  customerPhone,
}: {
  conversationId: string;
  instanceId: string;
  customerName: string;
  customerPhone: string | null;
}) {
  const [modules, setModules] = useState<StudioModules | null>(modulesCache?.value ?? null);
  const [busy, setBusy] = useState<"crm" | "ai" | null>(null);
  const [suggestion, setSuggestion] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  useEffect(() => {
    if (modulesCache && Date.now() - modulesCache.at < 30_000) return;
    let cancelled = false;
    void studioApi<StudioModules>("/v1/studio/modules").then((value) => {
      modulesCache = { at: Date.now(), value };
      if (!cancelled) setModules(value);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  // A different conversation clears the previous suggestion.
  const [forConversation, setForConversation] = useState(conversationId);
  if (forConversation !== conversationId) {
    setForConversation(conversationId);
    setSuggestion(null);
    setError("");
    setSent(false);
  }
  if (!modules || conversationId.startsWith("new-")) return null;

  const openCrm = async () => {
    setBusy("crm");
    try {
      const card = await studioApi<{ id: string }>("/v1/studio/crm/cards/from-conversation", { method: "POST", body: jsonBody({ conversationId }) });
      studioGo({ view: "crm", crmCardId: card.id });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao abrir o CRM.");
    } finally {
      setBusy(null);
    }
  };
  const suggest = async () => {
    setBusy("ai");
    setError("");
    setSent(false);
    try {
      const result = await studioApi<{ text: string }>("/v1/studio/ai/suggest", { method: "POST", body: jsonBody({ conversationId }) });
      setSuggestion(result.text);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "A IA não respondeu.");
    } finally {
      setBusy(null);
    }
  };
  const sendSuggestion = async () => {
    if (!suggestion?.trim()) return;
    setBusy("ai");
    try {
      await studioApi(`/v1/inbox/conversations/${conversationId}/reply?instanceId=${encodeURIComponent(instanceId)}`, { method: "POST", body: jsonBody({ text: suggestion.trim() }) });
      setSuggestion(null);
      setSent(true);
      window.dispatchEvent(new CustomEvent("nexo:inbox-refresh", { detail: { instanceId } }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao enviar.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="studio-conv-actions">
      {modules.attendance && <ConversationBotStatus conversationId={conversationId} />}
      {modules.ai && (
        <button type="button" className="icon-action" onClick={() => void suggest()} disabled={busy !== null} title="Sugerir resposta com IA" aria-label="Sugerir resposta com IA">
          <Sparkles size={16} className={busy === "ai" ? "spin" : ""} />
        </button>
      )}
      {modules.crm && (
        <button type="button" className="icon-action" onClick={() => void openCrm()} disabled={busy !== null} title="Ficha do cliente no CRM" aria-label="Ficha do cliente no CRM">
          <Kanban size={16} />
        </button>
      )}
      {modules.catalog && (
        <button type="button" className="icon-action" onClick={() => studioGo({ view: "orders", prefill: { instanceId, conversationId, customerName, ...(customerPhone ? { customerPhone } : {}) } })} title="Criar orçamento para este cliente" aria-label="Criar orçamento">
          <FileText size={16} />
        </button>
      )}
      {(suggestion !== null || error || sent) && (
        <div className="studio-suggestion" role="dialog" aria-label="Sugestão da IA">
          <header>
            <Sparkles size={14} /> {error ? "Atenção" : sent ? "Enviado" : "Sugestão da IA"}
            <button type="button" aria-label="Fechar" onClick={() => { setSuggestion(null); setError(""); setSent(false); }}><X size={14} /></button>
          </header>
          {error && <p className="studio-hint" style={{ color: "var(--danger-text)" }}>{error}</p>}
          {sent && !error && <p className="studio-hint" style={{ color: "var(--success-text)" }}>✓ Resposta enviada ao cliente.</p>}
          {suggestion !== null && (
            <>
              <textarea value={suggestion} onChange={(event) => setSuggestion(event.target.value)} rows={5} />
              <footer>
                <button type="button" className="studio-btn" onClick={() => void suggest()} disabled={busy !== null}>Outra</button>
                <button type="button" className="studio-btn" onClick={() => void navigator.clipboard.writeText(suggestion)}>Copiar</button>
                <button type="button" className="studio-btn is-primary" onClick={() => void sendSuggestion()} disabled={busy !== null || !suggestion.trim()}><Send size={14} /> Enviar</button>
              </footer>
            </>
          )}
        </div>
      )}
    </div>
  );
}

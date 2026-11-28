"use client";

import { Download, Save, Send, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { jsonBody, studioApi } from "./api";

type AiConfig = {
  baseUrl: string;
  model: string;
  temperature: number;
  businessName: string;
  knowledge: string;
  tone: string;
  maxReplyChars: number;
  includeCatalog: boolean;
};
type AiStatus = {
  reachable: boolean;
  noGpu?: boolean;
  model: string;
  modelInstalled: boolean;
  installedModels: string[];
  pulling: { status: string; completed: number; total: number } | null;
  error: string | null;
};
type AiState = { config: AiConfig; status: AiStatus; suggested: Array<{ id: string; label: string; size: string; note: string }> };

const KNOWLEDGE_TEMPLATE = `Sobre a empresa: (o que vendemos/fazemos, há quanto tempo)
Endereço e retirada:
Horário:
Formas de pagamento: Pix, cartão (até 3x sem juros), dinheiro
Entrega: (cidades atendidas, prazo, valor do frete)
Trocas e garantia:
Perguntas frequentes:
-
`;

export function AiPage() {
  const [state, setState] = useState<AiState | null>(null);
  const [draft, setDraft] = useState<AiConfig | null>(null);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [question, setQuestion] = useState("");
  const [chat, setChat] = useState<Array<{ from: "me" | "ai"; text: string; ms?: number }>>([]);
  const [asking, setAsking] = useState(false);
  const chatRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async (resetDraft: boolean) => {
    try {
      const data = await studioApi<AiState>("/v1/studio/ai");
      setState(data);
      if (resetDraft) {
        setDraft(data.config);
        setSaved(JSON.stringify(data.config));
      }
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao carregar.");
    }
  }, []);
  useEffect(() => { void load(true); }, [load]);
  useEffect(() => {
    // Poll faster while a model is downloading.
    const timer = window.setInterval(() => void load(false), state?.status.pulling ? 1_500 : 10_000);
    return () => window.clearInterval(timer);
  }, [load, state?.status.pulling]);
  useEffect(() => { chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight, behavior: "smooth" }); }, [chat]);

  const dirty = draft ? JSON.stringify(draft) !== saved : false;
  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const config = await studioApi<AiConfig>("/v1/studio/ai", { method: "PUT", body: jsonBody(draft) });
      setDraft(config);
      setSaved(JSON.stringify(config));
      void load(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao salvar.");
    } finally {
      setSaving(false);
    }
  };
  const pull = async (model: string) => {
    try {
      if (draft && model !== draft.model) {
        const config = await studioApi<AiConfig>("/v1/studio/ai", { method: "PUT", body: jsonBody({ model }) });
        setDraft((current) => (current ? { ...current, model: config.model } : current));
        setSaved((current) => { try { return JSON.stringify({ ...JSON.parse(current), model: config.model }); } catch { return current; } });
      }
      await studioApi("/v1/studio/ai/pull", { method: "POST", body: jsonBody({ model }) });
      void load(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao iniciar o download.");
    }
  };
  const [retrying, setRetrying] = useState(false);
  const retryGpu = async () => {
    setRetrying(true);
    try {
      const result = await studioApi<{ processor: string }>("/v1/studio/ai/retry-gpu", { method: "POST" });
      if (result.processor !== "GPU") setError("A placa de vídeo ainda não foi detectada. Reinicie o serviço de IA no Docker Desktop e tente de novo.");
      void load(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao tentar de novo.");
    } finally {
      setRetrying(false);
    }
  };
  const ask = async (event: FormEvent) => {
    event.preventDefault();
    const text = question.trim();
    if (!text || asking) return;
    setQuestion("");
    setChat((current) => [...current, { from: "me", text }]);
    setAsking(true);
    try {
      if (dirty) await save();
      const answer = await studioApi<{ answer: string; ms: number }>("/v1/studio/ai/test", { method: "POST", body: jsonBody({ question: text }) });
      setChat((current) => [...current, { from: "ai", text: answer.answer, ms: answer.ms }]);
    } catch (cause) {
      setChat((current) => [...current, { from: "ai", text: `⚠ ${cause instanceof Error ? cause.message : "Falha."}` }]);
    } finally {
      setAsking(false);
    }
  };

  if (!state || !draft) return <section><p className="studio-muted">{error || "Carregando…"}</p></section>;
  const status = state.status;
  const pulling = status.pulling;
  const percent = pulling && pulling.total > 0 ? Math.round((pulling.completed / pulling.total) * 100) : null;
  return (
    <section>
      <div className="studio-page-head">
        <div>
          <h2>Assistente de IA</h2>
          <p>IA open-source rodando neste computador (Ollama). As conversas não saem da sua máquina.</p>
        </div>
        <button type="button" className="studio-btn is-primary" onClick={() => void save()} disabled={!dirty || saving}><Save size={15} /> {saving ? "Salvando…" : dirty ? "Salvar" : "Salvo"}</button>
      </div>
      {error && <div className="studio-alert" role="alert" style={{ marginBottom: 14 }}><span>{error}</span><button type="button" onClick={() => setError("")}><X size={14} /></button></div>}
      <div className="studio-split">
        <div className="studio-stack">
          <article className="studio-card studio-card-pad">
            <h3 className="studio-card-title">Motor de IA</h3>
            <div className="studio-ai-status">
              <span className={`studio-pill ${status.reachable ? "is-ready" : "is-down"}`}><i />{status.reachable ? "Serviço de IA ligado" : "Serviço de IA desligado"}</span>
              {status.reachable && <span className={`studio-pill ${status.modelInstalled ? "is-ready" : "is-connecting"}`}><i />{status.modelInstalled ? `${status.model} instalado` : `${status.model} não baixado`}</span>}
            </div>
            {!status.reachable && (
              <p className="studio-hint">O serviço Ollama não respondeu em <code>{draft.baseUrl}</code>. Ele sobe junto com o Nexo Studio (<code>start-studio.bat</code>); aguarde um minuto e recarregue.</p>
            )}
            {status.noGpu && (
              <div className="studio-alert" role="alert" style={{ display: "grid", gap: 8, marginBottom: 12 }}>
                <span><b>A IA iniciou sem a placa de vídeo</b> e foi pausada para não travar o computador. Isso acontece às vezes quando o Docker reinicia.</span>
                <span>Reinicie o serviço de IA (no Docker Desktop: <code>nexo-studio-ollama</code> › Restart) e depois clique abaixo.</span>
                <button type="button" className="studio-btn" style={{ justifySelf: "start" }} disabled={retrying} onClick={() => void retryGpu()}>{retrying ? "Carregando na placa de vídeo… (pode levar alguns minutos)" : "Tentar de novo"}</button>
              </div>
            )}
            {status.reachable && !status.modelInstalled && !pulling && (
              <p className="studio-hint">O modelo é baixado automaticamente (≈5 GB, só na primeira vez). O download começa em instantes.</p>
            )}
            {pulling && (
              <div className="studio-download">
                <div><span>{pulling.status}</span><b>{percent !== null ? `${percent}%` : ""}</b></div>
                <div className="studio-progress is-big"><i style={{ width: `${percent ?? 5}%` }} /></div>
              </div>
            )}
            <div className="studio-model-list">
              {state.suggested.map((model) => {
                const installed = status.installedModels.includes(model.id);
                const active = draft.model === model.id;
                return (
                  <div key={model.id} className={`studio-model${active ? " is-active" : ""}`}>
                    <label className="studio-check">
                      <input type="radio" name="ai-model" checked={active} onChange={() => setDraft({ ...draft, model: model.id })} />
                      <span><b>{model.label}</b> <em className="studio-muted">· {model.size}</em><small>{model.note}</small></span>
                    </label>
                    {installed ? <span className="studio-pill is-ready"><i />Baixado</span> : (
                      <button type="button" className="studio-btn" disabled={!status.reachable || Boolean(pulling)} onClick={() => void pull(model.id)}><Download size={14} /> Baixar</button>
                    )}
                  </div>
                );
              })}
            </div>
          </article>

          <article className="studio-card studio-card-pad studio-form" style={{ padding: 18 }}>
            <h3 className="studio-card-title">O que a IA sabe sobre a sua empresa</h3>
            <label><span>Nome da empresa</span><input value={draft.businessName} onChange={(event) => setDraft({ ...draft, businessName: event.target.value })} maxLength={120} /></label>
            <label>
              <span>Informações (a IA só responde com base nisso)</span>
              <textarea value={draft.knowledge} onChange={(event) => setDraft({ ...draft, knowledge: event.target.value })} rows={12} maxLength={20000} placeholder={KNOWLEDGE_TEMPLATE} />
            </label>
            {!draft.knowledge && <button type="button" className="studio-btn" style={{ justifySelf: "start" }} onClick={() => setDraft({ ...draft, knowledge: KNOWLEDGE_TEMPLATE })}>Usar modelo de preenchimento</button>}
            <label className="studio-check"><input type="checkbox" checked={draft.includeCatalog} onChange={(event) => setDraft({ ...draft, includeCatalog: event.target.checked })} /> <span>Incluir o catálogo de produtos e preços</span></label>
            <label><span>Jeito de falar</span><input value={draft.tone} onChange={(event) => setDraft({ ...draft, tone: event.target.value })} maxLength={300} /></label>
            <div className="studio-form-row">
              <label><span>Tamanho máximo da resposta</span>
                <select value={draft.maxReplyChars} onChange={(event) => setDraft({ ...draft, maxReplyChars: Number(event.target.value) })}>
                  <option value={300}>Curta (~300 letras)</option>
                  <option value={600}>Média (~600 letras)</option>
                  <option value={1000}>Longa (~1000 letras)</option>
                </select>
              </label>
              <label className="is-narrow"><span>Criatividade</span>
                <select value={draft.temperature} onChange={(event) => setDraft({ ...draft, temperature: Number(event.target.value) })}>
                  <option value={0.2}>Baixa</option>
                  <option value={0.4}>Normal</option>
                  <option value={0.8}>Alta</option>
                </select>
              </label>
            </div>
          </article>
        </div>

        <aside className="studio-card studio-phone">
          <header><Sparkles size={16} /> Testar a IA</header>
          <div className="studio-phone-chat" ref={chatRef}>
            {chat.length === 0 && <p className="studio-muted" style={{ textAlign: "center", padding: 20 }}>Pergunte como se fosse um cliente: “Vocês entregam em Caxias?”, “Quanto custa…?”</p>}
            {chat.map((line, index) => (
              <div key={index} className={line.from === "me" ? "is-in" : "is-out"}>
                <p>{line.text}</p>
                {line.ms !== undefined && <time>{(line.ms / 1000).toFixed(1)} s</time>}
              </div>
            ))}
            {asking && <div className="is-out"><p className="studio-typing"><i /><i /><i /></p></div>}
          </div>
          <form className="studio-phone-input" onSubmit={ask}>
            <input value={question} onChange={(event) => setQuestion(event.target.value)} placeholder={status.modelInstalled ? "Escreva uma pergunta…" : "Baixe um modelo para testar"} disabled={!status.modelInstalled} />
            <button type="submit" className="studio-icon-btn" aria-label="Perguntar" disabled={!question.trim() || asking || !status.modelInstalled}><Send size={16} /></button>
          </form>
        </aside>
      </div>
    </section>
  );
}

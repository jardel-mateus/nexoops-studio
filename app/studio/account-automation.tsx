"use client";

import { Bot, ListOrdered, PowerOff, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { jsonBody, studioApi } from "./api";
import type { StudioModules } from "./modules-page";

export type AccountMode = "OFF" | "MENU" | "MENU_AI" | "AI";

const MODES: ReadonlyArray<{ key: AccountMode; label: string; hint: string; icon: ReactNode }> = [
  { key: "OFF", label: "Desligado", hint: "Só pessoas respondem.", icon: <PowerOff size={16} /> },
  { key: "MENU", label: "Menu", hint: "Boas-vindas, horário e menu numerado (1, 2, 3…).", icon: <ListOrdered size={16} /> },
  { key: "MENU_AI", label: "Menu + IA", hint: "Menu automático; a IA responde perguntas livres.", icon: <Bot size={16} /> },
  { key: "AI", label: "Só IA", hint: "A IA conversa por você com base nas informações da empresa.", icon: <Sparkles size={16} /> },
];

/** One-click automatic attendance for a single WhatsApp account. */
export function AccountAutomationPicker({
  instanceId,
  onModulesChange,
  onOpenAi,
  onOpenAttendance,
}: {
  instanceId: string;
  onModulesChange?: (modules: StudioModules) => void;
  onOpenAi?: () => void;
  onOpenAttendance?: () => void;
}) {
  const [mode, setMode] = useState<AccountMode | null>(null);
  const [knowledgeFilled, setKnowledgeFilled] = useState(true);
  const [onlyUnsaved, setOnlyUnsaved] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    void studioApi<{ mode: AccountMode; knowledgeFilled: boolean; onlyUnsavedContacts?: boolean }>(`/v1/studio/attendance/account/${instanceId}`)
      .then((data) => {
        if (cancelled) return;
        setMode(data.mode);
        setKnowledgeFilled(data.knowledgeFilled);
        setOnlyUnsaved(data.onlyUnsavedContacts !== false);
      })
      .catch((cause: unknown) => { if (!cancelled) setError(cause instanceof Error ? cause.message : "Indisponível."); });
    return () => { cancelled = true; };
  }, [instanceId]);
  const choose = async (next: AccountMode) => {
    if (next === mode || saving) return;
    setSaving(true);
    setError("");
    try {
      const result = await studioApi<{ mode: AccountMode; modules: StudioModules }>(`/v1/studio/attendance/account/${instanceId}`, { method: "PUT", body: jsonBody({ mode: next }) });
      setMode(result.mode);
      onModulesChange?.(result.modules);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível salvar.");
    } finally {
      setSaving(false);
    }
  };
  const usesAi = mode === "AI" || mode === "MENU_AI";
  return (
    <section className="studio-automation">
      <header>
        <strong>Atendimento automático</strong>
        {mode && mode !== "OFF" && <span className="studio-pill is-ready"><i />Ligado</span>}
      </header>
      <div className="studio-automation-options" role="radiogroup" aria-label="Atendimento automático">
        {MODES.map((item) => (
          <button
            key={item.key}
            type="button"
            role="radio"
            aria-checked={mode === item.key}
            className={mode === item.key ? "is-active" : ""}
            disabled={mode === null || saving}
            onClick={() => void choose(item.key)}
            title={item.hint}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </div>
      <p className="studio-hint">{MODES.find((item) => item.key === mode)?.hint ?? "Carregando…"}{mode && mode !== "OFF" ? " Quando alguém da equipe responde, o robô para naquela conversa por algumas horas." : ""}</p>
      {mode && mode !== "OFF" && (
        <label className="studio-check">
          <input
            type="checkbox"
            checked={onlyUnsaved}
            disabled={saving}
            onChange={async (event) => {
              const next = event.target.checked;
              setOnlyUnsaved(next);
              try {
                await studioApi("/v1/studio/attendance/options", { method: "PUT", body: jsonBody({ onlyUnsavedContacts: next }) });
              } catch (cause) {
                setOnlyUnsaved(!next);
                setError(cause instanceof Error ? cause.message : "Não foi possível salvar.");
              }
            }}
          />
          <span><b>Não responder contatos salvos na minha agenda</b><small>Família e amigos salvos no celular não recebem mensagens automáticas — só números novos (clientes).</small></span>
        </label>
      )}
      {mode === "MENU_AI" && <p className="studio-hint">No modo Menu + IA o primeiro contato recebe o menu; a IA responde as perguntas depois. Para a IA conversar direto, use <b>Só IA</b>.</p>}
      {usesAi && !knowledgeFilled && (
        <p className="studio-hint studio-automation-warn">
          ⚠ A IA ainda não sabe nada sobre a sua empresa e vai responder “vou confirmar com a equipe”.{" "}
          {onOpenAi && <button type="button" className="studio-link" onClick={onOpenAi}>Preencher agora</button>}
        </p>
      )}
      {mode && mode !== "OFF" && onOpenAttendance && (
        <button type="button" className="studio-link" onClick={onOpenAttendance}>Ajustar horário, textos e menu</button>
      )}
      {error && <p className="studio-hint" style={{ color: "var(--danger-text)" }}>{error}</p>}
    </section>
  );
}

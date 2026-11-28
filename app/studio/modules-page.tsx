"use client";

import { BarChart3, Bot, Kanban, Package, Sparkles } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";
import { jsonBody, studioApi } from "./api";

export type StudioModules = { crm: boolean; catalog: boolean; productivity: boolean; attendance: boolean; ai: boolean };
export const DEFAULT_MODULES: StudioModules = { crm: false, catalog: false, productivity: false, attendance: false, ai: false };

const MODULES: ReadonlyArray<{ key: keyof StudioModules; title: string; description: string; icon: ReactNode; color: string }> = [
  { key: "attendance", title: "Atendimento 24h", description: "Boas-vindas, horário comercial, mensagem de ausência, menu automático (1, 2, 3…) e transferência para um atendente.", icon: <Bot size={20} />, color: "#0ea5e9" },
  { key: "ai", title: "Assistente de IA", description: "IA open-source rodando no seu computador (Ollama), treinada com as informações da sua empresa. Responde clientes e sugere respostas.", icon: <Sparkles size={20} />, color: "#8b5cf6" },
  { key: "crm", title: "CRM e histórico", description: "Funil em colunas, ficha do cliente com etiquetas, valor, notas e todo o histórico de conversas e pedidos.", icon: <Kanban size={20} />, color: "#f59e0b" },
  { key: "catalog", title: "Catálogo, orçamentos e pedidos", description: "Cadastre produtos com foto e preço, monte orçamentos, envie pelo WhatsApp e acompanhe até a entrega.", icon: <Package size={20} />, color: "#22c55e" },
  { key: "productivity", title: "Produtividade", description: "Tempo médio de resposta, atendimentos por dia, conversas esperando resposta, orçamentos e vendas.", icon: <BarChart3 size={20} />, color: "#ec4899" },
];

export function ModulesPage({ modules, onChange, compact = false }: { modules: StudioModules; onChange: (modules: StudioModules) => void; compact?: boolean }) {
  const [saving, setSaving] = useState<keyof StudioModules | null>(null);
  const [error, setError] = useState("");
  const toggle = async (key: keyof StudioModules) => {
    setSaving(key);
    setError("");
    try {
      onChange(await studioApi<StudioModules>("/v1/studio/modules", { method: "PUT", body: jsonBody({ [key]: !modules[key] }) }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível salvar.");
    } finally {
      setSaving(null);
    }
  };
  return (
    <section>
      {compact ? (
        <p className="studio-hint" style={{ marginBottom: 12 }}>Desligar um módulo esconde o menu dele e não apaga nenhum dado. Pode ligar de novo quando quiser.</p>
      ) : (
        <div className="studio-page-head">
          <div>
            <h2>Módulos</h2>
            <p>Ligue só o que faz sentido para o seu negócio. Desligar um módulo esconde o menu dele e não apaga nenhum dado.</p>
          </div>
        </div>
      )}
      {error && <div className="studio-alert" role="alert" style={{ marginBottom: 14 }}><span>{error}</span></div>}
      <div className={`studio-module-grid${compact ? " is-compact" : ""}`}>
        {MODULES.map((module) => (
          <article key={module.key} className={`studio-card studio-module${modules[module.key] ? " is-on" : ""}`} style={{ "--kpi-color": module.color } as React.CSSProperties}>
            <span className="studio-kpi-icon">{module.icon}</span>
            <div>
              <h3>{module.title}</h3>
              <p>{module.description}</p>
            </div>
            <label className="studio-switch">
              <input type="checkbox" checked={modules[module.key]} disabled={saving === module.key} onChange={() => void toggle(module.key)} />
              <span aria-hidden="true" />
              <b>{modules[module.key] ? "Ligado" : "Desligado"}</b>
            </label>
          </article>
        ))}
      </div>
    </section>
  );
}

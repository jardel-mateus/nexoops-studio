"use client";

import { Bot, Plus, Save, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { jsonBody, studioApi } from "./api";

type MenuOption = { key: string; label: string; reply: string; handoff: boolean };
export type AttendanceConfig = {
  enabled: boolean;
  instanceIds: string[];
  accountModes: Record<string, "MENU" | "MENU_AI" | "AI">;
  onlyUnsavedContacts: boolean;
  timezone: string;
  businessHours: Array<{ day: number; enabled: boolean; open: string; close: string }>;
  greeting: { enabled: boolean; text: string; cooldownHours: number };
  away: { enabled: boolean; text: string };
  menu: { enabled: boolean; intro: string; options: MenuOption[]; invalidText: string };
  handoff: { keywords: string[]; text: string; quietHours: number };
  ai: { enabled: boolean; when: "ALWAYS" | "OUTSIDE_HOURS" };
};
export type AttendanceAccount = { instanceId: string; code: string; displayName: string; ready: boolean };

const DAYS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

export function AttendancePage({ accounts, aiModuleOn, onOpenModules }: { accounts: AttendanceAccount[]; aiModuleOn: boolean; onOpenModules: () => void }) {
  const [config, setConfig] = useState<AttendanceConfig | null>(null);
  const [saved, setSaved] = useState<string>("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [keywordInput, setKeywordInput] = useState("");
  useEffect(() => {
    void studioApi<AttendanceConfig>("/v1/studio/attendance")
      .then((data) => { setConfig(data); setSaved(JSON.stringify(data)); })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Falha ao carregar."));
  }, []);
  const dirty = config ? JSON.stringify(config) !== saved : false;
  const update = (patch: Partial<AttendanceConfig>) => setConfig((current) => (current ? { ...current, ...patch } : current));
  const save = async () => {
    if (!config) return;
    setSaving(true);
    setError("");
    try {
      const data = await studioApi<AttendanceConfig>("/v1/studio/attendance", { method: "PUT", body: jsonBody(config) });
      setConfig(data);
      setSaved(JSON.stringify(data));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao salvar.");
    } finally {
      setSaving(false);
    }
  };
  const preview = useMemo(() => {
    if (!config) return [];
    const lines: Array<{ from: "client" | "bot"; text: string }> = [{ from: "client", text: "Oi, boa tarde!" }];
    const name = (text: string) => text.replaceAll("{nome}", "Maria").replaceAll("{catalogo}", "• Produto A — R$ 10,00\n• Produto B — R$ 25,00");
    if (config.greeting.enabled) lines.push({ from: "bot", text: name(config.greeting.text) });
    if (config.away.enabled) lines.push({ from: "bot", text: `${name(config.away.text)}\n\n(só fora do horário)` });
    if (config.menu.enabled && config.menu.options.length) {
      lines.push({ from: "bot", text: [config.menu.intro, ...config.menu.options.map((option) => `*${option.key}* — ${option.label}`)].join("\n") });
      const first = config.menu.options[0];
      if (first) {
        lines.push({ from: "client", text: first.key });
        if (first.reply.trim()) lines.push({ from: "bot", text: name(first.reply) });
      }
    }
    return lines;
  }, [config]);

  if (!config) return <section><p className="studio-muted">{error || "Carregando…"}</p></section>;
  return (
    <section className="studio-attendance">
      <div className="studio-page-head">
        <div>
          <h2>Atendimento 24h</h2>
          <p>Respostas automáticas no WhatsApp. Quando alguém da equipe responde, o robô fica em silêncio por {config.handoff.quietHours} h naquela conversa.</p>
        </div>
        <label className="studio-switch">
          <input type="checkbox" checked={config.enabled} onChange={(event) => update({ enabled: event.target.checked })} />
          <span aria-hidden="true" />
          <b>{config.enabled ? "Robô ligado" : "Robô desligado"}</b>
        </label>
        <button type="button" className="studio-btn is-primary" onClick={() => void save()} disabled={!dirty || saving}><Save size={15} /> {saving ? "Salvando…" : dirty ? "Salvar alterações" : "Salvo"}</button>
      </div>
      {error && <div className="studio-alert" role="alert" style={{ marginBottom: 14 }}><span>{error}</span><button type="button" onClick={() => setError("")}><X size={14} /></button></div>}
      <div className="studio-split">
        <div className="studio-stack">
          <article className="studio-card studio-card-pad">
            <h3 className="studio-card-title">Atendimento automático por número</h3>
            <label className="studio-check" style={{ marginBottom: 10 }}>
              <input type="checkbox" checked={config.onlyUnsavedContacts} onChange={(event) => update({ onlyUnsavedContacts: event.target.checked })} />
              <span><b>Não responder contatos salvos na agenda</b><small>Família e amigos salvos no celular não recebem mensagens automáticas.</small></span>
            </label>
            {accounts.length === 0 ? <p className="studio-muted">Crie uma conta no Início primeiro.</p> : (
              <div className="studio-mode-list">
                {accounts.map((account) => {
                  const mode = config.instanceIds.includes(account.instanceId)
                    ? config.accountModes[account.instanceId] ?? (config.ai.enabled ? "MENU_AI" : "MENU")
                    : "OFF";
                  return (
                    <label key={account.instanceId} className="studio-mode-row">
                      <span><b>{account.code}</b> {account.displayName}{!account.ready && <em className="studio-muted"> · desconectada</em>}</span>
                      <select
                        className="studio-select"
                        value={mode}
                        onChange={(event) => {
                          const next = event.target.value as "OFF" | "MENU" | "MENU_AI" | "AI";
                          const instanceIds = config.instanceIds.filter((id) => id !== account.instanceId);
                          const accountModes = { ...config.accountModes };
                          delete accountModes[account.instanceId];
                          if (next !== "OFF") {
                            instanceIds.push(account.instanceId);
                            accountModes[account.instanceId] = next;
                          }
                          update({ instanceIds, accountModes, ...(next !== "OFF" ? { enabled: true } : {}) });
                        }}
                      >
                        <option value="OFF">Desligado</option>
                        <option value="MENU">Menu</option>
                        <option value="MENU_AI" disabled={!aiModuleOn}>Menu + IA</option>
                        <option value="AI" disabled={!aiModuleOn}>Só IA</option>
                      </select>
                    </label>
                  );
                })}
              </div>
            )}
          </article>

          <article className="studio-card studio-card-pad">
            <h3 className="studio-card-title">Horário de atendimento</h3>
            <div className="studio-hours">
              {config.businessHours.map((entry, index) => (
                <div key={entry.day} className={`studio-hours-row${entry.enabled ? "" : " is-off"}`}>
                  <label className="studio-check">
                    <input type="checkbox" checked={entry.enabled} onChange={(event) => update({ businessHours: config.businessHours.map((value, position) => (position === index ? { ...value, enabled: event.target.checked } : value)) })} />
                    <span>{DAYS[entry.day]}</span>
                  </label>
                  <input type="time" value={entry.open} disabled={!entry.enabled} onChange={(event) => update({ businessHours: config.businessHours.map((value, position) => (position === index ? { ...value, open: event.target.value } : value)) })} aria-label={`Abre ${DAYS[entry.day]}`} />
                  <span className="studio-muted">às</span>
                  <input type="time" value={entry.close} disabled={!entry.enabled} onChange={(event) => update({ businessHours: config.businessHours.map((value, position) => (position === index ? { ...value, close: event.target.value } : value)) })} aria-label={`Fecha ${DAYS[entry.day]}`} />
                </div>
              ))}
            </div>
          </article>

          <article className="studio-card studio-card-pad studio-form" style={{ padding: 18 }}>
            <h3 className="studio-card-title">Mensagens</h3>
            <label className="studio-check"><input type="checkbox" checked={config.greeting.enabled} onChange={(event) => update({ greeting: { ...config.greeting, enabled: event.target.checked } })} /> <span>Boas-vindas</span></label>
            <textarea value={config.greeting.text} onChange={(event) => update({ greeting: { ...config.greeting, text: event.target.value } })} rows={2} disabled={!config.greeting.enabled} />
            <label>
              <span>Mandar boas-vindas de novo depois de</span>
              <select value={config.greeting.cooldownHours} onChange={(event) => update({ greeting: { ...config.greeting, cooldownHours: Number(event.target.value) } })}>
                {[1, 4, 8, 12, 24, 48, 168].map((hours) => <option key={hours} value={hours}>{hours < 24 ? `${hours} h` : hours === 168 ? "7 dias" : `${hours / 24} dia${hours === 24 ? "" : "s"}`} sem conversa</option>)}
              </select>
            </label>
            <label className="studio-check"><input type="checkbox" checked={config.away.enabled} onChange={(event) => update({ away: { ...config.away, enabled: event.target.checked } })} /> <span>Mensagem fora do horário</span></label>
            <textarea value={config.away.text} onChange={(event) => update({ away: { ...config.away, text: event.target.value } })} rows={2} disabled={!config.away.enabled} />
            <p className="studio-hint">Use <code>{"{nome}"}</code> para o primeiro nome do cliente e <code>{"{catalogo}"}</code> para a lista de produtos.</p>
          </article>

          <article className="studio-card studio-card-pad studio-form" style={{ padding: 18 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <h3 className="studio-card-title" style={{ margin: 0, marginRight: "auto" }}>Menu automático</h3>
              <label className="studio-switch is-small"><input type="checkbox" checked={config.menu.enabled} onChange={(event) => update({ menu: { ...config.menu, enabled: event.target.checked } })} /><span aria-hidden="true" /></label>
            </div>
            <label><span>Texto antes das opções</span><input value={config.menu.intro} onChange={(event) => update({ menu: { ...config.menu, intro: event.target.value } })} disabled={!config.menu.enabled} /></label>
            <div className="studio-menu-editor">
              {config.menu.options.map((option, index) => (
                <div key={index} className="studio-menu-option">
                  <input className="is-key" value={option.key} onChange={(event) => update({ menu: { ...config.menu, options: config.menu.options.map((value, position) => (position === index ? { ...value, key: event.target.value.slice(0, 4) } : value)) } })} aria-label="Número" disabled={!config.menu.enabled} />
                  <div style={{ display: "grid", gap: 6, minWidth: 0, flex: 1 }}>
                    <input value={option.label} onChange={(event) => update({ menu: { ...config.menu, options: config.menu.options.map((value, position) => (position === index ? { ...value, label: event.target.value } : value)) } })} placeholder="Nome da opção" aria-label="Nome da opção" disabled={!config.menu.enabled} />
                    <textarea value={option.reply} onChange={(event) => update({ menu: { ...config.menu, options: config.menu.options.map((value, position) => (position === index ? { ...value, reply: event.target.value } : value)) } })} rows={2} placeholder="Resposta do robô" aria-label="Resposta" disabled={!config.menu.enabled} />
                    <label className="studio-check"><input type="checkbox" checked={option.handoff} onChange={(event) => update({ menu: { ...config.menu, options: config.menu.options.map((value, position) => (position === index ? { ...value, handoff: event.target.checked } : value)) } })} disabled={!config.menu.enabled} /> <span>Depois desta opção, chamar um atendente (robô fica quieto)</span></label>
                  </div>
                  <button type="button" className="studio-icon-btn" aria-label="Remover opção" onClick={() => update({ menu: { ...config.menu, options: config.menu.options.filter((_, position) => position !== index) } })} disabled={!config.menu.enabled}><Trash2 size={15} /></button>
                </div>
              ))}
              <button type="button" className="studio-btn" style={{ justifySelf: "start" }} disabled={!config.menu.enabled || config.menu.options.length >= 12} onClick={() => update({ menu: { ...config.menu, options: [...config.menu.options, { key: String(config.menu.options.length + 1), label: "", reply: "", handoff: false }] } })}><Plus size={14} /> Adicionar opção</button>
            </div>
            <label><span>Se o cliente digitar algo que não é opção</span><input value={config.menu.invalidText} onChange={(event) => update({ menu: { ...config.menu, invalidText: event.target.value } })} disabled={!config.menu.enabled} /></label>
          </article>

          <article className="studio-card studio-card-pad studio-form" style={{ padding: 18 }}>
            <h3 className="studio-card-title">Falar com uma pessoa</h3>
            <div className="studio-field">
              <span>Palavras que chamam um atendente</span>
              <div className="studio-tags is-editable">
                {config.handoff.keywords.map((keyword) => (
                  <span key={keyword}>{keyword}<button type="button" aria-label={`Remover ${keyword}`} onClick={() => update({ handoff: { ...config.handoff, keywords: config.handoff.keywords.filter((value) => value !== keyword) } })}><X size={11} /></button></span>
                ))}
                <label className="studio-tag-input">
                  <input value={keywordInput} onChange={(event) => setKeywordInput(event.target.value)} onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== ",") return;
                    event.preventDefault();
                    const value = keywordInput.trim().toLowerCase();
                    if (value.length >= 2 && !config.handoff.keywords.includes(value)) update({ handoff: { ...config.handoff, keywords: [...config.handoff.keywords, value] } });
                    setKeywordInput("");
                  }} placeholder="Nova palavra + Enter" maxLength={40} />
                </label>
              </div>
            </div>
            <label><span>Resposta ao transferir</span><input value={config.handoff.text} onChange={(event) => update({ handoff: { ...config.handoff, text: event.target.value } })} /></label>
            <label>
              <span>Depois que uma pessoa assume, o robô volta após</span>
              <select value={config.handoff.quietHours} onChange={(event) => update({ handoff: { ...config.handoff, quietHours: Number(event.target.value) } })}>
                {[0.5, 1, 2, 4, 8, 12, 24].map((hours) => <option key={hours} value={hours}>{hours < 1 ? "30 min" : `${hours} h`}</option>)}
              </select>
            </label>
          </article>

          <article className="studio-card studio-card-pad studio-form" style={{ padding: 18 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <h3 className="studio-card-title" style={{ margin: 0, marginRight: "auto" }}>Respostas com IA</h3>
              <label className="studio-switch is-small"><input type="checkbox" checked={config.ai.enabled} disabled={!aiModuleOn} onChange={(event) => update({ ai: { ...config.ai, enabled: event.target.checked } })} /><span aria-hidden="true" /></label>
            </div>
            {!aiModuleOn ? (
              <p className="studio-hint">O módulo de IA está desligado. <button type="button" className="studio-link" onClick={onOpenModules}>Ligar em Módulos</button></p>
            ) : (
              <label>
                <span>A IA responde perguntas livres</span>
                <select value={config.ai.when} onChange={(event) => update({ ai: { ...config.ai, when: event.target.value as AttendanceConfig["ai"]["when"] } })} disabled={!config.ai.enabled}>
                  <option value="OUTSIDE_HOURS">Só fora do horário de atendimento</option>
                  <option value="ALWAYS">Sempre (até uma pessoa assumir)</option>
                </select>
              </label>
            )}
          </article>
        </div>

        <aside className="studio-card studio-phone">
          <header><Bot size={16} /> Prévia no WhatsApp</header>
          <div className="studio-phone-chat">
            {preview.map((line, index) => (
              <div key={index} className={line.from === "client" ? "is-in" : "is-out"}><p>{line.text}</p></div>
            ))}
          </div>
        </aside>
      </div>
    </section>
  );
}

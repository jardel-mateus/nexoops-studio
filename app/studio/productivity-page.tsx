"use client";

import { BarChart3, Clock, Hourglass, MessageCircle, ShoppingBag, TrendingUp, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { studioApi } from "./api";
import { duration, integer, money, relative, shortDate } from "./format";

type Range = "today" | "7d" | "30d";
type Summary = {
  range: Range;
  totals: { received: number; sent: number; conversations: number; waiting: number; avgResponseSeconds: number | null };
  sales: { quotes: number; sales: number; revenue: number; conversion: number | null };
  funnel: Array<{ id: string; name: string; color: string | null; outcome: string | null; count: number }>;
  daily: Array<{ day: string; received: number; sent: number }>;
  accounts: Array<{ instanceId: string; code: string | null; name: string; received: number; sent: number; conversations: number; avgResponseSeconds: number | null; medianResponseSeconds: number | null; waiting: number; oldestWaitingAt: string | null }>;
};

export function ProductivityPage({ showSales, showFunnel }: { showSales: boolean; showFunnel: boolean }) {
  const [range, setRange] = useState<Range>("7d");
  const [data, setData] = useState<Summary | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      setData(await studioApi<Summary>(`/v1/studio/productivity?range=${range}`));
      setError("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Falha ao carregar.");
    }
  }, [range]);
  useEffect(() => {
    const first = window.setTimeout(() => void load(), 0);
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, 30_000);
    return () => { window.clearTimeout(first); window.clearInterval(timer); };
  }, [load]);

  const funnelMax = Math.max(1, ...(data?.funnel.map((stage) => stage.count) ?? [0]));
  return (
    <section>
      <div className="studio-page-head">
        <div>
          <h2>Produtividade</h2>
          <p>Como está o atendimento: volume, tempo de resposta e quem está esperando.</p>
        </div>
        <div className="studio-segmented is-text" role="tablist" aria-label="Período">
          {([["today", "Hoje"], ["7d", "7 dias"], ["30d", "30 dias"]] as const).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={range === key} className={range === key ? "is-active" : ""} onClick={() => setRange(key)}>{label}</button>
          ))}
        </div>
      </div>
      {error && <div className="studio-alert" role="alert" style={{ marginBottom: 14 }}><span>{error}</span><button type="button" onClick={() => setError("")}><X size={14} /></button></div>}
      {!data ? <p className="studio-muted">Carregando…</p> : (
        <>
          <div className="studio-kpis">
            <Kpi icon={<MessageCircle size={20} />} color="#2563eb" label="Mensagens recebidas" value={integer.format(data.totals.received)} detail={`${integer.format(data.totals.sent)} enviadas`} />
            <Kpi icon={<BarChart3 size={20} />} color="#0d9488" label="Conversas atendidas" value={integer.format(data.totals.conversations)} detail="clientes que escreveram" />
            <Kpi icon={<Clock size={20} />} color="#7c3aed" label="Tempo médio de resposta" value={duration(data.totals.avgResponseSeconds)} detail="da 1ª mensagem do cliente até a nossa" />
            <Kpi icon={<Hourglass size={20} />} color="#ea580c" label="Esperando resposta" value={integer.format(data.totals.waiting)} detail="há mais de 10 min" />
            {showSales && <Kpi icon={<ShoppingBag size={20} />} color="#16a34a" label="Vendas" value={money.format(data.sales.revenue)} detail={`${data.sales.sales} de ${data.sales.quotes} orçamentos${data.sales.conversion !== null ? ` · ${Math.round(data.sales.conversion * 100)}%` : ""}`} />}
          </div>

          <div className={showFunnel ? "studio-split is-even" : ""}>
            <article className="studio-card studio-card-pad">
              <h3 className="studio-card-title">Mensagens por dia{data.range === "today" ? " (últimos 7 dias)" : ""}</h3>
              <DailyChart rows={data.daily} />
            </article>
            {showFunnel && (
              <article className="studio-card studio-card-pad">
                <h3 className="studio-card-title"><TrendingUp size={15} /> Funil do CRM</h3>
                {data.funnel.length === 0 ? <p className="studio-muted">O funil aparece quando houver clientes no CRM.</p> : (
                  <div className="studio-funnel">
                    {data.funnel.map((stage) => (
                      <div key={stage.id} className="studio-funnel-row">
                        <span>{stage.name}</span>
                        <div><i style={{ width: `${(stage.count / funnelMax) * 100}%`, background: stage.color ?? "var(--studio-accent)" }} /></div>
                        <b>{integer.format(stage.count)}</b>
                      </div>
                    ))}
                  </div>
                )}
              </article>
            )}
          </div>

          <article className="studio-card studio-table-wrap" style={{ marginTop: 16 }}>
            <table className="studio-table">
              <thead>
                <tr><th>Conta</th><th className="is-num">Recebidas</th><th className="is-num">Enviadas</th><th className="is-num">Conversas</th><th className="is-num">Resposta média</th><th className="is-num">Mediana</th><th className="is-num">Esperando</th></tr>
              </thead>
              <tbody>
                {data.accounts.length === 0 && <tr><td colSpan={7} className="studio-muted" style={{ textAlign: "center", padding: 24 }}>Nenhuma conta ainda.</td></tr>}
                {data.accounts.map((account) => (
                  <tr key={account.instanceId}>
                    <td><span className="studio-mini-tag">{account.code}</span> {account.name}</td>
                    <td className="is-num">{integer.format(account.received)}</td>
                    <td className="is-num">{integer.format(account.sent)}</td>
                    <td className="is-num">{integer.format(account.conversations)}</td>
                    <td className="is-num">{duration(account.avgResponseSeconds)}</td>
                    <td className="is-num">{duration(account.medianResponseSeconds)}</td>
                    <td className="is-num">{account.waiting > 0 ? <span title={`Mais antiga ${relative(account.oldestWaitingAt)}`} style={{ color: "var(--warning-text)", fontWeight: 700 }}>{account.waiting}</span> : "0"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </article>
        </>
      )}
    </section>
  );
}

function Kpi({ icon, color, label, value, detail }: { icon: React.ReactNode; color: string; label: string; value: string; detail: string }) {
  return (
    <div className="studio-kpi" style={{ "--kpi-color": color } as React.CSSProperties}>
      <span className="studio-kpi-icon">{icon}</span>
      <div><small>{label}</small><strong>{value}</strong><em>{detail}</em></div>
    </div>
  );
}

/** Two-series grouped bar chart (received vs sent), plain SVG, hover tooltip. */
function DailyChart({ rows }: { rows: Summary["daily"] }) {
  const [hover, setHover] = useState<number | null>(null);
  if (rows.length === 0) return <p className="studio-muted">Sem mensagens no período.</p>;
  const width = 640;
  const height = 220;
  const pad = { top: 12, right: 8, bottom: 26, left: 36 };
  const max = Math.max(1, ...rows.map((row) => Math.max(row.received, row.sent)));
  const step = Math.pow(10, Math.floor(Math.log10(max)));
  const niceMax = Math.ceil(max / step) * step;
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const band = plotW / rows.length;
  const barW = Math.max(3, Math.min(18, (band - 8) / 2));
  const y = (value: number) => pad.top + plotH - (value / niceMax) * plotH;
  const ticks = [0, niceMax / 2, niceMax];
  const labelEvery = Math.ceil(rows.length / 10);
  const bar = (x: number, value: number, fill: string) => {
    const top = y(value);
    const h = pad.top + plotH - top;
    if (h <= 0) return null;
    const r = Math.min(4, h, barW / 2);
    // Rounded data end only; flat on the baseline.
    return <path d={`M${x},${top + h} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${top + h} Z`} fill={fill} />;
  };
  const hovered = hover !== null ? rows[hover] : null;
  return (
    <div className="studio-chart">
      <div className="studio-legend">
        <span><i style={{ background: "var(--series-1)" }} />Recebidas</span>
        <span><i style={{ background: "var(--series-2)" }} />Enviadas</span>
      </div>
      <div style={{ position: "relative" }}>
        <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Mensagens recebidas e enviadas por dia" onMouseLeave={() => setHover(null)}>
          {ticks.map((tick) => (
            <g key={tick}>
              <line x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} stroke="var(--soft-line)" strokeWidth={1} />
              <text x={pad.left - 6} y={y(tick) + 4} textAnchor="end" className="studio-axis">{integer.format(tick)}</text>
            </g>
          ))}
          {rows.map((row, index) => {
            const x0 = pad.left + index * band + (band - (barW * 2 + 2)) / 2;
            return (
              <g key={row.day}>
                {hover === index && <rect x={pad.left + index * band} y={pad.top} width={band} height={plotH} fill="var(--surface-hover)" />}
                {bar(x0, row.received, "var(--series-1)")}
                {bar(x0 + barW + 2, row.sent, "var(--series-2)")}
                {index % labelEvery === 0 && <text x={pad.left + index * band + band / 2} y={height - 8} textAnchor="middle" className="studio-axis">{shortDate.format(new Date(`${row.day}T12:00:00-03:00`))}</text>}
                <rect x={pad.left + index * band} y={pad.top} width={band} height={plotH} fill="transparent" onMouseEnter={() => setHover(index)} />
              </g>
            );
          })}
        </svg>
        {hovered && hover !== null && (
          <div className="studio-tooltip" style={{ left: `${((pad.left + hover * band + band / 2) / width) * 100}%` }}>
            <b>{shortDate.format(new Date(`${hovered.day}T12:00:00-03:00`))}</b>
            <span><i style={{ background: "var(--series-1)" }} />Recebidas <em>{integer.format(hovered.received)}</em></span>
            <span><i style={{ background: "var(--series-2)" }} />Enviadas <em>{integer.format(hovered.sent)}</em></span>
          </div>
        )}
      </div>
    </div>
  );
}

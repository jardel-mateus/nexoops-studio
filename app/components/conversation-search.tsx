"use client";

import { Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export type ConversationSearchResult = {
  id: string;
  providerMessageId: string;
  timestamp: string;
  fromMe: boolean;
  senderName: string | null;
  messageType: string;
  text: string;
};

const dateFormat = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit" });

/** Short excerpt around the first match, with the matched part highlighted. */
function Excerpt({ text, term }: { text: string; term: string }) {
  const flat = text.replace(/\s+/g, " ").trim();
  const index = flat.toLocaleLowerCase("pt-BR").indexOf(term.toLocaleLowerCase("pt-BR"));
  if (index < 0 || !term) return <>{flat.slice(0, 140)}{flat.length > 140 ? "…" : ""}</>;
  const start = Math.max(0, index - 50);
  const end = Math.min(flat.length, index + term.length + 80);
  return <>
    {start > 0 ? "…" : ""}{flat.slice(start, index)}
    <mark>{flat.slice(index, index + term.length)}</mark>
    {flat.slice(index + term.length, end)}{end < flat.length ? "…" : ""}
  </>;
}

/** WhatsApp's "Pesquisar mensagens" for the open conversation or group. */
export function ConversationSearch({ search, onPick, onClose }: {
  search: (query: string, signal: AbortSignal) => Promise<ConversationSearchResult[]>;
  onPick: (result: ConversationSearchResult) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ConversationSearchResult[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);
  useEffect(() => {
    const term = query.trim();
    if (term.length < 2) {
      setResults(null);
      setLoading(false);
      setError("");
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    const timer = window.setTimeout(() => {
      search(term, controller.signal)
        .then((rows) => { setResults(rows); setError(""); })
        .catch((cause: unknown) => {
          if (cause instanceof DOMException && cause.name === "AbortError") return;
          setError(cause instanceof Error ? cause.message : "Não foi possível pesquisar.");
        })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    }, 350);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [query, search]);

  const term = query.trim();
  return <div className="conversation-search" role="search">
    <div className="conversation-search-bar">
      <Search size={15} aria-hidden />
      <input ref={inputRef} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Pesquisar mensagens nesta conversa…" aria-label="Pesquisar mensagens nesta conversa"
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
          if (event.key === "Enter" && results?.[0]) onPick(results[0]);
        }} />
      <button type="button" className="icon-action" onClick={onClose} aria-label="Fechar pesquisa"><X size={15} /></button>
    </div>
    {term.length >= 2 && <div className="conversation-search-results">
      {loading && !results && <p className="conversation-search-empty">Pesquisando…</p>}
      {error && <p className="conversation-search-empty" role="alert">{error}</p>}
      {results && results.length === 0 && !loading && <p className="conversation-search-empty">Nenhuma mensagem encontrada.</p>}
      {results?.map((result) => <button type="button" key={result.id} className="conversation-search-result" onClick={() => onPick(result)}>
        <small>{dateFormat.format(new Date(result.timestamp))} · {result.fromMe ? "Você" : result.senderName ?? "Contato"}</small>
        <span><Excerpt text={result.text} term={term} /></span>
      </button>)}
      {results && results.length >= 50 && <p className="conversation-search-empty">Mostrando as 50 mais recentes. Refine a pesquisa para ver outras.</p>}
    </div>}
  </div>;
}

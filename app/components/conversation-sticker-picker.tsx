"use client";

import { useState } from "react";

export function ConversationStickerPicker({ recent, onSelect }: { recent: string[]; onSelect: (file: File) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const chooseRecent = async (src: string) => {
    setBusy(true); setError("");
    try {
      const response = await fetch(src, { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) throw new Error("Figurinha não disponível.");
      onSelect(new File([await response.blob()], "figurinha.webp", { type: "image/webp" }));
      setOpen(false);
    } catch { setError("Não foi possível carregar a figurinha. Tente novamente."); }
    finally { setBusy(false); }
  };
  return <div className="conversation-sticker-picker">
    <button type="button" className="conversation-media-button" onClick={() => setOpen(!open)} aria-expanded={open}>Figurinha</button>
    {open && <div className="conversation-sticker-options">
      <label className="conversation-media-button">Adicionar figurinha<input type="file" accept="image/png,image/jpeg,image/webp"
        onChange={(event) => { const file = event.target.files?.[0]; if (file) { onSelect(file); setOpen(false); } event.target.value = ""; }} /></label>
      <strong>Recentes</strong>
      {recent.length ? <div className="conversation-sticker-recents">{recent.slice(0, 8).map((src) => <button type="button" disabled={busy} key={src} onClick={() => void chooseRecent(src)} aria-label="Escolher figurinha recente"><img src={src} alt="Figurinha recente" loading="lazy" /></button>)}</div> : <span>Nenhuma figurinha recente nesta conversa.</span>}
      {error && <span role="alert">{error}</span>}
      <button type="button" className="control-button muted" onClick={() => setOpen(false)}>Cancelar</button>
    </div>}
  </div>;
}

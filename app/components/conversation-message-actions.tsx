"use client";

import { useState } from "react";
import { confirmNexo } from "./nexo-dialog";

export function ConversationMessageActions({ onReply, onReact, onForward, onDelete, onEdit }: { onReply: () => void; onReact?: (emoji: string) => Promise<void>; onForward?: () => void; onDelete?: () => Promise<void>; onEdit?: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <div className="conversation-message-actions">
    <button type="button" onClick={onReply}>Responder</button>
    {onEdit && <button type="button" onClick={onEdit}>Editar</button>}
    {onForward && <button type="button" onClick={onForward}>Encaminhar</button>}
    {onDelete && <button type="button" onClick={async () => {
      const confirmed = await confirmNexo("Apagar para todos? A mensagem será removida do WhatsApp quando permitido pelo prazo do aplicativo.");
      if (!confirmed) return;
      setBusy(true); setError("");
      try { await onDelete(); } catch (cause) { setError(cause instanceof Error && cause.message ? cause.message : "Não foi possível apagar a mensagem para todos."); }
      finally { setBusy(false); }
    }} disabled={busy}>Apagar para todos</button>}
    {onReact && <button type="button" onClick={() => setOpen(!open)}>Reagir</button>}
    {open && onReact && <div className="conversation-reaction-picker">{["👍", "❤️", "😂", "😮", "😢", "🙏", ""].map((emoji) => <button type="button" key={emoji} disabled={busy} aria-label={emoji ? `Reagir ${emoji}` : "Remover reação"} onClick={async () => {
      setBusy(true); setError("");
      try { await onReact(emoji); setOpen(false); } catch (cause) { setError(cause instanceof Error && cause.message ? cause.message : "Reação não enviada. Tente novamente."); }
      finally { setBusy(false); }
    }}>{emoji || "×"}</button>)}</div>}
    {error && <span role="alert">{error}</span>}
  </div>;
}

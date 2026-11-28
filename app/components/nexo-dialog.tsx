"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EmojiNameInput } from "./emoji-name-input";

type DialogRequest = {
  message: string;
  initialValue?: string;
  kind: "confirm" | "prompt";
  /** Prompt shows the emoji picker next to the field. */
  emoji?: boolean;
  resolve: (value: string | null) => void;
};
let dispatchDialog: ((request: DialogRequest) => void) | null = null;

function requestDialog(kind: DialogRequest["kind"], message: string, initialValue?: string, emoji = false): Promise<string | null> {
  return new Promise((resolve) => {
    // A missing/unmounted host must cancel, never approve an operation.
    if (!dispatchDialog) { resolve(null); return; }
    dispatchDialog({ kind, message, initialValue, emoji, resolve });
  });
}

export async function confirmNexo(message: string): Promise<boolean> {
  return (await requestDialog("confirm", message)) !== null;
}

export function promptNexo(message: string, initialValue = "", options: { emoji?: boolean } = {}): Promise<string | null> {
  return requestDialog("prompt", message, initialValue, options.emoji === true);
}

export function NexoDialogHost() {
  const [request, setRequest] = useState<DialogRequest | null>(null);
  const [value, setValue] = useState("");
  const active = useRef<DialogRequest | null>(null);
  const queue = useRef<DialogRequest[]>([]);
  const panel = useRef<HTMLFormElement>(null);
  const titleId = useId();
  const finish = (result: string | null) => {
    const current = active.current;
    active.current = queue.current.shift() ?? null;
    setValue(active.current?.initialValue ?? "");
    setRequest(active.current);
    current?.resolve(result);
  };

  useEffect(() => {
    const dispatch = (next: DialogRequest) => {
      if (active.current) { queue.current.push(next); return; }
      active.current = next;
      setValue(next.initialValue ?? "");
      setRequest(next);
    };
    dispatchDialog = dispatch;
    return () => {
      if (dispatchDialog === dispatch) dispatchDialog = null;
      active.current?.resolve(null);
      queue.current.splice(0).forEach((item) => item.resolve(null));
      active.current = null;
    };
  }, []);

  useEffect(() => {
    if (!request) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Cancellation gets default focus for confirmations; prompts focus input.
    panel.current?.querySelector<HTMLElement>(request.kind === "prompt" ? "input" : "button")?.focus();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, [request]);

  if (!request) return null;
  return createPortal(<div className="modal-backdrop nexo-dialog-backdrop">
    <form ref={panel} className="modal-card nexo-dialog-card" role="alertdialog" aria-modal="true" aria-labelledby={titleId}
      onSubmit={(event) => { event.preventDefault(); finish(request.kind === "prompt" ? value : "confirmed"); }}
      onKeyDown={(event) => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(null); }
        if (event.key === "Tab") {
          const items = panel.current?.querySelectorAll<HTMLElement>("input, button");
          if (!items?.length) return;
          const first = items[0]; const last = items[items.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }
      }}>
      <h2 id={titleId}>{request.kind === "prompt" ? "Informe para continuar" : "Confirmar operação"}</h2>
      <p>{request.message}</p>
      {request.kind === "prompt" && (request.emoji
        ? <EmojiNameInput aria-label={request.message} value={value} onValueChange={setValue} inlinePicker />
        : <input aria-label={request.message} value={value} onChange={(event) => setValue(event.target.value)} />)}
      <div className="modal-actions">
        <button type="button" className="control-button muted" onClick={() => finish(null)}>Cancelar</button>
        <button type="submit" className="control-button primary">Confirmar</button>
      </div>
    </form>
  </div>, document.body);
}

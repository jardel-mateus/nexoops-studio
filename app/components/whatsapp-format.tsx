import type { ReactNode, RefObject } from "react";
import { Bold, Code, Italic, Link as LinkIcon, List, Strikethrough } from "lucide-react";
import { promptNexo } from "./nexo-dialog";

/**
 * WhatsApp text formatting: the message stays plain text with WhatsApp's own
 * markers (*negrito*, _itálico_, ~tachado~, ```mono```), so every send path
 * keeps working unchanged and WhatsApp renders it on the phone.
 */

export type FormatMarker = "*" | "_" | "~" | "```";

/** Wraps the selection (or inserts an empty pair) and keeps the caret inside. */
export function applyFormat(textarea: HTMLTextAreaElement, value: string, marker: FormatMarker, onChange: (next: string) => void): void {
  const start = textarea.selectionStart ?? value.length;
  const end = textarea.selectionEnd ?? value.length;
  const selected = value.slice(start, end);
  // WhatsApp ignores markers glued to spaces: keep surrounding spaces outside.
  const leading = selected.match(/^\s*/)?.[0] ?? "";
  const trailing = selected.match(/\s*$/)?.[0] ?? "";
  const core = selected.slice(leading.length, selected.length - trailing.length);
  const wrapped = `${leading}${marker}${core}${marker}${trailing}`;
  const next = `${value.slice(0, start)}${wrapped}${value.slice(end)}`;
  onChange(next);
  const caretStart = start + leading.length + marker.length;
  const caretEnd = caretStart + core.length;
  requestAnimationFrame(() => {
    textarea.focus();
    textarea.setSelectionRange(caretStart, caretEnd);
  });
}

/** Inserts text at the caret (replacing the selection). */
export function insertAtCaret(textarea: HTMLTextAreaElement, value: string, insert: string, onChange: (next: string) => void): void {
  const start = textarea.selectionStart ?? value.length;
  const end = textarea.selectionEnd ?? value.length;
  onChange(`${value.slice(0, start)}${insert}${value.slice(end)}`);
  const caret = start + insert.length;
  requestAnimationFrame(() => {
    textarea.focus();
    textarea.setSelectionRange(caret, caret);
  });
}

/** Turns the selected lines into a "- " list, like WhatsApp's bulleted list. */
function applyList(textarea: HTMLTextAreaElement, value: string, onChange: (next: string) => void): void {
  const start = value.lastIndexOf("\n", (textarea.selectionStart ?? 0) - 1) + 1;
  const endIndex = value.indexOf("\n", textarea.selectionEnd ?? value.length);
  const end = endIndex === -1 ? value.length : endIndex;
  const block = value.slice(start, end).split("\n").map((line) => (line.startsWith("- ") ? line : `- ${line}`)).join("\n");
  onChange(`${value.slice(0, start)}${block}${value.slice(end)}`);
  requestAnimationFrame(() => textarea.focus());
}

/** Ctrl+B / Ctrl+I / Ctrl+Shift+X / Ctrl+Shift+M, the WhatsApp Web shortcuts. */
export function formatShortcut(event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; key: string }): FormatMarker | null {
  if (!event.ctrlKey && !event.metaKey) return null;
  const key = event.key.toLowerCase();
  if (key === "b" && !event.shiftKey) return "*";
  if (key === "i" && !event.shiftKey) return "_";
  if (key === "x" && event.shiftKey) return "~";
  if (key === "m" && event.shiftKey) return "```";
  return null;
}

type FormatAction = FormatMarker | "list" | "link";

const TOOLBAR_BUTTONS: Array<{ action: FormatAction; label: string; title: string; icon: ReactNode }> = [
  { action: "*", label: "Negrito", title: "Negrito (Ctrl+B)", icon: <Bold size={14} /> },
  { action: "_", label: "Itálico", title: "Itálico (Ctrl+I)", icon: <Italic size={14} /> },
  { action: "~", label: "Tachado", title: "Tachado (Ctrl+Shift+X)", icon: <Strikethrough size={14} /> },
  { action: "```", label: "Monoespaçado", title: "Monoespaçado (Ctrl+Shift+M)", icon: <Code size={14} /> },
  { action: "list", label: "Lista", title: "Lista com marcadores", icon: <List size={14} /> },
  { action: "link", label: "Link", title: "Inserir link", icon: <LinkIcon size={14} /> },
];

function insertLink(textarea: HTMLTextAreaElement, value: string, onChange: (next: string) => void): void {
  const selection = { start: textarea.selectionStart ?? value.length, end: textarea.selectionEnd ?? value.length };
  void promptNexo("Endereço do link (ex.: https://loja.com/produto)", "https://").then((url) => {
    const clean = url?.trim();
    if (!clean || clean === "https://") return;
    const href = /^[a-z][a-z0-9+.-]*:/i.test(clean) ? clean : `https://${clean}`;
    const selected = value.slice(selection.start, selection.end).trim();
    textarea.setSelectionRange(selection.start, selection.end);
    // WhatsApp has no hidden links: the address must be in the text.
    insertAtCaret(textarea, value, selected ? `${selected}: ${href}` : href, onChange);
  });
}

export function FormattingToolbar({ textareaRef, value, onChange }: { textareaRef: RefObject<HTMLTextAreaElement | null>; value: string; onChange: (next: string) => void }) {
  // The ref is read only inside the click handler, never while rendering.
  const handle = (action: FormatAction) => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    if (action === "list") applyList(textarea, value, onChange);
    else if (action === "link") insertLink(textarea, value, onChange);
    else applyFormat(textarea, value, action, onChange);
  };
  return (
    <div className="format-toolbar" role="toolbar" aria-label="Formatação da mensagem">
      {TOOLBAR_BUTTONS.map((button) => (
        <button key={button.label} type="button" className="format-button" title={button.title} aria-label={button.label} onMouseDown={(event) => event.preventDefault()} onClick={() => handle(button.action)}>
          {button.icon}
        </button>
      ))}
    </div>
  );
}

const FORMAT_PATTERN = /```([\s\S]+?)```|\*(\S(?:[^*\n]*\S)?)\*|_(\S(?:[^_\n]*\S)?)_|~(\S(?:[^~\n]*\S)?)~|(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g;

/** Renders WhatsApp markers as React nodes (no HTML injection). */
export function renderWhatsAppFormatting(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(FORMAT_PATTERN)) {
    const index = match.index ?? 0;
    if (index > last) nodes.push(text.slice(last, index));
    const [, mono, bold, italic, strike, url] = match;
    if (mono !== undefined) nodes.push(<code key={key++}>{mono}</code>);
    else if (bold !== undefined) nodes.push(<strong key={key++}>{renderWhatsAppFormatting(bold)}</strong>);
    else if (italic !== undefined) nodes.push(<em key={key++}>{renderWhatsAppFormatting(italic)}</em>);
    else if (strike !== undefined) nodes.push(<s key={key++}>{renderWhatsAppFormatting(strike)}</s>);
    else if (url !== undefined) nodes.push(<a key={key++} href={url} target="_blank" rel="noreferrer noopener">{url}</a>);
    last = index + match[0].length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

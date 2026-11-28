"use client";

import { useState } from "react";

/** WebP, including animation, is displayed directly from the authenticated media endpoint. */
export function ConversationSticker({ src, onOpen, onMenu }: { src: string; onOpen: (src: string) => void; onMenu?: (position: { x: number; y: number }) => void }) {
  const [failedSource, setFailedSource] = useState<string | null>(null);
  if (failedSource === src) return <span className="conversation-media-placeholder" role="status">Figurinha não disponível.</span>;
  return <button type="button" className="conversation-media-image-button conversation-sticker-button"
    onClick={() => onOpen(src)} aria-label="Ampliar figurinha"
    onContextMenu={onMenu ? (event) => { event.preventDefault(); onMenu({ x: event.clientX, y: event.clientY }); } : undefined}>
    <img src={src} alt="Figurinha da conversa" className="conversation-media-sticker"
      loading="lazy" decoding="async" onError={() => setFailedSource(src)} />
  </button>;
}

"use client";

import { useEffect, useState } from "react";
import { useNearViewport } from "./use-near-viewport";

// Voice notes are small: download the whole file once (like WhatsApp Web)
// and play it from memory. Streaming one <audio> per bubble kept many range
// connections open beside the pollers and the browser failed playback.
// A just-arrived note may still be finishing its download, so retry briefly.
const MAX_ATTEMPTS = 4;
const RETRY_DELAY_MS = 2_500;

// A long chat can hold hundreds of notes: download at most three at a time.
const MAX_PARALLEL_DOWNLOADS = 3;
let activeDownloads = 0;
const waiting: Array<() => void> = [];
async function withDownloadSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeDownloads >= MAX_PARALLEL_DOWNLOADS) await new Promise<void>((resolve) => waiting.push(resolve));
  activeDownloads += 1;
  try {
    return await task();
  } finally {
    activeDownloads -= 1;
    waiting.shift()?.();
  }
}

export function ConversationAudio({ src, voice = false }: { src: string; voice?: boolean }) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // Only notes on (or near) the screen download; older ones as the chat scrolls.
  const { ref, near } = useNearViewport<HTMLDivElement>();

  useEffect(() => {
    if (!near) return;
    let disposed = false;
    let createdUrl: string | null = null;
    setObjectUrl(null);
    setFailed(false);
    const load = async (attempt: number): Promise<void> => {
      try {
        const blob = await withDownloadSlot(async () => {
          if (disposed) return null;
          // The browser keeps successful media (the server marks it immutable),
          // so reopening a chat plays its notes without downloading again.
          const response = await fetch(src, { credentials: "same-origin" });
          const type = response.headers.get("content-type") ?? "";
          if (!response.ok || !type.startsWith("audio/")) throw new Error(`HTTP ${response.status}`);
          return response.blob();
        });
        if (disposed || !blob) return;
        createdUrl = URL.createObjectURL(blob);
        setObjectUrl(createdUrl);
      } catch {
        if (disposed) return;
        if (attempt + 1 >= MAX_ATTEMPTS) {
          setFailed(true);
          return;
        }
        window.setTimeout(() => { if (!disposed) void load(attempt + 1); }, RETRY_DELAY_MS);
      }
    };
    void load(0);
    return () => {
      disposed = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [src, near]);

  if (failed) return <span className="conversation-media-placeholder" role="status">Áudio não disponível</span>;
  return <div className="conversation-audio" ref={ref}>
    {objectUrl
      ? <audio src={objectUrl} controls preload="auto" aria-label={voice ? "Mensagem de voz" : "Arquivo de áudio"} />
      : <span role="status">Carregando áudio…</span>}
  </div>;
}

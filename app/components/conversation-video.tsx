"use client";

import { useNearViewport } from "./use-near-viewport";

/**
 * Chat video that asks the server for its file only when the message is on
 * (or near) the screen; a chat with many videos no longer opens them all at once.
 */
export function ConversationVideo({ src, className, onLoadedMetadata, onError }: {
  src: string;
  className?: string;
  onLoadedMetadata?: () => void;
  onError?: () => void;
}) {
  const { ref, near } = useNearViewport<HTMLDivElement>();
  return <div ref={ref} className="conversation-video-slot">
    {near
      ? <video src={src} controls preload="metadata" className={className} onLoadedMetadata={onLoadedMetadata} onError={onError} />
      : <span className="conversation-video-placeholder" role="status">Vídeo</span>}
  </div>;
}

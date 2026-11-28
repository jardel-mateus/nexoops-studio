"use client";

import { useEffect, useRef, useState } from "react";

/**
 * True once the element is on screen or close to it (like WhatsApp Web, media
 * of the visible messages loads first; older ones load as the chat scrolls).
 * Stays true afterwards so loaded media is never dropped.
 */
export function useNearViewport<T extends Element>(margin = "800px") {
  const ref = useRef<T | null>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near) return;
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setNear(true);
        observer.disconnect();
      }
    }, { rootMargin: margin });
    observer.observe(element);
    return () => observer.disconnect();
  }, [margin, near]);
  return { ref, near };
}

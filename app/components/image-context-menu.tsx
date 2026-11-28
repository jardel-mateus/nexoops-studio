"use client";

import { Copy, Download } from "lucide-react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export type ImageMenuState = { x: number; y: number; url: string; fileName: string };

/** The clipboard only takes PNG images: JPEG/WebP are converted first. */
async function toPng(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement("canvas");
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((png) => (png ? resolve(png) : reject(new Error("png"))), "image/png"));
}

export async function copyImageToClipboard(url: string): Promise<void> {
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") {
    throw new Error("Este navegador não permite copiar imagens. Use Baixar.");
  }
  // ClipboardItem accepts a promise, which keeps the user gesture valid
  // while the image is fetched and converted.
  await navigator.clipboard.write([
    new ClipboardItem({
      "image/png": fetch(url).then((response) => {
        if (!response.ok) throw new Error("Imagem indisponível.");
        return response.blob();
      }).then(toPng),
    }),
  ]);
}

/** Right-click menu for chat images: copy and download. */
export function ImageContextMenu({ menu, onClose, onNotice }: { menu: ImageMenuState | null; onClose: () => void; onNotice: (message: string) => void }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (event: Event) => {
      if (event instanceof MouseEvent && ref.current?.contains(event.target as Node)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    // Only the operator's own actions close it (the chat also scrolls by
    // itself when media finishes loading).
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("wheel", close, { capture: true, passive: true });
    window.addEventListener("resize", close);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", close, true);
      document.removeEventListener("wheel", close, { capture: true });
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu, onClose]);
  if (!menu || typeof document === "undefined") return null;
  const left = Math.min(menu.x, window.innerWidth - 200);
  const top = Math.min(menu.y, window.innerHeight - 130);
  return createPortal(
    <div ref={ref} className="image-context-menu" role="menu" style={{ left, top }} onContextMenu={(event) => event.preventDefault()}>
      <button type="button" role="menuitem" onClick={() => {
        const url = menu.url;
        onClose();
        void copyImageToClipboard(url)
          .then(() => onNotice("Imagem copiada. Cole com Ctrl+V."))
          .catch((cause: unknown) => onNotice(cause instanceof Error && cause.message ? cause.message : "Não foi possível copiar a imagem."));
      }}><Copy size={14} /> Copiar imagem</button>
      <a role="menuitem" href={menu.url} download={menu.fileName} onClick={onClose}><Download size={14} /> Baixar</a>
    </div>,
    document.body,
  );
}

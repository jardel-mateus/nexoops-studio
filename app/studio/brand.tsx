"use client";

import { useEffect, useState } from "react";
import { NexoMark } from "./nexo-mark";

/** Per-browser branding: icon (Nexo bubble, the original tree, or an uploaded logo), name and tagline. */
export type StudioBrand = { icon: "nexo" | "tree" | "custom"; image?: string | null; name: string; tagline: string };
export const DEFAULT_BRAND: StudioBrand = { icon: "nexo", image: null, name: "Nexo Studio", tagline: "Atendimento e vendas" };
const KEY = "studio.brand";
const EVENT = "nexo:studio-brand";
export const TREE_ICON = "/brand/nexo-mark-compact.png";

export function readBrand(): StudioBrand {
  if (typeof window === "undefined") return DEFAULT_BRAND;
  try {
    const value = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as Partial<StudioBrand> | null;
    if (!value) return DEFAULT_BRAND;
    const image = typeof value.image === "string" && value.image.startsWith("data:image/") ? value.image : null;
    const icon = value.icon === "tree" || (value.icon === "custom" && image) ? value.icon : "nexo";
    return {
      icon,
      image,
      name: typeof value.name === "string" && value.name.trim() ? value.name.slice(0, 40) : DEFAULT_BRAND.name,
      tagline: typeof value.tagline === "string" ? value.tagline.slice(0, 60) : DEFAULT_BRAND.tagline,
    };
  } catch {
    return DEFAULT_BRAND;
  }
}

export function saveBrand(brand: StudioBrand): boolean {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(brand));
  } catch {
    return false;
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: brand }));
  return true;
}

/** Current brand, live-updated when changed in Configurações; also updates the tab icon. */
export function useBrand(): StudioBrand {
  const [brand, setBrand] = useState<StudioBrand>(() => readBrand());
  useEffect(() => {
    const handler = (event: Event) => setBrand((event as CustomEvent<StudioBrand>).detail ?? readBrand());
    window.addEventListener(EVENT, handler);
    return () => window.removeEventListener(EVENT, handler);
  }, []);
  useEffect(() => {
    const href = brand.icon === "custom" && brand.image ? brand.image : brand.icon === "tree" ? TREE_ICON : "/brand/nexo-studio.svg";
    let link = document.querySelector<HTMLLinkElement>("link[rel='icon']");
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    link.href = href;
    link.type = href.endsWith(".svg") ? "image/svg+xml" : href.startsWith("data:") ? href.slice(5, href.indexOf(";")) : "image/png";
    document.title = brand.name;
  }, [brand]);
  return brand;
}

export function BrandMark({ brand, size = 36 }: { brand: StudioBrand; size?: number }) {
  if (brand.icon === "nexo") return <NexoMark size={size} title={brand.name} />;
  const src = brand.icon === "custom" && brand.image ? brand.image : TREE_ICON;
  return (
    <span className={`studio-brand-mark${brand.icon === "tree" ? " is-tree" : ""}`} style={{ width: size, height: size }}>
      <img src={src} alt="" />
    </span>
  );
}

/** Shrinks an uploaded logo to 128 px (PNG data URL) so it fits in browser storage. */
export async function logoToDataUrl(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("Imagem inválida."));
      element.src = url;
    });
    const size = 128;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Não foi possível processar a imagem.");
    const scale = Math.min(size / image.width, size / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    context.drawImage(image, (size - width) / 2, (size - height) / 2, width, height);
    return canvas.toDataURL("image/png");
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** "Marca" block of Configurações › Aparência. */
export function BrandSettings() {
  const [brand, setBrand] = useState<StudioBrand>(() => readBrand());
  const [error, setError] = useState("");
  const update = (next: StudioBrand) => {
    setBrand(next);
    if (!saveBrand(next)) setError("Não foi possível salvar neste navegador (armazenamento bloqueado).");
  };
  const options: Array<{ key: StudioBrand["icon"]; label: string }> = [
    { key: "nexo", label: "Nexo" },
    { key: "tree", label: "Árvore" },
    { key: "custom", label: "Imagem sua" },
  ];
  return (
    <div className="studio-brand-settings">
      <span className="studio-brand-settings-title">Marca</span>
      <div className="studio-brand-options" role="radiogroup" aria-label="Ícone">
        {options.map((option) => {
          const preview: StudioBrand = option.key === "custom" ? { ...brand, icon: brand.image ? "custom" : "nexo" } : { ...brand, icon: option.key };
          const disabled = option.key === "custom" && !brand.image;
          return (
            <button
              key={option.key}
              type="button"
              role="radio"
              aria-checked={brand.icon === option.key}
              className={brand.icon === option.key ? "is-active" : ""}
              disabled={disabled}
              title={disabled ? "Envie uma imagem primeiro" : undefined}
              onClick={() => update({ ...brand, icon: option.key })}
            >
              {option.key === "custom" && !brand.image ? <span className="studio-brand-empty">?</span> : <BrandMark brand={preview} size={34} />}
              <span>{option.label}</span>
            </button>
          );
        })}
        <label className="studio-btn" style={{ position: "relative", cursor: "pointer" }}>
          {brand.image ? "Trocar logo" : "Enviar logo"}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml"
            style={{ position: "absolute", inset: 0, opacity: 0, cursor: "pointer" }}
            onChange={async (event) => {
              const input = event.target;
              const file = input.files?.[0];
              input.value = "";
              if (!file) return;
              setError("");
              try {
                update({ ...brand, icon: "custom", image: await logoToDataUrl(file) });
              } catch (cause) {
                setError(cause instanceof Error ? cause.message : "Imagem inválida.");
              }
            }}
          />
        </label>
        {brand.image && (
          <button
            type="button"
            className="studio-btn"
            onClick={() => {
              if (window.confirm("Excluir o logo enviado? O ícone volta para o Nexo.")) {
                update({ ...brand, icon: brand.icon === "custom" ? "nexo" : brand.icon, image: null });
              }
            }}
          >
            Excluir logo
          </button>
        )}
      </div>
      {(brand.icon !== DEFAULT_BRAND.icon || brand.image || brand.name !== DEFAULT_BRAND.name || brand.tagline !== DEFAULT_BRAND.tagline) && (
        <button type="button" className="studio-link" style={{ alignSelf: "flex-start" }} onClick={() => update({ ...DEFAULT_BRAND })}>
          Voltar a marca padrão
        </button>
      )}
      <div className="theme-control-fields">
        <label>Nome<input value={brand.name} maxLength={40} onChange={(event) => update({ ...brand, name: event.target.value || DEFAULT_BRAND.name })} /></label>
        <label>Subtítulo<input value={brand.tagline} maxLength={60} onChange={(event) => update({ ...brand, tagline: event.target.value })} /></label>
      </div>
      {error && <small style={{ color: "var(--danger-text)" }}>{error}</small>}
    </div>
  );
}

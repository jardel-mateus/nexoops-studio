"use client";

import { Menu, PanelLeftClose, PanelLeftOpen, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { NexoMark } from "./nexo-mark";

export type StudioNavItem = {
  key: string;
  label: string;
  icon: ReactNode;
  badge?: number;
  /** Section title shown above the first item of a group. */
  group?: string;
  active?: boolean;
  onSelect: () => void;
};

export function StudioShell({
  brand,
  nav,
  footerNav,
  topbar,
  children,
}: {
  brand: { name: string; tagline: string; logo?: string; mark?: ReactNode };
  nav: StudioNavItem[];
  footerNav?: StudioNavItem[];
  topbar: ReactNode;
  children: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem("studio.sidebar") === "collapsed";
    } catch {
      return false;
    }
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  useEffect(() => {
    try {
      window.localStorage.setItem("studio.sidebar", collapsed ? "collapsed" : "open");
    } catch {
      // Storage blocked: the choice still applies to this tab.
    }
  }, [collapsed]);
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setMobileOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileOpen]);

  const renderItem = (item: StudioNavItem, index: number, list: StudioNavItem[]) => (
    <li key={item.key}>
      {item.group && item.group !== list[index - 1]?.group && <span className="studio-nav-group">{item.group}</span>}
      <button
        type="button"
        className={`studio-nav-item${item.active ? " is-active" : ""}`}
        aria-current={item.active ? "page" : undefined}
        title={collapsed ? item.label : undefined}
        onClick={() => {
          setMobileOpen(false);
          item.onSelect();
        }}
      >
        <span className="studio-nav-icon">{item.icon}</span>
        <span className="studio-nav-label">{item.label}</span>
        {item.badge !== undefined && item.badge > 0 && <em className="studio-nav-badge">{item.badge > 99 ? "99+" : item.badge}</em>}
      </button>
    </li>
  );

  return (
    <div className={`studio-app${collapsed ? " is-collapsed" : ""}${mobileOpen ? " is-mobile-open" : ""}`}>
      <aside className="studio-sidebar" aria-label="Navegação principal">
        <div className="studio-brand">
          {brand.mark ?? (brand.logo ? (
            <span className="studio-brand-mark"><img src={brand.logo} alt="" /></span>
          ) : (
            <NexoMark size={36} title={brand.name} />
          ))}
          <div className="studio-brand-text">
            <strong>{brand.name}</strong>
            <span>{brand.tagline}</span>
          </div>
          <button type="button" className="studio-icon-btn studio-mobile-close" onClick={() => setMobileOpen(false)} aria-label="Fechar menu"><X size={18} /></button>
        </div>
        <nav className="studio-nav">
          <ul>{nav.map(renderItem)}</ul>
        </nav>
        <div className="studio-sidebar-foot">
          {footerNav && <ul>{footerNav.map(renderItem)}</ul>}
          <button type="button" className="studio-nav-item studio-collapse-toggle" onClick={() => setCollapsed((value) => !value)} title={collapsed ? "Expandir menu" : "Recolher menu"}>
            <span className="studio-nav-icon">{collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}</span>
            <span className="studio-nav-label">Recolher menu</span>
          </button>
        </div>
      </aside>
      <div className="studio-scrim" onClick={() => setMobileOpen(false)} aria-hidden="true" />
      <div className="studio-main">
        <header className="studio-topbar">
          <button type="button" className="studio-icon-btn studio-mobile-menu" onClick={() => setMobileOpen(true)} aria-label="Abrir menu"><Menu size={19} /></button>
          {topbar}
        </header>
        <main className="studio-content">{children}</main>
      </div>
    </div>
  );
}

import type { Metadata } from "next";
import "./globals.css";
import "./studio/studio.css";

export const metadata: Metadata = {
  title: "Nexo Studio",
  description: "Atendimento, vendas e envios pelo WhatsApp em um só lugar.",
};

// Applies the saved theme/accent before the first paint so the page never
// flashes the default colors. Reads only this browser's localStorage.
const bootTheme = `(() => { try {
  const d = document.documentElement, s = window.localStorage;
  const t = s.getItem("nexo.theme") || "light";
  const map = { jm: ["graphite", "jm"], midnight: ["dark", "midnight"], sand: ["light", "sand"] };
  const [theme, brand] = map[t] || [t, null];
  d.dataset.theme = theme; if (brand) d.dataset.brand = brand;
  const a = s.getItem("studio.accent"); if (a && /^#[0-9a-f]{3,8}$/i.test(a)) { d.style.setProperty("--studio-accent", a); d.style.setProperty("--primary", a); }
  const r = s.getItem("studio.radius"); if (r === "sharp" || r === "round") d.dataset.radius = r;
} catch (e) {} })();`;

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pt-BR" suppressHydrationWarning>
      <head>
        <link rel="icon" type="image/svg+xml" href="/brand/nexo-studio.svg" />
        <link rel="apple-touch-icon" href="/brand/nexo-studio.svg" />
        <script dangerouslySetInnerHTML={{ __html: bootTheme }} />
      </head>
      <body>{children}</body>
    </html>
  );
}

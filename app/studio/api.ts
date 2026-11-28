"use client";

/** Small fetch helper for the Studio screens (same proxy as the rest of the dashboard). */
export const studioApiBase = (
  process.env.NEXT_PUBLIC_ORCHESTRATOR_API_BASE_URL ?? "/api/orchestrator"
).replace(/\/$/, "");

export class StudioApiError extends Error {
  public constructor(message: string, public readonly status: number, public readonly code?: string) {
    super(message);
  }
}

export async function studioApi<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${studioApiBase}${path}`, {
    cache: "no-store",
    ...init,
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!response.ok) {
    const value = (body && typeof body === "object" ? body : {}) as { message?: string; error?: string; code?: string };
    throw new StudioApiError(value.message ?? value.error ?? `A API respondeu ${response.status}.`, response.status, value.code ?? value.error);
  }
  return body as T;
}

export const jsonBody = (value: unknown): RequestInit["body"] => JSON.stringify(value);

export type StudioWorkspace = {
  id: string;
  name: string;
  color: string | null;
  icon: string | null;
  sortOrder: number;
  collapsed: boolean;
};

/** The subset of an account the Studio board needs (matches RegionalPosition in page.tsx). */
export type StudioAccount = {
  instanceId: string;
  code: string;
  city: string;
  displayName: string;
  workspaceId?: string | null;
  sortOrder?: number;
  accentColor?: string | null;
  enabled: boolean;
  status: string;
  sessionStatus: string;
  phoneNumber: string | null;
  accountName: string | null;
  unreadMessageCount: number;
  contactCount: number;
  eligibleContactCount: number;
  configuredGroupCount: number;
  campaign: { id: string; name: string; status: string } | null;
  progressPercent: number;
};

export const ACCENT_SWATCHES = [
  "#22c55e", "#10b981", "#14b8a6", "#06b6d4", "#3b82f6", "#6366f1",
  "#8b5cf6", "#d946ef", "#ec4899", "#f43f5e", "#f97316", "#eab308",
  "#84cc16", "#64748b",
] as const;

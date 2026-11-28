import { runtimeValue } from "../../lib/runtime-env";
import { demoMode } from "../../lib/demo-api";

export async function GET() {
  const baseUrl = runtimeValue("ORCHESTRATOR_API_BASE_URL") ?? runtimeValue("INTERNAL_API_URL");
  const dashboardBuild = {
    version: process.env.NEXO_BUILD_VERSION ?? "unknown",
    commit: process.env.NEXO_BUILD_COMMIT ?? "unknown",
    builtAt: process.env.NEXO_BUILD_TIMESTAMP ?? "unknown",
    buildId: process.env.NEXO_BUILD_ID ?? "unknown",
  };
  if (demoMode()) return Response.json({ status: "ready", demo: true, dashboard: dashboardBuild, orchestrator: null });
  if (!baseUrl) return Response.json({ status: "not_ready", dashboard: dashboardBuild }, { status: 503 });
  try {
    const response = await fetch(new URL("/health/ready", baseUrl), { cache: "no-store" });
    const orchestrator = response.ok ? await response.json().catch(() => null) : null;
    return Response.json({
      status: response.ok ? "ready" : "not_ready",
      dashboard: dashboardBuild,
      orchestrator: orchestrator && typeof orchestrator === "object" ? (orchestrator as { build?: unknown }).build ?? null : null,
    }, { status: response.ok ? 200 : 503 });
  } catch {
    return Response.json({ status: "not_ready", dashboard: dashboardBuild, orchestrator: null }, { status: 503 });
  }
}

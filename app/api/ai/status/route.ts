import { isDashboardAuthenticated } from "../../../lib/dashboard-auth";
import { runtimeValue } from "../../../lib/runtime-env";
import { demoMode, demoResponse } from "../../../lib/demo-api";

export async function GET(request: Request): Promise<Response> {
  if (demoMode()) return demoResponse(request, ["v1", "ai", "status"]);
  if (!(await isDashboardAuthenticated(request))) return Response.json({ error: "DASHBOARD_AUTH_REQUIRED" }, { status: 401 });
  const baseUrl = runtimeValue("ORCHESTRATOR_API_BASE_URL") ?? runtimeValue("INTERNAL_API_URL");
  const token = runtimeValue("ORCHESTRATOR_API_TOKEN") ?? runtimeValue("API_TOKEN");
  if (!baseUrl || !token) return Response.json({ error: "ORCHESTRATOR_PROXY_NOT_CONFIGURED" }, { status: 503 });
  try {
    const response = await fetch(new URL("/v1/ai/status", `${baseUrl.replace(/\/$/, "")}/`), { headers: { authorization: `Bearer ${token}`, "x-actor-id": "dashboard-admin" }, cache: "no-store" });
    return new Response(response.body, { status: response.status, headers: { "content-type": response.headers.get("content-type") ?? "application/json", "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "ORCHESTRATOR_UNREACHABLE" }, { status: 502 });
  }
}

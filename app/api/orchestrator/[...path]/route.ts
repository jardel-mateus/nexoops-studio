import { isDashboardAuthenticated } from "../../../lib/dashboard-auth";
import { runtimeValue } from "../../../lib/runtime-env";
import { demoMode, demoResponse } from "../../../lib/demo-api";

type RouteContext = { params: Promise<{ path: string[] }> };

function isPublicHealthPath(path: readonly string[]): boolean {
  return path.length >= 1 && (path.join("/") === "health" || path.join("/") === "health/ready" || path.join("/") === "v1/health" || path.join("/") === "v1/health/ready");
}

async function proxy(request: Request, context: RouteContext): Promise<Response> {
  const { path } = await context.params;
  if (demoMode()) return demoResponse(request, path);
  const publicHealth = isPublicHealthPath(path);
  if (!publicHealth && !(await isDashboardAuthenticated(request))) return Response.json({ error: "DASHBOARD_AUTH_REQUIRED" }, { status: 401 });

  const baseUrl = runtimeValue("ORCHESTRATOR_API_BASE_URL") ?? runtimeValue("INTERNAL_API_URL");
  const token = runtimeValue("ORCHESTRATOR_API_TOKEN") ?? runtimeValue("API_TOKEN");
  if (!baseUrl || (!token && !publicHealth)) return Response.json({ error: "ORCHESTRATOR_PROXY_NOT_CONFIGURED" }, { status: 503 });

  const incomingUrl = new URL(request.url);
  const target = new URL(path.map(encodeURIComponent).join("/"), `${baseUrl.replace(/\/$/, "")}/`);
  target.search = incomingUrl.search;
  const headers = new Headers();
  const contentType = request.headers.get("content-type");
  if (token) headers.set("authorization", `Bearer ${token}`);
  headers.set("x-actor-id", "dashboard-admin");
  const range = request.headers.get("range");
  if (range) headers.set("range", range);

  try {
    const requestBody = request.method === "GET" || request.method === "HEAD" ? undefined : await request.text();
    if (requestBody && contentType) headers.set("content-type", contentType);
    const response = await fetch(target, {
      method: request.method,
      headers,
      body: requestBody || undefined,
    });
    // Only successful media responses may be kept by the browser (the
    // orchestrator marks them private + immutable); everything else no-store.
    const upstreamCache = response.headers.get("cache-control") ?? "";
    const cacheable = (response.status === 200 || response.status === 206) && /^private,\s*max-age=\d+/.test(upstreamCache);
    const responseHeaders = new Headers({ "content-type": response.headers.get("content-type") ?? "application/json", "cache-control": cacheable ? upstreamCache : "no-store" });
    // Keep the media safety headers: sender-declared MIME types must never be
    // sniffed or executed on the dashboard origin.
    for (const name of ["accept-ranges", "content-range", "content-length", "content-disposition", "x-content-type-options", "content-security-policy"]) {
      const value = response.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    return new Response(response.body, {
      status: response.status,
      headers: responseHeaders,
    });
  } catch {
    return Response.json({ error: "ORCHESTRATOR_UNREACHABLE" }, { status: 502 });
  }
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const DELETE = proxy;
export const OPTIONS = proxy;

import { isDashboardAuthenticated } from "../../../lib/dashboard-auth";

export async function GET(request: Request) {
  return Response.json({ authenticated: await isDashboardAuthenticated(request) }, { headers: { "cache-control": "no-store" } });
}

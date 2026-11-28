import { createDashboardSession, sessionCookieHeader, verifyDashboardPassword } from "../../../lib/dashboard-auth";

export async function POST(request: Request) {
  let password = "";
  try {
    const body = await request.json() as { password?: unknown };
    password = typeof body.password === "string" ? body.password : "";
  } catch {
    return Response.json({ error: "INVALID_REQUEST" }, { status: 400 });
  }
  if (!(await verifyDashboardPassword(password))) return Response.json({ error: "INVALID_CREDENTIALS" }, { status: 401 });
  const response = Response.json({ authenticated: true });
  response.headers.append("set-cookie", sessionCookieHeader(await createDashboardSession(), request));
  return response;
}

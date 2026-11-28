import { clearSessionCookieHeader } from "../../../lib/dashboard-auth";

export async function POST() {
  const response = Response.json({ authenticated: false });
  response.headers.append("set-cookie", clearSessionCookieHeader());
  return response;
}

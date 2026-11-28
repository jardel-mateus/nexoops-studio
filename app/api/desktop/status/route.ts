import { runtimeValue } from "../../../lib/runtime-env";

export async function GET() {
  return Response.json({ desktop: runtimeValue("NEXO_DESKTOP_MODE") === "true" }, { headers: { "cache-control": "no-store" } });
}

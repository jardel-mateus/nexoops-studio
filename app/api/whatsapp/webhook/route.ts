/** Baileys uses its authenticated WebSocket; a public Graph webhook is not part of this deployment. */
export async function GET() {
  return Response.json({ error: "LEGACY_GRAPH_API_RETIRED" }, { status: 410 });
}

export async function POST() {
  return Response.json({ error: "LEGACY_GRAPH_API_RETIRED" }, { status: 410 });
}

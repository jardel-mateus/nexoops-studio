/**
 * Retired intentionally: accepting Graph API tokens here would bypass the authenticated,
 * auditable Baileys connection flow at /api/orchestrator/v1/instances/:id/connect.
 */
export async function POST() {
  return Response.json({ error: "LEGACY_GRAPH_API_RETIRED", message: "Conecte a conta pelo slot regional e escaneie o QR Code." }, { status: 410 });
}

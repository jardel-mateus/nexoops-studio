/** No direct test-send path: all outbound messages must be consent-checked, checkpointed and audited. */
export async function POST() {
  return Response.json({ error: "LEGACY_GRAPH_API_RETIRED", message: "Crie uma operação confirmada no dashboard." }, { status: 410 });
}

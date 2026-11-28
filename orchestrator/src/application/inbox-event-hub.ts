export type InboxEvent = {
  instanceId: string;
  kind: "messages" | "read-state";
  revision: number;
  at: string;
};

type Listener = (event: InboxEvent) => void;

/**
 * Process-local fan-out for the live inbox stream. The database remains the
 * source of truth; this hub only tells connected dashboards to refetch the
 * account-scoped projection after Baileys has persisted an event.
 */
export class InboxEventHub {
  private readonly listeners = new Set<Listener>();
  private revision = 0;

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public publish(input: Omit<InboxEvent, "revision" | "at">): void {
    const event: InboxEvent = {
      ...input,
      revision: ++this.revision,
      at: new Date().toISOString(),
    };
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // A disconnected browser must never break the WhatsApp ingest path.
      }
    }
  }
}

export class DomainError extends Error {
  public constructor(message: string, public readonly code: string, public readonly retryable = false) {
    super(message);
    this.name = this.constructor.name;
  }
}

export class LeaseUnavailableError extends DomainError {
  public constructor(instanceId: string) {
    super(`A instância ${instanceId} pertence a outra réplica ativa.`, "INSTANCE_LEASE_UNAVAILABLE", true);
  }
}

export class SessionUnavailableError extends DomainError {
  public constructor(instanceId: string) {
    super(`A sessão ${instanceId} não está pronta para envio.`, "SESSION_UNAVAILABLE", true);
  }
}

export class AmbiguousTransportError extends DomainError {
  public constructor(message: string) {
    super(message, "TRANSPORT_AMBIGUOUS", false);
  }
}

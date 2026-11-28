export function isSessionEventOwnedByCurrent(input: {
  sessionIsCurrent: boolean;
  eventGeneration: number;
  currentGeneration: number;
  eventAccountIdentity: string;
  currentAccountIdentity: string;
  socketAccountIdentity: string;
  isStopping: boolean;
}): boolean {
  return input.sessionIsCurrent &&
    !input.isStopping &&
    input.eventGeneration === input.currentGeneration &&
    input.eventAccountIdentity === input.currentAccountIdentity &&
    input.currentAccountIdentity === input.socketAccountIdentity;
}

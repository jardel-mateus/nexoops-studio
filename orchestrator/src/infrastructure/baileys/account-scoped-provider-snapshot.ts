/** Returns whether a legacy provider snapshot may be updated by this account. */
export function canUpdateProviderSnapshot(
  existingOwner: string | null | undefined,
  currentOwner: string,
): boolean {
  return !existingOwner || existingOwner === currentOwner;
}

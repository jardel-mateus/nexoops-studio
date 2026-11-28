/** Reads server-side Node/Docker variables without shipping them to the client. */
export function runtimeValue(name: string): string | undefined {
  const nodeBindings = typeof process === "undefined" ? undefined : process.env;
  return nodeBindings?.[name]?.trim() || undefined;
}

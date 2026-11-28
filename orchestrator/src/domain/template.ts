import type { RecipientTemplateContext } from "./types.js";

const tokenPattern = /{{\s*([a-zA-Z][a-zA-Z0-9_.-]*)\s*}}/g;
export const GROUP_TEMPLATE_TOKENS = ["cidade", "regiao", "slot", "grupo", "link"] as const;
export type GroupTemplateToken = (typeof GROUP_TEMPLATE_TOKENS)[number];
export type GroupTemplateContext = Record<GroupTemplateToken, string>;

export function interpolateTemplate(template: string, context: RecipientTemplateContext): string {
  const variables: Record<string, string> = {
    firstName: context.firstName?.trim() || "",
    phoneE164: context.phoneE164,
    locale: context.locale ?? "",
    ...Object.fromEntries(
      Object.entries(context.metadata).map(([key, value]) => [key, value == null ? "" : String(value)]),
    ),
  };

  return template.replace(tokenPattern, (_match, rawKey: string) => variables[rawKey] ?? "");
}

export function extractTemplateTokens(template: string): readonly string[] {
  return [...new Set([...template.matchAll(tokenPattern)].map((match) => match[1]).filter((value): value is string => Boolean(value)))];
}

export function invalidGroupTemplateTokens(template: string): readonly string[] {
  const allowed = new Set<string>(GROUP_TEMPLATE_TOKENS);
  return extractTemplateTokens(template).filter((token) => !allowed.has(token));
}

export function renderGroupTemplate(template: string, context: GroupTemplateContext): string {
  return template.replace(tokenPattern, (_match, rawKey: string) => {
    if (!GROUP_TEMPLATE_TOKENS.includes(rawKey as GroupTemplateToken)) return "";
    return context[rawKey as GroupTemplateToken];
  });
}

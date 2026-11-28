import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, stat } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { extractTemplateTokens } from "../../domain/template.js";
import { DomainError } from "../../domain/errors.js";

export type TextRewriteStatus = {
  available: boolean;
  loading: boolean;
  loaded: boolean;
  model: string;
  runtime: string;
  modelSizeBytes: number | null;
  loadMs: number | null;
  lastInferenceMs: number | null;
  error: string | null;
};

export interface TextRewriteProvider {
  rewrite(template: string, variationSeed: string): Promise<string>;
  generate(brief: string): Promise<string>;
  status(): TextRewriteStatus;
}

export class TextRewriteUnavailableError extends DomainError {
  public constructor(
    message = "A IA local está carregando ou indisponível temporariamente.",
  ) {
    super(message, "TEXT_REWRITE_UNAVAILABLE", true);
  }
}

export class TextRewriteNoAlternativeError extends DomainError {
  public constructor(
    message = "A IA local não encontrou uma reescrita diferente que preserve os dados.",
  ) {
    super(message, "AI_NO_ALTERNATIVE", false);
  }
}

type GeneratedMessage = { role?: string; content?: unknown };
type GenerationResult = { generated_text?: string | GeneratedMessage[] };
type TextGenerator = (
  input: string | GeneratedMessage[],
  options: Record<string, unknown>,
) => Promise<GenerationResult[]>;
type TransformersModule = {
  env: {
    allowRemoteModels: boolean;
    allowLocalModels: boolean;
    useFSCache: boolean;
  };
  pipeline: (
    task: "text-generation",
    model: string,
    options: Record<string, unknown>,
  ) => Promise<TextGenerator>;
};

function hasSameTokens(original: string, candidate: string): boolean {
  const originalTokens = [...extractTemplateTokens(original)].sort();
  const candidateTokens = [...extractTemplateTokens(candidate)].sort();
  return (
    originalTokens.length === candidateTokens.length &&
    originalTokens.every((token, index) => token === candidateTokens[index])
  );
}

function hasSameProtectedFragments(
  original: string,
  candidate: string,
): boolean {
  const fragments = original.match(/https?:\/\/[^\s)]+|R\$\s?\d[\d.,]*|\b\d[\d.,]*/gi) ?? [];
  return fragments.every((fragment) => candidate.includes(fragment));
}

function hasProtectedFacts(original: string, candidate: string): boolean {
  const fragments = [
    ...(original.match(/https?:\/\/[^\s)]+|R\$\s?\d[\d.,]*|\b\d[\d.,]*/gi) ?? []),
    ...extractTemplateTokens(original).map((token) => `{{${token}}}`),
  ];
  return fragments.every((fragment) => candidate.includes(fragment));
}

function normalizedLiteral(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("pt-BR");
}

function hasBriefFacts(brief: string, candidate: string): boolean {
  const normalizedCandidate = normalizedLiteral(candidate);
  const lines = brief.split(/\r?\n/);
  const requiredLiteralFields = lines
    .filter((line) => !/^\s*tom\s*:/i.test(line))
    .map((line) => {
      const separator = line.indexOf(":");
      return separator >= 0 ? line.slice(separator + 1).trim() : line.trim();
    })
    .filter(Boolean);
  return requiredLiteralFields.every((field) => {
    const normalizedField = normalizedLiteral(field);
    if (/https?:\/\/|\{\{[a-z][a-z0-9_.-]*\}\}|R\$|\b\d[\d.,]*/i.test(field))
      return hasProtectedFacts(field, candidate);
    return normalizedCandidate.includes(normalizedField);
  });
}

function restoreProtectedFragments(
  original: string,
  candidate: string,
): string {
  const originalTokens = new Set(extractTemplateTokens(original));
  const normalizedCandidate = candidate.replace(/\[\[\s*([a-zA-Z][a-zA-Z0-9_.-]*)\s*\]\]/g, (match, token: string) =>
    originalTokens.has(token) ? `{{${token}}}` : match,
  );
  const required = [
    ...(original.match(/https?:\/\/[^\s)]+|R\$\s?\d[\d.,]*|\b\d[\d.,]*/gi) ?? []),
    ...extractTemplateTokens(original).map((token) => `{{${token}}}`),
  ];
  const missing = required.filter(
    (fragment, index) =>
      required.indexOf(fragment) === index &&
      (fragment.startsWith("{{")
        ? !normalizedCandidate.includes(fragment)
        : !normalizedCandidate.includes(fragment)),
  );
  const safeFragments = missing.map((fragment) =>
    fragment.startsWith("{{")
      ? fragment
      : fragment,
  );
  return safeFragments.length > 0
    ? `${normalizedCandidate.trim()}\n${safeFragments.join(" ")}`.trim()
    : normalizedCandidate.trim();
}

function hasUnsupportedInventedClaim(candidate: string, source = ""): boolean {
  const supplied = normalizedLiteral(source);
  const claims = [
    "frete", "estoque", "desconto", "garantia", "entrega", "prazo",
    "exclusiv", "dispon[ií]vel", "oferta\\s+especial", "brinde", "pedido",
    "confirmad", "pagament", "compr", "aprovad", "recebid",
  ];
  return claims.some((claim) => {
    const expression = new RegExp(`\\b${claim}\\w*\\b`, "i");
    const match = candidate.match(expression)?.[0];
    return Boolean(match && !supplied.includes(normalizedLiteral(match)));
  });
}

function unwrapQuotedMessage(candidate: string): string {
  const match = candidate.match(/["“]([\s\S]{1,4096}?)["”]/);
  return match?.[1]?.trim() || candidate.trim();
}

function extractText(result: GenerationResult | undefined): string {
  if (!result) return "";
  if (typeof result.generated_text === "string")
    return result.generated_text.trim();
  const messages = result.generated_text;
  if (!Array.isArray(messages)) return "";
  const assistant = [...messages]
    .reverse()
    .find((message) => message.role === "assistant");
  return typeof assistant?.content === "string" ? assistant.content.trim() : "";
}

/**
 * Small instruction-tuned models often add a presentational lead-in even when
 * asked not to.  Keep only the final paragraph produced by the model; this is
 * a removal of an assistant wrapper, never a synthesized fallback message.
 */
function extractCandidate(result: GenerationResult | undefined): string {
  const content = extractText(result).replace(/^assistant\s*:\s*/i, "").trim();
  const quoted = content.match(/["“]([\s\S]{1,4096}?)["”]/);
  if (quoted?.[1]?.trim()) return quoted[1].trim();
  const paragraphs = content
    .split(/\r?\n\s*\r?\n/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);
  const dataIndex = paragraphs.findIndex((paragraph) =>
    extractTemplateTokens(paragraph).length > 0 || /https?:\/\/[^\s)]+|\b\d[\d.,]*/i.test(paragraph),
  );
  const dataParagraph = dataIndex >= 0
    ? paragraphs.slice(dataIndex).join("\n")
    : paragraphs.at(-1) ?? content;
  return unwrapQuotedMessage(dataParagraph);
}

function removeInventedMarkers(candidate: string): string {
  return candidate
    .replace(/\[(?:url|link|c[oó]digo|sku)\]/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.!?;:])/g, "$1")
    .trim();
}

const connectorWords = new Set([
  "a", "ao", "as", "às", "com", "da", "das", "de", "do", "dos", "e", "em", "na", "nas", "no", "nos", "o", "os", "para", "por", "uma", "um", "você", "voce", "sua", "seu", "sua", "seus", "suas", "hoje", "agora", "confira", "aproveite", "aproveita", "custa", "tem", "é", "esta", "está", "aqui", "veja", "olha", "r", "olá", "ola",
]);
const safeEquivalents = new Map<string, string[]>([
  ["oferta", ["promocao"]],
  ["promocao", ["oferta"]],
  ["confira", ["veja"]],
  ["veja", ["confira", "olha"]],
  ["olha", ["veja", "confira"]],
  ["novidade", ["noticia", "novo"]],
  ["noticia", ["novidade"]],
  ["temos", ["tem", "tema"]],
  ["tem", ["temos"]],
  ["uso", ["use", "utilize", "utilizar"]],
  ["acompanha", ["acompanhe", "acompanhar", "acompanhado"]],
  ["informacoes", ["informacao"]],
]);
const genericRewriteWords = new Set([
  "ainda", "pode", "ser", "atraves", "ouvir", "boa", "mensagem", "versao", "nova",
]);

function normalizeWord(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("pt-BR");
}

function words(value: string): string[] {
  return value.match(/[\p{L}\p{N}]+/gu)?.map(normalizeWord) ?? [];
}

function lexicalStem(value: string): string {
  return normalizeWord(value).replace(/(mente|ções|ção|adas|ados|ada|ado|ando|endo|indo|es|os|as|s|a)$/u, "");
}

function meaningfulTerms(value: string): string[] {
  return [...new Set(words(value).filter((word) => word.length > 1 && !connectorWords.has(word)))];
}

function briefingFacts(value: string): string {
  return value
    .split(/\r?\n/)
    .filter((line) => !/^\s*tom\s*:/i.test(line))
    .map((line) => line.replace(/^[^:\n]{1,48}:\s*/, "").trim())
    .filter(Boolean)
    .join(" ");
}

function briefingFieldValues(value: string): string[] {
  return value
    .split(/\r?\n/)
    .filter((line) => !/^\s*tom\s*:/i.test(line))
    .map((line) => line.replace(/^[^:\n]{1,48}:\s*/, "").trim())
    .filter(Boolean);
}

function briefField(brief: string, label: RegExp): string {
  const line = brief.split(/\r?\n/).find((entry) => label.test(entry));
  if (!line) return "";
  const separator = line.indexOf(":");
  return separator >= 0 ? line.slice(separator + 1).trim() : line.trim();
}

function normalizeNumericValue(value: string): string {
  const raw = value.replace(/[^\d.,]/g, "");
  if (!raw) return "";
  const comma = raw.lastIndexOf(",");
  const dot = raw.lastIndexOf(".");
  let integer = raw;
  let fraction = "";
  const decimalIndex = comma >= 0 && (dot < 0 || comma > dot)
    ? comma
    : dot >= 0 && (comma < 0 || dot > comma) && raw.length - dot - 1 <= 2
      ? dot
      : -1;
  if (decimalIndex >= 0) {
    integer = raw.slice(0, decimalIndex);
    fraction = raw.slice(decimalIndex + 1);
  }
  integer = integer.replace(/[.,]/g, "").replace(/^0+(?=\d)/, "") || "0";
  return `${integer}.${fraction.padEnd(2, "0").slice(0, 2)}`;
}

function hasEquivalentPrice(brief: string, candidate: string): boolean {
  const priceLine = briefField(brief, /^\s*pre[cç]o\s*:/i);
  if (!priceLine) return true;
  const sourceValue = priceLine.match(/\d[\d.,]*/)?.[0];
  if (!sourceValue) return true;
  const expected = normalizeNumericValue(sourceValue);
  return (candidate.match(/\d[\d.,]*/g) ?? [])
    .some((value) => normalizeNumericValue(value) === expected);
}

function hasProductFact(brief: string, candidate: string): boolean {
  const product = briefField(brief, /^\s*(assunto\/produto|produto|assunto)\s*:/i);
  if (!product) return true;
  const candidateTerms = new Set(meaningfulTerms(candidate));
  const productTerms = meaningfulTerms(product);
  return productTerms.some((term) =>
    candidateTerms.has(term) ||
    [...candidateTerms].some((candidateTerm) => lexicalStem(candidateTerm) === lexicalStem(term)),
  );
}

function hasBriefProtectedFacts(brief: string, candidate: string): boolean {
  const urls = brief.match(/https?:\/\/[^\s)]+/gi) ?? [];
  if (!urls.every((url) => candidate.includes(url))) return false;
  const codes = brief.match(/(?:c[oó]digo|sku|ref(?:er[eê]ncia)?)\s*[:#-]\s*([A-Za-z0-9][A-Za-z0-9._/-]*)/gi) ?? [];
  if (!codes.every((entry) => candidate.toLocaleLowerCase("pt-BR").includes(entry.split(/[:#-]/).at(-1)?.trim().toLocaleLowerCase("pt-BR") ?? ""))) return false;
  if (!hasEquivalentPrice(brief, candidate) || !hasProductFact(brief, candidate)) return false;
  return hasSameTokens(briefingFacts(brief), candidate);
}

/**
 * The embedded 0.5B model can omit a short product/detail while composing.
 * Complete only from facts explicitly supplied by the operator; never add a
 * generated claim or a synthetic template when the model did not provide a
 * safe candidate.
 */
function completeBriefFacts(brief: string, candidate: string): string {
  const candidateWords = new Set(words(candidate));
  const missingFields = briefingFieldValues(brief).filter((field) =>
    meaningfulTerms(field).some((term) => {
      if (candidateWords.has(term)) return false;
      if ((safeEquivalents.get(term) ?? []).some((equivalent) => candidateWords.has(equivalent))) return false;
      return ![...candidateWords].some((candidateTerm) => lexicalStem(candidateTerm) === lexicalStem(term));
    }),
  );
  return missingFields.length > 0
    ? `${candidate.trim()}\n${missingFields.join(" · ")}`.trim()
    : candidate.trim();
}

function extractKnownStructuredFacts(brief: string, candidate: string): string {
  const json = candidate.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  if (!json.startsWith("{") || !json.endsWith("}")) return candidate;
  try {
    const parsed = JSON.parse(json) as Record<string, unknown>;
    const sourceWords = new Set(words(briefingFacts(brief)));
    const values = Object.values(parsed)
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      .map((value) => value.trim())
      .filter((value) => meaningfulTerms(value).length > 0)
      .filter((value) => meaningfulTerms(value).every((term) =>
        sourceWords.has(term) ||
        (safeEquivalents.get(term) ?? []).some((equivalent) => sourceWords.has(equivalent)) ||
        [...sourceWords].some((sourceTerm) => lexicalStem(sourceTerm) === lexicalStem(term)),
      ));
    return values.join(" · ") || candidate;
  } catch {
    return candidate;
  }
}

function sanitizeCandidateToKnownWords(source: string, candidate: string): string {
  const sourceWords = new Set(words(source));
  const allowedWords = new Set([
    ...sourceWords,
    ...connectorWords,
    ...genericRewriteWords,
    ...safeEquivalents.keys(),
    ...[...safeEquivalents.values()].flat(),
  ]);
  const candidateWords = words(candidate);
  const hasKnownFact = candidateWords.some((word) =>
    sourceWords.has(word) ||
    [...sourceWords].some((sourceWord) => lexicalStem(sourceWord) === lexicalStem(word)),
  );
  if (!hasKnownFact) return "";
  return candidate
    .replace(/[\p{L}\p{N}]+/gu, (word) =>
      allowedWords.has(normalizeWord(word)) ? word : "",
    )
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/([,.!?;:])\s*([,.!?;:])/g, "$1")
    .trim();
}

function isFaithfulVariation(
  source: string,
  candidate: string,
  requireVariation = true,
): boolean {
  const candidateTerms = new Set(words(candidate));
  const sourceTerms = new Set(words(source));
  const required = meaningfulTerms(source);
  if (requireVariation && normalizeComparable(candidate) === normalizeComparable(source))
    return false;
  if (!required.every((term) => {
    if (candidateTerms.has(term)) return true;
    if ((safeEquivalents.get(term) ?? []).some((equivalent) => candidateTerms.has(equivalent))) return true;
    return [...candidateTerms].some((candidateTerm) => lexicalStem(candidateTerm) === lexicalStem(term));
  })) return false;
  return [...candidateTerms].every((term) =>
    sourceTerms.has(term) || connectorWords.has(term) || genericRewriteWords.has(term) ||
    [...safeEquivalents.values()].some((values) => values.includes(term)) ||
    [...sourceTerms].some((sourceTerm) => lexicalStem(sourceTerm) === lexicalStem(term)),
  );
}

function normalizeComparable(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("pt-BR");
}

/** Embedded CPU provider. Transformers.js runs ONNX in this Node process; no Ollama/LM Studio/API is required. */
export class EmbeddedTextRewriteProvider implements TextRewriteProvider {
  private generator: TextGenerator | null = null;
  private loading: Promise<void> | null = null;
  private state: TextRewriteStatus;

  public constructor(
    private readonly model: string,
    private readonly modelDirectory: string,
    private readonly dtype: "q4f16" | "q4" | "q8" = "q4f16",
    private readonly expectedModelSha256 = "",
    private readonly logger?: {
      info: (payload: unknown, message: string) => void;
      warn: (payload: unknown, message: string) => void;
    },
  ) {
    this.state = {
      available: false,
      loading: false,
      loaded: false,
      model,
      runtime: "Transformers.js + ONNX Runtime (CPU)",
      modelSizeBytes: null,
      loadMs: null,
      lastInferenceMs: null,
      error: null,
    };
  }

  public status(): TextRewriteStatus {
    return { ...this.state };
  }

  public async initialize(): Promise<void> {
    if (this.generator) return;
    if (this.loading) return this.loading;
    this.state = { ...this.state, loading: true, error: null };
    this.loading = this.load().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  public async rewrite(
    template: string,
    _variationSeed: string,
  ): Promise<string> {
    if (!template.trim()) throw new Error("O texto não pode estar vazio.");
    await this.initialize();
    if (!this.generator)
      throw new TextRewriteUnavailableError(this.state.error ?? undefined);
    try {
      const startedAt = performance.now();
      const placeholders = extractTemplateTokens(template);
      const placeholderInstruction = placeholders.length > 0
        ? ` mantendo literalmente os placeholders ${placeholders.map((token) => `{{${token}}}`).join(", ")}`
        : "";
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const messages: GeneratedMessage[] = [
          {
            role: "system",
            content:
              `Reescreva esta mensagem em português brasileiro, mudando a ordem das palavras.${placeholderInstruction}. Preserve cada número e URL. Não escreva {{url}} nem outros placeholders. Não invente palavras ou fatos. Retorne somente a mensagem reescrita, sem explicação, título ou markdown.`,
          },
          {
            role: "user",
            content: attempt === 0
              ? template
              : `${template}\n\nA tentativa anterior ficou igual ou inválida. Use uma formulação claramente diferente, preservando todos os fatos, números, URLs e placeholders.`,
          },
        ];
        const result = await this.generator(messages, {
          max_new_tokens: 64,
          do_sample: true,
          temperature: 0.7,
          top_p: 0.9,
          return_full_text: false,
        });
        this.logger?.info(
          { model: this.model, operation: "rewrite_raw_output", rawOutput: result[0] },
          "saída bruta da IA local",
        );
        const candidate = restoreProtectedFragments(template, extractCandidate(result[0]));
        if (
          candidate && candidate.length <= 4_096 &&
          !hasUnsupportedInventedClaim(candidate, template) &&
          hasSameTokens(template, candidate) &&
          hasProtectedFacts(template, candidate) &&
          normalizeComparable(template) !== normalizeComparable(candidate)
        ) {
          this.state = { ...this.state, lastInferenceMs: Math.round(performance.now() - startedAt) };
          this.logger?.info({ model: this.model, durationMs: this.state.lastInferenceMs, operation: "rewrite" }, "inferência local concluída");
          return candidate;
        }
      }
      this.state = { ...this.state, lastInferenceMs: Math.round(performance.now() - startedAt) };
      throw new TextRewriteNoAlternativeError();
    } catch (error) {
      if (error instanceof TextRewriteUnavailableError || error instanceof TextRewriteNoAlternativeError) throw error;
      throw new TextRewriteUnavailableError(
        "A IA local não conseguiu gerar uma sugestão agora.",
      );
    }
  }

  public async generate(brief: string): Promise<string> {
    if (!brief.trim()) throw new Error("O briefing não pode estar vazio.");
    await this.initialize();
    if (!this.generator)
      throw new TextRewriteUnavailableError(this.state.error ?? undefined);
    const facts = briefingFacts(brief);
    const messages: GeneratedMessage[] = [
      {
        role: "system",
        content:
          "Crie um anúncio curto, natural e convincente em português brasileiro a partir do briefing. Preserve o assunto/produto (ou uma referência semântica inequívoca), o preço com valor equivalente, URLs, códigos e placeholders exatamente. Use o tom solicitado para orientar a linguagem e crie vocabulário normal de publicidade. Não invente frete, desconto, estoque, prazo, garantia, brinde, disponibilidade ou qualquer outra condição que não esteja no briefing. Retorne somente o anúncio, sem introdução, explicação ou lista de campos.",
      },
      { role: "user", content: brief.trim() },
    ];
    try {
      const startedAt = performance.now();
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const attemptMessages = attempt === 0
          ? messages
          : [
              ...messages,
              {
                role: "user",
                content: "A resposta anterior não passou na checagem de segurança. Gere outra versão curta e natural: mantenha produto/assunto, preço equivalente, URL, códigos e placeholders do briefing e remova qualquer condição inventada.",
              },
            ];
        const result = await this.generator(attemptMessages, {
          max_new_tokens: 64,
          do_sample: true,
          temperature: 0.7,
          top_p: 0.9,
          return_full_text: false,
        });
        this.logger?.info(
          { model: this.model, operation: "generate_raw_output", rawOutput: result[0] },
          "saída bruta da IA local",
        );
        const candidate = restoreProtectedFragments(
          facts,
          removeInventedMarkers(extractCandidate(result[0])),
        );
        if (
          candidate && candidate.length <= 4_096 &&
          !hasUnsupportedInventedClaim(candidate, brief) &&
          !/\[\[\s*link\s*\]\]/i.test(candidate) &&
          hasSameTokens(facts, candidate) &&
          hasProtectedFacts(facts, candidate) &&
          hasBriefProtectedFacts(brief, candidate)
        ) {
          this.state = { ...this.state, lastInferenceMs: Math.round(performance.now() - startedAt) };
          this.logger?.info({ model: this.model, durationMs: this.state.lastInferenceMs, operation: "generate" }, "inferência local concluída");
          return candidate;
        }
      }
      this.state = { ...this.state, lastInferenceMs: Math.round(performance.now() - startedAt) };
      throw new TextRewriteUnavailableError("A geração local não preservou os dados do briefing.");
    } catch (error) {
      if (error instanceof TextRewriteUnavailableError) throw error;
      throw new TextRewriteUnavailableError(
        "A IA local não conseguiu gerar o anúncio agora.",
      );
    }
  }

  private async load(): Promise<void> {
    const startedAt = performance.now();
    try {
      await mkdir(this.modelDirectory, { recursive: true });
      const transformers = (await import(
        "@huggingface/transformers"
      )) as unknown as TransformersModule;
      // The production image must be self-contained: a missing/corrupt model is an explicit AI error, never a remote download.
      transformers.env.allowRemoteModels = false;
      transformers.env.allowLocalModels = true;
      transformers.env.useFSCache = true;
      const localModelPath = join(this.modelDirectory, this.model);
      this.generator = await transformers.pipeline(
        "text-generation",
        localModelPath,
        {
          dtype: this.dtype,
          cache_dir: this.modelDirectory,
        },
      );
      await this.verifyModelChecksum();
      const modelFile = join(
        this.modelDirectory,
        this.model,
        "onnx",
        `model_${this.dtype}.onnx`,
      );
      this.state = {
        ...this.state,
        available: true,
        loading: false,
        loaded: true,
        modelSizeBytes: (await stat(modelFile)).size,
        loadMs: Math.round(performance.now() - startedAt),
        error: null,
      };
      this.logger?.info(
        {
          model: this.model,
          directory: this.modelDirectory,
          dtype: this.dtype,
        },
        "modelo local de reescrita carregado",
      );
    } catch (error) {
      this.generator = null;
      this.state = {
        ...this.state,
        available: false,
        loading: false,
        loaded: false,
        modelSizeBytes: null,
        loadMs: Math.round(performance.now() - startedAt),
        error:
          error instanceof Error
            ? error.message.slice(0, 240)
            : "falha ao carregar modelo local",
      };
      this.logger?.warn(
        { error, model: this.model },
        "modelo local de reescrita indisponível; produto segue sem IA",
      );
    }
  }

  private async verifyModelChecksum(): Promise<void> {
    if (!this.expectedModelSha256) return;
    const modelFile = join(
      this.modelDirectory,
      this.model,
      "onnx",
      `model_${this.dtype}.onnx`,
    );
    const hash = createHash("sha256");
    await new Promise<void>((resolve, reject) => {
      const stream = createReadStream(modelFile);
      stream.on("data", (chunk: string | Buffer) => hash.update(chunk));
      stream.on("error", reject);
      stream.on("end", resolve);
    });
    const actual = hash.digest("hex").toLowerCase();
    if (actual !== this.expectedModelSha256.toLowerCase()) {
      throw new Error(
        `checksum SHA-256 do modelo local não confere (esperado ${this.expectedModelSha256}, recebido ${actual})`,
      );
    }
  }
}

/** Explicit fallback for tests or installations where the model volume is intentionally absent. */
export class NoopProvider implements TextRewriteProvider {
  public constructor(private readonly model = "embedded-unavailable") {}

  public status(): TextRewriteStatus {
    return {
      available: false,
      loading: false,
      loaded: false,
      model: this.model,
      runtime: "indisponível",
      modelSizeBytes: null,
      loadMs: null,
      lastInferenceMs: null,
      error: null,
    };
  }

  public async rewrite(
    _template: string,
    _variationSeed: string,
  ): Promise<string> {
    throw new TextRewriteUnavailableError();
  }

  public async generate(_brief: string): Promise<string> {
    throw new TextRewriteUnavailableError();
  }
}

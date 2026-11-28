import type { PrismaClient } from "@prisma/client";
import { DomainError } from "../domain/errors.js";
import type { SalesService } from "./sales-service.js";
import type { AiConfig, StudioSettingsService } from "./studio-settings-service.js";

/**
 * Local open-source AI through Ollama (runs in the Studio Docker stack, on the
 * GPU when available). Nothing leaves the machine.
 */

type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type AiStatus = {
  reachable: boolean;
  /** True when the service started without the GPU and the AI was paused to protect the PC. */
  noGpu: boolean;
  model: string;
  modelInstalled: boolean;
  installedModels: string[];
  pulling: { status: string; completed: number; total: number } | null;
  error: string | null;
};

export const SUGGESTED_MODELS: ReadonlyArray<{ id: string; label: string; size: string; note: string }> = [
  { id: "qwen2.5:7b", label: "Qwen 2.5 7B", size: "4,7 GB", note: "Recomendado: ótimo em português, rápido na RTX 3060." },
  { id: "llama3.1:8b", label: "Llama 3.1 8B", size: "4,9 GB", note: "Boa alternativa, um pouco mais formal." },
  { id: "gemma2:9b", label: "Gemma 2 9B", size: "5,4 GB", note: "Respostas mais elaboradas, um pouco mais lento." },
  { id: "qwen2.5:3b", label: "Qwen 2.5 3B", size: "1,9 GB", note: "Para computadores sem placa de vídeo." },
];

export class StudioAiService {
  private pulling: AiStatus["pulling"] = null;

  public constructor(
    private readonly db: PrismaClient,
    private readonly settings: StudioSettingsService,
    private readonly sales: SalesService,
  ) {}

  public async status(): Promise<AiStatus> {
    const config = await this.settings.getAi();
    try {
      const response = await fetch(new URL("/api/tags", config.baseUrl), { signal: AbortSignal.timeout(4_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as { models?: Array<{ name: string; model?: string }> };
      const installed = (body.models ?? []).map((model) => model.name);
      const wanted = config.model.includes(":") ? config.model : `${config.model}:latest`;
      return { reachable: true, model: config.model, modelInstalled: installed.includes(wanted) || installed.includes(config.model), installedModels: installed, pulling: this.pulling, error: null, noGpu: this.cpuFallback };
    } catch (error) {
      return { reachable: false, model: config.model, modelInstalled: false, installedModels: [], pulling: this.pulling, error: error instanceof Error ? error.message : "indisponível", noGpu: this.cpuFallback };
    }
  }

  /** Starts downloading a model in the background; progress shows up in status(). */
  public async pull(model?: string): Promise<{ started: boolean }> {
    const config = await this.settings.getAi();
    const name = model?.trim() || config.model;
    if (this.pulling) return { started: false };
    this.pulling = { status: "iniciando", completed: 0, total: 0 };
    void (async () => {
      try {
        const response = await fetch(new URL("/api/pull", config.baseUrl), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: name, stream: true }),
        });
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.trim()) continue;
            const event = JSON.parse(line) as { status?: string; completed?: number; total?: number; error?: string };
            if (event.error) throw new Error(event.error);
            this.pulling = { status: event.status ?? "baixando", completed: event.completed ?? this.pulling?.completed ?? 0, total: event.total ?? this.pulling?.total ?? 0 };
          }
        }
        if (model) await this.settings.setAi({ model: name });
      } catch (error) {
        this.pulling = { status: `erro: ${error instanceof Error ? error.message : "falha"}`, completed: 0, total: 0 };
        setTimeout(() => { this.pulling = null; }, 15_000);
        return;
      }
      this.pulling = null;
      void this.warmUp();
    })();
    return { started: true };
  }

  /**
   * Downloads the configured model automatically while the AI module is on.
   * Safe to call often: it does nothing when the model is installed, a
   * download is running, or the AI service is unreachable.
   */
  public async ensureModel(): Promise<void> {
    if (this.pulling && !this.pulling.status.startsWith("erro")) return;
    const modules = await this.settings.getModules();
    if (!modules.ai) return;
    const status = await this.status();
    if (!status.reachable) return;
    if (status.modelInstalled) {
      // Never (re)load while the service is known to be running without the GPU.
      if (this.cpuFallback && (await this.checkGpu()) !== "GPU") return;
      await this.warmUp();
      return;
    }
    this.pulling = null;
    await this.pull();
  }

  /** Set when Ollama started without the GPU: running a 7B model on the CPU freezes the PC. */
  private cpuFallback = false;

  /**
   * After a container restart Ollama may miss the GPU (WSL driver init race)
   * and silently load the model on the CPU. Detect it and unload right away.
   */
  public async checkGpu(): Promise<"GPU" | "CPU" | "NOT_LOADED" | "UNREACHABLE"> {
    const config = await this.settings.getAi();
    const running = await fetch(new URL("/api/ps", config.baseUrl), { signal: AbortSignal.timeout(5_000) })
      .then((response) => response.json() as Promise<{ models?: Array<{ name: string; size: number; size_vram: number }> }>)
      .catch(() => null);
    if (!running) return "UNREACHABLE";
    const model = running.models?.find((item) => item.name === config.model || item.name === `${config.model}:latest`);
    if (!model) return "NOT_LOADED";
    if (model.size_vram >= model.size * 0.9) {
      this.cpuFallback = false;
      return "GPU";
    }
    this.cpuFallback = true;
    await fetch(new URL("/api/generate", config.baseUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: config.model, prompt: "", keep_alive: 0 }),
      signal: AbortSignal.timeout(30_000),
    }).catch(() => undefined);
    this.warmedModel = null;
    return "CPU";
  }

  /** "Tentar de novo": clears the CPU-fallback block and loads the model again. */
  public async retryGpu(): Promise<"GPU" | "CPU" | "NOT_LOADED" | "UNREACHABLE"> {
    this.cpuFallback = false;
    this.warmedModel = null;
    await this.warmUp();
    return this.checkGpu();
  }

  private warmedModel: string | null = null;
  /** Loads the model into GPU memory ahead of the first customer (first load can take minutes). */
  private async warmUp(): Promise<void> {
    const config = await this.settings.getAi();
    if (this.warmedModel === config.model) {
      // Still loaded? `ps` lists running models; reload only when it was evicted.
      const running = await fetch(new URL("/api/ps", config.baseUrl), { signal: AbortSignal.timeout(4_000) })
        .then((response) => response.json() as Promise<{ models?: Array<{ name: string }> }>)
        .catch(() => null);
      if (running?.models?.some((model) => model.name === config.model || model.name === `${config.model}:latest`)) return;
    }
    await fetch(new URL("/api/generate", config.baseUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: config.model, prompt: "", keep_alive: "24h" }),
      signal: AbortSignal.timeout(600_000),
    }).then(() => { this.warmedModel = config.model; }).catch(() => undefined);
    await this.checkGpu();
  }

  private autoTimer: NodeJS.Timeout | null = null;
  public startAutoDownload(): void {
    if (this.autoTimer) return;
    const tick = () => void this.ensureModel().catch(() => undefined);
    setTimeout(tick, 20_000);
    this.autoTimer = setInterval(tick, 5 * 60_000);
  }
  public stopAutoDownload(): void {
    if (this.autoTimer) clearInterval(this.autoTimer);
    this.autoTimer = null;
  }

  /** Free chat for the "Testar IA" screen. */
  public async test(question: string): Promise<{ answer: string; ms: number }> {
    const config = await this.settings.getAi();
    const started = Date.now();
    const guarded = await this.guardedReply(config, question);
    if (guarded) return { answer: guarded, ms: Date.now() - started };
    const answer = await this.chat(config, [
      { role: "system", content: await this.systemPrompt(config) },
      { role: "user", content: question },
    ]);
    return { answer, ms: Date.now() - started };
  }

  /** Reply suggestion / automatic reply for a conversation. */
  public async replyForConversation(conversationId: string): Promise<string> {
    const config = await this.settings.getAi();
    const messages = await this.db.inboundMessage.findMany({
      where: { conversationId, groupJid: null },
      orderBy: { timestamp: "desc" },
      take: 14,
      select: { fromMe: true, text: true, caption: true, messageType: true },
    });
    const history: ChatMessage[] = messages
      .reverse()
      .map((message) => ({
        role: message.fromMe ? "assistant" as const : "user" as const,
        content: (message.text ?? message.caption ?? "").trim() || `[${message.messageType}]`,
      }))
      .filter((message) => message.content.length > 0);
    if (history.length === 0 || history[history.length - 1]?.role !== "user") {
      throw new DomainError("Não há mensagem do cliente para responder.", "AI_NOTHING_TO_ANSWER");
    }
    const guarded = await this.guardedReply(config, history[history.length - 1]?.content ?? "");
    if (guarded) return guarded;
    return this.chat(config, [{ role: "system", content: await this.systemPrompt(config) }, ...history]);
  }

  /**
   * Without any business facts a small model tends to invent answers. In that
   * case the model is never called: greetings get a greeting, anything else
   * the safe "vou confirmar" reply. Returns null when the model may answer.
   */
  private async guardedReply(config: AiConfig, lastCustomerText: string): Promise<string | null> {
    const hasCatalog = config.includeCatalog && (await this.db.product.count({ where: { active: true } })) > 0;
    if (config.knowledge.trim() || hasCatalog) return null;
    const normalized = lastCustomerText.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").trim();
    if (/^(oi+|ola|opa|e ai|bom dia|boa tarde|boa noite|tudo bem|tudo bom)( .{0,20})?$/u.test(normalized)) {
      const greeting = normalized.startsWith("bom dia") ? "Bom dia" : normalized.startsWith("boa tarde") ? "Boa tarde" : normalized.startsWith("boa noite") ? "Boa noite" : "Olá";
      return `${greeting}! 👋 Como posso ajudar você?`;
    }
    if (/^(obrigad|valeu|agradec|ok|beleza|blz)/u.test(normalized)) return "Por nada! Qualquer coisa, é só chamar. 🙂";
    if (/(atendente|humano|pessoa)/u.test(normalized)) return "Claro! Um atendente vai continuar o seu atendimento em breve.";
    return "Vou confirmar essa informação com a equipe e já te retorno. 🙂";
  }

  private async businessHoursText(): Promise<string | null> {
    const attendance = await this.settings.getAttendance();
    const days = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
    const open = attendance.businessHours.filter((entry) => entry.enabled);
    if (open.length === 0) return null;
    const closed = attendance.businessHours.filter((entry) => !entry.enabled).map((entry) => days[entry.day]);
    return [
      ...open.map((entry) => `${days[entry.day]}: ${entry.open} às ${entry.close}`),
      ...(closed.length ? [`Fechado: ${closed.join(", ")}`] : []),
    ].join("\n");
  }

  private async systemPrompt(config: AiConfig): Promise<string> {
    const parts = [
      `Você é o assistente de atendimento pelo WhatsApp${config.businessName ? ` da empresa "${config.businessName}"` : ""}.`,
      `Tom: ${config.tone}`,
      `Responda em no máximo ${config.maxReplyChars} caracteres, em texto simples de WhatsApp (pode usar *negrito*).`,
      "",
      "REGRAS OBRIGATÓRIAS:",
      "1. Responda APENAS com fatos escritos nas seções \"Informações da empresa\" e \"Catálogo\" abaixo.",
      "2. Se a resposta NÃO estiver escrita abaixo (entrega, cidades, prazos, preços, horários, pagamento, endereço, estoque…), NÃO confirme nem negue. Responda: \"Vou confirmar essa informação com a equipe e já te retorno. 🙂\"",
      "3. Nunca invente preços, prazos, cidades atendidas, promoções ou políticas.",
      "4. Se o cliente pedir para falar com uma pessoa, diga que um atendente vai continuar o atendimento.",
      "5. Cumprimentos e agradecimentos podem ser respondidos com simpatia, perguntando como pode ajudar. Não liste informações que o cliente não pediu.",
      "6. Use a frase da regra 2 somente quando NÃO houver a resposta abaixo. Se você respondeu com uma informação escrita abaixo, não acrescente essa frase.",
      "7. Nomes de cidades podem vir abreviados pelo cliente (ex.: \"Caxias\" = \"Caxias do Sul\").",
    ];
    parts.push("", "### Informações da empresa", config.knowledge.trim() || "(nenhuma informação cadastrada ainda — use a regra 2 para qualquer pergunta)");
    const hours = await this.businessHoursText();
    if (hours) parts.push("", "### Horário de atendimento", hours);
    if (config.includeCatalog) parts.push("", "### Catálogo", await this.sales.catalogText(60));
    return parts.join("\n");
  }

  private async chat(config: AiConfig, messages: ChatMessage[]): Promise<string> {
    if (this.cpuFallback) {
      throw new DomainError("A IA iniciou sem a placa de vídeo e foi pausada para não travar o computador. Reinicie o serviço de IA e use “Tentar de novo” na tela da IA.", "AI_NO_GPU", true);
    }
    let response: Response;
    try {
      response = await fetch(new URL("/api/chat", config.baseUrl), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: config.model,
          messages,
          stream: false,
          keep_alive: "24h",
          // Customer answers must stay close to the registered facts.
          options: { temperature: Math.min(config.temperature, 0.3), num_predict: Math.ceil(config.maxReplyChars / 2.5) },
        }),
        signal: AbortSignal.timeout(300_000),
      });
    } catch {
      throw new DomainError("A IA local não respondeu. Verifique se o serviço de IA está ligado.", "AI_UNREACHABLE", true);
    }
    if (response.status === 404) throw new DomainError(`O modelo ${config.model} ainda não foi baixado. Use “Baixar modelo”.`, "AI_MODEL_MISSING");
    if (!response.ok) throw new DomainError(`A IA local respondeu ${response.status}.`, "AI_ERROR", true);
    const body = (await response.json()) as { message?: { content?: string } };
    const text = (body.message?.content ?? "")
      // Reasoning models may wrap thoughts in <think>…</think>; never send that to a customer.
      .replace(/<think>[\s\S]*?<\/think>/giu, "")
      .trim();
    if (!text) throw new DomainError("A IA não gerou resposta.", "AI_EMPTY", true);
    return text.length > config.maxReplyChars + 200 ? `${text.slice(0, config.maxReplyChars).trimEnd()}…` : text;
  }
}

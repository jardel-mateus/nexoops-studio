import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import { randomBytes } from "node:crypto";
import type { Logger } from "pino";
import type {
  ContactNameSource,
  ContactNameSourceContact,
  ContactNameSourceStatus,
} from "../../application/contact-name-source.js";

const workerPort = 3012;
const workerStartupTimeoutMs = 15_000;
const workerShutdownTimeoutMs = 5_000;

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function status(state: ContactNameSourceStatus["state"], errorCode?: string): ContactNameSourceStatus {
  return {
    state,
    accountVerified: false,
    qrText: null,
    ...(errorCode ? { errorCode } : {}),
  };
}

/** Lazily owns one isolated WhatsApp Web name source inside the Orchestrator container. */
export class InternalNameEnrichmentWorker implements ContactNameSource {
  private child: ChildProcess | null = null;
  private launchPromise: Promise<void> | null = null;
  private closing = false;
  private readonly token = randomBytes(32).toString("hex");
  private readonly port = Number(process.env.NAME_ENRICHER_PORT ?? workerPort);
  private readonly workerPath = path.resolve(
    process.env.NAME_ENRICHER_WORKER_PATH ?? path.join(process.cwd(), "dist", "name-enrichment-worker.mjs"),
  );
  private readonly dataRoot = path.resolve(
    process.env.NAME_ENRICHER_DATA_DIR ?? "/app/session-cache/name-enrichment",
  );

  public constructor(private readonly logger: Logger) {}

  public async connect(input: {
    instanceId: string;
    expectedAccountPhone: string;
    localAccountNames: readonly string[];
  }): Promise<ContactNameSourceStatus> {
    try {
      await this.ensureWorker();
      return await this.request<ContactNameSourceStatus>("/v1/session/connect", {
        method: "POST",
        body: JSON.stringify(input),
      });
    } catch {
      this.logger.warn({ instanceId: input.instanceId }, "fonte complementar de nomes indisponível");
      return status("ERROR", "NAME_SOURCE_UNAVAILABLE");
    }
  }

  public async status(instanceId: string, expectedAccountPhone: string): Promise<ContactNameSourceStatus> {
    if (!this.isRunning()) return status(this.closing ? "DISCONNECTED" : "NOT_CONFIGURED");
    try {
      const query = new URLSearchParams({ instanceId, expectedAccountPhone });
      return await this.request<ContactNameSourceStatus>(`/v1/session?${query.toString()}`);
    } catch {
      this.logger.warn({ instanceId }, "não foi possível consultar a fonte complementar de nomes");
      return status("ERROR", "NAME_SOURCE_UNAVAILABLE");
    }
  }

  public async contacts(instanceId: string, expectedAccountPhone: string): Promise<{
    accountPhone: string;
    contacts: ContactNameSourceContact[];
  }> {
    const query = new URLSearchParams({ instanceId, expectedAccountPhone });
    return this.request(`/v1/session/contacts?${query.toString()}`);
  }

  public async close(): Promise<void> {
    this.closing = true;
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      this.child = null;
      this.closing = false;
      return;
    }
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        resolve();
      }, workerShutdownTimeoutMs);
      child.once("exit", () => {
        clearTimeout(timeout);
        resolve();
      });
      child.kill("SIGTERM");
    });
    this.child = null;
    this.closing = false;
  }

  private isRunning(): boolean {
    return Boolean(this.child && this.child.exitCode === null && this.child.signalCode === null);
  }

  private async ensureWorker(): Promise<void> {
    if (this.isRunning()) {
      const healthy = await this.isHealthy();
      if (healthy) return;
    }
    if (this.launchPromise) return this.launchPromise;
    this.launchPromise = this.launchAndWait().finally(() => {
      this.launchPromise = null;
    });
    return this.launchPromise;
  }

  private async launchAndWait(): Promise<void> {
    if (this.isRunning() && await this.isHealthy()) return;
    if (this.isRunning()) this.child?.kill("SIGTERM");
    this.child = null;
    const child = spawn(process.execPath, [this.workerPath], {
      cwd: process.cwd(),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        NAME_ENRICHER_HOST: "127.0.0.1",
        NAME_ENRICHER_PORT: String(this.port),
        NAME_ENRICHER_DATA_DIR: this.dataRoot,
        NAME_ENRICHER_TOKEN: this.token,
        PUPPETEER_EXECUTABLE_PATH: process.env.PUPPETEER_EXECUTABLE_PATH ?? "/usr/bin/chromium",
      },
    });
    this.child = child;
    const logLines = (stream: NodeJS.ReadableStream | null, level: "info" | "warn") => {
      if (!stream) return;
      const lines = createInterface({ input: stream });
      lines.on("line", (line) => {
        const output = line.slice(0, 1_000);
        this.logger[level]({ workerOutput: output }, "worker interno de sincronização de nomes");
      });
    };
    logLines(child.stdout, "info");
    logLines(child.stderr, "warn");
    child.once("error", (error) => {
      this.logger.warn({ err: error }, "não foi possível iniciar o worker interno de nomes");
      if (this.child === child) this.child = null;
    });
    child.once("exit", (code, signal) => {
      if (this.child === child) this.child = null;
      if (!this.closing) this.logger.warn({ code, signal }, "worker interno de nomes encerrou");
    });

    const deadline = Date.now() + workerStartupTimeoutMs;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) break;
      if (await this.isHealthy()) return;
      await wait(250);
    }
    if (this.child === child) this.child = null;
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    throw new Error("NAME_SOURCE_WORKER_NOT_READY");
  }

  private async isHealthy(): Promise<boolean> {
    try {
      const response = await fetch(`http://127.0.0.1:${this.port}/health`, { signal: AbortSignal.timeout(1_000) });
      return response.ok;
    } catch {
      return false;
    }
  }

  private async request<T>(route: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(`http://127.0.0.1:${this.port}${route}`, {
      ...init,
      headers: {
        authorization: `Bearer ${this.token}`,
        "content-type": "application/json",
        ...init.headers,
      },
      signal: init.signal ?? AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`NAME_SOURCE_HTTP_${response.status}`);
    return await response.json() as T;
  }
}

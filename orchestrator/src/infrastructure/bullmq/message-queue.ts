import { Queue } from "bullmq";
import type { Redis } from "ioredis";
import type { QueueJob } from "../../domain/types.js";

// BullMQ reserves ':' for its internal Redis key hierarchy.
export const queueNameForInstance = (instanceId: string): string => `message-dispatch--${instanceId}`;
const safeJobId = (value: string): string => value.replace(/[^A-Za-z0-9_-]/g, "-");

export const queueJobId = (job: QueueJob): string => {
  const rawJobId = "publicationId" in job
    ? `group-publication:${job.publicationId}:${job.targetId}`
    : job.kind === "multi-region"
    ? `multi-region:${job.campaignId}:${job.instanceId}:${job.targetId}`
      // BullMQ keeps finished jobs (removeOnComplete) and silently ignores a
      // new job with an existing id: every dispatch / wake-up gets its own id.
      : job.kind === "multi-region-contact"
        ? `multi-region-contact:${job.campaignId}:${job.instanceId}:${job.targetId}${job.dispatchId ? `:${job.dispatchId}` : ""}`
        : job.kind === "multi-region-round"
          ? `multi-region-round:${job.campaignId}${job.dispatchId ? `:${job.dispatchId}` : ""}`
        : `campaign:${job.campaignId}:${job.instanceId}:${job.batchNumber}`;
  return safeJobId(rawJobId);
};

export class MessageQueue {
  private readonly queues = new Map<string, Queue<QueueJob>>();

  public constructor(private readonly connection: Redis) {}

  public forInstance(instanceId: string): Queue<QueueJob> {
    const existing = this.queues.get(instanceId);
    if (existing) return existing;

    const queue = new Queue<QueueJob>(queueNameForInstance(instanceId), {
      connection: this.connection,
      defaultJobOptions: {
        attempts: 8,
        backoff: { type: "exponential", delay: 2_000 },
        removeOnComplete: { age: 86_400, count: 5_000 },
        removeOnFail: { age: 604_800, count: 10_000 },
      },
    });
    this.queues.set(instanceId, queue);
    return queue;
  }

  public async enqueue(job: QueueJob, delayMs = 0): Promise<string> {
    const jobId = queueJobId(job);
    const queued = await this.forInstance(job.instanceId).add("dispatch-batch", job, {
      jobId,
      delay: Math.max(0, delayMs),
    });
    return String(queued.id ?? jobId);
  }

  public async pause(instanceId: string): Promise<void> {
    await this.forInstance(instanceId).pause();
  }

  public async resume(instanceId: string): Promise<void> {
    await this.forInstance(instanceId).resume();
  }

  /** Verifies that BullMQ can establish a real Redis-backed queue connection without publishing a job. */
  public async assertReady(): Promise<void> {
    const healthQueue = this.forInstance("__healthcheck__");
    await healthQueue.waitUntilReady();
  }

  public async close(): Promise<void> {
    await Promise.all([...this.queues.values()].map((queue) => queue.close()));
    this.queues.clear();
  }
}

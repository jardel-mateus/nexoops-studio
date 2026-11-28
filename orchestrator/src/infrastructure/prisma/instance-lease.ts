import type { PrismaClient } from "@prisma/client";

export class InstanceLeaseRepository {
  public constructor(private readonly db: PrismaClient) {}

  public async tryAcquire(instanceId: string, owner: string, ttlMs: number): Promise<boolean> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlMs);
    const result = await this.db.instance.updateMany({
      where: {
        id: instanceId,
        OR: [
          { leaseOwner: owner },
          { leaseExpiresAt: null },
          { leaseExpiresAt: { lt: now } },
        ],
      },
      data: { leaseOwner: owner, leaseExpiresAt: expiresAt },
    });

    return result.count === 1;
  }

  public async renew(instanceId: string, owner: string, ttlMs: number): Promise<boolean> {
    const now = new Date();
    const result = await this.db.instance.updateMany({
      where: { id: instanceId, leaseOwner: owner, leaseExpiresAt: { gt: now } },
      data: { leaseExpiresAt: new Date(now.getTime() + ttlMs) },
    });

    return result.count === 1;
  }

  public async assertOwnership(instanceId: string, owner: string): Promise<boolean> {
    const instance = await this.db.instance.findFirst({
      where: { id: instanceId, leaseOwner: owner, leaseExpiresAt: { gt: new Date() } },
      select: { id: true },
    });

    return instance !== null;
  }

  public async release(instanceId: string, owner: string): Promise<void> {
    await this.db.instance.updateMany({
      where: { id: instanceId, leaseOwner: owner },
      data: { leaseOwner: null, leaseExpiresAt: null },
    });
  }
}

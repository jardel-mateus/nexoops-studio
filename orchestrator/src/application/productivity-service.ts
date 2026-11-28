import { Prisma, type PrismaClient } from "@prisma/client";

export type ProductivityRange = "today" | "7d" | "30d";

function rangeStart(range: ProductivityRange): Date {
  const now = new Date();
  if (range === "7d") return new Date(now.getTime() - 7 * 86_400_000);
  if (range === "30d") return new Date(now.getTime() - 30 * 86_400_000);
  // "today" in Brasília (UTC-3, no DST).
  const local = new Date(now.getTime() - 3 * 3_600_000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 3));
}

type AccountRow = {
  instanceId: string;
  received: bigint;
  sent: bigint;
  conversations: bigint;
  avg_response_s: number | null;
  median_response_s: number | null;
};

export class ProductivityService {
  public constructor(private readonly db: PrismaClient) {}

  public async summary(range: ProductivityRange, instanceIds?: readonly string[]) {
    const since = rangeStart(range);
    const accounts = await this.db.instance.findMany({
      where: { archivedAt: null, ...(instanceIds?.length ? { id: { in: [...instanceIds] } } : {}) },
      select: { id: true, code: true, displayName: true, city: true },
    });
    const ids = accounts.map((account) => account.id);
    if (ids.length === 0) return this.empty(range, since);
    const idList = Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));

    // A "turn" starts at the first customer message after one of ours; its
    // response time is the gap to our next message (capped at 24 h).
    const perAccount = await this.db.$queryRaw<AccountRow[]>`
      WITH msgs AS (
        SELECT m."instanceId", m."conversationId", m."timestamp", m."fromMe",
               LAG(m."fromMe") OVER w AS prev_from_me,
               MIN(CASE WHEN m."fromMe" THEN m."timestamp" END) OVER (
                 PARTITION BY m."conversationId" ORDER BY m."timestamp"
                 ROWS BETWEEN 1 FOLLOWING AND UNBOUNDED FOLLOWING
               ) AS next_out
        FROM "InboundMessage" m
        WHERE m."groupJid" IS NULL AND m."instanceId" IN (${idList}) AND m."timestamp" >= ${since}
        WINDOW w AS (PARTITION BY m."conversationId" ORDER BY m."timestamp")
      ), turns AS (
        SELECT "instanceId", EXTRACT(EPOCH FROM (next_out - "timestamp")) AS response_s
        FROM msgs
        WHERE NOT "fromMe" AND (prev_from_me IS NULL OR prev_from_me)
          AND next_out IS NOT NULL AND next_out - "timestamp" < INTERVAL '24 hours'
      )
      SELECT a."instanceId",
             COUNT(*) FILTER (WHERE NOT a."fromMe") AS received,
             COUNT(*) FILTER (WHERE a."fromMe") AS sent,
             COUNT(DISTINCT a."conversationId") FILTER (WHERE NOT a."fromMe") AS conversations,
             (SELECT AVG(t.response_s)::float FROM turns t WHERE t."instanceId" = a."instanceId") AS avg_response_s,
             (SELECT (PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY t.response_s))::float FROM turns t WHERE t."instanceId" = a."instanceId") AS median_response_s
      FROM msgs a
      GROUP BY a."instanceId"`;

    // Conversations whose last message is from the customer, waiting > 10 min.
    const waiting = await this.db.$queryRaw<Array<{ instanceId: string; waiting: bigint; oldest: Date | null }>>`
      SELECT c."instanceId", COUNT(*) AS waiting, MIN(last."timestamp") AS oldest
      FROM "Conversation" c
      JOIN LATERAL (
        SELECT m."fromMe", m."timestamp" FROM "InboundMessage" m
        WHERE m."conversationId" = c."id" AND m."groupJid" IS NULL
        ORDER BY m."timestamp" DESC LIMIT 1
      ) last ON TRUE
      WHERE c."instanceId" IN (${idList}) AND NOT last."fromMe"
        AND last."timestamp" < NOW() - INTERVAL '10 minutes'
        AND last."timestamp" >= NOW() - INTERVAL '7 days'
      GROUP BY c."instanceId"`;

    // Daily volume for the chart.
    const daily = await this.db.$queryRaw<Array<{ day: string; received: bigint; sent: bigint }>>`
      SELECT TO_CHAR((m."timestamp" AT TIME ZONE 'UTC' AT TIME ZONE 'America/Sao_Paulo')::date, 'YYYY-MM-DD') AS day,
             COUNT(*) FILTER (WHERE NOT m."fromMe") AS received,
             COUNT(*) FILTER (WHERE m."fromMe") AS sent
      FROM "InboundMessage" m
      WHERE m."groupJid" IS NULL AND m."instanceId" IN (${idList}) AND m."timestamp" >= ${range === "today" ? new Date(Date.now() - 7 * 86_400_000) : since}
      GROUP BY 1 ORDER BY 1`;

    const [orders, crmStages] = await Promise.all([
      this.db.salesOrder.groupBy({ by: ["status"], where: { createdAt: { gte: since } }, _count: { _all: true }, _sum: { total: true } }),
      this.db.crmStage.findMany({ orderBy: { sortOrder: "asc" }, select: { id: true, name: true, color: true, outcome: true, _count: { select: { cards: true } } } }),
    ]);

    const rowById = new Map(perAccount.map((row) => [row.instanceId, row]));
    const waitingById = new Map(waiting.map((row) => [row.instanceId, row]));
    const accountStats = accounts.map((account) => {
      const row = rowById.get(account.id);
      const wait = waitingById.get(account.id);
      return {
        instanceId: account.id,
        code: account.code,
        name: account.displayName ?? account.code ?? "Conta",
        received: Number(row?.received ?? 0),
        sent: Number(row?.sent ?? 0),
        conversations: Number(row?.conversations ?? 0),
        avgResponseSeconds: row?.avg_response_s ?? null,
        medianResponseSeconds: row?.median_response_s ?? null,
        waiting: Number(wait?.waiting ?? 0),
        oldestWaitingAt: wait?.oldest?.toISOString() ?? null,
      };
    }).sort((left, right) => right.received - left.received);

    const totals = accountStats.reduce(
      (sum, account) => ({
        received: sum.received + account.received,
        sent: sum.sent + account.sent,
        conversations: sum.conversations + account.conversations,
        waiting: sum.waiting + account.waiting,
      }),
      { received: 0, sent: 0, conversations: 0, waiting: 0 },
    );
    const weighted = accountStats.filter((account) => account.avgResponseSeconds !== null && account.conversations > 0);
    const avgResponseSeconds = weighted.length
      ? weighted.reduce((sum, account) => sum + (account.avgResponseSeconds ?? 0) * account.conversations, 0) / weighted.reduce((sum, account) => sum + account.conversations, 0)
      : null;
    const orderStats = Object.fromEntries(orders.map((row) => [row.status, { count: row._count._all, total: Number(row._sum.total ?? 0) }]));
    const quotes = ["QUOTE", "SENT", "APPROVED", "ORDER", "PAID", "DELIVERED"].reduce((sum, status) => sum + (orderStats[status]?.count ?? 0), 0);
    const won = ["APPROVED", "ORDER", "PAID", "DELIVERED"];
    const sales = won.reduce((sum, status) => sum + (orderStats[status]?.count ?? 0), 0);
    const revenue = won.reduce((sum, status) => sum + (orderStats[status]?.total ?? 0), 0);

    return {
      range,
      since: since.toISOString(),
      totals: { ...totals, avgResponseSeconds },
      sales: { quotes, sales, revenue, conversion: quotes > 0 ? sales / quotes : null, byStatus: orderStats },
      funnel: crmStages.map((stage) => ({ id: stage.id, name: stage.name, color: stage.color, outcome: stage.outcome, count: stage._count.cards })),
      daily: daily.map((row) => ({ day: row.day, received: Number(row.received), sent: Number(row.sent) })),
      accounts: accountStats,
    };
  }

  private empty(range: ProductivityRange, since: Date) {
    return {
      range,
      since: since.toISOString(),
      totals: { received: 0, sent: 0, conversations: 0, waiting: 0, avgResponseSeconds: null },
      sales: { quotes: 0, sales: 0, revenue: 0, conversion: null, byStatus: {} },
      funnel: [],
      daily: [],
      accounts: [],
    };
  }
}

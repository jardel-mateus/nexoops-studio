/**
 * Automatic mode of the multi send: each chip's volume follows what happened
 * to that chip, and people who don't want the messages stop receiving them.
 * Campaigns without `autoAdjust` use only the new-chip limit and the opt-out check.
 */

export type ChipHealth = {
  /** Contacts this chip sent to in the last 14 days. */
  sent: number;
  /** Of those, how many answered. */
  replied: number;
  /** Days with sends in the last 30 days; few means a chip that isn't warmed up. */
  sendingDays: number;
  /** Times WhatsApp restricted or removed this chip in the last 14 days. */
  strikes: number;
};

export const AUTO_STANDARD_DAILY_LIMIT = 80;
const AUTO_ENGAGED_DAILY_LIMIT = 100;
const AUTO_COLD_DAILY_LIMIT = 40;
const MIN_SENT_TO_JUDGE = 100;
const HOUR_MS = 60 * 60_000;

/** Hours a contact rests between campaigns unless the campaign says otherwise. */
export const AUTO_CONTACT_REST_HOURS = 20;
/** Campaigns without an answer inside the window before a contact pauses. */
export const AUTO_MAX_UNANSWERED = 10;
const AUTO_UNANSWERED_WINDOW_MS = 14 * 24 * HOUR_MS;
/** After this, what a stopped chip still owes is dropped: the morning doesn't pile onto the afternoon. */
export const AUTO_CAMPAIGN_MAX_AGE_MS = 160 * 60_000;

function replyRate(health: ChipHealth): number | null {
  return health.sent >= MIN_SENT_TO_JUDGE ? health.replied / health.sent : null;
}

export function autoDailyLimit(health: ChipHealth): number {
  if (health.strikes >= 2) return 10;
  if (health.strikes === 1) return 20;
  const rate = replyRate(health);
  const limit = rate === null ? AUTO_STANDARD_DAILY_LIMIT : rate < 0.01 ? AUTO_COLD_DAILY_LIMIT : rate >= 0.05 ? AUTO_ENGAGED_DAILY_LIMIT : AUTO_STANDARD_DAILY_LIMIT;
  // A chip that wasn't sending starts small and grows day by day.
  return health.sendingDays < 7 ? Math.min(limit, 15 + 5 * health.sendingDays) : limit;
}

/** One campaign takes half of the day, so the afternoon one still has room. */
export function autoCampaignShare(dailyLimit: number): number {
  return Math.ceil(dailyLimit / 2);
}

export function autoPacePercent(health: ChipHealth): 100 | 200 | 300 {
  if (health.strikes > 0) return 300;
  const rate = replyRate(health);
  return rate !== null && rate < 0.01 ? 200 : 100;
}

export type ContactHistory = { sentAt: readonly Date[]; lastReplyAt: Date | null };

export function audienceSkipReason(history: ContactHistory, now: Date, restHours = AUTO_CONTACT_REST_HOURS): "AUTO_SENT_RECENTLY" | "AUTO_NO_RESPONSE" | null {
  const newest = Math.max(0, ...history.sentAt.map((date) => date.getTime()));
  if (now.getTime() - newest < restHours * HOUR_MS) return "AUTO_SENT_RECENTLY";
  const lastReply = history.lastReplyAt?.getTime() ?? 0;
  const unanswered = history.sentAt.filter((date) => date.getTime() > lastReply && now.getTime() - date.getTime() < AUTO_UNANSWERED_WINDOW_MS).length;
  return unanswered >= AUTO_MAX_UNANSWERED ? "AUTO_NO_RESPONSE" : null;
}

const OPT_OUT_PHRASES = /^(sair|parar?|pare|stop|cancelar?|remover?|remova|descadastrar?|bloquear|n[aã]o quero( mais)?( receber)?|n[aã]o me mande( mais)?|n[aã]o envie( mais)?|para de mandar|pare de mandar|me tira( da lista)?|me tire( da lista)?|tira meu n[uú]mero)[\s.!]*$/iu;

/** A short answer that clearly asks to stop; longer texts are left for a person to read. */
export function isOptOutReply(text: string | null | undefined): boolean {
  const clean = text?.trim();
  return Boolean(clean && clean.length <= 40 && OPT_OUT_PHRASES.test(clean));
}

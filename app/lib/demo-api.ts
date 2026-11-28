/**
 * Modo demonstração (NEXO_DEMO=1).
 *
 * Responde no lugar do orquestrador com dados fictícios em memória, para o
 * painel poder ser aberto publicamente sem PostgreSQL, Redis nem WhatsApp.
 * Nada é enviado: respostas, pedidos e cards só existem enquanto o servidor
 * estiver no ar.
 */
import { runtimeValue } from "./runtime-env";

export function demoMode(): boolean {
  const value = (runtimeValue("NEXO_DEMO") ?? "").toLowerCase();
  return value === "1" || value === "true" || value === "yes";
}

const now = () => Date.now();
const iso = (msAgo: number) => new Date(now() - msAgo).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
let seq = 1000;
const nextId = (prefix: string) => `${prefix}-${++seq}`;

// ---------------------------------------------------------------- contas
type Account = {
  instanceId: string; regionNumber: number; slot: "A" | "B"; code: string; city: string; displayName: string;
  workspaceId: string; phone: string; status: string; unread: number; contacts: number; eligible: number;
  campaign: { id: string; name: string; status: string } | null; total: number; sent: number; failed: number;
};

const WORKSPACES = [
  { id: "ws-vendas", name: "Vendas", color: "#22c55e", icon: "cart", sortOrder: 0, collapsed: false },
  { id: "ws-suporte", name: "Atendimento", color: "#3b82f6", icon: "headset", sortOrder: 1, collapsed: false },
  { id: "ws-regionais", name: "Regionais", color: "#f97316", icon: "map", sortOrder: 2, collapsed: false },
];

const ACCOUNTS: Account[] = [
  { instanceId: "inst-1a", regionNumber: 1, slot: "A", code: "1A", city: "Passo Fundo", displayName: "Loja Centro", workspaceId: "ws-vendas", phone: "5554990010001", status: "READY", unread: 4, contacts: 412, eligible: 388, campaign: { id: "camp-1", name: "Promo Black Friday", status: "RUNNING" }, total: 388, sent: 251, failed: 3 },
  { instanceId: "inst-1b", regionNumber: 1, slot: "B", code: "1B", city: "Passo Fundo", displayName: "Loja Shopping", workspaceId: "ws-vendas", phone: "5554990010002", status: "READY", unread: 1, contacts: 298, eligible: 270, campaign: { id: "camp-1", name: "Promo Black Friday", status: "RUNNING" }, total: 270, sent: 270, failed: 0 },
  { instanceId: "inst-2a", regionNumber: 2, slot: "A", code: "2A", city: "Carazinho", displayName: "Carazinho Vendas", workspaceId: "ws-regionais", phone: "5554990020001", status: "READY", unread: 0, contacts: 186, eligible: 171, campaign: null, total: 0, sent: 0, failed: 0 },
  { instanceId: "inst-2b", regionNumber: 2, slot: "B", code: "2B", city: "Carazinho", displayName: "Carazinho Pós-venda", workspaceId: "ws-regionais", phone: "5554990020002", status: "QR_REQUIRED", unread: 0, contacts: 92, eligible: 80, campaign: null, total: 0, sent: 0, failed: 0 },
  { instanceId: "inst-3a", regionNumber: 3, slot: "A", code: "3A", city: "Não-Me-Toque", displayName: "Atendimento Geral", workspaceId: "ws-suporte", phone: "5554990030001", status: "READY", unread: 6, contacts: 530, eligible: 501, campaign: null, total: 0, sent: 0, failed: 0 },
  { instanceId: "inst-3b", regionNumber: 3, slot: "B", code: "3B", city: "Não-Me-Toque", displayName: "Suporte Técnico", workspaceId: "ws-suporte", phone: "5554990030002", status: "READY", unread: 2, contacts: 144, eligible: 139, campaign: null, total: 0, sent: 0, failed: 0 },
  { instanceId: "inst-4a", regionNumber: 4, slot: "A", code: "4A", city: "Erechim", displayName: "Erechim Vendas", workspaceId: "ws-regionais", phone: "5554990040001", status: "READY", unread: 0, contacts: 221, eligible: 207, campaign: { id: "camp-2", name: "Lançamento Linha Verão", status: "PAUSED" }, total: 207, sent: 88, failed: 1 },
  { instanceId: "inst-4b", regionNumber: 4, slot: "B", code: "4B", city: "Erechim", displayName: "Erechim Reserva", workspaceId: "ws-regionais", phone: "5554990040002", status: "STOPPED", unread: 0, contacts: 0, eligible: 0, campaign: null, total: 0, sent: 0, failed: 0 },
];
const accountById = (id: string | null | undefined) => ACCOUNTS.find((a) => a.instanceId === id) ?? ACCOUNTS[0];

function position(a: Account) {
  const pending = Math.max(0, a.total - a.sent - a.failed);
  return {
    instanceId: a.instanceId, regionNumber: a.regionNumber, slot: a.slot, code: a.code, city: a.city, displayName: a.displayName,
    workspaceId: a.workspaceId, sortOrder: ACCOUNTS.indexOf(a), accentColor: null, enabled: a.status !== "STOPPED",
    status: a.status, sessionStatus: a.status, phoneNumber: a.phone, accountName: a.displayName,
    connectedAccountJid: a.status === "READY" ? `${a.phone}@s.whatsapp.net` : null,
    connectedAccountPhone: a.status === "READY" ? a.phone : null, connectedAccountName: a.status === "READY" ? a.displayName : null,
    accountIdentityChangedAt: null, connectionQr: null, qrUpdatedAt: null,
    lastConnectedAt: a.status === "READY" ? iso(3 * HOUR) : null, lastConnectionError: null,
    sourceGroupId: null, sourceGroupName: null, campaign: a.campaign,
    contactCount: a.contacts, eligibleContactCount: a.eligible, configuredGroupCount: a.code === "1A" ? 2 : 0,
    unreadMessageCount: a.unread, total: a.total, sent: a.sent, pending, failed: a.failed, unknown: 0,
    progressPercent: a.total ? Math.round((a.sent / a.total) * 100) : 0, checkpointOrdinal: a.sent,
    latencyEwmaMs: a.status === "READY" ? 820 : null, consecutiveFailures: 0, lastActivityAt: iso(7 * MIN),
  };
}

// ---------------------------------------------------------------- pessoas fictícias
const PEOPLE = [
  ["Mariana Lopes", "5554991230011"], ["Carlos Henrique Prado", "5554991230022"], ["Fernanda Duarte", "5554991230033"],
  ["Rafael Monteiro", "5554991230044"], ["Juliana Ramos", "5554991230055"], ["Bruno Teixeira", "5554991230066"],
  ["Patrícia Vieira", "5554991230077"], ["Lucas Andrade", "5554991230088"], ["Camila Nogueira", "5554991230099"],
  ["Diego Fagundes", "5554991230101"], ["Aline Moreira", "5554991230112"], ["Gustavo Peixoto", "5554991230123"],
  ["Renata Campos", "5554991230134"], ["Tiago Siqueira", "5554991230145"], ["Larissa Freitas", "5554991230156"],
  ["Eduardo Brandão", "5554991230167"], ["Sabrina Klein", "5554991230178"], ["Vinícius Rocha", "5554991230189"],
] as const;
const initials = (name: string) => name.split(" ").filter(Boolean).slice(0, 2).map((p) => p[0]).join("").toUpperCase();
const formatPhone = (p: string) => `+55 (${p.slice(2, 4)}) ${p.slice(4, 9)}-${p.slice(9)}`;
function identity(name: string, phone: string) {
  return { jid: `${phone}@s.whatsapp.net`, phone, formattedPhone: formatPhone(phone), displayName: name, avatarUrl: null, initials: initials(name), source: "SAVED_CONTACT", isResolved: true, nameSource: "SAVED_CONTACT" };
}

// ---------------------------------------------------------------- conversas
type Msg = { id: string; fromMe: boolean; text: string; timestamp: string; status: string };
type Conv = { id: string; instanceId: string; name: string; phone: string; pinned: boolean; unread: number; messages: Msg[]; notes: Array<{ id: string; author: string; text: string; createdAt: string }> };

const SCRIPTS: Array<Array<[boolean, string]>> = [
  [[false, "Oi! Vi a promoção de Black Friday, ainda tem o kit completo?"], [true, "Oi, Mariana! Tem sim 😊 O kit sai por R$ 189,90 até domingo."], [false, "Perfeito, consegue me mandar um orçamento com entrega?"]],
  [[false, "Bom dia, meu pedido 1042 já saiu?"], [true, "Bom dia, Carlos! Saiu hoje cedo, chega amanhã até as 18h."], [false, "Show, obrigado!"]],
  [[true, "Fernanda, separei as cores que você pediu. Quer que eu reserve?"], [false, "Quero sim! Pode reservar a azul e a verde."]],
  [[false, "Vocês abrem no sábado?"], [true, "Abrimos das 9h às 13h no sábado 👍"]],
  [[false, "Preciso de ajuda com a garantia do produto"], [true, "Claro! Me manda uma foto da nota fiscal, por favor."], [false, "Enviei agora"]],
  [[false, "Qual o prazo de entrega para Erechim?"], [true, "Para Erechim são 2 dias úteis."]],
  [[false, "Tem desconto pagando no Pix?"], [true, "Tem 5% no Pix, Patrícia."], [false, "Ótimo, vou fechar então"]],
  [[true, "Lucas, seu orçamento ficou pronto: R$ 1.240,00 com frete incluso."], [false, "Vou ver com meu sócio e te retorno"]],
  [[false, "Oi, quero cancelar minha inscrição nas promoções"], [true, "Pronto, Camila, você não vai mais receber as campanhas. Obrigado!"]],
  [[false, "Chegou certinho, muito obrigado pelo atendimento!"], [true, "Que bom, Diego! Qualquer coisa estamos aqui."]],
  [[false, "Vocês fazem entrega em Carazinho?"], [true, "Fazemos sim, Aline! Frete grátis acima de R$ 200."]],
  [[false, "O produto veio com defeito"], [true, "Sinto muito, Gustavo. Já abri a troca, o motoboy passa amanhã."]],
];
const CONVS: Conv[] = SCRIPTS.map((script, i) => {
  const [name, phone] = PEOPLE[i];
  const instanceId = ["inst-1a", "inst-1a", "inst-3a", "inst-3a", "inst-3b", "inst-4a", "inst-1b", "inst-1a", "inst-3a", "inst-3a", "inst-2a", "inst-3b"][i];
  const base = (i + 1) * 23 * MIN;
  const messages = script.map(([fromMe, text], j) => ({ id: `msg-${i}-${j}`, fromMe, text, timestamp: iso(base - j * 3 * MIN), status: fromMe ? "READ" : "RECEIVED" }));
  const last = script[script.length - 1];
  return { id: `conv-${i + 1}`, instanceId, name, phone, pinned: i === 0, unread: last[0] ? 0 : (i % 3) + 1, messages, notes: i === 0 ? [{ id: "note-1", author: "Operador", text: "Cliente recorrente, sempre compra kits.", createdAt: iso(2 * DAY) }] : [] };
});

function convSummary(c: Conv) {
  const a = accountById(c.instanceId);
  const last = c.messages[c.messages.length - 1];
  return { id: c.id, instanceId: c.instanceId, contactId: `ct-${c.id}`, code: a.code, city: a.city, regionNumber: a.regionNumber, identity: identity(c.name, c.phone), lastText: last?.text ?? null, lastMessageAt: last?.timestamp ?? null, unreadCount: c.unread, isPinned: c.pinned };
}
function convDetail(c: Conv) {
  return {
    ...convSummary(c),
    messages: c.messages.map((m) => ({ id: m.id, providerMessageId: m.id, remoteJid: `${c.phone}@s.whatsapp.net`, fromMe: m.fromMe, direction: m.fromMe ? "OUTBOUND" : "INBOUND", status: m.status, timestamp: m.timestamp, messageType: "TEXT", text: m.text, caption: null, mediaMetadata: null, mediaAvailable: false, mediaMimeType: null, mediaFileName: null, readAt: m.fromMe ? m.timestamp : null, reactionEmoji: null, deletedForEveryone: false, quotedMessageId: null })),
    hasMoreMessages: false, oldestMessageAt: c.messages[0]?.timestamp ?? null, notes: c.notes,
  };
}

// ---------------------------------------------------------------- grupos
const GROUPS = [
  { groupId: "grp-ofertas@g.us", instanceId: "inst-1a", name: "Ofertas da Semana", participantCount: 214, canPost: true, lastText: "🔥 Kit completo por R$ 189,90 só até domingo!", senderName: "Loja Centro" },
  { groupId: "grp-revenda@g.us", instanceId: "inst-1a", name: "Revendedores RS", participantCount: 58, canPost: true, lastText: "Tabela nova de dezembro já está no catálogo.", senderName: "Loja Centro" },
  { groupId: "grp-equipe@g.us", instanceId: "inst-3a", name: "Equipe Atendimento", participantCount: 9, canPost: true, lastText: "Bom dia, pessoal! Fila zerada às 10h 👏", senderName: "Juliana Ramos" },
];
function groupSummary(g: (typeof GROUPS)[number], i: number) {
  const a = accountById(g.instanceId);
  return { id: `${g.instanceId}:${g.groupId}`, kind: "GROUP" as const, instanceId: g.instanceId, groupId: g.groupId, code: a.code, city: a.city, regionNumber: a.regionNumber, name: g.name, participantCount: g.participantCount, canPost: g.canPost, unreadCount: i === 2 ? 3 : 0, lastText: g.lastText, lastMessageAt: iso((i + 1) * 40 * MIN), senderName: g.senderName, isPinned: false };
}
function groupDetail(g: (typeof GROUPS)[number], i: number) {
  return {
    ...groupSummary(g, i),
    participants: PEOPLE.slice(0, 6).map(([name, phone]) => ({ id: `${phone}@s.whatsapp.net`, name, phone, validPhone: true, source: "GROUP", status: "NEW", consentStatus: "OPTED_IN", identity: identity(name, phone) })),
    hasMoreMessages: false, oldestMessageAt: iso(3 * HOUR),
    messages: [
      { id: `g${i}-1`, timestamp: iso(3 * HOUR), fromMe: false, senderJid: `${PEOPLE[4][1]}@s.whatsapp.net`, senderName: PEOPLE[4][0], messageType: "TEXT", text: "Alguém sabe se o estoque do kit chegou?", caption: null, preview: null, mediaAvailable: false, mediaMimeType: null, mediaFileName: null },
      { id: `g${i}-2`, timestamp: iso(2 * HOUR), fromMe: true, senderJid: null, senderName: g.senderName, messageType: "TEXT", text: "Chegou hoje! Já está liberado para venda.", caption: null, preview: null, mediaAvailable: false, mediaMimeType: null, mediaFileName: null, status: "READ" },
      { id: `g${i}-3`, timestamp: iso((i + 1) * 40 * MIN), fromMe: false, senderJid: null, senderName: g.senderName, messageType: "TEXT", text: g.lastText, caption: null, preview: null, mediaAvailable: false, mediaMimeType: null, mediaFileName: null },
    ],
  };
}

// ---------------------------------------------------------------- contatos
function contacts(instanceId: string) {
  return PEOPLE.map(([name, phone], i) => ({
    id: `ct-${instanceId}-${i}`, name, phone, externalRef: null, source: i % 4 === 0 ? "CSV" : "WHATSAPP",
    consentStatus: i % 7 === 6 ? "PENDING" : "OPTED_IN", campaignStatus: "CANDIDATE", sourceAccountJid: null, audienceMatch: true,
    optedInAt: i % 7 === 6 ? null : iso((i + 2) * DAY), createdAt: iso((i + 10) * DAY), eligible: i % 7 !== 6, registered: true, identity: identity(name, phone),
  }));
}
function directory(instanceId: string) {
  return PEOPLE.map(([name, phone]) => {
    const conv = CONVS.find((c) => c.instanceId === instanceId && c.phone === phone);
    const last = conv?.messages[conv.messages.length - 1];
    return { instanceId, contactIdentity: `${phone}@s.whatsapp.net`, jid: `${phone}@s.whatsapp.net`, pnJid: `${phone}@s.whatsapp.net`, lid: null, phone, displayName: name, avatarUrl: null, initials: initials(name), source: "SAVED_CONTACT", hasConversation: !!conv, conversationId: conv?.id ?? null, contactId: null, lastText: last?.text ?? null, lastMessageAt: last?.timestamp ?? null, unreadCount: conv?.unread ?? 0, isPinned: conv?.pinned ?? false, identity: identity(name, phone) };
  });
}

// ---------------------------------------------------------------- fila / campanhas
function totals(total: number, sent: number, failed: number) {
  const pending = Math.max(0, total - sent - failed);
  return { total, pending: Math.max(0, pending - 5), queued: Math.min(pending, 5), sending: pending ? 1 : 0, sent, failed, skipped: 0, cancelled: 0 };
}
function queueItems() {
  const camp = ACCOUNTS.filter((a) => a.campaign?.id === "camp-1");
  const t = camp.reduce((s, a) => ({ total: s.total + a.total, sent: s.sent + a.sent, failed: s.failed + a.failed }), { total: 0, sent: 0, failed: 0 });
  const active = {
    id: "camp-1", kind: "MULTI_CONTACTS", name: "Promo Black Friday", status: "RUNNING", createdAt: iso(5 * HOUR), updatedAt: iso(2 * MIN), completedAt: null,
    round: { current: 3, contactsPerRegion: 50, nextRoundAt: iso(-12 * MIN), cooldown: false },
    totals: totals(t.total, t.sent, t.failed), instances: camp.map((a) => ({ instanceId: a.instanceId, code: a.code, city: a.city, ...totals(a.total, a.sent, a.failed) })),
  };
  const paused = { id: "camp-2", kind: "CONTACTS", name: "Lançamento Linha Verão", status: "PAUSED", createdAt: iso(DAY), updatedAt: iso(3 * HOUR), completedAt: null, totals: totals(207, 88, 1), instances: [{ instanceId: "inst-4a", code: "4A", city: "Erechim", ...totals(207, 88, 1) }] };
  const done = { id: "camp-0", kind: "GROUPS", name: "Aviso de feriado", status: "COMPLETED", createdAt: iso(4 * DAY), updatedAt: iso(4 * DAY), completedAt: iso(4 * DAY - HOUR), totals: { ...totals(3, 3, 0), pending: 0, queued: 0, sending: 0 }, instances: [{ instanceId: "inst-1a", code: "1A", city: "Passo Fundo", ...totals(3, 3, 0), pending: 0, queued: 0, sending: 0 }] };
  return { active: [active, paused], recent: [done] };
}

// ---------------------------------------------------------------- studio
const MODULES = { crm: true, catalog: true, productivity: true, attendance: true, ai: true };
const STAGES = [
  { id: "st-novo", name: "Novo contato", color: "#64748b", sortOrder: 0, outcome: null },
  { id: "st-orc", name: "Orçamento enviado", color: "#3b82f6", sortOrder: 1, outcome: null },
  { id: "st-neg", name: "Negociação", color: "#f97316", sortOrder: 2, outcome: null },
  { id: "st-ganho", name: "Venda fechada", color: "#22c55e", sortOrder: 3, outcome: "WON" },
  { id: "st-perdido", name: "Perdido", color: "#ef4444", sortOrder: 4, outcome: "LOST" },
];
const CARDS = PEOPLE.slice(0, 10).map(([name, phone], i) => ({
  id: `card-${i + 1}`, instanceId: CONVS[i]?.instanceId ?? "inst-1a", contactJid: `${phone}@s.whatsapp.net`, conversationId: CONVS[i]?.id ?? null,
  name, phone, email: null, stageId: STAGES[[0, 1, 1, 2, 3, 2, 3, 1, 4, 3][i]].id, tags: i % 3 === 0 ? ["kit"] : i % 3 === 1 ? ["revenda"] : [],
  value: [189.9, 1240, 560, 2890, 189.9, 740, 1320, 980, null, 415][i], assignee: ["Ana", "Bruno", "Ana", "Carla", "Bruno"][i % 5], notes: null, sortOrder: i, lastActivityAt: iso((i + 1) * 3 * HOUR),
}));
const PRODUCTS = [
  ["Kit Completo Black", "KIT-001", "Kits", 189.9], ["Garrafa Térmica 1L", "GT-100", "Utilidades", 79.9], ["Mochila Executiva", "MO-210", "Acessórios", 249.0],
  ["Caneca Personalizada", "CA-030", "Brindes", 34.9], ["Fone Bluetooth", "FB-550", "Eletrônicos", 159.0], ["Carregador Portátil 10.000mAh", "CP-010", "Eletrônicos", 119.9],
  ["Camiseta Algodão", "CM-001", "Vestuário", 59.9], ["Boné Aba Curva", "BN-020", "Vestuário", 49.9], ["Agenda 2027", "AG-027", "Papelaria", 44.9],
  ["Kit Churrasco", "KC-005", "Kits", 219.0], ["Luminária LED", "LU-300", "Casa", 99.9], ["Squeeze Esportivo", "SQ-750", "Utilidades", 29.9],
].map(([name, sku, category, price], i) => ({ id: `prod-${i + 1}`, name: name as string, description: `${name} — produto de demonstração.`, sku: sku as string, category: category as string, price: price as number, unit: "un", active: i !== 11, hasImage: false, remoteImageUrl: null, sourceId: null, sourceName: null, sourceUrl: null, basePrice: null, lockedFields: [], updatedAt: iso(5 * DAY) }));
type OrderItem = { productId: string | null; name: string; quantity: number; unitPrice: number; subtotal?: number };
const ORDERS = [
  [CONVS[0], "SENT", [[0, 2], [3, 4]]], [CONVS[1], "PAID", [[4, 1]]], [CONVS[6], "SENT", [[2, 1], [11, 3]]],
  [CONVS[7], "DRAFT", [[9, 2], [10, 4]]], [CONVS[3], "CANCELLED", [[6, 3]]], [CONVS[5], "PAID", [[1, 2], [7, 2]]],
].map(([conv, status, lines], i) => {
  const c = conv as Conv;
  const items: OrderItem[] = (lines as number[][]).map(([p, q]) => ({ productId: PRODUCTS[p].id, name: PRODUCTS[p].name, quantity: q, unitPrice: PRODUCTS[p].price, subtotal: +(q * PRODUCTS[p].price).toFixed(2) }));
  const sum = items.reduce((s, it) => s + (it.subtotal ?? 0), 0);
  return { id: `ord-${i + 1}`, number: 1040 + i, instanceId: c.instanceId, conversationId: c.id, contactJid: `${c.phone}@s.whatsapp.net`, customerName: c.name, customerPhone: c.phone, status: status as string, items, discount: 0, shipping: 15, total: +(sum + 15).toFixed(2), notes: null, validUntil: iso(-5 * DAY), sentAt: status === "DRAFT" ? null : iso((i + 1) * 5 * HOUR), createdAt: iso((i + 1) * 6 * HOUR) };
});
let ATTENDANCE = {
  enabled: true, instanceIds: ["inst-3a", "inst-3b"], accountModes: { "inst-3a": "MENU", "inst-3b": "MENU_AI" } as Record<string, "MENU" | "MENU_AI" | "AI">,
  onlyUnsavedContacts: false, timezone: "America/Sao_Paulo",
  businessHours: [0, 1, 2, 3, 4, 5, 6].map((day) => ({ day, enabled: day >= 1 && day <= 6, open: day === 6 ? "09:00" : "08:00", close: day === 6 ? "13:00" : "18:00" })),
  greeting: { enabled: true, text: "Olá! 👋 Obrigado por falar com a gente.", cooldownHours: 12 },
  away: { enabled: true, text: "Estamos fora do horário agora. Respondemos assim que abrirmos!" },
  menu: { enabled: true, intro: "Escolha uma opção:", invalidText: "Não entendi, responda com o número da opção.", options: [
    { key: "1", label: "Fazer um pedido", reply: "Ótimo! Me diga o que você procura.", handoff: false },
    { key: "2", label: "Acompanhar entrega", reply: "Me passe o número do pedido, por favor.", handoff: false },
    { key: "3", label: "Falar com atendente", reply: "Já vou te transferir!", handoff: true },
  ] },
  handoff: { keywords: ["atendente", "humano"], text: "Um atendente vai continuar daqui.", quietHours: 2 },
  ai: { enabled: false, when: "OUTSIDE_HOURS" as const },
};
const AI_CONFIG = { baseUrl: "http://ollama:11434", model: "qwen2.5:3b", temperature: 0.4, businessName: "Loja Demonstração", knowledge: "Entregamos em todo o RS. Frete grátis acima de R$ 200. 5% de desconto no Pix.", tone: "simpático e objetivo", maxReplyChars: 400, includeCatalog: true };

function productivity(range: string) {
  const days = range === "today" ? 1 : range === "30d" ? 30 : 7;
  const daily = Array.from({ length: days }, (_, i) => {
    const d = new Date(now() - (days - 1 - i) * DAY);
    const received = 60 + ((i * 37) % 45);
    return { day: d.toISOString().slice(0, 10), received, sent: Math.round(received * 1.1) };
  });
  const received = daily.reduce((s, d) => s + d.received, 0);
  const sent = daily.reduce((s, d) => s + d.sent, 0);
  return {
    range, totals: { received, sent, conversations: Math.round(received / 3), waiting: 4, avgResponseSeconds: 162 },
    sales: { quotes: 6 * days, sales: Math.round(2.4 * days), revenue: Math.round(1850 * days), conversion: 0.4 },
    funnel: STAGES.map((s) => ({ id: s.id, name: s.name, color: s.color, outcome: s.outcome, count: CARDS.filter((c) => c.stageId === s.id).length })),
    daily,
    accounts: ACCOUNTS.filter((a) => a.status === "READY").map((a, i) => ({ instanceId: a.instanceId, code: a.code, name: a.displayName, received: Math.round(received / 6) - i * 9, sent: Math.round(sent / 6) - i * 7, conversations: 40 - i * 4, avgResponseSeconds: 120 + i * 35, medianResponseSeconds: 90 + i * 20, waiting: i % 3, oldestWaitingAt: i % 3 ? iso((i + 1) * 9 * MIN) : null })),
  };
}

function notifications() {
  const list = CONVS.filter((c) => c.unread > 0).map((c) => {
    const a = accountById(c.instanceId);
    const last = c.messages[c.messages.length - 1];
    return { id: `ntf-${c.id}`, instanceId: c.instanceId, sourceType: "PRIVATE", conversationKey: c.id, conversationId: c.id, displayName: c.name, preview: last.text, unreadCount: c.unread, lastMessageAt: last.timestamp, code: a.code, city: a.city, regionNumber: a.regionNumber, slot: a.slot, senderName: c.name, senderPhone: c.phone, receiverPhone: a.phone };
  });
  return { unreadCount: list.reduce((s, n) => s + n.unreadCount, 0), notifications: list };
}

// ---------------------------------------------------------------- roteador
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

export async function demoResponse(request: Request, path: string[]): Promise<Response> {
  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  const q = url.searchParams;
  const p = path.map((s) => decodeURIComponent(s));
  const route = p.join("/");
  let body: Record<string, unknown> = {};
  if (method !== "GET" && method !== "HEAD") body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

  if (route === "health" || route === "health/ready" || route === "v1/health" || route === "v1/health/ready") return json({ status: "ready" });

  // painel principal
  if (route === "v1/dashboard") {
    const regions = [1, 2, 3, 4].map((n) => ({ regionNumber: n, city: ACCOUNTS.find((a) => a.regionNumber === n)!.city, positions: ACCOUNTS.filter((a) => a.regionNumber === n).map(position) }));
    const qi = queueItems();
    return json({ campaign: { id: "camp-1", name: "Promo Black Friday", status: "RUNNING", batchSize: 5 }, sentToday: 412, queue: { pending: qi.active[0].totals.pending, queued: qi.active[0].totals.queued, sending: 1, total: qi.active[0].totals.total }, regions, workspaces: WORKSPACES });
  }
  if (route === "v1/admin/instance") return json({ instanceId: "inst-adm", code: "ADM", city: "Matriz", displayName: "Administração", enabled: true, status: "READY", sessionStatus: "READY", phoneNumber: "5554990000000", accountName: "Administração", connectedAccountJid: "5554990000000@s.whatsapp.net", connectedAccountPhone: "5554990000000", connectedAccountName: "Administração", connectionQr: null, qrUpdatedAt: null, lastConnectionError: null });
  if (route === "v1/accounts") return json({ accounts: ACCOUNTS.map(position) });
  if (route === "v1/workspaces" && method === "GET") return json({ workspaces: WORKSPACES });
  if (p[0] === "v1" && p[1] === "workspaces") return json({ ok: true, workspaces: WORKSPACES });
  if (route === "v1/ai/status") return json({ available: true, loading: false, loaded: true, model: "qwen2.5:3b", runtime: "ollama (demonstração)", modelSizeBytes: 1_900_000_000, loadMs: 2100, lastInferenceMs: 840, error: null });
  if (route === "v1/notifications") return json(notifications());
  if (p[1] === "notifications") return json({ ok: true });
  if (route === "v1/inbox/events") return new Response(null, { status: 204 });

  // fila
  if (route === "v1/queue") { const qi = queueItems(); const a = qi.active[0].totals; return json({ summary: { pending: a.pending, queued: a.queued, sending: a.sending, total: a.total }, active: qi.active, recent: qi.recent, history: qi.recent }); }
  if (route === "v1/queue/history") { const qi = queueItems(); return json({ items: qi.recent, total: qi.recent.length, take: 10, skip: 0 }); }
  if (p[1] === "queue" && p[4] === "targets") {
    const targets = PEOPLE.slice(0, 12).map(([name, phone], i) => { const a = ACCOUNTS[i % 2]; return { id: `tg-${i}`, instanceId: a.instanceId, code: a.code, city: a.city, recipient: `${name} · ${formatPhone(phone)}`, kind: "CONTACT", status: i < 8 ? "SENT" : i === 8 ? "SENDING" : "QUEUED", updatedAt: iso(i * 2 * MIN), error: null }; });
    return json({ targets, total: targets.length, take: 50, skip: 0 });
  }
  if (p[1] === "queue" || p[1] === "campaigns" || p[1] === "multi-region" || p[1] === "group-publications") return json({ ok: true });

  // caixa de entrada
  if (route === "v1/inbox/conversations" && method === "GET") {
    const inst = q.get("instanceId");
    const list = CONVS.filter((c) => !inst || c.instanceId === inst).sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.messages.at(-1)!.timestamp > a.messages.at(-1)!.timestamp ? 1 : -1));
    return json({ conversations: list.map(convSummary) });
  }
  if (route === "v1/inbox/conversations/start") { const c = CONVS[0]; return json(convDetail(c)); }
  if (p[1] === "inbox" && p[2] === "conversations" && p[3]) {
    const conv = CONVS.find((c) => c.id === p[3]);
    if (!conv) return json({ error: "NOT_FOUND" }, 404);
    if (p[4] === "reply" && method === "POST") {
      const text = String(body.text ?? body.message ?? "").trim() || "(mensagem)";
      const id = nextId("msg");
      conv.messages.push({ id, fromMe: true, text, timestamp: new Date().toISOString(), status: "SENT" });
      return json({ messageId: id });
    }
    if (p[4] === "read") { conv.unread = 0; return json({ ok: true }); }
    if (p[4] === "contact-name") return json({ displayName: String(body.displayName ?? body.name ?? conv.name) });
    if (p[4]) return json({ ok: true });
    return json(convDetail(conv));
  }
  if (route === "v1/inbox/groups" && method === "GET") { const inst = q.get("instanceId"); return json({ groups: GROUPS.map(groupSummary).filter((g) => !inst || g.instanceId === inst) }); }
  if (p[1] === "inbox" && p[2] === "groups" && p[3]) {
    const i = GROUPS.findIndex((g) => g.instanceId === p[3] && g.groupId === p[4]);
    if (i < 0) return json({ error: "NOT_FOUND" }, 404);
    if (p[5] === "reply") return json({ messageId: nextId("gmsg") });
    if (p[5]) return json({ ok: true });
    return json(groupDetail(GROUPS[i], i));
  }
  if (p[1] === "inbox") return json({ ok: true, results: [] });

  // contas / contatos
  if (p[1] === "instances" && p[2]) {
    const inst = p[2];
    if (p[3] === "directory") { const contactsList = directory(inst); return json({ instanceId: inst, accountIdentity: `${accountById(inst).phone}@s.whatsapp.net`, total: contactsList.length, contacts: contactsList }); }
    if (p[3] === "contacts" && !p[4]) { const list = contacts(inst); const elig = list.filter((c) => c.eligible).length; return json({ total: list.length, eligible: elig, audienceCount: elig, audienceAvailable: elig, audienceRule: { mode: "AUTO", marker: null, effectiveMarker: null }, contacts: list }); }
    if (p[3] === "contacts" && p[4] === "eligible-ids") { const ids = contacts(inst).filter((c) => c.eligible).map((c) => c.id); return json({ ids, total: ids.length }); }
    if (p[3] === "contacts" && p[4] === "name-sync-status") return json({ instanceId: inst, slotCode: accountById(inst).code, state: "CONNECTED", accountVerified: true, qrText: null, errorCode: null });
    if (p[3] === "campaign-audience-rule") return json({ mode: "AUTO", marker: null, effectiveMarker: null });
    if (p[3] === "connect") return json({ ok: true, demo: true, message: "Demonstração: nenhuma conta real é conectada." });
    return json({ ok: true });
  }
  if (p[1] === "text-rewrite" || p[1] === "text-generate") { const text = String(body.text ?? body.prompt ?? ""); return json({ text: text ? `${text.trim()} 😊` : "Olá! Tudo bem? Temos novidades para você esta semana.", result: text, ms: 640 }); }

  // studio
  if (p[1] === "studio") {
    const s = p[2];
    if (s === "modules") { if (method === "PUT") Object.assign(MODULES, body); return json(MODULES); }
    if (s === "crm" && p[3] === "stages") return json({ stages: STAGES });
    if (s === "crm" && p[3] === "cards" && !p[4]) { const inst = q.get("instanceId"); return json({ cards: CARDS.filter((c) => !inst || c.instanceId === inst) }); }
    if (s === "crm" && p[3] === "cards" && p[4]) {
      const card = CARDS.find((c) => c.id === p[4]);
      if (p[5] === "move" && card) { card.stageId = String(body.stageId ?? card.stageId); return json(card); }
      if (!card) return json({ ok: true });
      if (method === "PUT") { Object.assign(card, body); return json(card); }
      const conv = CONVS.find((c) => c.id === card.conversationId);
      return json({ ...card, orders: ORDERS.filter((o) => o.customerName === card.name).map((o) => ({ id: o.id, number: o.number, status: o.status, total: o.total, createdAt: o.createdAt })), history: (conv?.messages ?? []).map((m) => ({ id: m.id, fromMe: m.fromMe, text: m.text, timestamp: m.timestamp })) });
    }
    if (s === "products" && !p[3]) { const term = (q.get("search") ?? "").toLowerCase(); const list = PRODUCTS.filter((x) => (q.get("all") ? true : x.active) && (!term || x.name.toLowerCase().includes(term))); return json({ products: list }); }
    if (s === "products" && p[4] === "image") return new Response(null, { status: 404 });
    if (s === "products") return json(PRODUCTS.find((x) => x.id === p[3]) ?? { ok: true });
    if (s === "catalog" && p[3] === "sources" && !p[4] && method === "GET") return json({ sources: [{ id: "src-1", kind: "SHEET", name: "Planilha do fornecedor (demo)", url: null, marginPercent: 35, rounding: "0.90", autoSync: false, lastRunAt: iso(2 * DAY) }] });
    if (s === "catalog") return json({ ok: true, items: [], imported: 0 });
    if (s === "orders" && !p[3] && method === "GET") { const st = q.get("status"); return json({ orders: ORDERS.filter((o) => !st || o.status === st) }); }
    if (s === "orders" && !p[3] && method === "POST") {
      const items = ((body.items as OrderItem[]) ?? []).map((it) => ({ ...it, subtotal: +(it.quantity * it.unitPrice).toFixed(2) }));
      const total = items.reduce((t, it) => t + (it.subtotal ?? 0), 0) - Number(body.discount ?? 0) + Number(body.shipping ?? 0);
      const order = { id: nextId("ord"), number: 1040 + ORDERS.length, instanceId: (body.instanceId as string) ?? null, conversationId: (body.conversationId as string) ?? null, contactJid: (body.contactJid as string) ?? null, customerName: String(body.customerName ?? "Cliente"), customerPhone: (body.customerPhone as string) ?? null, status: "DRAFT", items, discount: Number(body.discount ?? 0), shipping: Number(body.shipping ?? 0), total: +total.toFixed(2), notes: (body.notes as string) ?? null, validUntil: null, sentAt: null, createdAt: new Date().toISOString() };
      ORDERS.unshift(order); return json(order);
    }
    if (s === "orders" && p[3]) {
      const order = ORDERS.find((o) => o.id === p[3]);
      if (!order) return json({ ok: true });
      if (p[4] === "text") return json({ text: `*Orçamento #${order.number}*\n${order.items.map((it) => `• ${it.quantity}x ${it.name} — R$ ${(it.subtotal ?? 0).toFixed(2)}`).join("\n")}\nFrete: R$ ${order.shipping.toFixed(2)}\n*Total: R$ ${order.total.toFixed(2)}*` });
      if (p[4] === "send") { order.status = "SENT"; order.sentAt = new Date().toISOString(); return json(order); }
      if (method === "PUT") { Object.assign(order, body); return json(order); }
      return json(order);
    }
    if (s === "attendance" && !p[3]) { if (method === "PUT") ATTENDANCE = { ...ATTENDANCE, ...(body as object) }; return json(ATTENDANCE); }
    if (s === "attendance" && p[3] === "options") return json({ accounts: ACCOUNTS.map((a) => ({ instanceId: a.instanceId, code: a.code, displayName: a.displayName, ready: a.status === "READY" })) });
    if (s === "attendance") return json({ ok: true, active: false });
    if (s === "productivity") return json(productivity(q.get("range") ?? "7d"));
    if (s === "ai" && !p[3]) { if (method === "PUT") { Object.assign(AI_CONFIG, body); return json(AI_CONFIG); } return json({ config: AI_CONFIG, status: { reachable: true, noGpu: true, model: AI_CONFIG.model, modelInstalled: true, installedModels: ["qwen2.5:3b"], pulling: null, error: null }, suggested: [{ id: "qwen2.5:3b", label: "Qwen 2.5 3B", size: "1,9 GB", note: "Leve, roda sem GPU" }, { id: "llama3.1:8b", label: "Llama 3.1 8B", size: "4,7 GB", note: "Melhor qualidade, pede GPU" }] }); }
    if (s === "ai" && p[3] === "test") return json({ answer: "Olá! Entregamos em todo o RS e o frete é grátis acima de R$ 200. 😊 (resposta de demonstração)", ms: 812 });
    if (s === "ai" && p[3] === "suggest") return json({ suggestion: "Oi! Posso te ajudar com o pedido? Hoje o kit está com 5% de desconto no Pix.", text: "Oi! Posso te ajudar com o pedido? Hoje o kit está com 5% de desconto no Pix.", ms: 700 });
    if (s === "ai") return json({ ok: true, processor: "CPU" });
    return json({ ok: true });
  }

  return method === "GET" ? json({}) : json({ ok: true });
}

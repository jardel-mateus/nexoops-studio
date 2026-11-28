"use client";

import {
  Activity,
  AlertTriangle,
  BarChart3,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  CirclePause,
  CirclePlay,
  Copy,
  Download,
  Globe2,
  ImagePlus,
  Blocks,
  Bot,
  FileText,
  Kanban,
  Package,
  Sparkles,
  LayoutDashboard,
  Mic,
  Link as LinkIcon,
  ListChecks,
  LogOut,
  MapPin,
  MessageSquareText,
  Pencil,
  Pin,
  Phone,
  QrCode,
  RefreshCw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Square,
  Trash2,
  UploadCloud,
  UserMinus,
  UserPlus,
  Users,
  Wifi,
  X,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type {
  ChangeEvent,
  ClipboardEvent as ReactClipboardEvent,
  DragEvent,
  FormEvent,
  MouseEvent,
  ReactNode,
  JSX,
} from "react";
import { QRCodeSVG } from "qrcode.react";
import * as XLSX from "xlsx";
import { confirmNexo, promptNexo, NexoDialogHost } from "./components/nexo-dialog";
import { ConversationSticker } from "./components/conversation-sticker";
import { ConversationAudio } from "./components/conversation-audio";
import { ConversationStickerPicker } from "./components/conversation-sticker-picker";
import { ConversationEmojiPicker } from "./components/conversation-emoji-picker";
import { EmojiNameInput } from "./components/emoji-name-input";
import { ImageContextMenu, type ImageMenuState } from "./components/image-context-menu";
import { ConversationSearch, type ConversationSearchResult } from "./components/conversation-search";
import { ConversationVideo } from "./components/conversation-video";
import { ConversationMessageActions } from "./components/conversation-message-actions";
import { applyFormat, formatShortcut, FormattingToolbar, renderWhatsAppFormatting } from "./components/whatsapp-format";
import { studioApi, type StudioWorkspace } from "./studio/api";
import { StudioShell, type StudioNavItem } from "./studio/studio-shell";
import { WorkspaceBoard } from "./studio/workspace-board";
import { DEFAULT_MODULES, ModulesPage, type StudioModules } from "./studio/modules-page";
import { CrmPage } from "./studio/crm-page";
import { CatalogPage } from "./studio/catalog-page";
import { OrdersPage, type OrderPrefill } from "./studio/orders-page";
import { AttendancePage } from "./studio/attendance-page";
import { ProductivityPage } from "./studio/productivity-page";
import { AiPage } from "./studio/ai-page";
import { ConversationStudioActions, STUDIO_GO_EVENT, studioGo, type StudioGoDetail } from "./studio/conversation-actions";
import { AccountAutomationPicker } from "./studio/account-automation";
import { BrandMark, BrandSettings, useBrand } from "./studio/brand";

type StudioView = "home" | "crm" | "catalog" | "orders" | "attendance" | "productivity" | "ai" | "modules";

type InstanceStatus =
  | "PROVISIONING"
  | "CONNECTING"
  | "QR_REQUIRED"
  | "READY"
  | "PAUSED"
  | "STOPPED"
  | "DEGRADED"
  | "LOGGED_OUT";
type ConsentStatus = "OPTED_IN" | "PENDING" | "OPTED_OUT";
type CampaignContactStatus = "CANDIDATE" | "APPROVED" | "EXCLUDED";
type Panel = "configure" | "connect" | "contacts" | "groups" | "logs";

type RegionalPosition = {
  instanceId: string;
  regionNumber: number;
  slot: "A" | "B";
  code: string;
  city: string;
  displayName: string;
  workspaceId?: string | null;
  sortOrder?: number;
  accentColor?: string | null;
  enabled: boolean;
  status: InstanceStatus;
  sessionStatus: InstanceStatus;
  phoneNumber: string | null;
  accountName: string | null;
  connectedAccountJid?: string | null;
  connectedAccountPhone?: string | null;
  connectedAccountName?: string | null;
  accountIdentityChangedAt?: string | null;
  connectionQr: string | null;
  qrUpdatedAt: string | null;
  lastConnectedAt: string | null;
  lastConnectionError: string | null;
  sourceGroupId: string | null;
  sourceGroupName: string | null;
  campaign: { id: string; name: string; status: string } | null;
  contactCount: number;
  eligibleContactCount: number;
  configuredGroupCount: number;
  unreadMessageCount: number;
  total: number;
  sent: number;
  pending: number;
  failed: number;
  unknown: number;
  progressPercent: number;
  checkpointOrdinal: number;
  latencyEwmaMs: number | null;
  consecutiveFailures: number;
  lastActivityAt: string | null;
};
type AdminConversationAccount = {
  instanceId: string;
  code: "ADM";
  city: string;
  displayName: string;
  enabled: boolean;
  status: InstanceStatus;
  sessionStatus: string;
  phoneNumber: string | null;
  accountName: string | null;
  connectedAccountJid: string | null;
  connectedAccountPhone: string | null;
  connectedAccountName: string | null;
  connectionQr: string | null;
  qrUpdatedAt: string | null;
  lastConnectionError: string | null;
};
type DashboardState = {
  campaign: {
    id: string;
    name: string;
    status: string;
    batchSize: number;
  } | null;
  sentToday: number;
  queue: {
    pending: number;
    queued: number;
    sending: number;
    total: number;
  };
  regions: Array<{
    regionNumber: number;
    city: string;
    positions: RegionalPosition[];
  }>;
  workspaces?: StudioWorkspace[];
};
type QueueTargetTotals = {
  total: number;
  pending: number;
  queued: number;
  sending: number;
  sent: number;
  failed: number;
  skipped: number;
  cancelled: number;
};
type QueueItem = {
  id: string;
  kind: "CONTACTS" | "GROUPS" | "MULTI_CONTACTS" | "MULTI_GROUPS";
  name: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  round?: {
    current: number;
    contactsPerRegion: number;
    nextRoundAt: string | null;
    cooldown: boolean;
    waitingChips?: Array<{ code: string; pending: number }>;
  };
  totals: QueueTargetTotals;
  instances: Array<QueueTargetTotals & { instanceId: string; code: string; city: string }>;
};
type QueueSnapshot = {
  summary: Pick<QueueTargetTotals, "pending" | "queued" | "sending"> & { total: number };
  active: QueueItem[];
  recent: QueueItem[];
  history?: QueueItem[];
};
type QueueHistoryPage = {
  items: QueueItem[];
  total: number;
  take: number;
  skip: number;
};
type QueueTarget = {
  id: string;
  instanceId: string;
  code: string;
  city: string;
  recipient: string;
  kind: "CONTACT" | "GROUP";
  status: string;
  updatedAt: string;
  error: string | null;
};
type QueueTargetPage = {
  targets: QueueTarget[];
  total: number;
  take: number;
  skip: number;
};
type ContactIdentity = {
  jid: string | null;
  phone: string | null;
  formattedPhone: string;
  displayName: string;
  avatarUrl: string | null;
  initials: string;
  source: string;
  isResolved: boolean;
  /** Where the name came from (MANUAL_NEXO, SAVED_CONTACT, PUSH_NAME…). */
  nameSource?: string;
};
/** Names the account saved (here or on the phone): no "Adicionar" button. */
const MULTI_HOLD_REASONS: Record<string, string> = {
  REACHOUT_TIMELOCK: "WhatsApp bloqueou iniciar conversas novas",
  ACCOUNT_RESTRICTED: "WhatsApp recusou mensagens (conta restrita)",
  SESSION_REMOVED: "o WhatsApp desconectou este chip",
  ACCOUNT_BLOCKED: "o WhatsApp bloqueou este chip",
};
const SAVED_CONTACT_NAME_SOURCES = new Set(["MANUAL_NEXO", "MANUAL", "SAVED_CONTACT", "WHATSAPP_CONTACT", "ADDRESS_BOOK", "SELF"]);
type ContactNameSourceStatus = {
  instanceId?: string;
  slotCode?: string | null;
  state: "NOT_CONFIGURED" | "STARTING" | "WAITING_QR" | "CONNECTED" | "ACCOUNT_MISMATCH" | "DISCONNECTED" | "BUSY" | "ERROR";
  accountVerified: boolean;
  qrText: string | null;
  errorCode?: string | null;
};
type Contact = {
  id: string;
  name: string;
  phone: string;
  externalRef: string | null;
  source: string;
  consentStatus: ConsentStatus;
  campaignStatus?: CampaignContactStatus;
  sourceAccountJid?: string | null;
  audienceMatch?: boolean;
  optedInAt: string | null;
  createdAt: string;
  eligible: boolean;
  registered?: boolean;
  identity?: ContactIdentity;
};
type CampaignAudienceRule = {
  mode: "AUTO" | "ALL_ELIGIBLE" | "CUSTOM";
  marker: string | null;
  effectiveMarker: string | null;
};
type CampaignSelectionScope = "AUDIENCE" | "ALL_ELIGIBLE";
type LogEntry = {
  id: string;
  timestamp: string;
  kind: string;
  operation: string;
  result: string;
  campaignId: string | null;
  contact: { name: string | null; phone: string } | null;
  error: string | null;
};
type GroupSummary = {
  id: string;
  name: string;
  canPost: boolean;
  unavailableReason: string | null;
  participantCount?: number;
};
type ContactGroup = {
  id: string;
  name: string;
  canPost: boolean;
  unavailableReason: string | null;
};
type GroupParticipant = {
  id: string;
  name: string | null;
  phone: string | null;
  validPhone: boolean;
  source: string;
  status: "NEW" | "DUPLICATE" | "INVALID";
  consentStatus: ConsentStatus | null;
  identity?: ContactIdentity;
};
type AvailableContact = GroupParticipant;
type ImportPreviewRow = {
  line: number;
  name: string | null;
  phone: string;
  normalizedPhone: string | null;
  status: "NEW" | "DUPLICATE" | "UPDATE_NAME" | "INVALID";
  reason: string | null;
  selected?: boolean;
};
type AiStatus = {
  available: boolean;
  loading: boolean;
  loaded: boolean;
  model: string;
  runtime?: string;
  modelSizeBytes?: number;
  loadMs?: number | null;
  lastInferenceMs?: number | null;
  error: string | null;
};
type OperationalNotification = {
  id: string;
  instanceId: string;
  sourceType: "PRIVATE" | "GROUP";
  conversationKey: string;
  conversationId: string | null;
  displayName: string;
  preview: string | null;
  unreadCount: number;
  lastMessageAt: string;
  code: string | null;
  city: string | null;
  regionNumber: number | null;
  slot: "A" | "B" | null;
  senderName: string | null;
  senderPhone: string | null;
  receiverPhone: string | null;
};
type NotificationToast = OperationalNotification & {
  toastCount: number;
  queuedAt: number;
};
type NotificationConversationMessage = {
  id: string;
  timestamp: string;
  fromMe: boolean;
  direction: string;
  messageType: string;
  text: string | null;
  caption: string | null;
  preview?: string | null;
  senderName?: string | null;
  senderPhone?: string | null;
};
type NotificationConversationDetail = {
  identity: { name: string; phone: string | null };
  code: string | null;
  city: string | null;
  messages: NotificationConversationMessage[];
};
type InboxConversationSummary = {
  id: string;
  instanceId: string;
  contactId: string | null;
  code: string | null;
  city: string | null;
  regionNumber: number | null;
  identity: ContactIdentity;
  lastText: string | null;
  lastMessageAt: string | null;
  unreadCount: number;
  isPinned: boolean;
};
type InboxGroupSummary = {
  id: string;
  kind: "GROUP";
  instanceId: string;
  groupId: string;
  code: string | null;
  city: string | null;
  regionNumber: number | null;
  name: string;
  participantCount: number | null;
  canPost: boolean;
  unreadCount: number;
  lastText: string | null;
  lastMessageAt: string | null;
  senderName: string | null;
  isPinned: boolean;
};
type InboxGroupDetail = InboxGroupSummary & {
  participants: GroupParticipant[];
  hasMoreMessages?: boolean;
  oldestMessageAt?: string | null;
  messages: Array<{
    id: string;
    timestamp: string;
    fromMe: boolean;
    senderJid: string | null;
    senderName: string | null;
    providerMessageId?: string;
    messageType: string;
    text: string | null;
    caption: string | null;
    preview: string | null;
    mediaAvailable: boolean;
    mediaMimeType: string | null;
    mediaFileName: string | null;
    mediaMetadata?: unknown;
    status?: string;
    reactionEmoji?: string | null;
    deletedForEveryone?: boolean;
    quotedMessageId?: string | null;
    edited?: boolean;
  }>;
};
/**
 * Background refreshes are skipped while the Nexo window is minimized or in
 * another tab (they only compete with what the operator opens next).
 */
function pageVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

/** File name for "Baixar": the original name, or a dated one with the right extension. */
function mediaDownloadName(message: { id: string; timestamp: string; mediaMimeType?: string | null; mediaFileName?: string | null; messageType: string }): string {
  if (message.mediaFileName?.trim()) return message.mediaFileName.trim();
  const mime = (message.mediaMimeType ?? "").toLowerCase().split(";")[0] ?? "";
  const extension = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : mime === "image/gif" ? "gif"
    : mime.startsWith("video/") ? (mime.split("/")[1] || "mp4") : mime.startsWith("image/") ? "jpg" : "bin";
  const date = new Date(message.timestamp);
  const stamp = Number.isFinite(date.getTime())
    ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}_${String(date.getHours()).padStart(2, "0")}${String(date.getMinutes()).padStart(2, "0")}`
    : message.id.slice(0, 8);
  return `${message.messageType === "VIDEO" ? "video" : "imagem"}_${stamp}.${extension}`;
}
/** WhatsApp lets a sent text message be edited for 15 minutes. */
function canEditMessage(message: { fromMe: boolean; messageType: string; timestamp: string; id: string }): boolean {
  if (!message.fromMe || message.messageType !== "TEXT" || message.id.startsWith("client-")) return false;
  const sentAt = new Date(message.timestamp).getTime();
  return Number.isFinite(sentAt) && Date.now() - sentAt < 15 * 60_000;
}
type InboxForwardSource =
  | { kind: "PRIVATE"; instanceId: string; messageId: string }
  | { kind: "GROUP"; instanceId: string; groupId: string; messageId: string };
type InboxForwardSearchSnapshot = {
  query: string;
  conversations: InboxConversationSummary[];
  contacts: DirectoryContact[];
  groups: InboxGroupSummary[];
};
type DirectoryContact = {
  instanceId: string;
  contactIdentity: string;
  jid: string;
  pnJid: string | null;
  lid: string | null;
  phone: string | null;
  displayName: string;
  avatarUrl: string | null;
  initials: string;
  source: string;
  hasConversation: boolean;
  conversationId: string | null;
  contactId: string | null;
  lastText: string | null;
  lastMessageAt: string | null;
  unreadCount: number;
  isPinned?: boolean;
  identity: ContactIdentity;
};
/** A chat as a list row, while the contact directory hasn't arrived. */
const directoryContactFromChat = (chat: InboxConversationSummary): DirectoryContact => ({
  instanceId: chat.instanceId,
  contactIdentity: chat.id,
  jid: chat.identity.jid ?? chat.id,
  pnJid: null,
  lid: null,
  phone: chat.identity.phone,
  displayName: chat.identity.displayName,
  avatarUrl: chat.identity.avatarUrl,
  initials: chat.identity.initials,
  source: chat.identity.source,
  hasConversation: true,
  conversationId: chat.id,
  contactId: chat.contactId,
  lastText: chat.lastText,
  lastMessageAt: chat.lastMessageAt,
  unreadCount: chat.unreadCount,
  isPinned: chat.isPinned,
  identity: chat.identity,
});
type InboxConversationDetail = InboxConversationSummary & {
  messages: Array<{
    id: string;
    providerMessageId: string;
    remoteJid: string;
    fromMe: boolean;
    direction: string;
    status: string;
    timestamp: string;
    messageType: string;
    text: string | null;
    caption: string | null;
    mediaMetadata: unknown;
    mediaAvailable: boolean;
    mediaMimeType: string | null;
    mediaFileName: string | null;
    readAt: string | null;
    reactionEmoji?: string | null;
    deletedForEveryone?: boolean;
    quotedMessageId?: string | null;
  }>;
  /** True when older history exists before the loaded window. */
  hasMoreMessages?: boolean;
  oldestMessageAt?: string | null;
  notes: Array<{ id: string; author: string; text: string; createdAt: string }>;
};
type NotificationGroupDetail = {
  sourceGroupName: string | null;
  messages: NotificationConversationMessage[];
};
type NotificationVersion = {
  lastMessageAt: string;
  unreadCount: number;
};
type NotificationSoundProfile =
  | "soft"
  | "classic"
  | "digital"
  | "double"
  | "crystal"
  | "pop"
  | "bell"
  | "pulse"
  | "ping"
  | "chime"
  | "drop"
  | "radar"
  | "knock"
  | "glass"
  | "disabled";
type NotificationPreferences = {
  notifyPrivate: boolean;
  notifyMonitoredGroups: boolean;
  notifyToast: boolean;
  notifySound: boolean;
  notificationSound: NotificationSoundProfile;
  notifySoundVolume: number;
};

const notificationSoundOptions: Array<{
  value: NotificationSoundProfile;
  label: string;
}> = [
  { value: "soft", label: "Suave" },
  { value: "classic", label: "Clássico" },
  { value: "digital", label: "Digital" },
  { value: "double", label: "Duplo" },
  { value: "crystal", label: "Cristal" },
  { value: "pop", label: "Pop" },
  { value: "bell", label: "Sino" },
  { value: "pulse", label: "Pulso" },
  { value: "ping", label: "Ping" },
  { value: "chime", label: "Chime" },
  { value: "drop", label: "Gota" },
  { value: "radar", label: "Radar" },
  { value: "knock", label: "Toque" },
  { value: "glass", label: "Vidro" },
  { value: "disabled", label: "Desativado" },
];
let notificationAudioQueue: Promise<void> = Promise.resolve();
type NotificationTone = {
  frequency: number;
  durationMs: number;
  offsetMs: number;
  type: OscillatorType;
};

const NOTIFICATION_TONES: Record<Exclude<NotificationSoundProfile, "disabled">, readonly NotificationTone[]> = {
  soft: [{ frequency: 660, durationMs: 170, offsetMs: 0, type: "sine" }],
  classic: [{ frequency: 784, durationMs: 180, offsetMs: 0, type: "sine" }],
  digital: [{ frequency: 880, durationMs: 90, offsetMs: 0, type: "square" }, { frequency: 1175, durationMs: 110, offsetMs: 95, type: "square" }],
  double: [{ frequency: 660, durationMs: 120, offsetMs: 0, type: "sine" }, { frequency: 880, durationMs: 150, offsetMs: 135, type: "sine" }],
  crystal: [{ frequency: 1047, durationMs: 180, offsetMs: 0, type: "triangle" }, { frequency: 1568, durationMs: 260, offsetMs: 85, type: "sine" }],
  pop: [{ frequency: 520, durationMs: 90, offsetMs: 0, type: "sine" }],
  bell: [{ frequency: 740, durationMs: 420, offsetMs: 0, type: "sine" }, { frequency: 1480, durationMs: 300, offsetMs: 0, type: "sine" }],
  pulse: [{ frequency: 560, durationMs: 110, offsetMs: 0, type: "triangle" }, { frequency: 560, durationMs: 110, offsetMs: 150, type: "triangle" }],
  ping: [{ frequency: 1320, durationMs: 170, offsetMs: 0, type: "sine" }],
  chime: [{ frequency: 880, durationMs: 210, offsetMs: 0, type: "sine" }, { frequency: 1319, durationMs: 300, offsetMs: 110, type: "sine" }],
  drop: [{ frequency: 980, durationMs: 90, offsetMs: 0, type: "sine" }, { frequency: 620, durationMs: 220, offsetMs: 80, type: "sine" }],
  radar: [{ frequency: 500, durationMs: 120, offsetMs: 0, type: "triangle" }, { frequency: 750, durationMs: 120, offsetMs: 180, type: "triangle" }, { frequency: 1000, durationMs: 120, offsetMs: 360, type: "triangle" }],
  knock: [{ frequency: 180, durationMs: 70, offsetMs: 0, type: "square" }, { frequency: 145, durationMs: 80, offsetMs: 105, type: "square" }],
  glass: [{ frequency: 1568, durationMs: 260, offsetMs: 0, type: "triangle" }, { frequency: 2093, durationMs: 320, offsetMs: 95, type: "sine" }],
};

let notificationAudioContext: AudioContext | null = null;

function getNotificationAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (notificationAudioContext) return notificationAudioContext;
  const AudioContextConstructor =
    window.AudioContext ??
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextConstructor) return null;
  notificationAudioContext = new AudioContextConstructor();
  return notificationAudioContext;
}

function unlockNotificationAudio(): Promise<boolean> {
  const context = getNotificationAudioContext();
  if (!context) return Promise.resolve(false);
  if (context.state === "running") return Promise.resolve(true);
  return context.resume().then(() => context.state === "running").catch(() => false);
}

function playNotificationSound(
  profile: NotificationSoundProfile,
  volume: number,
): Promise<boolean> {
  if (profile === "disabled" || volume <= 0) return Promise.resolve(true);
  const context = getNotificationAudioContext();
  if (!context || context.state !== "running") {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("nexo:notification-audio-blocked"));
    }
    return Promise.resolve(false);
  }
  const tones = NOTIFICATION_TONES[profile] ?? NOTIFICATION_TONES.soft;
  const master = context.createGain();
  master.gain.value = Math.min(1, Math.max(0, volume / 100)) * 0.22;
  master.connect(context.destination);
  const startAt = context.currentTime + 0.01;
  let endAt = startAt;
  for (const tone of tones) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const start = startAt + tone.offsetMs / 1_000;
    const end = start + tone.durationMs / 1_000;
    oscillator.type = tone.type;
    oscillator.frequency.setValueAtTime(tone.frequency, start);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(1, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
    oscillator.connect(gain);
    gain.connect(master);
    oscillator.start(start);
    oscillator.stop(end + 0.02);
    endAt = Math.max(endAt, end);
  }
  window.setTimeout(() => master.disconnect(), Math.ceil((endAt - context.currentTime) * 1_000) + 80);
  return Promise.resolve(true);
}

function queueNotificationSound(
  profile: NotificationSoundProfile,
  volume: number,
): Promise<boolean> {
  if (profile === "disabled" || volume <= 0) return Promise.resolve(true);
  const result = notificationAudioQueue
    .catch(() => undefined)
    .then(() => playNotificationSound(profile, volume));
  notificationAudioQueue = result.then(() => undefined);
  return result;
}

// A rota legada /contacts/import-csv permanece disponível no orquestrador; a interface nova usa prévia e importação idempotente.

const apiBaseUrl = (
  process.env.NEXT_PUBLIC_ORCHESTRATOR_API_BASE_URL ?? "/api/orchestrator"
).replace(/\/$/, "");
const AI_FEATURE_ENABLED = process.env.NEXT_PUBLIC_AI_FEATURE_ENABLED === "true";
const numberFormat = new Intl.NumberFormat("pt-BR");
const dateFormat = new Intl.DateTimeFormat("pt-BR", {
  dateStyle: "short",
  timeStyle: "short",
});
const messageTimeFormat = new Intl.DateTimeFormat("pt-BR", {
  hour: "2-digit",
  minute: "2-digit",
});
const messageDayFormat = new Intl.DateTimeFormat("pt-BR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
});
const allowedMediaMimeTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
  "audio/aac",
  "audio/flac",
  "audio/m4a",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
  "audio/opus",
  "audio/wav",
  "audio/wave",
  "audio/webm",
  "audio/x-m4a",
  "audio/x-wav",
  "application/pdf",
  "application/msword",
  "application/rtf",
  "application/zip",
  "application/vnd.rar",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "text/plain",
  "text/csv",
]);

const statusLabel: Record<InstanceStatus, string> = {
  PROVISIONING: "Não configurado",
  CONNECTING: "Conectando",
  QR_REQUIRED: "Aguardando QR",
  READY: "Pronto",
  PAUSED: "Pausado",
  STOPPED: "Desconectado",
  DEGRADED: "Erro",
  LOGGED_OUT: "Erro",
};

function operationalStatus(
  status: InstanceStatus,
):
  | "NÃO CONFIGURADO"
  | "DESCONECTADA"
  | "AGUARDANDO QR"
  | "CONECTANDO"
  | "PRONTO"
  | "PAUSADO"
  | "ERRO" {
  if (status === "PROVISIONING") return "NÃO CONFIGURADO";
  if (status === "QR_REQUIRED") return "AGUARDANDO QR";
  if (status === "CONNECTING") return "CONECTANDO";
  if (status === "READY") return "PRONTO";
  if (status === "PAUSED") return "PAUSADO";
  if (status === "DEGRADED") return "ERRO";
  if (status === "LOGGED_OUT") return "ERRO";
  return "DESCONECTADA";
}

function formatActivity(value: string | null): string {
  return value ? dateFormat.format(new Date(value)) : "Sem atividade";
}

function formatLatency(value: number | null): string {
  return value === null ? "—" : `${numberFormat.format(value)} ms`;
}

function formatCountdown(value: string | null, now = Date.now()): string {
  if (!value) return "—";
  const remaining = Math.max(0, new Date(value).getTime() - now);
  const totalSeconds = Math.ceil(remaining / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

class ApiError extends Error {
  public constructor(message: string, public readonly code: string | null, public readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiBaseUrl}${path}`, {
    cache: "no-store",
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      message?: string;
      error?: string;
    } | null;
    throw new ApiError(
      body?.message ?? body?.error ?? `API respondeu ${response.status}`,
      body?.error ?? null,
      response.status,
    );
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

function initials(value: string): string {
  const parts = value.trim().split(/\s+/).filter(Boolean);
  return (
    parts.length > 1
      ? `${parts[0]?.[0] ?? ""}${parts[parts.length - 1]?.[0] ?? ""}`
      : value.slice(0, 2)
  ).toUpperCase();
}

function formatContactPhone(phone: string | null | undefined): string {
  if (!phone) return "Número não identificado";
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 13 && digits.startsWith("55"))
    return `+55 ${digits.slice(2, 4)} ${digits.slice(4, 9)}-${digits.slice(9)}`;
  if (digits.length === 12 && digits.startsWith("55"))
    return `+55 ${digits.slice(2, 4)} ${digits.slice(4, 8)}-${digits.slice(8)}`;
  return `+${digits}`;
}

/**
 * A phone number written in a message, as WhatsApp links it: "+55 54 99999-8888",
 * "(54) 99999-8888" or "54999998888". Brazilian numbers without the country
 * code get 55. Dotted sequences (CPF, values) are not phone numbers.
 */
function phoneDigitsFromText(value: string): string | null {
  if (value.trim().startsWith("+")) {
    const international = value.replace(/\D/g, "");
    return international.length >= 10 && international.length <= 15 ? international : null;
  }
  // "054 99639-4414": the leading 0 is the long-distance prefix.
  const digits = value.replace(/\D/g, "").replace(/^0+/, "");
  if (digits.length === 10 || digits.length === 11) return `55${digits}`;
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith("55")) return digits;
  return null;
}

function renderConversationText(value: string, onPhone?: (digits: string, nameHint?: string) => void): ReactNode {
  // A shared contact card arrives as "👤 Name" followed by its numbers: the
  // name goes along with the number so "Adicionar" already suggests it.
  const cardNames = new Map<string, string>();
  for (const block of value.split(/\n\s*\n/)) {
    const lines = block.split("\n");
    const first = lines[0]?.trim() ?? "";
    if (!first.startsWith("👤 ")) continue;
    const name = first.slice("👤 ".length).trim();
    for (const line of lines.slice(1)) {
      const digits = phoneDigitsFromText(line.trim());
      if (digits && name) cardNames.set(digits, name);
    }
  }
  const parts = value.split(/(https?:\/\/[^\s]+)/gi);
  return parts.map((part, index) => {
    if (/^https?:\/\//i.test(part)) {
      return <a key={`${part}-${index}`} href={part} target="_blank" rel="noreferrer">{part}</a>;
    }
    if (!onPhone) return <span key={`${part}-${index}`}>{part}</span>;
    const pieces = part.split(/(\+?\(?\d[\d\s()-]{7,18}\d)/g);
    return <span key={`${part}-${index}`}>{pieces.map((piece, pieceIndex) => {
      const digits = pieceIndex % 2 === 1 ? phoneDigitsFromText(piece) : null;
      return digits
        ? <button key={pieceIndex} type="button" className="conversation-phone-link" onClick={() => onPhone(digits, cardNames.get(digits))} title={`Conversar com ${formatContactPhone(`+${digits}`)}`}>{piece}</button>
        : piece;
    })}</span>;
  });
}

function conversationDayLabel(timestamp: string): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return "Data não identificada";
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const yesterday = new Date(start);
  yesterday.setDate(start.getDate() - 1);
  const messageDay = new Date(date);
  messageDay.setHours(0, 0, 0, 0);
  if (messageDay.getTime() === start.getTime()) return "Hoje";
  if (messageDay.getTime() === yesterday.getTime()) return "Ontem";
  return messageDayFormat.format(date);
}

function conversationTimeLabel(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime())
    ? messageTimeFormat.format(date)
    : "--:--";
}

function conversationStatusLabel(status: string): string {
  switch (status.toUpperCase()) {
    case "PENDING":
    case "QUEUED":
    case "SENDING":
      return "enviando";
    case "SUBMITTED":
      return "aguardando confirmação";
    case "SENT":
      return "enviada";
    case "DELIVERED":
      return "entregue";
    case "READ":
      return "lida";
    case "FAILED":
    case "ERROR":
      return "falha";
    default:
      return "";
  }
}

function phoneFromJid(value: string | null | undefined): string | null {
  if (!value) return null;
  const [local, server] = value.trim().toLowerCase().replace(/:\d+(?=@)/, "").split("@");
  if (!local || (server && server !== "s.whatsapp.net" && server !== "c.us")) return null;
  const digits = local.replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15 ? `+${digits}` : null;
}

function notificationSenderPhone(notification: OperationalNotification): string {
  if (notification.senderPhone) return formatContactPhone(notification.senderPhone);
  if (notification.sourceType !== "PRIVATE") return "Número não identificado";
  return formatContactPhone(phoneFromJid(notification.conversationKey));
}

function notificationHasName(value: string | null | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return Boolean(
    normalized &&
      !["contato", "desconhecido", "nome não disponível", "sem nome"].includes(
        normalized,
      ),
  );
}

function notificationRelativeTime(value: string, now = Date.now()): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "Horário não identificado";
  const elapsed = Math.max(0, now - timestamp);
  const minute = 60_000;
  const hour = 60 * minute;
  if (elapsed < minute) return "Agora";
  if (elapsed < hour) return `há ${Math.floor(elapsed / minute)} min`;
  if (elapsed < 24 * hour) return `há ${Math.floor(elapsed / hour)} h`;
  return dateFormat.format(new Date(timestamp));
}

function notificationPreviewLabel(value: string | null | undefined): string {
  const normalized = value?.trim() ?? "";
  const mediaMatch = normalized.match(/^\[(IMAGE|VIDEO|AUDIO|AUDIO_MESSAGE|PTT|VOICE|DOCUMENT|DOCUMENT_MESSAGE|STICKER)\]$/i);
  if (mediaMatch) {
    const labels: Record<string, string> = {
      IMAGE: "Imagem recebida",
      VIDEO: "Vídeo recebido",
      AUDIO: "Áudio recebido",
      AUDIO_MESSAGE: "Áudio recebido",
      PTT: "Mensagem de voz recebida",
      VOICE: "Mensagem de voz recebida",
      DOCUMENT: "Documento recebido",
      DOCUMENT_MESSAGE: "Documento recebido",
      STICKER: "Figurinha recebida",
    };
    return labels[mediaMatch[1].toUpperCase()] ?? "Mídia recebida";
  }
  if (/^mensagem\s+image$/i.test(normalized)) return "Imagem recebida";
  return normalized || "Mensagem recebida";
}

function notificationAccountLabel(notification: OperationalNotification): string {
  return `${notification.code ?? "Conta"} · ${notification.city ?? "Região não informada"}`;
}

function contactSourceLabel(source: string | null | undefined): string {
  switch ((source ?? "").trim()) {
    case "WHATSAPP_HISTORY":
      return "WhatsApp · histórico";
    case "WHATSAPP_CONTACT":
      return "WhatsApp · contato";
    case "PRIVATE_CHAT":
      return "WhatsApp · conversa";
    case "GROUP_IMPORT":
      return "Grupo";
    case "VCF":
      return "VCF";
    case "CSV_XLSX":
      return "CSV/XLSX";
    case "MANUAL":
      return "Manual";
    default:
      return source?.trim() || "WhatsApp";
  }
}

function resolveContactIdentity(input: {
  identity?: ContactIdentity;
  jid?: string | null;
  name?: string | null;
  phone?: string | null;
  source?: string | null;
}): ContactIdentity {
  if (input.identity) return input.identity;
  const phone = input.phone?.trim() || null;
  const formattedPhone = formatContactPhone(phone);
  const rawName = input.name?.trim() || "";
  const nameDigits = rawName.replace(/\D/g, "");
  const phoneDigits = phone?.replace(/\D/g, "") ?? "";
  const usableName =
    rawName &&
    rawName !== "Nome não disponível" &&
    rawName !== "Sem nome" &&
    (!phoneDigits || nameDigits !== phoneDigits)
      ? rawName
      : "";
  return {
    jid: input.jid ?? null,
    phone,
    formattedPhone,
    displayName: usableName || formattedPhone,
    avatarUrl: null,
    initials: usableName ? initials(usableName) : "•",
    source: contactSourceLabel(input.source),
    isResolved: Boolean(usableName || phone),
  };
}

function normalizeContactRecord(contact: Contact): Contact {
  const identity = resolveContactIdentity({
    identity: contact.identity,
    jid: contact.externalRef ?? `${contact.phone}@s.whatsapp.net`,
    name: contact.name,
    phone: contact.phone,
    source: contact.source,
  });
  return {
    ...contact,
    name: identity.displayName,
    phone: identity.formattedPhone,
    identity,
  };
}

function normalizeParticipantRecord<T extends GroupParticipant>(
  participant: T,
): T {
  const identity = resolveContactIdentity({
    identity: participant.identity,
    jid: participant.id,
    name: participant.name,
    phone: participant.phone,
    source: participant.source,
  });
  return {
    ...participant,
    name: identity.displayName,
    phone: identity.phone,
    identity,
  };
}

function optionalContactName(name: string | null | undefined): string | null {
  if (!name || name === "Nome não disponível" || name === "Sem nome") return null;
  const digits = name.replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 15 && digits.length / Math.max(name.length, 1) > 0.65
    ? null
    : name;
}

function ContactAvatar({
  instanceId,
  identity: providedIdentity,
  jid,
  name,
  phone,
}: {
  instanceId: string;
  identity?: ContactIdentity;
  jid?: string;
  name?: string | null;
  phone?: string | null;
}): JSX.Element {
  const identity =
    providedIdentity ?? resolveContactIdentity({ jid, name, phone });
  const [url, setUrl] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const [photoVersion, setPhotoVersion] = useState(0);
  const elementRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const element = elementRef.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    const timer = window.setInterval(() => setPhotoVersion((version) => version + 1), 5 * 60_000);
    return () => window.clearInterval(timer);
  }, [visible]);
  useEffect(() => {
    if (!visible) return;
    let active = true;
    if (identity.avatarUrl)
      return () => {
        active = false;
      };
    const jid = identity.jid ?? identity.phone ?? "";
    if (!jid)
      return () => {
        active = false;
      };
    void api<{ url: string | null }>(
      `/v1/instances/${instanceId}/contact-avatar?jid=${encodeURIComponent(jid)}`,
    )
      .then((result) => {
        if (active) setUrl(result.url);
      })
      .catch(() => {
        if (active) setUrl(null);
      });
    return () => {
      active = false;
    };
  }, [identity.avatarUrl, identity.jid, identity.phone, instanceId, visible, photoVersion]);
  return (
    <span ref={elementRef} className="contact-avatar" aria-hidden="true">
      {(url ?? identity.avatarUrl) ? (
        <img
          className="contact-avatar-image"
          src={url ?? identity.avatarUrl ?? undefined}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
        />
      ) : (
        identity.initials
      )}
    </span>
  );
}

function ContactIdentityRow({
  instanceId,
  identity,
  trailing,
  className = "",
}: {
  instanceId: string;
  identity: ContactIdentity;
  trailing?: ReactNode;
  className?: string;
}): JSX.Element {
  const hasName =
    identity.displayName !== identity.formattedPhone &&
    identity.displayName !== "Nome não disponível" &&
    identity.displayName !== "Sem nome";
  return (
    <div className={`contact-identity-row ${className}`.trim()}>
      <ContactAvatar instanceId={instanceId} identity={identity} />
      <span className="contact-identity-copy">
        <strong>
          {hasName ? identity.displayName : identity.formattedPhone}
        </strong>
        <small>{identity.formattedPhone}</small>
        <small className="contact-origin">{identity.source}</small>
      </span>
      {trailing}
    </div>
  );
}

export default function Home() {
  const [auth, setAuth] = useState<"loading" | "anonymous" | "authenticated">(
    "loading",
  );
  const [desktopMode, setDesktopMode] = useState<boolean | null>(null);
  const [desktopAuthError, setDesktopAuthError] = useState("");
  const [desktopAuthAttempt, setDesktopAuthAttempt] = useState(0);
  const [dashboard, setDashboard] = useState<DashboardState | null>(null);
  const [adminAccount, setAdminAccount] = useState<AdminConversationAccount | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const studioBrand = useBrand();
  const [view, setView] = useState<StudioView>("home");
  const [modules, setModules] = useState<StudioModules>(DEFAULT_MODULES);
  const [orderPrefill, setOrderPrefill] = useState<OrderPrefill | null>(null);
  const [crmCardId, setCrmCardId] = useState<string | null>(null);
  const [hiddenNav, setHiddenNav] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const value = JSON.parse(window.localStorage.getItem("studio.hiddenNav") ?? "[]") as unknown;
      return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
    } catch {
      return [];
    }
  });
  const updateHiddenNav = (next: string[]) => {
    setHiddenNav(next);
    try {
      window.localStorage.setItem("studio.hiddenNav", JSON.stringify(next));
    } catch {
      // Storage blocked: applies to this tab only.
    }
  };
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<StudioGoDetail>).detail;
      if (!detail) return;
      setConversationsOpen(false);
      setView(detail.view);
      if (detail.view === "crm") setCrmCardId(detail.crmCardId ?? null);
      if (detail.view === "orders") setOrderPrefill(detail.prefill);
      window.scrollTo({ top: 0 });
    };
    const modulesHandler = (event: Event) => {
      const detail = (event as CustomEvent<StudioModules>).detail;
      if (detail) setModules(detail);
    };
    window.addEventListener(STUDIO_GO_EVENT, handler);
    window.addEventListener("nexo:studio-modules", modulesHandler);
    return () => {
      window.removeEventListener(STUDIO_GO_EVENT, handler);
      window.removeEventListener("nexo:studio-modules", modulesHandler);
    };
  }, []);
  useEffect(() => {
    if (auth !== "authenticated") return;
    let cancelled = false;
    void studioApi<StudioModules>("/v1/studio/modules")
      .then((value) => { if (!cancelled) setModules(value); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [auth]);
  const [filters] = useState({
    city: "",
    regionNumber: "",
    status: "" as "" | "CONNECTED" | "DISCONNECTED" | "RUNNING" | "ATTENTION",
    configuredOnly: false,
  });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [selected, setSelected] = useState<RegionalPosition | null>(null);
  const [slotContext, setSlotContext] = useState<RegionalPosition | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [newSendOpen, setNewSendOpen] = useState(false);
  const [newSendPosition, setNewSendPosition] =
    useState<RegionalPosition | null>(null);
  const [multiRegionOpen, setMultiRegionOpen] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [conversationsOpen, setConversationsOpen] = useState(false);
  const [conversationInstanceId, setConversationInstanceId] = useState<string | undefined>();
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [conversationGroupId, setConversationGroupId] = useState<string | undefined>();
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [notificationInstanceId, setNotificationInstanceId] = useState<
    string | undefined
  >();
  const [notificationUnread, setNotificationUnread] = useState(0);
  const [notificationUnreadByInstance, setNotificationUnreadByInstance] = useState<Record<string, number>>({});
  const [notificationToasts, setNotificationToasts] = useState<NotificationToast[]>([]);
  const [notificationAudioBlocked, setNotificationAudioBlocked] = useState(false);
  const notificationSnapshot = useRef<Record<string, NotificationVersion>>({});
  const notificationsInitialized = useRef(false);
  const notificationToastTimes = useRef<Record<string, number>>({});
  const notificationSoundTimes = useRef<Record<string, number>>({});
  const liveNotificationAccountsReady = useRef(false);
  const notificationPreferencesCache = useRef<
    Record<string, { preferences: NotificationPreferences; loadedAt: number }>
  >({});
  const notificationPreferenceRequests = useRef<
    Record<string, Promise<NotificationPreferences | null> | undefined>
  >({});
  const notificationPreferenceRevisions = useRef<Record<string, number>>({});

  const modalOpen = Boolean(
    panel || slotContext || newSendOpen || multiRegionOpen || queueOpen ||
      conversationsOpen || notificationsOpen,
  );
  useEffect(() => {
    const handleAudioBlocked = () => setNotificationAudioBlocked(true);
    const unlock = () => {
      void unlockNotificationAudio().then((unlocked) => {
        if (unlocked) setNotificationAudioBlocked(false);
      });
    };
    window.addEventListener("nexo:notification-audio-blocked", handleAudioBlocked);
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("nexo:notification-audio-blocked", handleAudioBlocked);
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);
  useEffect(() => {
    if (auth === "authenticated") return;
    notificationsInitialized.current = false;
    notificationSnapshot.current = {};
    notificationToastTimes.current = {};
    notificationSoundTimes.current = {};
    liveNotificationAccountsReady.current = false;
    setNotificationUnread(0);
    setNotificationUnreadByInstance({});
  }, [auth]);
  useEffect(() => {
    if (!modalOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [modalOpen]);
  useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // Wizards and the conversation composer own their unsaved-draft guard.
      if (notificationsOpen) setNotificationsOpen(false);
      else if (queueOpen) setQueueOpen(false);
      else if (slotContext) setSlotContext(null);
      else if (conversationsOpen) setConversationsOpen(false);
      else if (multiRegionOpen) setMultiRegionOpen(false);
      else if (newSendOpen) setNewSendOpen(false);
      else if (panel) {
        setSelected(null);
        setPanel(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [conversationsOpen, modalOpen, multiRegionOpen, newSendOpen, notificationsOpen, panel, queueOpen, slotContext]);

  const loadNotificationPreferences = useCallback(
    async (instanceId: string): Promise<NotificationPreferences | null> => {
      const cached = notificationPreferencesCache.current[instanceId];
      if (cached && Date.now() - cached.loadedAt < 5_000) {
        return cached.preferences;
      }
      const pending = notificationPreferenceRequests.current[instanceId];
      if (pending) return pending;
      const revision = notificationPreferenceRevisions.current[instanceId] ?? 0;
      const request = api<NotificationPreferences>(
        `/v1/instances/${instanceId}/notification-preferences`,
      )
        .then((preferences) => {
          if ((notificationPreferenceRevisions.current[instanceId] ?? 0) === revision) {
            notificationPreferencesCache.current[instanceId] = {
              preferences,
              loadedAt: Date.now(),
            };
            return preferences;
          }
          return notificationPreferencesCache.current[instanceId]?.preferences ?? preferences;
        })
        .catch(() => null)
        .finally(() => {
          delete notificationPreferenceRequests.current[instanceId];
        });
      notificationPreferenceRequests.current[instanceId] = request;
      return request;
    },
    [],
  );

  useEffect(() => {
    // The login screen is off by default (DASHBOARD_AUTH_DISABLED). Only an
    // explicit "authenticated: false" from the server shows it; a transient
    // failure (restart, network) retries instead of dropping to a login page.
    let disposed = false;
    const checkSession = (attempt: number) => {
      void fetch("/api/auth/session", { cache: "no-store" })
        .then((response) => response.json())
        .then((body: { authenticated?: boolean }) => {
          if (!disposed) setAuth(body.authenticated === false ? "anonymous" : "authenticated");
        })
        .catch(() => {
          if (!disposed) window.setTimeout(() => checkSession(attempt + 1), Math.min(10_000, 1_000 * (attempt + 1)));
        });
    };
    checkSession(0);
    void fetch("/api/desktop/status", { cache: "no-store" })
      .then((response) => response.json())
      .then((body: { desktop?: boolean }) => setDesktopMode(body.desktop === true))
      .catch(() => setDesktopMode(false));
    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    if (desktopMode !== true || auth !== "anonymous") return;
    let cancelled = false;
    setDesktopAuthError("");
    const desktopApi = (window as Window & {
      nexoDesktop?: { reauth?: () => Promise<unknown> };
    }).nexoDesktop;
    if (!desktopApi?.reauth) {
      setDesktopAuthError("Não foi possível iniciar sua sessão segura.");
      return () => {
        cancelled = true;
      };
    }
    void desktopApi.reauth()
      .then(async () => {
        const response = await fetch("/api/auth/session", { cache: "no-store" });
        const body = (await response.json()) as { authenticated?: boolean };
        if (!response.ok || body.authenticated !== true) throw new Error("Sessão não confirmada.");
        if (!cancelled) {
          setDesktopAuthError("");
          setAuth("authenticated");
          setLoading(true);
        }
      })
      .catch(() => {
        if (!cancelled) setDesktopAuthError("Não foi possível iniciar sua sessão segura.");
      });
    return () => {
      cancelled = true;
    };
  }, [auth, desktopAuthAttempt, desktopMode]);

  const loadDashboard = useCallback(
    async (signal?: AbortSignal) => {
      const query = new URLSearchParams();
      if (filters.city.trim()) query.set("city", filters.city.trim());
      if (filters.regionNumber) query.set("regionNumber", filters.regionNumber);
      try {
        const health = await fetch("/api/health", {
          cache: "no-store",
          signal,
        });
        if (!health.ok)
          throw new Error(
            "O orquestrador ainda não está pronto: PostgreSQL, Redis ou BullMQ sem healthcheck.",
          );
        const response = await fetch(`${apiBaseUrl}/v1/dashboard?${query}`, {
          cache: "no-store",
          signal,
        });
        if (response.status === 401) {
          setAuth("anonymous");
          return;
        }
        if (!response.ok) throw new Error(`API respondeu ${response.status}`);
        setDashboard((await response.json()) as DashboardState);
        // The administrator account is intentionally outside the regional
        // dashboard and campaign selectors: it only exists for conversations.
        try {
          const adminResponse = await fetch(`${apiBaseUrl}/v1/admin/instance`, {
            cache: "no-store",
            signal,
          });
          if (adminResponse.ok) setAdminAccount((await adminResponse.json()) as AdminConversationAccount);
        } catch {
          // The regional dashboard remains usable when the optional
          // administrator endpoint is temporarily unavailable.
        }
        setError("");
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === "AbortError")
          return;
        setError(
          "O dashboard não conseguiu alcançar o orquestrador. Verifique o healthcheck antes de operar.",
        );
      } finally {
        setLoading(false);
      }
    },
    [filters],
  );

  useEffect(() => {
    if (auth !== "authenticated") return;
    const controller = new AbortController();
    const initial = window.setTimeout(
      () => void loadDashboard(controller.signal),
      0,
    );
    const timer = window.setInterval(() => { if (pageVisible()) void loadDashboard(); }, 4_000);
    return () => {
      controller.abort();
      window.clearTimeout(initial);
      window.clearInterval(timer);
    };
  }, [auth, loadDashboard]);
  useEffect(() => {
    // An open tab keeps running the bundle it loaded. When a new version is
    // deployed, reload once so operators never keep a stale (fixed) behavior.
    // The page chunk is referenced as <link rel="modulepreload"> (and/or a script).
    const currentBundle = () => [...document.querySelectorAll<HTMLElement>("link[href*='assets/page-'], script[src*='assets/page-']")]
      .map((element) => (element.getAttribute("href") ?? element.getAttribute("src") ?? "").split("/").pop())
      .find(Boolean) ?? null;
    const loaded = currentBundle();
    if (!loaded) return;
    const timer = window.setInterval(async () => {
      try {
        const html = await (await fetch("/", { cache: "no-store" })).text();
        const served = html.match(/assets\/(page-[A-Za-z0-9_-]+\.js)/)?.[1] ?? null;
        if (served && served !== loaded) window.location.reload();
      } catch {
        // Offline/transient: try again on the next tick.
      }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    const handlePreferencesUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{
        instanceId?: string;
        preferences?: NotificationPreferences;
      }>).detail;
      if (!detail?.instanceId || !detail.preferences) return;
      notificationPreferenceRevisions.current[detail.instanceId] =
        (notificationPreferenceRevisions.current[detail.instanceId] ?? 0) + 1;
      notificationPreferencesCache.current[detail.instanceId] = {
        preferences: detail.preferences,
        loadedAt: Date.now(),
      };
    };
    window.addEventListener(
      "nexo:notification-preferences-updated",
      handlePreferencesUpdated,
    );
    return () =>
      window.removeEventListener(
        "nexo:notification-preferences-updated",
        handlePreferencesUpdated,
      );
  }, []);
  useEffect(() => {
    if (auth !== "authenticated") return;
    let disposed = false;
    let inFlight = false;
    let requestSequence = 0;
    const loadNotifications = () =>
      {
        if (disposed || inFlight) return;
        inFlight = true;
        const requestId = ++requestSequence;
        void api<{
        unreadCount: number;
        notifications: OperationalNotification[];
      }>('/v1/notifications?take=50')
        .then(async (data) => {
          if (disposed || requestId !== requestSequence) return;
          // A freshly started orchestrator can answer with an empty scope while
          // sessions are still being rehydrated. Do not treat the first later
          // history snapshot as a live event; establish the baseline only once
          // a live account is visible or the API already returned rows.
          if (
            !notificationsInitialized.current &&
            data.notifications.length === 0 &&
            !liveNotificationAccountsReady.current
          ) {
            return;
          }
          // Keep versions for notifications that temporarily disappear after being marked seen.
          // This allows a later message from the same conversation to trigger a new toast.
          const nextSnapshot: Record<string, NotificationVersion> = {
            ...notificationSnapshot.current,
          };
          const incomingAlerts: Array<{ notification: OperationalNotification; delta: number }> = [];
          for (const notification of data.notifications) {
            const previous = notificationSnapshot.current[notification.id];
            const previousTimestamp = previous
              ? Date.parse(previous.lastMessageAt)
              : Number.NaN;
            const currentTimestamp = Date.parse(notification.lastMessageAt);
            const messageTimestampAdvanced =
              Number.isFinite(currentTimestamp) &&
              (!Number.isFinite(previousTimestamp) || currentTimestamp > previousTimestamp);
            const unreadAdvanced =
              previous !== undefined && notification.unreadCount > previous.unreadCount;
            if (
              notificationsInitialized.current &&
              (messageTimestampAdvanced || unreadAdvanced) &&
              (typeof document === "undefined" || document.visibilityState === "visible")
            ) {
              incomingAlerts.push({
                notification,
                delta: Math.max(
                  1,
                  previous
                    ? notification.unreadCount - previous.unreadCount
                    : notification.unreadCount,
                ),
              });
            }
            nextSnapshot[notification.id] = {
              lastMessageAt: notification.lastMessageAt,
              unreadCount: notification.unreadCount,
            };
          }
          notificationSnapshot.current = nextSnapshot;
          notificationsInitialized.current = true;
          setNotificationUnread(data.unreadCount);
          setNotificationUnreadByInstance(
            data.notifications.reduce<Record<string, number>>((counts, notification) => {
              counts[notification.instanceId] = (counts[notification.instanceId] ?? 0) + Math.max(0, notification.unreadCount);
              return counts;
            }, {}),
          );
          for (const { notification, delta } of incomingAlerts) {
            // Wake an open Conversations modal immediately when the same
            // notification poll observes a new WhatsApp message. The modal
            // still keeps its own account-scoped polling as a fallback for
            // groups or muted notification categories.
            if (typeof window !== "undefined") {
              window.dispatchEvent(new CustomEvent("nexo:inbox-refresh", {
                detail: { instanceId: notification.instanceId },
              }));
            }
            const preferences = await loadNotificationPreferences(
              notification.instanceId,
            );
            if (!preferences) continue;
            const categoryEnabled = notification.sourceType === "GROUP"
              ? preferences.notifyMonitoredGroups
              : preferences.notifyPrivate;
            if (!categoryEnabled) continue;
            const alertKey = `${notification.instanceId}:${notification.sourceType}:${notification.conversationKey}`;
            const now = Date.now();
            if (
              preferences.notifySound &&
              preferences.notificationSound !== "disabled" &&
              preferences.notifySoundVolume > 0 &&
              now - (notificationSoundTimes.current[alertKey] ?? 0) > 2_500
            ) {
              notificationSoundTimes.current[alertKey] = now;
              void queueNotificationSound(
                preferences.notificationSound,
                preferences.notifySoundVolume,
              ).then((played) => {
                if (!played) setNotificationAudioBlocked(true);
              });
            }
            if (preferences.notifyToast) {
              const previousToastAt = notificationToastTimes.current[alertKey] ?? 0;
              notificationToastTimes.current[alertKey] = now;
              setNotificationToasts((current) => {
                const grouped = previousToastAt > 0 && now - previousToastAt <= 25_000;
                const existing = current.find(
                  (toast) => `${toast.instanceId}:${toast.sourceType}:${toast.conversationKey}` === alertKey,
                );
                if (grouped && existing) {
                  return current
                    .map((toast) =>
                      `${toast.instanceId}:${toast.sourceType}:${toast.conversationKey}` === alertKey
                        ? {
                            ...toast,
                            ...notification,
                            toastCount: toast.toastCount + delta,
                            queuedAt: now,
                          }
                        : toast,
                    )
                    .slice(-3);
                }
                return [
                  ...current,
                  { ...notification, toastCount: Math.max(1, delta), queuedAt: now },
                ].slice(-3);
              });
            }
          }
        })
        .catch(() => undefined)
        .finally(() => {
          if (requestId === requestSequence) inFlight = false;
        });
      };
    loadNotifications();
    // Keep the inbox badge close to WhatsApp Web latency while avoiding a
    // second request when the previous one is still in flight.
    const timer = window.setInterval(() => { if (pageVisible()) loadNotifications(); }, 3_000);
    return () => {
      disposed = true;
      ++requestSequence;
      window.clearInterval(timer);
    };
  }, [auth, loadNotificationPreferences]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      const cutoff = Date.now() - 8_000;
      setNotificationToasts((current) =>
        current.filter((toast) => toast.queuedAt > cutoff),
      );
    }, 500);
    return () => window.clearInterval(timer);
  }, []);

  const execute = async (key: string, operation: () => Promise<void>) => {
    setBusy(key);
    try {
      await operation();
      await loadDashboard();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Operação não concluída.",
      );
    } finally {
      setBusy(null);
    }
  };
  const open = (position: RegionalPosition, nextPanel: Panel) => {
    setSelected(position);
    setPanel(nextPanel);
  };
  const openSlotContext = (position: RegionalPosition) => setSlotContext(position);
  const openConversations = useCallback((instanceId?: string, selectedConversationId?: string, selectedGroupId?: string) => {
    setNotificationsOpen(false);
    setConversationInstanceId(instanceId);
    setConversationId(selectedConversationId);
    setConversationGroupId(selectedGroupId);
    setConversationsOpen(true);
  }, []);
  useEffect(() => {
    const handler = (event: Event) => {
      const position = (event as CustomEvent<RegionalPosition>).detail;
      setNewSendPosition(position);
      setNewSendOpen(true);
    };
    window.addEventListener("nexo:new-send", handler);
    return () => window.removeEventListener("nexo:new-send", handler);
  }, []);
  useEffect(() => {
    const handler = (event: Event) => {
      const detail = (event as CustomEvent<{ instanceId?: string }>).detail;
      openConversations(detail?.instanceId);
    };
    window.addEventListener("nexo:open-conversations", handler);
    return () => window.removeEventListener("nexo:open-conversations", handler);
  }, [openConversations]);
  const runControl = (
    position: RegionalPosition,
    action: "pause" | "resume" | "stop",
  ) =>
    execute(`${position.instanceId}:${action}`, () =>
      api(`/v1/instances/${position.instanceId}/control`, {
        method: "POST",
        body: JSON.stringify({ action }),
      }),
    );

  const positions = useMemo(
    () =>
      (dashboard?.regions.flatMap((region) => region.positions) ?? [])
        // Free accounts may have no description; older screens label an
        // account as "code · city", so fall back to the account name.
        .map((position) => (position.city ? position : { ...position, city: position.displayName })),
    [dashboard],
  );
  // The ADM account joins only the conversation/notification views. Regional
  // tiles, single sends and multi-region campaigns keep using `positions`.
  const conversationPositions = useMemo<RegionalPosition[]>(() => {
    if (!adminAccount) return positions;
    const adminPosition: RegionalPosition = {
      instanceId: adminAccount.instanceId,
      regionNumber: 0,
      slot: "A",
      code: "ADM",
      city: adminAccount.city,
      displayName: adminAccount.displayName,
      enabled: adminAccount.enabled,
      status: adminAccount.status,
      sessionStatus: adminAccount.sessionStatus as InstanceStatus,
      phoneNumber: adminAccount.phoneNumber,
      accountName: adminAccount.accountName,
      connectedAccountJid: adminAccount.connectedAccountJid,
      connectedAccountPhone: adminAccount.connectedAccountPhone,
      connectedAccountName: adminAccount.connectedAccountName,
      connectionQr: adminAccount.connectionQr,
      qrUpdatedAt: adminAccount.qrUpdatedAt,
      lastConnectedAt: null,
      accountIdentityChangedAt: null,
      lastConnectionError: adminAccount.lastConnectionError,
      sourceGroupId: null,
      sourceGroupName: null,
      campaign: null,
      contactCount: 0,
      eligibleContactCount: 0,
      configuredGroupCount: 0,
      unreadMessageCount: 0,
      total: 0,
      sent: 0,
      pending: 0,
      failed: 0,
      unknown: 0,
      progressPercent: 0,
      checkpointOrdinal: 0,
      latencyEwmaMs: null,
      consecutiveFailures: 0,
      lastActivityAt: null,
    };
    return [...positions, adminPosition];
  }, [adminAccount, positions]);
  useEffect(() => {
    // If ADM is the only connected account, the notification baseline must
    // still unlock or the first live alert never reaches the panel.
    liveNotificationAccountsReady.current = conversationPositions.some((position) =>
      ["READY", "PAUSED"].includes(position.sessionStatus),
    );
  }, [conversationPositions]);
  const activePosition = selected
    ? (positions.find(
        (position) => position.instanceId === selected.instanceId,
      ) ?? selected)
    : null;
  const summary = useMemo(
    () =>
      positions.reduce(
        (total, position) => ({
          ready: total.ready + (position.status === "READY" ? 1 : 0),
          attention:
            total.attention +
            (["DEGRADED", "QR_REQUIRED", "LOGGED_OUT"].includes(position.status)
              ? 1
              : 0),
        }),
        { ready: 0, attention: 0 },
      ),
    [positions],
  );
  const openAccount = (instanceId: string) => {
    const position = positions.find((item) => item.instanceId === instanceId);
    if (position) setSlotContext(position);
  };
  const viewAvailable = (candidate: StudioView): boolean =>
    candidate === "home" || candidate === "modules" ||
    (candidate === "crm" && modules.crm) ||
    ((candidate === "catalog" || candidate === "orders") && modules.catalog) ||
    (candidate === "attendance" && modules.attendance) ||
    (candidate === "productivity" && modules.productivity) ||
    (candidate === "ai" && modules.ai);
  const activeView: StudioView = viewAvailable(view) ? view : "home";
  const goTo = (next: StudioView) => {
    setView(next);
    window.scrollTo({ top: 0 });
  };
  const studioAccounts = conversationPositions.map((position) => ({
    instanceId: position.instanceId,
    code: position.code,
    displayName: position.displayName,
    ready: ["READY", "PAUSED"].includes(position.sessionStatus),
  }));
  const moduleGroup = "Atendimento e vendas";
  const moduleNav: StudioNavItem[] = [
    ...(modules.attendance ? [{ key: "attendance", group: moduleGroup, label: "Atendimento 24h", icon: <Bot size={18} />, active: activeView === "attendance", onSelect: () => goTo("attendance") }] : []),
    ...(modules.crm ? [{ key: "crm", group: moduleGroup, label: "CRM", icon: <Kanban size={18} />, active: activeView === "crm", onSelect: () => goTo("crm") }] : []),
    ...(modules.catalog ? [
      { key: "orders", group: moduleGroup, label: "Orçamentos e pedidos", icon: <FileText size={18} />, active: activeView === "orders", onSelect: () => goTo("orders") },
      { key: "catalog", group: moduleGroup, label: "Catálogo", icon: <Package size={18} />, active: activeView === "catalog", onSelect: () => goTo("catalog") },
    ] : []),
    ...(modules.productivity ? [{ key: "productivity", group: moduleGroup, label: "Produtividade", icon: <BarChart3 size={18} />, active: activeView === "productivity", onSelect: () => goTo("productivity") }] : []),
    ...(modules.ai ? [{ key: "ai", group: moduleGroup, label: "Assistente de IA", icon: <Sparkles size={18} />, active: activeView === "ai", onSelect: () => goTo("ai") }] : []),
  ];
  const studioNav: StudioNavItem[] = [
    { key: "home", label: "Início", icon: <LayoutDashboard size={18} />, active: activeView === "home", onSelect: () => goTo("home") },
    { key: "conversations", label: "Conversas", icon: <MessageSquareText size={18} />, badge: notificationUnread, onSelect: () => openConversations() },
    ...moduleNav,
    { key: "multi", group: "Envios", label: "Multi-envio", icon: <Globe2 size={18} />, onSelect: () => setMultiRegionOpen(true) },
    { key: "queue", group: "Envios", label: "Central de envios", icon: <ListChecks size={18} />, badge: dashboard?.queue.total ?? 0, onSelect: () => setQueueOpen(true) },
  ];
  const studioFooterNav: StudioNavItem[] = [
    { key: "modules", label: "Módulos", icon: <Blocks size={18} />, active: activeView === "modules", onSelect: () => goTo("modules") },
    { key: "settings", label: "Configurações", icon: <Settings size={18} />, onSelect: () => setSettingsOpen(true) },
  ];
  // "Início" and "Configurações" always stay, so the menu can never be emptied
  // into a dead end; everything else can be hidden in Configurações › Menu.
  const navOptions = [...studioNav, ...studioFooterNav]
    .filter((item) => item.key !== "home" && item.key !== "settings")
    .map((item) => ({ key: item.key, label: item.label }));
  const visibleNav = studioNav.filter((item) => item.key === "home" || !hiddenNav.includes(item.key));
  const visibleFooterNav = studioFooterNav.filter((item) => item.key === "settings" || !hiddenNav.includes(item.key));
  const viewTitle: Record<StudioView, [string, string]> = {
    home: ["Início", "Visão geral das suas contas e painéis"],
    crm: ["CRM", "Funil de clientes e histórico"],
    catalog: ["Catálogo", "Produtos e serviços"],
    orders: ["Orçamentos e pedidos", "Do orçamento à entrega"],
    attendance: ["Atendimento 24h", "Respostas automáticas"],
    productivity: ["Produtividade", "Desempenho do atendimento"],
    ai: ["Assistente de IA", "IA local da sua empresa"],
    modules: ["Módulos", "Ligue e desligue recursos"],
  };
  const desktopBridgeAvailable = typeof window !== "undefined"
    && Boolean((window as Window & { nexoDesktop?: { reauth?: unknown } }).nexoDesktop?.reauth);

  if (auth === "loading" || desktopMode === null)
    return (
      <main className="auth-screen">
        <p>Verificando sessão segura…</p>
      </main>
    );
  if (auth === "anonymous" && desktopMode === true && desktopBridgeAvailable)
    return (
      <main className="auth-screen">
        <div className="auth-card">
          <p className="eyebrow">NEXO OPS</p>
          <h1>{desktopAuthError ? "Não foi possível iniciar sua sessão" : "Iniciando sessão segura…"}</h1>
          <p>{desktopAuthError || "Aguarde enquanto a aplicação prepara o acesso administrativo."}</p>
          {desktopAuthError && (
            <div className="auth-screen-actions">
              <button className="control-button primary" type="button" onClick={() => setDesktopAuthAttempt((value) => value + 1)}>
                Tentar novamente
              </button>
              <button className="control-button muted" type="button" onClick={() => void (window as Window & { nexoDesktop?: { close?: () => Promise<unknown> } }).nexoDesktop?.close?.()}>
                Fechar
              </button>
            </div>
          )}
        </div>
      </main>
    );
  if (auth === "anonymous")
    return (
      <LoginGate
        onAuthenticated={() => {
          setAuth("authenticated");
          setLoading(true);
        }}
      />
    );

  return (
    <>
      <NexoDialogHost />
      <StudioShell
        brand={{ name: studioBrand.name, tagline: studioBrand.tagline, mark: <BrandMark brand={studioBrand} /> }}
        nav={visibleNav}
        footerNav={visibleFooterNav}
        topbar={
          <>
            <div className="studio-topbar-title">
              <h1>{viewTitle[activeView][0]}</h1>
              <span>{viewTitle[activeView][1]}</span>
            </div>
            <div className="studio-topbar-actions">
              <span className={error ? "studio-status is-error" : summary.attention > 0 ? "studio-status is-warning" : "studio-status"} title={error || undefined}>
                <i /> {error ? "Atenção" : summary.attention > 0 ? `${summary.attention} com problema` : "Sistema online"}
              </span>
              <button
                type="button"
                className="studio-icon-btn"
                aria-label="Notificações"
                onClick={() => {
                  setNotificationInstanceId(undefined);
                  setNotificationsOpen(true);
                }}
              >
                <Bell size={18} />
                {notificationUnread > 0 && <em>{notificationUnread > 99 ? "99+" : notificationUnread}</em>}
              </button>
              <button
                type="button"
                className="studio-btn is-primary"
                onClick={() => {
                  setNewSendPosition(null);
                  setNewSendOpen(true);
                }}
              >
                <Send size={15} /> Novo envio
              </button>
              {/* The login screen is disabled in the browser, so "Sair" only
                  makes sense in the desktop app, where it closes the window. */}
              {desktopMode && desktopBridgeAvailable && (
                <button type="button" className="studio-icon-btn" title="Fechar o Nexo Studio" aria-label="Fechar" onClick={() => window.close()}>
                  <LogOut size={17} />
                </button>
              )}
            </div>
          </>
        }
      >
        {error && (
          <div className="studio-alert" role="alert" style={{ marginBottom: 18 }}>
            <span>{error}</span>
          </div>
        )}
        {activeView === "modules" && <ModulesPage modules={modules} onChange={setModules} />}
        {activeView === "crm" && (
          <CrmPage
            accounts={studioAccounts}
            initialCardId={crmCardId}
            onInitialCardUsed={() => setCrmCardId(null)}
            onOpenConversation={(instanceId, conversationId) => openConversations(instanceId, conversationId ?? undefined)}
          />
        )}
        {activeView === "catalog" && <CatalogPage />}
        {activeView === "orders" && <OrdersPage accounts={studioAccounts} prefill={orderPrefill} onPrefillUsed={() => setOrderPrefill(null)} />}
        {activeView === "attendance" && <AttendancePage accounts={studioAccounts} aiModuleOn={modules.ai} onOpenModules={() => goTo("modules")} />}
        {activeView === "productivity" && <ProductivityPage showSales={modules.catalog} showFunnel={modules.crm} />}
        {activeView === "ai" && <AiPage />}
        {activeView === "home" && (<>
        <section className="studio-kpis" aria-label="Resumo operacional">
          <div className="studio-kpi" style={{ "--kpi-color": "#16a34a" } as React.CSSProperties}>
            <span className="studio-kpi-icon"><Wifi size={20} /></span>
            <div>
              <small>Contas conectadas</small>
              <strong>{summary.ready}<span className="studio-muted" style={{ fontSize: 15, fontWeight: 600 }}>/{positions.length}</span></strong>
              <em>{positions.length === 0 ? "Crie sua primeira conta" : `${positions.length - summary.ready} sem conexão`}</em>
            </div>
          </div>
          <button type="button" className="studio-kpi" style={{ "--kpi-color": "#2563eb" } as React.CSSProperties} onClick={() => setQueueOpen(true)}>
            <span className="studio-kpi-icon"><BarChart3 size={20} /></span>
            <div>
              <small>Fila de envios</small>
              <strong>{numberFormat.format(dashboard?.queue.total ?? 0)}</strong>
              <em>
                {(dashboard?.queue.total ?? 0) > 0
                  ? `${numberFormat.format((dashboard?.queue.pending ?? 0) + (dashboard?.queue.queued ?? 0))} aguardando · ${numberFormat.format(dashboard?.queue.sending ?? 0)} enviando`
                  : "Nenhum envio pendente"}
              </em>
            </div>
          </button>
          <div className="studio-kpi" style={{ "--kpi-color": "#0d9488" } as React.CSSProperties}>
            <span className="studio-kpi-icon"><ShieldCheck size={20} /></span>
            <div>
              <small>Enviados hoje</small>
              <strong>{numberFormat.format(dashboard?.sentToday ?? 0)}</strong>
              <em>desde 00:00 · horário de Brasília</em>
            </div>
          </div>
          <div className="studio-kpi" style={{ "--kpi-color": "#7c3aed" } as React.CSSProperties}>
            <span className="studio-kpi-icon"><Users size={20} /></span>
            <div>
              <small>Contatos cadastrados</small>
              <strong>{numberFormat.format(positions.reduce((sum, position) => sum + position.contactCount, 0))}</strong>
              <em>{numberFormat.format(positions.reduce((sum, position) => sum + position.eligibleContactCount, 0))} disponíveis para envio</em>
            </div>
          </div>
        </section>
        {loading && !dashboard ? (
          <p className="studio-muted">Carregando contas…</p>
        ) : (
          <WorkspaceBoard
            accounts={positions}
            workspaces={dashboard?.workspaces ?? []}
            onOpenAccount={openAccount}
            onConversations={(instanceId) => openConversations(instanceId)}
            onRefresh={() => loadDashboard()}
            adminCard={
              <AdminConversationCard
                account={adminAccount}
                unreadCount={adminAccount ? notificationUnreadByInstance[adminAccount.instanceId] ?? 0 : 0}
                onOpen={() => openConversations(adminAccount?.instanceId)}
                onRefresh={async () => { await loadDashboard(); }}
              />
            }
          />
        )}
        </>)}
      </StudioShell>
      <ThemeControl positions={conversationPositions} open={settingsOpen} onOpenChange={setSettingsOpen} modules={modules} onModulesChange={setModules} navOptions={navOptions} hiddenNav={hiddenNav} onHiddenNavChange={updateHiddenNav} />
      {activePosition && panel && (
        <SlotModal
          position={activePosition}
          panel={panel}
          busy={busy}
          onClose={() => {
            setSelected(null);
            setPanel(null);
          }}
          onExecute={execute}
          onRefresh={loadDashboard}
        />
      )}
      {slotContext && (
        <SlotContextModal
          position={slotContext}
          onClose={() => setSlotContext(null)}
          onOpen={(position, nextPanel) => {
            setSlotContext(null);
            open(position, nextPanel);
          }}
          onNewSend={(position) => {
            setSlotContext(null);
            setNewSendPosition(position);
            setNewSendOpen(true);
          }}
          onConversations={(instanceId) => {
            setSlotContext(null);
            openConversations(instanceId);
          }}
        />
      )}
      {newSendOpen && (
        <UniversalSendDialog
          positions={positions}
          initialPosition={newSendPosition}
          onClose={() => {
            setNewSendOpen(false);
            setNewSendPosition(null);
          }}
          onOpenMulti={() => {
            setNewSendOpen(false);
            setMultiRegionOpen(true);
          }}
          onOpenQueue={() => setQueueOpen(true)}
          onRefresh={loadDashboard}
        />
      )}
      {multiRegionOpen && (
        <MultiRegionSendDialog
          onClose={() => setMultiRegionOpen(false)}
          onRefresh={loadDashboard}
          onOpenQueue={() => setQueueOpen(true)}
        />
      )}
      {queueOpen && <QueueCentralPanel onClose={() => setQueueOpen(false)} />}
      {conversationsOpen && (
        <ConversationCenter
          positions={conversationPositions}
          initialInstanceId={conversationInstanceId}
          initialConversationId={conversationId}
          initialGroupId={conversationGroupId}
          onClose={() => setConversationsOpen(false)}
          onRefresh={loadDashboard}
        />
      )}
      {notificationsOpen && (
        <NotificationPanel
          positions={conversationPositions}
          initialInstanceId={notificationInstanceId}
          onClose={() => setNotificationsOpen(false)}
          onCountChange={setNotificationUnread}
          onRefresh={() => loadDashboard()}
          onOpenConversation={openConversations}
        />
      )}
      {notificationAudioBlocked && (
        <div className="notification-audio-blocked" role="status">
          <span>Som de notificações bloqueado pelo navegador.</span>
          <button
            type="button"
            className="control-button muted"
            onClick={() => {
              void unlockNotificationAudio().then((unlocked) => {
                if (!unlocked) return;
                setNotificationAudioBlocked(false);
                void playNotificationSound("ping", 45);
              });
            }}
          >
            Ativar som
          </button>
        </div>
      )}
      <div className="notification-toast-stack" aria-live="polite">
        {notificationToasts.slice(0, 3).map((toast) => (
          <button
            className="notification-toast"
            key={`${toast.conversationKey}:${toast.queuedAt}`}
            onClick={() => {
              setNotificationInstanceId(toast.instanceId);
              setNotificationToasts((current) => current.filter((item) => item !== toast));
              void api(`/v1/notifications/${toast.id}/read`, { method: "POST" }).catch(() => undefined);
              if (toast.sourceType === "GROUP") {
                openConversations(toast.instanceId, undefined, toast.conversationKey);
              } else {
                openConversations(toast.instanceId, toast.conversationId ?? undefined);
              }
            }}
          >
            <span className="notification-toast-icon"><Bell size={16} /></span>
            <span>
              <strong>{toast.sourceType === "GROUP" ? "Nova mensagem em grupo" : "Nova mensagem"}</strong>
              <small>{toast.code} — {toast.city} · {toast.displayName}</small>
              <em>{toast.toastCount > 1 ? `${toast.toastCount} novas mensagens` : notificationPreviewLabel(toast.preview)}</em>
            </span>
            {/* The X only dismisses the popup; it must not open the chat or
                mark it as read like a click on the popup body does. */}
            <span
              role="button"
              tabIndex={0}
              className="notification-toast-close"
              aria-label="Fechar aviso"
              onClick={(event) => {
                event.stopPropagation();
                setNotificationToasts((current) => current.filter((item) => item !== toast));
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                event.stopPropagation();
                setNotificationToasts((current) => current.filter((item) => item !== toast));
              }}
            ><X size={15} /></span>
          </button>
        ))}
      </div>
    </>
  );
}

function LoginGate({ onAuthenticated }: { onAuthenticated: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!response.ok)
        throw new Error("Credenciais inválidas ou dashboard não configurado.");
      onAuthenticated();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Não foi possível entrar.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="auth-screen">
      <form className="auth-card" onSubmit={submit}>
        <span className="orchestration-brand-mark">
          <img className="nexo-brand-image" src="/brand/nexo-mark-full.png" alt="" />
        </span>
        <p className="eyebrow">ACESSO ADMINISTRATIVO</p>
        <h1>Nexo Ops</h1>
        <p>
          Use a senha inicial armazenada localmente no bootstrap ou a senha
          administrativa definida pela operação.
        </p>
        <label>
          Senha administrativa
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
          />
        </label>
        {error && <p className="form-error">{error}</p>}
        <button className="control-button primary full-button" disabled={busy}>
          {busy ? "Entrando…" : "Entrar no painel"}
        </button>
      </form>
    </main>
  );
}

type StudioTheme = "light" | "dark" | "graphite" | "jm" | "midnight" | "sand";
const STUDIO_THEMES: ReadonlyArray<{ key: StudioTheme; label: string; swatch: [string, string] }> = [
  { key: "light", label: "Claro", swatch: ["#ffffff", "#179864"] },
  { key: "sand", label: "Areia", swatch: ["#f6f3ee", "#c2410c"] },
  { key: "dark", label: "Escuro", swatch: ["#181c20", "#31ad76"] },
  { key: "graphite", label: "Grafite", swatch: ["#282d31", "#4bbd83"] },
  { key: "midnight", label: "Meia-noite", swatch: ["#121a2e", "#6d8bff"] },
  { key: "jm", label: "JM Connect", swatch: ["#17202b", "#f28c13"] },
];
const STUDIO_ACCENTS = ["#179864", "#10b981", "#0ea5e9", "#3b82f6", "#6366f1", "#8b5cf6", "#d946ef", "#ec4899", "#f43f5e", "#f97316", "#eab308", "#64748b"] as const;

function ThemeControl({
  positions,
  open,
  onOpenChange,
  modules,
  onModulesChange,
  navOptions,
  hiddenNav,
  onHiddenNavChange,
}: {
  positions: RegionalPosition[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  modules: StudioModules;
  onModulesChange: (modules: StudioModules) => void;
  navOptions: Array<{ key: string; label: string }>;
  hiddenNav: string[];
  onHiddenNavChange: (hidden: string[]) => void;
}): JSX.Element {
  const [theme, setTheme] = useState<StudioTheme>(() => {
    if (typeof window === "undefined") return "light";
    const stored = window.localStorage.getItem("nexo.theme");
    return STUDIO_THEMES.some((item) => item.key === stored) ? stored as StudioTheme : "light";
  });
  const [accent, setAccent] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      const stored = window.localStorage.getItem("studio.accent");
      return stored && /^#[0-9a-f]{3,8}$/i.test(stored) ? stored : null;
    } catch {
      return null;
    }
  });
  const [radius, setRadius] = useState<"default" | "sharp" | "round">(() => {
    if (typeof window === "undefined") return "default";
    try {
      const stored = window.localStorage.getItem("studio.radius");
      return stored === "sharp" || stored === "round" ? stored : "default";
    } catch {
      return "default";
    }
  });
  useEffect(() => {
    const root = document.documentElement;
    if (accent) {
      root.style.setProperty("--studio-accent", accent);
      root.style.setProperty("--primary", accent);
    } else {
      root.style.removeProperty("--studio-accent");
      root.style.removeProperty("--primary");
    }
    if (radius === "default") delete root.dataset.radius;
    else root.dataset.radius = radius;
    try {
      if (accent) window.localStorage.setItem("studio.accent", accent);
      else window.localStorage.removeItem("studio.accent");
      window.localStorage.setItem("studio.radius", radius);
    } catch {
      // Storage blocked: the choice still applies to this tab.
    }
  }, [accent, radius]);
  const [density, setDensity] = useState<"comfortable" | "compact">(() => {
    if (typeof window === "undefined") return "comfortable";
    return window.localStorage.getItem("nexo.density") === "compact"
      ? "compact"
      : "comfortable";
  });
  // Per-viewer size preferences (percent). Stored only in this browser.
  const readScale = (key: string) => {
    if (typeof window === "undefined") return 100;
    try {
      const value = Number(window.localStorage.getItem(key));
      return Number.isFinite(value) && value >= 80 && value <= 140 ? value : 100;
    } catch {
      return 100;
    }
  };
  const [uiScale, setUiScale] = useState(() => readScale("nexo.uiScale"));
  const [regionScale, setRegionScale] = useState(() => readScale("nexo.regionScale"));
  useEffect(() => {
    document.documentElement.style.setProperty("--nexo-ui-scale", String(uiScale / 100));
    document.documentElement.style.setProperty("--nexo-region-scale", String(regionScale / 100));
    try {
      window.localStorage.setItem("nexo.uiScale", String(uiScale));
      window.localStorage.setItem("nexo.regionScale", String(regionScale));
    } catch {
      // Private mode / blocked storage: the size still applies to this tab.
    }
  }, [uiScale, regionScale]);
  const setOpen = onOpenChange;
  const [section, setSection] = useState<"appearance" | "notifications" | "modules" | "menu">("appearance");
  const [buildFingerprint, setBuildFingerprint] = useState<{ dashboard: { version?: string; commit?: string; builtAt?: string }; orchestrator: { version?: string; commit?: string; builtAt?: string } | null } | null>(null);
  const [notificationInstanceId, setNotificationInstanceId] = useState("");
  const readyPositions = useMemo(
    () => positions.filter((position) => ["READY", "PAUSED"].includes(position.sessionStatus)),
    [positions],
  );
  const selectedNotificationInstanceId = readyPositions.some((position) => position.instanceId === notificationInstanceId)
    ? notificationInstanceId
    : readyPositions[0]?.instanceId ?? "";
  useEffect(() => {
    // Branded themes reuse every tested base rule (light/dark/graphite) and
    // only swap the palette through data-brand, so no existing theme changes.
    const brandMap: Partial<Record<StudioTheme, [string, string]>> = {
      jm: ["graphite", "jm"],
      midnight: ["dark", "midnight"],
      sand: ["light", "sand"],
    };
    const [baseTheme, brand] = brandMap[theme] ?? [theme, null];
    document.documentElement.dataset.theme = baseTheme;
    if (brand) document.documentElement.dataset.brand = brand;
    else delete document.documentElement.dataset.brand;
    document.documentElement.dataset.density = density;
    window.localStorage.setItem("nexo.theme", theme);
    window.localStorage.setItem("nexo.density", density);
  }, [theme, density]);
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void fetch("/api/health", { cache: "no-store" })
      .then((response) => response.json())
      .then((payload: unknown) => {
        if (cancelled || !payload || typeof payload !== "object") return;
        const value = payload as { dashboard?: unknown; orchestrator?: unknown };
        const dashboard = value.dashboard && typeof value.dashboard === "object" ? value.dashboard as { version?: string; commit?: string; builtAt?: string } : null;
        const orchestrator = value.orchestrator && typeof value.orchestrator === "object" ? value.orchestrator as { version?: string; commit?: string; builtAt?: string } : null;
        if (dashboard) setBuildFingerprint({ dashboard, orchestrator });
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [open]);
  return (
    <div className="theme-control" aria-label="Preferências visuais">
      {open && (
        <ModalShell eyebrow="PREFERÊNCIAS" title="Configurações" onClose={() => setOpen(false)} ariaLabel="Configurações" className="settings-modal">
          <div className="modal-body settings-modal-body">
            <p className="settings-modal-subtitle">Preferências do Nexo Studio · aplicadas somente neste navegador.</p>
            <nav className="settings-section-tabs" aria-label="Seções de configurações">
              <button type="button" className={section === "appearance" ? "is-active" : ""} onClick={() => setSection("appearance")}>Aparência</button>
              <button type="button" className={section === "notifications" ? "is-active" : ""} onClick={() => setSection("notifications")}>Notificações</button>
              <button type="button" className={section === "menu" ? "is-active" : ""} onClick={() => setSection("menu")}>Menu</button>
              <button type="button" className={section === "modules" ? "is-active" : ""} onClick={() => setSection("modules")}>Módulos</button>
            </nav>
            {section === "menu" ? (
              <section className="settings-content">
                <p className="studio-hint" style={{ marginBottom: 10 }}>Escolha o que aparece no menu lateral. Esconder não desliga nada: o recurso continua funcionando e pode voltar a qualquer momento. Início e Configurações ficam sempre visíveis.</p>
                <div className="studio-mode-list">
                  {navOptions.map((item) => (
                    <label key={item.key} className="studio-mode-row">
                      <span>{item.label}</span>
                      <span className="studio-switch is-small">
                        <input
                          type="checkbox"
                          checked={!hiddenNav.includes(item.key)}
                          onChange={(event) => onHiddenNavChange(event.target.checked ? hiddenNav.filter((key) => key !== item.key) : [...hiddenNav, item.key])}
                          aria-label={`Mostrar ${item.label} no menu`}
                        />
                        <span aria-hidden="true" />
                      </span>
                    </label>
                  ))}
                </div>
                {hiddenNav.length > 0 && <button type="button" className="control-button muted" style={{ marginTop: 10 }} onClick={() => onHiddenNavChange([])}>Mostrar todos</button>}
              </section>
            ) : section === "modules" ? (
              <section className="settings-content studio-settings-modules">
                <ModulesPage modules={modules} onChange={onModulesChange} compact />
              </section>
            ) : section === "appearance" ? (
              <section className="settings-content" aria-labelledby="settings-appearance-title">
                <h3 id="settings-appearance-title">Aparência</h3>
                <BrandSettings />
                <div className="studio-theme-grid" role="radiogroup" aria-label="Tema">
                  {STUDIO_THEMES.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      role="radio"
                      aria-checked={theme === item.key}
                      className={theme === item.key ? "is-active" : ""}
                      onClick={() => setTheme(item.key)}
                    >
                      <span className="studio-theme-swatch" style={{ background: item.swatch[0] }}><i style={{ background: item.swatch[1] }} /></span>
                      {item.label}
                    </button>
                  ))}
                </div>
                <div className="studio-settings-row">
                  <span>Cor de destaque</span>
                  <div className="studio-swatches" role="radiogroup" aria-label="Cor de destaque">
                    <button type="button" role="radio" aria-checked={accent === null} className={`is-none${accent === null ? " is-active" : ""}`} onClick={() => setAccent(null)} title="Cor do tema">A</button>
                    {STUDIO_ACCENTS.map((swatch) => (
                      <button key={swatch} type="button" role="radio" aria-checked={accent === swatch} className={accent === swatch ? "is-active" : ""} style={{ background: swatch }} onClick={() => setAccent(swatch)} title={swatch} />
                    ))}
                    <label className="studio-swatch-custom" title="Escolher outra cor">
                      <input type="color" value={accent ?? "#179864"} onChange={(event) => setAccent(event.target.value)} aria-label="Cor personalizada" />
                    </label>
                  </div>
                </div>
                <div className="theme-control-fields">
                  <label>
                    Cantos
                    <select value={radius} onChange={(event) => setRadius(event.target.value as typeof radius)}>
                      <option value="sharp">Retos</option>
                      <option value="default">Arredondados</option>
                      <option value="round">Bem arredondados</option>
                    </select>
                  </label>
                  <label>
                    Densidade
                    <select value={density} onChange={(event) => setDensity(event.target.value as typeof density)}>
                      <option value="comfortable">Confortável</option>
                      <option value="compact">Compacta</option>
                    </select>
                  </label>
                </div>
                <div className="settings-scale-fields">
                  <label>
                    <span>Tamanho geral da plataforma <strong>{uiScale}%</strong></span>
                    <input type="range" min={80} max={140} step={5} value={uiScale} onChange={(event) => setUiScale(Number(event.target.value))} aria-label="Tamanho geral da plataforma" />
                    <small>Fontes, botões, listas e janelas.</small>
                  </label>
                  <label>
                    <span>Tamanho dos cartões de contas <strong>{regionScale}%</strong></span>
                    <input type="range" min={80} max={140} step={5} value={regionScale} onChange={(event) => setRegionScale(Number(event.target.value))} aria-label="Tamanho dos cartões de contas" />
                    <small>Cartões das contas dentro dos painéis.</small>
                  </label>
                  <button type="button" className="control-button muted" onClick={() => { setUiScale(100); setRegionScale(100); setAccent(null); setRadius("default"); }}>Voltar ao padrão</button>
                </div>
              </section>
            ) : (
              <section className="settings-content" aria-labelledby="settings-notifications-title">
                <h3 id="settings-notifications-title">Notificações</h3>
                {readyPositions.length > 0 ? (
                  <>
                    <label className="settings-account-select">
                      Conta
                      <select aria-label="Conta das notificações" value={selectedNotificationInstanceId} onChange={(event) => setNotificationInstanceId(event.target.value)}>
                        {readyPositions.map((position) => <option key={position.instanceId} value={position.instanceId}>{position.code} · {position.city}</option>)}
                      </select>
                    </label>
                    {readyPositions.find((position) => position.instanceId === selectedNotificationInstanceId) && (
                      <NotificationPreferencesPanel position={readyPositions.find((position) => position.instanceId === selectedNotificationInstanceId)!} />
                    )}
                  </>
                ) : <p className="empty-panel">Conecte uma conta para configurar notificações.</p>}
              </section>
            )}
            <p className="settings-modal-subtitle" aria-label="Versões instaladas">
              {buildFingerprint
                ? `Nexo Studio ${buildFingerprint.dashboard.version ?? "—"} · Dashboard ${buildFingerprint.dashboard.version ?? "—"} · Orchestrator ${buildFingerprint.orchestrator?.version ?? "indisponível"}`
                : "Versões do sistema: verificando…"}
            </p>
          </div>
        </ModalShell>
      )}
    </div>
  );
}

function Metric({
  icon,
  label,
  value,
  tone,
  detail,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  tone: "green" | "blue" | "amber";
  detail?: string;
  onClick?: () => void;
}) {
  const content = (
    <>
      <span>{icon}</span>
      <div>
        <small>{label}</small>
        <strong>{value}</strong>
        {detail && <em className="metric-detail">{detail}</em>}
      </div>
    </>
  );
  if (onClick) return (
    <button type="button" className={`metric-card tone-${tone} metric-button`} onClick={onClick}>
      {content}
    </button>
  );
  return (
    <div className={`metric-card tone-${tone}`}>
      {content}
    </div>
  );
}

function ModalStepper({
  steps,
  current,
}: {
  steps: readonly string[];
  current: number;
}): JSX.Element {
  return (
    <nav className="modal-stepper" aria-label="Etapas do fluxo">
      {steps.map((step, index) => (
        <span
          key={step}
          className={index < current ? "is-complete" : index === current ? "is-current" : ""}
        >
          <b>{index < current ? "✓" : index + 1}</b>
          <small>{step}</small>
        </span>
      ))}
    </nav>
  );
}

type ModalShellProps = {
  eyebrow?: string;
  title: string;
  onClose: () => void;
  ariaLabel?: string;
  className?: string;
  children: ReactNode;
};

/** Shared visual shell for operational dialogs. It intentionally owns no data
 * or business behavior; consumers keep their existing handlers and payloads. */
function ModalShell({
  eyebrow,
  title,
  onClose,
  ariaLabel,
  className = "",
  children,
}: ModalShellProps) {
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={ariaLabel ?? title}>
      <section className={`slot-modal modal-shell ${className}`.trim()}>
        <header className="modal-shell-header">
          <div>
            {eyebrow && <p className="eyebrow">{eyebrow}</p>}
            <h2>{title}</h2>
          </div>
          <button type="button" className="icon-action" onClick={onClose} aria-label="Fechar">
            <X size={17} />
          </button>
        </header>
        {children}
      </section>
    </div>
  );
}

function ConversationListItem({
  onHover,
  avatar,
  title,
  subtitle,
  preview,
  time,
  unreadCount = 0,
  selected = false,
  isPinned = false,
  onTogglePin,
  onClick,
}: {
  onHover?: () => void;
  avatar: ReactNode;
  title: string;
  subtitle: string;
  preview: string;
  time?: string | null;
  unreadCount?: number;
  selected?: boolean;
  isPinned?: boolean;
  onTogglePin?: () => void;
  onClick: () => void;
}) {
  return (
    <div className="conversation-list-item-shell">
      <button type="button" className={`conversation-list-item ${selected ? "is-selected" : ""}`} onClick={onClick} onMouseEnter={onHover}>
        {avatar}
        <span className="conversation-list-copy">
          <strong>{title}</strong>
          <small>{subtitle}</small>
          <em>{preview}</em>
        </span>
        <span className="conversation-list-meta">
          {time && <time>{conversationTimeLabel(time)}</time>}
          {unreadCount > 0 && <b>{unreadCount > 9 ? "9+" : unreadCount}</b>}
        </span>
      </button>
      {onTogglePin && <button type="button" className={`conversation-pin-toggle ${isPinned ? "is-pinned" : ""}`} onClick={(event) => { event.stopPropagation(); onTogglePin(); }} aria-label={isPinned ? `Desafixar ${title}` : `Fixar ${title}`} title={isPinned ? "Desafixar" : "Fixar"}><Pin size={14} /></button>}
    </div>
  );
}

function canonicalConversationJid(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase().replace(/:\d+(?=@)/, "");
}

function compactReplyPreview(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  if (!normalized) return "Mensagem com mídia";
  return normalized.length > 60 ? `${normalized.slice(0, 60).trimEnd()}…` : normalized;
}

function NotificationItem({
  notification,
  now,
  onOpen,
  onMarkRead,
}: {
  notification: OperationalNotification;
  now: number;
  onOpen: () => void;
  onMarkRead: () => void;
}) {
  const title = notification.sourceType === "GROUP"
    ? notification.displayName
    : notificationHasName(notification.displayName)
      ? notification.displayName
      : notificationSenderPhone(notification);
  return (
    <article
      className={`notification-item ${notification.unreadCount > 0 ? "is-unread" : "is-read"}`}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      aria-label={`Abrir notificação de ${title}`}
    >
      <span className="notification-item-avatar" aria-hidden="true">
        {notification.sourceType === "GROUP" ? <Users size={15} /> : <Bell size={15} />}
      </span>
      <div className="notification-item-main">
        <div className="notification-item-topline">
          <strong>{title}</strong>
          <time>{notificationRelativeTime(notification.lastMessageAt, now)}</time>
        </div>
        <span className="notification-item-context">
          {notification.sourceType === "GROUP"
            ? [notification.senderName || (notification.senderPhone ? formatContactPhone(notification.senderPhone) : null), notificationAccountLabel(notification)].filter(Boolean).join(" · ")
            : `${notificationSenderPhone(notification)} · ${notificationAccountLabel(notification)}`}
        </span>
        <p>{notificationPreviewLabel(notification.preview)}</p>
      </div>
      <div className="notification-item-actions">
        {notification.unreadCount > 0 && <b>{notification.unreadCount > 9 ? "9+" : notification.unreadCount}</b>}
        {notification.unreadCount > 0 && <button type="button" className="icon-action" onClick={(event) => { event.stopPropagation(); onMarkRead(); }} aria-label="Marcar notificação como vista"><Check size={14} /></button>}
      </div>
    </article>
  );
}

function queueStatusLabel(status: string): string {
  switch (status) {
    case "RUNNING": return "ENVIANDO";
    case "QUEUED": return "EM FILA";
    case "PROCESSING": return "ENVIANDO";
    case "PAUSED": return "PAUSADA";
    case "COMPLETED": return "CONCLUÍDA";
    case "PARTIAL": return "PARCIAL";
    case "FAILED": return "COM FALHA";
    case "STOPPED":
    case "CANCELLED": return "CANCELADA";
    default: return status;
  }
}

function queueKindLabel(kind: QueueItem["kind"]): string {
  switch (kind) {
    case "CONTACTS": return "Contatos privados";
    case "GROUPS": return "Grupos";
    case "MULTI_CONTACTS": return "Multi-região · contatos";
    case "MULTI_GROUPS": return "Multi-região · grupos";
  }
}

function QueueCentralPanel({ onClose }: { onClose: () => void }) {
  const [snapshot, setSnapshot] = useState<QueueSnapshot | null>(null);
  const [queueTab, setQueueTab] = useState<"active" | "recent" | "history">("active");
  const [historyPage, setHistoryPage] = useState<QueueHistoryPage | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [targetPages, setTargetPages] = useState<Record<string, QueueTargetPage>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const load = () => api<QueueSnapshot>("/v1/queue")
    .then((data) => {
      setSnapshot(data);
      setError("");
    })
    .catch((cause) => {
      setError(cause instanceof Error ? cause.message : "Não foi possível carregar a fila.");
    });
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 4_000);
    return () => window.clearInterval(timer);
  }, []);

  const loadHistory = async (skip = 0) => {
    setHistoryLoading(true);
    try {
      const page = await api<QueueHistoryPage>(`/v1/queue/history?take=10&skip=${skip}`);
      setHistoryPage((current) => skip === 0 || !current ? page : { ...page, items: [...current.items, ...page.items] });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível carregar o histórico da fila.");
    } finally {
      setHistoryLoading(false);
    }
  };
  useEffect(() => {
    if (queueTab === "history") void loadHistory(0);
  }, [queueTab]);

  const detailsKey = (item: QueueItem) => `${item.kind}:${item.id}`;
  const loadTargets = async (item: QueueItem, skip = 0) => {
    const key = detailsKey(item);
    setBusy((current) => ({ ...current, [`targets:${key}`]: true }));
    try {
      const page = await api<QueueTargetPage>(`/v1/queue/${item.kind}/${item.id}/targets?take=50&skip=${skip}`);
      setTargetPages((current) => ({
        ...current,
        [key]: skip === 0 ? page : { ...page, targets: [...(current[key]?.targets ?? []), ...page.targets] },
      }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível carregar os destinos.");
    } finally {
      setBusy((current) => ({ ...current, [`targets:${key}`]: false }));
    }
  };
  const toggleDetails = (item: QueueItem) => {
    const key = detailsKey(item);
    const opening = !expanded[key];
    setExpanded((current) => ({ ...current, [key]: opening }));
    if (opening && !targetPages[key]) void loadTargets(item);
  };
  const control = async (
    item: QueueItem,
    action: "pause" | "resume" | "stop" | "retry-failed",
  ) => {
    const key = detailsKey(item);
    setBusy((current) => ({ ...current, [`control:${key}`]: true }));
    try {
      await api(`/v1/queue/${item.kind}/${item.id}/control`, {
        method: "POST",
        body: JSON.stringify({ action }),
      });
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Não foi possível atualizar a campanha.");
    } finally {
      setBusy((current) => ({ ...current, [`control:${key}`]: false }));
    }
  };
  const renderItem = (item: QueueItem) => {
    const key = detailsKey(item);
    const targets = targetPages[key];
    const controlBusy = Boolean(busy[`control:${key}`]);
    const active = ["RUNNING", "QUEUED", "PROCESSING", "PAUSED"].includes(item.status);
    const totals = item.totals;
    const completed = totals.sent + totals.failed + totals.skipped + totals.cancelled;
    const progress = totals.total === 0 ? 0 : Math.round((completed / totals.total) * 100);
    return (
      <article className="queue-item" key={`${item.kind}:${item.id}`}>
        <div className="queue-item-head">
          <div>
            <p className="eyebrow">{queueKindLabel(item.kind)}</p>
            <h3>{item.name}</h3>
          </div>
          <span className={`queue-status queue-${item.status.toLowerCase()}`}>{queueStatusLabel(item.status)}</span>
        </div>
        <div className="queue-progress-copy">
          <strong>{numberFormat.format(completed)} / {numberFormat.format(totals.total)}</strong>
          <span>{numberFormat.format(totals.sent)} enviados · {numberFormat.format(totals.sending)} enviando · {numberFormat.format(totals.pending + totals.queued)} pendentes · {numberFormat.format(totals.failed)} falhas</span>
        </div>
        {item.round && (
          <div className="queue-round-copy">
            <strong>Rodada {item.round.current}</strong>
            <span>
              {item.round.cooldown && item.round.nextRoundAt
                ? `TODOS OS CHIPS EM ESPERA · Próximo chip volta em ${formatCountdown(item.round.nextRoundAt, now)}`
                : `Até ${item.round.contactsPerRegion} contatos por chip, depois cada chip espera sozinho · até 8 chips enviando ao mesmo tempo`}
            </span>
            {item.round.waitingChips && item.round.waitingChips.length > 0 && (
              <span className="queue-round-waiting" role="status">
                ⚠ {item.round.waitingChips.map((chip) => `${chip.pending} contato(s) do chip ${chip.code}`).join(" · ")} aguardando o chip reconectar. Os outros chips seguem enviando; se o chip não voltar (ex.: número em análise), use Cancelar para encerrar.
              </span>
            )}
          </div>
        )}
        <div className="instance-progress" aria-label={`${progress}% concluído`}><i style={{ width: `${progress}%` }} /></div>
        <div className="queue-actions">
          {item.status === "PAUSED" ? (
            <button type="button" className="control-button" disabled={controlBusy} onClick={() => void control(item, "resume")}>Retomar</button>
          ) : active ? (
            <button type="button" className="control-button muted" disabled={controlBusy} onClick={() => void control(item, "pause")}>Pausar</button>
          ) : null}
          {active && <button type="button" className="control-button danger" disabled={controlBusy} onClick={() => void control(item, "stop")}>Cancelar</button>}
          {totals.failed > 0 && <button type="button" className="control-button muted" disabled={controlBusy} onClick={() => void control(item, "retry-failed")}>Repetir falhas</button>}
          <button type="button" className="control-button muted queue-details-button" onClick={() => toggleDetails(item)}>
            {expanded[key] ? "Ocultar detalhes" : "Ver detalhes"}
          </button>
        </div>
        {expanded[key] && (
          <div className="queue-instance-list queue-targets">
            {item.instances.map((instance) => (
              <div key={instance.instanceId}>
                <strong>{instance.code} — {instance.city}</strong>
                <span>{numberFormat.format(instance.sent + instance.failed + instance.skipped + instance.cancelled)}/{numberFormat.format(instance.total)} · {numberFormat.format(instance.sent)} enviados · {numberFormat.format(instance.sending)} enviando · {numberFormat.format(instance.pending + instance.queued)} pendentes</span>
              </div>
            ))}
            {busy[`targets:${key}`] && !targets && <p className="empty-panel">Carregando destinos…</p>}
            {targets?.targets.map((target) => (
              <div className="queue-target" key={target.id}>
                <strong>{target.recipient}</strong>
                <span>{target.code} — {target.city} · {queueStatusLabel(target.status)} · {new Date(target.updatedAt).toLocaleString("pt-BR")}</span>
                {target.error && <small>{target.error}</small>}
              </div>
            ))}
            {targets && targets.targets.length < targets.total && (
              <button type="button" className="control-button muted" disabled={busy[`targets:${key}`]} onClick={() => void loadTargets(item, targets.targets.length)}>
                Carregar mais ({numberFormat.format(targets.total - targets.targets.length)})
              </button>
            )}
          </div>
        )}
      </article>
    );
  };
  return (
    <ModalShell eyebrow="FILA OPERACIONAL" title="Central de Envios" onClose={onClose} ariaLabel="Central de envios" className="queue-central-modal modal-lg">
        <div className="modal-body queue-modal-body">
          {error && <p className="form-error">{error}</p>}
          {!snapshot && !error && <p className="empty-panel">Carregando estados persistidos…</p>}
          {snapshot && (
            <>
              <div className="queue-summary">
                <strong>{numberFormat.format(snapshot.summary.total)} na fila</strong>
                <span>{numberFormat.format(snapshot.summary.queued + snapshot.summary.pending)} pendentes · {numberFormat.format(snapshot.summary.sending)} enviando</span>
              </div>
              <nav className="queue-tabs" aria-label="Visão da fila">
                <button type="button" className={queueTab === "active" ? "active" : ""} onClick={() => setQueueTab("active")}>Em andamento <span>{snapshot.active.length}</span></button>
                <button type="button" className={queueTab === "recent" ? "active" : ""} onClick={() => setQueueTab("recent")}>Recentes <span>{snapshot.recent.length}</span></button>
                <button type="button" className={queueTab === "history" ? "active" : ""} onClick={() => setQueueTab("history")}>Histórico</button>
              </nav>
              {queueTab === "active" && (
                <section className="queue-section">
                  {snapshot.active.length ? snapshot.active.map(renderItem) : <p className="empty-panel">Nenhum envio em andamento.</p>}
                </section>
              )}
              {queueTab === "recent" && (
                <section className="queue-section">
                  {snapshot.recent.length ? snapshot.recent.map(renderItem) : <p className="empty-panel">Nenhuma campanha recente.</p>}
                </section>
              )}
              {queueTab === "history" && (
                <section className="queue-section">
                  {historyLoading && !historyPage && <p className="empty-panel">Carregando histórico persistido…</p>}
                  {historyPage?.items.map(renderItem)}
                  {historyPage && historyPage.items.length === 0 && <p className="empty-panel">Nenhum envio encerrado.</p>}
                  {historyPage && historyPage.items.length < historyPage.total && (
                    <button type="button" className="control-button muted" disabled={historyLoading} onClick={() => void loadHistory(historyPage.items.length)}>
                      {historyLoading ? "Carregando…" : `Carregar mais (${numberFormat.format(historyPage.total - historyPage.items.length)})`}
                    </button>
                  )}
                </section>
              )}
            </>
          )}
        </div>
    </ModalShell>
  );
}

function SlotContextModal({
  position,
  onClose,
  onOpen,
  onNewSend,
  onConversations,
}: {
  position: RegionalPosition;
  onClose: () => void;
  onOpen: (position: RegionalPosition, panel: Panel) => void;
  onNewSend: (position: RegionalPosition) => void;
  onConversations: (instanceId: string) => void;
}) {
  const ready = ["READY", "PAUSED"].includes(position.sessionStatus);
  const connectionAction = ready
    ? "Ver conexão"
    : position.phoneNumber
      ? "Reconectar WhatsApp"
      : "Conectar WhatsApp";
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <section className="slot-modal slot-context-modal modal-sm">
        <header>
          <div>
            <p className="eyebrow">{position.code} · {position.city}</p>
            <h2>{position.displayName}</h2>
            <span className="slot-context-account">{position.phoneNumber ?? "Conta WhatsApp não identificada"} · {statusLabel[position.sessionStatus]}</span>
          </div>
          <button className="icon-action" onClick={onClose} aria-label="Fechar"><X size={17} /></button>
        </header>
        <div className="modal-body slot-context-actions">
          <button className="context-action-primary" onClick={() => onConversations(position.instanceId)} disabled={!ready}><MessageSquareText size={17} /><span><strong>Conversas</strong><small>Atendimento desta conta</small></span></button>
          <button className="context-action-primary" onClick={() => onNewSend(position)} disabled={!ready}><Send size={17} /><span><strong>Novo anúncio</strong><small>Enviar para contatos ou grupos</small></span></button>
          <AccountAutomationPicker
            instanceId={position.instanceId}
            onModulesChange={(modules) => window.dispatchEvent(new CustomEvent("nexo:studio-modules", { detail: modules }))}
            onOpenAi={() => { onClose(); studioGo({ view: "ai" }); }}
            onOpenAttendance={() => { onClose(); studioGo({ view: "attendance" }); }}
          />
          <div className="slot-context-grid">
            <button onClick={() => onOpen(position, "contacts")}><Users size={16} /> Contatos</button>
            <button onClick={() => onOpen(position, "groups")}><MessageSquareText size={16} /> Grupos</button>
            <button onClick={() => onOpen(position, ready ? "connect" : "configure")}><RefreshCw size={16} /> {connectionAction}</button>
            <button onClick={() => onOpen(position, "configure")}><Settings size={16} /> Configurar</button>
            <button onClick={() => onOpen(position, "logs")}><Activity size={16} /> Logs</button>
          </div>
        </div>
      </section>
    </div>
  );
}

function PositionCard({
  position,
  busy,
  onControl,
  onOpen,
  onNotifications,
  onConversations,
  onOpenContext,
}: {
  position: RegionalPosition;
  busy: boolean;
  onControl: (
    position: RegionalPosition,
    action: "pause" | "resume" | "stop",
  ) => void;
  onOpen: (position: RegionalPosition, panel: Panel) => void;
  onNotifications: (instanceId: string) => void;
  onConversations: (instanceId: string) => void;
  onOpenContext: (position: RegionalPosition) => void;
}) {
  const openCardContext = (event: MouseEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest("button")) return;
    onOpenContext(position);
  };
  const operationActive = Boolean(
    position.campaign &&
      ["RUNNING", "PAUSED"].includes(position.campaign.status),
  );
  const canPause = operationActive && position.status === "READY";
  const canResume = operationActive && position.status === "PAUSED";
  const whatsappReady = ["READY", "PAUSED"].includes(position.sessionStatus);
  const slotReady =
    whatsappReady &&
    (position.eligibleContactCount > 0 || position.configuredGroupCount > 0);
  if (!whatsappReady) {
    const notConfigured = position.sessionStatus === "PROVISIONING" && !position.enabled;
    const disconnected = ["STOPPED", "LOGGED_OUT"].includes(position.sessionStatus);
    const slotState = notConfigured
      ? "NÃO CONFIGURADO"
      : disconnected
        ? "DESCONECTADO"
        : position.sessionStatus === "DEGRADED"
          ? "ERRO"
          : operationalStatus(position.sessionStatus);
    return (
      <article
        className={`instance-card regional-slot slot-${position.slot.toLowerCase()}`}
        onClick={openCardContext}
      >
        <div className="instance-card-topline">
          <div className="slot-title">
            <span className={`slot-badge slot-${position.slot.toLowerCase()}`}>
              {position.code}
            </span>
            <div>
              <h3>{position.displayName}</h3>
              <p>{notConfigured ? "Nenhuma conta WhatsApp vinculada." : disconnected ? "Não conectado" : position.accountName ?? "Conta WhatsApp"}</p>
              {!notConfigured && !disconnected && position.phoneNumber && (
                <small className="slot-compact-phone">{position.phoneNumber}</small>
              )}
            </div>
          </div>
          <span
            className={`instance-status status-${position.sessionStatus.toLowerCase()}`}
          >
            {statusLabel[position.sessionStatus]}
          </span>
        </div>
        <p className={`slot-readiness-banner ${notConfigured ? "needs-config" : "is-warning"}`}>{slotState}</p>
        <div className="slot-tools">
          <button
            className="primary-tool"
            onClick={() => onOpen(position, "configure")}
          >
            <Settings size={14} /> {notConfigured ? "Configurar WhatsApp" : "Reconectar WhatsApp"}
          </button>
        </div>
      </article>
    );
  }
  return (
    <article
      className={`instance-card regional-slot slot-${position.slot.toLowerCase()}`}
      onClick={openCardContext}
    >
      <div className="instance-card-topline">
        <div className="slot-title">
          <span className={`slot-badge slot-${position.slot.toLowerCase()}`}>
            {position.code}
          </span>
            <div>
              <h3>{position.displayName}</h3>
              <p>
                {position.accountName ??
                position.phoneNumber ??
                "Conta não conectada"}
              </p>
              <small className="slot-compact-phone">
                {position.phoneNumber ?? "Conta não conectada"}
              </small>
            </div>
          </div>
        <span
          className={`instance-status status-${position.sessionStatus.toLowerCase()}`}
        >
          {statusLabel[position.sessionStatus]}
        </span>
      </div>
      <div className="slot-compact-meta" aria-label={`Resumo do slot ${position.code}`}>
        <span>{position.unreadMessageCount > 0 ? `${numberFormat.format(position.unreadMessageCount)} novas` : "Sem novas"}</span>
        <span>{position.configuredGroupCount > 0 ? `${numberFormat.format(position.configuredGroupCount)} grupos` : "Sem grupos"}</span>
      </div>
      <div
        className="slot-readiness"
        aria-label={`Estado operacional do slot ${position.code}`}
      >
        <div>
          <span>WhatsApp</span>
          <strong className={whatsappReady ? "is-ok" : "is-warning"}>
            {whatsappReady
              ? (position.sessionStatus === "PAUSED" ? "⏸ Pausado" : "✓ Pronto")
              : `⚠ ${operationalStatus(position.sessionStatus)}`}
          </strong>
          {position.phoneNumber && <small>{position.phoneNumber}</small>}
        </div>
        <div>
          <span>Contatos</span>
          <strong
            className={position.contactCount > 0 ? "is-ok" : "is-warning"}
          >
            {position.contactCount > 0
              ? `✓ ${numberFormat.format(position.contactCount)} cadastrados`
              : "⚠ 0 cadastrados"}
          </strong>
          <small>
            {numberFormat.format(position.eligibleContactCount)} disponíveis
          </small>
        </div>
        <div>
          <span>Grupos</span>
          <strong
            className={
              position.configuredGroupCount > 0 ? "is-ok" : "is-warning"
            }
          >
            {position.configuredGroupCount > 0
              ? `✓ ${numberFormat.format(position.configuredGroupCount)} configurados`
              : "⚠ 0 configurados"}
          </strong>
          <small>grupos padrão</small>
        </div>
        <button
          className="slot-notification-button"
          onClick={() => onNotifications(position.instanceId)}
        >
          <span>Notificações</span>
          <strong
            className={position.unreadMessageCount > 0 ? "is-warning" : "is-ok"}
          >
            {position.unreadMessageCount > 0
              ? `🔔 ${numberFormat.format(position.unreadMessageCount)} novas`
              : "✓ Nenhuma nova"}
          </strong>
          <small>notificações da conta</small>
        </button>
      </div>
      <p
        className={`slot-readiness-banner ${slotReady ? "is-ready" : "needs-config"}`}
      >
        {slotReady ? "PRONTO" : "CONFIGURAÇÃO INCOMPLETA"}
      </p>
      {operationActive && (
        <>
          <div className="instance-progress-label">
            <span>Progresso da operação</span>
            <strong>{position.progressPercent}%</strong>
          </div>
          <div
            className="instance-progress"
            aria-label={`${position.progressPercent}% concluído`}
          >
            <i style={{ width: `${position.progressPercent}%` }} />
          </div>
          <dl className="instance-facts">
            <div>
              <dt>Processados</dt>
              <dd>{numberFormat.format(position.sent)}</dd>
            </div>
            <div>
              <dt>Checkpoint</dt>
              <dd>#{numberFormat.format(position.checkpointOrdinal)}</dd>
            </div>
            <div>
              <dt>Atividade</dt>
              <dd title={formatActivity(position.lastActivityAt)}>
                {formatActivity(position.lastActivityAt)}
              </dd>
            </div>
            <div>
              <dt>Latência</dt>
              <dd>{formatLatency(position.latencyEwmaMs)}</dd>
            </div>
          </dl>
          <div className="slot-campaign">
            <span>Campanha</span>
            <strong>{position.campaign?.name}</strong>
          </div>
        </>
      )}
      {(position.failed > 0 || position.unknown > 0) && (
        <p className="instance-exception">
          <AlertTriangle size={14} /> {position.failed + position.unknown}{" "}
          registros exigem análise; não são reenviados automaticamente.
        </p>
      )}
      <div className="slot-tools">
        <button
          className="primary-tool"
          onClick={() => onOpen(position, "configure")}
        >
          <Settings size={14} /> Configurar
        </button>
        <button
          onClick={() =>
            window.dispatchEvent(
              new CustomEvent("nexo:new-send", { detail: position }),
            )
          }
        >
          <Send size={14} /> Novo envio
        </button>
        <button onClick={() => onConversations(position.instanceId)}>
          <MessageSquareText size={14} /> Conversas
        </button>
        <button onClick={() => onOpen(position, "logs")}>
          <Activity size={14} /> Logs
        </button>
      </div>
      {operationActive && (
        <div className="instance-controls">
          {canPause && (
            <button
              className="control-button muted"
              onClick={() => onControl(position, "pause")}
              disabled={busy}
            >
              <CirclePause size={15} /> Pausar
            </button>
          )}
          {canResume && (
            <button
              className="control-button primary"
              onClick={() => onControl(position, "resume")}
              disabled={busy}
            >
              <CirclePlay size={15} /> Continuar
            </button>
          )}
          <button
            className="control-button danger"
            onClick={() => onControl(position, "stop")}
            disabled={busy}
          >
            <Square size={14} /> Parar
          </button>
        </div>
      )}
    </article>
  );
}

function RegionTile({
  region,
  onOpen,
}: {
  region: { regionNumber: number; city: string; positions: RegionalPosition[] };
  onOpen: (position: RegionalPosition) => void;
}) {
  const positions = [...region.positions].sort((left, right) => left.slot.localeCompare(right.slot));
  const city = region.city || positions[0]?.city || `Região ${String(region.regionNumber).padStart(2, "0")}`;
  return (
    <article className="region-tile" aria-label={`Região ${String(region.regionNumber).padStart(2, "0")} · ${city}`}>
      <header className="region-tile-header">
        <span className="region-tile-number">{String(region.regionNumber).padStart(2, "0")}</span>
        <strong title={city}>{city}</strong>
      </header>
      <div className="region-tile-slots">
        {positions.map((position) => {
          const connected = ["READY", "PAUSED"].includes(position.sessionStatus);
          const notConfigured = position.sessionStatus === "PROVISIONING" && !position.enabled;
          const attention = position.sessionStatus === "CONNECTING";
          // Any enabled slot without a live session is shown as "Desconectado"
          // and must read red, including one waiting for a new QR Code.
          const tone = connected ? "ready" : notConfigured ? "offline" : attention ? "attention" : "disconnected";
          const suffix = position.phoneNumber ? position.phoneNumber.replace(/\D/g, "").slice(-4) : null;
          const disconnectedLabel = notConfigured ? "Não configurado" : attention ? "Conectando" : "Desconectado";
          return (
            <button
              key={position.instanceId}
              type="button"
              className={`region-slot-row is-${tone}`}
              onClick={() => onOpen(position)}
              title={`${position.code} · ${connected ? `${position.accountName ?? "Conta conectada"}${suffix ? ` · final ${suffix}` : ""}` : disconnectedLabel}`}
            >
              <i aria-hidden="true" />
              <span className="region-slot-code">{position.code}</span>
              <span className="region-slot-account">{connected ? (position.accountName || "Conta conectada") : disconnectedLabel}</span>
              {connected && suffix && <small>••{suffix}</small>}
              {position.unreadMessageCount > 0 && <em aria-label={`${position.unreadMessageCount} notificações não lidas`}>{position.unreadMessageCount > 9 ? "9+" : position.unreadMessageCount}</em>}
            </button>
          );
        })}
      </div>
    </article>
  );
}

function SlotModal({
  position,
  panel,
  busy,
  onClose,
  onExecute,
  onRefresh,
}: {
  position: RegionalPosition;
  panel: Panel;
  busy: string | null;
  onClose: () => void;
  onExecute: (key: string, operation: () => Promise<void>) => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <section className={`slot-modal ${panel === "contacts" || panel === "groups" ? "modal-xl" : "modal-lg"}`}>
        <header>
          <div>
            <p className="eyebrow">
              {position.code} — {position.city}
            </p>
            <h2>
              {panel === "configure"
                ? "Configurar conta"
                : panel === "connect"
                  ? "Conta WhatsApp"
                  : panel === "contacts"
                    ? "Lista de contatos"
                    : panel === "groups"
                      ? "Grupos da conta"
                      : "Logs e histórico"}
            </h2>
          </div>
          <button className="icon-action" onClick={onClose} aria-label="Fechar">
            <X size={17} />
          </button>
        </header>
        {panel === "configure" && (
          <SlotConfigurationPanel
            position={position}
            busy={busy}
            onExecute={onExecute}
            onRefresh={onRefresh}
          />
        )}
        {panel === "connect" && (
          <ConnectPanel
            position={position}
            busy={busy}
            onExecute={onExecute}
            onRefresh={onRefresh}
          />
        )}
        {panel === "contacts" && (
          <ContactsPanel key={`${position.instanceId}:${position.connectedAccountJid ?? ""}`} position={position} onExecute={onExecute} />
        )}
        {panel === "groups" && <GroupManagerPanel position={position} />}
        {panel === "logs" && <LogsPanel position={position} />}
      </section>
    </div>
  );
}

function SlotConfigurationPanel({
  position,
  busy,
  onExecute,
  onRefresh,
}: {
  position: RegionalPosition;
  busy: string | null;
  onExecute: (key: string, operation: () => Promise<void>) => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  const [tab, setTab] = useState<
    "whatsapp" | "contacts" | "groups" | "preferences"
  >("whatsapp");
  return (
    <div className="slot-configuration">
      <nav
        className="slot-configuration-tabs"
        aria-label="Configuração do slot"
      >
        <button
          className={tab === "whatsapp" ? "selected" : ""}
          onClick={() => setTab("whatsapp")}
        >
          <QrCode size={15} /> WhatsApp
        </button>
        <button
          className={tab === "contacts" ? "selected" : ""}
          onClick={() => setTab("contacts")}
        >
          <Users size={15} /> Contatos
        </button>
        <button
          className={tab === "groups" ? "selected" : ""}
          onClick={() => setTab("groups")}
        >
          <MessageSquareText size={15} /> Grupos
        </button>
        <button
          className={tab === "preferences" ? "selected" : ""}
          onClick={() => setTab("preferences")}
        >
          <Settings size={15} /> Preferências
        </button>
      </nav>
      {tab === "whatsapp" && (
        <ConnectPanel
          position={position}
          busy={busy}
          onExecute={onExecute}
          onRefresh={onRefresh}
        />
      )}
      {tab === "contacts" && (
        <ContactsPanel key={`${position.instanceId}:${position.connectedAccountJid ?? ""}`} position={position} onExecute={onExecute} />
      )}
      {tab === "groups" && <GroupManagerPanel position={position} />}
      {tab === "preferences" && (
        <NotificationPreferencesPanel position={position} />
      )}
    </div>
  );
}

function NotificationPreferencesPanel({
  position,
}: {
  position: RegionalPosition;
}) {
  const [preferences, setPreferences] =
    useState<NotificationPreferences | null>(null);
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    let active = true;
    void api<NotificationPreferences>(
      `/v1/instances/${position.instanceId}/notification-preferences`,
    )
      .then((data) => {
        if (active) setPreferences(data);
      })
      .catch((cause) => {
        if (active)
          setNotice(
            cause instanceof Error
              ? cause.message
              : "Não foi possível carregar as preferências.",
          );
      });
    return () => {
      active = false;
    };
  }, [position.instanceId]);
  const save = async () => {
    if (!preferences) return;
    setSaving(true);
    setNotice("");
    try {
      const updated = await api<NotificationPreferences>(
        `/v1/instances/${position.instanceId}/notification-preferences`,
        { method: "PUT", body: JSON.stringify(preferences) },
      );
      setPreferences(updated);
      window.dispatchEvent(
        new CustomEvent("nexo:notification-preferences-updated", {
          detail: { instanceId: position.instanceId, preferences: updated },
        }),
      );
      setNotice("Preferências salvas.");
    } catch (cause) {
      setNotice(
        cause instanceof Error
          ? cause.message
          : "Não foi possível salvar as preferências.",
      );
    } finally {
      setSaving(false);
    }
  };
  const toggle = (
    field:
      | "notifyPrivate"
      | "notifyMonitoredGroups"
      | "notifyToast"
      | "notifySound",
  ) => {
    setPreferences((current) =>
      current ? { ...current, [field]: !current[field] } : current,
    );
  };
  const updateSound = <K extends "notificationSound" | "notifySoundVolume">(
    field: K,
    value: NotificationPreferences[K],
  ) => {
    setPreferences((current) =>
      current ? { ...current, [field]: value } : current,
    );
  };
  if (!preferences)
    return (
      <div className="modal-body">
        <p className="empty-panel">Carregando preferências…</p>
        {notice && <p className="form-error">{notice}</p>}
      </div>
    );
  return (
    <div className="modal-body notification-preferences">
      <p className="data-note">
        Alertas agrupam mensagens por conversa. Somente grupos monitorados geram
        alerta visual.
      </p>
      <label className="notification-preference-option">
        <input
          type="checkbox"
          checked={preferences.notifyPrivate}
          onChange={() => toggle("notifyPrivate")}
        />{" "}
        <span>
          <strong>Mensagens privadas</strong>
          <small>Alertar quando clientes enviarem mensagens privadas.</small>
        </span>
      </label>
      <label className="notification-preference-option">
        <input
          type="checkbox"
          checked={preferences.notifyMonitoredGroups}
          onChange={() => toggle("notifyMonitoredGroups")}
        />{" "}
        <span>
          <strong>Grupos monitorados</strong>
          <small>Alertar somente para grupos marcados como monitorados.</small>
        </span>
      </label>
      <label className="notification-preference-option">
        <input
          type="checkbox"
          checked={preferences.notifyToast}
          onChange={() => toggle("notifyToast")}
        />{" "}
        <span>
          <strong>Mostrar aviso na tela</strong>
          <small>Exibir um popup quando chegar uma nova notificação.</small>
        </span>
      </label>
      <div className="notification-preference-sound-settings">
        <div className="notification-preference-sound-row">
          <label className="notification-preference-option">
            <input
              type="checkbox"
              checked={preferences.notifySound}
              onChange={() => toggle("notifySound")}
            />{" "}
            <span>
              <strong>Som de notificação</strong>
              <small>Tocar um som junto ao alerta.</small>
            </span>
          </label>
          <select
            aria-label="Som de notificação"
            value={preferences.notificationSound}
            onChange={(event) =>
              updateSound(
                "notificationSound",
                event.target.value as NotificationSoundProfile,
              )
            }
          >
            {notificationSoundOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="control-button muted notification-test-sound"
            onClick={() =>
              queueNotificationSound(
                preferences.notificationSound,
                preferences.notifySoundVolume,
              )
            }
          >
            Testar som
          </button>
        </div>
        <label className="notification-volume-control">
          <span>Volume</span>
          <input
            type="range"
            min="0"
            max="100"
            step="5"
            value={preferences.notifySoundVolume}
            aria-label="Volume do som"
            onChange={(event) =>
              updateSound("notifySoundVolume", Number(event.target.value))
            }
          />
          <output>{preferences.notifySoundVolume}%</output>
        </label>
      </div>
      <button
        className="control-button primary"
        onClick={() => void save()}
        disabled={saving}
      >
        {saving ? "Salvando…" : "Salvar preferências"}
      </button>
      {notice && (
        <p
          className={
            notice === "Preferências salvas."
              ? "notification-preference-notice"
              : "form-error"
          }
          role="status"
        >
          {notice}
        </p>
      )}
    </div>
  );
}

/**
 * Polling and reloads return only the newest history window. Merge it into the
 * pages the operator already loaded so older messages do not disappear, and
 * keep optimistic rows that are still being sent.
 */
/** True when a poll brought nothing new: the screen then keeps its state and does not redraw. */
function sameMessages(current: readonly unknown[], latest: ReadonlyArray<{ id: string }>): boolean {
  const known = new Map((current as Array<{ id: string }>).map((message) => [message.id, message]));
  return latest.every((message) => {
    const previous = known.get(message.id);
    return previous !== undefined && JSON.stringify(previous) === JSON.stringify(message);
  });
}

/** Chats opened in this tab, newest last; the oldest leave after 40. */
function rememberChat(chats: Map<string, InboxConversationDetail>, key: string, detail: InboxConversationDetail): void {
  chats.delete(key);
  chats.set(key, detail);
  if (chats.size > 40) chats.delete(chats.keys().next().value as string);
}

function durationLabel(seconds: number): string {
  const minutes = Math.ceil(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}`;
}

function mergeConversationPages(current: InboxConversationDetail | null, result: InboxConversationDetail): InboxConversationDetail {
  if (!current || current.id !== result.id) return result;
  if (result.messages.length > 0 && sameMessages(current.messages, result.messages)) return current;
  const pending = current.messages.filter((message) => message.id.startsWith("client-") && ["SENDING", "PENDING", "FAILED"].includes(message.status));
  const merged = new Map(current.messages.filter((message) => !message.id.startsWith("client-")).map((message) => [message.id, message]));
  result.messages.forEach((message) => merged.set(message.id, message));
  const messages = [...merged.values()].sort((left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp));
  const resultOldest = result.messages[0]?.timestamp;
  const keptOlderPages = Boolean(resultOldest && messages[0] && Date.parse(messages[0].timestamp) < Date.parse(resultOldest));
  return {
    ...result,
    messages: [...messages, ...pending],
    hasMoreMessages: keptOlderPages ? Boolean(current.hasMoreMessages) : Boolean(result.hasMoreMessages),
    oldestMessageAt: messages[0]?.timestamp ?? result.oldestMessageAt ?? null,
  };
}

function quotedReference(message: { quotedMessageId?: string | null; mediaMetadata?: unknown }): { id: string | null; text: string | null } | null {
  const metadata = typeof message.mediaMetadata === "object" && message.mediaMetadata !== null ? message.mediaMetadata as Record<string, unknown> : null;
  const quote = metadata && typeof metadata.quote === "object" && metadata.quote !== null ? metadata.quote as Record<string, unknown> : null;
  const id = message.quotedMessageId?.trim()
    || (typeof quote?.messageId === "string" ? quote.messageId : null)
    || (typeof quote?.id === "string" ? quote.id : null);
  const text = typeof quote?.text === "string" && quote.text.trim() ? quote.text : null;
  return id || text ? { id: id || null, text } : null;
}

/** The contacts panel is slot-shaped; the ADM is an account without region/slot. */
function adminAsPosition(account: AdminConversationAccount): RegionalPosition {
  return {
    instanceId: account.instanceId,
    regionNumber: 0,
    slot: "A",
    code: "ADM",
    city: account.city,
    displayName: account.displayName,
    enabled: account.enabled,
    status: account.status,
    sessionStatus: account.sessionStatus as InstanceStatus,
    phoneNumber: account.phoneNumber,
    accountName: account.accountName,
    connectedAccountJid: account.connectedAccountJid,
    connectedAccountPhone: account.connectedAccountPhone,
    connectedAccountName: account.connectedAccountName,
    connectionQr: account.connectionQr,
    qrUpdatedAt: account.qrUpdatedAt,
    lastConnectedAt: null,
    lastConnectionError: account.lastConnectionError,
    sourceGroupId: null,
    sourceGroupName: null,
    campaign: null,
    contactCount: 0,
    eligibleContactCount: 0,
    configuredGroupCount: 0,
    unreadMessageCount: 0,
    total: 0,
    sent: 0,
    pending: 0,
    failed: 0,
    unknown: 0,
    progressPercent: 0,
    checkpointOrdinal: 0,
    latencyEwmaMs: null,
    consecutiveFailures: 0,
    lastActivityAt: null,
  };
}

function AdminConversationCard({
  account,
  unreadCount = 0,
  onOpen,
  onRefresh,
}: {
  account: AdminConversationAccount | null;
  unreadCount?: number;
  onOpen: () => void;
  onRefresh: () => Promise<void>;
}): JSX.Element | null {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [connectionModalOpen, setConnectionModalOpen] = useState(false);
  const [contactsOpen, setContactsOpen] = useState(false);

  if (!account) return null;
  const connected = ["READY", "PAUSED"].includes(account.sessionStatus);
  const connect = async () => {
    setBusy(true);
    setNotice("");
    try {
      await api(`/v1/admin/instance`, { method: "POST" });
      await api(`/v1/instances/${encodeURIComponent(account.instanceId)}/connect`, { method: "POST" });
      await onRefresh();
      setConnectionModalOpen(true);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Não foi possível conectar o WhatsApp administrador.");
    } finally {
      setBusy(false);
    }
  };
  const disconnect = async () => {
    setBusy(true);
    setNotice("");
    try {
      await api(`/v1/instances/${encodeURIComponent(account.instanceId)}/disconnect`, { method: "POST" });
      await onRefresh();
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Não foi possível desconectar o WhatsApp administrador.");
    } finally {
      setBusy(false);
    }
  };
  const removeAccount = async () => {
    const confirmation = await promptNexo("Digite REMOVER ADM para trocar a conta e apagar as credenciais atuais.");
    if (confirmation?.trim() !== "REMOVER ADM") return;
    setBusy(true);
    setNotice("");
    try {
      await api(`/v1/instances/${encodeURIComponent(account.instanceId)}/account`, {
        method: "DELETE",
        body: JSON.stringify({ confirmation: "REMOVER ADM" }),
      });
      setConnectionModalOpen(false);
      await onRefresh();
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Não foi possível remover a conta administradora.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section className="admin-conversation-card" aria-label="WhatsApp administrador">
        <div className="admin-conversation-copy">
          <div className="admin-conversation-title">
            <ShieldCheck size={17} />
            <div>
              <p className="eyebrow">CONVERSAS SEPARADAS</p>
              <h3>Administrador</h3>
            </div>
            {unreadCount > 0 && <span className="admin-conversation-unread" aria-label={`${unreadCount} notificações não lidas`}>{unreadCount > 9 ? "9+" : unreadCount}</span>}
          </div>
          <small>
            {account.connectedAccountName || account.accountName || ((account.connectedAccountPhone || account.phoneNumber) ? formatContactPhone(account.connectedAccountPhone || account.phoneNumber) : "Nenhum WhatsApp conectado")}
            {connected ? " · conectado" : " · aguardando conexão"}
          </small>
          {notice && <span className="form-error" role="status">{notice}</span>}
        </div>
        <div className="admin-conversation-actions">
          <button type="button" className="control-button primary" disabled={busy} onClick={() => void (connected ? onOpen() : account.connectionQr ? setConnectionModalOpen(true) : connect())}>
            {busy ? "Conectando…" : connected ? "Abrir conversas" : account.connectionQr ? "Abrir QR Code" : "Conectar WhatsApp"}
          </button>
          {connected && (
            <button type="button" className="control-button muted" disabled={busy} onClick={() => setConnectionModalOpen(true)}>
              Gerenciar conexão
            </button>
          )}
        </div>
      </section>
      {connectionModalOpen && (
        <ModalShell eyebrow="WHATSAPP · ADMINISTRADOR" title="Conectar WhatsApp" onClose={() => setConnectionModalOpen(false)} className="modal-sm admin-connection-modal">
          <div className="modal-body connection-panel">
            {connected ? (
              <div className="connection-summary">
                <Phone size={22} />
                <div>
                  <strong>{account.connectedAccountName || account.accountName || "Conta conectada"}</strong>
                  <span>{(account.connectedAccountPhone || account.phoneNumber) ? formatContactPhone(account.connectedAccountPhone || account.phoneNumber) : "WhatsApp administrador conectado"}</span>
                </div>
              </div>
            ) : account.connectionQr ? (
              <>
                <p>Escaneie este QR Code no WhatsApp em <strong>Aparelhos conectados</strong>. O código é renovado automaticamente enquanto a conexão aguarda.</p>
                <div className="qr-code"><QRCodeSVG value={account.connectionQr} size={244} includeMargin /></div>
                <p className="qr-hint">QR atualizado: {formatActivity(account.qrUpdatedAt)}</p>
                <button type="button" className="control-button muted full-button" disabled={busy} onClick={() => void connect()}><RefreshCw size={15} /> Gerar novo QR</button>
              </>
            ) : (
              <>
                <p className="empty-panel">Nenhuma sessão ativa. Inicie a conexão para gerar o QR Code.</p>
                <button type="button" className="control-button primary full-button" disabled={busy} onClick={() => void connect()}><QrCode size={16} /> {busy ? "Iniciando conexão…" : "Conectar WhatsApp"}</button>
              </>
            )}
            {notice && <p className="form-error" role="status">{notice}</p>}
            {connected && <button type="button" className="control-button primary full-button" disabled={busy} onClick={() => { setConnectionModalOpen(false); setContactsOpen(true); }}><Users size={15} /> Contatos (adicionar e editar)</button>}
            {connected && <button type="button" className="control-button muted full-button" disabled={busy} onClick={() => void disconnect()}>Desconectar (manter credenciais)</button>}
            <button type="button" className="control-button danger full-button" disabled={busy} onClick={() => void removeAccount()}>Trocar conta</button>
          </div>
        </ModalShell>
      )}
      {contactsOpen && connected && (
        <ModalShell eyebrow="WHATSAPP · ADMINISTRADOR" title="Contatos do Administrador" onClose={() => setContactsOpen(false)} className="modal-xl">
          <ContactsPanel
            key={`${account.instanceId}:${account.connectedAccountJid ?? ""}`}
            position={adminAsPosition(account)}
            onExecute={async (_key, operation) => {
              try {
                await operation();
              } catch (cause) {
                setNotice(cause instanceof Error ? cause.message : "Não foi possível concluir a operação de contatos.");
              }
            }}
          />
        </ModalShell>
      )}
    </>
  );
}

function ConversationCenter({
  positions,
  initialInstanceId,
  initialConversationId,
  initialGroupId,
  onClose,
  onRefresh,
}: {
  positions: RegionalPosition[];
  initialInstanceId?: string;
  initialConversationId?: string;
  initialGroupId?: string;
  onClose: () => void;
  onRefresh: () => Promise<void>;
}) {
  const readyPositions = useMemo(
    () => positions.filter((position) => ["READY", "PAUSED"].includes(position.sessionStatus)),
    [positions],
  );
  const [instanceId, setInstanceId] = useState(initialInstanceId ?? readyPositions[0]?.instanceId ?? "");
  const [query, setQuery] = useState("");
  const [conversations, setConversations] = useState<InboxConversationSummary[]>([]);
  const [groups, setGroups] = useState<InboxGroupSummary[]>([]);
  const [conversationFilter, setConversationFilter] = useState<"ALL" | "UNREAD" | "PRIVATE" | "CONTACTS" | "GROUPS">("ALL");
  const [directoryContacts, setDirectoryContacts] = useState<DirectoryContact[]>([]);
  const [directoryTotal, setDirectoryTotal] = useState(0);
  const [conversationTotal, setConversationTotal] = useState(0);
  const [groupTotal, setGroupTotal] = useState(0);
  const [directoryPageSize, setDirectoryPageSize] = useState(200);
  const [selectedId, setSelectedId] = useState<string | null>(initialConversationId ?? null);
  const [pendingContact, setPendingContact] = useState<DirectoryContact | null>(null);
  const [quotedMessage, setQuotedMessage] = useState<{ id: string; text: string } | null>(null);
  /** Right-click menu on chat images (copy / download / open). */
  const [imageMenu, setImageMenu] = useState<ImageMenuState | null>(null);
  const closeImageMenu = useCallback(() => setImageMenu(null), []);
  /** "Editar mensagem": the composer holds the text and Enter saves the edit. */
  const [editingMessage, setEditingMessage] = useState<{ id: string; kind: "PRIVATE" | "GROUP"; original: string } | null>(null);
  const editingSubmitRef = useRef(false);
  const startEditingMessage = (target: { id: string; kind: "PRIVATE" | "GROUP"; text: string }) => {
    setQuotedMessage(null);
    setMedia(null);
    setEditingMessage({ id: target.id, kind: target.kind, original: target.text });
    setText(target.text);
    window.requestAnimationFrame(() => {
      const field = composerRef.current;
      field?.focus();
      field?.setSelectionRange(target.text.length, target.text.length);
    });
  };
  const cancelEditingMessage = () => {
    setEditingMessage(null);
    setText("");
  };
  const [forwardSource, setForwardSource] = useState<InboxForwardSource | null>(null);
  const [selectedForwardSources, setSelectedForwardSources] = useState<InboxForwardSource[]>([]);
  const [selectingMessages, setSelectingMessages] = useState(false);
  const [forwardQuery, setForwardQuery] = useState("");
  const [forwardSearchSnapshot, setForwardSearchSnapshot] = useState<InboxForwardSearchSnapshot | null>(null);
  const [forwardDestinations, setForwardDestinations] = useState<string[]>([]);
  const [forwardBusy, setForwardBusy] = useState(false);
  const [detail, setDetail] = useState<InboxConversationDetail | null>(null);
  const [groupDetail, setGroupDetail] = useState<InboxGroupDetail | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [loadingGroupDetail, setLoadingGroupDetail] = useState(false);
  const [groupInfoOpen, setGroupInfoOpen] = useState(false);
  const [groupParticipantQuery, setGroupParticipantQuery] = useState("");
  const groupDetailRequestRef = useRef<string | null>(null);
  const [loadingList, setLoadingList] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [highlightedMessageId, setHighlightedMessageId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlightSendsRef = useRef(0);
  const [text, setText] = useState("");
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const [media, setMedia] = useState<MessageMedia | null>(null);
  // Switching chats abandons an edit in progress (never saves elsewhere).
  const editingScope = `${selectedId ?? ""}|${selectedGroupId ?? ""}`;
  const editingScopeRef = useRef(editingScope);
  useEffect(() => {
    if (editingScopeRef.current === editingScope) return;
    editingScopeRef.current = editingScope;
    if (editingMessage) {
      setEditingMessage(null);
      setText("");
    }
  }, [editingMessage, editingScope]);
  const openedChatsRef = useRef(new Map<string, InboxConversationDetail>());
  const prefetchingChatsRef = useRef(new Set<string>());
  const chipListsRef = useRef(new Map<string, { conversations: InboxConversationSummary[]; groups: InboxGroupSummary[]; contacts: DirectoryContact[]; total: number }>());
  const liveChannelOpenRef = useRef(false);
  const lastListPollRef = useRef(0);
  const [failedMediaIds, setFailedMediaIds] = useState<Record<string, true>>({});
  // Old media may still arrive from the phone after the screen stopped waiting
  // for it (media-recovery.ts): each file gets one more try.
  const retriedMediaIdsRef = useRef(new Set<string>());
  useEffect(() => {
    const pending = Object.keys(failedMediaIds).filter((id) => !retriedMediaIdsRef.current.has(id));
    if (pending.length === 0) return;
    for (const id of pending) retriedMediaIdsRef.current.add(id);
    const timer = window.setTimeout(() => setFailedMediaIds((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !pending.includes(id))) as Record<string, true>), 20_000);
    return () => window.clearTimeout(timer);
  }, [failedMediaIds]);
  // A just-arrived image/video can be requested before its file finished
  // downloading. Give each failed media up to three delayed retries before
  // keeping the "Mídia não disponível" placeholder.
  const mediaRetryCountRef = useRef<Record<string, number>>({});
  useEffect(() => {
    const retryable = Object.keys(failedMediaIds).filter((id) => (mediaRetryCountRef.current[id] ?? 0) < 3);
    if (retryable.length === 0) return;
    const timer = window.setTimeout(() => {
      for (const id of retryable) mediaRetryCountRef.current[id] = (mediaRetryCountRef.current[id] ?? 0) + 1;
      setFailedMediaIds((current) => {
        const next = { ...current };
        for (const id of retryable) delete next[id];
        return next;
      });
    }, 3_000);
    return () => window.clearTimeout(timer);
  }, [failedMediaIds]);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [recording, setRecording] = useState<"idle" | "recording" | "paused">("idle");
  const [recordingElapsed, setRecordingElapsed] = useState(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const recordingSecondsRef = useRef(0);
  const recordingTimerRef = useRef<number | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const messagesPaneRef = useRef<HTMLDivElement | null>(null);
  /**
   * Whether the operator is following the end of the chat. Kept from the last
   * scroll position, so media that finishes loading later (and grows the
   * content) keeps the view at the end instead of leaving it in the middle.
   */
  const stickToBottomRef = useRef(true);
  // Only a real scroll by the operator (wheel, drag, touch, keys) leaves the
  // end; scroll events from content growing (scroll anchoring) do not.
  const userScrollIntentAtRef = useRef(0);
  const markUserScrollIntent = useCallback(() => { userScrollIntentAtRef.current = Date.now(); }, []);
  const trackMessagesScroll = useCallback((pane: HTMLDivElement) => {
    const atEnd = pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 80;
    if (atEnd) stickToBottomRef.current = true;
    else if (Date.now() - userScrollIntentAtRef.current < 1_000) stickToBottomRef.current = false;
    return atEnd;
  }, []);
  const listRequestRef = useRef(0);
  const listFlightRef = useRef<{ key: string; controller: AbortController } | null>(null);
  const listHasLoadedRef = useRef(false);
  // Force one live provider read for each Central open/account switch. The
  // one-second poller omits this flag so the orchestrator can coalesce reads.
  const providerRefreshPendingRef = useRef(true);
  const forwardLoadRequestRef = useRef(0);
  const detailRequestRef = useRef(0);
  const detailRefreshInFlightRef = useRef(false);
  const lastDisplayedDetailRef = useRef<{ id: string; lastMessageId: string | null } | null>(null);
  const lastDisplayedGroupRef = useRef<{ id: string; lastMessageId: string | null } | null>(null);
  const [notice, setNotice] = useState("");
  const [newMessagesPending, setNewMessagesPending] = useState(false);
  const [draggingMedia, setDraggingMedia] = useState(false);
  const requestClose = useCallback(async () => {
    if ((text.trim() || media || recording !== "idle") && !await confirmNexo("Descartar alterações?")) return;
    onClose();
  }, [media, onClose, recording, text]);
  const currentPosition = positions.find((position) => position.instanceId === instanceId);
  const currentAccountIdentity = currentPosition?.connectedAccountJid ?? "";
  // The selected account can change while a snapshot is still in flight.  A
  // request id prevents most stale writes, but this scope ref is the final
  // ownership check before any account-dependent state is committed.
  const activeListScopeRef = useRef({ instanceId, accountIdentity: currentAccountIdentity });
  activeListScopeRef.current = { instanceId, accountIdentity: currentAccountIdentity };
  useEffect(() => {
    setQuotedMessage(null);
    setSelectingMessages(false);
    setSelectedForwardSources([]);
    setForwardSource(null);
    setForwardDestinations([]);
    setForwardSearchSnapshot(null);
    lastDisplayedDetailRef.current = null;
    lastDisplayedGroupRef.current = null;
  }, [instanceId, currentAccountIdentity, selectedId, selectedGroupId]);

  const scrollMessagesToEnd = useCallback((behavior: ScrollBehavior = "auto") => {
    stickToBottomRef.current = true;
    window.requestAnimationFrame(() => {
      const pane = messagesPaneRef.current;
      if (pane) pane.scrollTop = pane.scrollHeight;
      messagesEndRef.current?.scrollIntoView({ behavior, block: "end" });
    });
  }, []);
  const scrollMessagesToEndIfNear = useCallback(() => {
    const pane = messagesPaneRef.current;
    if (!pane || stickToBottomRef.current || pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 80) scrollMessagesToEnd();
  }, [scrollMessagesToEnd]);
  const loadForwardDestinations = useCallback(async (search: string, signal?: AbortSignal, sourceInstanceId = instanceId) => {
    const requestId = ++forwardLoadRequestRef.current;
    const params = new URLSearchParams({ instanceId: sourceInstanceId, take: "500" });
    if (search) params.set("search", search);
    const directoryParams = new URLSearchParams({ take: "500", skip: "0" });
    if (search) directoryParams.set("query", search);
    const [conversationsResult, contactsResult, groupsResult] = await Promise.allSettled([
      api<{ conversations: InboxConversationSummary[] }>(`/v1/inbox/conversations?${params.toString()}`, { signal }),
      api<{ instanceId?: string; accountIdentity: string | null; contacts: DirectoryContact[] }>(`/v1/instances/${encodeURIComponent(sourceInstanceId)}/directory?${directoryParams.toString()}`, { signal }),
      api<{ groups: InboxGroupSummary[] }>(`/v1/inbox/groups?${new URLSearchParams({ instanceId: sourceInstanceId, take: "500", ...(search ? { search } : {}) }).toString()}`, { signal }),
    ]);
    if (signal?.aborted || requestId !== forwardLoadRequestRef.current) return;
    const conversations = conversationsResult.status === "fulfilled"
      ? (conversationsResult.value.conversations ?? []).filter((conversation) => conversation?.instanceId === sourceInstanceId)
      : [];
    const sourceAccountIdentity = positions.find((position) => position.instanceId === sourceInstanceId)?.connectedAccountJid ?? "";
    const contacts = contactsResult.status === "fulfilled"
      && (contactsResult.value.instanceId ?? sourceInstanceId) === sourceInstanceId
      && (contactsResult.value.accountIdentity ?? "") === sourceAccountIdentity
      && sourceInstanceId === instanceId
      ? (contactsResult.value.contacts ?? []).filter((contact) => contact?.instanceId === sourceInstanceId)
      : [];
    const groups = groupsResult.status === "fulfilled"
      ? (groupsResult.value.groups ?? []).filter((group) => group && group.instanceId === sourceInstanceId)
      : [];
    setForwardSearchSnapshot({ query: search, conversations, contacts, groups });
  }, [currentAccountIdentity, instanceId, positions]);
  useEffect(() => {
    if (!forwardSource) {
      setForwardSearchSnapshot(null);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => void loadForwardDestinations(forwardQuery.trim(), controller.signal, forwardSource.instanceId), 150);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [forwardQuery, forwardSource, loadForwardDestinations]);
  const currentPositionCode = currentPosition?.code ?? null;
  const currentPositionCity = currentPosition?.city ?? null;
  const currentPositionRegion = currentPosition?.regionNumber ?? null;

  const releaseConversationRecording = useCallback(() => {
    if (recordingTimerRef.current !== null) window.clearInterval(recordingTimerRef.current);
    recordingTimerRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    recorderRef.current = null;
  }, []);
  useEffect(() => () => releaseConversationRecording(), [releaseConversationRecording]);
  const readConversationMedia = (file: File, sticker = false) => {
    const mimeType = file.type.toLowerCase().split(";")[0] ?? "";
    const max = mimeType.startsWith("audio/") || mimeType.startsWith("video/") || mimeType.startsWith("application/") || mimeType.startsWith("text/") ? 25 * 1024 * 1024 : 8 * 1024 * 1024;
    if (!allowedMediaMimeTypes.has(mimeType) || file.size > max) {
      setNotice("Escolha uma imagem de até 8 MB, mídia ou documento de até 25 MB.");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setMedia({ dataBase64: String(reader.result ?? ""), mimeType, fileName: file.name, mediaKind: sticker ? "STICKER" : mimeType.startsWith("audio/") ? "AUDIO" : mimeType.startsWith("video/") ? "VIDEO" : mimeType.startsWith("image/") ? "IMAGE" : "DOCUMENT", ...(mimeType.startsWith("audio/") ? { audioMode: "AUDIO" as const } : {}) });
    reader.onerror = () => setNotice("Não foi possível carregar a mídia.");
    reader.readAsDataURL(file);
  };
  const handleConversationPaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
    const imageItem = Array.from(event.clipboardData.items).find((item) => item.type.startsWith("image/"));
    const imageFile = imageItem?.getAsFile();
    if (!imageFile) return;
    event.preventDefault();
    readConversationMedia(imageFile);
  };
  // A print (PrtSc / Win+Shift+S) pasted anywhere in the open chat attaches
  // the image, without clicking the text field first.
  const readConversationMediaRef = useRef(readConversationMedia);
  readConversationMediaRef.current = readConversationMedia;
  const conversationOpen = Boolean(detail || groupDetail);
  useEffect(() => {
    if (!conversationOpen) return;
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      if (document.querySelector(".nexo-dialog-backdrop")) return;
      const imageFile = Array.from(event.clipboardData?.items ?? []).find((item) => item.type.startsWith("image/"))?.getAsFile();
      if (!imageFile) return;
      event.preventDefault();
      readConversationMediaRef.current(imageFile);
      composerRef.current?.focus();
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [conversationOpen]);
  const handleConversationDrop = (event: DragEvent<HTMLFormElement>) => {
    event.preventDefault();
    setDraggingMedia(false);
    const file = event.dataTransfer.files[0];
    if (file) readConversationMedia(file);
  };
  const startConversationRecording = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") { setNotice("Este navegador não oferece gravação de áudio."); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = ["audio/ogg;codecs=opus", "audio/webm;codecs=opus", "audio/ogg", "audio/webm"].find((candidate) => MediaRecorder.isTypeSupported(candidate)) ?? "";
      if (!mimeType) { stream.getTracks().forEach((track) => track.stop()); setNotice("Não há formato de áudio compatível."); return; }
      const recorder = new MediaRecorder(stream, { mimeType });
      streamRef.current = stream; recorderRef.current = recorder; recordingChunksRef.current = []; recordingSecondsRef.current = 0; setRecordingElapsed(0);
      recorder.ondataavailable = (event) => { if (event.data.size > 0) recordingChunksRef.current.push(event.data); };
      recorder.onstop = () => {
        const blob = new Blob(recordingChunksRef.current, { type: mimeType.split(";")[0] });
        const reader = new FileReader();
        reader.onload = () => { setMedia({ dataBase64: String(reader.result ?? ""), mimeType: mimeType.split(";")[0] ?? mimeType, fileName: `gravacao-${Date.now()}.${mimeType.includes("webm") ? "webm" : "ogg"}`, mediaKind: "AUDIO", audioMode: "PTT", durationSeconds: recordingSecondsRef.current }); releaseConversationRecording(); setRecording("idle"); };
        reader.onerror = () => { releaseConversationRecording(); setRecording("idle"); setNotice("Não foi possível carregar a gravação."); };
        reader.readAsDataURL(blob);
      };
      recorder.start(250); setRecording("recording");
      recordingTimerRef.current = window.setInterval(() => { if (recorder.state === "recording") { recordingSecondsRef.current += 1; setRecordingElapsed(recordingSecondsRef.current); } }, 1_000);
    } catch (cause) { setNotice(cause instanceof Error ? cause.message : "Não foi possível iniciar a gravação."); }
  };
  const stopConversationRecording = () => { if (recorderRef.current && recorderRef.current.state !== "inactive") recorderRef.current.stop(); };
  const cancelConversationRecording = () => { if (recorderRef.current) recorderRef.current.onstop = null; releaseConversationRecording(); setRecording("idle"); setRecordingElapsed(0); };
  const pauseConversationRecording = () => { const recorder = recorderRef.current; if (!recorder) return; if (recorder.state === "recording") { recorder.pause(); setRecording("paused"); } else if (recorder.state === "paused") { recorder.resume(); setRecording("recording"); } };

  useEffect(() => {
    if (initialInstanceId) {
      setInstanceId(initialInstanceId);
    }
  }, [initialInstanceId]);
  useEffect(() => {
    if (initialConversationId) setSelectedId(initialConversationId);
  }, [initialConversationId]);
  useEffect(() => {
    if (!initialGroupId) return;
    setSelectedId(null);
    setPendingContact(null);
    setDetail(null);
    setSelectedGroupId(initialGroupId);
  }, [initialGroupId]);
  useEffect(() => {
    if (!lightboxUrl) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setLightboxUrl(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [lightboxUrl]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // The picker owns its own Escape handling; do not close the conversation behind it.
      if (document.querySelector(".conversation-emoji-popover")) return;
      event.preventDefault();
      event.stopPropagation();
      // The message search closes first, without closing the conversation.
      if (document.querySelector(".conversation-search")) {
        setThreadSearchOpen(false);
        return;
      }
      if (lightboxUrl) {
        setLightboxUrl(null);
      } else if (forwardSource) {
        setForwardSource(null);
        setForwardDestinations([]);
        if (!selectingMessages) setSelectedForwardSources([]);
      } else if (groupInfoOpen) {
        setGroupInfoOpen(false);
      } else if (selectingMessages) {
        setSelectingMessages(false);
        setSelectedForwardSources([]);
      } else {
        void requestClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [forwardSource, groupInfoOpen, lightboxUrl, requestClose, selectingMessages]);

  const [renamingContact, setRenamingContact] = useState(false);
  const renameSelectedContact = async (mode: "add" | "edit" = "edit") => {
    const target = detail;
    if (!target || renamingContact) return;
    const isNew = target.id.startsWith("new-");
    const current = target.identity.displayName && target.identity.displayName !== target.identity.formattedPhone
      ? target.identity.displayName
      : "";
    const nextName = await promptNexo(
      mode === "add"
        ? `Adicionar ${target.identity.formattedPhone} aos contatos — nome (salvo na plataforma e na agenda do celular):`
        : "Nome do contato (salvo na plataforma e na agenda do celular; deixe vazio para usar o nome do WhatsApp)",
      current,
      { emoji: true },
    );
    if (nextName === null || (mode === "edit" && nextName.trim() === current.trim())) return;
    if (isNew && !nextName.trim()) return;
    setRenamingContact(true);
    setNotice("");
    try {
      const result = isNew
        ? await api<{ displayName: string }>("/v1/inbox/contact-name", {
            method: "PUT",
            body: JSON.stringify({ instanceId: target.instanceId, phone: target.identity.phone ?? "", name: nextName }),
          })
        : await api<{ displayName: string }>(`/v1/inbox/conversations/${encodeURIComponent(target.id)}/contact-name?instanceId=${encodeURIComponent(target.instanceId)}`, {
            method: "PUT",
            body: JSON.stringify({ name: nextName }),
          });
      const nameSource = nextName.trim() ? "MANUAL_NEXO" : undefined;
      setDetail((value) => value?.id === target.id ? { ...value, identity: { ...value.identity, displayName: result.displayName, nameSource } } : value);
      if (isNew) setPendingContact((value) => value ? { ...value, displayName: result.displayName, identity: { ...value.identity, displayName: result.displayName, nameSource } } : value);
      void loadList();
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Não foi possível editar o contato.");
    } finally {
      setRenamingContact(false);
    }
  };
  const [deletingConversation, setDeletingConversation] = useState(false);
  const deleteSelectedConversation = async () => {
    const target = detail;
    if (!target || deletingConversation) return;
    const label = target.identity.displayName || target.identity.formattedPhone || "este contato";
    if (!await confirmNexo(`Apagar a conversa com ${label} da plataforma?`)) return;
    setDeletingConversation(true);
    setNotice("");
    try {
      await api(`/v1/inbox/conversations/${encodeURIComponent(target.id)}/delete?instanceId=${encodeURIComponent(target.instanceId)}`, { method: "POST" });
      detailRequestRef.current += 1;
      setSelectedId(null);
      setDetail(null);
      void loadList();
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Não foi possível apagar a conversa.");
    } finally {
      setDeletingConversation(false);
    }
  };

  const [deletingContact, setDeletingContact] = useState(false);
  const deleteSelectedContact = async () => {
    const target = detail;
    const phone = target?.identity.phone;
    if (!target || !phone || deletingContact) return;
    const label = target.identity.displayName || target.identity.formattedPhone || "este contato";
    if (!await confirmNexo(`Excluir ${label} dos contatos? Sai da plataforma e da agenda do WhatsApp deste chip. A conversa continua, mostrando só o número.`)) return;
    setDeletingContact(true);
    setNotice("");
    try {
      const result = await api<{ removedFromPhone: boolean }>(`/v1/instances/${encodeURIComponent(target.instanceId)}/phone-contacts/delete`, { method: "POST", body: JSON.stringify({ phone }) });
      setNotice(result.removedFromPhone ? "Contato excluído da plataforma e da agenda do WhatsApp." : "Contato excluído da plataforma. Ele não estava na agenda do WhatsApp deste chip.");
      if (target.id.startsWith("new-")) {
        setPendingContact(null);
        setDetail(null);
      } else {
        setDetail((value) => value?.id === target.id ? { ...value, identity: { ...value.identity, displayName: value.identity.formattedPhone ?? value.identity.displayName, nameSource: undefined } } : value);
      }
      void loadList();
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Não foi possível excluir o contato.");
    } finally {
      setDeletingContact(false);
    }
  };

  const loadList = useCallback(async () => {
    const requestKey = JSON.stringify([instanceId, currentAccountIdentity, query.trim(), directoryPageSize]);
    // Polling must not invalidate a slower request for the same account.
    if (listFlightRef.current?.key === requestKey) return;
    listFlightRef.current?.controller.abort();
    const controller = new AbortController();
    listFlightRef.current = { key: requestKey, controller };
    const timeout = window.setTimeout(() => controller.abort(), 25_000);
    const requestId = ++listRequestRef.current;
    const requestInstanceId = instanceId;
    const requestAccountIdentity = currentAccountIdentity;
    if (!listHasLoadedRef.current) setLoadingList(true);
    try {
      if (!instanceId) {
        if (requestId === listRequestRef.current) {
          setConversations([]);
          setGroups([]);
          setDirectoryContacts([]);
          setDirectoryTotal(0);
          setSelectedId(null);
          setPendingContact(null);
        }
        return;
      }
      const normalizedQuery = query.trim();
      // The Central opens with a bounded summary. Details and older rows are
      // loaded on demand instead of flooding React with the whole archive.
      // The whole WhatsApp chat list, like WhatsApp Web (not only the newest 100).
      const conversationParams = new URLSearchParams({ instanceId, take: "500" });
      if (providerRefreshPendingRef.current) conversationParams.set("refresh", "1");
      if (normalizedQuery) conversationParams.set("search", normalizedQuery);
      const inboxRequest = api<{ conversations: InboxConversationSummary[] }>(`/v1/inbox/conversations?${conversationParams.toString()}`, { signal: controller.signal });
      const directoryRequest = api<{ instanceId?: string; accountIdentity: string | null; total: number; contacts: DirectoryContact[] }>(`/v1/instances/${instanceId}/directory?${new URLSearchParams({ ...(normalizedQuery ? { query: normalizedQuery } : {}), take: String(directoryPageSize), skip: "0" }).toString()}`, { signal: controller.signal });
      const groupsRequest = api<{ groups: InboxGroupSummary[] }>(`/v1/inbox/groups?${new URLSearchParams({ instanceId, take: "200", ...(normalizedQuery ? { search: normalizedQuery } : {}) }).toString()}`, { signal: controller.signal });
      // First load of a chip: each part shows as it arrives, so a slow one
      // (the contact directory can take seconds) doesn't hold back the others.
      if (!listHasLoadedRef.current) {
        const paint = <T,>(request: Promise<T>, apply: (data: T) => number) => {
          void request.then((data) => {
            const scope = activeListScopeRef.current;
            if (requestId !== listRequestRef.current || scope.instanceId !== requestInstanceId || scope.accountIdentity !== requestAccountIdentity) return;
            // An empty part isn't the answer yet: the list stays "Carregando…".
            if (apply(data) > 0) setLoadingList(false);
          }).catch(() => undefined);
        };
        paint(inboxRequest, (data) => {
          const chats = (data.conversations ?? []).filter((conversation) => conversation?.instanceId === requestInstanceId);
          setConversations(chats);
          // Counters follow each part as it arrives (the directory can be slow).
          if (!normalizedQuery) setConversationTotal(chats.length);
          // The list is drawn from the directory; until it comes, the chats stand in.
          setDirectoryContacts((current) => current.length > 0 ? current : chats.map(directoryContactFromChat));
          return chats.length;
        });
        paint(directoryRequest, (data) => {
          if ((data.instanceId ?? requestInstanceId) !== requestInstanceId || (data.accountIdentity ?? "") !== requestAccountIdentity) return 0;
          const contacts = (data.contacts ?? []).filter((contact) => contact?.instanceId === requestInstanceId);
          if (contacts.length > 0) setDirectoryContacts(contacts);
          if (!normalizedQuery && typeof data.total === "number") setDirectoryTotal(data.total);
          return contacts.length;
        });
        paint(groupsRequest, (data) => {
          const rows = data.groups.filter((group) => group && group.instanceId === requestInstanceId);
          setGroups(rows);
          if (!normalizedQuery) setGroupTotal(rows.length);
          return rows.length;
        });
      }
      const [inboxResult, directoryResult, groupsResult] = await Promise.allSettled([inboxRequest, directoryRequest, groupsRequest]);
      if (requestId !== listRequestRef.current) return;
      const activeScope = activeListScopeRef.current;
      if (
        activeScope.instanceId !== requestInstanceId
        || activeScope.accountIdentity !== requestAccountIdentity
        || currentAccountIdentity !== requestAccountIdentity
      ) return;
      const inboxData = inboxResult.status === "fulfilled" ? inboxResult.value : null;
      const directoryData = directoryResult.status === "fulfilled"
        && (directoryResult.value.instanceId ?? requestInstanceId) === requestInstanceId
        && (directoryResult.value.accountIdentity ?? "") === requestAccountIdentity
        ? directoryResult.value : null;
      const groupsData = groupsResult.status === "fulfilled" ? groupsResult.value : null;
      if (directoryData && !normalizedQuery) setDirectoryTotal(directoryData.total);
      if (!(inboxData && directoryData && groupsData)) {
        const failedEndpoints = [
          inboxData ? null : "conversas",
          directoryData ? null : "contatos",
          groupsData ? null : "grupos",
        ].filter((value): value is string => Boolean(value));
        console.warn("[conversation-center] partial refresh", {
          instanceId: requestInstanceId,
          accountIdentity: requestAccountIdentity,
          failedEndpoints,
          inboxStatus: inboxResult.status,
          directoryStatus: directoryResult.status,
          groupsStatus: groupsResult.status,
          directoryInstanceId: directoryResult.status === "fulfilled" ? directoryResult.value.instanceId ?? null : null,
          directoryAccountIdentity: directoryResult.status === "fulfilled" ? directoryResult.value.accountIdentity ?? null : null,
          directoryTotal: directoryResult.status === "fulfilled" ? directoryResult.value.total ?? null : null,
        });
        setNotice("Não foi possível atualizar " + failedEndpoints.join(", ") + ". Os dados anteriores foram preservados.");
      } else {
        setNotice("");
        // Do not clear this after a partial/aborted request: the next complete
        // snapshot must still perform the live provider read.
        providerRefreshPendingRef.current = false;
      }
      const activeConversations = inboxData
        ? (inboxData.conversations ?? []).filter((conversation) => conversation?.instanceId === requestInstanceId)
        : [];
      if (!normalizedQuery && inboxData) setConversationTotal(activeConversations.length);
      if (!normalizedQuery && groupsData) setGroupTotal(groupsData.groups.filter((group) => group.instanceId === requestInstanceId).length);
      // The directory endpoint is the canonical account-scoped projection.
      // Replace the previous snapshot; never append inbox rows to it.
      if (directoryData) setDirectoryContacts((directoryData.contacts ?? []).filter((contact) => contact?.instanceId === requestInstanceId));
      if (inboxData) setConversations(activeConversations);
      if (groupsData) setGroups(groupsData.groups.filter((group) => group && group.instanceId === requestInstanceId));
      if (inboxData && directoryData && groupsData && !normalizedQuery) {
        chipListsRef.current.set(`${requestInstanceId}:${requestAccountIdentity}`, {
          conversations: activeConversations,
          groups: groupsData.groups.filter((group) => group && group.instanceId === requestInstanceId),
          contacts: (directoryData.contacts ?? []).filter((contact) => contact?.instanceId === requestInstanceId),
          total: directoryData.total,
        });
      }
    } catch (cause) {
      if (requestId !== listRequestRef.current) return;
      if (controller.signal.aborted) {
        setNotice("A atualização demorou mais que o esperado. Os dados anteriores foram preservados; tente atualizar novamente.");
        return;
      }
      setNotice(cause instanceof Error ? cause.message : "Não foi possível carregar as conversas.");
    } finally {
      window.clearTimeout(timeout);
      if (listFlightRef.current?.controller === controller) listFlightRef.current = null;
      if (requestId === listRequestRef.current) {
        listHasLoadedRef.current = true;
        setLoadingList(false);
      }
    }
  }, [currentAccountIdentity, currentPositionCity, currentPositionCode, currentPositionRegion, instanceId, query, directoryPageSize]);

  useEffect(() => {
    setDirectoryPageSize(200);
  }, [instanceId, currentAccountIdentity, query]);

  useEffect(() => {
    listHasLoadedRef.current = false;
    // A chip already opened shows at once; the refresh below updates it.
    const remembered = chipListsRef.current.get(`${instanceId}:${currentAccountIdentity}`);
    setLoadingList(!remembered);
    setConversations(remembered?.conversations ?? []);
    setGroups(remembered?.groups ?? []);
    setDirectoryContacts(remembered?.contacts ?? []);
    setDirectoryTotal(remembered?.total ?? 0);
    setConversationTotal(remembered?.conversations.length ?? 0);
    setGroupTotal(remembered?.groups.length ?? 0);
    providerRefreshPendingRef.current = true;
  }, [instanceId, currentAccountIdentity]);

  useEffect(() => {
    const timer = window.setTimeout(() => void loadList(), 120);
    return () => {
      window.clearTimeout(timer);
      ++listRequestRef.current;
      listFlightRef.current?.controller.abort();
      listFlightRef.current = null;
    };
  }, [loadList]);

  useEffect(() => {
    // A new message changes the conversation preview and ordering. Refresh
    // the account-scoped list frequently enough that it appears immediately
    // after Baileys persists it, without creating overlapping requests.
    // The SSE stream below triggers an immediate reload on every committed
    // message; this interval is only the fallback.
    const timer = window.setInterval(() => { if (pageVisible() && (!liveChannelOpenRef.current || Date.now() - lastListPollRef.current >= 6_000)) { lastListPollRef.current = Date.now(); void loadList(); } }, 3_000);
    return () => window.clearInterval(timer);
  }, [loadList]);

  const refreshSelectedDetail = useCallback(async () => {
    if (!selectedId || selectedId.startsWith("new-") || detailRefreshInFlightRef.current) return;
    detailRefreshInFlightRef.current = true;
    const requestId = detailRequestRef.current;
    const requestInstanceId = instanceId;
    // A hung request must not hold the polling lock forever, otherwise new
    // messages stop appearing until the operator reopens the conversation.
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 10_000);
    try {
      const result = await api<InboxConversationDetail>(`/v1/inbox/conversations/${encodeURIComponent(selectedId)}?${new URLSearchParams({ instanceId: requestInstanceId, take: "50" }).toString()}`, { signal: controller.signal });
      if (requestId !== detailRequestRef.current || result.instanceId !== requestInstanceId) return;
      const previous = lastDisplayedDetailRef.current?.id === result.id
        ? lastDisplayedDetailRef.current
        : null;
      const nextLastMessageId = result.messages.at(-1)?.id ?? null;
      const hasNewMessage = Boolean(previous && nextLastMessageId !== previous.lastMessageId);
      const pane = messagesPaneRef.current;
      const wasAtBottom = !pane || pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 80;
      setDetail((current) => current?.id === result.id ? mergeConversationPages(current, result) : current);
      if (hasNewMessage) {
        if (wasAtBottom) {
          setNewMessagesPending(false);
          scrollMessagesToEnd("smooth");
        } else {
          setNewMessagesPending(true);
        }
        // Like WhatsApp Web: a message that arrives in the open chat, seen at
        // the bottom of a visible window, is read here and on the phone.
        const newest = result.messages.at(-1);
        if (wasAtBottom && newest && !newest.fromMe && document.visibilityState === "visible") {
          void api(`/v1/inbox/conversations/${encodeURIComponent(result.id)}/read?instanceId=${encodeURIComponent(requestInstanceId)}`, { method: "POST" })
            .then(() => setConversations((current) => current.map((item) => item.id === result.id ? { ...item, unreadCount: 0 } : item)))
            .catch(() => undefined);
        }
      }
    } catch (cause) {
      // The chat was deleted (here or on the phone): close it like WhatsApp.
      if (cause instanceof ApiError && cause.code === "CONVERSATION_SCOPE_MISMATCH" && requestId === detailRequestRef.current) {
        setSelectedId(null);
        setDetail(null);
        return;
      }
      // Polling failures are transient; keep the history on screen silently.
      if (!(cause instanceof DOMException && cause.name === "AbortError")) setNotice(cause instanceof Error ? cause.message : "Não foi possível atualizar as mensagens.");
    } finally {
      window.clearTimeout(timeout);
      detailRefreshInFlightRef.current = false;
    }
  }, [instanceId, scrollMessagesToEnd, selectedId]);

  useEffect(() => {
    // Live messages and read state arrive through the SSE channel (it refreshes
    // the open thread at once); this timer is only the fallback.
    const timer = window.setInterval(() => { if (pageVisible()) void refreshSelectedDetail(); }, 3_000);
    return () => window.clearInterval(timer);
  }, [refreshSelectedDetail]);

  useEffect(() => {
    const handleInboxRefresh = (event: Event) => {
      const eventInstanceId = (event as CustomEvent<{ instanceId?: string }>).detail?.instanceId;
      if (eventInstanceId && eventInstanceId !== instanceId) return;
      void loadList();
      void refreshSelectedDetail();
    };
    window.addEventListener("nexo:inbox-refresh", handleInboxRefresh);
    return () => window.removeEventListener("nexo:inbox-refresh", handleInboxRefresh);
  }, [instanceId, loadList, refreshSelectedDetail]);

  useEffect(() => {
    if (!instanceId || typeof window === "undefined" || typeof EventSource === "undefined") return;
    const source = new EventSource(
      `/api/orchestrator/v1/inbox/events?instanceId=${encodeURIComponent(instanceId)}`,
    );
    let burstTimer: number | null = null;
    const handleLiveEvent = () => {
      // The server emits only after Baileys has committed its projection.
      // Reusing the same guarded loaders keeps the list/detail account scope
      // checks and the scroll behavior identical to the fallback pollers.
      // A busy chip fires many events in a row: one refresh serves them all.
      if (burstTimer !== null) return;
      burstTimer = window.setTimeout(() => {
        burstTimer = null;
        void loadList();
        void refreshSelectedDetail();
      }, 400);
    };
    source.onopen = () => { liveChannelOpenRef.current = true; };
    source.onerror = () => { liveChannelOpenRef.current = false; };
    source.addEventListener("inbox", handleLiveEvent);
    return () => {
      if (burstTimer !== null) window.clearTimeout(burstTimer);
      liveChannelOpenRef.current = false;
      source.removeEventListener("inbox", handleLiveEvent);
      source.close();
    };
  }, [instanceId, loadList, refreshSelectedDetail]);

  // Coming back to the window with a chat open reads what arrived meanwhile
  // (the server only sends receipts for messages still unread).
  useEffect(() => {
    if (!selectedId || selectedId.startsWith("new-") || !instanceId) return;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      void api(`/v1/inbox/conversations/${encodeURIComponent(selectedId)}/read?instanceId=${encodeURIComponent(instanceId)}`, { method: "POST" })
        .then(() => setConversations((current) => current.map((item) => item.id === selectedId ? { ...item, unreadCount: 0 } : item)))
        .catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [instanceId, selectedId]);

  // The chat is fetched when the pointer reaches it, so the click finds it ready.
  const prefetchConversation = useCallback((conversationId: string) => {
    const key = `${instanceId}:${conversationId}`;
    if (openedChatsRef.current.has(key) || prefetchingChatsRef.current.has(key)) return;
    prefetchingChatsRef.current.add(key);
    void api<InboxConversationDetail>(`/v1/inbox/conversations/${encodeURIComponent(conversationId)}?${new URLSearchParams({ instanceId }).toString()}`)
      .then((result) => rememberChat(openedChatsRef.current, key, result))
      .catch(() => undefined)
      .finally(() => prefetchingChatsRef.current.delete(key));
  }, [instanceId]);

  const loadDetail = useCallback(async (conversationId: string) => {
    const requestId = ++detailRequestRef.current;
    const requestInstanceId = instanceId;
    const chatKey = `${requestInstanceId}:${conversationId}`;
    const remembered = openedChatsRef.current.get(chatKey);
    if (remembered) setDetail((current) => (current?.id === conversationId ? current : remembered));
    setLoadingDetail(!remembered);
    try {
      const result = await api<InboxConversationDetail>(`/v1/inbox/conversations/${encodeURIComponent(conversationId)}?${new URLSearchParams({ instanceId: requestInstanceId, refresh: "1" }).toString()}`);
      rememberChat(openedChatsRef.current, chatKey, result);
      if (requestId !== detailRequestRef.current || result.instanceId !== requestInstanceId) return;
      setDetail((current) => mergeConversationPages(current, result));
      await api(`/v1/inbox/conversations/${encodeURIComponent(conversationId)}/read?instanceId=${encodeURIComponent(requestInstanceId)}`, { method: "POST" });
      if (requestId !== detailRequestRef.current) return;
      setConversations((current) => current.map((item) => item.id === conversationId ? { ...item, unreadCount: 0 } : item));
      await onRefresh();
    } catch (cause) {
      if (requestId !== detailRequestRef.current) return;
      setNotice(cause instanceof Error ? cause.message : "Não foi possível abrir a conversa.");
    } finally {
      if (requestId === detailRequestRef.current) setLoadingDetail(false);
    }
  }, [instanceId, onRefresh]);

  const loadGroupDetail = useCallback(async (group: InboxGroupSummary) => {
    setLoadingGroupDetail(true);
    try {
      const result = await api<InboxGroupDetail>(`/v1/inbox/groups/${encodeURIComponent(group.instanceId)}/${encodeURIComponent(group.groupId)}`);
      if (groupDetailRequestRef.current !== group.id || result.instanceId !== group.instanceId) return;
      setGroupDetail(result);
      // A failed read mark must not close the group: that reloads it in a loop.
      const marked = await api(`/v1/inbox/groups/${encodeURIComponent(group.instanceId)}/${encodeURIComponent(group.groupId)}/read`, { method: "POST" }).then(() => true, () => false);
      if (!marked || groupDetailRequestRef.current !== group.id) return;
      setGroups((current) => current.map((item) => item.id === group.id ? { ...item, unreadCount: 0 } : item));
    } catch (cause) {
      if (groupDetailRequestRef.current !== group.id) return;
      groupDetailRequestRef.current = null;
      setNotice(cause instanceof Error ? cause.message : "Não foi possível abrir o grupo.");
    } finally {
      if (groupDetailRequestRef.current === group.id || groupDetailRequestRef.current === null) setLoadingGroupDetail(false);
    }
  }, []);

  const loadOlderMessages = useCallback(async (): Promise<boolean> => {
    if (!detail || detail.id.startsWith("new-") || !detail.hasMoreMessages || loadingOlderMessages) return false;
    const before = detail.oldestMessageAt ?? detail.messages.find((message) => !message.id.startsWith("client-"))?.timestamp;
    if (!before) return false;
    const pane = messagesPaneRef.current;
    const previousHeight = pane?.scrollHeight ?? 0;
    const previousTop = pane?.scrollTop ?? 0;
    setLoadingOlderMessages(true);
    try {
      const result = await api<InboxConversationDetail>(`/v1/inbox/conversations/${encodeURIComponent(detail.id)}?${new URLSearchParams({ instanceId: detail.instanceId, before, take: "300" }).toString()}`);
      if (result.id !== detail.id) return false;
      setDetail((current) => {
        if (!current || current.id !== result.id) return current;
        const merged = new Map(result.messages.map((message) => [message.id, message]));
        current.messages.forEach((message) => merged.set(message.id, message));
        const messages = [...merged.values()].sort((left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp));
        return {
          ...current,
          messages,
          hasMoreMessages: Boolean(result.hasMoreMessages),
          oldestMessageAt: messages.find((message) => !message.id.startsWith("client-"))?.timestamp ?? null,
        };
      });
      // Keep the operator's viewport anchored on the message they were reading.
      window.requestAnimationFrame(() => {
        const nextPane = messagesPaneRef.current;
        if (nextPane) nextPane.scrollTop = previousTop + (nextPane.scrollHeight - previousHeight);
      });
      return true;
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Não foi possível carregar mensagens anteriores.");
      return false;
    } finally {
      setLoadingOlderMessages(false);
    }
  }, [detail, loadingOlderMessages]);

  const findRenderedMessage = (reference: string): HTMLElement | undefined => {
    // Provider ids are opaque and can contain selector-significant characters,
    // so compare data attributes instead of building a CSS selector.
    const wanted = reference.trim();
    return [...(messagesPaneRef.current?.querySelectorAll<HTMLElement>("[data-message-id],[data-provider-message-id]") ?? [])]
      .find((element) => element.dataset.messageId === wanted || element.dataset.providerMessageId === wanted);
  };
  const highlightRenderedMessage = (element: HTMLElement, reference: string) => {
    element.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightedMessageId(reference);
    window.setTimeout(() => setHighlightedMessageId((current) => current === reference ? null : current), 1_800);
  };
  const jumpToMessage = async (reference: string | null | undefined, options: { maxPages?: number; notFound?: string } = {}) => {
    if (!reference?.trim()) return;
    const target = findRenderedMessage(reference);
    if (target) {
      highlightRenderedMessage(target, reference.trim());
      return;
    }
    // The quoted message can be older than the loaded window: hydrate older
    // pages (bounded) and retry with the exact id instead of guessing by text.
    if (groupDetail ? groupDetail.hasMoreMessages : detail?.hasMoreMessages) {
      for (let attempt = 0; attempt < (options.maxPages ?? 5); attempt += 1) {
        const loaded = groupDetail ? await loadOlderGroupMessages() : await loadOlderMessages();
        if (!loaded) break;
        await new Promise((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)));
        const hydrated = findRenderedMessage(reference);
        if (hydrated) {
          highlightRenderedMessage(hydrated, reference.trim());
          return;
        }
      }
    }
    setNotice(options.notFound ?? "A mensagem respondida não foi encontrada no histórico disponível.");
  };
  // 🔍 "Pesquisar mensagens" of the open conversation or group.
  const [threadSearchOpen, setThreadSearchOpen] = useState(false);
  const threadSearchScope = groupDetail ? `g:${groupDetail.instanceId}:${groupDetail.groupId}` : detail && !detail.id.startsWith("new-") ? `c:${detail.instanceId}:${detail.id}` : "";
  useEffect(() => { setThreadSearchOpen(false); }, [threadSearchScope]);
  const searchThread = useCallback(async (query: string, signal: AbortSignal): Promise<ConversationSearchResult[]> => {
    const [kind, scopeInstanceId, scopeId] = threadSearchScope.split(":");
    if (!kind || !scopeInstanceId || !scopeId) return [];
    const path = kind === "g"
      ? `/v1/inbox/groups/${encodeURIComponent(scopeInstanceId)}/${encodeURIComponent(threadSearchScope.slice(`g:${scopeInstanceId}:`.length))}/search?${new URLSearchParams({ q: query }).toString()}`
      : `/v1/inbox/conversations/${encodeURIComponent(scopeId)}/search?${new URLSearchParams({ instanceId: scopeInstanceId, q: query }).toString()}`;
    return (await api<{ results: ConversationSearchResult[] }>(path, { signal })).results;
  }, [threadSearchScope]);
  const openSearchResult = (result: ConversationSearchResult) => {
    void jumpToMessage(result.id, { maxPages: 40, notFound: "Essa mensagem não foi encontrada no histórico carregado." });
  };

  const loadOlderGroupMessages = useCallback(async (): Promise<boolean> => {
    if (!groupDetail || !groupDetail.hasMoreMessages || loadingOlderMessages) return false;
    const before = groupDetail.oldestMessageAt ?? groupDetail.messages.find((message) => !message.id.startsWith("client-"))?.timestamp;
    if (!before) return false;
    const pane = messagesPaneRef.current;
    const previousHeight = pane?.scrollHeight ?? 0;
    const previousTop = pane?.scrollTop ?? 0;
    setLoadingOlderMessages(true);
    try {
      const result = await api<InboxGroupDetail>(`/v1/inbox/groups/${encodeURIComponent(groupDetail.instanceId)}/${encodeURIComponent(groupDetail.groupId)}?${new URLSearchParams({ before, take: "300" }).toString()}`);
      if (result.id !== groupDetail.id) return false;
      setGroupDetail((current) => {
        if (!current || current.id !== result.id) return current;
        const merged = new Map(result.messages.map((message) => [message.id, message]));
        current.messages.forEach((message) => merged.set(message.id, message));
        const messages = [...merged.values()].sort((left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp));
        return {
          ...current,
          messages,
          hasMoreMessages: Boolean(result.hasMoreMessages),
          oldestMessageAt: messages.find((message) => !message.id.startsWith("client-"))?.timestamp ?? null,
        };
      });
      window.requestAnimationFrame(() => {
        const nextPane = messagesPaneRef.current;
        if (nextPane) nextPane.scrollTop = previousTop + (nextPane.scrollHeight - previousHeight);
      });
      return true;
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Não foi possível carregar mensagens anteriores do grupo.");
      return false;
    } finally {
      setLoadingOlderMessages(false);
    }
  }, [groupDetail, loadingOlderMessages]);

  const groupRefreshInFlightRef = useRef(false);
  const refreshGroupDetail = useCallback(async () => {
    if (!selectedGroupId || !groupDetail || loadingGroupDetail || groupRefreshInFlightRef.current) return;
    const group = groups.find((item) => item.id === selectedGroupId);
    if (!group || group.id !== groupDetail.id) return;
    groupRefreshInFlightRef.current = true;
    try {
      const result = await api<InboxGroupDetail>(`/v1/inbox/groups/${encodeURIComponent(group.instanceId)}/${encodeURIComponent(group.groupId)}?take=50`);
      if (result.id !== group.id || result.instanceId !== group.instanceId) return;
      setGroupDetail((current) => {
        if (current?.id !== result.id) return current;
        if (sameMessages(current.messages, result.messages)) return current;
        // Polling returns the newest window only: merge it into the pages
        // already loaded so older history does not disappear.
        const pending = current.messages.filter((message) => message.id.startsWith("client-") && ["SENDING", "PENDING", "FAILED"].includes(message.status ?? ""));
        const merged = new Map(current.messages.filter((message) => !message.id.startsWith("client-")).map((message) => [message.id, message]));
        result.messages.forEach((message) => merged.set(message.id, message));
        const messages = [...merged.values()].sort((left, right) => Date.parse(left.timestamp) - Date.parse(right.timestamp));
        const keptOlder = Boolean(result.messages[0] && messages[0] && Date.parse(messages[0].timestamp) < Date.parse(result.messages[0].timestamp));
        return {
          ...result,
          messages: [...messages, ...pending],
          hasMoreMessages: keptOlder ? Boolean(current.hasMoreMessages) : Boolean(result.hasMoreMessages),
          oldestMessageAt: messages[0]?.timestamp ?? result.oldestMessageAt ?? null,
        };
      });
      // A new message from someone else in the open group, with the window
      // visible, is read here and on the phone (like WhatsApp Web).
      const previousLast = groupDetail.messages.filter((message) => !message.id.startsWith("client-")).at(-1)?.id ?? null;
      const newest = result.messages.at(-1);
      if (newest && newest.id !== previousLast && !newest.fromMe && document.visibilityState === "visible") {
        void api(`/v1/inbox/groups/${encodeURIComponent(group.instanceId)}/${encodeURIComponent(group.groupId)}/read`, { method: "POST" }).catch(() => undefined);
      }
    } catch {
      // A transient polling failure keeps the history already on screen.
    } finally {
      groupRefreshInFlightRef.current = false;
    }
  }, [groupDetail, groups, loadingGroupDetail, selectedGroupId]);

  useEffect(() => {
    if (!selectedGroupId || !groupDetail) return;
    const timer = window.setInterval(() => { if (pageVisible()) void refreshGroupDetail(); }, 4_000);
    return () => window.clearInterval(timer);
  }, [groupDetail, refreshGroupDetail, selectedGroupId]);

  const insertConversationEmoji = (emoji: string) => {
    const textarea = composerRef.current;
    const start = textarea?.selectionStart ?? text.length;
    const end = textarea?.selectionEnd ?? text.length;
    const nextText = `${text.slice(0, start)}${emoji}${text.slice(end)}`;
    setText(nextText);
    requestAnimationFrame(() => {
      textarea?.focus();
      textarea?.setSelectionRange(start + emoji.length, start + emoji.length);
    });
  };

  useEffect(() => {
    if (!detail || loadingDetail) return;
    const lastMessageId = detail.messages.at(-1)?.id ?? null;
    const previous = lastDisplayedDetailRef.current;
    const switchedConversation = previous?.id !== detail.id;
    const receivedMessage = !switchedConversation && previous?.lastMessageId !== lastMessageId;
    const pane = messagesPaneRef.current;
    const wasAtBottom = !pane || pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 80;
    if (switchedConversation || (receivedMessage && wasAtBottom)) {
      scrollMessagesToEnd();
      setNewMessagesPending(false);
    } else if (receivedMessage) {
      setNewMessagesPending(true);
    }
    lastDisplayedDetailRef.current = { id: detail.id, lastMessageId };
  }, [detail, loadingDetail, scrollMessagesToEnd]);

  useEffect(() => {
    if (!groupDetail || loadingGroupDetail) return;
    const lastMessageId = groupDetail.messages.at(-1)?.id ?? null;
    const previous = lastDisplayedGroupRef.current;
    const switchedGroup = previous?.id !== groupDetail.id;
    const receivedMessage = !switchedGroup && previous?.lastMessageId !== lastMessageId;
    const pane = messagesPaneRef.current;
    const wasAtBottom = !pane || pane.scrollHeight - pane.scrollTop - pane.clientHeight <= 80;
    if (switchedGroup || (receivedMessage && wasAtBottom)) {
      scrollMessagesToEnd();
      setNewMessagesPending(false);
    } else if (receivedMessage) {
      setNewMessagesPending(true);
    }
    lastDisplayedGroupRef.current = { id: groupDetail.id, lastMessageId };
  }, [groupDetail, loadingGroupDetail, scrollMessagesToEnd]);

  useEffect(() => {
    const pane = messagesPaneRef.current;
    if (!pane || (!detail && !groupDetail) || loadingDetail || loadingGroupDetail) return;
    // Watch the pane and every message: an image, video or sticker that loads
    // after the chat opened grows its message, and the view stays at the end
    // while the operator is following it.
    const observer = new ResizeObserver(() => {
      if (stickToBottomRef.current) pane.scrollTop = pane.scrollHeight;
    });
    observer.observe(pane);
    for (const child of Array.from(pane.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [detail?.id, detail?.messages.length, groupDetail?.id, groupDetail?.messages.length, loadingDetail, loadingGroupDetail]);

  const visibleDirectoryContacts = useMemo(
    () => directoryContacts.filter((contact) => contact.instanceId === instanceId),
    [directoryContacts, instanceId],
  );

  const copyConversationText = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice("Texto copiado.");
      window.setTimeout(() => setNotice((current) => (current === "Texto copiado." ? "" : current)), 1800);
    } catch {
      setNotice("Não foi possível copiar o texto neste navegador.");
    }
  };

  const openContact = useCallback((contact: DirectoryContact) => {
    if (contact.instanceId !== instanceId) return;
    const existing = conversations.find((conversation) =>
      conversation.instanceId === instanceId &&
      (contact.contactId && conversation.contactId === contact.contactId) ||
      (conversation.instanceId === instanceId && conversation.identity.phone && contact.phone && conversation.identity.phone.replace(/\D/g, "") === contact.phone.replace(/\D/g, "")),
    );
    if (existing) {
      setPendingContact(null);
      setSelectedGroupId(null);
      setGroupDetail(null);
      setGroupInfoOpen(false);
      setGroupParticipantQuery("");
      setSelectedId(existing.id);
      return;
    }
    const position = positions.find((candidate) => candidate.instanceId === instanceId);
    setSelectedId(null);
    setGroupInfoOpen(false);
    setGroupParticipantQuery("");
    setPendingContact(contact);
    setDetail({
      id: `new-${contact.contactIdentity}`,
      instanceId,
      contactId: contact.contactId,
      code: position?.code ?? null,
      city: position?.city ?? null,
      regionNumber: position?.regionNumber ?? null,
      identity: contact.identity ?? resolveContactIdentity({ jid: contact.jid, name: contact.displayName, phone: contact.phone }),
      lastText: null,
          lastMessageAt: null,
          unreadCount: 0,
          isPinned: false,
          messages: [],
      notes: [],
    });
    setText("");
    setMedia(null);
    setNotice("");
  }, [conversations, instanceId, positions]);

  // A number inside a message: open that contact's chat (or a new one) in
  // this same account, as WhatsApp does when a number is tapped.
  const openPhoneNumber = useCallback((digits: string, nameHint?: string) => {
    const phone = `+${digits}`;
    const jid = `${digits}@s.whatsapp.net`;
    // Brazilian mobiles exist on WhatsApp with or without the extra 9
    // ("54 99639-4414" is the account "54 9639-4414"): match both forms.
    const variants = new Set([digits]);
    if (digits.length === 13 && digits.startsWith("55") && digits[4] === "9") variants.add(digits.slice(0, 4) + digits.slice(5));
    if (digits.length === 12 && digits.startsWith("55") && /[6-9]/.test(digits[4] ?? "")) variants.add(`${digits.slice(0, 4)}9${digits.slice(4)}`);
    const samePerson = (value: string | null | undefined) => Boolean(value && variants.has(value.replace(/\D/g, "")));
    const existing = conversations.find((conversation) => conversation.instanceId === instanceId && samePerson(conversation.identity.phone));
    if (existing) {
      setSelectedGroupId(null);
      setGroupDetail(null);
      setPendingContact(null);
      setSelectedId(existing.id);
      return;
    }
    const known = directoryContacts.find((contact) => contact.instanceId === instanceId && samePerson(contact.phone));
    setSelectedGroupId(null);
    setGroupDetail(null);
    openContact(known ?? {
      instanceId,
      contactIdentity: `phone:${digits}`,
      jid,
      pnJid: jid,
      lid: null,
      phone,
      displayName: nameHint || formatContactPhone(phone),
      avatarUrl: null,
      initials: "•",
      source: "MESSAGE",
      hasConversation: false,
      conversationId: null,
      contactId: null,
      lastText: null,
      lastMessageAt: null,
      unreadCount: 0,
      identity: resolveContactIdentity({ jid, phone, ...(nameHint ? { name: nameHint } : {}) }),
    });
  }, [conversations, directoryContacts, instanceId, openContact]);

  useEffect(() => {
    if (!selectedId) {
      if (!pendingContact) setDetail(null);
      return;
    }
    setPendingContact(null);
    void loadDetail(selectedId);
  }, [loadDetail, pendingContact, selectedId]);

  useEffect(() => {
    const group = groups.find((item) => item.id === selectedGroupId);
    if (!group) {
      groupDetailRequestRef.current = null;
      if (!selectedGroupId) setGroupDetail(null);
      return;
    }
    if (groupDetail?.id === group.id && !loadingGroupDetail) return;
    if (groupDetailRequestRef.current === group.id) return;
    groupDetailRequestRef.current = group.id;
    setDetail(null);
    setPendingContact(null);
    void loadGroupDetail(group);
  }, [groupDetail?.id, groups, loadGroupDetail, loadingGroupDetail, selectedGroupId]);

  const submitReply = async (event?: FormEvent) => {
    event?.preventDefault();
    if (editingMessage) {
      const target = editingMessage;
      const nextText = text.trim();
      if (editingSubmitRef.current) return;
      if (!nextText || nextText === target.original.trim()) { cancelEditingMessage(); return; }
      editingSubmitRef.current = true;
      setNotice("");
      try {
        if (target.kind === "PRIVATE" && detail) {
          await api(`/v1/inbox/conversations/${encodeURIComponent(detail.id)}/messages/${encodeURIComponent(target.id)}/edit?instanceId=${encodeURIComponent(detail.instanceId)}`, { method: "POST", body: JSON.stringify({ text: nextText }) });
          setDetail((current) => current ? { ...current, messages: current.messages.map((message) => message.id === target.id ? { ...message, text: nextText, mediaMetadata: { ...(typeof message.mediaMetadata === "object" && message.mediaMetadata !== null ? message.mediaMetadata : {}), edited: true } } : message) } : current);
        } else if (target.kind === "GROUP" && groupDetail) {
          await api(`/v1/inbox/groups/${encodeURIComponent(groupDetail.instanceId)}/${encodeURIComponent(groupDetail.groupId)}/messages/${encodeURIComponent(target.id)}/edit`, { method: "POST", body: JSON.stringify({ text: nextText }) });
          setGroupDetail((current) => current ? { ...current, messages: current.messages.map((message) => message.id === target.id ? { ...message, text: nextText, preview: nextText, edited: true } : message) } : current);
        }
        setEditingMessage(null);
        setText("");
      } catch (cause) {
        setNotice(cause instanceof Error ? cause.message : "Não foi possível editar a mensagem.");
      } finally {
        editingSubmitRef.current = false;
      }
      return;
    }
    if ((!selectedId && !pendingContact && !selectedGroupId) || (!text.trim() && !media)) return;
    const outboundText = text.trim();
    const outboundMedia = media;
    const outboundQuote = quotedMessage;
    const clientMessageId = `client-${crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`}`;
    const messageType = outboundMedia
      ? outboundMedia.mediaKind === "STICKER" ? "STICKER" : outboundMedia.mimeType.startsWith("image/") ? "IMAGE" : outboundMedia.mimeType.startsWith("video/") ? "VIDEO" : outboundMedia.mimeType.startsWith("audio/") ? outboundMedia.audioMode === "PTT" ? "VOICE" : "AUDIO" : "DOCUMENT"
      : "TEXT";
    const sendViewport = messagesPaneRef.current;
    const preserveScroll = sendViewport ? {
      pane: sendViewport,
      wasAtBottom: sendViewport.scrollHeight - sendViewport.scrollTop - sendViewport.clientHeight <= 80,
      scrollTop: sendViewport.scrollTop,
    } : null;
    inFlightSendsRef.current += 1;
    setSending(true);
    setNotice("");
    // Render the outbound row before waiting for WhatsApp. The provider row
    // replaces this client row after the POST succeeds.
    setText("");
    setMedia(null);
    setQuotedMessage(null);
    composerRef.current?.focus();
    const sentAt = new Date().toISOString();
    if (selectedId && detail?.id === selectedId) {
      setDetail((current) => current?.id === selectedId ? {
        ...current,
        lastText: outboundText || current.lastText,
        lastMessageAt: sentAt,
        messages: [...current.messages, {
          id: clientMessageId,
          providerMessageId: clientMessageId,
          remoteJid: current.identity.jid ?? "",
          fromMe: true,
          direction: "OUTBOUND",
          status: "SENDING",
          timestamp: sentAt,
          messageType,
          text: outboundText || null,
          caption: outboundMedia && !outboundMedia.mimeType.startsWith("audio/") ? (outboundText || null) : null,
          mediaMetadata: outboundMedia ? { fileName: outboundMedia.fileName, pending: true } : null,
          mediaAvailable: false,
          mediaMimeType: outboundMedia?.mimeType ?? null,
          mediaFileName: outboundMedia?.fileName ?? null,
          readAt: null,
        }],
      } : current);
    } else if (selectedGroupId && groupDetail?.id === selectedGroupId) {
      setGroupDetail((current) => current?.id === selectedGroupId ? {
        ...current,
        lastText: outboundText || current.lastText,
        lastMessageAt: sentAt,
        messages: [...current.messages, {
          id: clientMessageId,
          timestamp: sentAt,
          fromMe: true,
          senderJid: null,
          senderName: null,
          messageType,
          text: outboundText || null,
          caption: outboundMedia && !outboundMedia.mimeType.startsWith("audio/") ? (outboundText || null) : null,
          preview: outboundText || null,
          mediaAvailable: false,
          mediaMimeType: outboundMedia?.mimeType ?? null,
          mediaFileName: outboundMedia?.fileName ?? null,
          status: "SENDING",
        }],
      } : current);
    }
    try {
      const mediaPayload = outboundMedia ? { dataBase64: outboundMedia.dataBase64, mimeType: outboundMedia.mimeType, fileName: outboundMedia.fileName, audioMode: outboundMedia.audioMode, ...(outboundMedia.mediaKind === "STICKER" ? { mediaKind: "STICKER" } : {}) } : undefined;
      if (selectedGroupId && groupDetail) {
        await api<{ messageId: string }>(`/v1/inbox/groups/${encodeURIComponent(groupDetail.instanceId)}/${encodeURIComponent(groupDetail.groupId)}/reply`, { method: "POST", body: JSON.stringify({ text: outboundText, ...(outboundQuote ? { quotedMessageId: outboundQuote.id } : {}), ...(mediaPayload ? { media: mediaPayload } : {}) }) });
        const refreshed = await api<InboxGroupDetail>(`/v1/inbox/groups/${encodeURIComponent(groupDetail.instanceId)}/${encodeURIComponent(groupDetail.groupId)}`);
        setGroupDetail((current) => {
          const pending = current?.id === selectedGroupId
            ? current.messages.filter((message) => message.id.startsWith("client-") && message.id !== clientMessageId && ["SENDING", "PENDING", "FAILED"].includes(message.status ?? ""))
            : [];
          return pending.length ? { ...refreshed, messages: [...refreshed.messages, ...pending] } : refreshed;
        });
        await loadList();
      } else if (selectedId) {
        const sent = await api<{ messageId: string }>(`/v1/inbox/conversations/${encodeURIComponent(selectedId)}/reply?instanceId=${encodeURIComponent(instanceId)}`, { method: "POST", body: JSON.stringify({ text: outboundText, ...(outboundQuote ? { quotedMessageId: outboundQuote.id } : {}), ...(mediaPayload ? { media: mediaPayload } : {}) }) });
        setDetail((current) => current?.id === selectedId ? { ...current, messages: current.messages.map((message) => message.id === clientMessageId ? { ...message, providerMessageId: sent.messageId, status: "SENT" } : message) } : current);
        setDetail((current) => current?.id === selectedId ? { ...current, messages: current.messages.filter((message) => message.id !== clientMessageId) } : current);
      } else if (pendingContact) {
        const result = await api<{ conversationId: string }>("/v1/inbox/conversations/start", { method: "POST", body: JSON.stringify({ instanceId, ...(pendingContact.contactId ? { contactId: pendingContact.contactId } : {}), jid: pendingContact.jid, ...(pendingContact.phone ? { phone: pendingContact.phone } : {}), text: outboundText, ...(mediaPayload ? { media: mediaPayload } : {}) }) });
        setPendingContact(null);
        await loadList();
        setSelectedId(result.conversationId);
      }
      if (selectedId) await loadList();
      if (selectedId) await loadDetail(selectedId);
      if (selectedId && preserveScroll) window.requestAnimationFrame(() => {
        if (preserveScroll.wasAtBottom) messagesEndRef.current?.scrollIntoView({ behavior: "auto", block: "end" });
        else preserveScroll.pane.scrollTop = preserveScroll.scrollTop;
      });
    } catch (cause) {
      setDetail((current) => current?.id === selectedId ? { ...current, messages: current.messages.map((message) => message.id === clientMessageId ? { ...message, status: "FAILED" } : message) } : current);
      setGroupDetail((current) => current?.id === selectedGroupId ? { ...current, messages: current.messages.map((message) => message.id === clientMessageId ? { ...message, status: "FAILED" } : message) } : current);
      setNotice(cause instanceof Error ? cause.message : "Não foi possível enviar a resposta.");
    } finally {
      inFlightSendsRef.current = Math.max(0, inFlightSendsRef.current - 1);
      setSending(inFlightSendsRef.current > 0);
    }
  };

  const normalizedForwardSource = (source: { kind: "PRIVATE" | "GROUP"; messageId: string; groupId?: string }): InboxForwardSource => source.kind === "GROUP"
    ? { kind: "GROUP", instanceId: groupDetail?.instanceId ?? instanceId, groupId: source.groupId ?? "", messageId: source.messageId }
    : { kind: "PRIVATE", instanceId: detail?.instanceId ?? instanceId, messageId: source.messageId };
  const forwardSourceKey = (source: InboxForwardSource) => `${source.kind}:${source.instanceId}:${source.kind === "GROUP" ? `${source.groupId}:` : ""}${source.messageId}`;
  const openForward = (source: { kind: "PRIVATE" | "GROUP"; messageId: string; groupId?: string }) => {
    const normalized = normalizedForwardSource(source);
    setSelectingMessages(false);
    setSelectedForwardSources([normalized]);
    setForwardSource(normalized);
    setForwardQuery("");
    setForwardDestinations([]);
    setNotice("");
  };
  const toggleMessageSelection = (source: { kind: "PRIVATE" | "GROUP"; messageId: string; groupId?: string }) => {
    const normalized = normalizedForwardSource(source);
    const key = forwardSourceKey(normalized);
    const alreadySelected = selectedForwardSources.some((item) => forwardSourceKey(item) === key);
    if (!alreadySelected && selectedForwardSources.length >= 50) {
      setNotice("É possível selecionar no máximo 50 mensagens por encaminhamento.");
      return;
    }
    setSelectedForwardSources((current) => alreadySelected
      ? current.filter((item) => forwardSourceKey(item) !== key)
      : [...current, normalized]);
  };
  const toggleMessageSelectionMode = () => {
    setSelectingMessages((current) => !current);
    setSelectedForwardSources([]);
    setNotice("");
  };
  const openSelectedForward = () => {
    if (selectedForwardSources.length === 0) return;
    const orderedMessages = groupDetail?.messages ?? detail?.messages ?? [];
    const selectedKeys = new Set(selectedForwardSources.map(forwardSourceKey));
    const ordered = orderedMessages.flatMap((message) => {
      const source = groupDetail
        ? { kind: "GROUP" as const, instanceId: groupDetail.instanceId, groupId: groupDetail.groupId, messageId: message.id }
        : { kind: "PRIVATE" as const, instanceId: detail?.instanceId ?? instanceId, messageId: message.id };
      return selectedKeys.has(forwardSourceKey(source)) ? [source] : [];
    });
    if (ordered.length === 0) return;
    setSelectedForwardSources(ordered);
    setForwardSource(ordered[0]!);
    setForwardQuery("");
    setForwardDestinations([]);
    setNotice("");
  };
  const closeForward = () => {
    setForwardSource(null);
    setForwardDestinations([]);
    if (!selectingMessages) setSelectedForwardSources([]);
  };
  const submitForward = async () => {
    if (!forwardSource || selectedForwardSources.length === 0 || forwardDestinations.length === 0 || forwardBusy) return;
    setForwardBusy(true);
    try {
      const destinations = forwardDestinations.map((key) => {
        const [kind, value] = key.split(":", 2);
        return kind === "GROUP"
          ? { kind: "GROUP" as const, instanceId: forwardSource.instanceId, groupId: value }
          : kind === "CONTACT"
            ? { kind: "PRIVATE" as const, contactId: value }
            : { kind: "PRIVATE" as const, conversationId: value };
      });
      const response = await api<{ results: Array<{ status: "SENT" | "FAILED"; error?: string }> }>("/v1/inbox/forward", {
        method: "POST",
        body: JSON.stringify({
          sources: selectedForwardSources,
          destinations,
        }),
      });
      const sent = response.results.filter((result) => result.status === "SENT").length;
      const failed = response.results.length - sent;
      setNotice(failed > 0 ? `Encaminhamento concluído: ${sent} enviados, ${failed} falharam.` : `${sent} destino(s) receberam a mensagem.`);
      setForwardSource(null);
      setSelectedForwardSources([]);
      setSelectingMessages(false);
      setForwardDestinations([]);
      await loadList();
      if (detail?.id) await loadDetail(detail.id);
      if (groupDetail) {
        const refreshed = await api<InboxGroupDetail>(`/v1/inbox/groups/${encodeURIComponent(groupDetail.instanceId)}/${encodeURIComponent(groupDetail.groupId)}`);
        setGroupDetail(refreshed);
      }
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Não foi possível encaminhar a mensagem.");
    } finally {
      setForwardBusy(false);
    }
  };

  const selectedPosition = positions.find((position) => position.instanceId === (detail?.instanceId ?? groupDetail?.instanceId ?? instanceId));
  const recentStickers = groupDetail
    ? groupDetail.messages.filter((message) => message.messageType === "STICKER" && message.mediaAvailable).slice(-8).reverse().map((message) => `/api/orchestrator/v1/inbox/groups/${encodeURIComponent(groupDetail.instanceId)}/${encodeURIComponent(groupDetail.groupId)}/messages/${message.id}/media`)
    : (detail?.messages ?? []).filter((message) => message.messageType === "STICKER" && message.mediaAvailable).slice(-8).reverse().map((message) => `/api/orchestrator/v1/inbox/messages/${encodeURIComponent(message.id)}/media?instanceId=${encodeURIComponent(detail?.instanceId ?? instanceId)}`);
  const toggleInboxPin = async (kind: "CONVERSATION" | "GROUP", targetId: string, pinned: boolean, targetInstanceId = instanceId) => {
    const nextPinned = !pinned;
    if (kind === "GROUP") {
      setGroups((current) => current.map((group) => group.groupId === targetId ? { ...group, isPinned: nextPinned } : group));
    } else {
      setConversations((current) => current.map((conversation) => conversation.id === targetId ? { ...conversation, isPinned: nextPinned } : conversation));
      setDirectoryContacts((current) => current.map((contact) => contact.conversationId === targetId ? { ...contact, isPinned: nextPinned } : contact));
    }
    try {
      await api("/v1/inbox/pin", { method: "POST", body: JSON.stringify({ instanceId: targetInstanceId, kind, targetId, pinned: nextPinned }) });
      await loadList();
    } catch (cause) {
      await loadList();
      setNotice(cause instanceof Error ? cause.message : "Não foi possível fixar este item.");
    }
  };
  const forwardSearch = forwardQuery.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").trim();
  const currentForwardSearch = forwardSearchSnapshot?.query.trim() === forwardQuery.trim() ? forwardSearchSnapshot : null;
  const forwardConversationSource = currentForwardSearch?.conversations ?? conversations;
  const forwardDirectorySource = currentForwardSearch?.contacts ?? directoryContacts;
  const forwardGroupSource = currentForwardSearch?.groups ?? groups;
  const forwardConversations = forwardConversationSource.filter((conversation) => conversation.instanceId === instanceId
    && !(forwardSource?.kind === "PRIVATE" && conversation.id === detail?.id)
    && `${conversation.identity.displayName} ${conversation.identity.phone ?? ""} ${conversation.identity.jid ?? ""} ${conversation.code ?? ""}`.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").includes(forwardSearch));
  const forwardGroups = forwardGroupSource.filter((group) => group.instanceId === instanceId
    && !(forwardSource?.kind === "GROUP" && group.groupId === forwardSource.groupId)
    && `${group.name} ${group.groupId} ${group.code ?? ""}`.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").includes(forwardSearch));
  const forwardContacts = forwardDirectorySource.filter((contact) => contact.instanceId === instanceId && !contact.hasConversation && Boolean(contact.contactId) && Boolean(contact.phone)
    && `${contact.displayName} ${contact.phone ?? ""} ${contact.identity.jid ?? contact.jid}`.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("pt-BR").includes(forwardSearch));
  const renderContactItem = (contact: DirectoryContact, keyPrefix: string) => {
    if (contact.instanceId !== instanceId) return null;
    const position = positions.find((candidate) => candidate.instanceId === instanceId);
    return (
      <ConversationListItem
        key={`${keyPrefix}-${instanceId}-${canonicalConversationJid(contact.jid) || contact.contactIdentity}`}
        avatar={<ContactAvatar instanceId={instanceId} identity={contact.identity ?? resolveContactIdentity({ jid: contact.jid, name: contact.displayName, phone: contact.phone })} />}
        title={contact.displayName || contact.phone || "Contato WhatsApp"}
        subtitle={`${formatContactPhone(contact.phone)} · ${position?.code ?? "Conta"}`}
        preview={contact.hasConversation ? (contact.lastText ?? "Sem texto") : "Contato disponível · iniciar conversa"}
        time={contact.lastMessageAt}
        unreadCount={contact.unreadCount}
        isPinned={contact.isPinned}
        onTogglePin={contact.conversationId ? () => void toggleInboxPin("CONVERSATION", contact.conversationId!, Boolean(contact.isPinned), contact.instanceId) : undefined}
        selected={selectedId === contact.conversationId || pendingContact?.contactIdentity === contact.contactIdentity}
        onHover={contact.conversationId ? () => prefetchConversation(contact.conversationId!) : undefined}
        onClick={() => {
          setSelectedGroupId(null);
          setGroupDetail(null);
          contact.conversationId ? setSelectedId(contact.conversationId) : openContact(contact);
        }}
      />
    );
  };
  const renderGroupItem = (group: InboxGroupSummary, keyPrefix: string) => (
    <ConversationListItem
      key={`${keyPrefix}-${group.id}`}
      avatar={<span className="conversation-group-avatar"><Users size={15} /></span>}
      title={group.name}
      subtitle={`${group.participantCount ?? 0} participantes · ${group.code ?? "Conta"}`}
      preview={`${group.senderName ? `${group.senderName}: ` : ""}${group.lastText ?? "Nenhuma mensagem recente"}`}
      time={group.lastMessageAt}
      unreadCount={group.unreadCount}
      isPinned={group.isPinned}
      onTogglePin={() => void toggleInboxPin("GROUP", group.groupId, group.isPinned, group.instanceId)}
      selected={selectedGroupId === group.id}
      onClick={() => {
        setSelectedId(null);
        setPendingContact(null);
        setDetail(null);
        setGroupDetail(null);
        setGroupInfoOpen(false);
        setGroupParticipantQuery("");
        setSelectedGroupId(group.id);
      }}
    />
  );
  return (
    <div className="modal-backdrop conversation-backdrop" role="dialog" aria-modal="true">
      <section className="conversation-center">
        <header className="conversation-center-header">
          <div className="conversation-center-title">
            <div className="conversation-title-mark"><MessageSquareText size={17} /></div>
            <div>
              <p className="eyebrow">INBOX · OPERAÇÃO</p>
              <h2>Central de Conversas</h2>
              <span>Conversas privadas e grupos das contas WhatsApp conectadas.</span>
            </div>
          </div>
          <div className="conversation-header-actions">
            <span className="conversation-header-scope">WhatsApp conectado</span>
            <button type="button" className="icon-action" onClick={requestClose} aria-label="Fechar conversas"><X size={17} /></button>
          </div>
        </header>
        <div className="conversation-center-body">
          <aside className="conversation-list-pane">
            <div className="conversation-sidebar-head">
              <div className="conversation-sidebar-title"><div><p className="eyebrow">INBOX OPERACIONAL</p><strong>Conversas</strong></div><span>Conta ativa</span></div>
              <label className="filter-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Buscar conversas…" /></label>
              <div className="conversation-filter-tabs" role="tablist" aria-label="Filtrar conversas">
                {([['ALL', 'Todas'], ['UNREAD', 'Não lidas'], ['PRIVATE', 'Privadas'], ['GROUPS', 'Grupos'], ['CONTACTS', 'Contatos']] as const).map(([value, label]) => <button key={value} type="button" className={conversationFilter === value ? "is-active" : ""} onClick={() => setConversationFilter(value)}>{label}</button>)}
              </div>
              <div className="conversation-account-picker">
                <label><span>Conta</span><select value={instanceId} onChange={(event) => { listRequestRef.current += 1; detailRequestRef.current += 1; setInstanceId(event.target.value); setSelectedId(null); setSelectedGroupId(null); setPendingContact(null); setDetail(null); setGroupDetail(null); }} aria-label="Filtrar por conta">
                {positions.map((position) => <option key={position.instanceId} value={position.instanceId} disabled={!readyPositions.some((ready) => ready.instanceId === position.instanceId)}>{position.code} · {position.city}{!readyPositions.some((ready) => ready.instanceId === position.instanceId) ? " · desconectado" : ""}</option>)}
                </select></label>
                <button type="button" className="conversation-new-button" onClick={() => { setConversationFilter("CONTACTS"); setQuery(""); setSelectedId(null); setSelectedGroupId(null); setPendingContact(null); setDetail(null); setGroupDetail(null); }}><UserPlus size={14} /> Nova conversa</button>
              </div>
              <div className="conversation-scope-summary" aria-live="polite">
                <span><strong>{conversationTotal}</strong> conversas</span><span><strong>{groupTotal}</strong> grupos</span><span><strong>{directoryTotal}</strong> contatos</span>
              </div>
            </div>
            {loadingList && !listHasLoadedRef.current && directoryContacts.length === 0 && groups.length === 0 ? <p className="empty-panel">Carregando conversas…</p> : (() => {
              const searchAll = conversationFilter === "ALL" && Boolean(query.trim());
              const showDirectory = conversationFilter === "CONTACTS" || searchAll;
              const showPrivate = conversationFilter === "ALL" || conversationFilter === "UNREAD" || conversationFilter === "PRIVATE";
              const showGroups = conversationFilter === "ALL" || conversationFilter === "UNREAD" || conversationFilter === "GROUPS";
              const privateItems = visibleDirectoryContacts.filter((contact) => contact.hasConversation && (conversationFilter !== "UNREAD" || contact.unreadCount > 0));
              const directoryItems = searchAll ? visibleDirectoryContacts.filter((contact) => !contact.hasConversation) : visibleDirectoryContacts;
              const searchPrivateItems = searchAll ? visibleDirectoryContacts.filter((contact) => contact.hasConversation) : privateItems;
              const groupItems = groups.filter((group) => group.instanceId === instanceId && (conversationFilter === "GROUPS" || searchAll || Boolean(group.lastMessageAt)) && (conversationFilter !== "UNREAD" || group.unreadCount > 0));
              const hasItems = (showDirectory && directoryItems.length > 0) || (showPrivate && searchPrivateItems.length > 0) || (showGroups && groupItems.length > 0);
              const allItems = conversationFilter === "ALL"
                ? [
                    ...searchPrivateItems.map((contact) => ({ type: "PRIVATE" as const, item: contact, lastMessageAt: contact.lastMessageAt })),
                    ...groupItems.map((group) => ({ type: "GROUP" as const, item: group, lastMessageAt: group.lastMessageAt })),
                  ].sort((left, right) => {
                    const pinOrder = Number(right.item.isPinned) - Number(left.item.isPinned);
                    if (pinOrder) return pinOrder;
                    const leftTime = left.lastMessageAt ? Date.parse(left.lastMessageAt) : 0;
                    const rightTime = right.lastMessageAt ? Date.parse(right.lastMessageAt) : 0;
                    return rightTime - leftTime;
                  })
                : [];
              return !hasItems ? <p className="empty-panel">{query.trim() ? "Nenhuma conversa ou grupo encontrado." : showDirectory ? "Nenhum contato disponível nesta conta." : "Nenhuma conversa disponível nesta conta."}</p> : (
              <div className="conversation-list">
                {showDirectory && directoryItems.length > 0 && <><span className="conversation-result-label">Contatos</span>{directoryItems.map((contact) => renderContactItem(contact, "directory"))}</>}
                {conversationFilter === "ALL" && allItems.map((entry) => entry.type === "PRIVATE" ? renderContactItem(entry.item, "private") : renderGroupItem(entry.item, "group"))}
                {conversationFilter !== "ALL" && showPrivate && privateItems.map((contact) => renderContactItem(contact, "filtered-private"))}
                {conversationFilter !== "ALL" && showGroups && groupItems.map((group) => renderGroupItem(group, "filtered-group"))}
                {showDirectory && directoryPageSize < directoryTotal && <button
                  type="button"
                  className="control-button muted"
                  disabled={loadingList}
                  onClick={() => setDirectoryPageSize((current) => Math.min(current + 200, directoryTotal))}
                >{loadingList ? "Carregando…" : `Carregar mais contatos (${numberFormat.format(Math.max(directoryTotal - directoryPageSize, 0))})`}</button>}
              </div>
              );
            })()}
          </aside>
          <section className="conversation-thread-pane">
            {notice && <p className="form-error conversation-notice">{notice}</p>}
            {groupDetail ? <>
              <div className="conversation-group-thread-head-row">
                <button type="button" className="conversation-thread-header conversation-thread-header-button" onClick={() => setGroupInfoOpen(true)} aria-label="Abrir informações do grupo">
                  <div><strong>{groupDetail.name}</strong><span>{groupDetail.participantCount ?? groupDetail.participants.length} participantes · {groupDetail.code ?? "Conta"}{groupDetail.city ? ` · ${groupDetail.city}` : ""}</span></div>
                  <span className="conversation-ready-badge">{groupDetail.canPost ? "Pode publicar" : "Somente leitura"}</span>
                </button>
                <div className="conversation-message-selection-actions">
                  {!selectingMessages && <button type="button" className="icon-action conversation-search-toggle" onClick={() => setThreadSearchOpen((open) => !open)} title="Pesquisar mensagens" aria-label="Pesquisar mensagens neste grupo" aria-pressed={threadSearchOpen}>
                    <Search size={16} />
                  </button>}
                  <button type="button" className="icon-action" onClick={toggleMessageSelectionMode} title={selectingMessages ? "Cancelar seleção" : "Selecionar mensagens"} aria-label={selectingMessages ? "Cancelar seleção de mensagens" : "Selecionar várias mensagens"} aria-pressed={selectingMessages}>
                    {selectingMessages ? <X size={16} /> : <ListChecks size={16} />}
                  </button>
                  {selectingMessages && <span className="conversation-selected-message-count">{selectedForwardSources.length}</span>}
                  {selectingMessages && selectedForwardSources.length > 0 && <button type="button" className="control-button muted conversation-forward-selected" onClick={openSelectedForward}>Encaminhar ({selectedForwardSources.length})</button>}
                </div>
              </div>
              {threadSearchOpen && <ConversationSearch key={threadSearchScope} search={searchThread} onPick={openSearchResult} onClose={() => setThreadSearchOpen(false)} />}
              {loadingGroupDetail ? <p className="empty-panel">Carregando histórico…</p> : groupDetail.messages.length === 0 ? <div className="conversation-empty conversation-empty-thread"><Users size={30} /><strong>Nenhuma mensagem de grupo registrada ainda.</strong><span>As próximas mensagens recebidas aparecerão aqui.</span></div> : <div ref={messagesPaneRef} className="conversation-messages" onWheel={markUserScrollIntent} onTouchMove={markUserScrollIntent} onPointerDown={markUserScrollIntent} onKeyDown={markUserScrollIntent} onScroll={(event) => {
                const pane = event.currentTarget;
                trackMessagesScroll(pane);
                if (stickToBottomRef.current) setNewMessagesPending(false);
              }}>
                {groupDetail.hasMoreMessages && <button type="button" className="control-button muted conversation-load-older" onClick={() => void loadOlderGroupMessages()} disabled={loadingOlderMessages}>{loadingOlderMessages ? "Carregando mensagens anteriores…" : "Carregar mensagens anteriores"}</button>}
                {groupDetail.messages.map((message) => {
                  const rawBody = message.text?.trim() || message.caption?.trim() || message.preview?.trim() || "";
                  const body = /^\[(EXTENDED_TEXT|CONVERSATION|TEXT|IMAGE|AUDIO|AUDIO_MESSAGE|PTT|VOICE|VIDEO|VIDEO_MESSAGE|DOCUMENT|DOCUMENT_MESSAGE|STICKER)\]$/i.test(rawBody) ? "" : rawBody;
                  const mediaUrl = message.mediaAvailable && !failedMediaIds[message.id]
                    ? `/api/orchestrator/v1/inbox/groups/${encodeURIComponent(groupDetail.instanceId)}/${encodeURIComponent(groupDetail.groupId)}/messages/${encodeURIComponent(message.id)}/media`
                    : null;
                  const isImage = message.messageType === "IMAGE" || message.messageType === "STICKER";
                  const isAudio = message.messageType === "AUDIO" || message.messageType === "VOICE";
                  const quote = quotedReference(message);
                  const quotedRow = quote?.id ? groupDetail.messages.find((candidate) => candidate.providerMessageId === quote.id || candidate.id === quote.id) : undefined;
                  const deleted = Boolean(message.deletedForEveryone);
                  return <div key={message.id} className="conversation-message-row"><article data-message-id={message.id} data-provider-message-id={message.providerMessageId} className={`conversation-bubble ${message.fromMe ? "is-outgoing" : "is-incoming"} ${highlightedMessageId && (highlightedMessageId === message.id || highlightedMessageId === message.providerMessageId) ? "is-highlighted" : ""}`}>
                    {selectingMessages && <button type="button" className={`conversation-message-select ${selectedForwardSources.some((source) => forwardSourceKey(source) === forwardSourceKey({ kind: "GROUP", instanceId: groupDetail.instanceId, groupId: groupDetail.groupId, messageId: message.id })) ? "is-selected" : ""}`} onClick={() => toggleMessageSelection({ kind: "GROUP", groupId: groupDetail.groupId, messageId: message.id })} aria-label={`Selecionar mensagem de ${conversationTimeLabel(message.timestamp)}`} aria-pressed={selectedForwardSources.some((source) => forwardSourceKey(source) === forwardSourceKey({ kind: "GROUP", instanceId: groupDetail.instanceId, groupId: groupDetail.groupId, messageId: message.id }))}>{selectedForwardSources.some((source) => forwardSourceKey(source) === forwardSourceKey({ kind: "GROUP", instanceId: groupDetail.instanceId, groupId: groupDetail.groupId, messageId: message.id })) ? <Check size={14} /> : <Square size={14} />}</button>}
                    <strong className="conversation-group-sender">{message.fromMe ? "Nexo" : message.senderName || message.senderJid || "Participante"}</strong>
                    {mediaUrl && message.messageType === "STICKER" ? <ConversationSticker key={mediaUrl} src={mediaUrl} onOpen={setLightboxUrl} onMenu={({ x, y }) => setImageMenu({ x, y, url: mediaUrl, fileName: mediaDownloadName(message) })} /> : mediaUrl && isImage ? <button type="button" className="conversation-media-image-button" onClick={() => setLightboxUrl(mediaUrl)} onContextMenu={(event) => { event.preventDefault(); setImageMenu({ x: event.clientX, y: event.clientY, url: mediaUrl, fileName: mediaDownloadName(message) }); }} aria-label="Ampliar imagem"><img src={mediaUrl} alt="Imagem do grupo" className="conversation-media-image" loading="lazy" decoding="async" onLoad={scrollMessagesToEndIfNear} onError={() => setFailedMediaIds((current) => ({ ...current, [message.id]: true }))} /></button> : null}{mediaUrl && message.messageType !== "STICKER" && (message.messageType === "IMAGE" || message.messageType === "VIDEO" || (message.mediaMimeType ?? "").startsWith("image/")) ? <a className="conversation-media-download" href={mediaUrl} download={mediaDownloadName(message)} title="Baixar"><Download size={12} /> Baixar</a> : null}
                    {mediaUrl && message.messageType === "VIDEO" ? <ConversationVideo key={mediaUrl} src={mediaUrl} className="conversation-media-video" onLoadedMetadata={scrollMessagesToEndIfNear} onError={() => setFailedMediaIds((current) => ({ ...current, [message.id]: true }))} /> : null}
                    {mediaUrl && isAudio ? <ConversationAudio key={mediaUrl} src={mediaUrl} voice={message.messageType === "VOICE"} /> : null}
                    {mediaUrl && message.messageType === "DOCUMENT" ? <a className="conversation-document-link" href={mediaUrl} target="_blank" rel="noreferrer" download={message.mediaFileName ?? undefined}>📄 {message.mediaFileName ?? "Abrir documento"}</a> : null}
                    {quote && <button type="button" className="conversation-quote conversation-quote-link" onClick={() => void jumpToMessage(quote.id)} disabled={!quote.id} title="Ir para a mensagem respondida"><small>↪ {quotedRow?.fromMe ? "Você" : quotedRow?.senderName || "Mensagem respondida"}</small><span>{quote.text || quotedRow?.text?.trim() || quotedRow?.caption?.trim() || "Mensagem"}</span></button>}
                    {deleted ? <p className="conversation-deleted-message">🚫 Mensagem apagada para todos</p> : <>
                    {!mediaUrl && message.messageType !== "TEXT" && <span className="conversation-media-placeholder">{isAudio ? "Áudio não disponível" : "Mídia não disponível"}</span>}
                    {body && <p>{renderConversationText(body, openPhoneNumber)}</p>}
                    </>}
                    {message.reactionEmoji && <div className="conversation-reactions"><span>{message.reactionEmoji}</span></div>}
                    {!deleted && <ConversationMessageActions onReply={() => setQuotedMessage({ id: message.id, text: body || message.mediaFileName || "Mensagem com mídia" })} onForward={() => openForward({ kind: "GROUP", messageId: message.id, groupId: groupDetail.groupId })} onReact={async (emoji) => {
                      await api(`/v1/inbox/groups/${encodeURIComponent(groupDetail.instanceId)}/${encodeURIComponent(groupDetail.groupId)}/messages/${encodeURIComponent(message.id)}/reaction`, { method: "POST", body: JSON.stringify({ emoji }) });
                      await refreshGroupDetail();
                    }} onDelete={message.fromMe && message.preview !== "Mensagem apagada" && message.text !== "Mensagem apagada" ? async () => {
                      await api(`/v1/inbox/groups/${encodeURIComponent(groupDetail.instanceId)}/${encodeURIComponent(groupDetail.groupId)}/messages/${encodeURIComponent(message.id)}/delete`, { method: "POST" });
                      await refreshGroupDetail();
                    } : undefined} onEdit={canEditMessage(message) && body ? () => startEditingMessage({ id: message.id, kind: "GROUP", text: body }) : undefined} />}
                    <div className="conversation-bubble-meta">{message.edited && <span className="conversation-edited-label">Editada</span>}<time>{conversationTimeLabel(message.timestamp)}</time>{body && <button type="button" className="conversation-copy-button" onClick={() => void copyConversationText(body)} title="Copiar texto" aria-label="Copiar texto"><Copy size={12} /></button>}</div>
                  </article></div>;
                })}
                <div ref={messagesEndRef} aria-hidden="true" />
              </div>}
              {groupDetail.canPost ? <form className={`conversation-composer ${draggingMedia ? "is-dragging" : ""}`} onSubmit={(event) => void submitReply(event)} onDragEnter={(event) => { event.preventDefault(); setDraggingMedia(true); }} onDragOver={(event) => event.preventDefault()} onDragLeave={(event) => { if (event.currentTarget === event.target) setDraggingMedia(false); }} onDrop={handleConversationDrop}>
                {editingMessage && <div className="reply-composer-chip editing-composer-chip" role="status"><span className="reply-composer-chip-label">✏️ Editando</span><span className="reply-composer-chip-text">{compactReplyPreview(editingMessage.original)}</span><button type="button" className="icon-action" onClick={cancelEditingMessage} aria-label="Cancelar edição"><X size={14} /></button></div>}{quotedMessage && <div className="reply-composer-chip" role="status"><span className="reply-composer-chip-label">↩ Respondendo</span><span className="reply-composer-chip-text">{compactReplyPreview(quotedMessage.text)}</span><button type="button" className="icon-action" onClick={() => setQuotedMessage(null)} aria-label="Cancelar resposta"><X size={14} /></button></div>}
                <div className="conversation-composer-tools">
                  <label className="conversation-media-button" title="Anexar imagem, vídeo, áudio ou documento"><ImagePlus size={15} /><input type="file" accept="image/jpeg,image/png,image/webp,video/mp4,audio/*,application/pdf,application/msword,application/rtf,application/zip,application/vnd.rar,application/vnd.ms-excel,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain,text/csv" onChange={(event) => { const file = event.target.files?.[0]; if (file) readConversationMedia(file); event.target.value = ""; }} /></label>
                  <button type="button" className="conversation-media-button" onClick={() => void startConversationRecording()} disabled={recording !== "idle"} title="Gravar mensagem de voz" aria-label="Gravar mensagem de voz"><Mic size={15} /></button>
                  <ConversationEmojiPicker onSelect={insertConversationEmoji} dark={typeof document !== "undefined" && document.documentElement.dataset.theme !== "light"} />
                  <ConversationStickerPicker recent={recentStickers} onSelect={(file) => readConversationMedia(file, true)} />
                  {recording !== "idle" && <><span role="timer">{`${Math.floor(recordingElapsed / 60)}`.padStart(2, "0")}:{`${recordingElapsed % 60}`.padStart(2, "0")}</span><button type="button" className="control-button muted" onClick={cancelConversationRecording}>Cancelar</button><button type="button" className="control-button muted" onClick={pauseConversationRecording}>{recording === "paused" ? "Continuar" : "Pausar"}</button><button type="button" className="control-button primary" onClick={stopConversationRecording}>Parar</button></>}
                  {media && <div className="conversation-media-pending">{media.mimeType.startsWith("audio/") ? <audio src={media.dataBase64} controls /> : media.mimeType.startsWith("video/") ? <video src={media.dataBase64} controls /> : media.mimeType.startsWith("image/") ? <img src={media.dataBase64} alt="Mídia anexada" /> : <span className="media-document-chip">📄 {media.fileName}</span>}<button type="button" className="icon-action" onClick={() => setMedia(null)} aria-label="Remover mídia"><X size={14} /></button></div>}
                </div>
                <textarea ref={composerRef} lang="pt-BR" spellCheck={true} autoCorrect="on" autoCapitalize="sentences" value={text} onChange={(event) => setText(event.target.value)} onPaste={handleConversationPaste} onKeyDown={(event) => { if (event.key !== "Enter") return; event.preventDefault(); if (event.ctrlKey || event.metaKey || event.shiftKey) { const field = event.currentTarget; const start = field.selectionStart; const end = field.selectionEnd; setText(text.slice(0, start) + "\n" + text.slice(end)); window.requestAnimationFrame(() => field.setSelectionRange(start + 1, start + 1)); return; } void submitReply(); }} placeholder={draggingMedia ? "Solte o arquivo aqui…" : "Responder no grupo…"} disabled={!selectedPosition || !["READY", "PAUSED"].includes(selectedPosition.sessionStatus)} rows={2} />
                <button type="submit" className="control-button primary" disabled={sending || recording !== "idle" || (!text.trim() && !media) || !selectedPosition || !["READY", "PAUSED"].includes(selectedPosition.sessionStatus)}>{sending ? "Enviando…" : media?.mediaKind === "STICKER" ? "Enviar figurinha" : "Enviar"}<Send size={14} /></button>
              </form> : <div className="conversation-composer"><textarea lang="pt-BR" spellCheck={true} autoCorrect="on" autoCapitalize="sentences" disabled rows={2} aria-label="Mensagem no grupo" placeholder="Somente administradores podem enviar neste grupo." /><button className="control-button primary" disabled>Enviar</button><span className="conversation-group-readonly" role="status">Somente administradores podem enviar neste grupo.</span></div>}
              {groupInfoOpen && (
                <aside className="conversation-group-drawer" role="dialog" aria-modal="true" aria-label="Informações do grupo">
                  <header>
                    <div><p className="eyebrow">INFORMAÇÕES DO GRUPO</p><strong>{groupDetail.name}</strong><span>{groupDetail.participantCount ?? groupDetail.participants.length} participantes · {groupDetail.code ?? "Conta"}</span></div>
                    <button type="button" className="icon-action" onClick={() => setGroupInfoOpen(false)} aria-label="Fechar informações do grupo"><X size={16} /></button>
                  </header>
                  <label className="filter-search"><Search size={14} /><input value={groupParticipantQuery} onChange={(event) => setGroupParticipantQuery(event.target.value)} placeholder="Buscar participante" /></label>
                  <div className="conversation-group-participants">
                    {groupDetail.participants.filter((participant) => `${participant.name ?? ""} ${participant.phone ?? ""} ${participant.id}`.toLocaleLowerCase("pt-BR").includes(groupParticipantQuery.trim().toLocaleLowerCase("pt-BR"))).map((participant) => (
                      <div className="conversation-group-participant" key={participant.id}><span className="conversation-group-avatar"><Users size={14} /></span><span><strong>{participant.name || "Participante"}</strong><small>{participant.phone || participant.id}</small></span></div>
                    ))}
                    {groupDetail.participants.filter((participant) => `${participant.name ?? ""} ${participant.phone ?? ""} ${participant.id}`.toLocaleLowerCase("pt-BR").includes(groupParticipantQuery.trim().toLocaleLowerCase("pt-BR"))).length === 0 && <p className="empty-panel">Nenhum participante encontrado.</p>}
                  </div>
                </aside>
              )}
            </> : !detail ? <div className="conversation-empty"><MessageSquareText size={30} /><strong>Selecione uma conversa</strong><span>Ou inicie uma nova conversa por uma conta conectada.</span></div> : (
              <>
                <header className="conversation-thread-header">
                  <div><strong>{detail.identity.displayName || detail.identity.formattedPhone || detail.identity.phone || "Contato WhatsApp"}</strong><span>{formatContactPhone(detail.identity.phone)} · {selectedPosition?.code ?? detail.code ?? "Conta"} {selectedPosition?.city ?? detail.city ? `· ${selectedPosition?.city ?? detail.city}` : ""}</span></div>
                  <span className="conversation-ready-badge">{selectedPosition && ["READY", "PAUSED"].includes(selectedPosition.sessionStatus) ? "Conta pronta" : "Conta desconectada"}</span>
                  <div className="conversation-message-selection-actions conversation-thread-actions">
                    {!selectingMessages && (
                      <ConversationStudioActions
                        conversationId={detail.id}
                        instanceId={detail.instanceId}
                        customerName={detail.identity.displayName || detail.identity.formattedPhone || detail.identity.phone || "Cliente"}
                        customerPhone={detail.identity.phone ?? null}
                      />
                    )}
                    {!selectingMessages && !detail.id.startsWith("new-") && <button type="button" className="icon-action conversation-search-toggle" onClick={() => setThreadSearchOpen((open) => !open)} title="Pesquisar mensagens" aria-label="Pesquisar mensagens nesta conversa" aria-pressed={threadSearchOpen}>
                      <Search size={16} />
                    </button>}
                    {!selectingMessages && detail.identity.phone && !SAVED_CONTACT_NAME_SOURCES.has(detail.identity.nameSource ?? "") && <button type="button" className="control-button primary conversation-add-contact" onClick={() => void renameSelectedContact("add")} disabled={renamingContact} title="Adicionar aos contatos" aria-label="Adicionar aos contatos">
                      <UserPlus size={14} /> Adicionar
                    </button>}
                    {!selectingMessages && !detail.id.startsWith("new-") && <button type="button" className="icon-action conversation-edit-contact" onClick={() => void renameSelectedContact()} disabled={renamingContact} title="Editar contato" aria-label="Editar nome do contato">
                      <Pencil size={16} />
                    </button>}
                    {!selectingMessages && detail.identity.phone && <button type="button" className="icon-action conversation-delete-contact" onClick={() => void deleteSelectedContact()} disabled={deletingContact} title="Excluir contato (plataforma e agenda do WhatsApp)" aria-label="Excluir contato da plataforma e da agenda do WhatsApp">
                      <UserMinus size={16} />
                    </button>}
                    {!selectingMessages && !detail.id.startsWith("new-") && <button type="button" className="icon-action conversation-delete-chat" onClick={() => void deleteSelectedConversation()} disabled={deletingConversation} title="Apagar conversa da plataforma" aria-label="Apagar conversa da plataforma">
                      <Trash2 size={16} />
                    </button>}
                    <button type="button" className="icon-action" onClick={toggleMessageSelectionMode} title={selectingMessages ? "Cancelar seleção" : "Selecionar mensagens"} aria-label={selectingMessages ? "Cancelar seleção de mensagens" : "Selecionar várias mensagens"} aria-pressed={selectingMessages}>
                      {selectingMessages ? <X size={16} /> : <ListChecks size={16} />}
                    </button>
                    {selectingMessages && <span className="conversation-selected-message-count">{selectedForwardSources.length}</span>}
                    {selectingMessages && selectedForwardSources.length > 0 && <button type="button" className="control-button muted conversation-forward-selected" onClick={openSelectedForward}>Encaminhar ({selectedForwardSources.length})</button>}
                  </div>
                </header>
                {threadSearchOpen && <ConversationSearch key={threadSearchScope} search={searchThread} onPick={openSearchResult} onClose={() => setThreadSearchOpen(false)} />}
                {loadingDetail && (detail.id !== selectedId || detail.messages.length === 0) ? <p className="empty-panel">Carregando histórico…</p> : detail.messages.length === 0 ? <div className="conversation-empty conversation-empty-thread">
                  <MessageSquareText size={30} />
                  <strong>Nenhuma mensagem ainda.</strong>
                  <span>Digite uma mensagem para iniciar a conversa.</span>
                </div> : <div ref={messagesPaneRef} className="conversation-messages" onWheel={markUserScrollIntent} onTouchMove={markUserScrollIntent} onPointerDown={markUserScrollIntent} onKeyDown={markUserScrollIntent} onScroll={(event) => {
                  const pane = event.currentTarget;
                  trackMessagesScroll(pane);
                if (stickToBottomRef.current) setNewMessagesPending(false);
                }}>
                  {detail.hasMoreMessages && <button type="button" className="control-button muted conversation-load-older" onClick={() => void loadOlderMessages()} disabled={loadingOlderMessages}>{loadingOlderMessages ? "Carregando mensagens anteriores…" : "Carregar mensagens anteriores"}</button>}
                  {detail.messages.map((message, messageIndex) => {
                    const metadata = typeof message.mediaMetadata === "object" && message.mediaMetadata !== null ? message.mediaMetadata as Record<string, unknown> : null;
                    const savedMediaUrl = message.mediaAvailable && !failedMediaIds[message.id] ? `/api/orchestrator/v1/inbox/messages/${encodeURIComponent(message.id)}/media?instanceId=${encodeURIComponent(detail.instanceId)}` : null;
                    const mediaUrl = savedMediaUrl ?? (typeof metadata?.url === "string" ? metadata.url : typeof metadata?.fileUrl === "string" ? metadata.fileUrl : null);
                    const body = message.text?.trim() || message.caption?.trim() || "";
                    const previousMessage = detail.messages[messageIndex - 1];
                    const showDaySeparator = !previousMessage || conversationDayLabel(previousMessage.timestamp) !== conversationDayLabel(message.timestamp);
                    const statusLabel = message.fromMe ? conversationStatusLabel(message.status) : "";
                    const quote = quotedReference(message);
                    const quotedRow = quote?.id ? detail.messages.find((candidate) => candidate.providerMessageId === quote.id || candidate.id === quote.id) : undefined;
                    const deleted = Boolean(message.deletedForEveryone) || message.status === "DELETED";
                    return <div key={message.id} className="conversation-message-row">
                      {showDaySeparator && <div className="conversation-day-separator"><span>{conversationDayLabel(message.timestamp)}</span></div>}
                      <article data-message-id={message.id} data-provider-message-id={message.providerMessageId} className={`conversation-bubble ${message.fromMe ? "is-outgoing" : "is-incoming"} ${highlightedMessageId && (highlightedMessageId === message.id || highlightedMessageId === message.providerMessageId) ? "is-highlighted" : ""}`}>
                        {selectingMessages && <button type="button" className={`conversation-message-select ${selectedForwardSources.some((source) => forwardSourceKey(source) === forwardSourceKey({ kind: "PRIVATE", instanceId: detail.instanceId, messageId: message.id })) ? "is-selected" : ""}`} onClick={() => toggleMessageSelection({ kind: "PRIVATE", messageId: message.id })} aria-label={`Selecionar mensagem de ${conversationTimeLabel(message.timestamp)}`} aria-pressed={selectedForwardSources.some((source) => forwardSourceKey(source) === forwardSourceKey({ kind: "PRIVATE", instanceId: detail.instanceId, messageId: message.id }))}>{selectedForwardSources.some((source) => forwardSourceKey(source) === forwardSourceKey({ kind: "PRIVATE", instanceId: detail.instanceId, messageId: message.id })) ? <Check size={14} /> : <Square size={14} />}</button>}
                        {mediaUrl && message.messageType === "STICKER" ? <ConversationSticker key={mediaUrl} src={mediaUrl} onOpen={setLightboxUrl} onMenu={({ x, y }) => setImageMenu({ x, y, url: mediaUrl, fileName: mediaDownloadName(message) })} /> : mediaUrl && message.messageType === "IMAGE" ? <button type="button" className="conversation-media-image-button" onClick={() => setLightboxUrl(mediaUrl)} onContextMenu={(event) => { event.preventDefault(); setImageMenu({ x: event.clientX, y: event.clientY, url: mediaUrl, fileName: mediaDownloadName(message) }); }} aria-label="Ampliar imagem"><img src={mediaUrl} alt="Imagem da conversa" className="conversation-media-image" loading="lazy" decoding="async" onLoad={scrollMessagesToEndIfNear} onError={() => setFailedMediaIds((current) => ({ ...current, [message.id]: true }))} /></button> : null}{mediaUrl && message.messageType !== "STICKER" && (message.messageType === "IMAGE" || message.messageType === "VIDEO" || (message.mediaMimeType ?? "").startsWith("image/")) ? <a className="conversation-media-download" href={mediaUrl} download={mediaDownloadName(message)} title="Baixar"><Download size={12} /> Baixar</a> : null}
                        {mediaUrl && message.messageType === "VIDEO" ? <ConversationVideo key={mediaUrl} src={mediaUrl} className="conversation-media-video" onLoadedMetadata={scrollMessagesToEndIfNear} onError={() => setFailedMediaIds((current) => ({ ...current, [message.id]: true }))} /> : null}
                        {mediaUrl && (message.messageType === "AUDIO" || message.messageType === "VOICE") ? <ConversationAudio key={mediaUrl} src={mediaUrl} voice={message.messageType === "VOICE"} /> : null}
                        {mediaUrl && message.messageType === "DOCUMENT" ? <a className="conversation-document-link" href={mediaUrl} target="_blank" rel="noreferrer" download={metadata && typeof metadata.fileName === "string" ? metadata.fileName : undefined}>📄 {metadata && typeof metadata.fileName === "string" ? metadata.fileName : "Abrir documento"}</a> : null}
                        {quote && <button type="button" className="conversation-quote conversation-quote-link" onClick={() => void jumpToMessage(quote.id)} disabled={!quote.id} title="Ir para a mensagem respondida"><small>↪ {quotedRow ? (quotedRow.fromMe ? "Você" : detail.identity.displayName || "Contato") : "Mensagem respondida"}</small><span>{quote.text || quotedRow?.text?.trim() || quotedRow?.caption?.trim() || "Mensagem"}</span></button>}
                        {deleted ? <p className="conversation-deleted-message">🚫 Mensagem apagada para todos</p> : <>
                        {!mediaUrl && message.messageType !== "TEXT" && <span className="conversation-media-placeholder">{message.messageType === "AUDIO" || message.messageType === "VOICE" ? "Áudio não disponível" : "Mídia não disponível"}</span>}
                        {body && <p>{renderConversationText(body, openPhoneNumber)}</p>}
                        </>}
                        {(message.reactionEmoji || (metadata && Array.isArray(metadata.reactions))) && <div className="conversation-reactions">
                          {message.reactionEmoji ? <span>{message.reactionEmoji}</span> : null}
                          {!message.reactionEmoji && metadata && Array.isArray(metadata.reactions) ? metadata.reactions.map((reaction, index) => typeof reaction === "object" && reaction !== null && typeof reaction.emoji === "string" ? <span key={index}>{reaction.emoji}</span> : null) : null}
                        </div>}
                        {!deleted && !message.id.startsWith("client-") && <ConversationMessageActions onReply={() => setQuotedMessage({ id: message.id, text: body || message.mediaFileName || "Mensagem com mídia" })} onForward={() => openForward({ kind: "PRIVATE", messageId: message.id })} onReact={async (emoji) => {
                          await api(`/v1/inbox/conversations/${encodeURIComponent(detail.id)}/messages/${encodeURIComponent(message.id)}/reaction?instanceId=${encodeURIComponent(detail.instanceId)}`, { method: "POST", body: JSON.stringify({ emoji }) });
                          await refreshSelectedDetail();
                        }} onDelete={message.fromMe ? async () => {
                          await api(`/v1/inbox/conversations/${encodeURIComponent(detail.id)}/messages/${encodeURIComponent(message.id)}/delete?instanceId=${encodeURIComponent(detail.instanceId)}`, { method: "POST" });
                          await refreshSelectedDetail();
                        } : undefined} onEdit={canEditMessage(message) && body ? () => startEditingMessage({ id: message.id, kind: "PRIVATE", text: body }) : undefined} />}
                        <div className="conversation-bubble-meta">
                          {metadata?.edited === true && <span className="conversation-edited-label">Editada</span>}
                          <time dateTime={message.timestamp}>{conversationTimeLabel(message.timestamp)}{statusLabel ? ` · ${statusLabel}` : ""}</time>
                          {body && <button type="button" className="conversation-copy-button" onClick={() => void copyConversationText(body)} title="Copiar texto" aria-label="Copiar texto"><Copy size={12} /></button>}
                        </div>
                      </article>
                    </div>;
                  })}
                  <div ref={messagesEndRef} aria-hidden="true" />
                  {newMessagesPending && <button type="button" className="conversation-new-messages" onClick={() => { setNewMessagesPending(false); scrollMessagesToEnd("smooth"); }}>↓ Novas mensagens</button>}
                </div>}
                <form className={`conversation-composer ${draggingMedia ? "is-dragging" : ""}`} onSubmit={(event) => void submitReply(event)} onDragEnter={(event) => { event.preventDefault(); setDraggingMedia(true); }} onDragOver={(event) => event.preventDefault()} onDragLeave={(event) => { if (event.currentTarget === event.target) setDraggingMedia(false); }} onDrop={handleConversationDrop}>
                  {editingMessage && <div className="reply-composer-chip editing-composer-chip" role="status"><span className="reply-composer-chip-label">✏️ Editando</span><span className="reply-composer-chip-text">{compactReplyPreview(editingMessage.original)}</span><button type="button" className="icon-action" onClick={cancelEditingMessage} aria-label="Cancelar edição"><X size={14} /></button></div>}{quotedMessage && <div className="reply-composer-chip" role="status"><span className="reply-composer-chip-label">↩ Respondendo</span><span className="reply-composer-chip-text">{compactReplyPreview(quotedMessage.text)}</span><button type="button" className="icon-action" onClick={() => setQuotedMessage(null)} aria-label="Cancelar resposta"><X size={14} /></button></div>}
                <div className="conversation-composer-tools">
                    <label className="conversation-media-button" title="Anexar imagem, vídeo, áudio ou documento"><ImagePlus size={15} /><input type="file" accept="image/jpeg,image/png,image/webp,video/mp4,audio/*,application/pdf,application/msword,application/rtf,application/zip,application/vnd.rar,application/vnd.ms-excel,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain,text/csv" onChange={(event) => { const file = event.target.files?.[0]; if (file) readConversationMedia(file); event.target.value = ""; }} /></label>
                  <button type="button" className="conversation-media-button" onClick={() => void startConversationRecording()} disabled={recording !== "idle"} title="Gravar mensagem de voz" aria-label="Gravar mensagem de voz"><Mic size={15} /></button>
                  <ConversationEmojiPicker onSelect={insertConversationEmoji} dark={typeof document !== "undefined" && document.documentElement.dataset.theme !== "light"} />
                  <ConversationStickerPicker recent={recentStickers} onSelect={(file) => readConversationMedia(file, true)} />
                  {recording !== "idle" && <><span role="timer">{`${Math.floor(recordingElapsed / 60)}`.padStart(2, "0")}:{`${recordingElapsed % 60}`.padStart(2, "0")}</span><button type="button" className="control-button muted" onClick={cancelConversationRecording}>Cancelar</button><button type="button" className="control-button muted" onClick={pauseConversationRecording}>{recording === "paused" ? "Continuar" : "Pausar"}</button><button type="button" className="control-button primary" onClick={stopConversationRecording}>Parar</button></>}
                    {media && <div className="conversation-media-pending">{media.mimeType.startsWith("audio/") ? <audio src={media.dataBase64} controls /> : media.mimeType.startsWith("video/") ? <video src={media.dataBase64} controls /> : media.mimeType.startsWith("image/") ? <img src={media.dataBase64} alt="Mídia anexada" /> : <span className="media-document-chip">📄 {media.fileName}</span>}<button type="button" className="icon-action" onClick={() => setMedia(null)} aria-label="Remover mídia"><X size={14} /></button></div>}
                  </div>
                <textarea ref={composerRef} lang="pt-BR" spellCheck={true} autoCorrect="on" autoCapitalize="sentences" value={text} onChange={(event) => setText(event.target.value)} onPaste={handleConversationPaste} onKeyDown={(event) => { if (event.key !== "Enter") return; event.preventDefault(); if (event.ctrlKey || event.metaKey || event.shiftKey) { const field = event.currentTarget; const start = field.selectionStart; const end = field.selectionEnd; setText(text.slice(0, start) + "\n" + text.slice(end)); window.requestAnimationFrame(() => field.setSelectionRange(start + 1, start + 1)); return; } void submitReply(); }} placeholder={draggingMedia ? "Solte o arquivo aqui…" : selectedPosition && !["READY", "PAUSED"].includes(selectedPosition.sessionStatus) ? `${detail.code ?? "Esta conta"} está desconectada. Reconecte o WhatsApp para enviar.` : "Digite uma mensagem…"} disabled={Boolean(selectedPosition && !["READY", "PAUSED"].includes(selectedPosition.sessionStatus))} rows={2} />
                  <button type="submit" className="control-button primary" disabled={sending || recording !== "idle" || (!text.trim() && !media) || Boolean(selectedPosition && !["READY", "PAUSED"].includes(selectedPosition.sessionStatus))}>{sending ? "Enviando…" : media?.mediaKind === "STICKER" ? "Enviar figurinha" : "Enviar"}<Send size={14} /></button>
                </form>
              </>
            )}
          </section>
        </div>
      </section>
      {forwardSource && (
        <div className="modal-backdrop conversation-forward-backdrop" role="dialog" aria-modal="true" aria-label="Encaminhar mensagem">
          <section className="slot-modal modal-md conversation-forward-modal">
            <header>
              <div><p className="eyebrow">CENTRAL DE CONVERSAS</p><h2>Encaminhar mensagem</h2><span>Somente destinos da conta {positions.find((position) => position.instanceId === instanceId)?.code ?? "atual"}.</span></div>
              <button type="button" className="icon-action" onClick={closeForward} aria-label="Fechar encaminhamento"><X size={17} /></button>
            </header>
            <div className="modal-body">
              <p className="data-note">Selecione uma ou mais conversas privadas ou grupos. A mídia original será encaminhada quando ainda estiver disponível.</p>
              <label className="filter-search conversation-forward-search"><Search size={14} /><input value={forwardQuery} onChange={(event) => setForwardQuery(event.target.value)} placeholder="Buscar contato ou grupo…" aria-label="Buscar destinos do encaminhamento" /></label>
              <div className="conversation-forward-options">
                {forwardConversations.map((conversation) => {
                  const key = `PRIVATE:${conversation.id}`;
                  return <label key={key}><input type="checkbox" checked={forwardDestinations.includes(key)} onChange={() => setForwardDestinations((current) => current.includes(key) ? current.filter((value) => value !== key) : [...current, key])} /><span><strong>{conversation.identity.displayName || conversation.identity.formattedPhone}</strong><small>Privada · {conversation.code ?? "Conta"}</small></span></label>;
                })}
                {forwardContacts.map((contact) => {
                  const key = `CONTACT:${contact.contactId}`;
                  return <label key={key}><input type="checkbox" checked={forwardDestinations.includes(key)} onChange={() => setForwardDestinations((current) => current.includes(key) ? current.filter((value) => value !== key) : [...current, key])} /><span><strong>{contact.displayName || contact.phone || "Contato"}</strong><small>Contato cadastrado · {positions.find((position) => position.instanceId === instanceId)?.code ?? "Conta"}</small></span></label>;
                })}
                {forwardGroups.map((group) => {
                  const key = `GROUP:${group.groupId}`;
                  return <label key={key}><input type="checkbox" disabled={!group.canPost} checked={forwardDestinations.includes(key)} onChange={() => setForwardDestinations((current) => current.includes(key) ? current.filter((value) => value !== key) : [...current, key])} /><span><strong>{group.name}</strong><small>Grupo · {group.canPost ? "publicável" : "somente leitura"}</small></span></label>;
                })}
                {forwardConversations.length === 0 && forwardContacts.length === 0 && forwardGroups.length === 0 && <p className="empty-panel">{forwardQuery ? "Nenhum destino encontrado." : "Nenhum destino disponível nesta conta."}</p>}
              </div>
            </div>
            <footer className="modal-footer"><button type="button" className="control-button muted" onClick={closeForward}>Cancelar</button><button type="button" className="control-button primary" disabled={forwardBusy || selectedForwardSources.length === 0 || forwardDestinations.length === 0} onClick={() => void submitForward()}>{forwardBusy ? "Encaminhando…" : `Encaminhar ${selectedForwardSources.length} mensagem(ns) para ${forwardDestinations.length || 0}`}</button></footer>
          </section>
        </div>
      )}
      <ImageContextMenu menu={imageMenu} onClose={closeImageMenu} onNotice={setNotice} />
      {lightboxUrl && (
        <div className="conversation-lightbox" role="dialog" aria-modal="true" aria-label="Imagem da conversa" onClick={() => setLightboxUrl(null)}>
          <button type="button" className="icon-action conversation-lightbox-close" onClick={() => setLightboxUrl(null)} aria-label="Fechar imagem"><X size={18} /></button>
          <a className="control-button primary conversation-lightbox-download" href={lightboxUrl} download={(() => {
            const id = decodeURIComponent(/messages\/([^/?]+)\/media/.exec(lightboxUrl)?.[1] ?? "");
            const source = [...(detail?.messages ?? []), ...(groupDetail?.messages ?? [])].find((message) => message.id === id);
            return source ? mediaDownloadName(source) : "imagem.jpg";
          })()} onClick={(event) => event.stopPropagation()}><Download size={15} /> Baixar</a>
          <img src={lightboxUrl} alt="Imagem ampliada da conversa" onClick={(event) => event.stopPropagation()} onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); const id = decodeURIComponent(/messages\/([^/?]+)\/media/.exec(lightboxUrl)?.[1] ?? ""); const source = [...(detail?.messages ?? []), ...(groupDetail?.messages ?? [])].find((message) => message.id === id); setImageMenu({ x: event.clientX, y: event.clientY, url: lightboxUrl, fileName: source ? mediaDownloadName(source) : "imagem.jpg" }); }} />
        </div>
      )}
    </div>
  );
}

function NotificationDetailModal({
  notification,
  detail,
  loading,
  notice,
  onClose,
  onMarkRead,
  onOpenConversation,
}: {
  notification: OperationalNotification;
  detail: NotificationConversationDetail | NotificationGroupDetail | null;
  loading: boolean;
  notice: string;
  onClose: () => void;
  onMarkRead: () => void;
  onOpenConversation?: () => void | Promise<void>;
}) {
  const privateDetail = detail && "identity" in detail ? detail : null;
  const messages = detail?.messages ?? [];
  const privateName = privateDetail?.identity.name ?? notification.displayName;
  const hasPrivateName = notificationHasName(privateName);
  const groupName =
    detail && "sourceGroupName" in detail
      ? detail.sourceGroupName || notification.displayName
      : notification.displayName;
  const personName =
    notification.sourceType === "PRIVATE"
      ? hasPrivateName
        ? privateName
        : notificationSenderPhone(notification)
      : notification.senderName || "Participante do grupo";
  const phone = privateDetail?.identity.phone
    ? formatContactPhone(privateDetail.identity.phone)
    : notificationSenderPhone(notification);
  return (
    <div className="modal-backdrop notification-detail-backdrop" role="dialog" aria-modal="true">
      <section className="slot-modal notification-detail-panel modal-md">
        <header>
          <div>
            <p className="eyebrow">{notification.sourceType === "GROUP" ? "GRUPO MONITORADO" : "CONVERSA PRIVADA"}</p>
            <h2>{notification.sourceType === "GROUP" ? groupName : personName}</h2>
          </div>
          <button className="icon-action" onClick={onClose} aria-label="Fechar mensagens">
            <X size={17} />
          </button>
        </header>
        <div className="modal-body notification-detail-body">
          <div className="notification-detail-identity">
            {notification.sourceType === "GROUP" && <strong>Quem falou: {personName}</strong>}
            <span>{phone}</span>
            <small>{notificationAccountLabel(notification)}</small>
            <small>{notification.receiverPhone ? `Recebido por: ${formatContactPhone(notification.receiverPhone)}` : "Conta receptora não informada"}</small>
          </div>
          {notice && <p className="form-error">{notice}</p>}
          {loading ? (
            <p className="empty-panel">Carregando mensagens…</p>
          ) : messages.length === 0 ? (
            <p className="empty-panel">Nenhuma mensagem recente disponível.</p>
          ) : (
            <div className="notification-message-context">
              {messages.slice(-50).map((message) => {
                const sender = message.fromMe
                  ? "Nexo"
                  : message.senderName ||
                    (message.senderPhone ? formatContactPhone(message.senderPhone) : personName);
                const text = notificationPreviewLabel(message.text?.trim() || message.caption?.trim() || message.preview?.trim() || `[${message.messageType}]`);
                return (
                  <article key={message.id} className={message.fromMe ? "is-from-me" : "is-incoming"}>
                    <div>
                      <strong>{sender}</strong>
                      <time>{dateFormat.format(new Date(message.timestamp))}</time>
                    </div>
                    <p>{text}</p>
                  </article>
                );
              })}
            </div>
          )}
          <div className="notification-detail-actions">
            {onOpenConversation && (
              <button className="control-button primary" onClick={() => void onOpenConversation()}>
                <MessageSquareText size={14} /> {notification.sourceType === "GROUP" ? "Abrir grupo" : "Abrir conversa"}
              </button>
            )}
            <button className="control-button muted" onClick={onMarkRead} disabled={notification.unreadCount === 0}>
              Marcar como vista
            </button>
            <button className="control-button" onClick={onClose}>Fechar</button>
          </div>
        </div>
      </section>
    </div>
  );
}

function NotificationPanel({
  positions,
  initialInstanceId,
  onClose,
  onCountChange,
  onRefresh,
  onOpenConversation,
}: {
  positions: RegionalPosition[];
  initialInstanceId?: string;
  onClose: () => void;
  onCountChange: (count: number) => void;
  onRefresh: () => Promise<void>;
  onOpenConversation: (instanceId: string, conversationId?: string, groupId?: string) => void;
}) {
  const [notifications, setNotifications] = useState<OperationalNotification[]>([]);
  const [notificationTotal, setNotificationTotal] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notice, setNotice] = useState("");
  const [selectedNotification, setSelectedNotification] = useState<OperationalNotification | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<NotificationConversationDetail | NotificationGroupDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailNotice, setDetailNotice] = useState("");
  const [selectedConversationId, setSelectedConversationId] = useState<string | null>(null);
  const [notificationSourceType, setNotificationSourceType] = useState<"ALL" | "PRIVATE" | "GROUP">("ALL");
  const [notificationAccountId, setNotificationAccountId] = useState(initialInstanceId ?? "");
  const [now, setNow] = useState(() => Date.now());
  const notificationRequestSequenceRef = useRef(0);
  const notificationRequestInFlightRef = useRef(false);
  useEffect(() => {
    setNotificationAccountId(initialInstanceId ?? "");
  }, [initialInstanceId]);
  const load = useCallback(async (append = false) => {
    if (notificationRequestInFlightRef.current) return;
    notificationRequestInFlightRef.current = true;
    const requestId = ++notificationRequestSequenceRef.current;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      // A background refresh must keep every page the operator already
      // loaded; re-reading only the first page made the list snap back.
      // Pages of 20 with "Carregar mais", as in 1.0.2; viewed alerts follow
      // the unread ones so every notification can be reviewed.
      const take = append ? 20 : Math.min(500, Math.max(20, notifications.length));
      // Only alerts not yet viewed, as in 1.0.2; older pages via "Carregar mais".
      const params = new URLSearchParams({ take: String(take), skip: String(append ? notifications.length : 0) });
      if (notificationAccountId) params.set("instanceId", notificationAccountId);
      if (notificationSourceType !== "ALL") params.set("sourceType", notificationSourceType);
      const data = await api<{
        unreadCount: number;
        notifications: OperationalNotification[];
        total: number;
      }>(`/v1/notifications?${params.toString()}`, { signal: controller.signal });
      if (requestId !== notificationRequestSequenceRef.current) return;
      setNotifications((current) =>
        append ? [...current, ...data.notifications] : data.notifications,
      );
      setNotificationTotal(data.total);
      // The API summary is the single unread-message truth, including when
      // the panel is scoped to one account and the list is paginated.
      setUnreadCount(data.unreadCount);
      if (!notificationAccountId && notificationSourceType === "ALL") onCountChange(data.unreadCount);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setNotice(
        cause instanceof Error
          ? cause.message
          : "Não foi possível carregar as notificações.",
      );
    } finally {
      window.clearTimeout(timeout);
      notificationRequestInFlightRef.current = false;
    }
  }, [notificationAccountId, notificationSourceType, onCountChange, notifications.length]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [notificationAccountId, notificationSourceType]);
  useEffect(() => {
    // Keep the standalone notification drawer aligned with the live inbox
    // stream; the parent badge already has the same one-second cadence.
    const timer = window.setInterval(() => { if (pageVisible()) void load(); }, 3_000);
    return () => window.clearInterval(timer);
  }, [load]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const openDetails = async (notification: OperationalNotification) => {
    setSelectedNotification(notification);
    setSelectedConversationId(null);
    setSelectedDetail(null);
    setDetailNotice("");
    setDetailLoading(true);
    try {
      if (notification.sourceType === "PRIVATE") {
        // Notifications carry the canonical conversation id. Prefer it over
        // phone matching, which is ambiguous for LID-only or renamed contacts.
        let conversationId = notification.conversationId?.trim() || "";
        if (!conversationId) {
          const phone = notification.senderPhone ?? phoneFromJid(notification.conversationKey);
          if (!phone) throw new Error("O telefone desta conversa ainda não está disponível.");
          const inbox = await api<{
            conversations: Array<{ id: string; instanceId: string; identity: { phone: string | null } }>;
          }>(`/v1/inbox/conversations?instanceId=${encodeURIComponent(notification.instanceId)}&phone=${encodeURIComponent(phone.replace(/\D/g, ""))}&take=10`);
          const conversation = inbox.conversations.find((item) => item.instanceId === notification.instanceId);
          if (!conversation) throw new Error("A conversa recente não está disponível.");
          conversationId = conversation.id;
        }
        setSelectedConversationId(conversationId);
        const detail = await api<NotificationConversationDetail>(`/v1/inbox/conversations/${encodeURIComponent(conversationId)}?instanceId=${encodeURIComponent(notification.instanceId)}`);
        setSelectedDetail(detail);
      } else {
        const detail = await api<{
          sourceGroupName: string | null;
          messages: Array<{
            id: string;
            timestamp: string;
            type: string;
            preview: string | null;
            caption: string | null;
            senderJid: string | null;
            fromMe: boolean;
            direction: string;
          }>;
        }>(`/v1/instances/${encodeURIComponent(notification.instanceId)}/promotion-messages?groupId=${encodeURIComponent(notification.conversationKey)}`);
        setSelectedDetail({
          sourceGroupName: detail.sourceGroupName,
          messages: detail.messages.map((message) => ({
            id: message.id,
            timestamp: message.timestamp,
            fromMe: message.fromMe,
            direction: message.direction,
            messageType: message.type,
            text: null,
            caption: message.caption,
            preview: message.preview,
            senderPhone: phoneFromJid(message.senderJid),
          })),
        });
      }
    } catch (cause) {
      setDetailNotice(cause instanceof Error ? cause.message : "Não foi possível carregar as mensagens.");
    } finally {
      setDetailLoading(false);
    }
  };
  const markRead = async (id: string) => {
    try {
      await api(`/v1/notifications/${id}/read`, { method: "POST" });
      await load();
      await onRefresh();
      setNotifications((current) => current.map((item) => item.id === id ? { ...item, unreadCount: 0 } : item));
      setSelectedNotification((current) => current?.id === id ? { ...current, unreadCount: 0 } : current);
    } catch (cause) {
      setNotice(
        cause instanceof Error
          ? cause.message
          : "Não foi possível atualizar o alerta.",
      );
    }
  };
  const markAll = async () => {
    try {
      await api("/v1/notifications/read-all", {
        method: "POST",
        body: JSON.stringify(
          notificationAccountId ? { instanceId: notificationAccountId } : {},
        ),
      });
      await load();
      await onRefresh();
      setSelectedNotification((current) => current ? { ...current, unreadCount: 0 } : current);
    } catch (cause) {
      setNotice(
        cause instanceof Error
          ? cause.message
          : "Não foi possível atualizar os alertas.",
      );
    }
  };
  return (
    <ModalShell eyebrow="COMUNICAÇÃO" title="Notificações" onClose={onClose} ariaLabel="Notificações" className="notification-panel modal-lg">
        <div className="modal-body notification-list-panel">
          <div className="notification-filter-tabs" role="tablist" aria-label="Filtrar notificações">
            {([['ALL', 'Todas'], ['PRIVATE', 'Privadas'], ['GROUP', 'Grupos']] as const).map(([value, label]) => <button key={value} type="button" className={notificationSourceType === value ? "is-active" : ""} onClick={() => { setNotificationSourceType(value); setSelectedNotification(null); }}>{label}</button>)}
          </div>
          <label className="notification-account-filter">
            <span>Conta</span>
            <select aria-label="Filtrar notificações por conta" value={notificationAccountId} onChange={(event) => { setNotificationAccountId(event.target.value); setSelectedNotification(null); }}>
              <option value="">Todas as contas conectadas</option>
              {positions.filter((position) => ["READY", "PAUSED"].includes(position.sessionStatus)).map((position) => <option key={position.instanceId} value={position.instanceId}>{position.code} · {position.city}</option>)}
            </select>
          </label>
          <div className="notification-list-head">
            <strong>{(() => {
              // Alerts are grouped per chat like WhatsApp: N messages in M chats.
              const chats = notifications.filter((item) => item.unreadCount > 0).length;
              if (unreadCount <= 0) return "Nenhuma nova";
              return `${unreadCount} mensage${unreadCount === 1 ? "m nova" : "ns novas"} em ${chats} conversa${chats === 1 ? "" : "s"}`;
            })()}</strong>
            <button className="control-button muted" onClick={() => void markAll()} disabled={notifications.length === 0}>
              Marcar todas como vistas
            </button>
          </div>
          {notice && <p className="form-error">{notice}</p>}
          <div className="notification-list">
            {notifications.map((notification) => (
              <NotificationItem
                key={notification.id}
                notification={notification}
                now={now}
                onOpen={() => void openDetails(notification)}
                onMarkRead={() => void markRead(notification.id)}
              />
            ))}
            {notifications.length === 0 && (
              <div className="notification-empty-compact">
                <span className="notification-empty-icon" aria-hidden="true"><Bell size={16} /></span>
                <strong>Nenhuma notificação nova</strong>
                <small>Tudo em dia por aqui.</small>
              </div>
            )}
            {notifications.length > 0 && notifications.length < notificationTotal && (
              <button type="button" className="control-button muted" disabled={loadingMore} onClick={async () => {
                setLoadingMore(true);
                await load(true);
                setLoadingMore(false);
              }}>
                {loadingMore ? "Carregando…" : `Carregar mais (${numberFormat.format(notificationTotal - notifications.length)})`}
              </button>
            )}
          </div>
        </div>
      {selectedNotification && (
        <NotificationDetailModal
          notification={selectedNotification}
          detail={selectedDetail}
          loading={detailLoading}
          notice={detailNotice}
          onClose={() => {
            setSelectedNotification(null);
            setSelectedDetail(null);
          }}
          onMarkRead={() => void markRead(selectedNotification.id)}
          onOpenConversation={selectedNotification.sourceType === "GROUP"
            ? async () => {
                await markRead(selectedNotification.id);
                onOpenConversation(selectedNotification.instanceId, undefined, selectedNotification.conversationKey);
                onClose();
              }
            : selectedConversationId
              ? async () => {
                  await markRead(selectedNotification.id);
                  onOpenConversation(selectedNotification.instanceId, selectedConversationId);
                  onClose();
                }
              : undefined}
        />
      )}
    </ModalShell>
  );
}

/** Same limit as the orchestrator (message-attachments.ts): 1 main + 9. */
const MAX_EXTRA_ATTACHMENTS = 9;
type MessageMedia = {
  dataBase64: string;
  mimeType: string;
  fileName: string;
  mediaKind?: "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT" | "STICKER";
  audioMode?: "AUDIO" | "PTT";
  durationSeconds?: number;
};
type AiBrief = {
  product: string;
  price: string;
  info: string;
  tone: string;
};

function MediaPreview({
  media,
  onRemove,
  onReRecord,
}: {
  media: MessageMedia | null;
  onRemove: () => void;
  onReRecord?: () => void;
}) {
  if (!media) return null;
  const duration =
    typeof media.durationSeconds === "number"
      ? `${Math.floor(media.durationSeconds / 60)
          .toString()
          .padStart(2, "0")}:${(media.durationSeconds % 60)
          .toString()
          .padStart(2, "0")}`
      : null;
  return (
    <div
      className="media-preview"
      aria-label={`Pré-visualização de ${media.fileName}`}
    >
      {media.mimeType.startsWith("audio/") ? (
        <audio src={media.dataBase64} controls preload="metadata" />
      ) : media.mimeType.startsWith("video/") ? (
        <video src={media.dataBase64} controls preload="metadata" />
      ) : media.mimeType.startsWith("image/") ? (
        <img src={media.dataBase64} alt={`Prévia de ${media.fileName}`} />
      ) : (
        <span className="media-document-chip" aria-label="Documento anexado">📄</span>
      )}
      <div>
        <strong>{media.fileName}</strong>
        <small>
          {media.mimeType.startsWith("audio/")
            ? `Áudio${media.audioMode === "PTT" ? " · mensagem de voz" : ""}${duration ? ` · ${duration}` : ""}`
            : media.mimeType}
        </small>
        {media.mimeType.startsWith("audio/") && onReRecord && (
          <button type="button" onClick={onReRecord}>
            Regravar
          </button>
        )}
        <button type="button" onClick={onRemove}>
          Remover
        </button>
      </div>
    </div>
  );
}

/** Shared composer for every current campaign mode. It owns the upload UI and
 * uses the same local-AI endpoints regardless of destination. */
function MessageComposer({
  template,
  onTemplateChange,
  link,
  onLinkChange,
  media,
  onMediaChange,
  extraMedia,
  onExtraMediaChange,
  onError,
  aiBrief,
  onAiBriefChange,
  aiReady,
  aiBusy,
  aiGenerateBusy,
  hasAiBrief,
  suggestion,
  onRewrite,
  onGenerate,
  onAcceptSuggestion,
  onDismissSuggestion,
  preview,
  previewTitle = "PREVIEW EM TEMPO REAL",
  action,
  onRecordingStateChange,
}: {
  template: string;
  onTemplateChange: (value: string) => void;
  link: string;
  onLinkChange: (value: string) => void;
  media: MessageMedia | null;
  onMediaChange: (media: MessageMedia | null) => void;
  /** 2nd, 3rd… attachments, sent right after the main message. */
  extraMedia: MessageMedia[];
  onExtraMediaChange: (next: MessageMedia[]) => void;
  onError: (message: string) => void;
  aiBrief: AiBrief;
  onAiBriefChange: (next: AiBrief) => void;
  aiReady: boolean;
  aiBusy: boolean;
  aiGenerateBusy: boolean;
  hasAiBrief: boolean;
  suggestion: string;
  onRewrite: () => void;
  onGenerate: () => void;
  onAcceptSuggestion: () => void;
  onDismissSuggestion: () => void;
  preview: string;
  previewTitle?: string;
  action: ReactNode;
  onRecordingStateChange?: (recording: boolean) => void;
}) {
  const templateRef = useRef<HTMLTextAreaElement | null>(null);
  const [recordingState, setRecordingState] = useState<"idle" | "recording" | "paused">("idle");
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const recordingSecondsRef = useRef(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const recordingMimeRef = useRef("audio/webm");
  const recordingPttRef = useRef(false);
  const recordingTimerRef = useRef<number | null>(null);
  const setRecording = (next: "idle" | "recording" | "paused") => {
    setRecordingState(next);
    onRecordingStateChange?.(next !== "idle");
  };
  const releaseRecordingResources = () => {
    if (recordingTimerRef.current !== null) {
      window.clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    recorderRef.current = null;
  };
  useEffect(() => () => releaseRecordingResources(), []);
  const fileToMedia = (file: File) => new Promise<MessageMedia | null>((resolve) => {
    const mimeType = file.type.toLowerCase().split(";")[0] ?? "";
    const max = mimeType.startsWith("video/") || mimeType.startsWith("audio/") || mimeType.startsWith("application/") || mimeType.startsWith("text/") ? 25 * 1024 * 1024 : 8 * 1024 * 1024;
    if (!allowedMediaMimeTypes.has(mimeType) || file.size > max) {
      onError(`"${file.name}": escolha uma imagem de até 8 MB, mídia ou documento de até 25 MB.`);
      resolve(null);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve({
      dataBase64: String(reader.result ?? ""),
      mimeType,
      fileName: file.name,
      mediaKind: mimeType.startsWith("audio/") ? "AUDIO" : mimeType.startsWith("video/") ? "VIDEO" : mimeType.startsWith("image/") ? "IMAGE" : "DOCUMENT",
      ...(mimeType.startsWith("audio/") ? { audioMode: "AUDIO" as const } : {}),
    });
    reader.onerror = () => {
      onError(mimeType.startsWith("audio/") ? "Não foi possível carregar este áudio." : `Não foi possível carregar "${file.name}".`);
      resolve(null);
    };
    reader.readAsDataURL(file);
  });
  /**
   * Several files at once (picker, drop or paste): the first becomes the main
   * attachment (sent with the text as caption) when there is none yet, the
   * others go out right after it, in order.
   */
  const addFiles = async (files: readonly File[]) => {
    const loaded = (await Promise.all(files.map(fileToMedia))).filter((item): item is MessageMedia => item !== null);
    if (loaded.length === 0) return;
    const [first, ...rest] = loaded;
    const main = media ?? first!;
    const queue = media ? loaded : rest;
    if (!media) onMediaChange(main);
    if (queue.length === 0) return;
    const room = MAX_EXTRA_ATTACHMENTS - extraMedia.length;
    if (queue.length > room) onError(`Cada envio aceita até ${MAX_EXTRA_ATTACHMENTS + 1} anexos; ${queue.length - Math.max(0, room)} ficaram de fora.`);
    if (room > 0) onExtraMediaChange([...extraMedia, ...queue.slice(0, room)]);
  };
  const readMedia = (event: ChangeEvent<HTMLInputElement> | File) => {
    const files = event instanceof File ? [event] : [...(event.target.files ?? [])];
    if (!(event instanceof File)) event.target.value = "";
    void addFiles(files);
  };
  const removeMainMedia = () => {
    // The next attachment takes the main place (and the caption).
    const [next, ...rest] = extraMedia;
    onMediaChange(next ?? null);
    onExtraMediaChange(rest);
  };
  const startRecording = async () => {
    if (typeof window === "undefined" || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      onError("Este navegador não oferece gravação de áudio.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const candidates = ["audio/ogg;codecs=opus", "audio/webm;codecs=opus", "audio/ogg", "audio/webm"];
      const mimeType = candidates.find((candidate) => MediaRecorder.isTypeSupported(candidate)) ?? "";
      if (!mimeType) {
        stream.getTracks().forEach((track) => track.stop());
        onError("O navegador não oferece um formato de áudio compatível.");
        return;
      }
      const recorder = new MediaRecorder(stream, { mimeType });
      streamRef.current = stream;
      recorderRef.current = recorder;
      recordingChunksRef.current = [];
      recordingMimeRef.current = mimeType.split(";")[0] ?? mimeType;
      recordingPttRef.current = /ogg|opus/i.test(mimeType);
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) recordingChunksRef.current.push(event.data);
      };
      recorder.onstop = () => {
        const blob = new Blob(recordingChunksRef.current, { type: recordingMimeRef.current });
        if (blob.size === 0) {
          releaseRecordingResources();
          setRecording("idle");
          onError("A gravação ficou vazia. Tente novamente.");
          return;
        }
        const reader = new FileReader();
        reader.onload = () => {
          onMediaChange({
            dataBase64: String(reader.result ?? ""),
            mimeType: recordingMimeRef.current,
            fileName: `gravacao-${new Date().toISOString().replace(/[:.]/g, "-")}.${recordingPttRef.current ? "ogg" : "webm"}`,
            mediaKind: "AUDIO",
            audioMode: recordingPttRef.current ? "PTT" : "AUDIO",
            durationSeconds: recordingSecondsRef.current,
          });
          releaseRecordingResources();
          setRecording("idle");
        };
        reader.onerror = () => {
          releaseRecordingResources();
          setRecording("idle");
          onError("Não foi possível carregar este áudio.");
        };
        reader.readAsDataURL(blob);
      };
      recorder.start(250);
      setRecording("recording");
      recordingSecondsRef.current = 0;
      setRecordingSeconds(0);
      recordingTimerRef.current = window.setInterval(() => {
        recordingSecondsRef.current += 1;
        setRecordingSeconds(recordingSecondsRef.current);
      }, 1_000);
    } catch (cause) {
      releaseRecordingResources();
      setRecording("idle");
      const errorName = cause instanceof DOMException ? cause.name : "";
      onError(
        errorName === "NotAllowedError" || errorName === "SecurityError"
          ? "Permissão do microfone foi negada."
          : errorName === "NotFoundError" || errorName === "DevicesNotFoundError"
            ? "Microfone não encontrado."
            : "Não foi possível iniciar a gravação.",
      );
    }
  };
  const pauseRecording = () => {
    const recorder = recorderRef.current;
    if (!recorder) return;
    if (recorder.state === "recording") {
      recorder.pause();
      setRecording("paused");
    } else if (recorder.state === "paused") {
      recorder.resume();
      setRecording("recording");
    }
  };
  const stopRecording = () => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") recorder.stop();
  };
  const cancelRecording = () => {
    const recorder = recorderRef.current;
    if (recorder) {
      recorder.ondataavailable = null;
      recorder.onstop = null;
      if (recorder.state !== "inactive") recorder.stop();
    }
    recordingChunksRef.current = [];
    releaseRecordingResources();
    setRecording("idle");
  };
  const formatRecordingTime = (seconds: number) => `${Math.floor(seconds / 60).toString().padStart(2, "0")}:${(seconds % 60).toString().padStart(2, "0")}`;
  const updateBrief = (key: keyof AiBrief, value: string) => onAiBriefChange({ ...aiBrief, [key]: value });
  const hasLinkWithoutPlaceholder = Boolean(
    link.trim() && !/{{\s*link\s*}}/i.test(template),
  );
  return (
    <section className="universal-editor">
      <label>
        Mensagem
        <FormattingToolbar textareaRef={templateRef} value={template} onChange={onTemplateChange} />
        <textarea
          ref={templateRef}
          lang="pt-BR"
          spellCheck={true}
          autoCorrect="on"
          autoCapitalize="sentences"
          value={template}
          onChange={(event) => onTemplateChange(event.target.value)}
          onKeyDown={(event) => {
            const marker = formatShortcut(event);
            if (!marker) return;
            event.preventDefault();
            applyFormat(event.currentTarget, template, marker, onTemplateChange);
          }}
          onPaste={(event) => {
            // Ctrl+V / Win+V with images or files copied: attach them.
            const files = [...event.clipboardData.files];
            if (files.length === 0) return;
            event.preventDefault();
            void addFiles(files);
          }}
          rows={7}
          placeholder="Escreva a mensagem. Use {{cidade}}, {{regiao}}, {{slot}}, {{grupo}} e {{link}}. Cole imagens com Ctrl+V ou Win+V."
        />
      </label>
      <div className="universal-inline-fields">
        <label>
          <LinkIcon size={14} /> Link
          <input type="url" value={link} onChange={(event) => onLinkChange(event.target.value)} placeholder="https://exemplo.com/produto" />
          <small>Este valor substitui <code>{"{{link}}"}</code> na mensagem.</small>
        </label>
        <label
          className="file-button"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            void addFiles([...(event.dataTransfer.files ?? [])]);
          }}
        >
          <ImagePlus size={14} /> Mídia
          <small>Imagens, vídeos ou arquivos (até {MAX_EXTRA_ATTACHMENTS + 1})</small>
          <input type="file" multiple accept="image/jpeg,image/png,image/webp,video/mp4,audio/*,application/pdf,application/msword,application/rtf,application/zip,application/vnd.rar,application/vnd.ms-excel,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation,text/plain,text/csv" onChange={readMedia} />
        </label>
        <button type="button" className="file-button record-audio-button" onClick={() => void startRecording()} disabled={recordingState !== "idle"}>
          <Mic size={14} /> Gravar áudio
        </button>
      </div>
      {recordingState !== "idle" && (
        <div className="audio-recorder" role="status" aria-live="polite">
          <span className="recording-dot" aria-hidden="true" />
          <strong>{recordingState === "paused" ? "Gravação pausada" : "Gravando áudio"}</strong>
          <output>{formatRecordingTime(recordingSeconds)}</output>
          <button type="button" className="control-button muted" onClick={pauseRecording}>{recordingState === "paused" ? "Continuar" : "Pausar"}</button>
          <button type="button" className="control-button primary" onClick={stopRecording}>Parar</button>
          <button type="button" className="control-button muted" onClick={cancelRecording}>Cancelar</button>
        </div>
      )}
      {AI_FEATURE_ENABLED && (
        <details className="ai-brief">
          <summary>✨ Gerar anúncio com IA · dados do produto</summary>
          <div className="ai-brief-grid">
            <input value={aiBrief.product} onChange={(event) => updateBrief("product", event.target.value)} placeholder="Assunto/produto" />
            <input value={aiBrief.price} onChange={(event) => updateBrief("price", event.target.value)} placeholder="Informações do produto" />
            <input value={aiBrief.info} onChange={(event) => updateBrief("info", event.target.value)} placeholder="Informações adicionais" />
            <select value={aiBrief.tone} onChange={(event) => updateBrief("tone", event.target.value)}>
              <option>Promoção</option><option>Direto</option><option>Profissional</option><option>Amigável</option>
            </select>
          </div>
        </details>
      )}
      <MediaPreview
        media={media}
        onRemove={removeMainMedia}
        onReRecord={media?.mimeType.startsWith("audio/") ? () => void startRecording() : undefined}
      />
      {extraMedia.length > 0 && (
        <div className="extra-media-list" aria-label="Anexos enviados em seguida">
          <small>Enviados logo depois, nesta ordem:</small>
          {extraMedia.map((item, index) => (
            <MediaPreview
              key={`${index}:${item.fileName}`}
              media={item}
              onRemove={() => onExtraMediaChange(extraMedia.filter((_, position) => position !== index))}
            />
          ))}
        </div>
      )}
      {media?.mimeType.startsWith("audio/") && (
        <fieldset className="audio-mode-choice">
          <legend>Formato do áudio</legend>
          <label><input type="radio" name="audio-mode" checked={media.audioMode !== "PTT"} onChange={() => onMediaChange({ ...media, audioMode: "AUDIO" })} /> Áudio</label>
          <label><input type="radio" name="audio-mode" checked={media.audioMode === "PTT"} onChange={() => onMediaChange({ ...media, audioMode: "PTT" })} disabled={!/ogg|opus/i.test(media.mimeType)} /> Mensagem de voz</label>
          {!/ogg|opus/i.test(media.mimeType) && <small>Mensagem de voz exige áudio Opus/OGG compatível.</small>}
        </fieldset>
      )}
      {hasLinkWithoutPlaceholder && (
        <div className="composer-warning" role="status">
          <span>O link não será inserido porque <code>{"{{link}}"}</code> não está presente na mensagem.</span>
          <button type="button" className="control-button muted" onClick={() => onTemplateChange(template.trimEnd() + "\n\n{{link}}")}>Inserir {"{{link}}"}</button>
        </div>
      )}
      <div className="universal-editor-actions">
        {action}
      </div>
      {AI_FEATURE_ENABLED && suggestion && (
        <section className="rewrite-suggestion">
          <div>
            <p className="eyebrow">SUGESTÃO REAL DA IA LOCAL</p>
            <strong>Original</strong><pre>{template}</pre>
            <strong>Sugestão</strong><pre>{suggestion}</pre>
          </div>
          <div className="rewrite-actions">
            <button className="control-button primary" onClick={onAcceptSuggestion}>Usar sugestão</button>
            <button className="control-button muted" onClick={onRewrite} disabled={!aiReady || aiBusy}>Tentar novamente</button>
            <button className="control-button muted" onClick={onDismissSuggestion}>Cancelar</button>
          </div>
        </section>
      )}
      <div className="universal-preview">
        <p className="eyebrow">{previewTitle}</p>
        <pre>{preview ? renderWhatsAppFormatting(preview) : "A mensagem aparecerá aqui."}</pre>
        <small>Placeholders permitidos: cidade, regiao, slot, grupo e link. *negrito* _itálico_ ~tachado~ aparecem formatados no WhatsApp.</small>
      </div>
    </section>
  );
}

function UniversalSendDialog({
  positions,
  initialPosition,
  onClose,
  onOpenMulti,
  onRefresh,
  onOpenQueue,
}: {
  positions: RegionalPosition[];
  initialPosition: RegionalPosition | null;
  onClose: () => void;
  onOpenMulti: () => void;
  onRefresh: () => Promise<void>;
  onOpenQueue: () => void;
}) {
  type Step = "origin" | "account" | "editor" | "destination" | "review";
  const readyPositions = positions.filter(
    (position) => position.status === "READY",
  );
  const fixedPosition = initialPosition?.status === "READY";
  const [instanceId, setInstanceId] = useState(
    fixedPosition ? initialPosition.instanceId : "",
  );
  const selectedPosition =
    readyPositions.find((position) => position.instanceId === instanceId) ??
    null;
  const [step, setStep] = useState<Step>("origin");
  const [origin, setOrigin] = useState<"create" | null>(
    initialPosition?.status === "READY" ? null : null,
  );
  const [template, setTemplate] = useState("");
  const [link, setLink] = useState("");
  const [media, setMedia] = useState<MessageMedia | null>(null);
  const [extraMedia, setExtraMedia] = useState<MessageMedia[]>([]);
  const [recordingActive, setRecordingActive] = useState(false);
  const [destination, setDestination] = useState<"contacts" | "groups" | null>(
    null,
  );
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [contactTotal, setContactTotal] = useState(0);
  const [eligibleContactTotal, setEligibleContactTotal] = useState(0);
  const [audienceContactTotal, setAudienceContactTotal] = useState(0);
  const [audienceAvailableTotal, setAudienceAvailableTotal] = useState(0);
  const [campaignAudienceRule, setCampaignAudienceRule] = useState<CampaignAudienceRule | null>(null);
  const [selectionScope, setSelectionScope] = useState<CampaignSelectionScope>("AUDIENCE");
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>([]);
  const [contactQuery, setContactQuery] = useState("");
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [selectedGroupIds, setSelectedGroupIds] = useState<string[]>([]);
  const [groupQuery, setGroupQuery] = useState("");
  const [contactManagerOpen, setContactManagerOpen] = useState(false);
  const [advancedName, setAdvancedName] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiGenerateBusy, setAiGenerateBusy] = useState(false);
  const [aiSuggestion, setAiSuggestion] = useState("");
  const [aiBrief, setAiBrief] = useState({
    product: "",
    price: "",
    info: "",
    tone: "Promoção",
  });
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const aiReady = aiStatus?.available === true && aiStatus.loaded === true;
  const hasAiBrief = Boolean(
    aiBrief.product.trim() ||
      aiBrief.price.trim() ||
      aiBrief.info.trim() ||
      link.trim(),
  );

  const selectedAccountIdentity = selectedPosition?.connectedAccountJid ?? "";
  const loadContacts = useCallback(async () => {
    if (!instanceId) return;
    const data = await api<{ total: number; eligible: number; audienceCount: number; audienceAvailable: number; audienceRule: CampaignAudienceRule; contacts: Contact[] }>(`/v1/instances/${instanceId}/contacts?take=2000&skip=0&currentOnly=true`);
    const eligibleIds = await api<{ ids: string[]; total: number }>(`/v1/instances/${instanceId}/contacts/eligible-ids?currentOnly=true&scope=AUDIENCE`);
    setContacts(data.contacts.map(normalizeContactRecord));
    setContactTotal(data.total);
    setEligibleContactTotal(data.eligible);
    setAudienceContactTotal(data.audienceCount);
    setAudienceAvailableTotal(data.audienceAvailable);
    setCampaignAudienceRule(data.audienceRule);
    setSelectionScope("AUDIENCE");
    setSelectedContactIds(eligibleIds.ids);
  }, [instanceId, selectedAccountIdentity]);
  const loadMoreSendContacts = () =>
    void api<{ total: number; eligible: number; contacts: Contact[] }>(
      `/v1/instances/${instanceId}/contacts?take=2000&skip=${contacts.length}&currentOnly=true`,
    )
      .then((data) => {
        setContacts((current) => [
          ...current,
          ...data.contacts.map(normalizeContactRecord),
        ]);
        setContactTotal(data.total);
        setEligibleContactTotal(data.eligible);
      })
      .catch((cause) =>
        setNotice(
          cause instanceof Error
            ? cause.message
            : "Não foi possível carregar mais contatos.",
        ),
      );
  const selectAllEligible = async () => {
    setBusy(true);
    setNotice("");
    try {
      const data = await api<{ ids: string[]; total: number }>(
        `/v1/instances/${instanceId}/contacts/eligible-ids?currentOnly=true&scope=${selectionScope}`,
      );
      setSelectedContactIds(data.ids);
      if (selectionScope === "ALL_ELIGIBLE") setEligibleContactTotal(data.total);
      else setAudienceAvailableTotal(data.total);
    } catch (cause) {
      setNotice(
        cause instanceof Error
          ? cause.message
          : "Não foi possível selecionar os disponíveis.",
      );
    } finally {
      setBusy(false);
    }
  };
  const selectContactScope = async (scope: CampaignSelectionScope) => {
    if (scope === selectionScope) return;
    setBusy(true);
    setNotice("");
    try {
      const result = await api<{ ids: string[]; total: number }>(
        `/v1/instances/${instanceId}/contacts/eligible-ids?currentOnly=true&scope=${scope}`,
      );
      setSelectionScope(scope);
      setSelectedContactIds(result.ids);
      if (scope === "ALL_ELIGIBLE") setEligibleContactTotal(result.total);
      else setAudienceAvailableTotal(result.total);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Não foi possível atualizar o público selecionado.");
    } finally {
      setBusy(false);
    }
  };
  const selectFilteredEligible = () =>
    setSelectedContactIds((current) => [
      ...new Set([
        ...current,
        ...visibleContacts
          .filter((contact) => contact.eligible && (selectionScope === "ALL_ELIGIBLE" || contact.audienceMatch))
          .map((contact) => contact.id),
      ]),
    ]);
  const loadGroups = useCallback(async () => {
    if (!instanceId) return;
    const data = await api<{ groups: GroupSummary[] }>(
      `/v1/instances/${instanceId}/group-publication-groups`,
    );
    setGroups(data.groups);
    setSelectedGroupIds(
      data.groups.filter((group) => group.canPost).map((group) => group.id),
    );
  }, [instanceId, selectedAccountIdentity]);
  useEffect(() => {
    setContacts([]);
    setContactTotal(0);
    setEligibleContactTotal(0);
    setAudienceContactTotal(0);
    setAudienceAvailableTotal(0);
    setCampaignAudienceRule(null);
    setSelectionScope("AUDIENCE");
    setSelectedContactIds([]);
    setGroups([]);
    setSelectedGroupIds([]);
  }, [instanceId, selectedAccountIdentity]);
  useEffect(() => {
    if (!instanceId) return;
    void Promise.all([loadContacts(), loadGroups()]).catch(
      (cause) =>
        setNotice(
          cause instanceof Error
            ? cause.message
            : "Não foi possível carregar a conta.",
        ),
    );
  }, [instanceId, selectedAccountIdentity, loadContacts, loadGroups]);
  useEffect(() => {
    if (!AI_FEATURE_ENABLED) return;
    let active = true;
    const loadAiStatus = async () => {
      try {
        const status = await api<AiStatus>("/v1/ai/status");
        if (active) setAiStatus(status);
      } catch {
        if (active) setAiStatus(null);
      }
    };
    void loadAiStatus();
    const timer = window.setInterval(() => void loadAiStatus(), 3_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const rendered = (groupName = "") =>
    renderGroupPreview(
      template,
      selectedPosition ??
        ({ city: "", regionNumber: 0, slot: "A" } as RegionalPosition),
      groupName,
      link,
    );
  const selectOrigin = (next: "create") => {
    setOrigin(next);
    setNotice("");
    if (next === "create") {
      setTemplate("Olá! Temos uma novidade para você.\n\n{{link}}");
      setStep(fixedPosition ? "editor" : "account");
      return;
    }
  };
  const chooseFixedDestination = (next: "contacts" | "groups") => {
    if (!selectedPosition) {
      setNotice("A conta deste slot não está pronta.");
      return;
    }
    setDestination(next);
    setOrigin("create");
    setTemplate("Olá! Temos uma novidade para você.\n\n{{link}}");
    setStep("editor");
    setNotice("");
  };
  const continueWithAccount = () => {
    if (!selectedPosition) {
      setNotice("Selecione uma conta READY para continuar.");
      return;
    }
    setTemplate("Olá! Temos uma novidade para você.\n\n{{link}}");
    setOrigin("create");
    setStep("editor");
    setNotice("");
  };
  const nextDestination = () => {
    if (!template.trim() && !media) {
      setNotice("Escreva uma mensagem ou anexe uma mídia antes de continuar.");
      return;
    }
    setStep("destination");
  };
  const nextReview = () => {
    if (!destination) {
      setNotice("Escolha contatos ou grupos.");
      return;
    }
    if (destination === "contacts" && selectedContactIds.length === 0) {
      setNotice("Selecione ao menos um contato disponível.");
      return;
    }
    if (destination === "groups" && selectedGroupIds.length === 0) {
      setNotice("Selecione ao menos um grupo disponível.");
      return;
    }
    setNotice("");
    setStep("review");
  };
  const rewrite = async () => {
    if (!template.trim()) return;
    setAiBusy(true);
    setNotice("");
    setAiSuggestion("");
    try {
      const result = await api<{ text: string }>("/v1/text-rewrite", {
        method: "POST",
        body: JSON.stringify({ template }),
      });
      setAiSuggestion(result.text);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "AI_NO_ALTERNATIVE") {
        setNotice("A IA local não encontrou uma formulação diferente desta vez. O texto original foi preservado.");
      } else {
        setAiStatus((current) =>
          current
            ? {
                ...current,
                available: false,
                loading: false,
                error: cause instanceof Error ? cause.message : "indisponível",
              }
            : current,
        );
        setNotice(cause instanceof Error ? cause.message : "A IA local não conseguiu melhorar o texto.");
      }
    } finally {
      setAiBusy(false);
    }
  };
  const generateAd = async () => {
    if (!hasAiBrief) {
      setNotice(
        "Preencha assunto/produto, preço, link ou informações para gerar com IA.",
      );
      return;
    }
    setAiGenerateBusy(true);
    setNotice("");
    const brief = [
      aiBrief.product && `Assunto/produto: ${aiBrief.product}`,
      aiBrief.price && `Preço: ${aiBrief.price}`,
      link && `Link: ${link}`,
      aiBrief.info && `Informações adicionais: ${aiBrief.info}`,
      `Tom: ${aiBrief.tone}`,
    ]
      .filter(Boolean)
      .join("\n");
    try {
      const result = await api<{ text: string }>("/v1/text-generate", {
        method: "POST",
        body: JSON.stringify({ brief }),
      });
      setAiSuggestion(result.text);
    } catch (cause) {
      setNotice(
        "A IA local não conseguiu criar uma sugestão segura. Tente novamente ou ajuste os dados do briefing.",
      );
    } finally {
      setAiGenerateBusy(false);
    }
  };
  const confirm = async () => {
    if (!selectedPosition || !destination) return;
    setBusy(true);
    setNotice("");
    try {
      if (destination === "contacts") {
        const contactTemplate = rendered("");
        const campaign = await api<{ id: string; eligibleContacts: number }>(
          `/v1/instances/${instanceId}/campaigns/manual`,
          {
            method: "POST",
            body: JSON.stringify({
              template: contactTemplate,
              contactIds: selectedContactIds,
              selectionScope,
              ...(advancedName.trim() ? { name: advancedName.trim() } : {}),
              ...(media ? { media } : {}),
              ...(media && extraMedia.length ? { extraMedia } : {}),
            }),
          },
        );
        await api(`/v1/campaigns/${campaign.id}/start`, { method: "POST" });
      } else if (destination === "groups") {
        const publication = await api<{ id: string }>(
          `/v1/instances/${instanceId}/group-publications`,
          {
            method: "POST",
            body: JSON.stringify({
              template,
              link: link.trim() || null,
              groupIds: selectedGroupIds,
              media,
              ...(media && extraMedia.length ? { extraMedia } : {}),
            }),
          },
        );
        await api(`/v1/group-publications/${publication.id}/publish`, {
          method: "POST",
        });
      }
      await onRefresh();
      onClose();
      onOpenQueue();
    } catch (cause) {
      setNotice(
        cause instanceof Error
          ? cause.message
          : "Não foi possível confirmar a operação.",
      );
    } finally {
      setBusy(false);
    }
  };
  const requestClose = async () => {
    if (recordingActive && !await confirmNexo("Descartar gravação em andamento?")) return;
    const hasDraft = step !== "origin" || Boolean(
      template.trim() || link.trim() || media || destination ||
        selectedContactIds.length || selectedGroupIds.length || aiSuggestion.trim() || advancedName.trim(),
    );
    if (hasDraft && !await confirmNexo("Descartar este envio?")) return;
    onClose();
  };
  const visibleContacts = contacts.filter((contact) =>
    `${contact.name ?? ""} ${contact.phone}`
      .toLocaleLowerCase("pt-BR")
      .includes(contactQuery.trim().toLocaleLowerCase("pt-BR")),
  );
  const visibleGroups = groups.filter((group) =>
    `${group.name} ${group.id}`
      .toLocaleLowerCase("pt-BR")
      .includes(groupQuery.trim().toLocaleLowerCase("pt-BR")),
  );
  const previewGroup =
    groups.find((group) => selectedGroupIds.includes(group.id)) ??
    groups.find((group) => group.canPost) ??
    null;
  const stepTitle =
    step === "origin"
      ? "Origem da mensagem"
      : step === "account"
        ? "Selecionar conta"
      : step === "editor"
        ? "Editar mensagem"
        : step === "destination"
          ? "Escolher destino"
          : step === "review"
            ? "Revisar envio"
            : "Revisar envio";
  const stepIndex = step === "origin" || step === "account" || step === "editor" ? 0 : step === "destination" ? 1 : 2;
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <section className="slot-modal new-send-dialog universal-send-dialog modal-xl" data-layout={step === "origin" || step === "account" ? "compact" : step === "editor" ? "editor" : "wide"}>
        <header>
          <div>
            <p className="eyebrow">NOVO ENVIO · FLUXO ÚNICO</p>
            <h2>{stepTitle}</h2>
            <ModalStepper steps={["Conteúdo", "Destino", "Revisão", "Envio"]} current={stepIndex} />
          </div>
          <button className="icon-action" onClick={requestClose} aria-label="Fechar">
            <X size={17} />
          </button>
        </header>
        <div className="modal-body">
          {step === "origin" && fixedPosition && selectedPosition && !origin && (
            <>
              <p className="data-note">
                <strong>{selectedPosition.code} — {selectedPosition.city}</strong>
                {selectedPosition.connectedAccountName ? ` · ${selectedPosition.connectedAccountName}` : ""}
                {selectedPosition.connectedAccountPhone ? ` · ${selectedPosition.connectedAccountPhone}` : ""}
              </p>
              <p className="data-note">Enviar para:</p>
              <div className="send-mode-grid">
                <button className="send-mode" onClick={() => chooseFixedDestination("contacts")}>
                  <Users size={22} />
                  <strong>Contatos</strong>
                  <span>Contatos privados disponíveis neste slot.</span>
                </button>
                <button className="send-mode" onClick={() => chooseFixedDestination("groups")}>
                  <MessageSquareText size={22} />
                  <strong>Grupos</strong>
                  <span>Grupos reais disponíveis nesta conta.</span>
                </button>
              </div>
            </>
          )}
          {step === "origin" && !fixedPosition && (
            <>
              <p className="data-note">
                Escolha a origem. Nenhuma mensagem será criada ou enviada nesta
                etapa.
              </p>
              <div className="send-mode-grid">
                <button
                  className="send-mode"
                  onClick={() => void selectOrigin("create")}
                >
                  <MessageSquareText size={22} />
                  <strong>Envio de uma conta</strong>
                  <span>Contatos privados ou grupos do slot selecionado.</span>
                </button>
                <button className="send-mode" onClick={onOpenMulti}>
                  <Globe2 size={22} />
                  <strong>Multi-região</strong>
                  <span>
                    Uma mensagem para contatos privados ou grupos de várias
                    contas.
                  </span>
                </button>
              </div>
            </>
          )}
          {step === "account" && (
            <section className="send-mode-next">
              <label>
                Conta WhatsApp
                <select
                  value={instanceId}
                  onChange={(event) => setInstanceId(event.target.value)}
                >
                  <option value="">Selecione uma conta conectada</option>
                  {readyPositions.map((position) => (
                    <option value={position.instanceId} key={position.instanceId}>
                      {position.code} — {position.city} · {position.phoneNumber ?? "número não identificado"}
                    </option>
                  ))}
                </select>
              </label>
              {readyPositions.length === 0 && <p className="form-error">Nenhuma conta READY está conectada.</p>}
              <button className="control-button primary full-button" onClick={continueWithAccount} disabled={!selectedPosition}>
                Continuar para o conteúdo <Send size={14} />
              </button>
            </section>
          )}
          {step === "editor" && (
            <MessageComposer
              template={template}
              onTemplateChange={(value) => { setTemplate(value); setAiSuggestion(""); }}
              link={link}
              onLinkChange={setLink}
              media={media}
              onMediaChange={setMedia}
              extraMedia={extraMedia}
              onExtraMediaChange={setExtraMedia}
              onRecordingStateChange={setRecordingActive}
              onError={setNotice}
              aiBrief={aiBrief}
              onAiBriefChange={setAiBrief}
              aiReady={aiReady}
              aiBusy={aiBusy}
              aiGenerateBusy={aiGenerateBusy}
              hasAiBrief={hasAiBrief}
              suggestion={aiSuggestion}
              onRewrite={() => void rewrite()}
              onGenerate={() => void generateAd()}
              onAcceptSuggestion={() => { setTemplate(aiSuggestion); setAiSuggestion(""); }}
              onDismissSuggestion={() => setAiSuggestion("")}
              preview={rendered(previewGroup?.name ?? "Grupo selecionado")}
              action={<button className="control-button primary" onClick={nextDestination}>Escolher destino <Send size={14} /></button>}
            />
          )}
          {step === "destination" && (
            <section className="universal-destination">
              <div className="destination-tabs">
                <button
                  className={destination === "contacts" ? "selected" : ""}
                  onClick={() => setDestination("contacts")}
                >
                  {" "}
                  <Users size={18} /> Contatos
                </button>
                <button
                  className={destination === "groups" ? "selected" : ""}
                  onClick={() => setDestination("groups")}
                >
                  <MessageSquareText size={18} /> Grupos
                </button>
              </div>
              {destination === "contacts" && (
                <>
                  <div className="promotion-contacts-head">
                    <div>
                      <p className="eyebrow">LISTA DO SLOT</p>
                      <strong>
                        {contactTotal} atuais · {audienceContactTotal} do público {campaignAudienceRule?.effectiveMarker ?? selectedPosition?.code ?? "regional"} · {audienceAvailableTotal} disponíveis
                      </strong>
                    </div>
                    <span>{selectedContactIds.length} selecionados</span>
                  </div>
                  <div className="campaign-audience-scope" role="group" aria-label="Público desta campanha">
                    <button type="button" className={selectionScope === "AUDIENCE" ? "is-active" : ""} onClick={() => void selectContactScope("AUDIENCE")} disabled={busy}>
                      Público padrão ({audienceAvailableTotal})
                    </button>
                    <button type="button" className={selectionScope === "ALL_ELIGIBLE" ? "is-active" : ""} onClick={() => void selectContactScope("ALL_ELIGIBLE")} disabled={busy}>
                      Todos elegíveis ({eligibleContactTotal})
                    </button>
                  </div>
                  <div className="promotion-contact-actions">
                    <button
                      className="control-button primary"
                      onClick={() => void selectAllEligible()}
                      disabled={busy}
                    >
                      Selecionar todos {selectionScope === "AUDIENCE" ? "do público" : "elegíveis"}
                    </button>
                    <button
                      className="control-button muted"
                      onClick={selectFilteredEligible}
                    >
                      Selecionar resultados visíveis
                    </button>
                    <button
                      className="control-button muted"
                      onClick={() => setSelectedContactIds([])}
                    >
                      Limpar seleção
                    </button>
                    <label>
                      <Search size={13} />
                      <input
                        value={contactQuery}
                        onChange={(event) =>
                          setContactQuery(event.target.value)
                        }
                        placeholder="Buscar contato"
                      />
                    </label>
                    <button
                      className="control-button muted"
                      onClick={() => setContactManagerOpen(true)}
                    >
                      Gerenciar contatos
                    </button>
                  </div>
                  <div className="promotion-contact-list">
                    {visibleContacts.map((contact) => (
                      <label
                        key={contact.id}
                        className={!contact.eligible ? "is-ineligible" : ""}
                      >
                        <input
                          type="checkbox"
                          checked={selectedContactIds.includes(contact.id)}
                          disabled={!contact.eligible || (selectionScope === "AUDIENCE" && !contact.audienceMatch)}
                          onChange={() =>
                            setSelectedContactIds((current) =>
                              current.includes(contact.id)
                                ? current.filter((id) => id !== contact.id)
                                : [...current, contact.id],
                            )
                          }
                        />
                        <ContactAvatar
                          instanceId={instanceId}
                          jid={
                            contact.externalRef ??
                            `${contact.phone.replace(/\D/g, "")}@s.whatsapp.net`
                          }
                          name={contact.name}
                          phone={contact.phone}
                        />
                        <span>
                          <strong>{contact.name}</strong>
                          <small>{contact.phone}</small>
                          <small className="contact-origin">
                            {contact.source}
                          </small>
                        </span>
                        <em>
                          {contact.eligible
                            ? contact.audienceMatch ? `Disponível · Público ${campaignAudienceRule?.effectiveMarker ?? selectedPosition?.code ?? "regional"}` : "Disponível · Fora do público"
                            : "Cadastrado · sem opt-in"}
                        </em>
                      </label>
                    ))}
                  </div>
                  {contacts.length < contactTotal && (
                    <button
                      className="control-button muted"
                      onClick={loadMoreSendContacts}
                    >
                      Carregar mais contatos
                    </button>
                  )}
                </>
              )}
              {destination === "groups" && (
                <>
                  <div className="group-selection-head">
                    <div>
                      <p className="eyebrow">GRUPOS REAIS DA CONTA</p>
                      <strong>
                        {selectedGroupIds.length} selecionado(s) ·{" "}
                        {groups.filter((group) => group.canPost).length}{" "}
                        disponível(is)
                      </strong>
                    </div>
                    <div className="group-selection-actions">
                      <button
                        className="control-button muted"
                        onClick={() =>
                          setSelectedGroupIds(
                            groups
                              .filter((group) => group.canPost)
                              .map((group) => group.id),
                          )
                        }
                      >
                        Selecionar todos disponíveis
                      </button>
                      <button
                        className="control-button muted"
                        onClick={() => setSelectedGroupIds([])}
                      >
                        Limpar
                      </button>
                    </div>
                  </div>
                  <label className="group-search">
                    <Search size={14} />
                    <input
                      value={groupQuery}
                      onChange={(event) => setGroupQuery(event.target.value)}
                      placeholder="Buscar grupo"
                    />
                  </label>
                  <div className="group-list">
                    {visibleGroups.map((group) => (
                      <label
                        className={`group-option ${!group.canPost ? "is-unavailable" : ""}`}
                        key={group.id}
                      >
                        <input
                          type="checkbox"
                          checked={selectedGroupIds.includes(group.id)}
                          disabled={!group.canPost}
                          onChange={() =>
                            setSelectedGroupIds((current) =>
                              current.includes(group.id)
                                ? current.filter((id) => id !== group.id)
                                : [...current, group.id],
                            )
                          }
                        />
                        <span>
                          <strong>{group.name}</strong>
                          <small>
                            {group.canPost
                              ? `ID ${group.id.slice(-8)}`
                              : (group.unavailableReason ?? "Indisponível")}
                          </small>
                        </span>
                      </label>
                    ))}
                  </div>
                </>
              )}
              <div className="universal-destination-actions">
                <button
                  className="control-button primary full-button"
                  onClick={nextReview}
                >
                  Avançar para revisão <ListChecks size={15} />
                </button>
              </div>
            </section>
          )}
          {step === "review" && (
            <section className="universal-review">
              <div className="review-summary">
                <p>
                  <strong>Conta</strong>
                  {selectedPosition?.code} — {selectedPosition?.city} ·{" "}
                  {selectedPosition?.phoneNumber ?? "número não identificado"}
                </p>
                <p>
                  <strong>Destino</strong>
                  {destination === "contacts"
                    ? `${selectedContactIds.length} contato(s) disponível(is)`
                    : `${selectedGroupIds.length} grupo(s) selecionado(s)`}
                </p>
                <p>
                  <strong>Mídia</strong>
                  {media ? media.fileName : "Nenhuma"}
                </p>
              </div>
              <div className="universal-preview">
                <p className="eyebrow">MENSAGEM FINAL</p>
                <pre>
                  {destination === "groups"
                    ? rendered(previewGroup?.name ?? "Grupo selecionado")
                    : rendered("")}
                </pre>
                {link && (
                  <p>
                    <strong>Link:</strong> {link}
                  </p>
                )}
              </div>
              <button
                className="advanced-toggle"
                onClick={() => setShowAdvanced((value) => !value)}
              >
                Opções avançadas {showAdvanced ? "−" : "+"}
              </button>
              {showAdvanced && (
                <label>
                  Nome interno (opcional)
                  <input
                    value={advancedName}
                    onChange={(event) => setAdvancedName(event.target.value)}
                    placeholder="Gerado automaticamente se vazio"
                  />
                </label>
              )}
              <div className="universal-review-actions">
                <button
                  className="control-button muted"
                  onClick={() => setStep("editor")}
                >
                  Voltar e editar
                </button>
                <button
                  className="control-button primary"
                  onClick={() => void confirm()}
                  disabled={busy}
                >
                  <CheckCircle2 size={15} />{" "}
                  {busy ? "Confirmando…" : "Confirmar envio"}
                </button>
              </div>
            </section>
          )}
          {notice && <p className="form-error">{notice}</p>}
          {step !== "origin" && (
            <button
              className="control-button muted"
              onClick={() => {
                if (step === "editor") {
                  if (fixedPosition) {
                    setOrigin(null);
                    setDestination(null);
                    setStep("origin");
                  } else {
                    setOrigin(null);
                    setStep("origin");
                  }
                } else if (step === "account") {
                  setOrigin(null);
                  setStep("origin");
                } else if (step === "destination") {
                  setStep("editor");
                } else {
                  setStep("destination");
                }
              }}
            >
              Voltar
            </button>
          )}
          {contactManagerOpen && (
            <div className="nested-manager">
              <div className="nested-manager-head">
                <strong>Gerenciar contatos de {selectedPosition?.code}</strong>
                <button
                  className="icon-action"
                  onClick={() => {
                    setContactManagerOpen(false);
                    void loadContacts();
                  }}
                  aria-label="Fechar gerenciador"
                >
                  <X size={16} />
                </button>
              </div>
              <ContactsPanel
                key={`${selectedPosition?.instanceId ?? ""}:${selectedPosition?.connectedAccountJid ?? ""}`}
                position={selectedPosition as RegionalPosition}
                onExecute={async (_key, operation) => {
                  await operation();
                  await loadContacts();
                }}
              />
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
function MultiRegionSendDialog({
  onClose,
  onRefresh,
  onOpenQueue,
}: {
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onOpenQueue: () => void;
}) {
  type MultiStep = "mode" | "editor" | "selection" | "review";
  type Account = {
    id: string;
    code: string | null;
    city: string | null;
    displayName?: string | null;
    regionNumber: number | null;
    slot: "A" | "B" | null;
    phoneNumber: string | null;
    status: string;
    connected: boolean;
    accountIdentityJid?: string | null;
    eligibleContactCount: number;
    foundContactCount?: number;
    approvedContactCount?: number;
    audienceContactCount?: number;
    audienceAvailableContactCount?: number;
    campaignAudienceRule?: CampaignAudienceRule;
    /** 100 = normal; 150/200/300 = this chip sends that much slower. */
    multiSendPacePercent?: number;
    multiSendHeld?: boolean;
    multiSendHoldReason?: string | null;
    multiSendHoldUntil?: string | null;
    sentContactsLast24h?: number;
    groups: Array<{
      groupId: string;
      groupName: string;
      canPost: boolean;
      unavailableReason: string | null;
      isDefault: boolean;
    }>;
  };
  const [step, setStep] = useState<MultiStep>("mode");
  const [mode, setMode] = useState<"contacts" | "groups" | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [supportsExplicitGroupSelection, setSupportsExplicitGroupSelection] = useState(false);
  const [accountsLoading, setAccountsLoading] = useState(true);
  const [syncingContactAccountIds, setSyncingContactAccountIds] = useState<string[]>([]);
  const [updatingSelectionAccountIds, setUpdatingSelectionAccountIds] = useState<string[]>([]);
  const [selectedAccounts, setSelectedAccounts] = useState<string[]>([]);
  const previousAccountScope = useRef<Record<string, string>>({});
  const [contactsByAccount, setContactsByAccount] = useState<
    Record<string, Contact[]>
  >({});
  const [contactPageMeta, setContactPageMeta] = useState<
    Record<string, { total: number; eligibleTotal: number; loaded: number; offset: number; query: string }>
  >({});
  const [selectedContacts, setSelectedContacts] = useState<
    Record<string, string[]>
  >({});
  const [selectionScopes, setSelectionScopes] = useState<Record<string, CampaignSelectionScope>>({});
  const [selectedGroups, setSelectedGroups] = useState<Record<string, string[]>>({});
  const [query, setQuery] = useState("");
  const [contactFilters, setContactFilters] = useState<Record<string, "audience" | "all" | "available" | "unavailable">>({});
  const [expandedRegions, setExpandedRegions] = useState<Record<number, boolean>>({});
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [audienceRuleEditingId, setAudienceRuleEditingId] = useState<string | null>(null);
  const [template, setTemplate] = useState(
    "Olá! Temos uma novidade para você.\n\n{{link}}",
  );
  const [link, setLink] = useState("");
  const [media, setMedia] = useState<MessageMedia | null>(null);
  const [extraMedia, setExtraMedia] = useState<MessageMedia[]>([]);
  const [recordingActive, setRecordingActive] = useState(false);
  const [intervalSeconds, setIntervalSeconds] = useState(5);
  const [contactIntervalSeconds, setContactIntervalSeconds] = useState(28);
  const [accountIntervalSeconds, setAccountIntervalSeconds] = useState(10);
  const [contactsPerRound, setContactsPerRound] = useState(12);
  // Off by default: the client prefers that people who don't want offers just block.
  const [askConsent, setAskConsent] = useState(false);
  const [roundCooldownMinutes, setRoundCooldownMinutes] = useState(30);
  const sendIntervalSeconds = mode === "contacts" ? contactIntervalSeconds : intervalSeconds;
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiGenerateBusy, setAiGenerateBusy] = useState(false);
  const [aiSuggestion, setAiSuggestion] = useState("");
  const [aiBrief, setAiBrief] = useState({
    product: "",
    price: "",
    info: "",
    tone: "Promoção",
  });
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);
  const aiReady = aiStatus?.available === true && aiStatus.loaded === true;
  const hasAiBrief = Boolean(
    aiBrief.product.trim() ||
      aiBrief.price.trim() ||
      aiBrief.info.trim() ||
      link.trim(),
  );
  const connectedAccounts = accounts.filter((account) => account.connected);
  useEffect(() => {
    const currentScope = Object.fromEntries(
      accounts.map((account) => [account.id, account.accountIdentityJid ?? ""]),
    );
    const previousScope = previousAccountScope.current;
    const changedIds = new Set(
      Object.keys(currentScope).filter(
        (id) => id in previousScope && previousScope[id] !== currentScope[id],
      ),
    );
    if (changedIds.size > 0) {
      setContactsByAccount((current) => {
        const next = { ...current };
        for (const id of changedIds) delete next[id];
        return next;
      });
      setSelectedAccounts((current) => current.filter((id) => !changedIds.has(id)));
      setSelectedGroups((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !changedIds.has(id))));
      setContactPageMeta((current) => {
        const next = { ...current };
        for (const id of changedIds) delete next[id];
        return next;
      });
      setSelectedContacts((current) => {
        const next = { ...current };
        for (const id of changedIds) delete next[id];
        return next;
      });
      setSelectionScopes((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !changedIds.has(id))));
    }
    previousAccountScope.current = currentScope;
  }, [accounts]);
  const accountsByRegion = useMemo(() => {
    const grouped = new Map<number, { city: string; accounts: Account[] }>();
    for (const account of accounts) {
      const regionNumber = account.regionNumber ?? 0;
      const current = grouped.get(regionNumber) ?? {
        city: account.city ?? "Sem região",
        accounts: [],
      };
      current.accounts.push(account);
      grouped.set(regionNumber, current);
    }
    return [...grouped.entries()]
      .map(([regionNumber, group]) => ({
        regionNumber,
        city: group.city,
        accounts: group.accounts.sort((left, right) => (left.slot ?? "Z").localeCompare(right.slot ?? "Z")),
      }))
      .sort((left, right) => left.regionNumber - right.regionNumber);
  }, [accounts]);
  const selectedCount = selectedAccounts.reduce(
    (total, id) => total + (selectedContacts[id]?.length ?? 0),
    0,
  );
  const selectedGroupCount = selectedAccounts.reduce(
    (total, id) => total + (selectedGroups[id]?.length ?? 0),
    0,
  );
  const isAccountSelectionBusy = (id: string) =>
    syncingContactAccountIds.includes(id) || updatingSelectionAccountIds.includes(id);
  const accountScopeAvailableCount = (id: string, scope: CampaignSelectionScope) => {
    const account = accounts.find((candidate) => candidate.id === id);
    return scope === "ALL_ELIGIBLE"
      ? account?.eligibleContactCount ?? 0
      : account?.audienceAvailableContactCount ?? 0;
  };
  const isAccountScopeFullySelected = (id: string, scope: CampaignSelectionScope) => {
    const available = accountScopeAvailableCount(id, scope);
    return available > 0
      && selectionScopes[id] === scope
      && (selectedContacts[id]?.length ?? 0) === available;
  };
  const loadMultiAccountContacts = async (
    id: string,
    append = false,
    queryText = query,
  ) => {
    const rows = contactsByAccount[id] ?? [];
    const currentMeta = contactPageMeta[id];
    const matchingCount = rows.filter((contact) =>
      `${contact.name} ${contact.phone} ${contact.externalRef ?? ""}`
        .toLocaleLowerCase("pt-BR")
        .includes(queryText.trim().toLocaleLowerCase("pt-BR")),
    ).length;
    const loaded = append
      ? Math.min(matchingCount, (currentMeta?.loaded ?? 0) + 100)
      : Math.min(matchingCount, 100);
    setContactPageMeta((current) => ({
      ...current,
      [id]: {
        total: current[id]?.total ?? rows.length,
        eligibleTotal: current[id]?.eligibleTotal ?? accounts.find((account) => account.id === id)?.eligibleContactCount ?? 0,
        loaded,
        offset: loaded,
        query: queryText,
      },
    }));
  };
  useEffect(() => {
    let active = true;
    setAccountsLoading(true);
    void api<{
      supportsExplicitGroupSelection?: boolean;
      accounts: Array<Omit<Account, "groups"> & {
        groups: Array<Partial<Account["groups"][number]> & Pick<Account["groups"][number], "groupId" | "groupName">>;
      }>;
    }>("/v1/multi-region/accounts")
      .then((data) => {
        if (!active) return;
        const explicitGroupSelection = data.supportsExplicitGroupSelection === true;
        const normalizedAccounts: Account[] = data.accounts.map((account) => ({
          ...account,
          groups: account.groups.map((group) => ({
            groupId: group.groupId,
            groupName: group.groupName,
            canPost: group.canPost ?? !explicitGroupSelection,
            unavailableReason: group.unavailableReason ?? null,
            isDefault: group.isDefault ?? !explicitGroupSelection,
          })),
        }));
        setSupportsExplicitGroupSelection(explicitGroupSelection);
        setAccounts(normalizedAccounts);
        setExpandedRegions((current) => {
          if (Object.keys(current).length > 0) return current;
          const firstReady = normalizedAccounts.find((account) => account.connected)?.regionNumber;
          return firstReady ? { [firstReady]: true } : {};
        });
      })
      .catch((cause) => {
        if (active) setNotice(
          cause instanceof Error
            ? cause.message
            : "Não foi possível carregar as contas.",
        );
      })
      .finally(() => {
        if (active) setAccountsLoading(false);
      });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (!AI_FEATURE_ENABLED) return;
    let active = true;
    const load = async () => {
      try {
        const status = await api<AiStatus>("/v1/ai/status");
        if (active) setAiStatus(status);
      } catch {
        if (active) setAiStatus(null);
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 3_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);
  const chooseMode = (next: "contacts" | "groups") => {
    setMode(next);
    setIntervalSeconds(next === "contacts" ? 5 : 30);
    setStep("editor");
    setNotice("");
  };
  const toggleAccount = async (id: string) => {
    const wasSelected = selectedAccounts.includes(id);
    const next = wasSelected
      ? selectedAccounts.filter((value) => value !== id)
      : [...selectedAccounts, id];
    setSelectedAccounts(next);
    if (wasSelected) {
      setSelectedContacts((current) => {
        const remaining = { ...current };
        delete remaining[id];
        return remaining;
      });
      setSelectedGroups((current) => {
        const remaining = { ...current };
        delete remaining[id];
        return remaining;
      });
      setSelectionScopes((current) => { const next = { ...current }; delete next[id]; return next; });
      return;
    }
    if (mode === "groups" && !supportsExplicitGroupSelection) {
      const account = accounts.find((candidate) => candidate.id === id);
      setSelectedGroups((current) => ({
        ...current,
        [id]: account?.groups.filter((group) => group.canPost).map((group) => group.groupId) ?? [],
      }));
      return;
    }
    if (mode !== "contacts" || !next.includes(id)) return;
    setSelectionScopes((current) => ({ ...current, [id]: "AUDIENCE" }));
    setSyncingContactAccountIds((current) => [...new Set([...current, id])]);
    try {
      const eligibleIds = await refreshMultiAccountAudience(id, query, "AUDIENCE");
      setSelectedContacts((current) => ({
        ...current,
        [id]: eligibleIds,
      }));
    } catch (cause) {
      setSelectedAccounts((current) => current.filter((value) => value !== id));
      setNotice(
        cause instanceof Error
          ? cause.message
          : "Não foi possível carregar os contatos privados.",
      );
    } finally {
      setSyncingContactAccountIds((current) => current.filter((value) => value !== id));
    }
  };
  const refreshMultiAccountAudience = async (id: string, queryText = query, selectionScope: CampaignSelectionScope = "AUDIENCE") => {
    // Use the same current-account directory projection as single send and
    // contact management. Do not rebuild another audience from provider rows.
    const pageSize = 2_000;
    let memberTotal = 0;
    let summary: { eligible: number; audienceCount: number; audienceAvailable: number; audienceRule: CampaignAudienceRule } | null = null;
    const memberships: Contact[] = [];
    for (let skip = 0; skip === 0 || skip < memberTotal; skip += pageSize) {
      const page = await api<{ total: number; eligible: number; audienceCount: number; audienceAvailable: number; audienceRule: CampaignAudienceRule; contacts: Contact[] }>(
        `/v1/instances/${id}/contacts?take=${pageSize}&skip=${skip}&currentOnly=true`,
      );
      memberTotal = page.total;
      if (skip === 0) summary = {
        eligible: page.eligible,
        audienceCount: page.audienceCount,
        audienceAvailable: page.audienceAvailable,
        audienceRule: page.audienceRule,
      };
      memberships.push(...page.contacts);
      if (page.contacts.length === 0) break;
    }
    const eligible = await api<{ ids: string[]; total: number }>(
      `/v1/instances/${id}/contacts/eligible-ids?currentOnly=true&scope=${selectionScope}`,
    );
    const normalized = memberships.map((member) => normalizeContactRecord({
      ...member,
      // Keep contact eligibility independent from the current audience scope.
      // The scope only determines selected IDs; the directory remains usable
      // when the operator switches between regional audience and all eligible.
      eligible: member.registered !== false && member.eligible,
    }));
    setContactsByAccount((current) => ({ ...current, [id]: normalized }));
    const queryNeedle = queryText.trim().toLocaleLowerCase("pt-BR");
    const matchingTotal = normalized.filter((contact) =>
      `${contact.name} ${contact.phone} ${contact.externalRef ?? ""}`
        .toLocaleLowerCase("pt-BR")
        .includes(queryNeedle),
    ).length;
    const initiallyLoaded = Math.min(100, matchingTotal);
    setContactPageMeta((current) => ({
      ...current,
      [id]: {
        total: matchingTotal,
        eligibleTotal: selectionScope === "ALL_ELIGIBLE" ? eligible.total : (summary?.audienceAvailable ?? eligible.total),
        loaded: initiallyLoaded,
        offset: initiallyLoaded,
        query: queryText,
      },
    }));
    setAccounts((current) => current.map((account) =>
      account.id === id
        ? {
            ...account,
            foundContactCount: memberTotal,
            eligibleContactCount: summary?.eligible ?? eligible.total,
            audienceContactCount: summary?.audienceCount ?? 0,
            audienceAvailableContactCount: summary?.audienceAvailable ?? 0,
            campaignAudienceRule: summary?.audienceRule ?? account.campaignAudienceRule,
          }
        : account,
    ));
    return eligible.ids;
  };
  const selectAllMultiAccounts = async () => {
    const ids = connectedAccounts.map((account) => account.id);
    setSelectedAccounts(ids);
    if (mode !== "contacts") return;
    setNotice("");
    setSyncingContactAccountIds(ids);
    try {
      const selections: Record<string, string[]> = {};
      for (const id of ids) selections[id] = await refreshMultiAccountAudience(id, query, "AUDIENCE");
      setSelectionScopes(Object.fromEntries(ids.map((id) => [id, "AUDIENCE" as const])));
      setSelectedContacts(selections);
    } catch (cause) {
      setNotice(
        cause instanceof Error
          ? cause.message
          : "Não foi possível selecionar as contas prontas.",
      );
    } finally {
      setSyncingContactAccountIds([]);
    }
  };
  const selectAllMultiEligible = async () => {
    if (selectedAccounts.length === 0) {
      setNotice("Selecione primeiro as contas prontas.");
      return;
    }
    setNotice("");
    setUpdatingSelectionAccountIds(selectedAccounts);
    try {
      const selections: Record<string, string[]> = {};
      const totals: Record<string, number> = {};
      for (const id of selectedAccounts) {
        const result = await api<{ ids: string[]; total: number }>(
          `/v1/instances/${id}/contacts/eligible-ids?currentOnly=true&scope=ALL_ELIGIBLE`,
        );
        selections[id] = result.ids;
        totals[id] = result.total;
      }
      setSelectionScopes((current) => ({ ...current, ...Object.fromEntries(selectedAccounts.map((id) => [id, "ALL_ELIGIBLE" as const])) }));
      setSelectedContacts((current) => ({ ...current, ...selections }));
      setAccounts((current) => current.map((account) => totals[account.id] === undefined
        ? account
        : { ...account, eligibleContactCount: totals[account.id] }));
    } catch (cause) {
      setNotice(
        cause instanceof Error
          ? cause.message
          : "Não foi possível selecionar todos os disponíveis.",
      );
    } finally {
      setUpdatingSelectionAccountIds((current) => current.filter((id) => !selectedAccounts.includes(id)));
    }
  };
  const selectAccountSelectionScope = async (
    id: string,
    selectionScope: CampaignSelectionScope,
  ) => {
    const account = accounts.find((candidate) => candidate.id === id);
    if (!account?.connected || syncingContactAccountIds.includes(id)) return;
    setNotice("");
    setUpdatingSelectionAccountIds((current) => [...new Set([...current, id])]);
    try {
      // Selection-only actions fetch eligible IDs, not the full contact directory.
      const result = await api<{ ids: string[]; total: number }>(
        `/v1/instances/${id}/contacts/eligible-ids?currentOnly=true&scope=${selectionScope}`,
      );
      setSelectionScopes((current) => ({ ...current, [id]: selectionScope }));
      setSelectedContacts((current) => ({ ...current, [id]: result.ids }));
      setAccounts((current) => current.map((entry) => entry.id !== id
        ? entry
        : selectionScope === "ALL_ELIGIBLE"
          ? { ...entry, eligibleContactCount: result.total }
          : { ...entry, audienceAvailableContactCount: result.total }));
    } catch (cause) {
      setNotice(cause instanceof Error
        ? cause.message
        : `Não foi possível atualizar a seleção de ${account.code}.`);
    } finally {
      setUpdatingSelectionAccountIds((current) => current.filter((value) => value !== id));
    }
  };
  const selectAllAccountEligible = async (id: string) => {
    await selectAccountSelectionScope(id, "ALL_ELIGIBLE");
  };
  const selectAllAccountAudience = async (id: string) => {
    await selectAccountSelectionScope(id, "AUDIENCE");
  };
  const releaseAccountHold = async (instanceId: string, code: string | null) => {
    if (!await confirmNexo(`Não precisa fazer nada: o chip ${code ?? ""} volta sozinho. Liberar agora só vale se você tem certeza de que o problema acabou, porque enviar com o chip ainda restrito piora a restrição. Liberar mesmo assim?`)) return;
    try {
      await api(`/v1/instances/${encodeURIComponent(instanceId)}/multi-send-release`, { method: "POST", body: "{}" });
      setAccounts((current) => current.map((account) => account.id === instanceId ? { ...account, multiSendHeld: false } : account));
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Não foi possível liberar o chip.");
    }
  };
  const saveAccountPace = async (instanceId: string, pacePercent: number) => {
    const previous = accounts.find((account) => account.id === instanceId)?.multiSendPacePercent ?? 100;
    setAccounts((current) => current.map((account) => account.id === instanceId ? { ...account, multiSendPacePercent: pacePercent } : account));
    try {
      await api(`/v1/instances/${encodeURIComponent(instanceId)}/multi-send-pace`, { method: "PUT", body: JSON.stringify({ pacePercent }) });
    } catch (cause) {
      setAccounts((current) => current.map((account) => account.id === instanceId ? { ...account, multiSendPacePercent: previous } : account));
      setNotice(cause instanceof Error ? cause.message : "Não foi possível salvar o ritmo do chip.");
    }
  };
  const toggleMultiGroup = (instanceId: string, groupId: string) => {
    setSelectedGroups((current) => {
      const selected = current[instanceId] ?? [];
      return {
        ...current,
        [instanceId]: selected.includes(groupId)
          ? selected.filter((id) => id !== groupId)
          : [...selected, groupId],
      };
    });
  };
  const selectAllAccountGroups = (instanceId: string) => {
    const eligibleIds = (accounts.find((account) => account.id === instanceId)?.groups ?? [])
      .filter((group) => group.canPost)
      .map((group) => group.groupId);
    setSelectedGroups((current) => ({ ...current, [instanceId]: eligibleIds }));
  };
  const selectAllMultiGroups = () => {
    const selections = Object.fromEntries(selectedAccounts.map((id) => [
      id,
      (accounts.find((account) => account.id === id)?.groups ?? [])
        .filter((group) => group.canPost)
        .map((group) => group.groupId),
    ]));
    setSelectedGroups((current) => ({ ...current, ...selections }));
  };
  const clearAccountGroups = (instanceId: string) =>
    setSelectedGroups((current) => ({ ...current, [instanceId]: [] }));
  const clearAccountSelection = (id: string) =>
    setSelectedContacts((current) => ({ ...current, [id]: [] }));
  const clearAllMultiSelections = async () => {
    const hasSelection = mode === "contacts" ? selectedCount > 0 : selectedGroupCount > 0;
    if (!hasSelection) return;
    const subject = mode === "contacts" ? "contatos" : "grupos";
    const confirmed = await confirmNexo(
      `Limpar todas as seleções? Isso removerá todos os ${subject} selecionados das contas deste envio.`,
    );
    if (!confirmed) return;
    if (mode === "contacts") {
      setSelectedContacts((current) => Object.fromEntries(Object.keys(current).map((id) => [id, []])));
    } else {
      setSelectedGroups((current) => Object.fromEntries(Object.keys(current).map((id) => [id, []])));
    }
  };
  const goSelection = () => {
    if (!template.trim() && !media) {
      setNotice("Escreva uma mensagem ou anexe uma mídia antes de continuar.");
      return;
    }
    setStep("selection");
  };
  const rewrite = async () => {
    if (!template.trim()) return;
    setAiBusy(true);
    setNotice("");
    try {
      const result = await api<{ text: string }>("/v1/text-rewrite", {
        method: "POST",
        body: JSON.stringify({ template }),
      });
      setAiSuggestion(result.text);
    } catch (cause) {
      setNotice(
        cause instanceof ApiError && cause.code === "AI_NO_ALTERNATIVE"
          ? "A IA local não encontrou uma formulação diferente desta vez. O texto original foi preservado."
          : cause instanceof Error
            ? cause.message
            : "A IA local não conseguiu melhorar o texto.",
      );
    } finally {
      setAiBusy(false);
    }
  };
  const generateAd = async () => {
    if (!hasAiBrief) {
      setNotice(
        "Preencha assunto/produto, preço, link ou informações para gerar com IA.",
      );
      return;
    }
    setAiGenerateBusy(true);
    setNotice("");
    const brief = [
      aiBrief.product && `Assunto/produto: ${aiBrief.product}`,
      aiBrief.price && `Preço: ${aiBrief.price}`,
      link && `Link: ${link}`,
      aiBrief.info && `Informações adicionais: ${aiBrief.info}`,
      `Tom: ${aiBrief.tone}`,
    ]
      .filter(Boolean)
      .join("\n");
    try {
      const result = await api<{ text: string }>("/v1/text-generate", {
        method: "POST",
        body: JSON.stringify({ brief }),
      });
      setAiSuggestion(result.text);
    } catch (cause) {
      setNotice(
        "A IA local não conseguiu criar uma sugestão segura. Tente novamente ou ajuste os dados do briefing.",
      );
    } finally {
      setAiGenerateBusy(false);
    }
  };
  const goReview = async () => {
    if (selectedAccounts.length === 0) {
      setNotice("Selecione ao menos uma conta conectada.");
      return;
    }
    if (mode === "contacts" && selectedCount === 0) {
      setNotice("Selecione ao menos um contato disponível.");
      return;
    }
    if (mode === "groups" && selectedGroupCount === 0) {
      setNotice("Selecione ao menos um grupo disponível para publicar.");
      return;
    }
    if (mode === "groups" && selectedAccounts.some((id) => (selectedGroups[id]?.length ?? 0) === 0)) {
      setNotice("Selecione ao menos um grupo publicável em cada conta escolhida.");
      return;
    }
    setNotice("");
    setStep("review");
  };
  const confirm = async () => {
    if (!mode) return;
    setBusy(true);
    setNotice("");
    try {
      const draft = await api<{
        id: string;
        contacts?: number;
        groups?: number;
      }>("/v1/multi-region/campaigns", {
        method: "POST",
        body: JSON.stringify({
          template,
          link: link.trim() || null,
          instanceIds: selectedAccounts,
          mode,
          expectedTargetCount: mode === "contacts" ? selectedCount : undefined,
          intervalMs: sendIntervalSeconds * 1_000,
          accountIntervalMs: accountIntervalSeconds * 1_000,
          ...(mode === "contacts"
            ? {
                contactsPerRound: contactsPerRound,
                roundCooldownMs: roundCooldownMinutes * 60_000,
                ...(askConsent ? { askConsent: true } : {}),
              }
              : {}),
          ...(mode === "groups"
            ? {
                expectedGroupCount: selectedGroupCount,
                groupSelections: selectedAccounts.map((instanceId) => ({
                  instanceId,
                  accountIdentityJid: accounts.find((account) => account.id === instanceId)?.accountIdentityJid ?? "",
                  groupIds: selectedGroups[instanceId] ?? [],
                })),
              }
            : {}),
          ...(mode === "contacts"
            ? {
                contactSelections: selectedAccounts
                  .map((instanceId) => ({
                    instanceId,
                    contactIds: selectedContacts[instanceId] ?? [],
                    selectionScope: selectionScopes[instanceId] ?? "AUDIENCE",
                  }))
                  .filter((selection) => selection.contactIds.length > 0),
              }
            : {}),
          media,
          ...(media && extraMedia.length ? { extraMedia } : {}),
        }),
      });
      if (mode === "contacts" && (draft.contacts ?? 0) > selectedCount) {
        throw new Error(
          `Snapshot inconsistente: selecionados ${selectedCount}, criados ${draft.contacts ?? 0}.`,
        );
      }
      await api(`/v1/multi-region/campaigns/${draft.id}/publish`, { method: "POST", body: "{}" });
      await onRefresh();
      onClose();
      onOpenQueue();
    } catch (cause) {
      setNotice(
        cause instanceof Error
          ? cause.message
          : "Não foi possível enfileirar o multi-envio.",
      );
    } finally {
      setBusy(false);
    }
  };
  const requestClose = async () => {
    if (recordingActive && !await confirmNexo("Descartar gravação em andamento?")) return;
    const hasDraft = step !== "mode" || Boolean(
      mode || link.trim() || media || selectedAccounts.length ||
        Object.values(selectedContacts).some((items) => items.length > 0) ||
        Object.values(selectedGroups).some((items) => items.length > 0) ||
        aiSuggestion.trim(),
    );
    if (hasDraft && !await confirmNexo("Descartar este multi-envio?")) return;
    onClose();
  };
  const selectedAccountDetails = connectedAccounts.filter((account) =>
    selectedAccounts.includes(account.id),
  );
  const estimatedSeconds = mode === "contacts"
    ? Math.max(0, ...selectedAccountDetails.map((account) => {
        // The busiest chip sets the end; 8 chips send at a time, so the others start later.
        const destinations = selectedContacts[account.id]?.length ?? 0;
        // Same as the server: a long list sends up to 15 per round to end around 3h.
        const roundSize = contactsPerRound >= 12 && contactsPerRound < 15 && roundCooldownMinutes > 0
          ? Math.min(15, Math.max(contactsPerRound, Math.ceil(destinations / (Math.floor(150 / roundCooldownMinutes) + 1))))
          : contactsPerRound;
        const pauses = Math.max(0, Math.ceil(destinations / roundSize) - 1);
        return destinations * sendIntervalSeconds + pauses * roundCooldownMinutes * 60;
      })) + Math.ceil(selectedAccountDetails.length / 8) * contactsPerRound * sendIntervalSeconds
    : Math.max(
        0,
        ...selectedAccountDetails.map((account) =>
          Math.max(0, (selectedGroups[account.id]?.length ?? 0) - 1) * intervalSeconds,
        ),
      );
  const matchingContacts = (accountId: string) =>
    (contactsByAccount[accountId] ?? []).filter((contact) =>
      `${contact.name} ${contact.phone} ${contact.externalRef ?? ""}`
        .toLocaleLowerCase("pt-BR")
        .includes(query.trim().toLocaleLowerCase("pt-BR")),
    ).filter((contact) => {
      const filter = contactFilters[accountId] ?? "all";
      return filter === "all"
        || (filter === "audience" ? Boolean(contact.audienceMatch) : filter === "available" ? contact.eligible && Boolean(contact.audienceMatch) : !contact.eligible);
    });
  const visibleContacts = (accountId: string) =>
    matchingContacts(accountId).slice(0, contactPageMeta[accountId]?.loaded ?? 100);
  const contactAvailabilityLabel = (contact: Contact) => {
    if (contact.eligible) return "Disponível";
    if (contact.campaignStatus === "EXCLUDED") return "Excluído";
    if (contact.consentStatus === "OPTED_OUT") return "Opt-out";
    if (!contact.phone) return "Número não resolvido";
    if (contact.sourceAccountJid) return "Não disponível pelas regras atuais";
    return "Conta anterior ou não vinculada";
  };
  const title =
    step === "mode"
      ? "Multi-envio"
      : step === "editor"
        ? "Mensagem do multi-envio"
        : step === "selection"
          ? "Selecionar contas e destinos"
          : step === "review"
            ? "Revisar campanha"
            : "Revisar campanha";
  const stepIndex = step === "mode" || step === "editor" ? 0 : step === "selection" ? 1 : 2;
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <section className="slot-modal new-send-dialog universal-send-dialog modal-xl" data-layout={step === "mode" ? "compact" : step === "editor" ? "editor" : "wide"}>
        <header>
          <div>
            <p className="eyebrow">NOVO ENVIO · MULTI-ENVIO</p>
            <h2>{title}</h2>
            <ModalStepper steps={["Conteúdo", "Contas", "Destinos", "Revisão", "Envio"]} current={stepIndex} />
          </div>
          <div className="modal-header-actions">
            {step !== "mode" && <button type="button" className="control-button muted" onClick={() => setStep(step === "review" ? "selection" : step === "selection" ? "editor" : "mode")}>← Voltar</button>}
            <button className="icon-action" onClick={requestClose} aria-label="Fechar">
              <X size={17} />
            </button>
          </div>
        </header>
        <div className="modal-body">
          {step === "mode" && (
            <>
              <p className="data-note">
                A mensagem é criada uma vez e distribuída somente após a
                revisão.
              </p>
              <div className="send-mode-grid">
                <button
                  className="send-mode"
                  onClick={() => chooseMode("contacts")}
                >
                  <Users size={22} />
                  <strong>Enviar para contatos privados</strong>
                  <span>
                    Contatos disponíveis de cada conta, em lotes controlados de 5.
                  </span>
                </button>
                <button
                  className="send-mode"
                  onClick={() => chooseMode("groups")}
                >
                  <MessageSquareText size={22} />
                  <strong>Publicar em grupos</strong>
                  <span>
                    {supportsExplicitGroupSelection
                      ? "Escolha grupos reais disponíveis na sessão atual de cada slot."
                      : "Usa os grupos padrão configurados para cada conta conectada."}
                  </span>
                </button>
              </div>
            </>
          )}
          {step === "editor" && (
            <MessageComposer
              template={template}
              onTemplateChange={(value) => { setTemplate(value); setAiSuggestion(""); }}
              link={link}
              onLinkChange={setLink}
              media={media}
              onMediaChange={setMedia}
              extraMedia={extraMedia}
              onExtraMediaChange={setExtraMedia}
              onRecordingStateChange={setRecordingActive}
              onError={setNotice}
              aiBrief={aiBrief}
              onAiBriefChange={setAiBrief}
              aiReady={aiReady}
              aiBusy={aiBusy}
              aiGenerateBusy={aiGenerateBusy}
              hasAiBrief={hasAiBrief}
              suggestion={aiSuggestion}
              onRewrite={() => void rewrite()}
              onGenerate={() => void generateAd()}
              onAcceptSuggestion={() => { setTemplate(aiSuggestion); setAiSuggestion(""); }}
              onDismissSuggestion={() => setAiSuggestion("")}
              preview={template.replace(/{{\s*link\s*}}/gi, link.trim())}
              previewTitle="PREVIEW"
              action={<button className="control-button primary" onClick={goSelection}>Escolher contas <ListChecks size={15} /></button>}
            />
          )}
          {step === "selection" && (
            <section className="multi-region-selection">
              <div className="group-selection-head">
                <div>
                  <p className="eyebrow">
                    {mode === "contacts"
                      ? "CONTATOS DISPONÍVEIS NESTA CONTA"
                      : supportsExplicitGroupSelection
                        ? "GRUPOS DISPONÍVEIS NAS CONTAS"
                        : "GRUPOS PADRÃO CONFIGURADOS"}
                  </p>
                  <strong>
                    {selectedAccounts.length} conta(s) ·{" "}
                      {mode === "contacts"
                        ? `${selectedCount} contato(s) selecionado(s) · público padrão aplicado por slot`
                      : `${selectedGroupCount} grupo(s) selecionado(s)`}
                  </strong>
                </div>
                <label className="group-search">
                  <Search size={14} />
                  <input
                    value={query}
                    onChange={(event) => {
                      const value = event.target.value;
                      setQuery(value);
                      if (mode !== "contacts") return;
                      setContactPageMeta((current) => Object.fromEntries(
                        Object.entries(current).map(([id, meta]) => {
                          const needle = value.trim().toLocaleLowerCase("pt-BR");
                          const total = (contactsByAccount[id] ?? []).filter((contact) =>
                            `${contact.name} ${contact.phone} ${contact.externalRef ?? ""}`
                              .toLocaleLowerCase("pt-BR")
                              .includes(needle),
                          ).length;
                          const loaded = Math.min(100, total);
                          return [id, { ...meta, total, loaded, offset: loaded, query: value }];
                        }),
                      ));
                    }}
                    placeholder={mode === "contacts" ? "Buscar contato" : "Buscar grupo"}
                  />
                </label>
              </div>
              {mode === "contacts" && (
                <div className="promotion-contact-actions">
                  <button
                    className="control-button primary"
                    onClick={() => void selectAllMultiAccounts()}
                    disabled={accountsLoading || syncingContactAccountIds.length > 0 || updatingSelectionAccountIds.length > 0}
                  >
                    Selecionar todas as contas prontas
                  </button>
                  <button
                    className="control-button muted"
                    onClick={() => void selectAllMultiEligible()}
                    disabled={selectedAccounts.length === 0 || accountsLoading || syncingContactAccountIds.length > 0 || updatingSelectionAccountIds.length > 0}
                  >
                    Selecionar todos os elegíveis (global)
                  </button>
                  <button
                    className="control-button muted"
                    onClick={() => void clearAllMultiSelections()}
                    disabled={selectedCount === 0}
                  >
                    Limpar todas as seleções (global)
                  </button>
                </div>
              )}
              {mode === "groups" && (
                <div className="promotion-contact-actions">
                  <button
                    type="button"
                    className="control-button muted"
                    onClick={selectAllMultiGroups}
                    disabled={selectedAccounts.length === 0 || !selectedAccounts.some((id) =>
                      (accounts.find((account) => account.id === id)?.groups ?? []).some((group) => group.canPost && !(selectedGroups[id] ?? []).includes(group.groupId)))}
                  >
                    Selecionar grupos publicáveis (global)
                  </button>
                  <button
                    type="button"
                    className="control-button muted"
                    onClick={() => void clearAllMultiSelections()}
                    disabled={selectedGroupCount === 0}
                  >
                    Limpar todas as seleções (global)
                  </button>
                </div>
              )}
              <div className="multi-region-account-list">
                {accountsLoading ? (
                  <p className="empty-panel" role="status">Sincronizando contatos e grupos das contas WhatsApp prontas…</p>
                ) : accounts.length === 0 ? (
                  <p className="empty-panel">Nenhuma conta WhatsApp pronta para sincronizar.</p>
                ) : accountsByRegion.map((region) => {
                  const isExpanded = expandedRegions[region.regionNumber] === true;
                  const readyCount = region.accounts.filter((account) => account.connected).length;
                  return (
                    <section className="multi-region-accordion" key={region.regionNumber}>
                      <button
                        type="button"
                        className="multi-region-accordion-head"
                        onClick={() => setExpandedRegions((current) => ({ ...current, [region.regionNumber]: !isExpanded }))}
                      >
                        <span><strong>{region.accounts.length === 1 && region.accounts[0]?.displayName
                          ? `${region.accounts[0].code ?? ""} — ${region.accounts[0].displayName}`
                          : `${String(region.regionNumber).padStart(2, "0")} — ${region.city}`}</strong><small>{readyCount} pronta{readyCount === 1 ? "" : "s"}</small></span>
                        <span aria-hidden="true">{isExpanded ? "−" : "+"}</span>
                      </button>
                      {isExpanded && region.accounts.map((account) => (
                        <article
                          key={account.id}
                          className={`multi-account-card ${selectedAccounts.includes(account.id) ? "selected" : ""} ${account.connected ? "" : "unavailable"}`}
                        >
                          <label>
                            <input
                              type="checkbox"
                              disabled={!account.connected || isAccountSelectionBusy(account.id)}
                              checked={selectedAccounts.includes(account.id)}
                              onChange={() => void toggleAccount(account.id)}
                            />
                            <span>
                              <strong>{account.code} — {account.displayName || account.city}</strong>
                              <small>{account.connected
                                  ? mode === "contacts"
                                  ? syncingContactAccountIds.includes(account.id)
                                  ? "Sincronizando contatos e grupos..."
                                    : updatingSelectionAccountIds.includes(account.id)
                                      ? "Atualizando seleção..."
                                    : `${account.foundContactCount ?? 0} atuais · ${account.audienceContactCount ?? 0} público ${account.campaignAudienceRule?.effectiveMarker ?? account.code ?? "regional"} · ${account.audienceAvailableContactCount ?? 0} disponíveis`
                                  : supportsExplicitGroupSelection
                                    ? `${account.groups.length} grupos disponíveis · ${account.groups.filter((group) => group.canPost).length} publicáveis`
                                    : `${account.groups.length} grupos padrão`
                                : "Não configurado"}</small>
                            </span>
                          </label>
                          {selectedAccounts.includes(account.id) && (
                            <div className="multi-account-summary">
                              <div><strong>{mode === "contacts" ? "Público da conta" : "Grupos da conta"}</strong><span>{mode === "contacts" ? `${account.foundContactCount ?? 0} atuais · ${account.audienceContactCount ?? 0} do público · ${selectionScopes[account.id] === "ALL_ELIGIBLE" ? account.eligibleContactCount : account.audienceAvailableContactCount ?? 0} disponíveis · ${selectedContacts[account.id]?.length ?? 0} selecionados` : `${selectedGroups[account.id]?.length ?? 0} grupos selecionados`}</span></div>
                              <button type="button" className="control-button muted" aria-label={`${editingAccountId === account.id ? "Fechar" : "Alterar"} ${mode === "contacts" ? "contatos" : "grupos"} de ${account.code}`} onClick={() => setEditingAccountId((current) => current === account.id ? null : account.id)}>{editingAccountId === account.id ? "Fechar seleção" : mode === "contacts" ? "Alterar contatos" : "Alterar grupos"}</button>
                              {mode === "contacts" && <button type="button" className="control-button muted" title={`Selecionar todos os contatos elegíveis da conta ${account.code}`} onClick={() => void selectAllAccountEligible(account.id)} disabled={isAccountSelectionBusy(account.id) || accountScopeAvailableCount(account.id, "ALL_ELIGIBLE") === 0 || isAccountScopeFullySelected(account.id, "ALL_ELIGIBLE")}>{updatingSelectionAccountIds.includes(account.id) ? "Selecionando…" : "Selecionar elegíveis"}</button>}
                              {mode === "groups" && <button type="button" className="control-button muted" aria-label={`Selecionar grupos publicáveis de ${account.code}`} onClick={() => selectAllAccountGroups(account.id)} disabled={!account.groups.some((group) => group.canPost && !(selectedGroups[account.id] ?? []).includes(group.groupId))}>Selecionar publicáveis</button>}
                              <button type="button" className="control-button muted" aria-label={`Limpar seleção de ${account.code}`} onClick={() => mode === "contacts" ? clearAccountSelection(account.id) : clearAccountGroups(account.id)} disabled={mode === "contacts" ? isAccountSelectionBusy(account.id) || (selectedContacts[account.id]?.length ?? 0) === 0 : (selectedGroups[account.id]?.length ?? 0) === 0}>Limpar {account.code}</button>
                              {mode === "contacts" && <button type="button" className="control-button muted" onClick={() => setAudienceRuleEditingId((current) => current === account.id ? null : account.id)}>{audienceRuleEditingId === account.id ? "Fechar regra" : "Configurar regra"}</button>}
                              {mode === "contacts" && (
                                <label className="multi-account-pace" title="Só este chip: intervalo entre contatos e pausa entre rodadas mais longos, com variação. Fica salvo no chip.">
                                  Ritmo deste chip
                                  <select
                                    value={account.multiSendPacePercent ?? 100}
                                    aria-label={`Ritmo do multi envios do chip ${account.code}`}
                                    onChange={(event) => void saveAccountPace(account.id, Number(event.target.value))}
                                  >
                                    <option value={100}>Normal</option>
                                    <option value={150}>Mais devagar (+50%)</option>
                                    <option value={200}>Bem devagar (2x)</option>
                                    <option value={300}>Muito devagar (3x)</option>
                                  </select>
                                </label>
                              )}
                              {mode === "contacts" && account.multiSendHeld && (
                                <span className="multi-account-hold" role="status">
                                  <AlertTriangle size={13} />
                                  Descansando: {MULTI_HOLD_REASONS[account.multiSendHoldReason ?? ""] ?? "restrição do WhatsApp"}{account.multiSendHoldUntil ? `. Volta sozinho em ${new Date(account.multiSendHoldUntil).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}` : ""}
                                  <button type="button" className="control-button muted" onClick={() => void releaseAccountHold(account.id, account.code)}>Liberar agora</button>
                                </span>
                              )}
                            </div>
                          )}
                          {audienceRuleEditingId === account.id && mode === "contacts" && (
                            <CampaignAudienceRuleEditor
                              instanceId={account.id}
                              code={account.code}
                              rule={account.campaignAudienceRule ?? null}
                              onSaved={async (nextRule) => {
                                setAccounts((current) => current.map((entry) => entry.id === account.id ? { ...entry, campaignAudienceRule: nextRule } : entry));
                                if (selectionScopes[account.id] === "ALL_ELIGIBLE") await selectAllAccountEligible(account.id);
                                else await selectAllAccountAudience(account.id);
                              }}
                            />
                          )}
                          {selectedAccounts.includes(account.id) && editingAccountId === account.id && mode === "contacts" && (
                            <div className="multi-contact-options">
                              {(() => {
                                if (syncingContactAccountIds.includes(account.id)) {
                                  return <p className="empty-panel" role="status">Sincronizando contatos da conta atual…</p>;
                                }
                                const accountSelectedCount = selectedContacts[account.id]?.length ?? 0;
                                const accountMeta = contactPageMeta[account.id];
                                const accountEligibleCount = account.eligibleContactCount;
                                return (
                                  <>
                              <div className="multi-contact-toolbar">
                                <strong>{account.foundContactCount ?? 0} atuais · {account.audienceContactCount ?? 0} do público · {accountSelectedCount} selecionados</strong>
                                <div className="campaign-audience-scope" role="group" aria-label={`Público desta campanha ${account.code}`}>
                                  <button type="button" className={(selectionScopes[account.id] ?? "AUDIENCE") === "AUDIENCE" ? "is-active" : ""} onClick={() => void selectAllAccountAudience(account.id)} disabled={isAccountSelectionBusy(account.id) || accountScopeAvailableCount(account.id, "AUDIENCE") === 0 || isAccountScopeFullySelected(account.id, "AUDIENCE")}>{updatingSelectionAccountIds.includes(account.id) ? "Atualizando…" : `Público (${account.audienceAvailableContactCount ?? 0})`}</button>
                                  <button type="button" className={selectionScopes[account.id] === "ALL_ELIGIBLE" ? "is-active" : ""} onClick={() => void selectAllAccountEligible(account.id)} disabled={isAccountSelectionBusy(account.id) || accountScopeAvailableCount(account.id, "ALL_ELIGIBLE") === 0 || isAccountScopeFullySelected(account.id, "ALL_ELIGIBLE")}>{updatingSelectionAccountIds.includes(account.id) ? "Atualizando…" : `Todos elegíveis (${account.eligibleContactCount ?? 0})`}</button>
                                </div>
                                <span className="multi-contact-count">
                                  {accountMeta
                                    ? `Mostrando ${Math.min(accountMeta.loaded, matchingContacts(account.id).length)} de ${matchingContacts(account.id).length} contatos`
                                    : `${account.foundContactCount ?? 0} contatos atuais`}
                                </span>
                                <div className="multi-contact-filters" role="group" aria-label={`Filtro de contatos ${account.code}`}>
                                  {(["audience", "all", "available", "unavailable"] as const).map((filter) => (
                                    <button
                                      type="button"
                                      key={filter}
                                      className={(contactFilters[account.id] ?? "all") === filter ? "is-active" : ""}
                                      onClick={() => setContactFilters((current) => ({ ...current, [account.id]: filter }))}
                                    >
                                      {filter === "audience" ? "Público" : filter === "all" ? "Todos" : filter === "available" ? "Disponíveis" : "Não disponíveis"}
                                    </button>
                                  ))}
                                </div>
                                      <button
                                        type="button"
                                        className="control-button muted"
                                        onClick={() => clearAccountSelection(account.id)}
                                        disabled={isAccountSelectionBusy(account.id) || accountSelectedCount === 0}
                                      >
                                        Limpar {account.code}
                                      </button>
                                    </div>
                              {visibleContacts(account.id).map((contact) => (
                                <label key={contact.id}>
                                  <input
                                    type="checkbox"
                                    disabled={!contact.eligible || (selectionScopes[account.id] !== "ALL_ELIGIBLE" && !contact.audienceMatch)}
                                    checked={(selectedContacts[account.id] ?? []).includes(contact.id)}
                                    onChange={() => setSelectedContacts((current) => ({
                                      ...current,
                                      [account.id]: (current[account.id] ?? []).includes(contact.id)
                                        ? (current[account.id] ?? []).filter((id) => id !== contact.id)
                                        : [...(current[account.id] ?? []), contact.id],
                                    }))}
                                  />
                                  <span className="multi-contact-row-copy">
                                    <strong>{contact.name || contact.phone || "Contato sem nome"}</strong>
                                    <small>{contact.phone || contact.externalRef || "Número não resolvido"}</small>
                                    <em className={contact.eligible ? "is-available" : "is-unavailable"}>{contact.eligible
                                      ? contact.audienceMatch ? `Disponível · Público ${account.campaignAudienceRule?.effectiveMarker ?? account.code ?? "regional"}` : `Disponível · Fora do público ${account.campaignAudienceRule?.effectiveMarker ?? account.code ?? "regional"}`
                                      : contactAvailabilityLabel(contact)}</em>
                                  </span>
                                </label>
                              ))}
                              {accountMeta && accountMeta.offset < accountMeta.total && (
                                <button
                                  type="button"
                                  className="control-button muted full-button"
                                  onClick={() => void loadMultiAccountContacts(account.id, true, query)}
                                >
                                  Carregar mais contatos
                                </button>
                              )}
                              {accountMeta?.loaded === 0 && (
                                <p className="empty-panel">
                                  {query.trim()
                                    ? "Nenhum contato corresponde à busca."
                                    : "Nenhum contato disponível nesta conta."}
                                </p>
                              )}
                                  </>
                                );
                              })()}
                            </div>
                          )}
                          {selectedAccounts.includes(account.id) && editingAccountId === account.id && mode === "groups" && (
                            <div className="multi-contact-options">
                              {!supportsExplicitGroupSelection ? (
                                <p className="empty-panel" role="status">
                                  {account.groups.length} grupos padrão desta conta serão usados pelo servidor atual.
                                </p>
                              ) : (
                                <>
                              <div className="multi-contact-toolbar">
                                <strong>{selectedGroups[account.id]?.length ?? 0} selecionados</strong>
                                <span className="multi-contact-count">
                                  {account.groups.filter((group) => group.canPost).length} publicáveis de {account.groups.length}
                                </span>
                                <button
                                  type="button"
                                  className="control-button muted"
                                  onClick={() => selectAllAccountGroups(account.id)}
                                  disabled={!account.groups.some((group) => group.canPost && !(selectedGroups[account.id] ?? []).includes(group.groupId))}
                                >
                                  Selecionar publicáveis
                                </button>
                                <button
                                  type="button"
                                  className="control-button muted"
                                  onClick={() => clearAccountGroups(account.id)}
                                  disabled={(selectedGroups[account.id]?.length ?? 0) === 0}
                                >
                                  Limpar {account.code}
                                </button>
                              </div>
                              {account.groups.filter((group) =>
                                `${group.groupName} ${group.groupId}`.toLocaleLowerCase("pt-BR").includes(query.trim().toLocaleLowerCase("pt-BR")),
                              ).map((group) => (
                                <label key={`${account.id}:${account.accountIdentityJid}:${group.groupId}`}>
                                  <input
                                    type="checkbox"
                                    disabled={!group.canPost}
                                    checked={(selectedGroups[account.id] ?? []).includes(group.groupId)}
                                    onChange={() => toggleMultiGroup(account.id, group.groupId)}
                                  />
                                  <span>{group.groupName}{group.isDefault ? " · Padrão" : ""}{group.canPost ? "" : ` · ${group.unavailableReason ?? "Indisponível para publicação"}`}</span>
                                </label>
                              ))}
                              {account.groups.length === 0 && (
                                <p className="empty-panel">Nenhum grupo foi disponibilizado pela sessão atual.</p>
                              )}
                                </>
                              )}
                            </div>
                          )}
                        </article>
                      ))}
                    </section>
                  );
                })}
              </div>
              <label className="interval-field">
                Intervalo entre contatos (segundos)
                <input
                  type="number"
                  min={5}
                  max={300}
                  step={1}
                  value={sendIntervalSeconds}
                  onChange={(event) =>
                    (mode === "contacts" ? setContactIntervalSeconds : setIntervalSeconds)(Number(event.target.value))
                  }
                />
                <small>Tempo de espera entre contatos da mesma conta.</small>
              </label>
              {mode === "contacts" && (
                <label className="interval-field">
                  Intervalo entre contas/regiões (segundos)
                  <input
                    type="number"
                    min={5}
                    max={300}
                    step={1}
                    value={accountIntervalSeconds}
                    onChange={(event) =>
                      setAccountIntervalSeconds(Number(event.target.value))
                    }
                  />
                  <small>Espera aplicada antes de iniciar o próximo slot.</small>
                </label>
              )}
              {mode === "contacts" && (
                <>
                  <label className="interval-field">
                    Máximo por chip antes da espera (A e B)
                    <input
                      type="number"
                      min={1}
                      max={15}
                      step={1}
                      value={contactsPerRound}
                      onChange={(event) => setContactsPerRound(Math.min(15, Math.max(1, Number(event.target.value))))}
                    />
                    <small>Cada rodada envia até {contactsPerRound} para o A e até {contactsPerRound} para o B de cada região selecionada.{contactsPerRound >= 12 && contactsPerRound < 15 ? " Chip com lista grande envia até 15 por rodada, para a campanha não passar muito de 3h." : ""}</small>
                  </label>
                  <label className="interval-field">
                    Espera de cada chip depois dos envios (minutos)
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      step={1}
                      value={roundCooldownMinutes}
                      onChange={(event) => setRoundCooldownMinutes(Math.min(1440, Math.max(1, Number(event.target.value))))}
                    />
                    <small>Depois de passar por todas as regiões, espera esse tempo e começa a próxima rodada sozinha até enviar para todos.</small>
                  </label>
                </>
              )}
              {mode === "contacts" && (
                <div className="multi-selection-summary">
                  <div>
                    <strong>{selectedAccounts.length} contas · {selectedCount} selecionados</strong>
                    <span>
                      {selectedAccountDetails.reduce((sum, account) => sum + account.eligibleContactCount, 0)} disponíveis · {Math.max(
                        0,
                        selectedAccountDetails.reduce((sum, account) => sum + account.eligibleContactCount, 0) - selectedCount,
                      )} não selecionados
                    </span>
                  </div>
                  <div className="multi-selection-summary-accounts">
                    {selectedAccountDetails.map((account) => (
                      <span key={account.id}>
                        {account.code} · {selectedContacts[account.id]?.length ?? 0}/{account.eligibleContactCount}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              <button
                className="control-button primary full-button"
                onClick={goReview}
              >
                Revisar campanha <ListChecks size={15} />
              </button>
            </section>
          )}
          {step === "review" && (
            <section className="universal-review">
              <div className="review-summary">
                <p>
                  <strong>Modo</strong>
                  {mode === "contacts"
                    ? "Contatos privados"
                    : "Publicação em grupos"}
                </p>
                <p>
                  <strong>Contas</strong>
                  {selectedAccounts.length}
                </p>
                <p>
                  <strong>Destinos</strong>
                  {mode === "contacts"
                    ? `${selectedCount} contatos disponíveis`
                    : `${selectedGroupCount} grupos selecionados`}
                </p>
                {mode === "contacts" && (
                  <p>
                    <strong>Ritmo</strong>
                    {`${contactsPerRound} por chip (A e B), depois cada chip espera ${roundCooldownMinutes} min sozinho · até 8 chips enviando ao mesmo tempo`}
                  </p>
                )}
                {mode === "contacts" && (
                  <div className="review-account-breakdown">
                    {selectedAccountDetails.map((account) => (
                      <span key={account.id}>
                        {account.code}: {selectedContacts[account.id]?.length ?? 0}/{account.eligibleContactCount}
                      </span>
                    ))}
                  </div>
                )}
                {mode === "groups" && (
                  <div className="review-account-breakdown">
                    {selectedAccountDetails.map((account) => (
                      <span key={account.id}>
                        {account.code}: {selectedGroups[account.id]?.length ?? 0}/{account.groups.filter((group) => group.canPost).length}
                      </span>
                    ))}
                  </div>
                )}
                <p>
                  <strong>Intervalo entre destinos</strong>
                  {sendIntervalSeconds} s
                </p>
                {mode === "contacts" && (
                  <p>
                    <strong>Intervalo entre contas/regiões</strong>
                    {accountIntervalSeconds} s
                  </p>
                )}
                <p>
                  <strong>Estimativa</strong>
                  {mode === "contacts"
                    ? `≈ ${durationLabel(estimatedSeconds)} no total`
                    : `≈ ${Math.ceil(estimatedSeconds / 60)} min na conta mais carregada`}
                </p>
              </div>
              <div className="universal-preview">
                <p className="eyebrow">MENSAGEM</p>
                <pre>{template.replace(/{{\s*link\s*}}/gi, link.trim())}</pre>
                {link && (
                  <p>
                    <strong>Link:</strong> {link}
                  </p>
                )}
              </div>
              {mode === "contacts" && (
                <label className="review-consent-option">
                  <input
                    type="checkbox"
                    checked={askConsent}
                    onChange={(event) => setAskConsent(event.target.checked)}
                  />
                  <span>
                    <strong>Enviar enquete "Quer continuar recebendo nossas ofertas?"</strong>
                    <small>Opcional. Vai depois da promoção, para até 10 contatos por chip; cada pessoa recebe no máximo 1 vez por mês. Quem responder "Não" sai das próximas campanhas.</small>
                  </span>
                </label>
              )}
              <div className="universal-review-actions">
                <button
                  className="control-button muted"
                  onClick={() => setStep("selection")}
                >
                  Voltar
                </button>
                <button
                  className="control-button primary"
                  onClick={() => void confirm()}
                  disabled={busy}
                >
                  <CheckCircle2 size={15} />{" "}
                  {busy ? "Enfileirando…" : "Confirmar e enfileirar"}
                </button>
              </div>
            </section>
          )}
          {notice && <p className="form-error">{notice}</p>}
          {step !== "mode" && (
            <button
              className="control-button muted"
              onClick={() =>
                setStep(
                  step === "editor"
                    ? "mode"
                    : step === "selection"
                      ? "editor"
                      : "selection",
                )
              }
            >
              Voltar
            </button>
          )}
        </div>
      </section>
    </div>
  );
}

function ConnectPanel({
  position,
  busy,
  onExecute,
  onRefresh,
}: {
  position: RegionalPosition;
  busy: string | null;
  onExecute: (key: string, operation: () => Promise<void>) => Promise<void>;
  onRefresh: () => Promise<void>;
}) {
  const connecting = busy === `${position.instanceId}:connect`;
  const connect = () =>
    void onExecute(`${position.instanceId}:connect`, async () => {
      await api(`/v1/instances/${position.instanceId}/connect`, {
        method: "POST",
      });
      await onRefresh();
    });
  const disconnect = () =>
    void onExecute(`${position.instanceId}:disconnect`, () =>
      api(`/v1/instances/${position.instanceId}/disconnect`, {
        method: "POST",
      }),
    );
  const remove = async () => {
    if (
      await promptNexo(
        `Digite REMOVER ${position.code} para trocar a conta e apagar as credenciais atuais.`,
      ) !== `REMOVER ${position.code}`
    )
      return;
    void onExecute(`${position.instanceId}:remove`, () =>
      api(`/v1/instances/${position.instanceId}/account`, {
        method: "DELETE",
        body: JSON.stringify({ confirmation: `REMOVER ${position.code}` }),
      }),
    );
  };
  return (
    <div className="modal-body connection-panel">
      {position.connectionQr ? (
        <>
          <p>
            Escaneie este QR Code no WhatsApp em{" "}
            <strong>Aparelhos conectados</strong>. Ele expira e será renovado
            automaticamente enquanto a conexão estiver aguardando.
          </p>
          <div className="qr-code">
            <QRCodeSVG value={position.connectionQr} size={244} includeMargin />
          </div>
          <p className="qr-hint">
            QR atualizado: {formatActivity(position.qrUpdatedAt)}
          </p>
          <button
            className="control-button muted full-button"
            onClick={connect}
            disabled={connecting}
          >
            <RefreshCw size={15} /> Gerar novo QR
          </button>
        </>
      ) : (
        <>
          <div className="connection-summary">
            <Phone size={22} />
            <div>
              <strong>
                {position.accountName ?? "Nenhuma conta conectada"}
              </strong>
              <span>
                {position.phoneNumber ??
                  "Clique em conectar para iniciar a autenticação QR."}
              </span>
            </div>
          </div>
          {position.lastConnectionError && (
            <p className="form-error">{position.lastConnectionError}</p>
          )}
          <button
            className="control-button primary full-button"
            onClick={connect}
            disabled={connecting}
          >
            <QrCode size={16} />{" "}
            {connecting
              ? "Iniciando conexão…"
              : position.phoneNumber
                ? "Reconectar WhatsApp"
                : "Conectar WhatsApp"}
          </button>
          {position.phoneNumber && (
            <button
              className="control-button muted full-button"
              onClick={disconnect}
              disabled={busy !== null}
            >
              Desconectar (manter credenciais)
            </button>
          )}
          <button
            className="control-button danger full-button"
            onClick={remove}
            disabled={busy !== null}
          >
            Trocar conta
          </button>
          <p className="danger-note">
            Trocar conta remove a sessão atual e exige confirmação explícita.
            Depois disso, você poderá conectar outra conta. Desconectar mantém a
            sessão cifrada no banco.
          </p>
        </>
      )}
    </div>
  );
}

function CampaignAudienceRuleEditor({
  instanceId,
  code,
  rule,
  onSaved,
}: {
  instanceId: string;
  code: string | null;
  rule: CampaignAudienceRule | null;
  onSaved: (next: CampaignAudienceRule) => void;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<CampaignAudienceRule["mode"]>(rule?.mode ?? "AUTO");
  const [marker, setMarker] = useState(rule?.marker ?? "");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!rule) return;
    setMode(rule.mode);
    setMarker(rule.marker ?? rule.effectiveMarker ?? "");
  }, [rule?.mode, rule?.marker, rule?.effectiveMarker]);
  const label = rule?.mode === "ALL_ELIGIBLE"
    ? "Todos os elegíveis"
    : rule?.mode === "CUSTOM"
      ? `Personalizado · ${rule.effectiveMarker ?? "sem marcador"}`
      : `Automático · ${rule?.effectiveMarker ?? code ?? "sem marcador"}`;
  const save = async () => {
    if (mode === "CUSTOM" && !marker.trim()) {
      setNotice("Informe o marcador personalizado.");
      return;
    }
    setSaving(true);
    setNotice("");
    try {
      const next = await api<CampaignAudienceRule>(`/v1/instances/${instanceId}/campaign-audience-rule`, {
        method: "PUT",
        body: JSON.stringify({ mode, marker: mode === "CUSTOM" ? marker.trim() : null }),
      });
      onSaved(next);
      setOpen(false);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Não foi possível salvar a regra do público.");
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="campaign-audience-rule">
      <div className="campaign-audience-rule-head">
        <span><small>PÚBLICO DA CAMPANHA</small><strong>{label}</strong></span>
        <button type="button" className="control-button muted" onClick={() => setOpen((current) => !current)} disabled={!rule}>
          {open ? "Fechar configuração" : "Configurar"}
        </button>
      </div>
      {open && (
        <div className="campaign-audience-rule-editor">
          <label>
            Modo
            <select value={mode} onChange={(event) => setMode(event.target.value as CampaignAudienceRule["mode"])}>
              <option value="AUTO">Automático pela identificação do contato</option>
              <option value="ALL_ELIGIBLE">Todos os contatos elegíveis</option>
              <option value="CUSTOM">Personalizado</option>
            </select>
          </label>
          {mode === "AUTO" && <p className="data-note">Marcador do slot: <strong>{code ?? "não configurado"}</strong>. Reconhece o prefixo, incluindo variações emoji usadas nos nomes.</p>}
          {mode === "CUSTOM" && <label>Prefixo no início do nome<input value={marker} onChange={(event) => setMarker(event.target.value)} maxLength={80} placeholder="Ex.: VIP ou 2A" /></label>}
          {mode === "ALL_ELIGIBLE" && <p className="data-note">Ignora o marcador regional, mas mantém conta atual, número válido, opt-out e bloqueios.</p>}
          {notice && <p className="form-error">{notice}</p>}
          <button type="button" className="control-button primary" onClick={() => void save()} disabled={saving}>{saving ? "Salvando…" : "Salvar regra"}</button>
        </div>
      )}
    </section>
  );
}

function ContactRowActions({
  contact,
  onEdit,
  onChangeConsent,
  onChangeCampaignStatus,
  onRemove,
}: {
  contact: Contact;
  onEdit: () => void;
  onChangeConsent: (status: ConsentStatus) => void;
  onChangeCampaignStatus: (status: CampaignContactStatus) => void;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const menuWidth = 220;
    const maxHeight = Math.max(160, Math.min(340, window.innerHeight - 16));
    const left = Math.max(8, Math.min(window.innerWidth - menuWidth - 8, rect.right - menuWidth));
    const top = rect.bottom + maxHeight + 8 > window.innerHeight
      ? Math.max(8, rect.top - maxHeight - 6)
      : rect.bottom + 6;
    setPosition({ top, left, maxHeight });
    const closeOutside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && !trigger.contains(target) && !menuRef.current?.contains(target)) setOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        trigger.focus();
      }
    };
    const closeOnViewportChange = () => setOpen(false);
    document.addEventListener("pointerdown", closeOutside, true);
    document.addEventListener("keydown", closeOnEscape);
    document.addEventListener("scroll", closeOnViewportChange, true);
    window.addEventListener("resize", closeOnViewportChange);
    return () => {
      document.removeEventListener("pointerdown", closeOutside, true);
      document.removeEventListener("keydown", closeOnEscape);
      document.removeEventListener("scroll", closeOnViewportChange, true);
      window.removeEventListener("resize", closeOnViewportChange);
    };
  }, [open]);
  const run = (action: () => void) => {
    setOpen(false);
    action();
  };
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="contact-row-action-trigger"
        aria-label={`Ações de ${contact.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >⋮</button>
      {open && position && typeof document !== "undefined" && createPortal(
        <div
          ref={menuRef}
          className="contact-row-action-popover"
          role="menu"
          style={{ top: position.top, left: position.left, maxHeight: position.maxHeight }}
        >
          <button role="menuitem" onClick={() => run(onEdit)}>Editar</button>
          {contact.consentStatus !== "OPTED_IN" && <button role="menuitem" onClick={() => run(() => onChangeConsent("OPTED_IN"))}>Ativar opt-in</button>}
          {contact.consentStatus !== "OPTED_OUT" && <button role="menuitem" onClick={() => run(() => onChangeConsent("OPTED_OUT"))}>Bloquear/desativar</button>}
          {contact.campaignStatus !== "APPROVED" && <button role="menuitem" onClick={() => run(() => onChangeCampaignStatus("APPROVED"))}>Aprovar</button>}
          {contact.campaignStatus !== "EXCLUDED" && <button role="menuitem" onClick={() => run(() => onChangeCampaignStatus("EXCLUDED"))}>Excluir da campanha</button>}
          {contact.campaignStatus === "EXCLUDED" && <button role="menuitem" onClick={() => run(() => onChangeCampaignStatus("CANDIDATE"))}>Reabrir</button>}
          <button role="menuitem" className="danger-link" onClick={() => run(onRemove)}>Remover vínculo</button>
        </div>,
        document.body,
      )}
    </>
  );
}

function ContactsPanel({
  position,
  onExecute,
}: {
  position: RegionalPosition;
  onExecute: (key: string, operation: () => Promise<void>) => Promise<void>;
}) {
  const pageSize = 100;
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [total, setTotal] = useState(0);
  const [audienceCount, setAudienceCount] = useState(0);
  const [audienceAvailable, setAudienceAvailable] = useState(0);
  const [audienceRule, setAudienceRule] = useState<CampaignAudienceRule | null>(null);
  const [approved, setApproved] = useState(0);
  const [candidate, setCandidate] = useState(0);
  const [pending, setPending] = useState(0);
  const [excluded, setExcluded] = useState(0);
  const [selectedContactIds, setSelectedContactIds] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [audienceFilter, setAudienceFilter] = useState<"ALL" | "AUDIENCE" | "AVAILABLE" | "PENDING" | "APPROVED" | "EXCLUDED">("ALL");
  const [hasMoreContacts, setHasMoreContacts] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [consentStatus, setConsentStatus] = useState<ConsentStatus>("PENDING");
  const [notice, setNotice] = useState("");
  const [tool, setTool] = useState<
    "group" | "sync" | "file" | "vcf" | "manual" | null
  >(null);
  const [groups, setGroups] = useState<ContactGroup[]>([]);
  const [groupId, setGroupId] = useState("");
  const [participants, setParticipants] = useState<GroupParticipant[]>([]);
  const [participantTotal, setParticipantTotal] = useState(0);
  const [selectedParticipantIds, setSelectedParticipantIds] = useState<
    string[]
  >([]);
  const [available, setAvailable] = useState<AvailableContact[]>([]);
  const [availableTotal, setAvailableTotal] = useState(0);
  const [syncQuery, setSyncQuery] = useState("");
  const [syncFilter, setSyncFilter] = useState<
    "ALL" | "NAMED" | "UNNAMED" | "DUPLICATE" | "NEW"
  >("ALL");
  const [selectedAvailableIds, setSelectedAvailableIds] = useState<string[]>(
    [],
  );
  const [fileRows, setFileRows] = useState<ImportPreviewRow[]>([]);
  const [vcfRows, setVcfRows] = useState<ImportPreviewRow[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [approveFileImport, setApproveFileImport] = useState(false);
  const [syncStatus, setSyncStatus] = useState<"READY" | "SYNCING" | "DEGRADED" | "ERROR">("SYNCING");
  const [syncing, setSyncing] = useState(false);
  const [syncingNames, setSyncingNames] = useState(false);
  const [nameSourceStatus, setNameSourceStatus] = useState<ContactNameSourceStatus>({ state: "NOT_CONFIGURED", accountVerified: false, qrText: null });
  const [autoNameSyncAfterQr, setAutoNameSyncAfterQr] = useState(false);
  const autoNameSyncStarted = useRef(false);
  const contactScopeRef = useRef(`${position.instanceId}:${position.connectedAccountJid ?? ""}`);
  const contactLoadVersionRef = useRef(0);
  const contactSyncRevisionRef = useRef<number | null>(null);
  const contactSyncGenerationRef = useRef<number | null>(null);
  const syncStatusCheckInFlightRef = useRef(false);
  const accountIdentity = position.connectedAccountJid ?? "";
  const contactScope = `${position.instanceId}:${accountIdentity}`;

  useLayoutEffect(() => {
    contactScopeRef.current = contactScope;
    contactLoadVersionRef.current += 1;
    contactSyncRevisionRef.current = null;
    contactSyncGenerationRef.current = null;
  }, [contactScope]);

  const load = useCallback(async () => {
    const loadVersion = ++contactLoadVersionRef.current;
    const requestScope = `${position.instanceId}:${accountIdentity}`;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15_000);
    try {
      const data = await api<{
      total: number;
      filteredTotal?: number;
      eligible: number;
      audienceCount?: number;
      audienceAvailable?: number;
      audienceRule?: CampaignAudienceRule;
      approved?: number;
      candidate?: number;
      pending?: number;
      excluded?: number;
      contacts: Contact[];
    }>(
      `/v1/instances/${position.instanceId}/contacts?query=${encodeURIComponent(query)}&take=${pageSize}&skip=0&currentOnly=true&audienceFilter=${audienceFilter}`,
      { signal: controller.signal },
    );
    const sync = await api<{ status: "READY" | "SYNCING" | "DEGRADED" | "ERROR"; revision: number; generation: number | null }>(
      `/v1/instances/${position.instanceId}/sync-status`,
      { signal: controller.signal },
    );
    if (contactScopeRef.current !== requestScope || loadVersion !== contactLoadVersionRef.current) return;
    contactSyncRevisionRef.current = sync.revision;
    contactSyncGenerationRef.current = sync.generation;
    setContacts(data.contacts.map(normalizeContactRecord));
    setTotal(data.total);
    setAudienceCount(data.audienceCount ?? 0);
    setAudienceAvailable(data.audienceAvailable ?? 0);
    setAudienceRule(data.audienceRule ?? null);
    setApproved(data.approved ?? data.eligible);
    setCandidate(data.candidate ?? Math.max(data.total - data.eligible, 0));
    setPending(data.pending ?? data.candidate ?? 0);
    setExcluded(data.excluded ?? 0);
    setHasMoreContacts(data.contacts.length < (data.filteredTotal ?? data.total));
    setSyncStatus(sync.status);
    } finally {
      window.clearTimeout(timeout);
    }
  }, [position.instanceId, accountIdentity, query, audienceFilter]);
  useEffect(() => {
    let active = true;
    const refresh = () => {
      void load().catch((cause) => {
        if (!active) return;
        setSyncStatus("DEGRADED");
        setNotice(cause instanceof DOMException && cause.name === "AbortError"
          ? "A atualização demorou mais que o esperado. Os dados anteriores foram mantidos."
          : cause instanceof Error ? cause.message : "Não foi possível atualizar contatos agora.");
      });
    };
    const initial = window.setTimeout(refresh, 0);
    return () => {
      active = false;
      contactLoadVersionRef.current += 1;
      window.clearTimeout(initial);
    };
  }, [load]);
  useEffect(() => {
    let active = true;
    const requestScope = contactScope;
    const checkSyncStatus = async () => {
      if (!active || syncStatusCheckInFlightRef.current) return;
      syncStatusCheckInFlightRef.current = true;
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 4_000);
      try {
        const sync = await api<{ status: "READY" | "SYNCING" | "DEGRADED" | "ERROR"; revision: number; generation: number | null }>(
          `/v1/instances/${position.instanceId}/sync-status`,
          { signal: controller.signal },
        );
        if (!active || contactScopeRef.current !== requestScope) return;
        setSyncStatus(sync.status);
        const knownRevision = contactSyncRevisionRef.current;
        const knownGeneration = contactSyncGenerationRef.current;
        if (knownRevision === null || knownGeneration === null) {
          contactSyncRevisionRef.current = sync.revision;
          contactSyncGenerationRef.current = sync.generation;
        } else if (sync.revision !== knownRevision || sync.generation !== knownGeneration) {
          await load();
        }
      } catch {
        if (active && contactScopeRef.current === requestScope) setSyncStatus("DEGRADED");
      } finally {
        window.clearTimeout(timeout);
        syncStatusCheckInFlightRef.current = false;
      }
    };
    const timer = window.setInterval(() => void checkSyncStatus(), 5_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [contactScope, load, position.instanceId]);
  const refreshNow = async () => {
    const contactScope = `${position.instanceId}:${accountIdentity}`;
    setSyncing(true);
    setSyncStatus("SYNCING");
    setNotice("");
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 20_000);
    try {
      const sync = await api<{ status: "READY" | "SYNCING" | "DEGRADED" | "ERROR"; revision: number; generation: number | null }>(
        `/v1/instances/${position.instanceId}/sync`,
        { method: "POST", signal: controller.signal },
      );
      if (contactScopeRef.current !== contactScope) return;
      contactSyncRevisionRef.current = sync.revision;
      contactSyncGenerationRef.current = sync.generation;
      setSyncStatus(sync.status);
      await load();
    } catch (cause) {
      if (contactScopeRef.current !== contactScope) return;
      setSyncStatus("DEGRADED");
      setNotice(cause instanceof DOMException && cause.name === "AbortError"
        ? "A atualização demorou mais que o esperado. Os dados anteriores foram mantidos."
        : cause instanceof Error ? cause.message : "Não foi possível atualizar agora.");
    } finally {
      window.clearTimeout(timeout);
      if (contactScopeRef.current === contactScope) setSyncing(false);
    }
  };

  const runNameSync = useCallback(async () => {
    const result = await api<{ scanned: number; unnamedBefore: number; recovered: number; remainingUnnamed: number; bySource: Record<string, number>; nameSourceContacts: number; nameSourceUnavailable: boolean }>(
      `/v1/instances/${position.instanceId}/contacts/sync-names`,
      { method: "POST", body: JSON.stringify({}) },
    );
    const sources = Object.entries(result.bySource).map(([source, count]) => `${source}: ${count}`).join(" · ");
    const sourceNote = result.nameSourceUnavailable
      ? " A fonte complementar está indisponível; a sincronização atual do WhatsApp foi mantida."
      : result.nameSourceContacts
        ? ` Fonte complementar consultada: ${result.nameSourceContacts} contatos.`
        : "";
    setNotice(`Nomes sincronizados: ${result.recovered} recuperados · ${result.remainingUnnamed} ainda sem fonte de nome · ${result.scanned} contatos analisados.${sources ? ` Fontes recuperadas: ${sources}.` : ""}${sourceNote}`);
    await load();
  }, [position.instanceId, load]);
  const syncNames = () =>
    void onExecute(`${position.instanceId}:sync-names`, async () => {
      setSyncingNames(true);
      autoNameSyncStarted.current = false;
      try {
        const status = await api<ContactNameSourceStatus>(
          `/v1/instances/${position.instanceId}/contacts/name-sync/connect`,
          { method: "POST", body: JSON.stringify({}) },
        );
        setNameSourceStatus(status);
        if (status.state === "CONNECTED" && status.accountVerified) {
          setAutoNameSyncAfterQr(false);
          await runNameSync();
        } else if (status.state === "STARTING" || status.state === "WAITING_QR") {
          setAutoNameSyncAfterQr(true);
          setNotice("Leia o QR Code abaixo com a conta deste slot. A sincronização continuará automaticamente após a confirmação.");
        } else {
          setAutoNameSyncAfterQr(false);
          await runNameSync();
        }
      } catch (cause) {
        setNameSourceStatus({ state: "ERROR", accountVerified: false, qrText: null, errorCode: "NAME_SOURCE_UNAVAILABLE" });
        setAutoNameSyncAfterQr(false);
        try {
          // The complementary source is optional: the WhatsApp catalog sync
          // still runs when it cannot start.
          await runNameSync();
        } catch (fallbackCause) {
          setNotice(fallbackCause instanceof Error ? fallbackCause.message : cause instanceof Error ? cause.message : "Não foi possível sincronizar nomes.");
        }
      } finally {
        setSyncingNames(false);
      }
    });
  useEffect(() => {
    setNameSourceStatus({ state: "NOT_CONFIGURED", accountVerified: false, qrText: null });
    setAutoNameSyncAfterQr(false);
    autoNameSyncStarted.current = false;
  }, [contactScope]);
  useEffect(() => {
    if (!autoNameSyncAfterQr) return;
    let active = true;
    const refreshStatus = async () => {
      try {
        const status = await api<ContactNameSourceStatus>(`/v1/instances/${position.instanceId}/contacts/name-sync-status`);
        if (active) setNameSourceStatus(status);
      } catch {
        if (active) setNameSourceStatus({ state: "ERROR", accountVerified: false, qrText: null, errorCode: "NAME_SOURCE_UNAVAILABLE" });
      }
    };
    const timer = window.setInterval(() => void refreshStatus(), 2_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [autoNameSyncAfterQr, position.instanceId]);
  useEffect(() => {
    if (!autoNameSyncAfterQr || syncingNames || autoNameSyncStarted.current) return;
    const connected = nameSourceStatus.state === "CONNECTED" && nameSourceStatus.accountVerified;
    const failed = ["ERROR", "ACCOUNT_MISMATCH", "BUSY", "DISCONNECTED"].includes(nameSourceStatus.state);
    if (!connected && !failed) return;
    autoNameSyncStarted.current = true;
    setAutoNameSyncAfterQr(false);
    setSyncingNames(true);
    void runNameSync()
      .catch((cause) => setNotice(cause instanceof Error ? cause.message : "Não foi possível sincronizar nomes."))
      .finally(() => setSyncingNames(false));
  }, [autoNameSyncAfterQr, nameSourceStatus.state, nameSourceStatus.accountVerified, runNameSync, syncingNames]);

  const loadMoreContacts = () =>
    void api<{ total: number; filteredTotal?: number; eligible: number; audienceCount?: number; audienceAvailable?: number; audienceRule?: CampaignAudienceRule; approved?: number; candidate?: number; pending?: number; excluded?: number; contacts: Contact[] }>(
      `/v1/instances/${position.instanceId}/contacts?query=${encodeURIComponent(query)}&take=${pageSize}&skip=${contacts.length}&currentOnly=true&audienceFilter=${audienceFilter}`,
    )
      .then((data) => {
        setContacts((current) => [
          ...current,
          ...data.contacts.map(normalizeContactRecord),
        ]);
        setHasMoreContacts(contacts.length + data.contacts.length < (data.filteredTotal ?? data.total));
        setAudienceCount(data.audienceCount ?? audienceCount);
        setAudienceAvailable(data.audienceAvailable ?? audienceAvailable);
        setAudienceRule(data.audienceRule ?? audienceRule);
        setApproved(data.approved ?? approved);
        setCandidate(data.candidate ?? candidate);
        setPending(data.pending ?? pending);
        setExcluded(data.excluded ?? excluded);
      })
      .catch((cause) =>
        setNotice(
          cause instanceof Error
            ? cause.message
            : "Não foi possível carregar mais contatos.",
        ),
      );

  const runImport = async (
    rows: Array<{
      name?: string | null;
      phone: string;
      consentStatus?: "OPTED_IN" | "PENDING" | "OPTED_OUT";
      source?: string;
      externalRef?: string | null;
    }>,
    key: string,
    campaignStatus: CampaignContactStatus = "CANDIDATE",
  ) => {
    if (rows.length === 0) return;
    if (
      rows.length >= 500 &&
      !await confirmNexo(
        `Você está prestes a importar ${numberFormat.format(rows.length)} contatos. Confirme para continuar.`,
      )
    )
      return;
    await onExecute(`${position.instanceId}:${key}`, async () => {
      const result = await api<{
        imported: number;
        duplicates: number;
        invalid: Array<{ line: number; reason: string }>;
      }>(`/v1/instances/${position.instanceId}/contacts/import`, {
        method: "POST",
        body: JSON.stringify({ contacts: rows, campaignStatus }),
      });
      setNotice(
        `${result.imported} novos · ${result.duplicates} já cadastrados · ${result.invalid.length} inválidos.`,
      );
      await load();
      setSelectedParticipantIds([]);
      setSelectedAvailableIds([]);
      setFileRows([]);
    });
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    void runImport(
      [{ name, phone, consentStatus, source: "MANUAL" }],
      "add-contact",
    )
      .then(() => {
        setName("");
        setPhone("");
        setConsentStatus("PENDING");
      })
      .catch((cause) =>
        setNotice(
          cause instanceof Error
            ? cause.message
            : "Não foi possível adicionar o contato.",
        ),
      );
  };
  const edit = async (contact: Contact) => {
    const nextName = await promptNexo("Nome do contato", contact.name ?? "", { emoji: true });
    if (nextName === null) return;
    void onExecute(`${position.instanceId}:edit:${contact.id}`, async () => {
      await api(`/v1/instances/${position.instanceId}/contacts/${contact.id}`, {
        method: "PUT",
        body: JSON.stringify({
          name: nextName,
          phone: contact.phone,
          consentStatus: contact.consentStatus,
          manualName: true,
        }),
      });
      await load();
    });
  };
  const changeConsent = (contact: Contact, next: ConsentStatus) =>
    void onExecute(`${position.instanceId}:${contact.id}`, async () => {
      await api(`/v1/instances/${position.instanceId}/contacts/${contact.id}`, {
        method: "PUT",
        body: JSON.stringify({
          name: contact.name ?? "",
          phone: contact.phone,
          consentStatus: next,
        }),
      });
      await load();
    });
  const changeCampaignStatus = (contact: Contact, status: CampaignContactStatus) =>
    void onExecute(`${position.instanceId}:campaign-status:${contact.id}:${status}`, async () => {
      await api(`/v1/instances/${position.instanceId}/contacts/${contact.id}/campaign-status`, {
        method: "PUT",
        body: JSON.stringify({ status }),
      });
      await load();
    });
  const changeCampaignStatusBulk = (status: CampaignContactStatus) =>
    void onExecute(`${position.instanceId}:campaign-status-bulk:${status}`, async () => {
      if (selectedContactIds.length === 0) return;
      await api(`/v1/instances/${position.instanceId}/contacts/campaign-status`, {
        method: "POST",
        body: JSON.stringify({ contactIds: selectedContactIds, status }),
      });
      setSelectedContactIds([]);
      await load();
    });
  const remove = async (contact: Contact) => {
    if (!await confirmNexo(`Remover ${contact.phone} desta lista regional?`))
      return;
    void onExecute(`${position.instanceId}:remove:${contact.id}`, async () => {
      await api(`/v1/instances/${position.instanceId}/contacts/${contact.id}`, {
        method: "DELETE",
      });
      await load();
    });
  };

  const openGroupImport = () =>
    void onExecute(`${position.instanceId}:contact-groups`, async () => {
      const data = await api<{ groups: ContactGroup[] }>(
        `/v1/instances/${position.instanceId}/contact-groups`,
      );
      setGroups(data.groups);
      setGroupId("");
      setParticipants([]);
      setParticipantTotal(0);
      setSelectedParticipantIds([]);
      setTool("group");
    });
  const loadParticipants = (append = false) => {
    if (!groupId) return;
    void onExecute(`${position.instanceId}:participants`, async () => {
      const data = await api<{
        participants: GroupParticipant[];
        total: number;
      }>(
        `/v1/instances/${position.instanceId}/contact-groups/${encodeURIComponent(groupId)}/participants?take=${pageSize}&skip=${append ? participants.length : 0}`,
      );
      const normalized = data.participants.map(normalizeParticipantRecord);
      setParticipants((current) =>
        append ? [...current, ...normalized] : normalized,
      );
      setParticipantTotal(data.total);
      if (!append) setSelectedParticipantIds([]);
    });
  };
  const selectAllParticipants = () =>
    setSelectedParticipantIds(
      participants
        .filter((participant) => participant.validPhone)
        .map((participant) => participant.id),
    );
  const importParticipants = () =>
    void runImport(
      participants
        .filter(
          (participant) =>
            selectedParticipantIds.includes(participant.id) &&
            participant.validPhone &&
            participant.phone,
        )
        .map((participant) => ({
          name: optionalContactName(participant.name),
          phone: participant.phone as string,
          source: "GROUP_IMPORT",
          externalRef: participant.id,
        })),
      "group-import",
    );

  const openSync = () =>
    void onExecute(`${position.instanceId}:whatsapp-contacts`, async () => {
      const data = await api<{ contacts: AvailableContact[]; total: number }>(
        `/v1/instances/${position.instanceId}/whatsapp-contacts?take=${pageSize}&skip=0`,
      );
      setAvailable(data.contacts.map(normalizeParticipantRecord));
      setAvailableTotal(data.total);
      setSelectedAvailableIds([]);
      setSyncQuery("");
      setSyncFilter("ALL");
      setTool("sync");
    });
  const loadMoreAvailable = () =>
    void api<{ contacts: AvailableContact[]; total: number }>(
      `/v1/instances/${position.instanceId}/whatsapp-contacts?take=${pageSize}&skip=${available.length}`,
    )
      .then((data) => {
        setAvailable((current) => [
          ...current,
          ...data.contacts.map(normalizeParticipantRecord),
        ]);
        setAvailableTotal(data.total);
      })
      .catch((cause) =>
        setNotice(
          cause instanceof Error
            ? cause.message
            : "Não foi possível carregar mais contatos da sessão.",
        ),
      );
  const selectAllAvailable = () =>
    setSelectedAvailableIds(
      available
        .filter((contact) => contact.validPhone)
        .map((contact) => contact.id),
    );
  const importAvailable = () =>
    void runImport(
      available
        .filter(
          (contact) =>
            selectedAvailableIds.includes(contact.id) &&
            contact.validPhone &&
            contact.phone,
        )
        .map((contact) => ({
          name: optionalContactName(contact.name),
          phone: contact.phone as string,
          source: contact.source || "WhatsApp",
          externalRef: contact.id,
        })),
      "whatsapp-import",
    );

  const parseFile = async (file: File) => {
    if (file.name.toLocaleLowerCase().endsWith(".vcf")) {
      await parseVcfFile(file);
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setNotice("O arquivo excede o limite de 8 MB.");
      return;
    }
    try {
      const workbook = XLSX.read(await file.arrayBuffer(), {
        type: "array",
        cellDates: false,
      });
      const sheet = workbook.Sheets[workbook.SheetNames[0] ?? ""];
      if (!sheet) throw new Error("A planilha não possui uma aba legível.");
      const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
        header: 1,
        defval: "",
        raw: false,
      });
      if (matrix.length < 2)
        throw new Error(
          "O arquivo precisa ter cabeçalho e ao menos um contato.",
        );
      const headers = (matrix[0] ?? []).map((value) =>
        String(value).trim().toLocaleLowerCase("pt-BR"),
      );
      const phoneIndex = headers.findIndex((header) =>
        ["phone", "telefone", "celular", "whatsapp"].includes(header),
      );
      const nameIndex = headers.findIndex((header) =>
        ["name", "nome"].includes(header),
      );
      if (phoneIndex < 0)
        throw new Error("A coluna telefone/phone não foi encontrada.");
      const rows = matrix
        .slice(1, 2_001)
        .map((row, index) => ({
          line: index + 2,
          name:
            nameIndex >= 0 ? String(row[nameIndex] ?? "").trim() || null : null,
          phone: String(row[phoneIndex] ?? "").trim(),
        }))
        .filter((row) => row.phone);
      const preview = await api<{ rows: ImportPreviewRow[] }>(
        `/v1/instances/${position.instanceId}/contacts/import-preview`,
        {
          method: "POST",
          body: JSON.stringify({
            contacts: rows.map(({ name, phone }) => ({ name, phone })),
          }),
        },
      );
      setFileRows(preview.rows);
      setTool("file");
      setNotice(`${file.name}: prévia pronta. Nada foi gravado ainda.`);
    } catch (cause) {
      setNotice(
        cause instanceof Error
          ? cause.message
          : "Não foi possível ler o arquivo.",
      );
    }
  };
  const chooseFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) void parseFile(file);
    event.target.value = "";
  };
  const dropFile = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setDragActive(false);
    const file = event.dataTransfer.files?.[0];
    if (file) void parseFile(file);
  };
  const parseVcfFile = async (file: File) => {
    if (file.size > 3 * 1024 * 1024) {
      setNotice("O VCF excede o limite de 3 MB.");
      return;
    }
    try {
      const vcf = await file.text();
      const preview = await api<{ rows: ImportPreviewRow[] }>(
        `/v1/instances/${position.instanceId}/contacts/import-vcf-preview`,
        { method: "POST", body: JSON.stringify({ vcf }) },
      );
      setVcfRows(
        preview.rows.map((row) => ({
          ...row,
          selected: row.status === "NEW" || row.status === "UPDATE_NAME",
        })),
      );
      setTool("vcf");
      setNotice(`${file.name}: prévia pronta. Nada foi gravado ainda.`);
    } catch (cause) {
      setNotice(
        cause instanceof Error ? cause.message : "Não foi possível ler o VCF.",
      );
    }
  };
  const chooseVcf = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) void parseVcfFile(file);
    event.target.value = "";
  };
  const toggleFileRow = (line: number) =>
    setFileRows((current) =>
      current.map((row) =>
        row.line === line ? { ...row, selected: !row.selected } : row,
      ),
    );
  const selectAllFileRows = () =>
    setFileRows((current) =>
      current.map((row) => ({ ...row, selected: row.status === "NEW" })),
    );
  const importFileRows = () =>
    void runImport(
      fileRows
        .filter((row) => row.selected && row.status === "NEW")
        .map((row) => ({
          name: row.name,
          phone: row.normalizedPhone ?? row.phone,
          source: "CSV_XLSX",
        })),
      "file-import",
      approveFileImport ? "APPROVED" : "CANDIDATE",
    );
  const importVcfRows = () =>
    void onExecute(`${position.instanceId}:vcf-import`, async () => {
      const vcf = vcfRows
        .filter(
          (row) =>
            row.selected &&
            (row.status === "NEW" || row.status === "UPDATE_NAME"),
        )
        .map((row) => ({
          name: row.name,
          phone: row.normalizedPhone ?? row.phone,
        }));
      if (vcf.length === 0) return;
      const result = await api<{
        imported: number;
        duplicates: number;
        invalid: Array<{ line: number; reason: string }>;
      }>(`/v1/instances/${position.instanceId}/contacts/import`, {
        method: "POST",
        body: JSON.stringify({
          contacts: vcf.map((row) => ({ ...row, source: "VCF" })),
          campaignStatus: approveFileImport ? "APPROVED" : "CANDIDATE",
        }),
      });
      setNotice(
        `${result.imported} novos · ${result.duplicates} já cadastrados · ${result.invalid.length} inválidos.`,
      );
      setVcfRows([]);
      await load();
    });

  const participantSelected = participants.filter((participant) =>
    selectedParticipantIds.includes(participant.id),
  );
  const availableSelected = available.filter((contact) =>
    selectedAvailableIds.includes(contact.id),
  );
  const filteredAvailable = available.filter((contact) => {
    const needle = syncQuery.trim().toLocaleLowerCase("pt-BR");
    const matchesQuery =
      !needle ||
      `${contact.name ?? ""} ${contact.phone ?? ""} ${contact.id}`
        .toLocaleLowerCase("pt-BR")
        .includes(needle);
    const matchesFilter =
      syncFilter === "ALL" ||
      (syncFilter === "NAMED" && Boolean(contact.name)) ||
      (syncFilter === "UNNAMED" && !contact.name) ||
      (syncFilter === "DUPLICATE" && contact.status === "DUPLICATE") ||
      (syncFilter === "NEW" && contact.status === "NEW");
    return matchesQuery && matchesFilter;
  });
  const fileSelected = fileRows.filter(
    (row) => row.selected && row.status === "NEW",
  );
  return (
    <div className="modal-body contacts-panel">
      <div className="contacts-identity-strip">
        <div><strong>{position.code} — {position.city}</strong><span>{position.connectedAccountName || "WhatsApp conectado"} · {position.connectedAccountPhone || "conta atual"}</span></div>
        <span className="conversation-ready-badge">● WhatsApp conectado</span>
        <span className={`conversation-ready-badge sync-state-${syncStatus.toLocaleLowerCase("en-US")}`} role="status">
          ● {syncStatus === "SYNCING" || syncing ? "Sincronizando…" : syncStatus === "READY" ? "Atualizado" : "Não foi possível atualizar"}
        </span>
        <button className="control-button muted" onClick={() => void refreshNow()} disabled={syncing}><RefreshCw size={13} /> {syncing ? "Atualizando…" : "Atualizar agora"}</button>
        <button className="control-button muted" onClick={syncNames} disabled={syncingNames}><RefreshCw size={13} /> {syncingNames ? "Sincronizando nomes…" : "Sincronizar nomes"}</button>
      </div>
      {(nameSourceStatus.qrText || autoNameSyncAfterQr) && (
        <div className="name-sync-qr" role="status">
          {nameSourceStatus.qrText ? <QRCodeSVG value={nameSourceStatus.qrText} size={152} level="M" includeMargin /> : null}
          <div><strong>Confirme a conta deste slot</strong><span>{nameSourceStatus.qrText ? <>No WhatsApp do telefone conectado, abra <b>Aparelhos conectados</b> e leia este QR Code. A Central e a conexão atual continuam disponíveis.</> : "Preparando sincronização de nomes…"}</span></div>
        </div>
      )}
      <div className="contacts-summary-cards">
        <div><strong>{total}</strong><span>Contatos atuais</span></div>
        <div><strong>{audienceCount}</strong><span>Público {audienceRule?.effectiveMarker ?? position.code ?? "regional"}</span></div>
        <div className="is-available"><strong>{audienceAvailable}</strong><span>Disponíveis no público</span></div>
        <div><strong>{pending}</strong><span>Pendentes</span></div>
        <div className="is-excluded"><strong>{excluded}</strong><span>Excluídos</span></div>
      </div>
      <CampaignAudienceRuleEditor
        instanceId={position.instanceId}
        code={position.code}
        rule={audienceRule}
        onSaved={(next) => { setAudienceRule(next); setNotice("Regra do público atualizada para este slot."); void load(); }}
      />
      <div className="contact-audience-filters" role="group" aria-label="Filtrar contatos">
        {([
          ["ALL", `Todos (${total})`],
          ["AUDIENCE", `Público regional (${audienceCount})`],
          ["AVAILABLE", `Disponíveis (${audienceAvailable})`],
          ["PENDING", `Pendentes (${pending})`],
          ["APPROVED", `Aprovados (${approved})`],
          ["EXCLUDED", `Excluídos (${excluded})`],
        ] as const).map(([filter, label]) => (
          <button type="button" key={filter} className={audienceFilter === filter ? "is-active" : ""} onClick={() => setAudienceFilter(filter)}>{label}</button>
        ))}
      </div>
      <div className="contact-toolbar contacts-main-toolbar">
        <label>
          <Search size={14} />
          <input
            placeholder="Buscar nome ou telefone"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <span className="contact-counts"><strong>{selectedContactIds.length ? `${selectedContactIds.length} selecionados` : "Selecione contatos para ações em massa"}</strong></span>
        <button
          type="button"
          className="control-button muted contact-toolbar-action"
          onClick={() => setSelectedContactIds(selectedContactIds.length === contacts.filter((contact) => contact.registered !== false).length ? [] : contacts.filter((contact) => contact.registered !== false).map((contact) => contact.id))}
          disabled={!contacts.some((contact) => contact.registered !== false)}
        >
          {selectedContactIds.length > 0 && selectedContactIds.length === contacts.filter((contact) => contact.registered !== false).length ? "Limpar seleção" : "Selecionar todos"}
        </button>
        {selectedContactIds.length > 0 && (
          <span className="contact-selection-actions">
            <button className="control-button primary" onClick={() => changeCampaignStatusBulk("APPROVED")}>
              Aprovar {selectedContactIds.length}
            </button>
            <button className="control-button muted" onClick={() => changeCampaignStatusBulk("EXCLUDED")}>
              Excluir {selectedContactIds.length}
            </button>
          </span>
        )}
      </div>
      <p className="data-note">
        A lista pertence somente ao slot <strong>{position.code}</strong>.
        Importar um participante não cria consentimento: novos contatos entram
        como opt-in pendente.
      </p>
      <details className="contact-import-menu" open={tool !== null}>
        <summary><UploadCloud size={14} /> Importar contatos <ChevronDown size={14} /></summary>
        <div className="contact-import-menu-list">
          <button type="button" className={tool === "sync" ? "selected" : ""} onClick={openSync}><Wifi size={15} /><span><strong>WhatsApp</strong><small>Contatos disponíveis na sessão</small></span></button>
          <button type="button" className={tool === "group" ? "selected" : ""} onClick={openGroupImport}><Users size={15} /><span><strong>Participantes de grupo</strong><small>Importar contatos de um grupo real</small></span></button>
          <label
          className={`${tool === "file" ? "selected" : ""} ${dragActive ? "drag-active" : ""}`}
          onDragOver={(event) => {
            event.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={dropFile}
        >
          <UploadCloud size={15} /><span><strong>CSV / XLSX</strong><small>Arraste ou escolha um arquivo</small></span>
          <input
            type="file"
            accept=".csv,.xlsx,.xls,.vcf,text/csv,text/vcard,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={chooseFile}
          />
          </label>
          <label className={tool === "vcf" ? "selected" : ""}>
          <UploadCloud size={15} /><span><strong>Agenda VCF</strong><small>Prévia e deduplicação por telefone</small></span>
          <input type="file" accept=".vcf,text/vcard" onChange={chooseVcf} />
          </label>
          <button type="button" className={tool === "manual" ? "selected" : ""}
          onClick={() => setTool(tool === "manual" ? null : "manual")}
          ><UserPlus size={15} /><span><strong>Adicionar manualmente</strong><small>Use somente para exceções</small></span></button>
        </div>
      </details>
      {tool === "group" && (
        <section className="contact-import-panel">
          <div className="contact-import-head">
            <div>
              <p className="eyebrow">IMPORTAR DE GRUPO</p>
              <strong>Escolha um grupo real da conta conectada</strong>
            </div>
            <button
              className="control-button muted"
              onClick={() => void openGroupImport()}
            >
              <RefreshCw size={14} /> Atualizar grupos
            </button>
          </div>
          <div className="contact-import-toolbar">
            <select
              value={groupId}
              onChange={(event) => {
                setGroupId(event.target.value);
                setParticipants([]);
                setParticipantTotal(0);
                setSelectedParticipantIds([]);
              }}
            >
              <option value="">Selecione um grupo</option>
              {groups.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </select>
            <button
              className="control-button primary"
              onClick={() => loadParticipants(false)}
              disabled={!groupId}
            >
              Carregar participantes
            </button>
          </div>
          {participants.length > 0 && (
            <>
              <p className="data-note">
                <strong>{participantTotal} participantes encontrados</strong> ·{" "}
                {participantSelected.length} selecionados
              </p>
              <div className="contact-selection-actions">
                <button
                  className="control-button muted"
                  onClick={selectAllParticipants}
                >
                  <Check size={14} /> Selecionar visíveis
                </button>
                <button
                  className="control-button primary"
                  onClick={importParticipants}
                  disabled={participantSelected.length === 0}
                >
                  <Download size={14} /> Importar {participantSelected.length}{" "}
                  contatos
                </button>
              </div>
              <div className="contact-import-list">
                {participants.map((participant) => (
                  <label
                    key={participant.id}
                    className={
                      participant.status === "INVALID" ? "is-invalid" : ""
                    }
                  >
                    <input
                      type="checkbox"
                      checked={selectedParticipantIds.includes(participant.id)}
                      disabled={!participant.validPhone}
                      onChange={() =>
                        setSelectedParticipantIds((current) =>
                          current.includes(participant.id)
                            ? current.filter((id) => id !== participant.id)
                            : [...current, participant.id],
                        )
                      }
                    />
              <ContactAvatar
                      instanceId={position.instanceId}
                      jid={participant.id}
                      name={participant.name ?? participant.phone ?? "Contato"}
                      phone={participant.phone ?? participant.id}
                    />
                    <span>
                      <strong>
                        {participant.name ?? participant.phone ?? "Número não identificado"}
                      </strong>
                      <small>{participant.phone ?? participant.id}</small>
                      <small className="contact-origin">
                        {participant.source}
                      </small>
                    </span>
                    <em>
                      {participant.status === "DUPLICATE"
                        ? "Já cadastrado"
                        : participant.status === "INVALID"
                          ? "Telefone/JID não importável"
                          : "Novo"}
                    </em>
                  </label>
                ))}
              </div>
              {participantTotal > participants.length && (
                <button
                  className="control-button muted"
                  onClick={() => loadParticipants(true)}
                >
                  Carregar mais participantes
                </button>
              )}
            </>
          )}
        </section>
      )}
      {tool === "sync" && (
        <section className="contact-import-panel">
          <div className="contact-import-head">
            <div>
              <p className="eyebrow">SINCRONIZAR WHATSAPP</p>
              <strong>Contatos disponíveis na sessão</strong>
            </div>
            <button className="control-button muted" onClick={openSync}>
              <RefreshCw size={14} /> Atualizar
            </button>
          </div>
          <p className="data-note">
            A sessão Baileys disponibiliza somente contatos/chats conhecidos
            naquele momento; isto não promete a agenda completa do telefone.
          </p>
          <div className="contact-sync-filters">
            <label>
              <Search size={13} />
              <input
                value={syncQuery}
                onChange={(event) => setSyncQuery(event.target.value)}
                placeholder="Buscar nome ou telefone"
              />
            </label>
            <select
              value={syncFilter}
              onChange={(event) =>
                setSyncFilter(event.target.value as typeof syncFilter)
              }
            >
              <option value="ALL">Todos</option>
              <option value="NAMED">Com nome</option>
              <option value="UNNAMED">Sem nome</option>
              <option value="DUPLICATE">Já cadastrados</option>
              <option value="NEW">Novos</option>
            </select>
          </div>
          <p className="data-note">
            <strong>
              Exibindo {filteredAvailable.length} de {availableTotal}
            </strong>{" "}
            · {availableSelected.length} selecionados
          </p>
          {available.length > 0 && (
            <>
              <div className="contact-selection-actions">
                <button
                  className="control-button muted"
                  onClick={selectAllAvailable}
                >
                  <Check size={14} /> Selecionar visíveis
                </button>
                <button
                  className="control-button primary"
                  onClick={importAvailable}
                  disabled={availableSelected.length === 0}
                >
                  <Download size={14} /> Importar {availableSelected.length}{" "}
                  contatos
                </button>
              </div>
              <div className="contact-import-list">
                {filteredAvailable.map((contact) => (
                  <label
                    key={contact.id}
                    className={!contact.validPhone ? "is-invalid" : ""}
                  >
                    <input
                      type="checkbox"
                      checked={selectedAvailableIds.includes(contact.id)}
                      disabled={!contact.validPhone}
                      onChange={() =>
                        setSelectedAvailableIds((current) =>
                          current.includes(contact.id)
                            ? current.filter((id) => id !== contact.id)
                            : [...current, contact.id],
                        )
                      }
                    />
                    <ContactAvatar
                      instanceId={position.instanceId}
                      jid={contact.id}
                      name={contact.name ?? contact.phone ?? "Contato"}
                      phone={contact.phone ?? contact.id}
                    />
                    <span>
                      <strong>{contact.name ?? contact.phone ?? "Número não identificado"}</strong>
                      <small>{contact.phone ?? contact.id}</small>
                      <small className="contact-origin">
                        {contact.source || "WhatsApp"}
                      </small>
                    </span>
                    <em>
                      {contact.status === "DUPLICATE"
                        ? "Já cadastrado"
                        : contact.status === "INVALID"
                          ? "Telefone/JID não importável"
                          : "Novo"}
                    </em>
                  </label>
                ))}
              </div>
            </>
          )}
          {available.length < availableTotal && (
            <button
              className="control-button muted"
              onClick={loadMoreAvailable}
            >
              Carregar mais contatos
            </button>
          )}
        </section>
      )}
      {tool === "file" && (
        <section className="contact-import-panel">
          <div className="contact-import-head">
            <div>
              <p className="eyebrow">PRÉVIA DE IMPORTAÇÃO</p>
              <strong>CSV/XLSX — nada foi gravado antes da confirmação</strong>
            </div>
            <button
              className="control-button muted"
              onClick={selectAllFileRows}
              disabled={fileRows.length === 0}
            >
              <Check size={14} /> Selecionar novos
            </button>
          </div>
          {fileRows.length > 0 && (
            <>
              <p className="data-note">
                <strong>{fileSelected.length} novos selecionados</strong> ·{" "}
                {fileRows.filter((row) => row.status === "DUPLICATE").length}{" "}
                duplicados ·{" "}
                {fileRows.filter((row) => row.status === "INVALID").length}{" "}
                inválidos
              </p>
              <label className="data-note" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  type="checkbox"
                  checked={approveFileImport}
                  onChange={(event) => setApproveFileImport(event.target.checked)}
                />
                <span>Importar selecionados como aprovados para campanha</span>
              </label>
              <div className="contact-selection-actions">
                <button
                  className="control-button primary"
                  onClick={importFileRows}
                  disabled={fileSelected.length === 0}
                >
                  <Download size={14} /> Importar selecionados
                </button>
              </div>
              <div className="contact-import-table">
                <div className="contact-import-table-head">
                  <span>Nome</span>
                  <span>Telefone</span>
                  <span>Status</span>
                </div>
                {fileRows.map((row) => (
                  <label key={`${row.line}-${row.phone}`}>
                    <input
                      type="checkbox"
                      checked={row.selected ?? false}
                      disabled={row.status !== "NEW"}
                      onChange={() => toggleFileRow(row.line)}
                    />
                    <span>{row.name ?? "Sem nome"}</span>
                    <span>{row.phone}</span>
                    <em className={row.status.toLowerCase()}>
                      {row.status === "NEW"
                        ? "Novo"
                        : row.status === "DUPLICATE"
                          ? "Duplicado"
                          : `Inválido${row.reason ? `: ${row.reason}` : ""}`}
                    </em>
                  </label>
                ))}
              </div>
            </>
          )}
        </section>
      )}
      {tool === "vcf" && (
        <section className="contact-import-panel">
          <div className="contact-import-head">
            <div>
              <p className="eyebrow">PRÉVIA DA AGENDA VCF</p>
              <strong>Nada foi gravado antes da confirmação</strong>
            </div>
            <button
              className="control-button muted"
              onClick={() =>
                setVcfRows((current) =>
                  current.map((row) => ({
                    ...row,
                    selected:
                      row.status === "NEW" || row.status === "UPDATE_NAME",
                  })),
                )
              }
              disabled={vcfRows.length === 0}
            >
              <Check size={14} /> Selecionar importáveis
            </button>
          </div>
          {vcfRows.length > 0 && (
            <>
              <p className="data-note">
                <strong>
                  {vcfRows.filter((row) => row.selected).length} selecionados
                </strong>{" "}
                · {vcfRows.filter((row) => row.status === "DUPLICATE").length}{" "}
                já cadastrados ·{" "}
                {vcfRows.filter((row) => row.status === "UPDATE_NAME").length}{" "}
                atualizarão nome ·{" "}
                {vcfRows.filter((row) => row.status === "INVALID").length}{" "}
                inválidos
              </p>
              <label className="data-note" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <input
                  type="checkbox"
                  checked={approveFileImport}
                  onChange={(event) => setApproveFileImport(event.target.checked)}
                />
                <span>Importar selecionados como aprovados para campanha</span>
              </label>
              <div className="contact-selection-actions">
                <button
                  className="control-button primary"
                  onClick={importVcfRows}
                  disabled={!vcfRows.some((row) => row.selected)}
                >
                  Importar agenda
                </button>
              </div>
              <div className="contact-import-table">
                <div className="contact-import-table-head">
                  <span>Nome</span>
                  <span>Telefone</span>
                  <span>Status</span>
                </div>
                {vcfRows.map((row) => (
                  <label key={`vcf-${row.line}`}>
                    <input
                      type="checkbox"
                      checked={row.selected ?? false}
                      disabled={
                        row.status === "DUPLICATE" || row.status === "INVALID"
                      }
                      onChange={() =>
                        setVcfRows((current) =>
                          current.map((item) =>
                            item.line === row.line
                              ? { ...item, selected: !item.selected }
                              : item,
                          ),
                        )
                      }
                    />
                    <span>{row.name ?? "Sem nome"}</span>
                    <span>{row.normalizedPhone ?? row.phone}</span>
                    <em>
                      {row.status === "NEW"
                        ? "Novo"
                        : row.status === "UPDATE_NAME"
                          ? "Atualizar nome"
                          : row.status === "DUPLICATE"
                            ? "Já cadastrado"
                            : "Inválido"}
                    </em>
                  </label>
                ))}
              </div>
            </>
          )}
        </section>
      )}
      {tool === "manual" && (
        <form className="contact-form" onSubmit={add}>
          <EmojiNameInput
            placeholder="Nome"
            value={name}
            onValueChange={setName}
          />
          <input
            placeholder="+5555999999999"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            required
          />
          <select
            value={consentStatus}
            onChange={(event) =>
              setConsentStatus(event.target.value as ConsentStatus)
            }
          >
            <option value="PENDING">Opt-in pendente</option>
            <option value="OPTED_IN">Opt-in confirmado</option>
            <option value="OPTED_OUT">Opt-out</option>
          </select>
          <button className="control-button primary">
            <UserPlus size={14} /> Adicionar
          </button>
        </form>
      )}
      {notice && <p className="data-note">{notice}</p>}
      <div className="contact-list">
        {contacts.map((contact) => (
          <article key={contact.id}>
            <input
              type="checkbox"
              checked={selectedContactIds.includes(contact.id)}
              disabled={contact.registered === false}
              onChange={() => setSelectedContactIds((current) => current.includes(contact.id) ? current.filter((id) => id !== contact.id) : [...current, contact.id])}
              aria-label={`Selecionar ${contact.name}`}
            />
            <ContactAvatar
              instanceId={position.instanceId}
              jid={contact.externalRef ?? `${contact.phone}@s.whatsapp.net`}
              name={contact.name}
              phone={contact.phone}
            />
            <div>
              <strong>{contact.name}</strong>
              <span>{contact.phone}</span>
              <small className="contact-audience-label">{contact.audienceMatch ? `Público ${audienceRule?.effectiveMarker ?? position.code ?? "regional"}` : `Fora do público ${audienceRule?.effectiveMarker ?? position.code ?? "regional"}`} · {contact.source}</small>
            </div>
            <span className={`contact-status ${contact.eligible ? "is-available" : contact.campaignStatus === "EXCLUDED" ? "is-excluded" : contact.consentStatus === "OPTED_OUT" ? "is-blocked" : "is-pending"}`}>
              {contact.eligible ? "Disponível" : contact.campaignStatus === "EXCLUDED" ? "Excluído" : contact.consentStatus === "OPTED_OUT" ? "Bloqueado" : "Pendente"}
            </span>
            {contact.registered !== false && <ContactRowActions
              contact={contact}
              onEdit={() => edit(contact)}
              onChangeConsent={(status) => changeConsent(contact, status)}
              onChangeCampaignStatus={(status) => changeCampaignStatus(contact, status)}
              onRemove={() => remove(contact)}
            />}
          </article>
        ))}
        {contacts.length === 0 && (
          <p className="empty-panel">
            A lista ainda não tem contatos correspondentes.
          </p>
        )}
        {hasMoreContacts && (
          <button className="control-button muted" onClick={loadMoreContacts}>
            Carregar mais contatos
          </button>
        )}
      </div>
    </div>
  );
}

function GroupManagerPanel({ position }: { position: RegionalPosition }) {
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [defaultIds, setDefaultIds] = useState<string[]>([]);
  const [monitoredCount, setMonitoredCount] = useState(0);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState("");
  const [participants, setParticipants] = useState<GroupParticipant[]>([]);
  const [notice, setNotice] = useState("");
  const [savingGroups, setSavingGroups] = useState(false);
  const load = useCallback(async () => {
    try {
      const [groupsData, defaultsData, monitoredData] = await Promise.all([
        api<{ groups: GroupSummary[] }>(
          `/v1/instances/${position.instanceId}/group-publication-groups`,
        ),
        api<{ groups: Array<{ groupId: string }> }>(
          `/v1/instances/${position.instanceId}/default-groups`,
        ),
        api<{ groups: Array<{ groupId: string }> }>(
          `/v1/instances/${position.instanceId}/monitored-groups`,
        ),
      ]);
      setGroups(groupsData.groups);
      setDefaultIds(defaultsData.groups.map((group) => group.groupId));
      setMonitoredCount(monitoredData.groups.length);
    } catch (cause) {
      setNotice(
        cause instanceof Error
          ? cause.message
          : "Não foi possível carregar os grupos reais.",
      );
    }
  }, [position.instanceId]);
  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load]);
  const open = async (groupId: string) => {
    setSelectedId(groupId);
    setParticipants([]);
    if (!groupId) return;
    try {
      const data = await api<{ participants: GroupParticipant[] }>(
        `/v1/instances/${position.instanceId}/contact-groups/${encodeURIComponent(groupId)}/participants`,
      );
      setParticipants(data.participants.map(normalizeParticipantRecord));
    } catch (cause) {
      setNotice(
        cause instanceof Error
          ? cause.message
          : "Não foi possível carregar participantes.",
      );
    }
  };
  const saveGroups = async () => {
    setSavingGroups(true);
    setNotice("");
    try {
      const defaultsResult = await api<{ groups: Array<{ groupId: string }> }>(
        `/v1/instances/${position.instanceId}/default-groups`,
        { method: "PUT", body: JSON.stringify({ groupIds: defaultIds }) },
      );
      setDefaultIds(defaultsResult.groups.map((group) => group.groupId));
      const monitoredResult = await api<{ groups: Array<{ groupId: string }> }>(
        `/v1/instances/${position.instanceId}/monitored-groups`,
      );
      setMonitoredCount(monitoredResult.groups.length);
      setNotice("Grupos padrão salvos; o monitoramento acompanha automaticamente a conta conectada.");
    } catch (cause) {
      setNotice(
        cause instanceof Error
          ? cause.message
          : "Não foi possível salvar os grupos padrão.",
      );
    } finally {
      setSavingGroups(false);
    }
  };
  const visible = groups.filter((group) =>
    `${group.name} ${group.id}`
      .toLocaleLowerCase("pt-BR")
      .includes(query.trim().toLocaleLowerCase("pt-BR")),
  );
  const selected = groups.find((group) => group.id === selectedId) ?? null;
  return (
    <div className="modal-body group-manager-panel">
      <p className="data-note">
        Grupos exibidos diretamente da sessão Baileys conectada. A publicação é
        feita pelo fluxo <strong>Novo envio</strong>.
      </p>
      <section className="default-groups-panel groups-summary-bar">
        <div className="contact-import-head">
          <div>
            <p className="eyebrow">GRUPOS DA CONTA</p>
            <strong>{groups.length} encontrados · {monitoredCount} monitorados · {defaultIds.length} favoritos</strong>
            <small>Os grupos da conta são descobertos e monitorados automaticamente. Favoritos ficam pré-selecionados em novos envios.</small>
          </div>
          <button
            className="control-button primary"
            onClick={() => void saveGroups()}
            disabled={savingGroups}
          >
            {savingGroups ? "Salvando…" : "Salvar favoritos"}
          </button>
        </div>
      </section>
      <div className="group-manager-toolbar">
        <label className="group-search">
          <Search size={14} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Buscar grupo"
          />
        </label>
        <button className="control-button muted" onClick={() => void load()}>
          <RefreshCw size={14} /> Atualizar
        </button>
      </div>
      <div className="group-list">
        {visible.map((group) => (
          <button
            type="button"
            className={`group-manager-row ${selectedId === group.id ? "selected" : ""}`}
            key={group.id}
            onClick={() => void open(group.id)}
          >
            <span className="group-row-avatar"><MessageSquareText size={14} /></span>
            <span className="group-row-main">
              <strong>{group.name}</strong>
              <small>
                {group.participantCount ?? 0} participantes · {position.code}
              </small>
            </span>
            <span className={`group-row-status ${group.canPost ? "is-ready" : "is-muted"}`}>{group.canPost ? "Pode publicar" : "Indisponível"}</span>
            <span className="group-row-actions">{defaultIds.includes(group.id) && <b aria-label="Grupo favorito">★</b>}<em>{selectedId === group.id ? "Aberto" : "Ver grupo"}</em></span>
          </button>
        ))}
        {visible.length === 0 && (
          <p className="empty-panel">
            Nenhum grupo disponível corresponde à busca.
          </p>
        )}
      </div>
      {selected && (
        <section className="group-manager-detail">
          <div>
            <p className="eyebrow">GRUPO</p>
            <h3>{selected.name}</h3>
            <p>
              {participants.length} participantes carregados ·{" "}
              {selected.canPost
                ? "publicação permitida"
                : (selected.unavailableReason ?? "publicação indisponível")}
            </p>
          </div>
          <div className="group-preference-row">
            <label
              title={
                selected.canPost
                  ? "Usar como grupo padrão"
                  : "A conta não pode publicar neste grupo"
              }
            >
              <input
                type="checkbox"
                disabled={!selected.canPost}
                checked={defaultIds.includes(selected.id)}
                onChange={() =>
                  setDefaultIds((current) =>
                    current.includes(selected.id)
                      ? current.filter((id) => id !== selected.id)
                      : [...current, selected.id],
                  )
                }
              />
              Grupo padrão para envio
            </label>
            <span className="group-monitoring-note">
              Monitoramento automático ativo para este grupo
            </span>
          </div>
          <div className="contact-import-list">
            {participants.slice(0, 100).map((participant) => (
              <ContactIdentityRow
                key={participant.id}
                instanceId={position.instanceId}
                identity={resolveContactIdentity({
                  identity: participant.identity,
                  jid: participant.id,
                  name: participant.name,
                  phone: participant.phone,
                  source: participant.source,
                })}
                trailing={
                  <em>
                    {participant.validPhone
                      ? "Telefone disponível"
                      : "JID não importável"}
                  </em>
                }
                className="group-participant-row"
              />
            ))}
          </div>
        </section>
      )}
      {notice && <p className="form-error">{notice}</p>}
    </div>
  );
}
function renderGroupPreview(
  template: string,
  position: RegionalPosition,
  groupName: string,
  link: string,
): string {
  const values: Record<string, string> = {
    cidade: position.city,
    regiao: String(position.regionNumber).padStart(2, "0"),
    slot: position.slot,
    grupo: groupName,
    link: link.trim(),
  };
  return template.replace(
    /{{\s*([a-zA-Z][a-zA-Z0-9_.-]*)\s*}}/g,
    (_match, token: string) => values[token] ?? "",
  );
}

function LogsPanel({ position }: { position: RegionalPosition }) {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    void api<{ entries: LogEntry[] }>(
      `/v1/instances/${position.instanceId}/logs`,
    )
      .then((data) => setEntries(data.entries))
      .catch((cause) =>
        setError(
          cause instanceof Error ? cause.message : "Falha ao carregar logs.",
        ),
      );
  }, [position.instanceId]);
  return (
    <div className="modal-body">
      <p className="data-note">
        Histórico operacional sem tokens, chaves, cookies ou estado de
        autenticação.
      </p>
      {error && <p className="form-error">{error}</p>}
      <div className="log-list">
        {entries.map((entry) => (
          <article key={entry.id}>
            <time>{formatActivity(entry.timestamp)}</time>
            <div>
              <strong>{entry.operation}</strong>
              <span>
                {entry.contact
                  ? `${entry.contact.name ?? "Contato"} · ${entry.contact.phone}`
                  : "Operação de sistema"}
              </span>
              {entry.error && <small>{entry.error}</small>}
            </div>
            <b>{entry.result}</b>
          </article>
        ))}
        {entries.length === 0 && !error && (
          <p className="empty-panel">Nenhum evento para esta posição.</p>
        )}
      </div>
    </div>
  );
}

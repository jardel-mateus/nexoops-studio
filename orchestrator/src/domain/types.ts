import type { WAMessage } from "@whiskeysockets/baileys";

export const DEFAULT_BATCH_SIZE = 5;
export const MAX_BATCH_SIZE = 5;

export type InstanceControlAction = "pause" | "resume" | "stop";

export type DispatchJob = {
  kind?: "contact-batch";
  campaignId: string;
  instanceId: string;
  batchNumber: number;
  requestedBy: string;
};

export type GroupPublicationJob = {
  kind: "group-publication";
  publicationId: string;
  targetId: string;
  instanceId: string;
  requestedBy: string;
};

export type MultiRegionCampaignJob = {
  kind: "multi-region";
  campaignId: string;
  targetId: string;
  instanceId: string;
  requestedBy: string;
};

export type MultiRegionContactJob = {
  kind: "multi-region-contact";
  campaignId: string;
  targetId: string;
  instanceId: string;
  requestedBy: string;
  /** Unique per dispatch: a contact given again to its chip (resume, reconnect) needs a new queue job. */
  dispatchId?: string;
};

export type MultiRegionRoundJob = {
  kind: "multi-region-round";
  campaignId: string;
  instanceId: string;
  requestedBy: string;
  /** Unique per wake-up: BullMQ silently ignores a job id it already holds. */
  dispatchId?: string;
};

export type QueueJob = DispatchJob | GroupPublicationJob | MultiRegionCampaignJob | MultiRegionContactJob | MultiRegionRoundJob;

export type RecipientTemplateContext = {
  firstName?: string;
  phoneE164: string;
  locale?: string;
  metadata: Record<string, string | number | boolean | null>;
};

export type ClaimedRecipient = {
  id: string;
  campaignId: string;
  instanceId: string;
  ordinal: number;
  attempts: number;
  contactId: string;
  phoneE164: string;
  firstName: string | null;
  locale: string | null;
  metadata: Record<string, string | number | boolean | null>;
};

export type SocketMessageResult = {
  messageId: string;
  latencyMs: number;
  remoteJid?: string | null;
  fromMe?: boolean | null;
};

export type PrivateSendDiagnostics = {
  quoted?: WAMessage;
  campaignId?: string;
  targetId?: string;
  contactId?: string;
  slot?: string | null;
  storedPhone?: string | null;
  normalizedPhone?: string | null;
  canonicalJid?: string | null;
  pnJid?: string | null;
  lid?: string | null;
  resolvedSendJid?: string | null;
  messageText?: string;
  mediaAsset?: { mimeType: string; fileName?: string | null } | null;
};

export type InstanceProgress = {
  instanceId: string;
  name: string;
  region: string;
  regionNumber: number;
  slot: "A" | "B";
  code: string;
  city: string;
  displayName: string;
  workspaceId: string | null;
  sortOrder: number;
  accentColor: string | null;
  enabled: boolean;
  status: string;
  sessionStatus: string;
  phoneNumber: string | null;
  accountName: string | null;
  connectedAccountJid: string | null;
  connectedAccountPhone: string | null;
  connectedAccountName: string | null;
  accountIdentityChangedAt: string | null;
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

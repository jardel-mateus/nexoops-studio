export type ContactNameSourceState =
  | "NOT_CONFIGURED"
  | "STARTING"
  | "WAITING_QR"
  | "CONNECTED"
  | "ACCOUNT_MISMATCH"
  | "DISCONNECTED"
  | "BUSY"
  | "ERROR";

export type ContactNameSourceStatus = {
  instanceId?: string;
  slotCode?: string | null;
  state: ContactNameSourceState;
  accountVerified: boolean;
  qrText: string | null;
  qrImage?: string | null;
  errorCode?: string | null;
  updatedAt?: string;
};

export type ContactNameSourceContact = {
  id: string | null;
  phone: string | null;
  jid: string | null;
  pn: string | null;
  lid: string | null;
  resolvedName: string | null;
};

export interface ContactNameSource {
  connect(input: {
    instanceId: string;
    expectedAccountPhone: string;
    localAccountNames: readonly string[];
  }): Promise<ContactNameSourceStatus>;
  status(instanceId: string, expectedAccountPhone: string): Promise<ContactNameSourceStatus>;
  contacts(instanceId: string, expectedAccountPhone: string): Promise<{
    accountPhone: string;
    contacts: ContactNameSourceContact[];
  }>;
  close(): Promise<void>;
}

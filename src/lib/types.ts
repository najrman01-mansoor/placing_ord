import type { Timestamp } from 'firebase/firestore';

export type UserStatus = 'Pending' | 'Approved' | 'Rejected' | 'Suspended';
export type UserRole = 'Admin' | 'Client' | 'Hospital User';

export type OrderStatus =
  | 'Submitted'
  | 'Confirmed'
  | 'Processing'
  | 'Dispatched'
  | 'Delivered'
  | 'Cancelled'
  | 'Rejected';

export type WebhookEventType =
  | 'order.created'
  | 'order.updated'
  | 'order.cancelled'
  | 'unauthorized.access'
  | 'order.reminder';

export interface UserProfile {
  uid: string;
  fullName: string;
  mobile: string;
  email?: string;
  designation?: string;
  organization?: string;
  hospitalIds?: string[];
  hospitalNames?: string[];
  hospitalAddress?: string;
  city?: string;
  state?: string;
  status: UserStatus;
  role: UserRole;
  aerbNocNumber?: string;
  aerbNocValidUntil?: string; // YYYY-MM-DD
  orderValidUntil?: string; // YYYY-MM-DD
  orderWindowStart?: string; // HH:mm (IST)
  orderWindowEnd?: string; // HH:mm (IST)
  allowPlaceOrder?: boolean; // default true
  customPlacementCutoff?: string; // HH:mm (IST) overrides global placementCutoff
  customAllowedDaysAhead?: number | null; // overrides global allowedOrderDaysAhead
  allowUpdateOrder?: boolean; // default true
  customUpdateCutoff?: string; // HH:mm (IST) overrides global updateCutoff
  allowCancelOrder?: boolean; // default true
  customCancelCutoff?: string; // HH:mm (IST) overrides global cancelCutoff
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export const TRANSPORT_MODE_OPTIONS = [
  'By Air',
  'By Road',
  'By Train',
  'Courier',
  'Hand Carry',
] as const;

export interface HospitalRecord {
  id: string;
  name: string;
  code?: string;
  address?: string;
  city?: string;
  state?: string;
  modeOfTransport?: string;
  contactPerson?: string;
  contactPhone?: string;
  active: boolean;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface ProductRecord {
  id: string;
  name: string;
  code: string;
  description?: string;
  active: boolean;
  displayOrder: number;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface UnitRecord {
  id: string;
  name: string;
  code: string;
  active: boolean;
  displayOrder: number;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface HolidayRecord {
  id: string;
  date: string; // YYYY-MM-DD
  day: string; // e.g. Monday, Friday
  description: string;
  active: boolean;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface NonFdgProductionRecord {
  id: string;
  productName: string; // e.g. PSMA, DOPA, DOTANOC
  date: string; // YYYY-MM-DD
  day: string; // e.g. Tuesday
  notes?: string;
  active: boolean;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export type CampaignCategory = 'Launch' | 'Special Production' | 'Announcement' | 'Service Update';
export type CampaignTone = 'red' | 'amber' | 'blue' | 'green';

export interface CampaignRecord {
  id: string;
  title: string;
  message: string;
  category: CampaignCategory;
  tone: CampaignTone;
  linkLabel?: string;
  linkUrl?: string;
  documentId?: string;
  startDate?: string; // YYYY-MM-DD or ''
  endDate?: string; // YYYY-MM-DD or ''
  active: boolean;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface ClientDocumentRecord {
  id: string;
  title: string;
  description?: string;
  storageType: 'upload' | 'link';
  fileName?: string;
  mimeType?: string;
  fileSize?: number;
  chunkCount?: number;
  externalUrl?: string;
  active: boolean;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface OrderRecord {
  id: string;
  orderId: string;
  orderDate: string; // YYYY-MM-DD
  userId: string;
  userName: string;
  userMobile: string;
  userEmail?: string;
  organization?: string;
  hospitalIds?: string[];
  hospitalNames?: string[];
  totalLots: number;
  status: OrderStatus;
  idempotencyKey: string;
  cancelReason?: string;
  cancelledBy?: string;
  cancelledAt?: string;
  webhookStatus?: 'Pending' | 'Delivered' | 'Failed' | 'Disabled';
  sheetsSyncStatus?: 'Pending' | 'Synced' | 'Failed' | 'Not Configured';
  lastEventId?: string;
  submittedAtIso?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface OrderLotRecord {
  id: string;
  lotId: string;
  orderId: string;
  lotNumber: number;
  orderDate: string; // YYYY-MM-DD
  userId: string;
  userName: string;
  userMobile: string;
  hospitalId?: string;
  hospitalName?: string;
  productId: string;
  productName: string;
  quantity: number;
  unit: string;
  calibrationTime?: string; // HH:mm or ''
  status: OrderStatus;
  remarks?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface LotDraft {
  tempId: string;
  lotId?: string;
  hospitalId: string;
  hospitalName: string;
  productId: string;
  productName: string;
  quantity: string;
  unit: string;
  calibrationTime: string;
  remarks: string;
}

export interface FieldChange {
  lotLabel: string;
  field: string;
  from: string;
  to: string;
}

export interface OrderAuditLogRecord {
  id: string;
  orderId: string;
  userId: string;
  actorName: string;
  action: 'created' | 'updated' | 'cancelled' | 'status_changed';
  summary: string;
  reason?: string;
  changes?: FieldChange[];
  createdAt?: Timestamp;
}

export interface WebhookConfigRecord {
  id: string;
  eventType: WebhookEventType;
  label: string;
  url: string;
  active: boolean;
  updatedAt?: Timestamp;
}

export interface WebhookLogRecord {
  id: string;
  eventId: string;
  eventType: string;
  orderId?: string;
  targetUrl: string;
  httpStatus?: number;
  success: boolean;
  responseBody?: string;
  errorMessage?: string;
  attemptCount: number;
  payload?: Record<string, unknown>;
  createdAt?: Timestamp;
}

export interface SystemSettingsRecord {
  placementCutoff: string; // HH:mm
  updateCutoff: string; // HH:mm
  cancelCutoff: string; // HH:mm
  timezone: string;
  maxLotsPerOrder: number;
  defaultHistoryDays: number;
  allowedOrderDaysAhead: number;
  calibrationOptional: boolean;
  hospitalOptional: boolean;
  blockEditStatuses: string[];
  googleSheetId: string;
  googleSheetsWebhookUrl?: string;
  ordersSheetName: string;
  lotsSheetName: string;
  clientsSheetName?: string;
  hospitalsSheetName?: string;
  sheetsLastMasterSyncAt?: string;
  sheetsStatus: string;
  sheetsLastSyncAt: string;
  sheetsLastSyncError: string;
  updatedAt?: Timestamp;
}

export interface UnauthorizedAttemptRecord {
  id: string;
  attemptedName?: string;
  attemptedMobile?: string;
  attemptedEmail?: string;
  userId?: string;
  reason: string;
  attemptedPath?: string;
  createdAt?: Timestamp;
}

export interface AdminAuditLogRecord {
  id: string;
  action: string;
  actorUid: string;
  actorName: string;
  targetType?: string;
  targetId?: string;
  summary: string;
  createdAt?: Timestamp;
}

export interface CutoffCheckResult {
  allowed: boolean;
  reason: string;
  deadline: string;
  serverTime: {
    dateStr: string;
    timeStr: string;
    fullTimeStr: string;
    isoOffset: string;
    currentMinutes: number;
    timezone: string;
  };
  tomorrow: string;
  maxDate: string;
}

export interface ServerConfigStatus {
  ok: boolean;
  serverTime: CutoffCheckResult['serverTime'];
  env: {
    webhookSecretConfigured: boolean;
    googleSheetsWebhookConfigured: boolean;
  };
}

export type NavTab = 'dashboard' | 'place-order' | 'history' | 'non-fdg-production' | 'holidays' | 'profile' | 'admin';

export const DEFAULT_SYSTEM_SETTINGS: SystemSettingsRecord = {
  placementCutoff: '22:00',
  updateCutoff: '21:00',
  cancelCutoff: '20:00',
  timezone: 'Asia/Kolkata',
  maxLotsPerOrder: 7,
  defaultHistoryDays: 3,
  allowedOrderDaysAhead: 7,
  calibrationOptional: true,
  hospitalOptional: true,
  blockEditStatuses: ['Processing', 'Dispatched', 'Delivered', 'Cancelled', 'Rejected'],
  googleSheetId: '',
  googleSheetsWebhookUrl: '',
  ordersSheetName: 'ORDERS',
  lotsSheetName: 'ORDER LOTS',
  clientsSheetName: 'CLIENTS',
  hospitalsSheetName: 'HOSPITALS',
  sheetsLastMasterSyncAt: '',
  sheetsStatus: 'Not Configured',
  sheetsLastSyncAt: '',
  sheetsLastSyncError: '',
};

export const ORDER_STATUS_OPTIONS: OrderStatus[] = [
  'Submitted',
  'Confirmed',
  'Processing',
  'Dispatched',
  'Delivered',
  'Cancelled',
  'Rejected',
];

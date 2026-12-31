import type { Timestamp } from 'firebase/firestore';
import type { OrderStatus } from './types';

export function getZonedTodayYmd(timezone = 'Asia/Kolkata'): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export function getZonedIsoOffset(timezone = 'Asia/Kolkata'): string {
  const now = new Date();
  const dateStr = getZonedTodayYmd(timezone);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const hh = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const mm = parts.find((p) => p.type === 'minute')?.value ?? '00';
  const ss = parts.find((p) => p.type === 'second')?.value ?? '00';
  return `${dateStr}T${hh}:${mm}:${ss}${timezone === 'Asia/Kolkata' ? '+05:30' : ''}`;
}

export function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function getTomorrowYmd(timezone = 'Asia/Kolkata'): string {
  return addDaysYmd(getZonedTodayYmd(timezone), 1);
}

// Display YYYY-MM-DD as DD-MM-YYYY
export function formatDateDMY(ymd?: string | null): string {
  if (!ymd) return '—';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
  if (!match) return ymd;
  return `${match[3]}-${match[2]}-${match[1]}`;
}

export function formatTimestampIST(ts?: Timestamp | string | null, timezone = 'Asia/Kolkata'): string {
  if (!ts) return '—';
  let date: Date;
  if (typeof ts === 'string') {
    date = new Date(ts);
  } else if (typeof (ts as Timestamp).toDate === 'function') {
    date = (ts as Timestamp).toDate();
  } else {
    return '—';
  }
  if (Number.isNaN(date.getTime())) return '—';
  const d = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
  return d.replace(/\//g, '-');
}

export function formatTime12h(hhmm?: string): string {
  if (!hhmm) return '—';
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!match) return hhmm;
  const h = Number(match[1]);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${String(h12).padStart(2, '0')}:${match[2]} ${suffix}`;
}

export function generateSafeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  const stamp = Date.now().toString(36).toUpperCase();
  return `${prefix}-${stamp}-${rand}`.replace(/[^a-zA-Z0-9_\-]/g, '');
}

export function generateOrderId(orderDateYmd: string): string {
  const compact = orderDateYmd.replace(/-/g, '');
  const rand = Math.floor(1000 + Math.random() * 9000);
  const tail = Date.now().toString().slice(-3);
  return `SHJ-${compact}-${rand}${tail}`;
}

export function formatSequentialOrderId(orderDateYmd: string, sequence: number): string {
  const compact = orderDateYmd.replace(/-/g, '');
  const padded = String(Math.max(1, Math.floor(sequence))).padStart(7, '0');
  return `SHJ-${compact}-${padded}`;
}

export function generateLotId(orderId: string, lotNumber: number): string {
  return `LOT-${orderId.replace('SHJ-', '')}-${String(lotNumber).padStart(2, '0')}`;
}

export function getWeekdayName(ymd: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
}

export function diffDaysYmd(fromYmd: string, toYmd: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromYmd) || !/^\d{4}-\d{2}-\d{2}$/.test(toYmd)) return 0;
  const [y1, m1, d1] = fromYmd.split('-').map(Number);
  const [y2, m2, d2] = toYmd.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t2 - t1) / 86400000);
}

export function generateEventId(): string {
  const rand = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `EVT-${Date.now()}-${rand}`;
}

export function toWebhookDocId(eventType: string): string {
  return eventType.replace(/[^a-zA-Z0-9_\-]/g, '_');
}

export function extractGoogleSheetId(input: string): string {
  const trimmed = (input || '').trim();
  const match = /\/spreadsheets\/d\/([a-zA-Z0-9_\-]+)/.exec(trimmed);
  if (match && match[1]) return match[1];
  return trimmed.slice(0, 160);
}

export function getStatusStyle(status: OrderStatus): { text: string; bg: string; dot: string } {
  switch (status) {
    case 'Confirmed':
      return { text: 'text-emerald-800', bg: 'bg-emerald-50 border-emerald-200', dot: 'bg-emerald-600' };
    case 'Delivered':
      return { text: 'text-emerald-900', bg: 'bg-emerald-100 border-emerald-300', dot: 'bg-emerald-700' };
    case 'Processing':
      return { text: 'text-amber-800', bg: 'bg-amber-50 border-amber-200', dot: 'bg-amber-600' };
    case 'Dispatched':
      return { text: 'text-blue-800', bg: 'bg-blue-50 border-blue-200', dot: 'bg-blue-600' };
    case 'Cancelled':
    case 'Rejected':
      return { text: 'text-red-800', bg: 'bg-red-50 border-red-200', dot: 'bg-red-600' };
    case 'Submitted':
    default:
      return { text: 'text-slate-700', bg: 'bg-slate-100 border-slate-200', dot: 'bg-slate-500' };
  }
}

export function getUserStatusStyle(status: string): string {
  switch (status) {
    case 'Approved':
      return 'text-emerald-800 bg-emerald-50 border-emerald-200';
    case 'Pending':
      return 'text-amber-800 bg-amber-50 border-amber-200';
    case 'Suspended':
    case 'Rejected':
      return 'text-red-800 bg-red-50 border-red-200';
    default:
      return 'text-slate-700 bg-slate-100 border-slate-200';
  }
}

export function sanitizeMobile(val: string): string {
  return val.replace(/[^\d+\-\s]/g, '').slice(0, 20);
}

export function isValidMobile(val: string): boolean {
  const cleaned = val.trim();
  const digits = cleaned.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15 && /^[0-9+\-\s]+$/.test(cleaned);
}

export function exportToCsv(filename: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const headers = Object.keys(rows[0]);
  const escapeCell = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return `"${s.replace(/"/g, '""')}"`;
  };
  const csv = [
    headers.map(escapeCell).join(','),
    ...rows.map((r) => headers.map((h) => escapeCell(r[h])).join(',')),
  ].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function daysBetweenYmd(fromYmd: string, toYmd: string): number {
  const a = /^(\d{4})-(\d{2})-(\d{2})$/.exec((fromYmd || '').trim());
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec((toYmd || '').trim());
  if (!a || !b) return NaN;
  const tA = Date.UTC(Number(a[1]), Number(a[2]) - 1, Number(a[3]));
  const tB = Date.UTC(Number(b[1]), Number(b[2]) - 1, Number(b[3]));
  return Math.round((tB - tA) / 86_400_000);
}

export function parseHhmmMinutes(hhmm?: string): number | null {
  if (!hhmm) return null;
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

export function getZonedCurrentMinutes(timezone = 'Asia/Kolkata'): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const hh = Number(parts.find((p) => p.type === 'hour')?.value ?? '0');
    const mm = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
    return hh * 60 + mm;
  } catch {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  }
}

export function toSafeDocSlug(prefix: string, input: string): string {
  const slug = (input || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return `${prefix}-${slug || Math.random().toString(36).slice(2, 8).toUpperCase()}`;
}

export interface ClientValidityStatus {
  isAdmin: boolean;
  nocNumber: string;
  nocValidUntil: string;
  nocDaysLeft: number | null;
  nocStatus: 'valid' | 'expiring_soon' | 'expired' | 'missing';
  orderValidUntil: string;
  orderValidityDaysLeft: number | null;
  orderValidityStatus: 'valid' | 'expiring_soon' | 'expired' | 'unset';
  orderWindowStart: string;
  orderWindowEnd: string;
  withinOrderWindow: boolean;
  allowPlaceOrder: boolean;
  allowUpdateOrder: boolean;
  allowCancelOrder: boolean;
  customPlacementCutoff: string;
  customUpdateCutoff: string;
  customCancelCutoff: string;
  canPlaceOrder: boolean;
  canUpdateOrder: boolean;
  canCancelOrder: boolean;
  renewalAlertNeeded: boolean;
  blockReasons: string[];
}

export function buildClientValidityPayload(user: {
  role: string;
  aerbNocNumber?: string;
  aerbNocValidUntil?: string;
  orderValidUntil?: string;
  orderWindowStart?: string;
  orderWindowEnd?: string;
  allowPlaceOrder?: boolean;
  customPlacementCutoff?: string;
  customAllowedDaysAhead?: number | null;
  allowUpdateOrder?: boolean;
  customUpdateCutoff?: string;
  allowCancelOrder?: boolean;
  customCancelCutoff?: string;
}) {
  return {
    role: user.role,
    aerbNocNumber: user.aerbNocNumber || '',
    aerbNocValidUntil: user.aerbNocValidUntil || '',
    orderValidUntil: user.orderValidUntil || '',
    orderWindowStart: user.orderWindowStart || '',
    orderWindowEnd: user.orderWindowEnd || '',
    allowPlaceOrder: user.allowPlaceOrder !== false,
    customPlacementCutoff: user.customPlacementCutoff || '',
    customAllowedDaysAhead: user.customAllowedDaysAhead ?? null,
    allowUpdateOrder: user.allowUpdateOrder !== false,
    customUpdateCutoff: user.customUpdateCutoff || '',
    allowCancelOrder: user.allowCancelOrder !== false,
    customCancelCutoff: user.customCancelCutoff || '',
  };
}

export function evaluateClientValidity(
  user: {
    role: string;
    aerbNocNumber?: string;
    aerbNocValidUntil?: string;
    orderValidUntil?: string;
    orderWindowStart?: string;
    orderWindowEnd?: string;
    allowPlaceOrder?: boolean;
    customPlacementCutoff?: string;
    customAllowedDaysAhead?: number | null;
    allowUpdateOrder?: boolean;
    customUpdateCutoff?: string;
    allowCancelOrder?: boolean;
    customCancelCutoff?: string;
  },
  todayYmd: string,
  currentMinutes?: number
): ClientValidityStatus {
  const isAdmin = user.role === 'Admin';
  const nocNumber = (user.aerbNocNumber || '').trim();
  const nocValidUntil = (user.aerbNocValidUntil || '').trim();
  const orderValidUntil = (user.orderValidUntil || '').trim();
  const orderWindowStart = (user.orderWindowStart || '').trim();
  const orderWindowEnd = (user.orderWindowEnd || '').trim();
  const allowPlaceOrder = isAdmin || user.allowPlaceOrder !== false;
  const allowUpdateOrder = isAdmin || user.allowUpdateOrder !== false;
  const allowCancelOrder = isAdmin || user.allowCancelOrder !== false;
  const customPlacementCutoff = (user.customPlacementCutoff || '').trim();
  const customUpdateCutoff = (user.customUpdateCutoff || '').trim();
  const customCancelCutoff = (user.customCancelCutoff || '').trim();
  const blockReasons: string[] = [];

  let nocDaysLeft: number | null = null;
  let nocStatus: ClientValidityStatus['nocStatus'] = 'missing';
  if (nocNumber && /^\d{4}-\d{2}-\d{2}$/.test(nocValidUntil)) {
    const diff = daysBetweenYmd(todayYmd, nocValidUntil);
    if (!Number.isNaN(diff)) {
      nocDaysLeft = diff;
      if (diff < 0) nocStatus = 'expired';
      else if (diff <= 30) nocStatus = 'expiring_soon';
      else nocStatus = 'valid';
    }
  } else if (nocValidUntil && /^\d{4}-\d{2}-\d{2}$/.test(nocValidUntil)) {
    const diff = daysBetweenYmd(todayYmd, nocValidUntil);
    if (!Number.isNaN(diff)) nocDaysLeft = diff;
    nocStatus = 'missing';
  }

  let orderValidityDaysLeft: number | null = null;
  let orderValidityStatus: ClientValidityStatus['orderValidityStatus'] = 'unset';
  if (orderValidUntil && /^\d{4}-\d{2}-\d{2}$/.test(orderValidUntil)) {
    const diff = daysBetweenYmd(todayYmd, orderValidUntil);
    if (!Number.isNaN(diff)) {
      orderValidityDaysLeft = diff;
      if (diff < 0) orderValidityStatus = 'expired';
      else if (diff <= 30) orderValidityStatus = 'expiring_soon';
      else orderValidityStatus = 'valid';
    }
  }

  let withinOrderWindow = true;
  const startMins = parseHhmmMinutes(orderWindowStart);
  const rawEndMins = parseHhmmMinutes(orderWindowEnd);
  const endMins = rawEndMins === 0 && orderWindowEnd === '00:00' ? 1440 : rawEndMins;
  if (typeof currentMinutes === 'number' && (startMins !== null || endMins !== null)) {
    if (startMins !== null && currentMinutes < startMins) withinOrderWindow = false;
    if (endMins !== null && currentMinutes > endMins) withinOrderWindow = false;
  }

  if (!isAdmin) {
    if (!allowPlaceOrder) {
      blockReasons.push('Order placement is currently disabled for your account by Shreeji administration.');
    }
    if (!nocNumber) {
      blockReasons.push('Your AERB NOC Number is not registered yet. Contact Shreeji administration.');
    }
    if (!nocValidUntil || !/^\d{4}-\d{2}-\d{2}$/.test(nocValidUntil)) {
      blockReasons.push('Your AERB NOC validity date is not assigned yet. Contact Shreeji administration.');
    } else if (nocStatus === 'expired') {
      blockReasons.push(`Your AERB NOC expired on ${formatDateDMY(nocValidUntil)}. Please renew your NOC to place orders.`);
    }
    if (orderValidityStatus === 'expired') {
      blockReasons.push(`Your ordering validity expired on ${formatDateDMY(orderValidUntil)}. Contact Shreeji administration.`);
    }
    if (!withinOrderWindow) {
      const startLabel = orderWindowStart ? formatTime12h(orderWindowStart) : '12:00 AM';
      const endLabel = orderWindowEnd ? formatTime12h(orderWindowEnd) : '11:59 PM';
      blockReasons.push(`Your assigned order placement window is ${startLabel} – ${endLabel} IST.`);
    }
  }

  return {
    isAdmin,
    nocNumber,
    nocValidUntil,
    nocDaysLeft,
    nocStatus,
    orderValidUntil,
    orderValidityDaysLeft,
    orderValidityStatus,
    orderWindowStart,
    orderWindowEnd,
    withinOrderWindow,
    allowPlaceOrder,
    allowUpdateOrder,
    allowCancelOrder,
    customPlacementCutoff,
    customUpdateCutoff,
    customCancelCutoff,
    canPlaceOrder: isAdmin || blockReasons.length === 0,
    canUpdateOrder: isAdmin || (allowUpdateOrder && nocStatus !== 'expired' && orderValidityStatus !== 'expired'),
    canCancelOrder: isAdmin || allowCancelOrder,
    renewalAlertNeeded: !isAdmin && (nocStatus === 'expiring_soon' || nocStatus === 'expired' || nocStatus === 'missing'),
    blockReasons,
  };
}


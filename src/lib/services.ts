import {
  collection,
  doc,
  getDoc,
  getDocs,
  runTransaction,
  setDoc,
  updateDoc,
  writeBatch,
  serverTimestamp,
  query,
  where,
  limit,
} from 'firebase/firestore';
import { db, OperationType, handleFirestoreError } from './firebase';
import {
  DEFAULT_SYSTEM_SETTINGS,
  type CutoffCheckResult,
  type FieldChange,
  type HospitalRecord,
  type LotDraft,
  type OrderLotRecord,
  type OrderRecord,
  type OrderStatus,
  type ServerConfigStatus,
  type SystemSettingsRecord,
  type UserProfile,
  type UserRole,
  type UserStatus,
  type WebhookConfigRecord,
  type WebhookEventType,
} from './types';
import {
  buildClientValidityPayload,
  exportToCsv,
  formatSequentialOrderId,
  generateEventId,
  generateLotId,
  generateSafeId,
  getZonedIsoOffset,
  getZonedTodayYmd,
  toSafeDocSlug,
  toWebhookDocId,
} from './utils';

// ---------------------------------------------------------------------------
// Backend API Calls (Express server.ts)
// ---------------------------------------------------------------------------

export async function fetchServerConfigStatus(): Promise<ServerConfigStatus | null> {
  try {
    const res = await fetch('/api/config/status');
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function checkOrderCutoff(params: {
  action: 'place' | 'update' | 'cancel';
  orderDate: string;
  settings: SystemSettingsRecord;
  orderStatus?: OrderStatus;
  clientValidity?: ReturnType<typeof buildClientValidityPayload>;
}): Promise<CutoffCheckResult> {
  const { action, orderDate, settings, orderStatus = 'Submitted', clientValidity } = params;
  try {
    const res = await fetch('/api/time/check-cutoff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action,
        orderDate,
        timezone: settings.timezone || 'Asia/Kolkata',
        placementCutoff: settings.placementCutoff,
        updateCutoff: settings.updateCutoff,
        cancelCutoff: settings.cancelCutoff,
        orderStatus,
        blockEditStatuses: settings.blockEditStatuses,
        allowedOrderDaysAhead: settings.allowedOrderDaysAhead,
        clientValidity: clientValidity || null,
      }),
    });
    if (!res.ok) throw new Error('Cutoff verification unavailable');
    return await res.json();
  } catch {
    return {
      allowed: false,
      reason: 'Could not verify server cutoff time. Please retry.',
      deadline: action === 'update' ? settings.updateCutoff : action === 'cancel' ? settings.cancelCutoff : settings.placementCutoff,
      serverTime: {
        dateStr: getZonedTodayYmd(settings.timezone),
        timeStr: '00:00',
        fullTimeStr: '00:00:00',
        isoOffset: getZonedIsoOffset(settings.timezone),
        currentMinutes: 0,
        timezone: settings.timezone,
      },
      tomorrow: orderDate,
      maxDate: orderDate,
    };
  }
}

async function getWebhookConfig(eventType: WebhookEventType): Promise<WebhookConfigRecord | null> {
  try {
    const snap = await getDoc(doc(db, 'webhookConfigurations', toWebhookDocId(eventType)));
    if (!snap.exists()) return null;
    return { id: snap.id, ...(snap.data() as Omit<WebhookConfigRecord, 'id'>) };
  } catch {
    return null;
  }
}

export async function dispatchWebhookEvent(params: {
  eventType: WebhookEventType;
  orderId?: string;
  payload: Record<string, unknown>;
  overrideUrl?: string;
  logResult?: boolean;
  retries?: number;
}): Promise<{ success: boolean; status: 'Delivered' | 'Failed' | 'Disabled'; eventId: string; httpStatus?: number; errorMessage?: string; responseBody?: string }> {
  const eventId = String(params.payload.event_id || generateEventId());
  const fullPayload = { ...params.payload, event_id: eventId };

  let targetUrl = params.overrideUrl?.trim() || '';
  if (!targetUrl) {
    const cfg = await getWebhookConfig(params.eventType);
    if (!cfg || !cfg.active || !cfg.url.trim()) {
      return { success: false, status: 'Disabled', eventId };
    }
    targetUrl = cfg.url.trim();
  }

  let httpStatus = 0;
  let success = false;
  let responseBody = '';
  let errorMessage = '';
  let attemptCount = 1;

  try {
    const res = await fetch('/api/webhooks/dispatch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetUrl,
        payload: fullPayload,
        retries: Math.max(1, Math.min(3, params.retries ?? 3)),
      }),
    });
    const data = await res.json();
    success = Boolean(data.success);
    httpStatus = Number(data.httpStatus || res.status || 0);
    responseBody = String(data.responseBody || '').slice(0, 1800);
    errorMessage = String(data.errorMessage || '').slice(0, 480);
    attemptCount = Number(data.attemptCount || 1);
  } catch (err) {
    errorMessage = err instanceof Error ? err.message : 'Network error calling webhook dispatcher';
  }

  if (params.logResult !== false) {
    try {
      const logId = generateSafeId('WLG');
      await setDoc(doc(db, 'webhookLogs', logId), {
        eventId,
        eventType: params.eventType,
        orderId: params.orderId || '',
        targetUrl: targetUrl.slice(0, 500),
        httpStatus,
        success,
        responseBody,
        errorMessage,
        attemptCount,
        payload: fullPayload,
        createdAt: serverTimestamp(),
      });
    } catch {
      // Non-fatal logging error
    }
  }

  return {
    success,
    status: success ? 'Delivered' : 'Failed',
    eventId,
    httpStatus,
    errorMessage,
    responseBody,
  };
}

export async function syncOrderToGoogleSheets(params: {
  order: {
    orderId: string;
    orderDate: string;
    submittedAtIso: string;
    userName: string;
    userMobile: string;
    userEmail: string;
    organization: string;
    totalLots: number;
    status: OrderStatus;
    cancelReason?: string;
    updateStatus?: string;
  };
  lots: Array<{
    lotId: string;
    lotNumber?: number;
    hospitalId?: string;
    hospitalName: string;
    destinationCity?: string;
    modeOfTransport?: string;
    productName: string;
    quantity: number;
    unit: string;
    calibrationTime: string;
    status: OrderStatus;
    remarks: string;
    updateStatus?: string;
  }>;
  settings: SystemSettingsRecord;
  mode?: 'sync' | 'test' | 'recount';
}): Promise<{ status: 'Synced' | 'Failed' | 'Not Configured'; message: string; syncedAt?: string }> {
  const { order, lots, settings, mode = 'sync' } = params;
  const [subDate = '', subTimeRaw = ''] = (order.submittedAtIso || '').split('T');
  const subTime = subTimeRaw.slice(0, 8);
  const updateStatusVal = order.updateStatus || '';

  // Resolve registered hospital city & mode of transport in the background (runs after Firestore commit so submit stays instant)
  const hospitalCityById = new Map<string, string>();
  const hospitalCityByName = new Map<string, string>();
  const hospitalTransportById = new Map<string, string>();
  const hospitalTransportByName = new Map<string, string>();
  if (
    mode === 'sync' &&
    lots.some((l) => (!l.destinationCity || !l.modeOfTransport) && (l.hospitalId || l.hospitalName))
  ) {
    try {
      const hospSnap = await getDocs(collection(db, 'hospitals'));
      for (const d of hospSnap.docs) {
        const data = d.data() as Partial<HospitalRecord>;
        const normName = String(data.name || '').trim().replace(/\s+/g, ' ').toLowerCase();
        const city = String(data.city || '').trim();
        if (city) {
          hospitalCityById.set(d.id, city);
          if (normName) hospitalCityByName.set(normName, city);
        }
        const transport = String(data.modeOfTransport || '').trim();
        if (transport) {
          hospitalTransportById.set(d.id, transport);
          if (normName) hospitalTransportByName.set(normName, transport);
        }
      }
    } catch {
      // Non-blocking: Apps Script also falls back to the HOSPITALS sheet tab
    }
  }

  const getLotDestinationCity = (l: {
    destinationCity?: string;
    hospitalId?: string;
    hospitalName?: string;
  }): string => {
    const direct = String(l.destinationCity || '').trim();
    if (direct) return direct;
    if (l.hospitalId) {
      const byId = hospitalCityById.get(l.hospitalId);
      if (byId) return byId;
    }
    const normName = String(l.hospitalName || '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (normName) {
      const byName = hospitalCityByName.get(normName);
      if (byName) return byName;
    }
    return '';
  };

  const getLotTransportMode = (l: {
    modeOfTransport?: string;
    hospitalId?: string;
    hospitalName?: string;
  }): string => {
    const direct = String(l.modeOfTransport || '').trim();
    if (direct) return direct;
    if (l.hospitalId) {
      const byId = hospitalTransportById.get(l.hospitalId);
      if (byId) return byId;
    }
    const normName = String(l.hospitalName || '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (normName) {
      const byName = hospitalTransportByName.get(normName);
      if (byName) return byName;
    }
    return '';
  };

  try {
    const res = await fetch('/api/sheets/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        webhookUrl: settings.googleSheetsWebhookUrl || '',
        googleSheetId: settings.googleSheetId,
        ordersSheetName: settings.ordersSheetName || 'ORDERS',
        lotsSheetName: settings.lotsSheetName || 'ORDER LOTS',
        clientsSheetName: settings.clientsSheetName || 'CLIENTS',
        hospitalsSheetName: settings.hospitalsSheetName || 'HOSPITALS',
        mode,
        orderRow: {
          order_id: order.orderId,
          order_date: order.orderDate,
          submission_date: subDate,
          submission_time: subTime,
          user_name: order.userName,
          mobile_number: order.userMobile,
          email: order.userEmail,
          organization: order.organization,
          total_lots: order.totalLots,
          order_status: order.status,
          last_updated: getZonedIsoOffset(settings.timezone),
          cancellation_status: order.status === 'Cancelled' ? order.cancelReason || 'Cancelled' : '',
          update_status: updateStatusVal,
        },
        lotRows: lots.map((l, idx) => ({
          lot_id: l.lotId,
          order_id: order.orderId,
          order_date: order.orderDate,
          submission_date: subDate,
          submission_time: subTime,
          person_name: order.userName,
          mobile_number: order.userMobile,
          destination_city: getLotDestinationCity(l),
          hospital_name: l.hospitalName || 'Not specified',
          mode_of_transport: getLotTransportMode(l),
          product: l.productName,
          order_quantity: l.quantity,
          unit: l.unit,
          calibration_time: l.calibrationTime || '',
          lot_status: l.status,
          update_date: getZonedIsoOffset(settings.timezone),
          cancellation_status: l.status === 'Cancelled' ? 'Cancelled' : '',
          remarks: l.remarks || '',
          update_status: l.updateStatus !== undefined ? l.updateStatus : updateStatusVal,
          lot_number: l.lotNumber ?? idx + 1,
        })),
      }),
    });
    const data = await res.json();
    const mappedStatus: 'Synced' | 'Failed' | 'Not Configured' =
      data.status === 'Synced' ? 'Synced' : data.status === 'Not Configured' ? 'Not Configured' : 'Failed';
    return {
      status: mappedStatus,
      message: String(data.message || ''),
      syncedAt: data.syncedAt,
    };
  } catch (err) {
    return {
      status: 'Failed',
      message: err instanceof Error ? err.message : 'Sheets sync request failed.',
    };
  }
}

export interface SheetMasterSyncSummary {
  ok: boolean;
  hospitalsCreated: number;
  hospitalsUpdated: number;
  clientsCreated: number;
  clientsUpdated: number;
  warnings: string[];
  message: string;
  syncedAt?: string;
}

interface RawImportedHospital {
  name: string;
  code?: string;
  address?: string;
  city?: string;
  state?: string;
  modeOfTransport?: string;
  contactPerson?: string;
  contactPhone?: string;
  active?: boolean;
}

interface RawImportedClient {
  fullName: string;
  mobile: string;
  email?: string;
  designation?: string;
  organization?: string;
  hospitalNames?: string[];
  hospitalAddress?: string;
  city?: string;
  state?: string;
  status?: UserStatus;
  role?: UserRole;
  aerbNocNumber?: string;
  aerbNocValidUntil?: string;
  orderValidUntil?: string;
  orderWindowStart?: string;
  orderWindowEnd?: string;
  allowPlaceOrder?: boolean;
  customPlacementCutoff?: string;
  customAllowedDaysAhead?: number;
  allowUpdateOrder?: boolean;
  customUpdateCutoff?: string;
  allowCancelOrder?: boolean;
  customCancelCutoff?: string;
}

export async function syncMastersFromGoogleSheet(params: {
  admin: UserProfile;
  settings: SystemSettingsRecord;
  existingHospitals: HospitalRecord[];
  existingUsers: UserProfile[];
  fetchMode?: 'auto' | 'csv' | 'webhook' | 'csv-upload';
  clientsCsv?: string;
  hospitalsCsv?: string;
}): Promise<SheetMasterSyncSummary> {
  const {
    admin,
    settings,
    existingHospitals,
    existingUsers,
    fetchMode = 'auto',
    clientsCsv = '',
    hospitalsCsv = '',
  } = params;

  const hasAppsScriptUrl = Boolean((settings.googleSheetsWebhookUrl || '').trim());
  const effectiveMode: 'csv' | 'webhook' | 'csv-upload' =
    fetchMode === 'auto'
      ? hasAppsScriptUrl
        ? 'webhook'
        : 'csv'
      : fetchMode;

  if (!settings.googleSheetId && effectiveMode === 'csv') {
    return {
      ok: false,
      hospitalsCreated: 0,
      hospitalsUpdated: 0,
      clientsCreated: 0,
      clientsUpdated: 0,
      warnings: [],
      message: 'Configure your Google Sheet ID / URL (or Apps Script URL) first under Admin Panel → Cutoffs & Sheets.',
    };
  }

  let data: {
    success?: boolean;
    message?: string;
    hospitals?: RawImportedHospital[];
    clients?: RawImportedClient[];
    warnings?: string[];
    syncedAt?: string;
  };
  try {
    const res = await fetch('/api/sheets/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        googleSheetId: settings.googleSheetId,
        clientsSheetName: settings.clientsSheetName || 'CLIENTS',
        hospitalsSheetName: settings.hospitalsSheetName || 'HOSPITALS',
        fetchMode: effectiveMode,
        webhookUrl: settings.googleSheetsWebhookUrl || '',
        clientsCsv,
        hospitalsCsv,
      }),
    });
    data = await res.json();
    if (!res.ok || !data.success) {
      return {
        ok: false,
        hospitalsCreated: 0,
        hospitalsUpdated: 0,
        clientsCreated: 0,
        clientsUpdated: 0,
        warnings: Array.isArray(data.warnings) ? data.warnings : [],
        message: data.message || 'Could not import from Google Sheet.',
      };
    }
  } catch (err) {
    return {
      ok: false,
      hospitalsCreated: 0,
      hospitalsUpdated: 0,
      clientsCreated: 0,
      clientsUpdated: 0,
      warnings: [],
      message: err instanceof Error ? err.message : 'Network error importing Google Sheet.',
    };
  }

  const importedHospitals = Array.isArray(data.hospitals) ? data.hospitals : [];
  const importedClients = Array.isArray(data.clients) ? data.clients : [];
  const warnings = Array.isArray(data.warnings) ? data.warnings : [];

  const hospByName = new Map<string, { id: string; name: string; modeOfTransport?: string }>();
  for (const h of existingHospitals) {
    hospByName.set(h.name.trim().toLowerCase(), {
      id: h.id,
      name: h.name,
      modeOfTransport: h.modeOfTransport,
    });
  }

  const userByMobile = new Map<string, UserProfile>();
  const userByEmail = new Map<string, UserProfile>();
  for (const u of existingUsers) {
    const digits = (u.mobile || '').replace(/\D/g, '');
    if (digits) userByMobile.set(digits, u);
    if (u.email) userByEmail.set(u.email.trim().toLowerCase(), u);
  }

  let hospitalsCreated = 0;
  let hospitalsUpdated = 0;
  let clientsCreated = 0;
  let clientsUpdated = 0;

  try {
    // 1. Upsert Hospitals
    for (const h of importedHospitals) {
      const key = h.name.trim().toLowerCase();
      const match = hospByName.get(key);
      if (match) {
        const nextTransport = (h.modeOfTransport || match.modeOfTransport || '').trim().slice(0, 80);
        await updateDoc(doc(db, 'hospitals', match.id), {
          name: h.name.trim().slice(0, 160),
          code: (h.code || '').slice(0, 32),
          address: (h.address || '').slice(0, 300),
          city: (h.city || '').slice(0, 80),
          state: (h.state || '').slice(0, 80),
          modeOfTransport: nextTransport,
          contactPerson: (h.contactPerson || '').slice(0, 120),
          contactPhone: (h.contactPhone || '').slice(0, 20),
          active: h.active !== false,
          updatedAt: serverTimestamp(),
        });
        hospitalsUpdated++;
      } else {
        const id = toSafeDocSlug('HOSP', h.code || h.name);
        const safeId = hospByName.has(id.toLowerCase()) ? generateSafeId('HOSP') : id;
        const transportVal = (h.modeOfTransport || '').trim().slice(0, 80);
        await setDoc(doc(db, 'hospitals', safeId), {
          name: h.name.trim().slice(0, 160),
          code: (h.code || '').slice(0, 32),
          address: (h.address || '').slice(0, 300),
          city: (h.city || '').slice(0, 80),
          state: (h.state || '').slice(0, 80),
          modeOfTransport: transportVal,
          contactPerson: (h.contactPerson || '').slice(0, 120),
          contactPhone: (h.contactPhone || '').slice(0, 20),
          active: h.active !== false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        hospByName.set(key, {
          id: safeId,
          name: h.name.trim().slice(0, 160),
          modeOfTransport: transportVal,
        });
        hospitalsCreated++;
      }
    }

    // 2. Upsert Clients & auto-link/create assigned hospitals
    for (const c of importedClients) {
      const mobileDigits = (c.mobile || '').replace(/\D/g, '');
      const emailKey = (c.email || '').trim().toLowerCase();
      const existing = (mobileDigits && userByMobile.get(mobileDigits)) || (emailKey && userByEmail.get(emailKey)) || undefined;

      const resolvedIds: string[] = [];
      const resolvedNames: string[] = [];
      for (const hName of (c.hospitalNames || []).slice(0, 30)) {
        const trimmed = hName.trim();
        if (trimmed.length < 2) continue;
        const k = trimmed.toLowerCase();
        let entry = hospByName.get(k);
        if (!entry) {
          const newId = toSafeDocSlug('HOSP', trimmed);
          await setDoc(doc(db, 'hospitals', newId), {
            name: trimmed.slice(0, 160),
            code: '',
            address: '',
            city: (c.city || '').slice(0, 80),
            state: (c.state || '').slice(0, 80),
            contactPerson: c.fullName.slice(0, 120),
            contactPhone: c.mobile.slice(0, 20),
            active: true,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          entry = { id: newId, name: trimmed.slice(0, 160) };
          hospByName.set(k, entry);
          hospitalsCreated++;
        }
        if (!resolvedIds.includes(entry.id)) {
          resolvedIds.push(entry.id);
          resolvedNames.push(entry.name);
        }
      }

      const payload = {
        fullName: c.fullName.trim().slice(0, 120),
        mobile: c.mobile.trim().slice(0, 20),
        email: (c.email || existing?.email || '').trim().slice(0, 160),
        designation: (c.designation || existing?.designation || '').trim().slice(0, 100),
        organization: (c.organization || existing?.organization || '').trim().slice(0, 160),
        hospitalIds: resolvedIds.length > 0 ? resolvedIds : (existing?.hospitalIds || []),
        hospitalNames: resolvedNames.length > 0 ? resolvedNames : (existing?.hospitalNames || []),
        hospitalAddress: (c.hospitalAddress || existing?.hospitalAddress || '').trim().slice(0, 300),
        city: (c.city || existing?.city || '').trim().slice(0, 80),
        state: (c.state || existing?.state || '').trim().slice(0, 80),
        status: (c.status || existing?.status || 'Approved') as UserStatus,
        // Preserve existing Admin role if updating an Admin record
        role: (existing?.role === 'Admin' ? 'Admin' : c.role || existing?.role || 'Hospital User') as UserRole,
        aerbNocNumber: (c.aerbNocNumber || existing?.aerbNocNumber || '').trim().slice(0, 80),
        aerbNocValidUntil: (c.aerbNocValidUntil || existing?.aerbNocValidUntil || '').trim().slice(0, 16),
        orderValidUntil: (c.orderValidUntil || existing?.orderValidUntil || '').trim().slice(0, 16),
        orderWindowStart: (c.orderWindowStart || existing?.orderWindowStart || '').trim().slice(0, 8),
        orderWindowEnd: (c.orderWindowEnd || existing?.orderWindowEnd || '').trim().slice(0, 8),
        allowPlaceOrder: typeof c.allowPlaceOrder === 'boolean' ? c.allowPlaceOrder : (existing?.allowPlaceOrder !== false),
        customPlacementCutoff: (c.customPlacementCutoff || existing?.customPlacementCutoff || '').trim().slice(0, 8),
        customAllowedDaysAhead:
          typeof c.customAllowedDaysAhead === 'number'
            ? c.customAllowedDaysAhead
            : (existing?.customAllowedDaysAhead ?? null),
        allowUpdateOrder: typeof c.allowUpdateOrder === 'boolean' ? c.allowUpdateOrder : (existing?.allowUpdateOrder !== false),
        customUpdateCutoff: (c.customUpdateCutoff || existing?.customUpdateCutoff || '').trim().slice(0, 8),
        allowCancelOrder: typeof c.allowCancelOrder === 'boolean' ? c.allowCancelOrder : (existing?.allowCancelOrder !== false),
        customCancelCutoff: (c.customCancelCutoff || existing?.customCancelCutoff || '').trim().slice(0, 8),
        updatedAt: serverTimestamp(),
      };

      if (existing) {
        await updateDoc(doc(db, 'users', existing.uid), payload);
        clientsUpdated++;
      } else {
        const uid = toSafeDocSlug('USR', mobileDigits || c.fullName);
        await setDoc(doc(db, 'users', uid), {
          uid,
          ...payload,
          createdAt: serverTimestamp(),
        });
        userByMobile.set(mobileDigits, { uid, ...payload } as unknown as UserProfile);
        clientsCreated++;
      }
    }

    const syncedAt = data.syncedAt || getZonedIsoOffset(settings.timezone);
    await updateDoc(doc(db, 'systemSettings', 'global'), {
      sheetsLastMasterSyncAt: syncedAt,
      updatedAt: serverTimestamp(),
    });

    await logAdminAction({
      actorUid: admin.uid,
      actorName: admin.fullName,
      action: 'sheets.master_sync',
      targetType: 'systemSettings',
      targetId: 'global',
      summary: `Synced Google Sheet: ${hospitalsCreated} new / ${hospitalsUpdated} updated hospital(s), ${clientsCreated} new / ${clientsUpdated} updated client(s).`,
    });

    return {
      ok: true,
      hospitalsCreated,
      hospitalsUpdated,
      clientsCreated,
      clientsUpdated,
      warnings,
      syncedAt,
      message: `Sync complete: ${hospitalsCreated} new & ${hospitalsUpdated} updated hospital(s); ${clientsCreated} new & ${clientsUpdated} updated client(s).`,
    };
  } catch (err) {
    return {
      ok: false,
      hospitalsCreated,
      hospitalsUpdated,
      clientsCreated,
      clientsUpdated,
      warnings,
      message: err instanceof Error ? err.message : 'Failed while writing synced records to Firestore.',
    };
  }
}

export function downloadClientsSheetTemplate() {
  exportToCsv('shreeji-clients-template.csv', [
    {
      'Full Name': 'Dr. Rajesh Sharma',
      'Mobile': '9876543210',
      'Email': 'rajesh@cityhospital.com',
      'Organization': 'City Diagnostics Group',
      'Role': 'Client',
      'Status': 'Approved',
      'Hospitals': 'City Care Hospital; Metro PET Centre',
      'City': 'Mumbai',
      'State': 'Maharashtra',
      'AERB NOC Number': 'AERB/RSD/NM/2026/00123',
      'NOC Valid Until': '2027-03-31',
      'Order Valid Until': '2027-03-31',
      'Order Window Start': '08:00',
      'Order Window End': '21:00',
      'Allow Place Order': 'Yes',
      'Custom Place Cutoff': '10:00',
      'Custom Max Days Ahead': '7',
      'Allow Update Order': 'Yes',
      'Custom Update Cutoff': '18:00',
      'Allow Cancel Order': 'Yes',
      'Custom Cancel Cutoff': '17:00',
    },
  ]);
}

export async function pushHospitalsToGoogleSheet(params: {
  hospitals: Array<Pick<HospitalRecord, 'name' | 'code' | 'address' | 'city' | 'state' | 'modeOfTransport' | 'contactPerson' | 'contactPhone' | 'active'>>;
  settings: SystemSettingsRecord;
}): Promise<{ status: 'Synced' | 'Failed' | 'Not Configured'; message: string }> {
  const { hospitals, settings } = params;
  if (!hospitals.length) {
    return { status: 'Synced', message: 'No hospitals to sync.' };
  }
  const freshSettings = await resolveFreshSettings(settings);
  if (!(freshSettings.googleSheetsWebhookUrl || '').trim()) {
    return {
      status: 'Not Configured',
      message: 'Configure your Google Apps Script URL in Cutoffs & Sheets to sync hospitals automatically.',
    };
  }
  try {
    const res = await fetch('/api/sheets/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        webhookUrl: freshSettings.googleSheetsWebhookUrl || '',
        googleSheetId: freshSettings.googleSheetId,
        ordersSheetName: freshSettings.ordersSheetName || 'ORDERS',
        lotsSheetName: freshSettings.lotsSheetName || 'ORDER LOTS',
        clientsSheetName: freshSettings.clientsSheetName || 'CLIENTS',
        hospitalsSheetName: freshSettings.hospitalsSheetName || 'HOSPITALS',
        mode: 'push_hospitals',
        hospitalRows: hospitals.map((h) => ({
          name: h.name,
          code: h.code || '',
          address: h.address || '',
          city: h.city || '',
          state: h.state || '',
          mode_of_transport: h.modeOfTransport || '',
          contact_person: h.contactPerson || '',
          contact_phone: h.contactPhone || '',
          active: h.active !== false,
        })),
      }),
    });
    const data = await res.json();
    const mappedStatus: 'Synced' | 'Failed' | 'Not Configured' =
      data.status === 'Synced' ? 'Synced' : data.status === 'Not Configured' ? 'Not Configured' : 'Failed';
    return {
      status: mappedStatus,
      message: String(data.message || (mappedStatus === 'Synced' ? 'Hospitals synced to Google Sheet.' : 'Google Sheet hospital sync failed.')),
    };
  } catch (err) {
    return {
      status: 'Failed',
      message: err instanceof Error ? err.message : 'Failed to sync hospitals to Google Sheet.',
    };
  }
}

export function downloadHospitalsSheetTemplate() {
  exportToCsv('shreeji-hospitals-template.csv', [
    {
      'Hospital Name': 'City Care Hospital',
      'Code': 'CCH',
      'Address': 'MG Road, Sector 4',
      'City': 'Mumbai',
      'State': 'Maharashtra',
      'Mode of Transport': 'By Air',
      'Contact Person': 'Dr. Rajesh Sharma',
      'Contact Phone': '9876543210',
      'Active': 'TRUE',
    },
  ]);
}

// ---------------------------------------------------------------------------
// Admin Audit & Unauthorized Access Helpers
// ---------------------------------------------------------------------------

export async function logAdminAction(params: {
  actorUid: string;
  actorName: string;
  action: string;
  targetType?: string;
  targetId?: string;
  summary: string;
}) {
  try {
    const logId = generateSafeId('AUD');
    await setDoc(doc(db, 'adminAuditLogs', logId), {
      action: params.action.slice(0, 80),
      actorUid: params.actorUid,
      actorName: params.actorName.slice(0, 120),
      targetType: (params.targetType || '').slice(0, 60),
      targetId: (params.targetId || '').slice(0, 128),
      summary: params.summary.slice(0, 400),
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking audit log
  }
}

export async function recordUnauthorizedAttempt(params: {
  attemptedName?: string;
  attemptedMobile?: string;
  attemptedEmail?: string;
  userId?: string;
  reason: string;
  attemptedPath?: string;
}) {
  const attemptId = generateSafeId('UNA');
  try {
    await setDoc(doc(db, 'unauthorizedAttempts', attemptId), {
      attemptedName: (params.attemptedName || '').slice(0, 120),
      attemptedMobile: (params.attemptedMobile || '').slice(0, 24),
      attemptedEmail: (params.attemptedEmail || '').slice(0, 160),
      userId: (params.userId || '').slice(0, 128),
      reason: params.reason.slice(0, 300),
      attemptedPath: (params.attemptedPath || 'place-order').slice(0, 100),
      createdAt: serverTimestamp(),
    });
  } catch {
    // Continue to notify webhook if configured
  }

  // Trigger unauthorized.access webhook non-blocking
  void dispatchWebhookEvent({
    eventType: 'unauthorized.access',
    logResult: false,
    payload: {
      event: 'unauthorized.access',
      event_id: generateEventId(),
      timestamp: getZonedIsoOffset('Asia/Kolkata'),
      timezone: 'Asia/Kolkata',
      attempt: {
        name: params.attemptedName || null,
        mobile: params.attemptedMobile || null,
        email: params.attemptedEmail || null,
        user_id: params.userId || null,
        reason: params.reason,
        attempted_path: params.attemptedPath || 'place-order',
      },
    },
  });
}

// ---------------------------------------------------------------------------
// Initial Master Data Bootstrap (Runs strictly once for Admin on empty DB)
// ---------------------------------------------------------------------------

export async function ensureInitialMasterData(adminUid: string, adminName: string) {
  const settingsRef = doc(db, 'systemSettings', 'global');
  let settingsSnap;
  try {
    settingsSnap = await getDoc(settingsRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'systemSettings/global');
  }

  if (settingsSnap.exists()) return;

  const batch = writeBatch(db);
  batch.set(settingsRef, {
    ...DEFAULT_SYSTEM_SETTINGS,
    updatedAt: serverTimestamp(),
  });

  const initialProducts = [
    { id: 'f18-fdg', name: 'F-18 FDG', code: 'FDG', description: 'Fluorodeoxyglucose (18F) for PET-CT oncology, neurology & cardiology imaging', displayOrder: 1 },
    { id: 'psma', name: 'PSMA', code: 'PSMA', description: 'Prostate-specific membrane antigen tracer', displayOrder: 2 },
    { id: 'dopa', name: 'DOPA', code: 'DOPA', description: '18F-DOPA radiotracer', displayOrder: 3 },
    { id: 'fdopa', name: 'FDOPA', code: 'FDOPA', description: 'Fluorodopa imaging agent', displayOrder: 4 },
    { id: 'fapi', name: 'FAPI', code: 'FAPI', description: 'Fibroblast activation protein inhibitor tracer', displayOrder: 5 },
    { id: 'fes', name: 'FES', code: 'FES', description: 'Fluoroestradiol PET radiotracer', displayOrder: 6 },
    { id: 'fmiso', name: 'FMISO', code: 'FMISO', description: 'Fluoromisonidazole hypoxia imaging tracer', displayOrder: 7 },
    { id: 'nota', name: 'NOTA', code: 'NOTA', description: 'NOTA-conjugated radiopharmaceutical', displayOrder: 8 },
  ];

  for (const p of initialProducts) {
    batch.set(doc(db, 'products', p.id), {
      name: p.name,
      code: p.code,
      description: p.description,
      active: true,
      displayOrder: p.displayOrder,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  const initialUnits = [
    { id: 'dose', name: 'Dose', code: 'DOSE', displayOrder: 1 },
    { id: 'mci', name: 'mCi', code: 'MCI', displayOrder: 2 },
  ];
  for (const u of initialUnits) {
    batch.set(doc(db, 'units', u.id), {
      name: u.name,
      code: u.code,
      active: true,
      displayOrder: u.displayOrder,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  const webhookSlots: Array<{ id: WebhookEventType; label: string }> = [
    { id: 'order.created', label: 'Order Submission Webhook' },
    { id: 'order.updated', label: 'Order Update Webhook' },
    { id: 'order.cancelled', label: 'Order Cancellation Webhook' },
    { id: 'unauthorized.access', label: 'Unauthorized Access Alert Webhook' },
    { id: 'order.reminder', label: 'Order Reminder Webhook (Optional)' },
  ];
  for (const slot of webhookSlots) {
    batch.set(doc(db, 'webhookConfigurations', toWebhookDocId(slot.id)), {
      eventType: slot.id,
      label: slot.label,
      url: '',
      active: false,
      updatedAt: serverTimestamp(),
    });
  }

  try {
    await batch.commit();
    await logAdminAction({
      actorUid: adminUid,
      actorName: adminName,
      action: 'system.initialized',
      targetType: 'systemSettings',
      targetId: 'global',
      summary: 'Initialized default products (8), units (Dose, mCi), cutoffs (Asia/Kolkata), and n8n webhook slots.',
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'systemSettings/global');
  }
}

// ---------------------------------------------------------------------------
// Order Submission, Update, Cancellation (Atomic Batch + Webhooks + Sheets)
// ---------------------------------------------------------------------------

async function resolveFreshSettings(fallback: SystemSettingsRecord): Promise<SystemSettingsRecord> {
  try {
    const snap = await getDoc(doc(db, 'systemSettings', 'global'));
    if (snap.exists()) {
      return { ...fallback, ...(snap.data() as Partial<SystemSettingsRecord>) };
    }
  } catch {
    // Fall back to caller-supplied settings if read fails
  }
  return fallback;
}

export interface SubmitOrderResult {
  orderId: string;
  eventId: string;
  lots: Array<{
    lotId: string;
    hospitalName: string;
    productName: string;
    quantity: number;
    unit: string;
    calibrationTime: string;
    remarks?: string;
  }>;
  webhookStatus: 'Pending' | 'Delivered' | 'Failed' | 'Disabled';
  sheetsSyncStatus: 'Pending' | 'Synced' | 'Failed' | 'Not Configured';
  sheetsSyncMessage?: string;
  submittedAtIso: string;
}

export async function submitOrderWithLots(params: {
  user: UserProfile;
  orderDate: string; // YYYY-MM-DD
  lots: LotDraft[];
  idempotencyKey: string;
  settings: SystemSettingsRecord;
  onSyncComplete?: (status: {
    orderId: string;
    webhookStatus: 'Delivered' | 'Failed' | 'Disabled';
    sheetsSyncStatus: 'Synced' | 'Failed' | 'Not Configured';
    sheetsSyncMessage?: string;
  }) => void;
}): Promise<SubmitOrderResult> {
  const { user, orderDate, lots, idempotencyKey, settings, onSyncComplete } = params;

  // Run idempotency deduplication check and server cutoff verification in parallel
  const [dupResult, cutoff] = await Promise.all([
    getDoc(doc(db, 'idempotencyKeys', idempotencyKey)).catch(() => null),
    checkOrderCutoff({
      action: 'place',
      orderDate,
      settings,
      clientValidity: buildClientValidityPayload(user),
    }),
  ]);
  if (dupResult && dupResult.exists()) {
    throw new Error('This order submission has already been processed.');
  }
  if (!cutoff.allowed) {
    throw new Error(cutoff.reason);
  }

  const eventId = generateEventId();
  const auditId = generateSafeId('OAL');
  const submittedAtIso = cutoff.serverTime.isoOffset || getZonedIsoOffset(settings.timezone);

  const uniqueHospitalIds = Array.from(new Set(lots.map((l) => l.hospitalId).filter(Boolean))).slice(0, 7);
  const uniqueHospitalNames = Array.from(new Set(lots.map((l) => l.hospitalName).filter(Boolean))).slice(0, 7);

  let orderId = '';
  let savedLots: Array<{
    lotId: string;
    lotNumber: number;
    hospitalName: string;
    productName: string;
    quantity: number;
    unit: string;
    calibrationTime: string;
    remarks: string;
    status: OrderStatus;
  }> = [];

  try {
    const txResult = await runTransaction(db, async (tx) => {
      const counterRef = doc(db, 'counters', 'orders');
      const counterSnap = await tx.get(counterRef);
      const currentLast = counterSnap.exists() ? Number(counterSnap.data().lastNumber || 0) : 0;
      const nextNumber = Number.isFinite(currentLast) && currentLast >= 0 ? Math.floor(currentLast) + 1 : 1;
      const nextOrderId = formatSequentialOrderId(orderDate, nextNumber);

      if (counterSnap.exists()) {
        tx.update(counterRef, {
          lastNumber: nextNumber,
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.set(counterRef, {
          lastNumber: nextNumber,
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(doc(db, 'idempotencyKeys', idempotencyKey), {
        orderId: nextOrderId,
        userId: user.uid,
        createdAt: serverTimestamp(),
      });

      tx.set(doc(db, 'orders', nextOrderId), {
        orderId: nextOrderId,
        orderDate,
        userId: user.uid,
        userName: user.fullName,
        userMobile: user.mobile,
        userEmail: user.email || '',
        organization: user.organization || '',
        hospitalIds: uniqueHospitalIds,
        hospitalNames: uniqueHospitalNames,
        totalLots: lots.length,
        status: 'Submitted',
        idempotencyKey,
        webhookStatus: 'Pending',
        sheetsSyncStatus: 'Pending',
        lastEventId: eventId,
        submittedAtIso,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const txLots = lots.map((lot, idx) => {
        const lotNumber = idx + 1;
        const lotId = generateLotId(nextOrderId, lotNumber);
        const qty = Number(lot.quantity);
        tx.set(doc(db, 'orderLots', lotId), {
          lotId,
          orderId: nextOrderId,
          lotNumber,
          orderDate,
          userId: user.uid,
          userName: user.fullName,
          userMobile: user.mobile,
          hospitalId: lot.hospitalId || '',
          hospitalName: lot.hospitalName || '',
          productId: lot.productId,
          productName: lot.productName,
          quantity: qty,
          unit: lot.unit,
          calibrationTime: lot.calibrationTime || '',
          status: 'Submitted',
          remarks: (lot.remarks || '').slice(0, 300),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return {
          lotId,
          lotNumber,
          hospitalName: lot.hospitalName || '',
          productName: lot.productName,
          quantity: qty,
          unit: lot.unit,
          calibrationTime: lot.calibrationTime || '',
          remarks: (lot.remarks || '').slice(0, 300),
          status: 'Submitted' as OrderStatus,
        };
      });

      tx.set(doc(db, 'orderAuditLogs', auditId), {
        orderId: nextOrderId,
        userId: user.uid,
        actorName: user.fullName,
        action: 'created',
        summary: `Submitted ${lots.length} lot(s) for ${orderDate}.`,
        createdAt: serverTimestamp(),
      });

      return { orderId: nextOrderId, savedLots: txLots };
    });

    orderId = txResult.orderId;
    savedLots = txResult.savedLots;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'orders');
  }

  // Build exact n8n JSON payload specified in prompt
  const webhookPayload = {
    event: 'order.created',
    event_id: eventId,
    order_id: orderId,
    order_date: orderDate,
    submitted_at: submittedAtIso,
    timezone: settings.timezone || 'Asia/Kolkata',
    user: {
      user_id: user.uid,
      name: user.fullName,
      mobile: user.mobile,
      email: user.email || '',
      organization: user.organization || '',
    },
    total_lots: savedLots.length,
    lots: savedLots.map((l) => ({
      lot_id: l.lotId,
      hospital_name: l.hospitalName || null,
      product: l.productName,
      quantity: l.quantity,
      unit: l.unit,
      calibration_time: l.calibrationTime || null,
      remarks: l.remarks || null,
      status: 'Submitted',
    })),
  };

  // Run webhook and Google Sheets sync in the background so order confirmation is instant
  void (async () => {
    try {
      const freshSettings = await resolveFreshSettings(settings);
      const [whResult, sheetsResult] = await Promise.all([
        dispatchWebhookEvent({ eventType: 'order.created', orderId, payload: webhookPayload }),
        syncOrderToGoogleSheets({
          order: {
            orderId,
            orderDate,
            submittedAtIso,
            userName: user.fullName,
            userMobile: user.mobile,
            userEmail: user.email || '',
            organization: user.organization || '',
            totalLots: savedLots.length,
            status: 'Submitted',
          },
          lots: savedLots,
          settings: freshSettings,
        }),
      ]);

      try {
        await updateDoc(doc(db, 'orders', orderId), {
          webhookStatus: whResult.status,
          sheetsSyncStatus: sheetsResult.status,
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Best-effort status badge update
      }

      onSyncComplete?.({
        orderId,
        webhookStatus: whResult.status,
        sheetsSyncStatus: sheetsResult.status,
        sheetsSyncMessage: sheetsResult.message,
      });
    } catch {
      // Never throw unhandled rejections from background sync
    }
  })();

  return {
    orderId,
    eventId,
    lots: savedLots,
    webhookStatus: 'Pending',
    sheetsSyncStatus: 'Pending',
    submittedAtIso,
  };
}

export async function updateOrderWithLots(params: {
  user: UserProfile;
  order: OrderRecord;
  originalLots: OrderLotRecord[];
  updatedLots: LotDraft[];
  changes: FieldChange[];
  settings: SystemSettingsRecord;
  onSyncComplete?: () => void;
}): Promise<{ webhookStatus: 'Pending' | 'Delivered' | 'Failed' | 'Disabled'; sheetsSyncStatus: 'Pending' | 'Synced' | 'Failed' | 'Not Configured' }> {
  const { user, order, originalLots, updatedLots, changes, settings, onSyncComplete } = params;

  const isAdminUser = user.role === 'Admin';
  if (!isAdminUser) {
    const cutoff = await checkOrderCutoff({
      action: 'update',
      orderDate: order.orderDate,
      settings,
      orderStatus: order.status,
      clientValidity: buildClientValidityPayload(user),
    });
    if (!cutoff.allowed) {
      throw new Error(cutoff.reason);
    }
  }

  const eventId = generateEventId();
  const updatedIso = getZonedIsoOffset(settings.timezone);
  const uniqueHospitalIds = Array.from(new Set(updatedLots.map((l) => l.hospitalId).filter(Boolean))).slice(0, 7);
  const uniqueHospitalNames = Array.from(new Set(updatedLots.map((l) => l.hospitalName).filter(Boolean))).slice(0, 7);

  const batch = writeBatch(db);
  const keptLotIds = new Set<string>();

  const finalLots = updatedLots.map((draft, idx) => {
    const lotNumber = idx + 1;
    const lotId = draft.lotId || generateLotId(order.orderId, lotNumber + originalLots.length);
    keptLotIds.add(lotId);
    const existing = originalLots.find((ol) => ol.lotId === lotId);
    const qty = Number(draft.quantity);

    if (existing) {
      batch.update(doc(db, 'orderLots', lotId), {
        lotNumber,
        orderDate: order.orderDate,
        hospitalId: draft.hospitalId || '',
        hospitalName: draft.hospitalName || '',
        productId: draft.productId,
        productName: draft.productName,
        quantity: qty,
        unit: draft.unit,
        calibrationTime: draft.calibrationTime || '',
        remarks: (draft.remarks || '').slice(0, 300),
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(doc(db, 'orderLots', lotId), {
        lotId,
        orderId: order.orderId,
        lotNumber,
        orderDate: order.orderDate,
        userId: order.userId,
        userName: order.userName,
        userMobile: order.userMobile,
        hospitalId: draft.hospitalId || '',
        hospitalName: draft.hospitalName || '',
        productId: draft.productId,
        productName: draft.productName,
        quantity: qty,
        unit: draft.unit,
        calibrationTime: draft.calibrationTime || '',
        status: order.status === 'Confirmed' && isAdminUser ? 'Confirmed' : 'Submitted',
        remarks: (draft.remarks || '').slice(0, 300),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    const isLotChanged =
      !existing ||
      (existing.hospitalId || '') !== (draft.hospitalId || '') ||
      (existing.hospitalName || '') !== (draft.hospitalName || '') ||
      (existing.productId || '') !== (draft.productId || '') ||
      (existing.productName || '') !== (draft.productName || '') ||
      Number(existing.quantity) !== qty ||
      (existing.unit || '') !== (draft.unit || '') ||
      (existing.calibrationTime || '') !== (draft.calibrationTime || '') ||
      (existing.remarks || '').trim() !== (draft.remarks || '').trim();

    return {
      lotId,
      lotNumber,
      hospitalName: draft.hospitalName || '',
      productName: draft.productName,
      quantity: qty,
      unit: draft.unit,
      calibrationTime: draft.calibrationTime || '',
      status: existing?.status || ('Submitted' as OrderStatus),
      remarks: (draft.remarks || '').slice(0, 300),
      updateStatus: isLotChanged ? 'Updated' : '',
    };
  });

  // Delete removed lots
  for (const ol of originalLots) {
    if (!keptLotIds.has(ol.lotId)) {
      batch.delete(doc(db, 'orderLots', ol.lotId));
    }
  }

  batch.update(doc(db, 'orders', order.orderId), {
    hospitalIds: uniqueHospitalIds,
    hospitalNames: uniqueHospitalNames,
    totalLots: updatedLots.length,
    lastEventId: eventId,
    updatedAt: serverTimestamp(),
  });

  batch.set(doc(db, 'orderAuditLogs', generateSafeId('OAL')), {
    orderId: order.orderId,
    userId: user.uid,
    actorName: user.fullName,
    action: 'updated',
    summary: `Updated order (${changes.length} field change(s), ${updatedLots.length} lot(s)).`,
    changes: changes.slice(0, 30),
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `orders/${order.orderId}`);
  }

  const webhookPayload = {
    event: 'order.updated',
    event_id: eventId,
    order_id: order.orderId,
    order_date: order.orderDate,
    updated_at: updatedIso,
    updated_by: user.fullName,
    timezone: settings.timezone || 'Asia/Kolkata',
    user: {
      user_id: order.userId,
      name: order.userName,
      mobile: order.userMobile,
      email: order.userEmail || '',
      organization: order.organization || '',
    },
    previous_lots: originalLots.map((l) => ({
      lot_id: l.lotId,
      hospital_name: l.hospitalName || null,
      product: l.productName,
      quantity: l.quantity,
      unit: l.unit,
      calibration_time: l.calibrationTime || null,
      remarks: l.remarks || null,
      status: l.status,
    })),
    lots: finalLots.map((l) => ({
      lot_id: l.lotId,
      hospital_name: l.hospitalName || null,
      product: l.productName,
      quantity: l.quantity,
      unit: l.unit,
      calibration_time: l.calibrationTime || null,
      remarks: l.remarks || null,
      status: l.status,
    })),
    changes,
  };

  // Run webhook and Google Sheets sync in the background so saving edits is instant
  void (async () => {
    try {
      const freshSettings = await resolveFreshSettings(settings);
      const [whResult, sheetsResult] = await Promise.all([
        dispatchWebhookEvent({ eventType: 'order.updated', orderId: order.orderId, payload: webhookPayload }),
        syncOrderToGoogleSheets({
          order: {
            orderId: order.orderId,
            orderDate: order.orderDate,
            submittedAtIso: order.submittedAtIso || updatedIso,
            userName: order.userName,
            userMobile: order.userMobile,
            userEmail: order.userEmail || '',
            organization: order.organization || '',
            totalLots: finalLots.length,
            status: order.status,
            updateStatus: 'Updated',
          },
          lots: finalLots,
          settings: freshSettings,
        }),
      ]);

      try {
        await updateDoc(doc(db, 'orders', order.orderId), {
          webhookStatus: whResult.status,
          sheetsSyncStatus: sheetsResult.status,
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Non-blocking
      }

      onSyncComplete?.();
    } catch {
      // Never throw unhandled rejections from background sync
    }
  })();

  return { webhookStatus: 'Pending', sheetsSyncStatus: 'Pending' };
}

export async function cancelOrderWithLots(params: {
  user: UserProfile;
  order: OrderRecord;
  lots: OrderLotRecord[];
  reason: string;
  settings: SystemSettingsRecord;
  onSyncComplete?: () => void;
}): Promise<{ webhookStatus: 'Pending' | 'Delivered' | 'Failed' | 'Disabled'; sheetsSyncStatus: 'Pending' | 'Synced' | 'Failed' | 'Not Configured' }> {
  const { user, order, lots, reason, settings, onSyncComplete } = params;
  const isAdminUser = user.role === 'Admin';

  if (!isAdminUser) {
    const cutoff = await checkOrderCutoff({
      action: 'cancel',
      orderDate: order.orderDate,
      settings,
      orderStatus: order.status,
      clientValidity: buildClientValidityPayload(user),
    });
    if (!cutoff.allowed) {
      throw new Error(cutoff.reason);
    }
  }

  const eventId = generateEventId();
  const cancelledIso = getZonedIsoOffset(settings.timezone);
  const batch = writeBatch(db);

  batch.update(doc(db, 'orders', order.orderId), {
    status: 'Cancelled',
    cancelReason: reason.slice(0, 300),
    cancelledBy: user.fullName,
    cancelledAt: cancelledIso,
    lastEventId: eventId,
    updatedAt: serverTimestamp(),
  });

  for (const lot of lots) {
    batch.update(doc(db, 'orderLots', lot.lotId), {
      status: 'Cancelled',
      updatedAt: serverTimestamp(),
    });
  }

  batch.set(doc(db, 'orderAuditLogs', generateSafeId('OAL')), {
    orderId: order.orderId,
    userId: user.uid,
    actorName: user.fullName,
    action: 'cancelled',
    summary: `Cancelled order (${lots.length} lot(s)).`,
    reason: reason.slice(0, 300),
    createdAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `orders/${order.orderId}`);
  }

  const webhookPayload = {
    event: 'order.cancelled',
    event_id: eventId,
    order_id: order.orderId,
    order_date: order.orderDate,
    cancelled_at: cancelledIso,
    cancelled_by: user.fullName,
    cancellation_reason: reason || null,
    timezone: settings.timezone || 'Asia/Kolkata',
    user: {
      user_id: order.userId,
      name: order.userName,
      mobile: order.userMobile,
      email: order.userEmail || '',
      organization: order.organization || '',
    },
    hospitals: order.hospitalNames || [],
    lots: lots.map((l) => ({
      lot_id: l.lotId,
      hospital_name: l.hospitalName || null,
      product: l.productName,
      quantity: l.quantity,
      unit: l.unit,
      calibration_time: l.calibrationTime || null,
      remarks: l.remarks || null,
      status: 'Cancelled',
    })),
  };

  // Run webhook and Google Sheets sync in the background so cancelling is instant
  void (async () => {
    try {
      const freshSettings = await resolveFreshSettings(settings);
      const [whResult, sheetsResult] = await Promise.all([
        dispatchWebhookEvent({ eventType: 'order.cancelled', orderId: order.orderId, payload: webhookPayload }),
        syncOrderToGoogleSheets({
          order: {
            orderId: order.orderId,
            orderDate: order.orderDate,
            submittedAtIso: order.submittedAtIso || cancelledIso,
            userName: order.userName,
            userMobile: order.userMobile,
            userEmail: order.userEmail || '',
            organization: order.organization || '',
            totalLots: lots.length,
            status: 'Cancelled',
            cancelReason: reason,
          },
          lots: lots.map((l, idx) => ({
            lotId: l.lotId,
            lotNumber: l.lotNumber || idx + 1,
            hospitalId: l.hospitalId,
            hospitalName: l.hospitalName || '',
            productName: l.productName,
            quantity: l.quantity,
            unit: l.unit,
            calibrationTime: l.calibrationTime || '',
            status: 'Cancelled',
            remarks: l.remarks || '',
          })),
          settings: freshSettings,
        }),
      ]);

      try {
        await updateDoc(doc(db, 'orders', order.orderId), {
          webhookStatus: whResult.status,
          sheetsSyncStatus: sheetsResult.status,
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Non-blocking
      }

      onSyncComplete?.();
    } catch {
      // Never throw unhandled rejections from background sync
    }
  })();

  return { webhookStatus: 'Pending', sheetsSyncStatus: 'Pending' };
}

export async function retryOrderSheetsSync(params: {
  order: OrderRecord;
  lots: OrderLotRecord[];
  settings: SystemSettingsRecord;
}): Promise<{ status: 'Synced' | 'Failed' | 'Not Configured'; message: string }> {
  const { order, lots, settings } = params;
  const freshSettings = await resolveFreshSettings(settings);
  const res = await syncOrderToGoogleSheets({
    order: {
      orderId: order.orderId,
      orderDate: order.orderDate,
      submittedAtIso: order.submittedAtIso || getZonedIsoOffset(freshSettings.timezone),
      userName: order.userName,
      userMobile: order.userMobile,
      userEmail: order.userEmail || '',
      organization: order.organization || '',
      totalLots: lots.length || order.totalLots,
      status: order.status,
      cancelReason: order.cancelReason,
    },
    lots: lots.map((l, idx) => ({
      lotId: l.lotId,
      lotNumber: l.lotNumber || idx + 1,
      hospitalId: l.hospitalId,
      hospitalName: l.hospitalName || '',
      productName: l.productName,
      quantity: l.quantity,
      unit: l.unit,
      calibrationTime: l.calibrationTime || '',
      status: l.status,
      remarks: l.remarks || '',
    })),
    settings: freshSettings,
    mode: 'sync',
  });

  try {
    await updateDoc(doc(db, 'orders', order.orderId), {
      sheetsSyncStatus: res.status,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Best-effort status badge update
  }

  return { status: res.status, message: res.message };
}

export async function adminChangeOrderStatus(params: {
  admin: UserProfile;
  order: OrderRecord;
  lots: OrderLotRecord[];
  newStatus: OrderStatus;
}) {
  const { admin, order, lots, newStatus } = params;
  const batch = writeBatch(db);
  batch.update(doc(db, 'orders', order.orderId), {
    status: newStatus,
    updatedAt: serverTimestamp(),
  });
  for (const lot of lots) {
    batch.update(doc(db, 'orderLots', lot.lotId), {
      status: newStatus,
      updatedAt: serverTimestamp(),
    });
  }
  batch.set(doc(db, 'orderAuditLogs', generateSafeId('OAL')), {
    orderId: order.orderId,
    userId: admin.uid,
    actorName: admin.fullName,
    action: 'status_changed',
    summary: `Status changed from ${order.status} to ${newStatus}.`,
    createdAt: serverTimestamp(),
  });
  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `orders/${order.orderId}`);
  }
}

export async function fetchAuthorizedOrdersAndLots(params: {
  user: UserProfile;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
  isAdmin: boolean;
}): Promise<{ orders: OrderRecord[]; lots: OrderLotRecord[] }> {
  const { user, startDate, endDate, isAdmin } = params;
  try {
    const ordersMap = new Map<string, OrderRecord>();
    const lotsMap = new Map<string, OrderLotRecord>();

    if (isAdmin) {
      const oq = query(
        collection(db, 'orders'),
        where('orderDate', '>=', startDate),
        where('orderDate', '<=', endDate),
        limit(300)
      );
      const lq = query(
        collection(db, 'orderLots'),
        where('orderDate', '>=', startDate),
        where('orderDate', '<=', endDate),
        limit(1000)
      );
      const [os, ls] = await Promise.all([getDocs(oq), getDocs(lq)]);
      os.forEach((d) => ordersMap.set(d.id, { id: d.id, ...(d.data() as Omit<OrderRecord, 'id'>) }));
      ls.forEach((d) => lotsMap.set(d.id, { id: d.id, ...(d.data() as Omit<OrderLotRecord, 'id'>) }));
    } else {
      // Query user's own orders & lots
      const ownOrdersQ = query(
        collection(db, 'orders'),
        where('userId', '==', user.uid),
        limit(200)
      );
      const ownLotsQ = query(
        collection(db, 'orderLots'),
        where('userId', '==', user.uid),
        limit(600)
      );
      const queries: Promise<void>[] = [
        getDocs(ownOrdersQ).then((snap) => {
          snap.forEach((d) => {
            const data = { id: d.id, ...(d.data() as Omit<OrderRecord, 'id'>) };
            if (data.orderDate >= startDate && data.orderDate <= endDate) ordersMap.set(d.id, data);
          });
        }),
        getDocs(ownLotsQ).then((snap) => {
          snap.forEach((d) => {
            const data = { id: d.id, ...(d.data() as Omit<OrderLotRecord, 'id'>) };
            if (data.orderDate >= startDate && data.orderDate <= endDate) lotsMap.set(d.id, data);
          });
        }),
      ];

      // Also load lots scoped strictly to assigned hospitalIds (if any)
      const hIds = (user.hospitalIds || []).filter(Boolean).slice(0, 10);
      if (hIds.length > 0) {
        const hLotsQ = query(
          collection(db, 'orderLots'),
          where('hospitalId', 'in', hIds),
          limit(400)
        );
        const hOrdersQ = query(
          collection(db, 'orders'),
          where('hospitalIds', 'array-contains-any', hIds),
          limit(200)
        );
        queries.push(
          getDocs(hLotsQ).then((snap) => {
            snap.forEach((d) => {
              const data = { id: d.id, ...(d.data() as Omit<OrderLotRecord, 'id'>) };
              if (data.orderDate >= startDate && data.orderDate <= endDate) lotsMap.set(d.id, data);
            });
          }),
          getDocs(hOrdersQ).then((snap) => {
            snap.forEach((d) => {
              const data = { id: d.id, ...(d.data() as Omit<OrderRecord, 'id'>) };
              if (data.orderDate >= startDate && data.orderDate <= endDate) ordersMap.set(d.id, data);
            });
          })
        );
      }

      await Promise.all(queries);
    }

    const orders = Array.from(ordersMap.values()).sort((a, b) =>
      (b.submittedAtIso || b.orderDate).localeCompare(a.submittedAtIso || a.orderDate)
    );
    const lots = Array.from(lotsMap.values()).sort((a, b) => a.lotNumber - b.lotNumber);
    return { orders, lots };
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'orders');
  }
}

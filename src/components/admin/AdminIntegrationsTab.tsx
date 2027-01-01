import { useEffect, useRef, useState } from 'react';
import { doc, setDoc, serverTimestamp } from 'firebase/firestore';
import {
  Save,
  Play,
  RotateCw,
  Download,
  CheckCircle2,
  AlertCircle,
  Database,
  RefreshCcw,
  Copy,
  Check,
  Code2,
  Upload,
} from 'lucide-react';
import {
  db,
  DEFAULT_FIREBASE_META,
  FIREBASE_META,
  resetCustomFirebaseConfig,
  saveCustomFirebaseConfig,
  testTargetFirebaseConnection,
  type CustomFirebaseConfig,
} from '../../lib/firebase';
import type {
  HospitalRecord,
  ServerConfigStatus,
  SystemSettingsRecord,
  UserProfile,
  WebhookConfigRecord,
  WebhookLogRecord,
} from '../../lib/types';
import {
  dispatchWebhookEvent,
  downloadClientsSheetTemplate,
  downloadHospitalsSheetTemplate,
  logAdminAction,
  syncMastersFromGoogleSheet,
  syncOrderToGoogleSheets,
} from '../../lib/services';
import { extractGoogleSheetId, formatTimestampIST, generateEventId, getZonedIsoOffset, toWebhookDocId } from '../../lib/utils';
import { TimeInput24h } from '../TimeInput24h';

interface AdminIntegrationsTabProps {
  mode: 'settings' | 'webhooks';
  admin: UserProfile;
  settings: SystemSettingsRecord;
  webhooks: WebhookConfigRecord[];
  webhookLogs: WebhookLogRecord[];
  users?: UserProfile[];
  hospitals?: HospitalRecord[];
  serverStatus: ServerConfigStatus | null;
  onRefresh: () => Promise<void>;
}

export function AdminIntegrationsTab({
  mode,
  admin,
  settings,
  webhooks,
  webhookLogs,
  users = [],
  hospitals = [],
  serverStatus,
  onRefresh,
}: AdminIntegrationsTabProps) {
  const [formSettings, setFormSettings] = useState<SystemSettingsRecord>(settings);
  const [whDrafts, setWhDrafts] = useState<Record<string, { url: string; active: boolean }>>(() =>
    Object.fromEntries(webhooks.map((w) => [w.eventType, { url: w.url, active: w.active }]))
  );
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showDbEditor, setShowDbEditor] = useState(false);
  const [fbDraft, setFbDraft] = useState<CustomFirebaseConfig>({
    projectId: FIREBASE_META.projectId,
    firestoreDatabaseId: FIREBASE_META.firestoreDatabaseId,
    apiKey: FIREBASE_META.isCustomOverride ? '' : DEFAULT_FIREBASE_META.apiKey,
    authDomain: FIREBASE_META.authDomain,
    appId: FIREBASE_META.appId,
    storageBucket: FIREBASE_META.storageBucket,
    messagingSenderId: FIREBASE_META.messagingSenderId,
  });
  const [fbStatus, setFbStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [showAppsScript, setShowAppsScript] = useState(false);
  const [appsScriptCode, setAppsScriptCode] = useState('');
  const [loadingScript, setLoadingScript] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);
  const hospitalsFileRef = useRef<HTMLInputElement | null>(null);
  const clientsFileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setFormSettings(settings);
  }, [settings]);

  useEffect(() => {
    setWhDrafts(Object.fromEntries(webhooks.map((w) => [w.eventType, { url: w.url, active: w.active }])));
  }, [webhooks]);

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    setBusyId('settings');
    setMsg(null);
    try {
      const normalizedSheetId = extractGoogleSheetId(formSettings.googleSheetId);
      const normalizedWebhookUrl = (formSettings.googleSheetsWebhookUrl || '')
        .trim()
        .replace(/^["']+|["']+$/g, '')
        .trim()
        .replace(/\/macros\/u\/\d+\/s\//i, '/macros/s/')
        .replace(/(\/exec)\/+$/i, '$1')
        .slice(0, 500);
      await setDoc(doc(db, 'systemSettings', 'global'), {
        ...formSettings,
        googleSheetId: normalizedSheetId,
        googleSheetsWebhookUrl: normalizedWebhookUrl,
        clientsSheetName: (formSettings.clientsSheetName || 'CLIENTS').trim().slice(0, 80),
        hospitalsSheetName: (formSettings.hospitalsSheetName || 'HOSPITALS').trim().slice(0, 80),
        maxLotsPerOrder: Math.min(7, Math.max(1, Number(formSettings.maxLotsPerOrder) || 7)),
        defaultHistoryDays: Math.min(90, Math.max(1, Number(formSettings.defaultHistoryDays) || 3)),
        allowedOrderDaysAhead: Math.min(60, Math.max(1, Number(formSettings.allowedOrderDaysAhead) || 7)),
        updatedAt: serverTimestamp(),
      });
      setFormSettings((prev) => ({
        ...prev,
        googleSheetId: normalizedSheetId,
        googleSheetsWebhookUrl: normalizedWebhookUrl,
      }));
      await logAdminAction({
        actorUid: admin.uid,
        actorName: admin.fullName,
        action: 'settings.updated',
        targetType: 'systemSettings',
        targetId: 'global',
        summary: `Updated cutoffs (place ${formSettings.placementCutoff}, update ${formSettings.updateCutoff}, cancel ${formSettings.cancelCutoff} ${formSettings.timezone}).`,
      });
      await onRefresh();
      setMsg({ ok: true, text: 'Order configuration and Google Sheets settings saved.' });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to save settings.' });
    } finally {
      setBusyId(null);
    }
  }

  const sheetsDirty =
    extractGoogleSheetId(formSettings.googleSheetId) !== extractGoogleSheetId(settings.googleSheetId) ||
    (formSettings.googleSheetsWebhookUrl || '').trim() !== (settings.googleSheetsWebhookUrl || '').trim() ||
    (formSettings.ordersSheetName || 'ORDERS').trim() !== (settings.ordersSheetName || 'ORDERS').trim() ||
    (formSettings.lotsSheetName || 'ORDER LOTS').trim() !== (settings.lotsSheetName || 'ORDER LOTS').trim() ||
    (formSettings.clientsSheetName || 'CLIENTS').trim() !== (settings.clientsSheetName || 'CLIENTS').trim() ||
    (formSettings.hospitalsSheetName || 'HOSPITALS').trim() !== (settings.hospitalsSheetName || 'HOSPITALS').trim();

  async function testSheets() {
    setBusyId('sheets');
    setMsg(null);
    const res = await syncOrderToGoogleSheets({
      order: {
        orderId: 'TEST-CONNECTION',
        orderDate: getZonedIsoOffset(settings.timezone).slice(0, 10),
        submittedAtIso: getZonedIsoOffset(settings.timezone),
        userName: admin.fullName,
        userMobile: admin.mobile,
        userEmail: admin.email || '',
        organization: 'SHREEJI Admin Test',
        totalLots: 0,
        status: 'Submitted',
      },
      lots: [],
      settings: formSettings,
      mode: 'test',
    });
    const reminder =
      res.status === 'Synced' && sheetsDirty
        ? ' — Remember to click "Save Settings & Sheet" so placed orders use this URL.'
        : '';
    setMsg({ ok: res.status === 'Synced', text: `${res.message || `Status: ${res.status}`}${reminder}` });
    setBusyId(null);
  }

  async function recountSheetsLots() {
    setBusyId('recount-lots');
    setMsg(null);
    const res = await syncOrderToGoogleSheets({
      order: {
        orderId: 'RECOUNT-LOTS',
        orderDate: getZonedIsoOffset(settings.timezone).slice(0, 10),
        submittedAtIso: getZonedIsoOffset(settings.timezone),
        userName: admin.fullName,
        userMobile: admin.mobile,
        userEmail: admin.email || '',
        organization: 'SHREEJI Lot Recount',
        totalLots: 0,
        status: 'Submitted',
      },
      lots: [],
      settings: formSettings,
      mode: 'recount',
    });
    setMsg({ ok: res.status === 'Synced', text: res.message || `Status: ${res.status}` });
    setBusyId(null);
  }

  async function loadAppsScriptText(): Promise<string> {
    setLoadingScript(true);
    try {
      const resp = await fetch(`/api/docs/google-apps-script?inline=1&t=${Date.now()}`, {
        cache: 'no-store',
      });
      if (!resp.ok) throw new Error('Could not load Apps Script template.');
      const text = await resp.text();
      setAppsScriptCode(text);
      return text;
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to load Apps Script.' });
      return '';
    } finally {
      setLoadingScript(false);
    }
  }

  async function handleCopyAppsScript() {
    const code = await loadAppsScriptText();
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopiedScript(true);
      setMsg({ ok: true, text: 'Google Apps Script copied! Paste it into Extensions → Apps Script in your Google Sheet.' });
      setTimeout(() => setCopiedScript(false), 2500);
    } catch {
      setShowAppsScript(true);
      setMsg({ ok: false, text: 'Clipboard blocked — script opened below so you can select all and copy.' });
    }
  }

  async function handleCsvFileImport(kind: 'hospitals' | 'clients', file?: File | null) {
    if (!file) return;
    setBusyId(`csv-${kind}`);
    setMsg(null);
    try {
      const text = await file.text();
      const res = await syncMastersFromGoogleSheet({
        admin,
        settings: {
          ...formSettings,
          googleSheetId: extractGoogleSheetId(formSettings.googleSheetId),
        },
        existingHospitals: hospitals,
        existingUsers: users,
        fetchMode: 'csv-upload',
        hospitalsCsv: kind === 'hospitals' ? text : '',
        clientsCsv: kind === 'clients' ? text : '',
      });
      const extra = res.warnings.length > 0 ? ` (${res.warnings.join(' ')})` : '';
      setMsg({ ok: res.ok, text: `${res.message}${extra}` });
      if (res.ok) await onRefresh();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to read CSV file.' });
    } finally {
      setBusyId(null);
      if (kind === 'hospitals' && hospitalsFileRef.current) hospitalsFileRef.current.value = '';
      if (kind === 'clients' && clientsFileRef.current) clientsFileRef.current.value = '';
    }
  }

  async function saveWebhook(w: WebhookConfigRecord) {
    const draft = whDrafts[w.eventType] || { url: w.url, active: w.active };
    setBusyId(w.eventType);
    setMsg(null);
    try {
      await setDoc(doc(db, 'webhookConfigurations', toWebhookDocId(w.eventType)), {
        eventType: w.eventType,
        label: w.label,
        url: draft.url.trim().slice(0, 500),
        active: draft.active,
        updatedAt: serverTimestamp(),
      });
      await logAdminAction({
        actorUid: admin.uid,
        actorName: admin.fullName,
        action: 'webhook.updated',
        targetType: 'webhook',
        targetId: w.eventType,
        summary: `Updated ${w.eventType} webhook (${draft.active ? 'Active' : 'Inactive'}).`,
      });
      await onRefresh();
      setMsg({ ok: true, text: `Saved ${w.label}.` });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : `Failed to save ${w.label}.` });
    } finally {
      setBusyId(null);
    }
  }

  async function testWebhook(w: WebhookConfigRecord) {
    const draft = whDrafts[w.eventType] || { url: w.url, active: w.active };
    const cleanUrl = draft.url.trim();
    if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) {
      setMsg({ ok: false, text: 'Enter a valid HTTPS or HTTP webhook URL first.' });
      return;
    }
    setBusyId(`test-${w.eventType}`);
    setMsg(null);
    const res = await dispatchWebhookEvent({
      eventType: w.eventType,
      orderId: 'TEST-PING',
      overrideUrl: cleanUrl,
      retries: 1,
      payload: {
        event: w.eventType,
        event_id: generateEventId(),
        test: true,
        order_id: 'TEST-PING',
        order_date: getZonedIsoOffset(settings.timezone).slice(0, 10),
        submitted_at: getZonedIsoOffset(settings.timezone),
        timezone: settings.timezone || 'Asia/Kolkata',
        user: { user_id: admin.uid, name: admin.fullName, mobile: admin.mobile, email: admin.email || '', organization: 'SHREEJI' },
        total_lots: 1,
        lots: [{ lot_id: 'LOT-TEST-01', hospital_name: 'Test Hospital', product: 'F-18 FDG', quantity: 100, unit: 'mCi', calibration_time: '08:00', status: 'Submitted' }],
      },
    });
    await onRefresh();
    setMsg({
      ok: res.success,
      text: res.success
        ? `Webhook test succeeded (HTTP ${res.httpStatus}).`
        : `Webhook test failed: ${res.errorMessage || `HTTP ${res.httpStatus}`}`,
    });
    setBusyId(null);
  }

  async function retryLog(log: WebhookLogRecord) {
    setBusyId(`retry-${log.id}`);
    setMsg(null);
    const res = await dispatchWebhookEvent({
      eventType: log.eventType as WebhookConfigRecord['eventType'],
      orderId: log.orderId,
      overrideUrl: log.targetUrl,
      payload: (log.payload || { event: log.eventType, order_id: log.orderId, retry: true }) as Record<string, unknown>,
    });
    await onRefresh();
    setMsg({
      ok: res.success,
      text: res.success ? `Retry delivered (HTTP ${res.httpStatus}).` : `Retry failed: ${res.errorMessage}`,
    });
    setBusyId(null);
  }

  if (mode === 'settings') {
    return (
      <form onSubmit={saveSettings} className="space-y-6">
        {msg && (
          <div className={`p-3.5 rounded-lg border text-xs flex items-center gap-2 ${msg.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-800'}`}>
            {msg.ok ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
            {msg.text}
          </div>
        )}

        <div className="bg-white border border-gray-200 rounded-xl p-6 space-y-5">
          <h3 className="text-sm font-bold text-[#202124]">Cutoff Times & Order Rules (Server-Enforced)</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Order Placement Cutoff (24h)</label>
              <TimeInput24h
                value={formSettings.placementCutoff}
                onChange={(val) => setFormSettings({ ...formSettings, placementCutoff: val })}
                placeholder="HH:MM"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Order Update Cutoff (24h)</label>
              <TimeInput24h
                value={formSettings.updateCutoff}
                onChange={(val) => setFormSettings({ ...formSettings, updateCutoff: val })}
                placeholder="HH:MM"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Order Cancellation Cutoff (24h)</label>
              <TimeInput24h
                value={formSettings.cancelCutoff}
                onChange={(val) => setFormSettings({ ...formSettings, cancelCutoff: val })}
                placeholder="HH:MM"
                className="w-full px-3 py-2 text-sm font-mono bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Timezone</label>
              <input value={formSettings.timezone} onChange={(e) => setFormSettings({ ...formSettings, timezone: e.target.value })} className="w-full px-3 py-2 text-sm font-mono border border-gray-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Max Lots per Submission (1–7)</label>
              <input type="number" min={1} max={7} value={formSettings.maxLotsPerOrder} onChange={(e) => setFormSettings({ ...formSettings, maxLotsPerOrder: Number(e.target.value) })} className="w-full px-3 py-2 text-sm font-mono border border-gray-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Default History Days</label>
              <input type="number" min={1} max={90} value={formSettings.defaultHistoryDays} onChange={(e) => setFormSettings({ ...formSettings, defaultHistoryDays: Number(e.target.value) })} className="w-full px-3 py-2 text-sm font-mono border border-gray-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Allowed Days Ahead</label>
              <input type="number" min={1} max={60} value={formSettings.allowedOrderDaysAhead} onChange={(e) => setFormSettings({ ...formSettings, allowedOrderDaysAhead: Number(e.target.value) })} className="w-full px-3 py-2 text-sm font-mono border border-gray-300 rounded-lg" />
            </div>
          </div>

          <div className="flex flex-wrap gap-6 pt-2 text-xs text-[#202124]">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={formSettings.calibrationOptional} onChange={(e) => setFormSettings({ ...formSettings, calibrationOptional: e.target.checked })} className="accent-[#D71920]" />
              Calibration time is optional
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={formSettings.hospitalOptional} onChange={(e) => setFormSettings({ ...formSettings, hospitalOptional: e.target.checked })} className="accent-[#D71920]" />
              Hospital selection is optional
            </label>
          </div>
        </div>

        <div className="bg-white border border-gray-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#202124]">Google Sheets Reporting Configuration</h3>
              <p className="text-xs text-[#5F6368] mt-0.5">
                Paste a Google Sheet ID or full spreadsheet URL to switch the reporting sheet anytime.
              </p>
            </div>
            <span className="text-xs text-[#5F6368]">
              Server Env: <strong className="text-[#202124]">{serverStatus?.env.googleSheetsWebhookConfigured ? 'GOOGLE_SHEETS_WEBHOOK_URL set' : 'Using Admin URL below'}</strong>
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-1">
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Google Sheet ID or URL</label>
              <input
                value={formSettings.googleSheetId}
                onChange={(e) => setFormSettings({ ...formSettings, googleSheetId: extractGoogleSheetId(e.target.value) })}
                placeholder="Paste Sheet ID or full URL"
                className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Orders Tab Name</label>
              <input value={formSettings.ordersSheetName} onChange={(e) => setFormSettings({ ...formSettings, ordersSheetName: e.target.value })} className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Order Lots Tab Name</label>
              <input value={formSettings.lotsSheetName} onChange={(e) => setFormSettings({ ...formSettings, lotsSheetName: e.target.value })} className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg" />
            </div>
            <div className="sm:col-span-3 grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-[#5F6368] mb-1">Clients Tab Name (for import/sync)</label>
                <input
                  value={formSettings.clientsSheetName || 'CLIENTS'}
                  onChange={(e) => setFormSettings({ ...formSettings, clientsSheetName: e.target.value })}
                  className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#5F6368] mb-1">Hospitals Tab Name (for import/sync)</label>
                <input
                  value={formSettings.hospitalsSheetName || 'HOSPITALS'}
                  onChange={(e) => setFormSettings({ ...formSettings, hospitalsSheetName: e.target.value })}
                  className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
                />
              </div>
            </div>
            <div className="sm:col-span-3">
              <label className="block text-xs font-medium text-[#5F6368] mb-1">
                Google Sheets Sync Webhook / Apps Script URL <span className="font-normal">(used when server env var is unset)</span>
              </label>
              <input
                type="url"
                value={formSettings.googleSheetsWebhookUrl || ''}
                onChange={(e) => setFormSettings({ ...formSettings, googleSheetsWebhookUrl: e.target.value })}
                placeholder="https://script.google.com/macros/s/.../exec or https://n8n.yourdomain.com/webhook/sheets-sync"
                className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
              />
            </div>
          </div>
          {/* Ready-to-use Google Apps Script Setup Box */}
          <div className="p-4 rounded-xl bg-[#F7F8FA] border border-gray-200 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="text-xs font-bold text-[#202124] inline-flex items-center gap-1.5">
                  <Code2 className="w-4 h-4 text-[#D71920]" />
                  Connect Google Sheet Easily (Built-in Google Apps Script v1.8)
                </div>
                <p className="text-[11px] text-[#5F6368]">
                  Syncs <strong>Mode of Transport</strong> on both <strong>HOSPITALS</strong> and <strong>ORDER LOTS</strong>, adds <strong>Destination/ city</strong> immediately before <strong>Hospital Name</strong>, counts <strong>Lot Number</strong> (1, 2, 3...) by <strong>Order Date + Product + Hospital / Client</strong>, refreshes <strong>LOT SUMMARY</strong>, adds a <strong>SHREEJI → Recount</strong> menu inside Google Sheets, syncs <strong>Remarks</strong>, and marks <strong>Update Status</strong> only on changed lot(s).
                </p>
                <ol className="text-[11px] text-[#5F6368] list-decimal list-inside space-y-0.5">
                  <li>Open your Google Sheet → <strong>Extensions → Apps Script</strong>.</li>
                  <li>Delete old code, paste the script below, and click <strong>Save</strong>.</li>
                  <li>Click <strong>Deploy → New deployment → Web app</strong> (Execute as: <strong>Me</strong>, Who has access: <strong>Anyone</strong>). If updating an existing deployment, choose <strong>Manage deployments → Edit → Version: New version → Deploy</strong>.</li>
                  <li>Copy the <strong>/exec</strong> URL, paste it above, click <strong>Save Settings &amp; Sheet</strong>, then click <strong>Test Sheets Sync</strong>.</li>
                </ol>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyAppsScript()}
                  disabled={loadingScript}
                  className="px-3 py-1.5 text-[11px] font-semibold border border-[#202124] bg-[#202124] hover:bg-black text-white rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {copiedScript ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedScript ? 'Copied!' : loadingScript ? 'Loading...' : 'Copy Apps Script'}
                </button>
                <a
                  href="/api/docs/google-apps-script"
                  className="px-3 py-1.5 text-[11px] font-medium border border-gray-300 bg-white hover:bg-gray-50 rounded-lg text-[#202124] inline-flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" /> Download .gs
                </a>
                <button
                  type="button"
                  onClick={async () => {
                    const next = !showAppsScript;
                    setShowAppsScript(next);
                    if (next) await loadAppsScriptText();
                  }}
                  className="px-3 py-1.5 text-[11px] font-medium border border-gray-300 bg-white hover:bg-gray-50 rounded-lg text-[#202124] cursor-pointer"
                >
                  {showAppsScript ? 'Hide Script Code' : 'View Script Code'}
                </button>
              </div>
            </div>
            {showAppsScript && (
              <textarea
                readOnly
                value={loadingScript ? 'Loading script...' : appsScriptCode}
                onFocus={(e) => e.currentTarget.select()}
                rows={12}
                className="w-full p-3 text-[11px] font-mono bg-white border border-gray-300 rounded-lg text-[#202124] focus:outline-none focus:border-[#D71920]"
              />
            )}
          </div>

          {/* Direct CSV Upload & Templates for Hospitals and Users/Clients */}
          <div className="p-4 rounded-xl bg-white border border-gray-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-[#5F6368]">
                <strong className="text-[#202124]">Import Hospitals &amp; Users/Clients:</strong> Upload CSV files directly below, or sync from your Google Sheet (works automatically via Apps Script, or publicly if shared as <em>Anyone with the link can view</em>).
                {formSettings.sheetsLastMasterSyncAt ? (
                  <span className="ml-2 font-mono text-[#202124]">
                    Last sync: {formatTimestampIST(formSettings.sheetsLastMasterSyncAt, formSettings.timezone)}
                  </span>
                ) : null}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <input
                ref={hospitalsFileRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => void handleCsvFileImport('hospitals', e.target.files?.[0])}
              />
              <input
                ref={clientsFileRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => void handleCsvFileImport('clients', e.target.files?.[0])}
              />
              <button
                type="button"
                disabled={busyId === 'csv-hospitals'}
                onClick={() => hospitalsFileRef.current?.click()}
                className="px-3 py-1.5 text-[11px] font-semibold border border-[#D71920]/40 bg-[#FDF2F2] hover:bg-red-100/70 rounded-lg text-[#D71920] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5" />
                {busyId === 'csv-hospitals' ? 'Importing...' : 'Import Hospitals CSV'}
              </button>
              <button
                type="button"
                disabled={busyId === 'csv-clients'}
                onClick={() => clientsFileRef.current?.click()}
                className="px-3 py-1.5 text-[11px] font-semibold border border-[#D71920]/40 bg-[#FDF2F2] hover:bg-red-100/70 rounded-lg text-[#D71920] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5" />
                {busyId === 'csv-clients' ? 'Importing...' : 'Import Users / Clients CSV'}
              </button>
              <button
                type="button"
                onClick={downloadHospitalsSheetTemplate}
                className="px-2.5 py-1.5 text-[11px] font-medium border border-gray-300 bg-white hover:bg-gray-50 rounded-lg text-[#202124] inline-flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3 h-3" /> Hospitals Template
              </button>
              <button
                type="button"
                onClick={downloadClientsSheetTemplate}
                className="px-2.5 py-1.5 text-[11px] font-medium border border-gray-300 bg-white hover:bg-gray-50 rounded-lg text-[#202124] inline-flex items-center gap-1 cursor-pointer"
              >
                <Download className="w-3 h-3" /> Clients Template
              </button>
            </div>
          </div>

          {sheetsDirty && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-amber-600" />
              <span>
                Unsaved Google Sheets changes. Click <strong>Save Settings &amp; Sheet</strong> so newly placed orders use this Sheet ID and Apps Script URL.
              </span>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={busyId === 'master-sync'}
              onClick={async () => {
                setBusyId('master-sync');
                setMsg(null);
                const res = await syncMastersFromGoogleSheet({
                  admin,
                  settings: {
                    ...formSettings,
                    googleSheetId: extractGoogleSheetId(formSettings.googleSheetId),
                  },
                  existingHospitals: hospitals,
                  existingUsers: users,
                  fetchMode: 'auto',
                });
                const extra = res.warnings.length > 0 ? ` (${res.warnings.join(' ')})` : '';
                setMsg({ ok: res.ok, text: `${res.message}${extra}` });
                if (res.ok) await onRefresh();
                setBusyId(null);
              }}
              className="px-4 py-2 text-xs font-semibold border border-[#202124] text-[#202124] bg-white hover:bg-gray-50 disabled:opacity-50 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCcw className={`w-3.5 h-3.5 ${busyId === 'master-sync' ? 'animate-spin' : ''}`} />
              {busyId === 'master-sync' ? 'Syncing Sheet...' : 'Sync Clients & Hospitals'}
            </button>
            <button type="button" onClick={() => void recountSheetsLots()} disabled={busyId === 'recount-lots'} className="px-4 py-2 text-xs font-medium border border-gray-300 rounded-lg bg-white hover:bg-gray-50 disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer">
              <RefreshCcw className={`w-3.5 h-3.5 ${busyId === 'recount-lots' ? 'animate-spin' : ''}`} />
              {busyId === 'recount-lots' ? 'Recounting...' : 'Recount Lot Numbers'}
            </button>
            <button type="button" onClick={() => void testSheets()} disabled={busyId === 'sheets'} className="px-4 py-2 text-xs font-medium border border-gray-300 rounded-lg bg-white hover:bg-gray-50 inline-flex items-center gap-1.5 cursor-pointer">
              <Play className="w-3.5 h-3.5" /> Test Sheets Sync
            </button>
            <button type="submit" disabled={busyId === 'settings'} className="px-5 py-2 text-xs font-semibold bg-[#D71920] hover:bg-[#B9141A] text-white rounded-lg inline-flex items-center gap-1.5 cursor-pointer">
              <Save className="w-3.5 h-3.5" /> Save Settings & Sheet
            </button>
          </div>
        </div>

        {/* Firebase Database Switcher */}
        <div className="bg-white border border-gray-200 rounded-xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#202124] inline-flex items-center gap-2">
                <Database className="w-4 h-4 text-[#D71920]" />
                Firebase Database & Connection
              </h3>
              <p className="text-xs text-[#5F6368] mt-0.5">
                Active mode:{' '}
                <strong className="text-[#202124]">
                  {FIREBASE_META.isCustomOverride ? 'Custom Database Override' : 'Default Provisioned Database'}
                </strong>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {FIREBASE_META.isCustomOverride && (
                <button
                  type="button"
                  onClick={() => {
                    resetCustomFirebaseConfig();
                    window.location.reload();
                  }}
                  className="px-3.5 py-2 text-xs font-medium border border-red-200 text-red-700 bg-red-50 hover:bg-red-100 rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCcw className="w-3.5 h-3.5" /> Reset to Default DB
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowDbEditor((v) => !v)}
                className="px-3.5 py-2 text-xs font-medium border border-gray-300 bg-white hover:bg-gray-50 text-[#202124] rounded-lg cursor-pointer"
              >
                {showDbEditor ? 'Hide Database Editor' : 'Change Firebase Database'}
              </button>
            </div>
          </div>

          <dl className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs pt-1">
            <div>
              <dt className="text-[#5F6368]">Project ID</dt>
              <dd className="font-mono font-semibold text-[#202124] mt-0.5">{FIREBASE_META.projectId}</dd>
            </div>
            <div>
              <dt className="text-[#5F6368]">Firestore Database ID</dt>
              <dd className="font-mono font-semibold text-[#202124] mt-0.5 truncate">{FIREBASE_META.firestoreDatabaseId}</dd>
            </div>
            <div>
              <dt className="text-[#5F6368]">Webhook HMAC Secret</dt>
              <dd className="font-semibold text-[#202124] mt-0.5">
                {serverStatus?.env.webhookSecretConfigured ? 'Configured on server' : 'Optional (set N8N_WEBHOOK_SECRET)'}
              </dd>
            </div>
          </dl>

          {showDbEditor && (
            <div className="pt-4 border-t border-gray-100 space-y-4">
              <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900">
                Enter your target Firebase web app configuration below to switch this workspace to another Firestore database or project. Never paste Firebase Admin service-account private keys here.
              </div>

              {fbStatus && (
                <div className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${fbStatus.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-800'}`}>
                  {fbStatus.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
                  <span>{fbStatus.text}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">Project ID *</label>
                  <input
                    value={fbDraft.projectId}
                    onChange={(e) => setFbDraft({ ...fbDraft, projectId: e.target.value })}
                    placeholder="my-firebase-project"
                    className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">Firestore Database ID *</label>
                  <input
                    value={fbDraft.firestoreDatabaseId}
                    onChange={(e) => setFbDraft({ ...fbDraft, firestoreDatabaseId: e.target.value })}
                    placeholder="(default) or named-db-id"
                    className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">Web API Key *</label>
                  <input
                    value={fbDraft.apiKey}
                    onChange={(e) => setFbDraft({ ...fbDraft, apiKey: e.target.value })}
                    placeholder="AIza..."
                    className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">Auth Domain *</label>
                  <input
                    value={fbDraft.authDomain}
                    onChange={(e) => setFbDraft({ ...fbDraft, authDomain: e.target.value })}
                    placeholder="my-project.firebaseapp.com"
                    className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">App ID *</label>
                  <input
                    value={fbDraft.appId}
                    onChange={(e) => setFbDraft({ ...fbDraft, appId: e.target.value })}
                    placeholder="1:123456:web:abcdef"
                    className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">Storage Bucket (optional)</label>
                  <input
                    value={fbDraft.storageBucket || ''}
                    onChange={(e) => setFbDraft({ ...fbDraft, storageBucket: e.target.value })}
                    placeholder="my-project.firebasestorage.app"
                    className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  disabled={busyId === 'fb-test'}
                  onClick={async () => {
                    if (!fbDraft.projectId.trim() || !fbDraft.apiKey.trim() || !fbDraft.authDomain.trim() || !fbDraft.appId.trim()) {
                      setFbStatus({ ok: false, text: 'Fill in Project ID, Web API Key, Auth Domain, and App ID first.' });
                      return;
                    }
                    setBusyId('fb-test');
                    setFbStatus(null);
                    const res = await testTargetFirebaseConnection(fbDraft);
                    setFbStatus({ ok: res.ok, text: res.message });
                    setBusyId(null);
                  }}
                  className="px-4 py-2 text-xs font-medium border border-gray-300 rounded-lg bg-white hover:bg-gray-50 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" /> Test Connection
                </button>
                <button
                  type="button"
                  disabled={busyId === 'fb-apply'}
                  onClick={() => {
                    if (!fbDraft.projectId.trim() || !fbDraft.apiKey.trim() || !fbDraft.authDomain.trim() || !fbDraft.appId.trim()) {
                      setFbStatus({ ok: false, text: 'Fill in Project ID, Web API Key, Auth Domain, and App ID before switching.' });
                      return;
                    }
                    saveCustomFirebaseConfig({
                      projectId: fbDraft.projectId.trim(),
                      firestoreDatabaseId: (fbDraft.firestoreDatabaseId || '(default)').trim(),
                      apiKey: fbDraft.apiKey.trim(),
                      authDomain: fbDraft.authDomain.trim(),
                      appId: fbDraft.appId.trim(),
                      storageBucket: (fbDraft.storageBucket || '').trim(),
                      messagingSenderId: (fbDraft.messagingSenderId || '').trim(),
                    });
                    window.location.reload();
                  }}
                  className="px-5 py-2 text-xs font-semibold bg-[#202124] hover:bg-black text-white rounded-lg inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Database className="w-3.5 h-3.5" /> Apply & Switch Database
                </button>
              </div>
            </div>
          )}
        </div>
      </form>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-[#202124]">n8n Webhook Endpoints</h3>
          <p className="text-xs text-[#5F6368] mt-0.5">
            Secrets stay strictly on the server via <code className="font-mono">N8N_WEBHOOK_SECRET</code>.
          </p>
        </div>
        <a
          href="/api/docs/n8n-workflow"
          className="px-4 py-2 text-xs font-semibold rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-[#202124] inline-flex items-center gap-1.5"
        >
          <Download className="w-3.5 h-3.5" />
          Download Sample n8n Workflow JSON
        </a>
      </div>

      {msg && (
        <div className={`p-3.5 rounded-lg border text-xs flex items-center gap-2 ${msg.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-800'}`}>
          {msg.ok ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          {msg.text}
        </div>
      )}

      <div className="space-y-3">
        {webhooks.map((w) => {
          const draft = whDrafts[w.eventType] || { url: w.url, active: w.active };
          return (
            <div key={w.eventType} className="bg-white border border-gray-200 rounded-xl p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold text-[#202124]">{w.label}</div>
                  <div className="text-xs font-mono text-[#5F6368]">{w.eventType}</div>
                </div>
                <label className="inline-flex items-center gap-2 text-xs font-medium text-[#202124] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.active}
                    onChange={(e) => setWhDrafts((p) => ({ ...p, [w.eventType]: { ...draft, active: e.target.checked } }))}
                    className="accent-[#D71920]"
                  />
                  Active
                </label>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="url"
                  value={draft.url}
                  onChange={(e) => setWhDrafts((p) => ({ ...p, [w.eventType]: { ...draft, url: e.target.value } }))}
                  placeholder="https://n8n.yourdomain.com/webhook/shreeji-orders"
                  className="flex-1 min-h-[38px] px-3 py-1.5 text-xs font-mono border border-gray-300 rounded-lg"
                />
                <button
                  type="button"
                  onClick={() => void testWebhook(w)}
                  disabled={busyId === `test-${w.eventType}`}
                  className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-xs font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5" /> Test
                </button>
                <button
                  type="button"
                  onClick={() => void saveWebhook(w)}
                  disabled={busyId === w.eventType}
                  className="min-h-[38px] px-4 py-1.5 rounded-lg bg-[#D71920] hover:bg-[#B9141A] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Save className="w-3.5 h-3.5" /> Save
                </button>
              </div>
              {draft.url.includes('/webhook-test/') && (
                <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    This is an n8n <strong>Test URL</strong> (<code className="font-mono">/webhook-test/</code>), which only works once right after clicking <em>Execute workflow</em> in n8n. For live orders, switch to the <strong>Production URL</strong> and set the workflow Active.
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setWhDrafts((p) => ({
                        ...p,
                        [w.eventType]: { ...draft, url: draft.url.replace('/webhook-test/', '/webhook/') },
                      }))
                    }
                    className="px-2.5 py-1 rounded border border-amber-300 bg-white hover:bg-amber-100 text-[11px] font-semibold text-amber-900 cursor-pointer whitespace-nowrap"
                  >
                    Switch to Production URL
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Webhook Execution Logs */}
      <div className="space-y-3">
        <h3 className="text-sm font-bold text-[#202124]">Webhook Execution Logs</h3>
        <div className="bg-white border border-gray-200 rounded-xl overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="bg-[#F7F8FA] border-b border-gray-200 text-[#5F6368]">
                <th className="py-2.5 px-4 font-medium">Time</th>
                <th className="py-2.5 px-4 font-medium">Event</th>
                <th className="py-2.5 px-4 font-medium">Order ID</th>
                <th className="py-2.5 px-4 font-medium">HTTP</th>
                <th className="py-2.5 px-4 font-medium">Status</th>
                <th className="py-2.5 px-4 font-medium text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {webhookLogs.map((l) => (
                <tr key={l.id}>
                  <td className="py-2.5 px-4 font-mono text-[#5F6368] whitespace-nowrap">{formatTimestampIST(l.createdAt, settings.timezone)}</td>
                  <td className="py-2.5 px-4 font-mono text-[#202124]">{l.eventType}</td>
                  <td className="py-2.5 px-4 font-mono text-[#5F6368]">{l.orderId || '—'}</td>
                  <td className="py-2.5 px-4 font-mono text-[#5F6368]">{l.httpStatus || '—'}</td>
                  <td className="py-2.5 px-4">
                    <span className={`font-semibold ${l.success ? 'text-emerald-700' : 'text-red-700'}`}>
                      {l.success ? 'Delivered' : 'Failed'}
                    </span>
                    {!l.success && l.errorMessage && (
                      <div className="text-[11px] text-red-600 truncate max-w-xs">{l.errorMessage}</div>
                    )}
                  </td>
                  <td className="py-2.5 px-4 text-right">
                    {!l.success && (
                      <button
                        onClick={() => void retryLog(l)}
                        disabled={busyId === `retry-${l.id}`}
                        className="px-2.5 py-1 rounded border border-gray-300 hover:bg-gray-50 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCw className="w-3 h-3" /> Retry
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {webhookLogs.length === 0 && (
                <tr><td colSpan={6} className="py-8 text-center text-[#5F6368]">No webhook executions recorded yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

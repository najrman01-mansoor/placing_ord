import { useCallback, useEffect, useState } from 'react';
import { collection, getDocs, limit, orderBy, query } from 'firebase/firestore';
import { RefreshCw } from 'lucide-react';
import { db } from '../../lib/firebase';
import type {
  AdminAuditLogRecord,
  CampaignRecord,
  ClientDocumentRecord,
  HolidayRecord,
  HospitalRecord,
  NonFdgProductionRecord,
  OrderRecord,
  ProductRecord,
  ServerConfigStatus,
  SystemSettingsRecord,
  UnauthorizedAttemptRecord,
  UnitRecord,
  UserProfile,
  WebhookConfigRecord,
  WebhookLogRecord,
} from '../../lib/types';
import { formatTimestampIST, getZonedTodayYmd } from '../../lib/utils';
import { AdminUsersTab } from './AdminUsersTab';
import { AdminMastersTab } from './AdminMastersTab';
import { AdminHolidaysTab } from './AdminHolidaysTab';
import { AdminNonFdgTab } from './AdminNonFdgTab';
import { AdminCampaignsTab } from './AdminCampaignsTab';
import { AdminIntegrationsTab } from './AdminIntegrationsTab';
import { OrderHistoryView } from '../OrderHistoryView';

type AdminSubTab = 'overview' | 'orders' | 'users' | 'hospitals' | 'products' | 'non-fdg-production' | 'holidays' | 'campaigns' | 'settings' | 'webhooks' | 'logs';

interface AdminPanelProps {
  admin: UserProfile;
  hospitals: HospitalRecord[];
  products: ProductRecord[];
  units: UnitRecord[];
  holidays: HolidayRecord[];
  nonFdgEntries: NonFdgProductionRecord[];
  campaigns: CampaignRecord[];
  documents: ClientDocumentRecord[];
  settings: SystemSettingsRecord;
  serverStatus: ServerConfigStatus | null;
  onMastersChanged: () => Promise<void>;
}

export function AdminPanel({
  admin,
  hospitals,
  products,
  units,
  holidays,
  nonFdgEntries,
  campaigns,
  documents,
  settings,
  serverStatus,
  onMastersChanged,
}: AdminPanelProps) {
  const [subTab, setSubTab] = useState<AdminSubTab>('overview');
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookConfigRecord[]>([]);
  const [webhookLogs, setWebhookLogs] = useState<WebhookLogRecord[]>([]);
  const [attempts, setAttempts] = useState<UnauthorizedAttemptRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogRecord[]>([]);
  const [todayOrders, setTodayOrders] = useState<OrderRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [logSearch, setLogSearch] = useState('');
  const [ordersRefresh, setOrdersRefresh] = useState(0);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [uSnap, wSnap, wlSnap, uaSnap, aaSnap, oSnap] = await Promise.all([
        getDocs(query(collection(db, 'users'), limit(200))),
        getDocs(query(collection(db, 'webhookConfigurations'), limit(20))),
        getDocs(query(collection(db, 'webhookLogs'), orderBy('createdAt', 'desc'), limit(60))),
        getDocs(query(collection(db, 'unauthorizedAttempts'), orderBy('createdAt', 'desc'), limit(60))),
        getDocs(query(collection(db, 'adminAuditLogs'), orderBy('createdAt', 'desc'), limit(80))),
        getDocs(query(collection(db, 'orders'), limit(150))),
      ]);
      setUsers(uSnap.docs.map((d) => d.data() as UserProfile));
      setWebhooks(wSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<WebhookConfigRecord, 'id'>) })));
      setWebhookLogs(wlSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<WebhookLogRecord, 'id'>) })));
      setAttempts(uaSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<UnauthorizedAttemptRecord, 'id'>) })));
      setAuditLogs(aaSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AdminAuditLogRecord, 'id'>) })));
      const today = getZonedTodayYmd(settings.timezone);
      setTodayOrders(
        oSnap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<OrderRecord, 'id'>) }))
          .filter((o) => (o.submittedAtIso || '').slice(0, 10) === today || o.orderDate === today)
      );
    } catch (err) {
      console.error('Admin load error:', err);
    } finally {
      setLoading(false);
    }
  }, [settings.timezone]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const refreshEverything = async () => {
    setOrdersRefresh((n) => n + 1);
    await Promise.all([loadAll(), onMastersChanged()]);
  };

  const tabs: Array<[AdminSubTab, string]> = [
    ['overview', 'Overview'],
    ['orders', 'All Orders'],
    ['users', 'Users'],
    ['hospitals', 'Hospitals'],
    ['products', 'Products & Units'],
    ['non-fdg-production', 'Non-FDG Production Date'],
    ['holidays', 'Holidays'],
    ['campaigns', 'Campaigns & Docs'],
    ['settings', 'Cutoffs & Sheets'],
    ['webhooks', 'n8n Webhooks'],
    ['logs', 'Security & Logs'],
  ];

  const approvedCount = users.filter((u) => u.status === 'Approved').length;
  const pendingCount = users.filter((u) => u.status === 'Pending').length;
  const failedWebhooksCount = webhookLogs.filter((l) => !l.success).length;
  const todayLotsCount = todayOrders.reduce((acc, o) => acc + (o.totalLots || 0), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-[#202124] tracking-tight">Admin Control Centre</h2>
          <p className="text-sm text-[#5F6368] mt-1">
            Manage authorized users, hospitals, products, cutoffs, n8n webhooks, and security logs.
          </p>
        </div>
        <button
          onClick={() => void refreshEverything()}
          className="min-h-[38px] px-3.5 py-2 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-xs font-medium text-[#202124] inline-flex items-center gap-1.5 self-start cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Refresh
        </button>
      </div>

      {/* Sub-navigation */}
      <div className="overflow-x-auto pb-1">
        <div className="inline-flex items-center gap-1 p-1 bg-white border border-gray-200 rounded-lg">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              onClick={() => setSubTab(id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap transition-colors cursor-pointer ${
                subTab === id ? 'bg-[#D71920] text-white' : 'text-[#5F6368] hover:text-[#202124]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {loading && subTab === 'overview' ? (
        <div className="bg-white border border-gray-200 rounded-xl p-10 text-center text-sm text-[#5F6368]">
          Loading administration metrics...
        </div>
      ) : subTab === 'overview' ? (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Stat label="Registered Users" value={users.length} />
            <Stat label="Approved Users" value={approvedCount} tone="green" />
            <Stat label="Pending Approvals" value={pendingCount} tone="amber" />
            <Stat label="Total Hospitals" value={hospitals.length} />
            <Stat label="Orders Today" value={todayOrders.length} />
            <Stat label="Total Lots Today" value={todayLotsCount} />
            <Stat label="Failed Webhooks" value={failedWebhooksCount} tone={failedWebhooksCount > 0 ? 'red' : undefined} />
            <Stat label="Unauthorized Alerts" value={attempts.length} tone={attempts.length > 0 ? 'red' : undefined} />
          </div>

          <div className="bg-white border border-gray-200 rounded-xl p-5">
            <h3 className="text-sm font-bold text-[#202124] mb-3">Recent Administrative Activity</h3>
            {auditLogs.length === 0 ? (
              <p className="text-xs text-[#5F6368]">No activity logs recorded yet.</p>
            ) : (
              <div className="divide-y divide-gray-100">
                {auditLogs.slice(0, 8).map((a) => (
                  <div key={a.id} className="py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-[#202124]">{a.actorName}</span>{' '}
                      <span className="text-[#5F6368]">· {a.summary}</span>
                    </div>
                    <span className="font-mono text-[#5F6368]">{formatTimestampIST(a.createdAt, settings.timezone)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : subTab === 'orders' ? (
        <OrderHistoryView
          user={admin}
          hospitals={hospitals}
          products={products}
          units={units}
          settings={settings}
          refreshTrigger={ordersRefresh}
          heading="All Client Orders"
          subtitle="View, filter by client/hospital/product, update, cancel, or change status across all clients."
        />
      ) : subTab === 'users' ? (
        <AdminUsersTab admin={admin} users={users} hospitals={hospitals} settings={settings} onRefresh={refreshEverything} />
      ) : subTab === 'hospitals' ? (
        <AdminMastersTab mode="hospitals" admin={admin} hospitals={hospitals} products={products} units={units} settings={settings} onRefresh={refreshEverything} />
      ) : subTab === 'products' ? (
        <AdminMastersTab mode="products" admin={admin} hospitals={hospitals} products={products} units={units} settings={settings} onRefresh={refreshEverything} />
      ) : subTab === 'non-fdg-production' ? (
        <AdminNonFdgTab admin={admin} entries={nonFdgEntries} products={products} timezone={settings.timezone} onRefresh={refreshEverything} />
      ) : subTab === 'holidays' ? (
        <AdminHolidaysTab admin={admin} holidays={holidays} timezone={settings.timezone} onRefresh={refreshEverything} />
      ) : subTab === 'campaigns' ? (
        <AdminCampaignsTab admin={admin} campaigns={campaigns} documents={documents} onRefresh={refreshEverything} />
      ) : subTab === 'settings' ? (
        <AdminIntegrationsTab mode="settings" admin={admin} settings={settings} webhooks={webhooks} webhookLogs={webhookLogs} users={users} hospitals={hospitals} serverStatus={serverStatus} onRefresh={refreshEverything} />
      ) : subTab === 'webhooks' ? (
        <AdminIntegrationsTab mode="webhooks" admin={admin} settings={settings} webhooks={webhooks} webhookLogs={webhookLogs} users={users} hospitals={hospitals} serverStatus={serverStatus} onRefresh={refreshEverything} />
      ) : (
        <div className="space-y-6">
          {/* Unauthorized Access Attempts */}
          <div className="space-y-3">
            <h3 className="text-sm font-bold text-[#202124]">Unauthorized Access Attempts ({attempts.length})</h3>
            <div className="bg-white border border-gray-200 rounded-xl overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="bg-[#F7F8FA] border-b border-gray-200 text-[#5F6368]">
                    <th className="py-2.5 px-4 font-medium">Time</th>
                    <th className="py-2.5 px-4 font-medium">Name</th>
                    <th className="py-2.5 px-4 font-medium">Mobile</th>
                    <th className="py-2.5 px-4 font-medium">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {attempts.map((a) => (
                    <tr key={a.id}>
                      <td className="py-2.5 px-4 font-mono text-[#5F6368] whitespace-nowrap">{formatTimestampIST(a.createdAt, settings.timezone)}</td>
                      <td className="py-2.5 px-4 font-medium text-[#202124]">{a.attemptedName || '—'}</td>
                      <td className="py-2.5 px-4 font-mono text-[#202124]">{a.attemptedMobile || '—'}</td>
                      <td className="py-2.5 px-4 text-[#5F6368]">{a.reason}</td>
                    </tr>
                  ))}
                  {attempts.length === 0 && (
                    <tr><td colSpan={4} className="py-6 text-center text-[#5F6368]">No unauthorized attempts logged.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Admin Audit Trail */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold text-[#202124]">System Audit Logs</h3>
              <input
                type="text"
                value={logSearch}
                onChange={(e) => setLogSearch(e.target.value)}
                placeholder="Filter logs..."
                className="min-h-[34px] px-3 py-1 text-xs bg-white border border-gray-300 rounded-lg"
              />
            </div>
            <div className="bg-white border border-gray-200 rounded-xl overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead>
                  <tr className="bg-[#F7F8FA] border-b border-gray-200 text-[#5F6368]">
                    <th className="py-2.5 px-4 font-medium">Time</th>
                    <th className="py-2.5 px-4 font-medium">Action</th>
                    <th className="py-2.5 px-4 font-medium">Actor</th>
                    <th className="py-2.5 px-4 font-medium">Summary</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {auditLogs
                    .filter((l) => {
                      const q = logSearch.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        l.action.toLowerCase().includes(q) ||
                        l.actorName.toLowerCase().includes(q) ||
                        l.summary.toLowerCase().includes(q)
                      );
                    })
                    .map((l) => (
                      <tr key={l.id}>
                        <td className="py-2.5 px-4 font-mono text-[#5F6368] whitespace-nowrap">{formatTimestampIST(l.createdAt, settings.timezone)}</td>
                        <td className="py-2.5 px-4 font-mono text-[#202124]">{l.action}</td>
                        <td className="py-2.5 px-4 font-medium text-[#202124]">{l.actorName}</td>
                        <td className="py-2.5 px-4 text-[#5F6368]">{l.summary}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: 'green' | 'amber' | 'red' }) {
  const color =
    tone === 'green'
      ? 'text-[#15803D]'
      : tone === 'amber'
      ? 'text-[#C2410C]'
      : tone === 'red'
      ? 'text-[#B91C1C]'
      : 'text-[#202124]';
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-4">
      <div className="text-xs font-medium text-[#5F6368]">{label}</div>
      <div className={`text-2xl font-bold font-mono tabular-nums mt-1 ${color}`}>{value}</div>
    </div>
  );
}

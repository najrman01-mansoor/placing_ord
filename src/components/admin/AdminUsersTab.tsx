import { useMemo, useState } from 'react';
import { doc, setDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { Search, Plus, Download, X, Check, Ban, ShieldAlert, Save, RefreshCw, CheckCircle2, AlertCircle } from 'lucide-react';
import { db, OperationType, handleFirestoreError } from '../../lib/firebase';
import type { HospitalRecord, SystemSettingsRecord, UserProfile, UserRole, UserStatus } from '../../lib/types';
import { logAdminAction, syncMastersFromGoogleSheet } from '../../lib/services';
import {
  evaluateClientValidity,
  exportToCsv,
  formatDateDMY,
  formatTime12h,
  generateSafeId,
  getZonedTodayYmd,
  isValidMobile,
  sanitizeMobile,
} from '../../lib/utils';
import { UserStatusLabel } from '../StatusBadge';
import { TimeInput24h } from '../TimeInput24h';

interface AdminUsersTabProps {
  admin: UserProfile;
  users: UserProfile[];
  hospitals: HospitalRecord[];
  settings: SystemSettingsRecord;
  onRefresh: () => Promise<void>;
}

export function AdminUsersTab({ admin, users, hospitals, settings, onRefresh }: AdminUsersTabProps) {
  const todayYmd = getZonedTodayYmd(settings.timezone);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [nocFilter, setNocFilter] = useState('');
  const [modalUser, setModalUser] = useState<Partial<UserProfile> | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const [syncingSheet, setSyncingSheet] = useState(false);
  const [syncBanner, setSyncBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return users.filter((u) => {
      if (statusFilter && u.status !== statusFilter) return false;
      if (nocFilter) {
        const v = evaluateClientValidity(u, todayYmd);
        if (nocFilter === 'expiring' && v.nocStatus !== 'expiring_soon') return false;
        if (nocFilter === 'expired' && v.nocStatus !== 'expired' && v.nocStatus !== 'missing') return false;
        if (nocFilter === 'valid' && v.nocStatus !== 'valid') return false;
      }
      if (!q) return true;
      return (
        u.fullName.toLowerCase().includes(q) ||
        u.mobile.toLowerCase().includes(q) ||
        (u.email || '').toLowerCase().includes(q) ||
        (u.aerbNocNumber || '').toLowerCase().includes(q) ||
        (u.hospitalNames || []).some((h) => h.toLowerCase().includes(q))
      );
    });
  }, [users, search, statusFilter, nocFilter, todayYmd]);

  function openNewUser() {
    setIsNew(true);
    setError('');
    setModalUser({
      uid: generateSafeId('USR'),
      fullName: '',
      mobile: '',
      email: '',
      designation: '',
      organization: '',
      hospitalIds: [],
      hospitalNames: [],
      hospitalAddress: '',
      city: '',
      state: '',
      status: 'Approved',
      role: 'Hospital User',
      aerbNocNumber: '',
      aerbNocValidUntil: '',
      orderValidUntil: '',
      orderWindowStart: '',
      orderWindowEnd: '',
      allowPlaceOrder: true,
      customPlacementCutoff: '',
      customAllowedDaysAhead: null,
      allowUpdateOrder: true,
      customUpdateCutoff: '',
      allowCancelOrder: true,
      customCancelCutoff: '',
    });
  }

  function openEditUser(u: UserProfile) {
    setIsNew(false);
    setError('');
    setModalUser({
      ...u,
      hospitalIds: [...(u.hospitalIds || [])],
      hospitalNames: [...(u.hospitalNames || [])],
      allowPlaceOrder: u.allowPlaceOrder !== false,
      customPlacementCutoff: u.customPlacementCutoff || '',
      customAllowedDaysAhead: u.customAllowedDaysAhead ?? null,
      allowUpdateOrder: u.allowUpdateOrder !== false,
      customUpdateCutoff: u.customUpdateCutoff || '',
      allowCancelOrder: u.allowCancelOrder !== false,
      customCancelCutoff: u.customCancelCutoff || '',
    });
  }

  function toggleHospital(h: HospitalRecord) {
    if (!modalUser) return;
    const ids = new Set(modalUser.hospitalIds || []);
    if (ids.has(h.id)) ids.delete(h.id);
    else ids.add(h.id);
    const nextIds = Array.from(ids);
    const nextNames = hospitals.filter((x) => ids.has(x.id)).map((x) => x.name);
    setModalUser({ ...modalUser, hospitalIds: nextIds, hospitalNames: nextNames });
  }

  async function quickStatus(u: UserProfile, status: UserStatus) {
    try {
      await updateDoc(doc(db, 'users', u.uid), {
        status,
        updatedAt: serverTimestamp(),
      });
      await logAdminAction({
        actorUid: admin.uid,
        actorName: admin.fullName,
        action: `user.${status.toLowerCase()}`,
        targetType: 'user',
        targetId: u.uid,
        summary: `Set ${u.fullName} (${u.mobile}) status to ${status}.`,
      });
      await onRefresh();
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${u.uid}`);
    }
  }

  async function handleSaveUser(e: React.FormEvent) {
    e.preventDefault();
    if (!modalUser) return;
    if (!modalUser.fullName || modalUser.fullName.trim().length < 2) {
      setError('Full name is required.');
      return;
    }
    if (!modalUser.mobile || !isValidMobile(modalUser.mobile)) {
      setError('Valid mobile number is required.');
      return;
    }
    const uid = (modalUser.uid || generateSafeId('USR')).trim();
    setSaving(true);
    setError('');
    try {
      const rawDays = modalUser.customAllowedDaysAhead;
      const sanitizedDays =
        rawDays === null || rawDays === undefined || Number.isNaN(Number(rawDays)) || Number(rawDays) <= 0
          ? null
          : Math.max(1, Math.min(60, Math.floor(Number(rawDays))));

      const hhmm = (v?: string) => {
        const s = (v || '').trim();
        return /^(\d{2}):(\d{2})$/.test(s) ? s : '';
      };

      const payload = {
        uid,
        fullName: modalUser.fullName.trim().slice(0, 120),
        mobile: modalUser.mobile.trim().slice(0, 20),
        email: (modalUser.email || '').trim().slice(0, 160),
        designation: (modalUser.designation || '').trim().slice(0, 100),
        organization: (modalUser.organization || '').trim().slice(0, 160),
        hospitalIds: (modalUser.hospitalIds || []).slice(0, 30),
        hospitalNames: (modalUser.hospitalNames || []).slice(0, 30),
        hospitalAddress: (modalUser.hospitalAddress || '').trim().slice(0, 300),
        city: (modalUser.city || '').trim().slice(0, 80),
        state: (modalUser.state || '').trim().slice(0, 80),
        status: (modalUser.status || 'Pending') as UserStatus,
        role: (modalUser.role || 'Hospital User') as UserRole,
        aerbNocNumber: (modalUser.aerbNocNumber || '').trim().slice(0, 80),
        aerbNocValidUntil: (modalUser.aerbNocValidUntil || '').trim().slice(0, 16),
        orderValidUntil: (modalUser.orderValidUntil || '').trim().slice(0, 16),
        orderWindowStart: hhmm(modalUser.orderWindowStart),
        orderWindowEnd: hhmm(modalUser.orderWindowEnd),
        allowPlaceOrder: modalUser.allowPlaceOrder !== false,
        customPlacementCutoff: hhmm(modalUser.customPlacementCutoff),
        customAllowedDaysAhead: sanitizedDays,
        allowUpdateOrder: modalUser.allowUpdateOrder !== false,
        customUpdateCutoff: hhmm(modalUser.customUpdateCutoff),
        allowCancelOrder: modalUser.allowCancelOrder !== false,
        customCancelCutoff: hhmm(modalUser.customCancelCutoff),
        updatedAt: serverTimestamp(),
      };

      if (isNew) {
        await setDoc(doc(db, 'users', uid), { ...payload, createdAt: serverTimestamp() });
      } else {
        await updateDoc(doc(db, 'users', uid), payload);
      }

      await logAdminAction({
        actorUid: admin.uid,
        actorName: admin.fullName,
        action: isNew ? 'user.created' : 'user.updated',
        targetType: 'user',
        targetId: uid,
        summary: `${isNew ? 'Created' : 'Updated'} user ${payload.fullName} (${payload.status}, ${payload.hospitalIds.length} hospital(s)).`,
      });

      setModalUser(null);
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save user.');
    } finally {
      setSaving(false);
    }
  }

  function handleExport() {
    exportToCsv(
      'shreeji-users.csv',
      filtered.map((u) => ({
        UID: u.uid,
        Name: u.fullName,
        Mobile: u.mobile,
        Email: u.email || '',
        Designation: u.designation || '',
        Organization: u.organization || '',
        Hospitals: (u.hospitalNames || []).join('; '),
        City: u.city || '',
        State: u.state || '',
        Role: u.role,
        Status: u.status,
        'AERB NOC Number': u.aerbNocNumber || '',
        'NOC Valid Until': u.aerbNocValidUntil || '',
        'Order Valid Until': u.orderValidUntil || '',
        'Order Window Start': u.orderWindowStart || '',
        'Order Window End': u.orderWindowEnd || '',
        'Allow Place Order': u.allowPlaceOrder !== false ? 'Yes' : 'No',
        'Custom Place Cutoff': u.customPlacementCutoff || '',
        'Custom Max Days Ahead': u.customAllowedDaysAhead ?? '',
        'Allow Update Order': u.allowUpdateOrder !== false ? 'Yes' : 'No',
        'Custom Update Cutoff': u.customUpdateCutoff || '',
        'Allow Cancel Order': u.allowCancelOrder !== false ? 'Yes' : 'No',
        'Custom Cancel Cutoff': u.customCancelCutoff || '',
      }))
    );
  }

  async function handleSyncFromSheet() {
    setSyncingSheet(true);
    setSyncBanner(null);
    const res = await syncMastersFromGoogleSheet({
      admin,
      settings,
      existingHospitals: hospitals,
      existingUsers: users,
    });
    const extra = res.warnings.length > 0 ? ` (${res.warnings.join(' ')})` : '';
    setSyncBanner({ ok: res.ok, text: `${res.message}${extra}` });
    if (res.ok) await onRefresh();
    setSyncingSheet(false);
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 flex-1">
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="w-4 h-4 text-[#5F6368] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search name, mobile, NOC, or hospital..."
              className="w-full min-h-[38px] pl-9 pr-3 py-1.5 text-xs bg-white border border-gray-300 rounded-lg"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="min-h-[38px] px-3 py-1.5 text-xs bg-white border border-gray-300 rounded-lg"
          >
            <option value="">All Statuses</option>
            <option value="Pending">Pending</option>
            <option value="Approved">Approved</option>
            <option value="Rejected">Rejected</option>
            <option value="Suspended">Suspended</option>
          </select>
          <select
            value={nocFilter}
            onChange={(e) => setNocFilter(e.target.value)}
            className="min-h-[38px] px-3 py-1.5 text-xs bg-white border border-gray-300 rounded-lg"
          >
            <option value="">All NOC Status</option>
            <option value="expiring">NOC Expiring ≤30d</option>
            <option value="expired">NOC Expired / Missing</option>
            <option value="valid">NOC Valid</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleSyncFromSheet()}
            disabled={syncingSheet}
            className="min-h-[38px] px-3.5 py-2 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50 text-xs font-medium text-[#202124] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingSheet ? 'animate-spin' : ''}`} />
            {syncingSheet ? 'Syncing...' : 'Sync from Sheet'}
          </button>
          <button
            onClick={handleExport}
            className="min-h-[38px] px-3.5 py-2 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-xs font-medium text-[#202124] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" /> Export
          </button>
          <button
            onClick={openNewUser}
            className="min-h-[38px] px-4 py-2 rounded-lg bg-[#D71920] hover:bg-[#B9141A] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Add User
          </button>
        </div>
      </div>

      {syncBanner && (
        <div
          className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
            syncBanner.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {syncBanner.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{syncBanner.text}</span>
        </div>
      )}

      <div className="bg-white border border-gray-200 rounded-xl overflow-x-auto">
        <table className="w-full text-xs text-left">
          <thead>
            <tr className="border-b border-gray-200 text-[#5F6368] bg-[#F7F8FA]">
              <th className="py-3 px-4 font-medium">User</th>
              <th className="py-3 px-4 font-medium">Mobile</th>
              <th className="py-3 px-4 font-medium">Role</th>
              <th className="py-3 px-4 font-medium">Assigned Hospitals</th>
              <th className="py-3 px-4 font-medium">AERB NOC & Validity</th>
              <th className="py-3 px-4 font-medium">Order Rules</th>
              <th className="py-3 px-4 font-medium">Status</th>
              <th className="py-3 px-4 font-medium text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {filtered.map((u) => {
              const v = evaluateClientValidity(u, todayYmd);
              return (
              <tr key={u.uid} className="hover:bg-gray-50/70">
                <td className="py-3 px-4">
                  <div className="font-semibold text-[#202124]">{u.fullName}</div>
                  <div className="text-[#5F6368]">{u.email || u.organization || '—'}</div>
                </td>
                <td className="py-3 px-4 font-mono text-[#202124] whitespace-nowrap">{u.mobile}</td>
                <td className="py-3 px-4 text-[#202124]">{u.role}</td>
                <td className="py-3 px-4 text-[#5F6368] max-w-xs truncate">
                  {u.hospitalNames && u.hospitalNames.length > 0 ? u.hospitalNames.join(', ') : 'None assigned'}
                </td>
                <td className="py-3 px-4 whitespace-nowrap">
                  {u.role === 'Admin' ? (
                    <span className="text-[#5F6368]">Admin (exempt)</span>
                  ) : (
                    <div>
                      <div className="font-mono font-medium text-[#202124]">
                        {v.nocNumber || 'No NOC'}
                      </div>
                      <div
                        className={`text-[11px] font-mono ${
                          v.nocStatus === 'valid'
                            ? 'text-emerald-700'
                            : v.nocStatus === 'expiring_soon'
                            ? 'text-amber-700 font-semibold'
                            : 'text-red-700 font-semibold'
                        }`}
                      >
                        {v.nocValidUntil
                          ? `${formatDateDMY(v.nocValidUntil)}${
                              v.nocDaysLeft !== null
                                ? ` (${v.nocDaysLeft < 0 ? `Exp ${Math.abs(v.nocDaysLeft)}d` : `${v.nocDaysLeft}d`})`
                                : ''
                            }`
                          : 'Validity missing'}
                      </div>
                      {(v.orderWindowStart || v.orderWindowEnd) && (
                        <div className="text-[11px] text-[#5F6368] font-mono">
                          {v.orderWindowStart ? formatTime12h(v.orderWindowStart) : '12:00 AM'}–{v.orderWindowEnd ? formatTime12h(v.orderWindowEnd) : '11:59 PM'}
                        </div>
                      )}
                    </div>
                  )}
                </td>
                <td className="py-3 px-4 whitespace-nowrap">
                  {u.role === 'Admin' ? (
                    <span className="text-[#5F6368]">Full access</span>
                  ) : (
                    <div className="space-y-0.5 text-[11px]">
                      <div className={u.allowPlaceOrder === false ? 'text-red-700 font-semibold' : 'text-[#202124]'}>
                        Place:{' '}
                        {u.allowPlaceOrder === false
                          ? 'Blocked'
                          : u.customPlacementCutoff
                          ? `≤ ${formatTime12h(u.customPlacementCutoff)}`
                          : `Global (${formatTime12h(settings.placementCutoff)})`}
                        {u.allowPlaceOrder !== false && u.customAllowedDaysAhead ? ` · ${u.customAllowedDaysAhead}d` : ''}
                      </div>
                      <div className={u.allowUpdateOrder === false ? 'text-red-700 font-semibold' : 'text-[#5F6368]'}>
                        Update:{' '}
                        {u.allowUpdateOrder === false
                          ? 'Blocked'
                          : u.customUpdateCutoff
                          ? `≤ ${formatTime12h(u.customUpdateCutoff)}`
                          : 'Global'}
                      </div>
                      <div className={u.allowCancelOrder === false ? 'text-red-700 font-semibold' : 'text-[#5F6368]'}>
                        Cancel:{' '}
                        {u.allowCancelOrder === false
                          ? 'Blocked'
                          : u.customCancelCutoff
                          ? `≤ ${formatTime12h(u.customCancelCutoff)}`
                          : 'Global'}
                      </div>
                    </div>
                  )}
                </td>
                <td className="py-3 px-4">
                  <UserStatusLabel status={u.status} />
                </td>
                <td className="py-3 px-4">
                  <div className="flex items-center justify-end gap-1.5">
                    {u.status !== 'Approved' && (
                      <button
                        onClick={() => void quickStatus(u, 'Approved')}
                        title="Approve"
                        className="px-2 py-1 rounded border border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Check className="w-3 h-3" /> Approve
                      </button>
                    )}
                    {u.status === 'Pending' && (
                      <button
                        onClick={() => void quickStatus(u, 'Rejected')}
                        title="Reject"
                        className="px-2 py-1 rounded border border-red-200 bg-red-50 text-red-800 hover:bg-red-100 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <ShieldAlert className="w-3 h-3" /> Reject
                      </button>
                    )}
                    {u.status === 'Approved' && u.uid !== admin.uid && (
                      <button
                        onClick={() => void quickStatus(u, 'Suspended')}
                        title="Suspend"
                        className="px-2 py-1 rounded border border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Ban className="w-3 h-3" /> Suspend
                      </button>
                    )}
                    <button
                      onClick={() => openEditUser(u)}
                      className="px-2.5 py-1 rounded border border-gray-300 bg-white text-[#202124] hover:bg-gray-50 cursor-pointer"
                    >
                      Edit
                    </button>
                  </div>
                </td>
              </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={8} className="py-8 text-center text-[#5F6368]">No users match your filters.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Add / Edit User Modal */}
      {modalUser && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveUser}
            className="w-full max-w-2xl bg-white rounded-xl border border-gray-200 max-h-[90vh] flex flex-col"
          >
            <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
              <h3 className="text-lg font-bold text-[#202124]">{isNew ? 'Add Authorized User' : 'Edit User & Hospital Permissions'}</h3>
              <button type="button" onClick={() => setModalUser(null)} className="p-1.5 rounded-lg hover:bg-gray-100 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-6 overflow-y-auto space-y-4">
              {error && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">{error}</div>}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">Full Name *</label>
                  <input
                    required
                    value={modalUser.fullName || ''}
                    onChange={(e) => setModalUser({ ...modalUser, fullName: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">Mobile Number *</label>
                  <input
                    required
                    value={modalUser.mobile || ''}
                    onChange={(e) => setModalUser({ ...modalUser, mobile: sanitizeMobile(e.target.value) })}
                    className="w-full px-3 py-2 text-sm font-mono border border-gray-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">Email</label>
                  <input
                    type="email"
                    value={modalUser.email || ''}
                    onChange={(e) => setModalUser({ ...modalUser, email: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">Organization</label>
                  <input
                    value={modalUser.organization || ''}
                    onChange={(e) => setModalUser({ ...modalUser, organization: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">Role</label>
                  <select
                    value={modalUser.role || 'Hospital User'}
                    onChange={(e) => setModalUser({ ...modalUser, role: e.target.value as UserRole })}
                    className="w-full px-3 py-2 text-sm bg-white border border-gray-300 rounded-lg"
                  >
                    <option value="Hospital User">Hospital User</option>
                    <option value="Client">Client</option>
                    <option value="Admin">Admin</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">Account Status</label>
                  <select
                    value={modalUser.status || 'Pending'}
                    onChange={(e) => setModalUser({ ...modalUser, status: e.target.value as UserStatus })}
                    className="w-full px-3 py-2 text-sm bg-white border border-gray-300 rounded-lg"
                  >
                    <option value="Pending">Pending</option>
                    <option value="Approved">Approved</option>
                    <option value="Rejected">Rejected</option>
                    <option value="Suspended">Suspended</option>
                  </select>
                </div>
              </div>

              <div className="pt-3 border-t border-gray-100 space-y-4">
                <div className="text-xs font-semibold text-[#202124]">
                  AERB NOC & Per-Client Order / Update / Cancel Rules
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label className="block text-xs font-medium text-[#5F6368] mb-1">AERB NOC Number</label>
                    <input
                      value={modalUser.aerbNocNumber || ''}
                      onChange={(e) => setModalUser({ ...modalUser, aerbNocNumber: e.target.value })}
                      placeholder="e.g. AERB/RSD/NM/2026/00123"
                      maxLength={80}
                      className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-[#5F6368] mb-1">AERB NOC Valid Until</label>
                    <input
                      type="date"
                      value={modalUser.aerbNocValidUntil || ''}
                      onChange={(e) => setModalUser({ ...modalUser, aerbNocValidUntil: e.target.value })}
                      className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
                    />
                  </div>
                </div>

                {/* Place Order Rules */}
                <div className="p-3.5 rounded-lg bg-[#F7F8FA] border border-gray-200 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#202124]">Place Order Rules</span>
                    <label className="inline-flex items-center gap-2 text-xs font-medium text-[#202124] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={modalUser.allowPlaceOrder !== false}
                        onChange={(e) => setModalUser({ ...modalUser, allowPlaceOrder: e.target.checked })}
                        className="accent-[#D71920]"
                      />
                      Allow placing orders
                    </label>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    <div>
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <label className="block text-[11px] font-medium text-[#5F6368]">
                          Daily Cutoff (blank = global {formatTime12h(settings.placementCutoff)})
                        </label>
                        {modalUser.customPlacementCutoff && (
                          <button
                            type="button"
                            onClick={() => setModalUser({ ...modalUser, customPlacementCutoff: '' })}
                            className="text-[11px] font-medium text-[#D71920] hover:underline shrink-0 cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <TimeInput24h
                        value={modalUser.customPlacementCutoff || ''}
                        onChange={(val) => setModalUser({ ...modalUser, customPlacementCutoff: val })}
                        placeholder="HH:MM"
                        className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <label className="block text-[11px] font-medium text-[#5F6368]">
                          Max Days Ahead (1–60, blank = {settings.allowedOrderDaysAhead})
                        </label>
                        {modalUser.customAllowedDaysAhead !== null && modalUser.customAllowedDaysAhead !== undefined && (
                          <button
                            type="button"
                            onClick={() => setModalUser({ ...modalUser, customAllowedDaysAhead: null })}
                            className="text-[11px] font-medium text-[#D71920] hover:underline shrink-0 cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <input
                        type="number"
                        min={1}
                        max={60}
                        placeholder={String(settings.allowedOrderDaysAhead)}
                        value={modalUser.customAllowedDaysAhead ?? ''}
                        onChange={(e) =>
                          setModalUser({
                            ...modalUser,
                            customAllowedDaysAhead: e.target.value ? Number(e.target.value) : null,
                          })
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-gray-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <label className="block text-[11px] font-medium text-[#5F6368]">Order Validity Until (optional)</label>
                        {modalUser.orderValidUntil && (
                          <button
                            type="button"
                            onClick={() => setModalUser({ ...modalUser, orderValidUntil: '' })}
                            className="text-[11px] font-medium text-[#D71920] hover:underline shrink-0 cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <input
                        type="date"
                        value={modalUser.orderValidUntil || ''}
                        onChange={(e) => setModalUser({ ...modalUser, orderValidUntil: e.target.value })}
                        className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-gray-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <label className="block text-[11px] font-medium text-[#5F6368]">Order Window Start</label>
                        {modalUser.orderWindowStart && (
                          <button
                            type="button"
                            onClick={() => setModalUser({ ...modalUser, orderWindowStart: '' })}
                            className="text-[11px] font-medium text-[#D71920] hover:underline shrink-0 cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <TimeInput24h
                        value={modalUser.orderWindowStart || ''}
                        onChange={(val) => setModalUser({ ...modalUser, orderWindowStart: val })}
                        placeholder="HH:MM"
                        className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
                      />
                    </div>
                    <div>
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <label className="block text-[11px] font-medium text-[#5F6368]">Order Window End</label>
                        {modalUser.orderWindowEnd && (
                          <button
                            type="button"
                            onClick={() => setModalUser({ ...modalUser, orderWindowEnd: '' })}
                            className="text-[11px] font-medium text-[#D71920] hover:underline shrink-0 cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <TimeInput24h
                        value={modalUser.orderWindowEnd || ''}
                        onChange={(val) => setModalUser({ ...modalUser, orderWindowEnd: val })}
                        placeholder="HH:MM"
                        className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
                      />
                    </div>
                  </div>
                  {modalUser.orderWindowStart &&
                    modalUser.orderWindowEnd &&
                    modalUser.orderWindowEnd !== '00:00' &&
                    modalUser.orderWindowStart >= modalUser.orderWindowEnd && (
                      <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
                        Order Window Start should be earlier than Order Window End (or use 11:59 PM / 12:00 AM for end of day, or click Clear on both to keep ordering open all day).
                      </div>
                    )}
                </div>

                {/* Update & Cancel Order Rules */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="p-3.5 rounded-lg bg-[#F7F8FA] border border-gray-200 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#202124]">Update Order Rules</span>
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-[#202124] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={modalUser.allowUpdateOrder !== false}
                          onChange={(e) => setModalUser({ ...modalUser, allowUpdateOrder: e.target.checked })}
                          className="accent-[#D71920]"
                        />
                        Allow update
                      </label>
                    </div>
                    <div>
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <label className="block text-[11px] font-medium text-[#5F6368]">
                          Daily Cutoff (blank = global {formatTime12h(settings.updateCutoff)})
                        </label>
                        {modalUser.customUpdateCutoff && (
                          <button
                            type="button"
                            onClick={() => setModalUser({ ...modalUser, customUpdateCutoff: '' })}
                            className="text-[11px] font-medium text-[#D71920] hover:underline shrink-0 cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <TimeInput24h
                        value={modalUser.customUpdateCutoff || ''}
                        onChange={(val) => setModalUser({ ...modalUser, customUpdateCutoff: val })}
                        placeholder="HH:MM"
                        className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
                      />
                    </div>
                  </div>

                  <div className="p-3.5 rounded-lg bg-[#F7F8FA] border border-gray-200 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[#202124]">Cancel Order Rules</span>
                      <label className="inline-flex items-center gap-2 text-xs font-medium text-[#202124] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={modalUser.allowCancelOrder !== false}
                          onChange={(e) => setModalUser({ ...modalUser, allowCancelOrder: e.target.checked })}
                          className="accent-[#D71920]"
                        />
                        Allow cancel
                      </label>
                    </div>
                    <div>
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <label className="block text-[11px] font-medium text-[#5F6368]">
                          Daily Cutoff (blank = global {formatTime12h(settings.cancelCutoff)})
                        </label>
                        {modalUser.customCancelCutoff && (
                          <button
                            type="button"
                            onClick={() => setModalUser({ ...modalUser, customCancelCutoff: '' })}
                            className="text-[11px] font-medium text-[#D71920] hover:underline shrink-0 cursor-pointer"
                          >
                            Clear
                          </button>
                        )}
                      </div>
                      <TimeInput24h
                        value={modalUser.customCancelCutoff || ''}
                        onChange={(val) => setModalUser({ ...modalUser, customCancelCutoff: val })}
                        placeholder="HH:MM"
                        className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#202124] mb-2">
                  Assigned Hospitals ({(modalUser.hospitalIds || []).length} selected)
                </label>
                {hospitals.length === 0 ? (
                  <p className="text-xs text-[#5F6368]">Add hospitals first under the Hospitals tab.</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto p-2 border border-gray-200 rounded-lg">
                    {hospitals.map((h) => {
                      const checked = (modalUser.hospitalIds || []).includes(h.id);
                      return (
                        <label
                          key={h.id}
                          className={`flex items-center gap-2.5 p-2 rounded-lg text-xs cursor-pointer border ${
                            checked ? 'border-[#D71920]/40 bg-[#FDF2F2]' : 'border-transparent hover:bg-gray-50'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleHospital(h)}
                            className="accent-[#D71920]"
                          />
                          <span className="truncate font-medium text-[#202124]">{h.name}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
            <div className="px-6 py-4 border-t border-gray-100 flex justify-end gap-3">
              <button type="button" onClick={() => setModalUser(null)} className="px-4 py-2 text-xs font-medium rounded-lg border border-gray-300 cursor-pointer">
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 text-xs font-semibold rounded-lg bg-[#D71920] hover:bg-[#B9141A] text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : 'Save User'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

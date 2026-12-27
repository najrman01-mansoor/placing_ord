import { useState } from 'react';
import { doc, updateDoc, serverTimestamp } from 'firebase/firestore';
import { Building2, CheckCircle2, Save, ShieldCheck, AlertTriangle, ShieldAlert } from 'lucide-react';
import { db, OperationType, handleFirestoreError } from '../lib/firebase';
import type { UserProfile } from '../lib/types';
import { evaluateClientValidity, formatDateDMY, formatTime12h, getZonedCurrentMinutes, getZonedTodayYmd } from '../lib/utils';
import { UserStatusLabel } from './StatusBadge';

interface ProfileViewProps {
  user: UserProfile;
  timezone?: string;
  onProfileUpdated: (updated: UserProfile) => void;
}

export function ProfileView({ user, timezone = 'Asia/Kolkata', onProfileUpdated }: ProfileViewProps) {
  const validity = evaluateClientValidity(user, getZonedTodayYmd(timezone), getZonedCurrentMinutes(timezone));
  const [fullName, setFullName] = useState(user.fullName);
  const [designation, setDesignation] = useState(user.designation || '');
  const [organization, setOrganization] = useState(user.organization || '');
  const [hospitalAddress, setHospitalAddress] = useState(user.hospitalAddress || '');
  const [city, setCity] = useState(user.city || '');
  const [state, setState] = useState(user.state || '');
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState('');
  const [error, setError] = useState('');

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSavedMsg('');
    setError('');
    try {
      await updateDoc(doc(db, 'users', user.uid), {
        fullName: fullName.trim().slice(0, 120),
        designation: designation.trim().slice(0, 100),
        organization: organization.trim().slice(0, 160),
        hospitalAddress: hospitalAddress.trim().slice(0, 300),
        city: city.trim().slice(0, 80),
        state: state.trim().slice(0, 80),
        updatedAt: serverTimestamp(),
      });
      onProfileUpdated({
        ...user,
        fullName: fullName.trim(),
        designation: designation.trim(),
        organization: organization.trim(),
        hospitalAddress: hospitalAddress.trim(),
        city: city.trim(),
        state: state.trim(),
      });
      setSavedMsg('Profile details updated.');
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}`);
      } catch {
        setError('Could not update profile. Please try again.');
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h2 className="text-xl sm:text-2xl font-bold text-[#202124] tracking-tight">Account Profile</h2>
        <p className="text-sm text-[#5F6368] mt-1">
          Your mobile number and hospital permissions are managed by Shreeji administration.
        </p>
      </div>

      <div className="bg-white border border-gray-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-gray-100">
          <div>
            <div className="text-lg font-bold text-[#202124]">{user.fullName}</div>
            <div className="text-xs text-[#5F6368] mt-0.5">
              {user.role} · <span className="font-mono">{user.mobile}</span>
              {user.email ? ` · ${user.email}` : ''}
            </div>
          </div>
          <UserStatusLabel status={user.status} />
        </div>

        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Full Name</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                maxLength={120}
                className="w-full min-h-[42px] px-3.5 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:border-[#D71920]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">
                Registered Mobile Number (locked)
              </label>
              <div className="min-h-[42px] px-3.5 py-2.5 text-sm font-mono text-[#5F6368] bg-[#F7F8FA] border border-gray-200 rounded-lg">
                {user.mobile}
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Designation</label>
              <input
                type="text"
                value={designation}
                onChange={(e) => setDesignation(e.target.value)}
                maxLength={100}
                className="w-full min-h-[42px] px-3.5 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:border-[#D71920]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Organization / Company</label>
              <input
                type="text"
                value={organization}
                onChange={(e) => setOrganization(e.target.value)}
                maxLength={160}
                className="w-full min-h-[42px] px-3.5 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:border-[#D71920]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#5F6368] mb-1">Hospital Address</label>
            <input
              type="text"
              value={hospitalAddress}
              onChange={(e) => setHospitalAddress(e.target.value)}
              maxLength={300}
              className="w-full min-h-[42px] px-3.5 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:border-[#D71920]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">City</label>
              <input
                type="text"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                maxLength={80}
                className="w-full min-h-[42px] px-3.5 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:border-[#D71920]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">State</label>
              <input
                type="text"
                value={state}
                onChange={(e) => setState(e.target.value)}
                maxLength={80}
                className="w-full min-h-[42px] px-3.5 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:border-[#D71920]"
              />
            </div>
          </div>

          {error && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">{error}</div>}
          {savedMsg && (
            <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 inline-flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4" />
              {savedMsg}
            </div>
          )}

          <div className="pt-2 flex justify-end">
            <button
              type="submit"
              disabled={saving}
              className="min-h-[42px] px-5 py-2 rounded-lg bg-[#D71920] hover:bg-[#B9141A] text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
            >
              <Save className="w-4 h-4" />
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      </div>

      {/* AERB NOC & Ordering Validity */}
      <div className="bg-white border border-gray-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#202124] inline-flex items-center gap-2">
            {validity.isAdmin || validity.nocStatus === 'valid' ? (
              <ShieldCheck className="w-4 h-4 text-emerald-700" />
            ) : validity.nocStatus === 'expiring_soon' ? (
              <AlertTriangle className="w-4 h-4 text-amber-600" />
            ) : (
              <ShieldAlert className="w-4 h-4 text-[#D71920]" />
            )}
            AERB NOC & Order Placement Validity
          </h3>
          {!validity.isAdmin && (
            <span
              className={`text-xs font-semibold ${
                validity.nocStatus === 'valid'
                  ? 'text-emerald-700'
                  : validity.nocStatus === 'expiring_soon'
                  ? 'text-amber-700'
                  : 'text-red-700'
              }`}
            >
              {validity.nocStatus === 'valid'
                ? 'Active'
                : validity.nocStatus === 'expiring_soon'
                ? `Renewal Due (${validity.nocDaysLeft}d left)`
                : validity.nocStatus === 'expired'
                ? 'Expired'
                : 'Not Registered'}
            </span>
          )}
        </div>
        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
          <div>
            <dt className="text-[#5F6368]">AERB NOC Number</dt>
            <dd className="font-mono font-semibold text-[#202124] mt-0.5">{validity.nocNumber || 'Not assigned'}</dd>
          </div>
          <div>
            <dt className="text-[#5F6368]">AERB NOC Valid Until</dt>
            <dd className="font-mono font-semibold text-[#202124] mt-0.5">
              {validity.nocValidUntil ? formatDateDMY(validity.nocValidUntil) : 'Not assigned'}
            </dd>
          </div>
          <div>
            <dt className="text-[#5F6368]">Order Validity Date</dt>
            <dd className="font-mono font-semibold text-[#202124] mt-0.5">
              {validity.orderValidUntil ? formatDateDMY(validity.orderValidUntil) : 'Follows NOC validity'}
            </dd>
          </div>
          <div>
            <dt className="text-[#5F6368]">Assigned Ordering Time Window</dt>
            <dd className="font-mono font-semibold text-[#202124] mt-0.5">
              {validity.orderWindowStart || validity.orderWindowEnd
                ? `${validity.orderWindowStart ? formatTime12h(validity.orderWindowStart) : '12:00 AM'} – ${validity.orderWindowEnd ? formatTime12h(validity.orderWindowEnd) : '11:59 PM'} IST`
                : 'Standard global cutoff'}
            </dd>
          </div>
        </dl>
        {validity.renewalAlertNeeded && (
          <div
            className={`p-3 rounded-lg border text-xs ${
              validity.nocStatus === 'expiring_soon'
                ? 'bg-amber-50 border-amber-200 text-amber-900'
                : 'bg-red-50 border-red-200 text-red-900'
            }`}
          >
            {validity.nocStatus === 'expiring_soon'
              ? `Your AERB NOC will expire in ${validity.nocDaysLeft} day(s). Please share your renewed NOC certificate with Shreeji administration.`
              : 'Your AERB NOC is missing or expired. Order placement is locked until Shreeji administration updates your NOC record.'}
          </div>
        )}
      </div>

      {/* Authorized Hospitals */}
      <div className="bg-white border border-gray-200 rounded-xl p-6">
        <h3 className="text-sm font-semibold text-[#202124] mb-3">Authorized Hospitals</h3>
        {!user.hospitalNames || user.hospitalNames.length === 0 ? (
          <p className="text-xs text-[#5F6368]">No hospitals currently assigned.</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {user.hospitalNames.map((name, i) => (
              <li key={`${name}-${i}`} className="py-2.5 text-sm text-[#202124] flex items-center gap-2.5">
                <Building2 className="w-4 h-4 text-[#5F6368]" />
                {name}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

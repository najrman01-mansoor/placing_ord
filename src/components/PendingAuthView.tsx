import { useState } from 'react';
import { doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { Clock, ShieldAlert, Ban, LogOut, CheckCircle2 } from 'lucide-react';
import { db, OperationType, handleFirestoreError } from '../lib/firebase';
import type { UserProfile } from '../lib/types';
import { recordUnauthorizedAttempt } from '../lib/services';
import { isValidMobile, sanitizeMobile } from '../lib/utils';

interface PendingAuthViewProps {
  firebaseUid: string;
  firebaseEmail: string;
  firebaseDisplayName: string;
  existingProfile: UserProfile | null;
  onProfileSubmitted: (profile: UserProfile) => void;
  onSignOut: () => void;
}

export function PendingAuthView({
  firebaseUid,
  firebaseEmail,
  firebaseDisplayName,
  existingProfile,
  onProfileSubmitted,
  onSignOut,
}: PendingAuthViewProps) {
  const [fullName, setFullName] = useState(firebaseDisplayName || '');
  const [mobile, setMobile] = useState('');
  const [designation, setDesignation] = useState('');
  const [organization, setOrganization] = useState('');
  const [hospitalNamesText, setHospitalNamesText] = useState('');
  const [hospitalAddress, setHospitalAddress] = useState('');
  const [city, setCity] = useState('');
  const [state, setState] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    if (fullName.trim().length < 2) {
      setError('Please enter your full name.');
      return;
    }
    if (!isValidMobile(mobile)) {
      setError('Please enter a valid registered mobile number (7–15 digits).');
      return;
    }

    setSubmitting(true);
    try {
      const requestedHospitals = hospitalNamesText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 30);

      const newProfile = {
        uid: firebaseUid,
        fullName: fullName.trim().slice(0, 120),
        mobile: mobile.trim().slice(0, 20),
        email: (firebaseEmail || '').slice(0, 160),
        designation: designation.trim().slice(0, 100),
        organization: organization.trim().slice(0, 160),
        hospitalIds: [] as string[],
        hospitalNames: requestedHospitals,
        hospitalAddress: hospitalAddress.trim().slice(0, 300),
        city: city.trim().slice(0, 80),
        state: state.trim().slice(0, 80),
        status: 'Pending' as const,
        role: 'Hospital User' as const,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };

      await setDoc(doc(db, 'users', firebaseUid), newProfile);

      // Record access request alert for admin review
      await recordUnauthorizedAttempt({
        attemptedName: newProfile.fullName,
        attemptedMobile: newProfile.mobile,
        attemptedEmail: newProfile.email,
        userId: firebaseUid,
        reason: 'New user registration submitted — awaiting administrator approval.',
        attemptedPath: 'registration',
      });

      onProfileSubmitted({
        ...newProfile,
        createdAt: undefined,
        updatedAt: undefined,
      });
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.CREATE, `users/${firebaseUid}`);
      } catch {
        setError('Could not submit registration. Please verify your details and try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  // Already registered but NOT Approved
  if (existingProfile) {
    const isPending = existingProfile.status === 'Pending';
    const isSuspended = existingProfile.status === 'Suspended';
    return (
      <div className="min-h-screen bg-[#F7F8FA] flex items-center justify-center p-4 sm:p-8">
        <div className="max-w-lg w-full bg-white border border-gray-200 rounded-xl p-6 sm:p-8">
          <div className="flex items-center justify-between mb-6 pb-4 border-b border-gray-100">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded bg-[#D71920] text-white flex items-center justify-center font-extrabold text-sm">
                S
              </div>
              <span className="font-extrabold text-lg tracking-tight text-[#202124]">SHREEJI</span>
            </div>
            <button
              onClick={onSignOut}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5F6368] hover:text-[#202124] px-3 py-1.5 rounded-lg border border-gray-200 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>

          <div
            className={`w-12 h-12 rounded-full flex items-center justify-center mb-4 ${
              isPending ? 'bg-amber-50 text-amber-700' : 'bg-red-50 text-red-700'
            }`}
          >
            {isPending ? <Clock className="w-6 h-6" /> : isSuspended ? <Ban className="w-6 h-6" /> : <ShieldAlert className="w-6 h-6" />}
          </div>

          <h2 className="text-xl font-bold text-[#202124]">
            {isPending
              ? 'Account Pending Approval'
              : isSuspended
              ? 'Account Suspended'
              : 'Authorization Denied'}
          </h2>

          <div className="mt-4 p-4 rounded-lg bg-red-50 border border-red-200 text-sm text-red-900 font-medium">
            Your mobile number is not authorized to place orders. Please contact the Shreeji administration.
          </div>

          <p className="mt-4 text-sm text-[#5F6368] leading-relaxed">
            {isPending
              ? 'Your registration has been received and is awaiting review by Shreeji Imaging and Diagnostics Centre administration. Once approved and assigned to your hospital(s), you will gain full access to order placement.'
              : 'Please contact Shreeji Imaging and Diagnostics Centre Pvt. Ltd. administration to review your account status.'}
          </p>

          <dl className="mt-6 pt-5 border-t border-gray-100 grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div>
              <dt className="text-[#5F6368]">Registered Name</dt>
              <dd className="font-medium text-[#202124] mt-0.5">{existingProfile.fullName}</dd>
            </div>
            <div>
              <dt className="text-[#5F6368]">Mobile Number</dt>
              <dd className="font-mono font-medium text-[#202124] mt-0.5">{existingProfile.mobile}</dd>
            </div>
            <div>
              <dt className="text-[#5F6368]">Organization</dt>
              <dd className="font-medium text-[#202124] mt-0.5">{existingProfile.organization || '—'}</dd>
            </div>
            <div>
              <dt className="text-[#5F6368]">Status</dt>
              <dd className="font-semibold text-[#202124] mt-0.5">{existingProfile.status}</dd>
            </div>
          </dl>
        </div>
      </div>
    );
  }

  // New user registration form
  return (
    <div className="min-h-screen bg-[#F7F8FA] flex items-center justify-center p-4 sm:p-8">
      <div className="max-w-2xl w-full bg-white border border-gray-200 rounded-xl p-6 sm:p-8">
        <div className="flex items-center justify-between mb-6 pb-4 border-b border-gray-100">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded bg-[#D71920] text-white flex items-center justify-center font-extrabold text-sm">
              S
            </div>
            <div>
              <div className="font-extrabold text-lg tracking-tight text-[#202124] leading-none">SHREEJI</div>
              <div className="text-xs text-[#5F6368] mt-0.5">Hospital Representative Registration</div>
            </div>
          </div>
          <button
            onClick={onSignOut}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#5F6368] hover:text-[#202124] px-3 py-1.5 rounded-lg border border-gray-200 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>

        <div className="mb-5 p-3.5 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
          <span>
            Signed in as <strong>{firebaseEmail}</strong>. Your mobile number is not authorized to place orders yet. Complete this registration for administrator approval.
          </span>
        </div>

        {error && (
          <div className="mb-4 p-3 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800">
            {error}
          </div>
        )}

        <form onSubmit={handleRegister} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#202124] mb-1">Full Name *</label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                maxLength={120}
                className="w-full px-3.5 py-2.5 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#202124] mb-1">Registered Mobile Number *</label>
              <input
                type="tel"
                required
                value={mobile}
                onChange={(e) => setMobile(sanitizeMobile(e.target.value))}
                placeholder="e.g. 9876543210"
                className="w-full px-3.5 py-2.5 text-sm font-mono border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#202124] mb-1">Designation</label>
              <input
                type="text"
                value={designation}
                onChange={(e) => setDesignation(e.target.value)}
                placeholder="e.g. Nuclear Medicine Officer"
                maxLength={100}
                className="w-full px-3.5 py-2.5 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#202124] mb-1">Organization / Company</label>
              <input
                type="text"
                value={organization}
                onChange={(e) => setOrganization(e.target.value)}
                maxLength={160}
                className="w-full px-3.5 py-2.5 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#202124] mb-1">
              Associated Hospital Name(s) <span className="text-[#5F6368] font-normal">(comma-separated)</span>
            </label>
            <input
              type="text"
              value={hospitalNamesText}
              onChange={(e) => setHospitalNamesText(e.target.value)}
              placeholder="e.g. Apollo Cancer Centre, Sterling Hospital"
              className="w-full px-3.5 py-2.5 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[#202124] mb-1">Hospital Address</label>
            <input
              type="text"
              value={hospitalAddress}
              onChange={(e) => setHospitalAddress(e.target.value)}
              maxLength={300}
              className="w-full px-3.5 py-2.5 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-[#202124] mb-1">City</label>
              <input
                type="text"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                maxLength={80}
                className="w-full px-3.5 py-2.5 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#202124] mb-1">State</label>
              <input
                type="text"
                value={state}
                onChange={(e) => setState(e.target.value)}
                maxLength={80}
                className="w-full px-3.5 py-2.5 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
              />
            </div>
          </div>

          <div className="pt-3 flex justify-end">
            <button
              type="submit"
              disabled={submitting}
              className="min-h-[44px] px-6 py-2.5 rounded-lg bg-[#D71920] hover:bg-[#B9141A] text-white text-sm font-semibold flex items-center gap-2 transition-colors disabled:opacity-60 cursor-pointer"
            >
              <CheckCircle2 className="w-4 h-4" />
              {submitting ? 'Submitting...' : 'Request Authorization'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

import { useState } from 'react';
import { ShieldAlert, ShieldCheck, PhoneCall, ArrowRight, CheckCircle2 } from 'lucide-react';
import { recordUnauthorizedAttempt } from '../lib/services';
import { isValidMobile, sanitizeMobile } from '../lib/utils';

interface LoginViewProps {
  onGoogleSignIn: () => Promise<void>;
  signingIn: boolean;
  authError: string;
}

export function LoginView({ onGoogleSignIn, signingIn, authError }: LoginViewProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const [showUnauthForm, setShowUnauthForm] = useState(false);
  const [visitorName, setVisitorName] = useState('');
  const [visitorMobile, setVisitorMobile] = useState('');
  const [submittingCheck, setSubmittingCheck] = useState(false);
  const [unauthMessage, setUnauthMessage] = useState('');

  async function handleUnauthorizedCheck(e: React.FormEvent) {
    e.preventDefault();
    if (!visitorMobile.trim() || !isValidMobile(visitorMobile)) {
      setUnauthMessage('Please enter a valid mobile number (7–15 digits).');
      return;
    }
    setSubmittingCheck(true);
    try {
      await recordUnauthorizedAttempt({
        attemptedName: visitorName.trim(),
        attemptedMobile: visitorMobile.trim(),
        reason: 'Unauthenticated visitor attempted mobile authorization check from login screen.',
        attemptedPath: 'login-check',
      });
      setUnauthMessage(
        'Your mobile number is not authorized to place orders. Please contact the Shreeji administration.'
      );
    } finally {
      setSubmittingCheck(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#F7F8FA] grid grid-cols-1 lg:grid-cols-12">
      {/* Left: Visual Anchor */}
      <div className="relative hidden lg:flex lg:col-span-6 xl:col-span-7 bg-[#1A1C1F] overflow-hidden items-stretch">
        {!imgFailed ? (
          <img
            src="/src/assets/images/shreeji_clinical_lab_1798358792787.jpg"
            alt="SHREEJI Nuclear Medicine and PET-CT Laboratory"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="w-full h-full object-cover opacity-85"
          />
        ) : (
          <div className="w-full h-full bg-gradient-to-br from-[#202124] via-[#2C181A] to-[#D71920]/40" />
        )}
        <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/35 to-black/20" />
        <div className="absolute inset-x-0 bottom-0 p-10 xl:p-14 text-white">
          <div className="inline-flex items-center gap-2 text-xs font-medium tracking-wider text-white/80 uppercase mb-4">
            <span className="w-8 h-[2px] bg-[#D71920]" aria-hidden="true" />
            Radiopharmaceutical Supply Portal
          </div>
          <h2 className="text-3xl xl:text-4xl font-bold tracking-tight leading-tight max-w-xl [text-wrap:balance]">
            Precision ordering for hospital nuclear medicine departments.
          </h2>
          <p className="mt-4 text-sm xl:text-base text-white/80 max-w-lg leading-relaxed">
            Shreeji Imaging and Diagnostics Centre Pvt. Ltd. coordinates F-18 FDG, PSMA, DOPA and specialty tracer dispatches across authorized partner hospitals with strict time-window controls.
          </p>
          <div className="mt-8 pt-6 border-t border-white/15 flex flex-wrap items-center gap-x-8 gap-y-2 text-xs text-white/75">
            <span>Multi-Hospital Lot Dispatch</span>
            <span>Up to 7 Lots per Submission</span>
            <span>IST Cutoff Enforcement</span>
          </div>
        </div>
      </div>

      {/* Right: Auth Panel */}
      <div className="lg:col-span-6 xl:col-span-5 flex flex-col justify-between p-6 sm:p-10 lg:p-14 bg-white">
        <div>
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-[#D71920] text-white flex items-center justify-center font-extrabold text-xl tracking-tight shrink-0">
              S
            </div>
            <div>
              <h1 className="text-2xl font-extrabold tracking-tight text-[#202124] leading-none">
                SHREEJI
              </h1>
              <p className="text-xs text-[#5F6368] mt-1">
                Shreeji Imaging and Diagnostics Centre Pvt. Ltd.
              </p>
            </div>
          </div>
        </div>

        <div className="my-10 max-w-md w-full mx-auto lg:mx-0">
          <h2 className="text-2xl font-bold text-[#202124] tracking-tight">
            Authorized Hospital Sign In
          </h2>
          <p className="text-sm text-[#5F6368] mt-2 leading-relaxed">
            Sign in with your approved account to submit multi-lot radioactive medicine orders, manage assigned hospitals, and review dispatch history.
          </p>

          {authError && (
            <div className="mt-5 p-3.5 rounded-lg bg-red-50 border border-red-200 text-sm text-red-800 flex items-start gap-2.5">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{authError}</span>
            </div>
          )}

          <div className="mt-7 space-y-4">
            <button
              type="button"
              onClick={onGoogleSignIn}
              disabled={signingIn}
              className="w-full min-h-[48px] px-5 py-3 rounded-lg bg-[#D71920] hover:bg-[#B9141A] disabled:opacity-60 text-white font-semibold text-sm flex items-center justify-center gap-2.5 transition-colors cursor-pointer"
            >
              <ShieldCheck className="w-5 h-5" />
              {signingIn ? 'Verifying identity...' : 'Sign in with Google'}
              {!signingIn && <ArrowRight className="w-4 h-4" />}
            </button>

            <div className="relative py-2">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-gray-200" />
              </div>
              <div className="relative flex justify-center text-xs">
                <span className="bg-white px-3 text-[#5F6368]">Need access verification?</span>
              </div>
            </div>

            {!showUnauthForm ? (
              <button
                type="button"
                onClick={() => setShowUnauthForm(true)}
                className="w-full min-h-[44px] px-4 py-2.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-[#202124] font-medium text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <PhoneCall className="w-4 h-4 text-[#5F6368]" />
                Check Registered Mobile Authorization
              </button>
            ) : (
              <form
                onSubmit={handleUnauthorizedCheck}
                className="p-4 rounded-xl border border-gray-200 bg-[#F7F8FA] space-y-3"
              >
                <p className="text-xs text-[#5F6368]">
                  Enter your name and mobile number to notify Shreeji administration if you need ordering authorization. For security, registered user records are never exposed publicly.
                </p>
                <div>
                  <label className="block text-xs font-medium text-[#202124] mb-1">Full Name (optional)</label>
                  <input
                    type="text"
                    value={visitorName}
                    onChange={(e) => setVisitorName(e.target.value)}
                    placeholder="e.g. Dr. Rajesh Patel"
                    maxLength={120}
                    className="w-full px-3 py-2 text-sm bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#202124] mb-1">Mobile Number</label>
                  <input
                    type="tel"
                    value={visitorMobile}
                    onChange={(e) => setVisitorMobile(sanitizeMobile(e.target.value))}
                    placeholder="e.g. 9876543210"
                    required
                    className="w-full px-3 py-2 text-sm font-mono bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={submittingCheck}
                  className="w-full min-h-[44px] px-4 py-2 bg-[#202124] hover:bg-black text-white text-sm font-medium rounded-lg transition-colors cursor-pointer disabled:opacity-60"
                >
                  {submittingCheck ? 'Recording request...' : 'Verify Authorization'}
                </button>
                {unauthMessage && (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900 font-medium leading-relaxed">
                    {unauthMessage}
                  </div>
                )}
              </form>
            )}
          </div>

          <div className="mt-8 space-y-2.5 text-xs text-[#5F6368]">
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5" />
              <span>Only administrator-approved hospital representatives can place orders.</span>
            </div>
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#15803D] shrink-0 mt-0.5" />
              <span>Unauthorized access attempts are logged and alerted to administration.</span>
            </div>
          </div>
        </div>

        <div className="pt-6 border-t border-gray-100 text-xs text-[#5F6368]">
          Order management & dispatch communication portal · Timezone: Asia/Kolkata (IST)
        </div>
      </div>
    </div>
  );
}

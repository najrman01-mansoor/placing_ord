import React from 'react';
import {
  LayoutDashboard,
  PlusCircle,
  History,
  FlaskConical,
  CalendarDays,
  UserCircle,
  Shield,
  LogOut,
  AlertTriangle,
  ShieldCheck,
  ShieldAlert,
} from 'lucide-react';
import type { CampaignRecord, ClientDocumentRecord, NavTab, UserProfile } from '../lib/types';
import {
  evaluateClientValidity,
  formatDateDMY,
  formatTime12h,
  getZonedCurrentMinutes,
  getZonedTodayYmd,
} from '../lib/utils';
import { CampaignTopBar } from './CampaignTopBar';

interface AppShellProps {
  user: UserProfile;
  timezone?: string;
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onSignOut: () => void;
  serverTimeLabel: string;
  campaigns?: CampaignRecord[];
  documents?: ClientDocumentRecord[];
  children: React.ReactNode;
}

const BASE_NAV: Array<{ id: NavTab; label: string; shortLabel: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'dashboard', label: 'Dashboard', shortLabel: 'Dashboard', icon: LayoutDashboard },
  { id: 'place-order', label: 'Place Order', shortLabel: 'Order', icon: PlusCircle },
  { id: 'history', label: 'Order History', shortLabel: 'History', icon: History },
  { id: 'non-fdg-production', label: 'Non-FDG Production Date', shortLabel: 'Non-FDG', icon: FlaskConical },
  { id: 'holidays', label: 'Holidays', shortLabel: 'Holidays', icon: CalendarDays },
  { id: 'profile', label: 'Profile', shortLabel: 'Profile', icon: UserCircle },
];

export function AppShell({
  user,
  timezone = 'Asia/Kolkata',
  activeTab,
  onSelectTab,
  onSignOut,
  serverTimeLabel,
  campaigns = [],
  documents = [],
  children,
}: AppShellProps) {
  const isAdmin = user.role === 'Admin';
  const navItems = isAdmin
    ? [...BASE_NAV, { id: 'admin' as NavTab, label: 'Admin Panel', shortLabel: 'Admin', icon: Shield }]
    : BASE_NAV;

  const pageTitle = navItems.find((n) => n.id === activeTab)?.label || 'Dashboard';
  const todayYmd = getZonedTodayYmd(timezone);
  const currentMins = getZonedCurrentMinutes(timezone);
  const validity = evaluateClientValidity(user, todayYmd, currentMins);

  return (
    <div className="min-h-screen bg-[#F7F8FA] flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:fixed lg:inset-y-0 bg-white border-r border-gray-200 z-30">
        <div className="h-16 px-6 flex items-center gap-3 border-b border-gray-100">
          <div className="w-8 h-8 rounded-md bg-[#D71920] text-white flex items-center justify-center font-extrabold text-base shrink-0">
            S
          </div>
          <div className="min-w-0">
            <div className="text-lg font-extrabold tracking-tight text-[#202124] leading-none">
              SHREEJI
            </div>
            <div className="text-[11px] text-[#5F6368] truncate mt-0.5">
              Imaging & Diagnostics
            </div>
          </div>
        </div>

        <nav className="flex-1 px-3 py-5 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onSelectTab(item.id)}
                className={`w-full min-h-[42px] px-3 py-2.5 rounded-lg text-sm font-medium flex items-center gap-3 transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[#FDF2F2] text-[#D71920]'
                    : 'text-[#5F6368] hover:bg-gray-50 hover:text-[#202124]'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#D71920]' : 'text-[#5F6368]'}`} />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-gray-100">
          <div className="mb-3">
            <div className="text-sm font-semibold text-[#202124] truncate">{user.fullName}</div>
            <div className="text-xs text-[#5F6368] truncate mt-0.5">
              {user.role} · <span className="font-mono">{user.mobile}</span>
            </div>
          </div>
          <button
            onClick={onSignOut}
            className="w-full min-h-[38px] px-3 py-2 rounded-lg border border-gray-200 hover:bg-gray-50 text-xs font-medium text-[#202124] flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-h-screen">
        {/* Top Bar (Compact 56px for mobile 15% sticky budget) */}
        <header className="sticky top-0 z-20 h-14 bg-white/95 backdrop-blur border-b border-gray-200 px-4 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="lg:hidden w-7 h-7 rounded bg-[#D71920] text-white flex items-center justify-center font-extrabold text-sm shrink-0">
              S
            </div>
            <h1 className="text-base lg:text-lg font-bold text-[#202124] truncate">
              <span className="lg:hidden mr-1.5 font-extrabold">SHREEJI</span>
              <span className="lg:hidden text-gray-300 mr-1.5">/</span>
              {pageTitle}
            </h1>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {serverTimeLabel && (
              <span className="hidden sm:inline text-xs text-[#5F6368] font-mono tabular-nums whitespace-nowrap">
                IST {serverTimeLabel}
              </span>
            )}
            {activeTab !== 'place-order' && (
              <button
                onClick={() => onSelectTab('place-order')}
                className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#D71920] hover:bg-[#B9141A] text-white text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors"
              >
                + Place Order
              </button>
            )}
          </div>
        </header>

        {/* Top AERB NOC & Ordering Validity Bar for Clients */}
        {!isAdmin && (
          <div
            className={`px-4 lg:px-8 py-2.5 border-b text-xs ${
              validity.nocStatus === 'expired' || validity.nocStatus === 'missing' || validity.orderValidityStatus === 'expired'
                ? 'bg-red-50 border-red-200 text-red-900'
                : validity.nocStatus === 'expiring_soon' || validity.orderValidityStatus === 'expiring_soon'
                ? 'bg-amber-50 border-amber-200 text-amber-900'
                : 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
            }`}
          >
            <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  {validity.nocStatus === 'expired' || validity.nocStatus === 'missing' || validity.orderValidityStatus === 'expired' ? (
                    <ShieldAlert className="w-4 h-4 text-[#D71920] shrink-0" />
                  ) : validity.nocStatus === 'expiring_soon' || validity.orderValidityStatus === 'expiring_soon' ? (
                    <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                  ) : (
                    <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                  )}
                  AERB NOC: <span className="font-mono">{validity.nocNumber || 'Not Registered'}</span>
                </span>
                <span className="font-mono">
                  Valid Until:{' '}
                  <strong>{validity.nocValidUntil ? formatDateDMY(validity.nocValidUntil) : '—'}</strong>
                  {validity.nocDaysLeft !== null && validity.nocStatus !== 'missing' && (
                    <span className="ml-1.5">
                      ({validity.nocDaysLeft < 0
                        ? `Expired ${Math.abs(validity.nocDaysLeft)}d ago`
                        : validity.nocDaysLeft === 0
                        ? 'Expires today'
                        : `${validity.nocDaysLeft}d left`})
                    </span>
                  )}
                </span>
                {(validity.orderValidUntil || validity.orderWindowStart || validity.orderWindowEnd) && (
                  <span className="font-mono">
                    Order Validity:{' '}
                    <strong>
                      {validity.orderValidUntil ? formatDateDMY(validity.orderValidUntil) : 'Active'}
                      {(validity.orderWindowStart || validity.orderWindowEnd)
                        ? ` · ${validity.orderWindowStart ? formatTime12h(validity.orderWindowStart) : '12:00 AM'}–${validity.orderWindowEnd ? formatTime12h(validity.orderWindowEnd) : '11:59 PM'}`
                        : ''}
                    </strong>
                  </span>
                )}
              </div>

              {validity.nocStatus === 'expiring_soon' && (
                <span className="font-semibold text-amber-900">
                  Renewal Notice: Please renew your AERB NOC before {formatDateDMY(validity.nocValidUntil)} to avoid order interruption.
                </span>
              )}
              {validity.nocStatus === 'expired' && (
                <span className="font-semibold text-red-800">
                  Ordering Locked: Renew your expired AERB NOC and contact Shreeji administration.
                </span>
              )}
              {validity.nocStatus === 'missing' && (
                <span className="font-semibold text-red-800">
                  Ordering Locked: Submit your AERB NOC details to Shreeji administration.
                </span>
              )}
            </div>
          </div>
        )}

        {/* Scrollable Viewport */}
        <main className="flex-1 px-4 py-5 lg:px-8 lg:py-7 pb-24 lg:pb-10 max-w-7xl w-full mx-auto">
          {activeTab !== 'admin' && (
            <CampaignTopBar campaigns={campaigns} documents={documents} timezone={timezone} />
          )}
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Mobile Navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-30 bg-white/95 backdrop-blur border-t border-gray-200 pb-safe"
      >
        <div className="grid grid-flow-col auto-cols-[minmax(58px,1fr)] overflow-x-auto h-16 items-center">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => onSelectTab(item.id)}
                className={`min-h-[44px] h-full flex flex-col items-center justify-center gap-1 transition-colors cursor-pointer ${
                  active ? 'text-[#D71920]' : 'text-[#5F6368]'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] font-semibold tracking-tight whitespace-nowrap">
                  {item.shortLabel}
                </span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

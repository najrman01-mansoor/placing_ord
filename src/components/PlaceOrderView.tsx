import { useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Trash2,
  Calendar,
  AlertCircle,
  CheckCircle2,
  Clock,
  Building2,
  Send,
  X,
} from 'lucide-react';
import type {
  CutoffCheckResult,
  HolidayRecord,
  HospitalRecord,
  LotDraft,
  ProductRecord,
  SystemSettingsRecord,
  UnitRecord,
  UserProfile,
} from '../lib/types';
import { checkOrderCutoff, submitOrderWithLots, type SubmitOrderResult } from '../lib/services';
import {
  buildClientValidityPayload,
  evaluateClientValidity,
  formatDateDMY,
  generateSafeId,
  getTomorrowYmd,
  getZonedCurrentMinutes,
  getZonedTodayYmd,
} from '../lib/utils';
import { TimeInput24h, isValidTime24h } from './TimeInput24h';

interface PlaceOrderViewProps {
  user: UserProfile;
  hospitals: HospitalRecord[];
  products: ProductRecord[];
  units: UnitRecord[];
  holidays?: HolidayRecord[];
  settings: SystemSettingsRecord;
  onOrderSubmitted: () => void;
  onGoToHistory: () => void;
}

export function PlaceOrderView({
  user,
  hospitals,
  products,
  units,
  holidays = [],
  settings,
  onOrderSubmitted,
  onGoToHistory,
}: PlaceOrderViewProps) {
  const isAdmin = user.role === 'Admin';
  const maxLots = Math.min(7, Math.max(1, settings.maxLotsPerOrder || 7));

  const authorizedHospitals = useMemo(() => {
    const active = hospitals.filter((h) => h.active);
    if (isAdmin) return active;
    const allowedIds = new Set(user.hospitalIds || []);
    return active.filter((h) => allowedIds.has(h.id));
  }, [hospitals, user.hospitalIds, isAdmin]);

  const activeProducts = useMemo(
    () => products.filter((p) => p.active).sort((a, b) => a.displayOrder - b.displayOrder),
    [products]
  );

  const activeUnits = useMemo(
    () => units.filter((u) => u.active).sort((a, b) => a.displayOrder - b.displayOrder),
    [units]
  );

  const createEmptyLot = (): LotDraft => {
    const singleHospital = authorizedHospitals.length === 1 ? authorizedHospitals[0] : null;
    return {
      tempId: generateSafeId('TMP'),
      hospitalId: singleHospital?.id || '',
      hospitalName: singleHospital?.name || '',
      productId: activeProducts[0]?.id || '',
      productName: activeProducts[0]?.name || '',
      quantity: '',
      unit: activeUnits[0]?.name || 'Dose',
      calibrationTime: '',
      remarks: '',
    };
  };

  const [orderDate, setOrderDate] = useState<string>(() => getTomorrowYmd(settings.timezone));
  const [lots, setLots] = useState<LotDraft[]>(() => [createEmptyLot()]);
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => generateSafeId('IDEM'));
  const [cutoff, setCutoff] = useState<CutoffCheckResult | null>(null);
  const [checkingCutoff, setCheckingCutoff] = useState(false);
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [receipt, setReceipt] = useState<SubmitOrderResult | null>(null);

  const selectedDateHoliday = useMemo(
    () => holidays.find((h) => h.active && h.date === orderDate) || null,
    [holidays, orderDate]
  );

  // Sync default product/unit/single hospital when master lists finish loading
  useEffect(() => {
    setLots((prev) =>
      prev.map((lot) => ({
        ...lot,
        productId: lot.productId || activeProducts[0]?.id || '',
        productName: lot.productName || activeProducts[0]?.name || '',
        unit: lot.unit || activeUnits[0]?.name || 'Dose',
        hospitalId:
          lot.hospitalId || (authorizedHospitals.length === 1 ? authorizedHospitals[0].id : ''),
        hospitalName:
          lot.hospitalName || (authorizedHospitals.length === 1 ? authorizedHospitals[0].name : ''),
      }))
    );
  }, [activeProducts, activeUnits, authorizedHospitals]);

  const clientValidity = useMemo(
    () =>
      evaluateClientValidity(
        user,
        getZonedTodayYmd(settings.timezone),
        getZonedCurrentMinutes(settings.timezone)
      ),
    [user, settings.timezone]
  );

  // Verify Asia/Kolkata cutoff + per-client AERB NOC & ordering window on the server
  useEffect(() => {
    let cancelled = false;
    setCheckingCutoff(true);
    checkOrderCutoff({
      action: 'place',
      orderDate,
      settings,
      clientValidity: buildClientValidityPayload(user),
    })
      .then((res) => {
        if (!cancelled) setCutoff(res);
      })
      .finally(() => {
        if (!cancelled) setCheckingCutoff(false);
      });
    return () => {
      cancelled = true;
    };
  }, [orderDate, settings, user]);

  function addLot() {
    if (lots.length >= maxLots) return;
    setLots((prev) => [...prev, createEmptyLot()]);
  }

  function removeLot(tempId: string) {
    if (lots.length <= 1) return;
    setLots((prev) => prev.filter((l) => l.tempId !== tempId));
    setValidationErrors((prev) => {
      const next = { ...prev };
      delete next[tempId];
      return next;
    });
  }

  function updateLot(tempId: string, patch: Partial<LotDraft>) {
    setLots((prev) => prev.map((l) => (l.tempId === tempId ? { ...l, ...patch } : l)));
    setValidationErrors((prev) => {
      if (!prev[tempId]) return prev;
      const next = { ...prev };
      delete next[tempId];
      return next;
    });
  }

  // Separate totals by unit (never combine Dose and mCi!)
  const unitTotals = useMemo(() => {
    const map = new Map<string, number>();
    for (const lot of lots) {
      const qty = parseFloat(lot.quantity);
      if (Number.isFinite(qty) && qty > 0) {
        map.set(lot.unit, (map.get(lot.unit) || 0) + qty);
      }
    }
    return Array.from(map.entries());
  }, [lots]);

  const distinctHospitalCount = useMemo(() => {
    return new Set(lots.map((l) => l.hospitalName).filter(Boolean)).size;
  }, [lots]);

  function validateForm(): boolean {
    setFormError('');
    const errs: Record<string, string> = {};

    if (!orderDate) {
      setFormError('Please select a valid order date.');
      return false;
    }

    if (activeProducts.length === 0) {
      setFormError('No active products are configured. Please ask the administrator to add products.');
      return false;
    }

    lots.forEach((lot) => {
      const qty = parseFloat(lot.quantity);
      if (!lot.quantity.trim() || !Number.isFinite(qty) || qty <= 0) {
        errs[lot.tempId] = 'Enter a quantity greater than 0.';
      } else if (!lot.productId) {
        errs[lot.tempId] = 'Select a product.';
      } else if (!lot.unit) {
        errs[lot.tempId] = 'Select a unit.';
      } else if (!settings.calibrationOptional && !lot.calibrationTime) {
        errs[lot.tempId] = 'Calibration time is required.';
      } else if (lot.calibrationTime && !isValidTime24h(lot.calibrationTime)) {
        errs[lot.tempId] = 'Enter a valid 24-hour calibration time (HH:MM, e.g. 09:30 or 18:45).';
      } else if (!settings.hospitalOptional && !lot.hospitalId) {
        errs[lot.tempId] = 'Hospital selection is required.';
      } else if (
        !isAdmin &&
        lot.hospitalId &&
        !authorizedHospitals.some((h) => h.id === lot.hospitalId)
      ) {
        errs[lot.tempId] = 'You can only order for hospitals registered to your account.';
      }
    });

    setValidationErrors(errs);
    if (Object.keys(errs).length > 0) {
      setFormError('Please fix the highlighted lot fields before submitting.');
      return false;
    }

    if (!clientValidity.canPlaceOrder) {
      setFormError(clientValidity.blockReasons[0] || 'Order placement is restricted for your account.');
      return false;
    }

    if (cutoff && !cutoff.allowed) {
      setFormError(cutoff.reason);
      return false;
    }

    return true;
  }

  function handleOpenConfirm() {
    if (!validateForm()) return;
    setShowConfirmModal(true);
  }

  async function handleFinalSubmit() {
    if (submitting) return;
    setSubmitting(true);
    setFormError('');
    try {
      const result = await submitOrderWithLots({
        user,
        orderDate,
        lots,
        idempotencyKey,
        settings,
        onSyncComplete: (sync) => {
          setReceipt((prev) =>
            prev && prev.orderId === sync.orderId
              ? {
                  ...prev,
                  webhookStatus: sync.webhookStatus,
                  sheetsSyncStatus: sync.sheetsSyncStatus,
                  sheetsSyncMessage: sync.sheetsSyncMessage,
                }
              : prev
          );
        },
      });
      setReceipt(result);
      setShowConfirmModal(false);
      onOrderSubmitted();
    } catch (err) {
      setShowConfirmModal(false);
      setFormError(err instanceof Error ? err.message : 'Failed to submit order. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  function startNewOrder() {
    setReceipt(null);
    setLots([createEmptyLot()]);
    setIdempotencyKey(generateSafeId('IDEM'));
    setOrderDate(getTomorrowYmd(settings.timezone));
    setFormError('');
    setValidationErrors({});
  }

  // Success Receipt Screen
  if (receipt) {
    return (
      <div className="max-w-3xl mx-auto">
        <div className="bg-white border border-gray-200 rounded-xl p-6 sm:p-8">
          <div className="flex items-start gap-4 pb-6 border-b border-gray-100">
            <div className="w-12 h-12 rounded-full bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
              <CheckCircle2 className="w-6 h-6" />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-xl font-bold text-[#202124]">Order Submitted Successfully</h2>
              <p className="text-sm text-[#5F6368] mt-1">
                Your radioactive medicine order has been saved to Firebase and queued for dispatch coordination.
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-x-6 gap-y-1 text-xs">
                <span className="text-[#5F6368]">
                  Order ID: <strong className="font-mono text-[#202124]">{receipt.orderId}</strong>
                </span>
                <span className="text-[#5F6368]">
                  Order Date: <strong className="font-mono text-[#202124]">{formatDateDMY(orderDate)}</strong>
                </span>
                <span className="text-[#5F6368]">
                  Webhook:{' '}
                  <strong className={receipt.webhookStatus === 'Pending' ? 'text-amber-700' : 'text-[#202124]'}>
                    {receipt.webhookStatus === 'Pending' ? 'Syncing...' : receipt.webhookStatus}
                  </strong>
                </span>
                <span className="text-[#5F6368]">
                  Google Sheets:{' '}
                  <strong
                    className={
                      receipt.sheetsSyncStatus === 'Synced'
                        ? 'text-emerald-700'
                        : receipt.sheetsSyncStatus === 'Failed'
                          ? 'text-red-700'
                          : receipt.sheetsSyncStatus === 'Pending'
                            ? 'text-amber-700'
                            : 'text-[#202124]'
                    }
                  >
                    {receipt.sheetsSyncStatus === 'Pending' ? 'Syncing...' : receipt.sheetsSyncStatus}
                  </strong>
                </span>
              </div>
              {receipt.sheetsSyncStatus !== 'Synced' && receipt.sheetsSyncMessage && (
                <div className="mt-3 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                  <div>
                    <strong>Google Sheets sync issue:</strong> {receipt.sheetsSyncMessage}
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="mt-6 overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead>
                <tr className="border-b border-gray-200 text-xs text-[#5F6368]">
                  <th className="py-2.5 pr-4 font-medium">Lot ID</th>
                  <th className="py-2.5 pr-4 font-medium">Product</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Quantity</th>
                  <th className="py-2.5 pr-4 font-medium">Calibration</th>
                  <th className="py-2.5 pr-4 font-medium">Hospital</th>
                  <th className="py-2.5 font-medium">Remark</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {receipt.lots.map((l) => (
                  <tr key={l.lotId}>
                    <td className="py-3 pr-4 font-mono text-xs text-[#202124] whitespace-nowrap">{l.lotId}</td>
                    <td className="py-3 pr-4 font-medium text-[#202124]">{l.productName}</td>
                    <td className="py-3 pr-4 text-right font-mono tabular-nums text-[#202124]">
                      {l.quantity} {l.unit}
                    </td>
                    <td className="py-3 pr-4 font-mono text-xs text-[#5F6368]">
                      {l.calibrationTime || 'Not provided'}
                    </td>
                    <td className="py-3 pr-4 text-[#202124]">{l.hospitalName || 'Not specified'}</td>
                    <td className="py-3 text-xs text-[#5F6368] max-w-[220px] break-words">{l.remarks || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="mt-7 pt-5 border-t border-gray-100 flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-3">
            <button
              onClick={onGoToHistory}
              className="min-h-[44px] px-5 py-2.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-sm font-medium text-[#202124] cursor-pointer"
            >
              View Order History
            </button>
            <button
              onClick={startNewOrder}
              className="min-h-[44px] px-5 py-2.5 rounded-lg bg-[#D71920] hover:bg-[#B9141A] text-white text-sm font-semibold cursor-pointer"
            >
              Place Another Order
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Page Intro */}
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-[#202124] tracking-tight">
            Place Radiopharmaceutical Order
          </h2>
          <p className="text-sm text-[#5F6368] mt-1">
            Submit up to {maxLots} lots across multiple hospitals under one Order ID.
          </p>
        </div>
        {cutoff && (
          <div className="text-xs text-[#5F6368] font-mono tabular-nums">
            Placement cutoff: <strong className="text-[#202124]">{cutoff.deadline}</strong> ({cutoff.serverTime.timezone})
            {!isAdmin && clientValidity.customPlacementCutoff ? ' · Custom' : ''}
          </div>
        )}
      </div>

      {/* Per-client AERB NOC & Validity Gate Notice */}
      {!isAdmin && !clientValidity.canPlaceOrder && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 flex items-start gap-3 text-sm text-red-900">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-[#D71920]" />
          <div>
            <div className="font-semibold">AERB NOC / Order Validity Required</div>
            <ul className="mt-1 space-y-0.5 text-red-800 list-disc list-inside text-xs">
              {clientValidity.blockReasons.map((reason, idx) => (
                <li key={idx}>{reason}</li>
              ))}
            </ul>
          </div>
        </div>
      )}

      {/* 30-Day NOC Renewal Reminder */}
      {!isAdmin && clientValidity.canPlaceOrder && clientValidity.nocStatus === 'expiring_soon' && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-3 text-sm text-amber-900">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-amber-600" />
          <div>
            <div className="font-semibold">AERB NOC Expiring Soon</div>
            <p className="mt-0.5 text-xs text-amber-800">
              NOC <span className="font-mono font-semibold">{clientValidity.nocNumber}</span> expires on{' '}
              <span className="font-mono font-semibold">{formatDateDMY(clientValidity.nocValidUntil)}</span>{' '}
              ({clientValidity.nocDaysLeft} day(s) left). Please renew it to continue placing orders without interruption.
            </p>
          </div>
        </div>
      )}

      {/* Server-Side Cutoff Notice */}
      {!checkingCutoff && cutoff && !cutoff.allowed && clientValidity.canPlaceOrder && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 flex items-start gap-3 text-sm text-red-900">
          <Clock className="w-5 h-5 shrink-0 mt-0.5 text-[#D71920]" />
          <div>
            <div className="font-semibold">Order Window Closed</div>
            <p className="mt-0.5 text-red-800">{cutoff.reason}</p>
          </div>
        </div>
      )}

      {/* Company Holiday Notice for selected order date */}
      {selectedDateHoliday && (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 flex items-start gap-3 text-sm text-amber-900">
          <Calendar className="w-5 h-5 shrink-0 mt-0.5 text-amber-600" />
          <div>
            <div className="font-semibold">
              Company Holiday: {formatDateDMY(selectedDateHoliday.date)} ({selectedDateHoliday.day})
            </div>
            <p className="mt-0.5 text-xs text-amber-800">{selectedDateHoliday.description}</p>
          </div>
        </div>
      )}

      {formError && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 flex items-start gap-3 text-sm text-red-900">
          <AlertCircle className="w-5 h-5 shrink-0 mt-0.5 text-[#D71920]" />
          <span>{formError}</span>
        </div>
      )}

      {/* A. Common Order Information (Displayed once!) */}
      <section className="bg-white border border-gray-200 rounded-xl p-5 sm:p-6">
        <h3 className="text-sm font-semibold text-[#202124] mb-4">Common Order Information</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div>
            <label htmlFor="order-date" className="block text-xs font-medium text-[#5F6368] mb-1.5">
              Order Date <span className="font-mono text-[#202124]">({formatDateDMY(orderDate)})</span>
            </label>
            <div className="relative">
              <Calendar className="w-4 h-4 text-[#5F6368] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="order-date"
                type="date"
                value={orderDate}
                min={cutoff?.tomorrow || getTomorrowYmd(settings.timezone)}
                max={cutoff?.maxDate}
                onChange={(e) => setOrderDate(e.target.value)}
                className="w-full min-h-[44px] pl-9 pr-3 py-2 text-sm font-mono bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#5F6368] mb-1.5">
              Name of Person
            </label>
            <div className="min-h-[44px] px-3.5 py-2.5 text-sm font-medium text-[#202124] bg-[#F7F8FA] border border-gray-200 rounded-lg flex items-center">
              {user.fullName}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[#5F6368] mb-1.5">
              Registered Mobile Number
            </label>
            <div className="min-h-[44px] px-3.5 py-2.5 text-sm font-mono font-medium text-[#202124] bg-[#F7F8FA] border border-gray-200 rounded-lg flex items-center">
              {user.mobile}
            </div>
          </div>
        </div>
      </section>

      {/* B. Dynamic Lot Entries */}
      <section className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[#202124]">
            Order Lots <span className="text-[#5F6368] font-normal font-mono">({lots.length} / {maxLots})</span>
          </h3>
          {authorizedHospitals.length === 0 && !settings.hospitalOptional && (
            <span className="text-xs text-red-700 font-medium">
              No hospitals assigned to your account. Contact admin.
            </span>
          )}
        </div>

        {lots.map((lot, idx) => {
          const err = validationErrors[lot.tempId];
          return (
            <div
              key={lot.tempId}
              className={`bg-white border rounded-xl p-5 sm:p-6 transition-colors ${
                err ? 'border-red-300' : 'border-gray-200'
              }`}
            >
              <div className="flex items-center justify-between mb-4 pb-3 border-b border-gray-100">
                <div className="flex items-center gap-2.5">
                  <span className="text-sm font-bold text-[#202124]">Lot {idx + 1}</span>
                  {lot.hospitalName && (
                    <span className="text-xs text-[#5F6368]">· {lot.hospitalName}</span>
                  )}
                </div>
                {lots.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeLot(lot.tempId)}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 hover:text-red-900 px-2.5 py-1.5 rounded-lg hover:bg-red-50 transition-colors cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1.5">
                    Order Quantity *
                  </label>
                  <input
                    type="number"
                    step="any"
                    min="0.01"
                    inputMode="decimal"
                    value={lot.quantity}
                    onChange={(e) => updateLot(lot.tempId, { quantity: e.target.value })}
                    placeholder="e.g. 150"
                    className="w-full min-h-[44px] px-3.5 py-2 text-sm font-mono tabular-nums border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1.5">
                    Unit *
                  </label>
                  <select
                    value={lot.unit}
                    onChange={(e) => updateLot(lot.tempId, { unit: e.target.value })}
                    className="w-full min-h-[44px] px-3 py-2 text-sm bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
                  >
                    {activeUnits.map((u) => (
                      <option key={u.id} value={u.name}>
                        {u.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1.5">
                    Product *
                  </label>
                  <select
                    value={lot.productId}
                    onChange={(e) => {
                      const prod = activeProducts.find((p) => p.id === e.target.value);
                      updateLot(lot.tempId, {
                        productId: e.target.value,
                        productName: prod?.name || '',
                      });
                    }}
                    className="w-full min-h-[44px] px-3 py-2 text-sm bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
                  >
                    <option value="">Select product</option>
                    {activeProducts.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1.5">
                    Calibration Time {!settings.calibrationOptional ? '*' : '(24h, optional)'}
                  </label>
                  <TimeInput24h
                    value={lot.calibrationTime}
                    onChange={(val) => updateLot(lot.tempId, { calibrationTime: val })}
                    placeholder="e.g. 09:30"
                    allowClear
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1.5">
                    Hospital Name {!settings.hospitalOptional ? '*' : authorizedHospitals.length === 1 ? '(auto)' : '(registered)'}
                  </label>
                  {authorizedHospitals.length === 1 ? (
                    <div
                      title="Automatically populated from your registered account"
                      className="w-full min-h-[44px] px-3.5 py-2.5 text-sm font-medium text-[#202124] bg-[#F7F8FA] border border-gray-200 rounded-lg flex items-center gap-2 truncate"
                    >
                      <Building2 className="w-4 h-4 text-[#5F6368] shrink-0" />
                      <span className="truncate">{authorizedHospitals[0].name}</span>
                    </div>
                  ) : authorizedHospitals.length === 0 ? (
                    <div className="w-full min-h-[44px] px-3.5 py-2.5 text-xs text-[#5F6368] bg-[#F7F8FA] border border-gray-200 rounded-lg flex items-center truncate">
                      {isAdmin ? 'No hospitals added yet (Admin)' : 'No hospital assigned to your number'}
                    </div>
                  ) : (
                    <select
                      value={lot.hospitalId}
                      onChange={(e) => {
                        const hosp = authorizedHospitals.find((h) => h.id === e.target.value);
                        updateLot(lot.tempId, {
                          hospitalId: e.target.value,
                          hospitalName: hosp?.name || '',
                        });
                      }}
                      className="w-full min-h-[44px] px-3 py-2 text-sm bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
                    >
                      <option value="">
                        {settings.hospitalOptional ? 'Select your hospital (optional)' : 'Select your hospital'}
                      </option>
                      {authorizedHospitals.map((h) => (
                        <option key={h.id} value={h.id}>
                          {h.name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
              </div>

              <div className="mt-4">
                <div className="flex items-center justify-between mb-1.5 gap-2">
                  <label htmlFor={`remark-${lot.tempId}`} className="block text-xs font-medium text-[#5F6368]">
                    Remark (optional — Flight No., Landing Time, or Order Query)
                  </label>
                  <div className="flex items-center gap-3">
                    {idx === 0 && lots.length > 1 && lot.remarks.trim() && (
                      <button
                        type="button"
                        onClick={() =>
                          setLots((prev) => prev.map((item) => ({ ...item, remarks: lot.remarks })))
                        }
                        className="text-[11px] font-semibold text-[#D71920] hover:underline cursor-pointer"
                      >
                        Apply to all lots
                      </button>
                    )}
                    <span className="text-[11px] font-mono text-[#5F6368]">
                      {lot.remarks.length}/300
                    </span>
                  </div>
                </div>
                <textarea
                  id={`remark-${lot.tempId}`}
                  rows={2}
                  maxLength={300}
                  value={lot.remarks}
                  onChange={(e) => updateLot(lot.tempId, { remarks: e.target.value })}
                  placeholder="e.g. Flight AI-101, landing 06:30 AM, urgent dispatch or any query regarding this order..."
                  className="w-full px-3.5 py-2 text-sm bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920] resize-y"
                />
              </div>

              {err && <p className="mt-3 text-xs font-medium text-red-700">{err}</p>}
            </div>
          );
        })}

        {/* + ADD LOT */}
        <button
          type="button"
          onClick={addLot}
          disabled={lots.length >= maxLots}
          className="w-full min-h-[48px] px-5 py-3 rounded-xl border-2 border-dashed border-gray-300 hover:border-[#D71920] hover:bg-[#FDF2F2]/50 disabled:opacity-50 disabled:hover:border-gray-300 disabled:hover:bg-transparent text-sm font-bold text-[#202124] flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-not-allowed"
        >
          <Plus className="w-4 h-4 text-[#D71920]" />
          {lots.length >= maxLots ? `MAXIMUM ${maxLots} LOTS REACHED` : '+ ADD LOT'}
        </button>
      </section>

      {/* C. Pre-submission Summary & Submit Bar */}
      <section className="bg-white border border-gray-200 rounded-xl p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-3 text-sm">
          <div>
            <div className="text-xs text-[#5F6368]">Total Lots</div>
            <div className="text-lg font-bold font-mono tabular-nums text-[#202124]">{lots.length}</div>
          </div>
          <div>
            <div className="text-xs text-[#5F6368]">Hospitals</div>
            <div className="text-lg font-bold font-mono tabular-nums text-[#202124]">{distinctHospitalCount}</div>
          </div>
          {unitTotals.map(([unitName, total]) => (
            <div key={unitName}>
              <div className="text-xs text-[#5F6368]">Total ({unitName})</div>
              <div className="text-lg font-bold font-mono tabular-nums text-[#202124]">
                {Number(total.toFixed(2))} <span className="text-xs font-normal text-[#5F6368]">{unitName}</span>
              </div>
            </div>
          ))}
        </div>

        <button
          type="button"
          onClick={handleOpenConfirm}
          disabled={!clientValidity.canPlaceOrder || Boolean(cutoff && !cutoff.allowed) || submitting}
          className="min-h-[48px] px-8 py-3 rounded-lg bg-[#D71920] hover:bg-[#B9141A] disabled:bg-gray-300 text-white text-sm font-bold tracking-wide flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
        >
          <Send className="w-4 h-4" />
          SUBMIT ORDER
        </button>
      </section>

      {/* D. Confirmation Modal */}
      {showConfirmModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-2xl bg-white rounded-t-2xl sm:rounded-xl border border-gray-200 max-h-[90vh] flex flex-col">
            <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
              <h3 className="text-lg font-bold text-[#202124]">Confirm Radioactive Medicine Order</h3>
              <button
                onClick={() => setShowConfirmModal(false)}
                className="p-2 rounded-lg text-[#5F6368] hover:bg-gray-100 cursor-pointer"
                aria-label="Close confirmation"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-5">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pb-4 border-b border-gray-100 text-xs">
                <div>
                  <div className="text-[#5F6368]">Order Date</div>
                  <div className="font-mono font-semibold text-[#202124] mt-0.5">{formatDateDMY(orderDate)}</div>
                </div>
                <div>
                  <div className="text-[#5F6368]">Representative</div>
                  <div className="font-semibold text-[#202124] mt-0.5">{user.fullName}</div>
                </div>
                <div>
                  <div className="text-[#5F6368]">Mobile</div>
                  <div className="font-mono font-semibold text-[#202124] mt-0.5">{user.mobile}</div>
                </div>
                <div>
                  <div className="text-[#5F6368]">Lots / Hospitals</div>
                  <div className="font-mono font-semibold text-[#202124] mt-0.5">
                    {lots.length} lots · {distinctHospitalCount} hosp.
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead>
                    <tr className="border-b border-gray-200 text-xs text-[#5F6368]">
                      <th className="py-2 pr-3 font-medium">Lot</th>
                      <th className="py-2 pr-3 font-medium">Product</th>
                      <th className="py-2 pr-3 font-medium text-right">Quantity</th>
                      <th className="py-2 pr-3 font-medium">Calibration</th>
                      <th className="py-2 pr-3 font-medium">Hospital</th>
                      <th className="py-2 font-medium">Remark</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {lots.map((l, i) => (
                      <tr key={l.tempId}>
                        <td className="py-2.5 pr-3 font-mono text-xs text-[#5F6368]">Lot {i + 1}</td>
                        <td className="py-2.5 pr-3 font-medium text-[#202124]">{l.productName}</td>
                        <td className="py-2.5 pr-3 text-right font-mono tabular-nums font-medium text-[#202124]">
                          {l.quantity} {l.unit}
                        </td>
                        <td className="py-2.5 pr-3 font-mono text-xs text-[#5F6368]">
                          {l.calibrationTime || 'Not provided'}
                        </td>
                        <td className="py-2.5 pr-3 text-[#202124]">
                          {l.hospitalName ? (
                            <span className="inline-flex items-center gap-1.5">
                              <Building2 className="w-3.5 h-3.5 text-[#5F6368]" />
                              {l.hospitalName}
                            </span>
                          ) : (
                            <span className="text-[#5F6368]">Not specified</span>
                          )}
                        </td>
                        <td className="py-2.5 text-xs text-[#5F6368] max-w-[200px] break-words">
                          {l.remarks.trim() || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="px-6 py-4 border-t border-gray-100 flex flex-col-reverse sm:flex-row justify-end gap-3">
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                disabled={submitting}
                className="min-h-[44px] px-5 py-2.5 rounded-lg border border-gray-300 text-sm font-medium text-[#202124] hover:bg-gray-50 cursor-pointer"
              >
                Go Back & Edit
              </button>
              <button
                type="button"
                onClick={handleFinalSubmit}
                disabled={submitting}
                className="min-h-[44px] px-6 py-2.5 rounded-lg bg-[#D71920] hover:bg-[#B9141A] text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
              >
                <CheckCircle2 className="w-4 h-4" />
                {submitting ? 'Submitting Order...' : 'Confirm & Submit Order'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

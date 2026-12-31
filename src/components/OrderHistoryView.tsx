import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search,
  ChevronDown,
  ChevronUp,
  Edit3,
  XCircle,
  Plus,
  Trash2,
  X,
  RefreshCw,
  AlertCircle,
  Download,
} from 'lucide-react';
import { collection, getDocs, limit, query, where } from 'firebase/firestore';
import { db } from '../lib/firebase';
import {
  ORDER_STATUS_OPTIONS,
  type CutoffCheckResult,
  type FieldChange,
  type HospitalRecord,
  type LotDraft,
  type OrderAuditLogRecord,
  type OrderLotRecord,
  type OrderRecord,
  type OrderStatus,
  type ProductRecord,
  type SystemSettingsRecord,
  type UnitRecord,
  type UserProfile,
} from '../lib/types';
import {
  adminChangeOrderStatus,
  cancelOrderWithLots,
  checkOrderCutoff,
  fetchAuthorizedOrdersAndLots,
  retryOrderSheetsSync,
  updateOrderWithLots,
} from '../lib/services';
import {
  addDaysYmd,
  buildClientValidityPayload,
  evaluateClientValidity,
  exportToCsv,
  formatDateDMY,
  formatTimestampIST,
  generateSafeId,
  getZonedCurrentMinutes,
  getZonedTodayYmd,
} from '../lib/utils';
import { OrderStatusLabel } from './StatusBadge';
import { TimeInput24h } from './TimeInput24h';

type DatePreset = 'today' | 'yesterday' | 'last3' | 'custom';

interface OrderHistoryViewProps {
  user: UserProfile;
  hospitals: HospitalRecord[];
  products: ProductRecord[];
  units: UnitRecord[];
  settings: SystemSettingsRecord;
  refreshTrigger: number;
  heading?: string;
  subtitle?: string;
}

export function OrderHistoryView({
  user,
  hospitals,
  products,
  units,
  settings,
  refreshTrigger,
  heading = 'Order History',
  subtitle = 'Review orders, expand individual lots, or update/cancel within IST cutoffs.',
}: OrderHistoryViewProps) {
  const isAdmin = user.role === 'Admin';
  const today = getZonedTodayYmd(settings.timezone);

  const clientValidity = useMemo(
    () => evaluateClientValidity(user, today, getZonedCurrentMinutes(settings.timezone)),
    [user, today, settings.timezone]
  );

  const [preset, setPreset] = useState<DatePreset>('last3');
  const [customStart, setCustomStart] = useState<string>(() => addDaysYmd(today, -(settings.defaultHistoryDays || 3) + 1));
  const [customEnd, setCustomEnd] = useState<string>(() => addDaysYmd(today, 2));
  const [searchId, setSearchId] = useState('');
  const [filterUser, setFilterUser] = useState('');
  const [filterHospital, setFilterHospital] = useState('');
  const [filterProduct, setFilterProduct] = useState('');
  const [filterStatus, setFilterStatus] = useState('');

  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [lots, setLots] = useState<OrderLotRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const [auditLogsByOrder, setAuditLogsByOrder] = useState<Record<string, OrderAuditLogRecord[]>>({});

  // Update Order state
  const [editingOrder, setEditingOrder] = useState<OrderRecord | null>(null);
  const [editDrafts, setEditDrafts] = useState<LotDraft[]>([]);
  const [editCutoff, setEditCutoff] = useState<CutoffCheckResult | null>(null);
  const [showDiffConfirm, setShowDiffConfirm] = useState(false);
  const [savingUpdate, setSavingUpdate] = useState(false);
  const [actionError, setActionError] = useState('');

  // Cancel Order state
  const [cancellingOrder, setCancellingOrder] = useState<OrderRecord | null>(null);
  const [cancelCutoff, setCancelCutoff] = useState<CutoffCheckResult | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [submittingCancel, setSubmittingCancel] = useState(false);

  // Admin retry Google Sheets sync state
  const [retryingSheetOrderId, setRetryingSheetOrderId] = useState<string | null>(null);
  const [sheetSyncFeedback, setSheetSyncFeedback] = useState<Record<string, { ok: boolean; text: string }>>({});

  const dateRange = useMemo(() => {
    if (preset === 'today') return { start: today, end: today };
    if (preset === 'yesterday') {
      const y = addDaysYmd(today, -1);
      return { start: y, end: y };
    }
    if (preset === 'last3') {
      // Include previous days + tomorrow's upcoming orders
      return { start: addDaysYmd(today, -Math.max(1, settings.defaultHistoryDays || 3) + 1), end: addDaysYmd(today, 7) };
    }
    return { start: customStart, end: customEnd };
  }, [preset, today, customStart, customEnd, settings.defaultHistoryDays]);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchAuthorizedOrdersAndLots({
        user,
        startDate: dateRange.start,
        endDate: dateRange.end,
        isAdmin,
      });
      setOrders(res.orders);
      setLots(res.lots);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load order history.');
    } finally {
      setLoading(false);
    }
  }, [user, dateRange.start, dateRange.end, isAdmin]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshTrigger]);

  const lotsByOrder = useMemo(() => {
    const map = new Map<string, OrderLotRecord[]>();
    for (const lot of lots) {
      const arr = map.get(lot.orderId) || [];
      arr.push(lot);
      map.set(lot.orderId, arr);
    }
    return map;
  }, [lots]);

  const clientOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const o of orders) {
      if (o.userId && !map.has(o.userId)) {
        map.set(o.userId, `${o.userName}${o.userMobile ? ` (${o.userMobile})` : ''}`);
      }
    }
    return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [orders]);

  const filteredOrders = useMemo(() => {
    const q = searchId.trim().toLowerCase();
    return orders.filter((order) => {
      if (q && !order.orderId.toLowerCase().includes(q) && !order.userName.toLowerCase().includes(q) && !order.userMobile.toLowerCase().includes(q)) return false;
      if (isAdmin && filterUser && order.userId !== filterUser) return false;
      if (filterStatus && order.status !== filterStatus) return false;
      const oLots = lotsByOrder.get(order.orderId) || [];
      if (filterHospital && !oLots.some((l) => l.hospitalId === filterHospital || l.hospitalName === filterHospital)) {
        return false;
      }
      if (filterProduct && !oLots.some((l) => l.productId === filterProduct || l.productName === filterProduct)) {
        return false;
      }
      return true;
    });
  }, [orders, lotsByOrder, searchId, filterUser, isAdmin, filterStatus, filterHospital, filterProduct]);

  async function toggleExpand(orderId: string) {
    if (expandedOrderId === orderId) {
      setExpandedOrderId(null);
      return;
    }
    setExpandedOrderId(orderId);
    if (!auditLogsByOrder[orderId]) {
      try {
        const snap = await getDocs(
          query(collection(db, 'orderAuditLogs'), where('orderId', '==', orderId), limit(25))
        );
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<OrderAuditLogRecord, 'id'>) }))
          .sort((a, b) => (b.createdAt?.toMillis() || 0) - (a.createdAt?.toMillis() || 0));
        setAuditLogsByOrder((prev) => ({ ...prev, [orderId]: list }));
      } catch {
        // Non-fatal
      }
    }
  }

  const authorizedHospitals = useMemo(() => {
    const active = hospitals.filter((h) => h.active);
    if (isAdmin) return active;
    const ids = new Set(user.hospitalIds || []);
    return active.filter((h) => ids.has(h.id));
  }, [hospitals, user.hospitalIds, isAdmin]);

  const activeProducts = useMemo(() => products.filter((p) => p.active), [products]);
  const activeUnits = useMemo(() => units.filter((u) => u.active), [units]);

  async function openUpdateModal(order: OrderRecord) {
    setActionError('');
    setShowDiffConfirm(false);
    setEditingOrder(order);
    const oLots = lotsByOrder.get(order.orderId) || [];
    setEditDrafts(
      oLots.map((l) => ({
        tempId: l.lotId,
        lotId: l.lotId,
        hospitalId: l.hospitalId || '',
        hospitalName: l.hospitalName || '',
        productId: l.productId,
        productName: l.productName,
        quantity: String(l.quantity),
        unit: l.unit,
        calibrationTime: l.calibrationTime || '',
        remarks: l.remarks || '',
      }))
    );
    const res = await checkOrderCutoff({
      action: 'update',
      orderDate: order.orderDate,
      settings,
      orderStatus: order.status,
      clientValidity: buildClientValidityPayload(user),
    });
    setEditCutoff(res);
  }

  async function openCancelModal(order: OrderRecord) {
    setActionError('');
    setCancelReason('');
    setCancellingOrder(order);
    const res = await checkOrderCutoff({
      action: 'cancel',
      orderDate: order.orderDate,
      settings,
      orderStatus: order.status,
      clientValidity: buildClientValidityPayload(user),
    });
    setCancelCutoff(res);
  }

  // Compute exact field-by-field diff for Original vs Updated preview
  const computedChanges = useMemo<FieldChange[]>(() => {
    if (!editingOrder) return [];
    const orig = lotsByOrder.get(editingOrder.orderId) || [];
    const diffs: FieldChange[] = [];
    const draftIds = new Set(editDrafts.map((d) => d.lotId).filter(Boolean));

    orig.forEach((ol, i) => {
      if (!draftIds.has(ol.lotId)) {
        diffs.push({ lotLabel: `Lot ${i + 1}`, field: 'Lot Removed', from: `${ol.productName} ${ol.quantity} ${ol.unit}`, to: 'Removed' });
      }
    });

    editDrafts.forEach((d, i) => {
      const label = `Lot ${i + 1}`;
      const ol = orig.find((x) => x.lotId === d.lotId);
      if (!ol) {
        diffs.push({ lotLabel: label, field: 'Lot Added', from: '—', to: `${d.productName} ${d.quantity} ${d.unit}` });
        return;
      }
      if (ol.quantity !== Number(d.quantity)) {
        diffs.push({ lotLabel: label, field: 'Quantity', from: String(ol.quantity), to: d.quantity });
      }
      if (ol.unit !== d.unit) {
        diffs.push({ lotLabel: label, field: 'Unit', from: ol.unit, to: d.unit });
      }
      if (ol.productName !== d.productName) {
        diffs.push({ lotLabel: label, field: 'Product', from: ol.productName, to: d.productName });
      }
      if ((ol.hospitalName || '') !== (d.hospitalName || '')) {
        diffs.push({ lotLabel: label, field: 'Hospital', from: ol.hospitalName || 'None', to: d.hospitalName || 'None' });
      }
      if ((ol.calibrationTime || '') !== (d.calibrationTime || '')) {
        diffs.push({ lotLabel: label, field: 'Calibration', from: ol.calibrationTime || 'None', to: d.calibrationTime || 'None' });
      }
      if ((ol.remarks || '').trim() !== (d.remarks || '').trim()) {
        diffs.push({ lotLabel: label, field: 'Remark', from: ol.remarks || 'None', to: d.remarks.trim() || 'None' });
      }
    });
    return diffs;
  }, [editingOrder, editDrafts, lotsByOrder]);

  async function confirmUpdateOrder() {
    if (!editingOrder) return;
    for (const d of editDrafts) {
      const q = Number(d.quantity);
      if (!Number.isFinite(q) || q <= 0 || !d.productId) {
        setActionError('Every lot must have a valid product and quantity greater than 0.');
        return;
      }
      if (!isAdmin && d.hospitalId && !authorizedHospitals.some((h) => h.id === d.hospitalId)) {
        setActionError('You can only update orders with hospitals registered to your account.');
        return;
      }
      if (!settings.hospitalOptional && !d.hospitalId) {
        setActionError('Please select a hospital for every lot.');
        return;
      }
    }
    setSavingUpdate(true);
    setActionError('');
    try {
      await updateOrderWithLots({
        user,
        order: editingOrder,
        originalLots: lotsByOrder.get(editingOrder.orderId) || [],
        updatedLots: editDrafts,
        changes: computedChanges,
        settings,
        onSyncComplete: () => {
          void loadData();
        },
      });
      setEditingOrder(null);
      setShowDiffConfirm(false);
      await loadData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update order.');
    } finally {
      setSavingUpdate(false);
    }
  }

  async function confirmCancelOrder() {
    if (!cancellingOrder) return;
    setSubmittingCancel(true);
    setActionError('');
    try {
      await cancelOrderWithLots({
        user,
        order: cancellingOrder,
        lots: lotsByOrder.get(cancellingOrder.orderId) || [],
        reason: cancelReason.trim(),
        settings,
        onSyncComplete: () => {
          void loadData();
        },
      });
      setCancellingOrder(null);
      await loadData();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to cancel order.');
    } finally {
      setSubmittingCancel(false);
    }
  }

  async function handleAdminStatusChange(order: OrderRecord, newStatus: OrderStatus) {
    try {
      await adminChangeOrderStatus({
        admin: user,
        order,
        lots: lotsByOrder.get(order.orderId) || [],
        newStatus,
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to change order status.');
    }
  }

  function handleExportCsv() {
    const rows: Record<string, unknown>[] = [];
    for (const order of filteredOrders) {
      const oLots = lotsByOrder.get(order.orderId) || [];
      for (const l of oLots) {
        rows.push({
          'Order ID': order.orderId,
          'Lot ID': l.lotId,
          'Order Date': formatDateDMY(order.orderDate),
          'Representative': order.userName,
          'Mobile': order.userMobile,
          'Hospital': l.hospitalName || 'Not specified',
          'Product': l.productName,
          'Quantity': l.quantity,
          'Unit': l.unit,
          'Calibration Time': l.calibrationTime || '',
          'Remarks': l.remarks || '',
          'Status': l.status,
        });
      }
    }
    exportToCsv(`shreeji-orders-${today}.csv`, rows);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-[#202124] tracking-tight">{heading}</h2>
          <p className="text-sm text-[#5F6368] mt-1">{subtitle}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleExportCsv}
            disabled={filteredOrders.length === 0}
            className="min-h-[38px] px-3.5 py-2 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50 text-xs font-medium text-[#202124] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>
          <button
            onClick={() => void loadData()}
            className="min-h-[38px] px-3.5 py-2 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-xs font-medium text-[#202124] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-white border border-gray-200 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex items-center gap-1 p-1 bg-[#F7F8FA] rounded-lg border border-gray-200">
            {(
              [
                ['today', 'Today'],
                ['yesterday', 'Yesterday'],
                ['last3', `Last ${settings.defaultHistoryDays || 3} Days`],
                ['custom', 'Custom'],
              ] as Array<[DatePreset, string]>
            ).map(([val, label]) => (
              <button
                key={val}
                onClick={() => setPreset(val)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  preset === val ? 'bg-white text-[#202124] shadow-sm' : 'text-[#5F6368] hover:text-[#202124]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="w-4 h-4 text-[#5F6368] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchId}
              onChange={(e) => setSearchId(e.target.value)}
              placeholder={isAdmin ? 'Search Order ID, client, mobile...' : 'Search Order ID...'}
              className="w-full min-h-[38px] pl-9 pr-3 py-1.5 text-xs font-mono border border-gray-300 rounded-lg focus:outline-none focus:border-[#D71920]"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {preset === 'custom' && (
            <>
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="min-h-[38px] px-3 py-1.5 text-xs font-mono border border-gray-300 rounded-lg"
              />
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="min-h-[38px] px-3 py-1.5 text-xs font-mono border border-gray-300 rounded-lg"
              />
            </>
          )}
          {isAdmin && (
            <select
              value={filterUser}
              onChange={(e) => setFilterUser(e.target.value)}
              className="min-h-[38px] px-3 py-1.5 text-xs bg-white border border-gray-300 rounded-lg"
            >
              <option value="">All Clients</option>
              {clientOptions.map(([uid, label]) => (
                <option key={uid} value={uid}>
                  {label}
                </option>
              ))}
            </select>
          )}

          <select
            value={filterHospital}
            onChange={(e) => setFilterHospital(e.target.value)}
            className="min-h-[38px] px-3 py-1.5 text-xs bg-white border border-gray-300 rounded-lg"
          >
            <option value="">All Hospitals</option>
            {authorizedHospitals.map((h) => (
              <option key={h.id} value={h.id}>
                {h.name}
              </option>
            ))}
          </select>

          <select
            value={filterProduct}
            onChange={(e) => setFilterProduct(e.target.value)}
            className="min-h-[38px] px-3 py-1.5 text-xs bg-white border border-gray-300 rounded-lg"
          >
            <option value="">All Products</option>
            {activeProducts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <select
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
            className="min-h-[38px] px-3 py-1.5 text-xs bg-white border border-gray-300 rounded-lg"
          >
            <option value="">All Statuses</option>
            {ORDER_STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      {/* Orders List */}
      {loading ? (
        <div className="bg-white border border-gray-200 rounded-xl p-10 text-center text-sm text-[#5F6368]">
          Loading orders from Firestore...
        </div>
      ) : filteredOrders.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl p-10 text-center">
          <p className="text-sm font-medium text-[#202124]">No orders found for the selected filters.</p>
          <p className="text-xs text-[#5F6368] mt-1">
            Adjust the date range or submit a new radioactive medicine order.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredOrders.map((order) => {
            const oLots = lotsByOrder.get(order.orderId) || [];
            const isExpanded = expandedOrderId === order.orderId;
            const locked = !isAdmin && settings.blockEditStatuses.includes(order.status);

            return (
              <div key={order.orderId} className="bg-white border border-gray-200 rounded-xl overflow-hidden">
                <div className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                      <span className="font-mono text-sm font-bold text-[#202124]">{order.orderId}</span>
                      <OrderStatusLabel status={order.status} />
                      <span className="text-xs text-[#5F6368] font-mono">
                        Order Date: <strong className="text-[#202124]">{formatDateDMY(order.orderDate)}</strong>
                      </span>
                      <span className="text-xs text-[#5F6368]">
                        {oLots.length || order.totalLots} lot(s)
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#5F6368]">
                      <span>{order.userName} · <span className="font-mono">{order.userMobile}</span></span>
                      <span>Submitted: {formatTimestampIST(order.createdAt || order.submittedAtIso, settings.timezone)}</span>
                      {order.hospitalNames && order.hospitalNames.length > 0 && (
                        <span className="truncate max-w-md">{order.hospitalNames.join(', ')}</span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {isAdmin && (
                      <select
                        value={order.status}
                        onChange={(e) => void handleAdminStatusChange(order, e.target.value as OrderStatus)}
                        aria-label="Change order status"
                        className="min-h-[36px] px-2.5 py-1 text-xs bg-white border border-gray-300 rounded-lg font-medium"
                      >
                        {ORDER_STATUS_OPTIONS.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                    )}

                    <button
                      onClick={() => void openUpdateModal(order)}
                      disabled={locked || !clientValidity.canUpdateOrder}
                      title={
                        !clientValidity.canUpdateOrder
                          ? !clientValidity.allowUpdateOrder
                            ? 'Order updates are disabled for your account by admin'
                            : 'Order updates blocked because your AERB NOC or ordering validity has expired'
                          : locked
                          ? `Blocked while status is ${order.status}`
                          : 'Update order'
                      }
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-45 text-xs font-medium text-[#202124] inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      Update
                    </button>

                    <button
                      onClick={() => void openCancelModal(order)}
                      disabled={locked || order.status === 'Cancelled' || !clientValidity.canCancelOrder}
                      title={
                        !clientValidity.canCancelOrder
                          ? 'Order cancellation is disabled for your account by admin'
                          : locked
                          ? `Blocked while status is ${order.status}`
                          : 'Cancel order'
                      }
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-red-200 bg-red-50/50 hover:bg-red-50 disabled:opacity-45 text-xs font-medium text-red-700 inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      Cancel
                    </button>

                    <button
                      onClick={() => void toggleExpand(order.orderId)}
                      className="min-h-[36px] px-3 py-1.5 rounded-lg border border-gray-200 hover:bg-gray-50 text-xs font-medium text-[#5F6368] inline-flex items-center gap-1 cursor-pointer"
                    >
                      Lots
                      {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <div className="border-t border-gray-100 bg-[#F7F8FA] p-4 sm:p-5 space-y-4">
                    <div className="overflow-x-auto bg-white border border-gray-200 rounded-lg">
                      <table className="w-full text-xs text-left">
                        <thead>
                          <tr className="border-b border-gray-200 text-[#5F6368]">
                            <th className="py-2.5 px-3 font-medium">Lot ID</th>
                            <th className="py-2.5 px-3 font-medium">Product</th>
                            <th className="py-2.5 px-3 font-medium text-right">Quantity</th>
                            <th className="py-2.5 px-3 font-medium">Calibration</th>
                            <th className="py-2.5 px-3 font-medium">Hospital</th>
                            <th className="py-2.5 px-3 font-medium">Remark</th>
                            <th className="py-2.5 px-3 font-medium">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {oLots.map((l) => (
                            <tr key={l.lotId}>
                              <td className="py-2.5 px-3 font-mono text-[#202124] whitespace-nowrap">{l.lotId}</td>
                              <td className="py-2.5 px-3 font-medium text-[#202124]">{l.productName}</td>
                              <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#202124]">
                                {l.quantity} {l.unit}
                              </td>
                              <td className="py-2.5 px-3 font-mono text-[#5F6368]">
                                {l.calibrationTime || 'Not provided'}
                              </td>
                              <td className="py-2.5 px-3 text-[#202124]">{l.hospitalName || 'Not specified'}</td>
                              <td className="py-2.5 px-3 text-[#5F6368] max-w-[220px] break-words">{l.remarks || '—'}</td>
                              <td className="py-2.5 px-3">
                                <OrderStatusLabel status={l.status} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-[#5F6368]">
                        <span>Webhook: <strong className="text-[#202124]">{order.webhookStatus || '—'}</strong></span>
                        <span>
                          Google Sheets:{' '}
                          <strong
                            className={
                              order.sheetsSyncStatus === 'Synced'
                                ? 'text-emerald-700'
                                : order.sheetsSyncStatus === 'Failed'
                                  ? 'text-red-700'
                                  : 'text-[#202124]'
                            }
                          >
                            {order.sheetsSyncStatus || '—'}
                          </strong>
                        </span>
                        {isAdmin && order.sheetsSyncStatus !== 'Synced' && (
                          <button
                            type="button"
                            disabled={retryingSheetOrderId === order.orderId}
                            onClick={async () => {
                              setRetryingSheetOrderId(order.orderId);
                              setSheetSyncFeedback((prev) => {
                                const next = { ...prev };
                                delete next[order.orderId];
                                return next;
                              });
                              const res = await retryOrderSheetsSync({
                                order,
                                lots: oLots,
                                settings,
                              });
                              setOrders((prev) =>
                                prev.map((o) =>
                                  o.orderId === order.orderId ? { ...o, sheetsSyncStatus: res.status } : o
                                )
                              );
                              setSheetSyncFeedback((prev) => ({
                                ...prev,
                                [order.orderId]: {
                                  ok: res.status === 'Synced',
                                  text: res.message || `Status: ${res.status}`,
                                },
                              }));
                              setRetryingSheetOrderId(null);
                            }}
                            className="px-2.5 py-1 text-[11px] font-semibold border border-[#D71920]/40 bg-white hover:bg-[#FDF2F2] text-[#D71920] rounded-md inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3 h-3 ${retryingSheetOrderId === order.orderId ? 'animate-spin' : ''}`} />
                            {retryingSheetOrderId === order.orderId ? 'Syncing...' : 'Retry Sheet Sync'}
                          </button>
                        )}
                        {order.cancelReason && (
                          <span>Cancel Reason: <strong className="text-red-800">{order.cancelReason}</strong></span>
                        )}
                      </div>
                      {sheetSyncFeedback[order.orderId] && (
                        <div
                          className={`p-2.5 rounded-lg border text-xs ${
                            sheetSyncFeedback[order.orderId].ok
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                              : 'bg-red-50 border-red-200 text-red-800'
                          }`}
                        >
                          {sheetSyncFeedback[order.orderId].text}
                        </div>
                      )}
                    </div>

                    {auditLogsByOrder[order.orderId] && auditLogsByOrder[order.orderId].length > 0 && (
                      <div>
                        <div className="text-xs font-semibold text-[#202124] mb-2">Audit History</div>
                        <div className="space-y-1.5">
                          {auditLogsByOrder[order.orderId].map((a) => (
                            <div key={a.id} className="text-xs text-[#5F6368] flex flex-wrap items-center gap-x-2">
                              <span className="font-mono text-[11px]">{formatTimestampIST(a.createdAt, settings.timezone)}</span>
                              <span className="font-medium text-[#202124]">{a.actorName}</span>
                              <span>— {a.summary}</span>
                              {a.reason && <span className="text-red-700">({a.reason})</span>}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Update Order Modal */}
      {editingOrder && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-3xl bg-white rounded-t-2xl sm:rounded-xl border border-gray-200 max-h-[92vh] flex flex-col">
            <div className="px-6 py-4 border-b border-gray-100 flex items-center justify-between">
              <div>
                <h3 className="text-lg font-bold text-[#202124]">Update Order</h3>
                <p className="text-xs font-mono text-[#5F6368]">{editingOrder.orderId} · {formatDateDMY(editingOrder.orderDate)}</p>
              </div>
              <button
                onClick={() => setEditingOrder(null)}
                className="p-2 rounded-lg text-[#5F6368] hover:bg-gray-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4">
              {!isAdmin && (!clientValidity.canUpdateOrder || (editCutoff && !editCutoff.allowed)) && (
                <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
                  <strong>Update Disabled:</strong>{' '}
                  {editCutoff && !editCutoff.allowed
                    ? `${editCutoff.reason} (Deadline: ${editCutoff.deadline})`
                    : 'Order updates are disabled for your account by Shreeji administration.'}
                </div>
              )}

              {actionError && (
                <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
                  {actionError}
                </div>
              )}

              {!showDiffConfirm ? (
                <div className="space-y-3">
                  {editDrafts.map((d, i) => (
                    <div key={d.tempId} className="p-4 border border-gray-200 rounded-lg space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-[#202124]">Lot {i + 1}</span>
                        {editDrafts.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setEditDrafts((p) => p.filter((x) => x.tempId !== d.tempId))}
                            className="text-xs text-red-700 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" /> Remove
                          </button>
                        )}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
                        <input
                          type="number"
                          step="any"
                          min="0.01"
                          value={d.quantity}
                          onChange={(e) =>
                            setEditDrafts((p) => p.map((x) => (x.tempId === d.tempId ? { ...x, quantity: e.target.value } : x)))
                          }
                          placeholder="Qty"
                          className="px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
                        />
                        <select
                          value={d.unit}
                          onChange={(e) =>
                            setEditDrafts((p) => p.map((x) => (x.tempId === d.tempId ? { ...x, unit: e.target.value } : x)))
                          }
                          className="px-3 py-2 text-xs bg-white border border-gray-300 rounded-lg"
                        >
                          {activeUnits.map((u) => (
                            <option key={u.id} value={u.name}>{u.name}</option>
                          ))}
                        </select>
                        <select
                          value={d.productId}
                          onChange={(e) => {
                            const prod = activeProducts.find((p) => p.id === e.target.value);
                            setEditDrafts((p) =>
                              p.map((x) =>
                                x.tempId === d.tempId ? { ...x, productId: e.target.value, productName: prod?.name || '' } : x
                              )
                            );
                          }}
                          className="px-3 py-2 text-xs bg-white border border-gray-300 rounded-lg"
                        >
                          {activeProducts.map((p) => (
                            <option key={p.id} value={p.id}>{p.name}</option>
                          ))}
                        </select>
                        <TimeInput24h
                          value={d.calibrationTime}
                          onChange={(val) =>
                            setEditDrafts((p) =>
                              p.map((x) => (x.tempId === d.tempId ? { ...x, calibrationTime: val } : x))
                            )
                          }
                          placeholder="HH:MM (24h)"
                          allowClear
                          className="w-full px-3 py-2 text-xs font-mono bg-white border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
                        />
                        {authorizedHospitals.length === 1 ? (
                          <div className="px-3 py-2 text-xs font-medium text-[#202124] bg-[#F7F8FA] border border-gray-200 rounded-lg flex items-center truncate">
                            {authorizedHospitals[0].name}
                          </div>
                        ) : authorizedHospitals.length === 0 ? (
                          <div className="px-3 py-2 text-xs text-[#5F6368] bg-[#F7F8FA] border border-gray-200 rounded-lg flex items-center truncate">
                            {isAdmin ? 'No hospitals' : 'None assigned'}
                          </div>
                        ) : (
                          <select
                            value={d.hospitalId}
                            onChange={(e) => {
                              const hosp = authorizedHospitals.find((h) => h.id === e.target.value);
                              setEditDrafts((p) =>
                                p.map((x) =>
                                  x.tempId === d.tempId ? { ...x, hospitalId: e.target.value, hospitalName: hosp?.name || '' } : x
                                )
                              );
                            }}
                            className="px-3 py-2 text-xs bg-white border border-gray-300 rounded-lg"
                          >
                            <option value="">{settings.hospitalOptional ? 'Optional hospital' : 'Select hospital'}</option>
                            {authorizedHospitals.map((h) => (
                              <option key={h.id} value={h.id}>{h.name}</option>
                            ))}
                          </select>
                        )}
                      </div>
                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-[11px] font-medium text-[#5F6368]">
                            Remark (Flight No., Landing Time, or Query)
                          </label>
                          <span className="text-[11px] font-mono text-[#5F6368]">{(d.remarks || '').length}/300</span>
                        </div>
                        <input
                          type="text"
                          maxLength={300}
                          value={d.remarks || ''}
                          onChange={(e) =>
                            setEditDrafts((p) =>
                              p.map((x) => (x.tempId === d.tempId ? { ...x, remarks: e.target.value } : x))
                            )
                          }
                          placeholder="e.g. Flight AI-101, landing 06:30 AM, urgent dispatch / query..."
                          className="w-full px-3 py-2 text-xs bg-white border border-gray-300 rounded-lg"
                        />
                      </div>
                    </div>
                  ))}
                  {editDrafts.length < Math.min(7, settings.maxLotsPerOrder || 7) && (
                    <button
                      type="button"
                      onClick={() =>
                        setEditDrafts((p) => [
                          ...p,
                          {
                            tempId: generateSafeId('TMP'),
                            hospitalId: authorizedHospitals.length === 1 ? authorizedHospitals[0].id : '',
                            hospitalName: authorizedHospitals.length === 1 ? authorizedHospitals[0].name : '',
                            productId: activeProducts[0]?.id || '',
                            productName: activeProducts[0]?.name || '',
                            quantity: '',
                            unit: activeUnits[0]?.name || 'Dose',
                            calibrationTime: '',
                            remarks: '',
                          },
                        ])
                      }
                      className="w-full py-2.5 border-2 border-dashed border-gray-300 rounded-lg text-xs font-semibold text-[#202124] hover:border-[#D71920] inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-4 h-4 text-[#D71920]" /> Add Lot
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  <h4 className="text-sm font-semibold text-[#202124]">Review Changes (Original vs Updated)</h4>
                  {computedChanges.length === 0 ? (
                    <p className="text-xs text-[#5F6368]">No field changes detected.</p>
                  ) : (
                    <div className="overflow-x-auto border border-gray-200 rounded-lg">
                      <table className="w-full text-xs text-left">
                        <thead>
                          <tr className="bg-[#F7F8FA] border-b border-gray-200 text-[#5F6368]">
                            <th className="py-2 px-3 font-medium">Lot</th>
                            <th className="py-2 px-3 font-medium">Field</th>
                            <th className="py-2 px-3 font-medium">Original</th>
                            <th className="py-2 px-3 font-medium">Updated</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-100">
                          {computedChanges.map((c, idx) => (
                            <tr key={idx} className="bg-amber-50/40">
                              <td className="py-2 px-3 font-mono font-medium">{c.lotLabel}</td>
                              <td className="py-2 px-3 font-medium text-[#202124]">{c.field}</td>
                              <td className="py-2 px-3 text-red-700 line-through">{c.from}</td>
                              <td className="py-2 px-3 text-emerald-800 font-semibold">{c.to}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="px-6 py-4 border-t border-gray-100 flex justify-end gap-3">
              <button
                onClick={() => (showDiffConfirm ? setShowDiffConfirm(false) : setEditingOrder(null))}
                className="min-h-[40px] px-4 py-2 rounded-lg border border-gray-300 text-xs font-medium text-[#202124] cursor-pointer"
              >
                {showDiffConfirm ? 'Back to Edit' : 'Close'}
              </button>
              {!showDiffConfirm ? (
                <button
                  onClick={() => setShowDiffConfirm(true)}
                  disabled={(!isAdmin && (!clientValidity.canUpdateOrder || (editCutoff !== null && !editCutoff.allowed))) || computedChanges.length === 0}
                  className="min-h-[40px] px-5 py-2 rounded-lg bg-[#202124] hover:bg-black disabled:opacity-45 text-white text-xs font-semibold cursor-pointer"
                >
                  Review Changes ({computedChanges.length})
                </button>
              ) : (
                <button
                  onClick={() => void confirmUpdateOrder()}
                  disabled={savingUpdate}
                  className="min-h-[40px] px-5 py-2 rounded-lg bg-[#D71920] hover:bg-[#B9141A] disabled:opacity-50 text-white text-xs font-bold cursor-pointer"
                >
                  {savingUpdate ? 'Saving Update...' : 'Confirm & Save Update'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Cancel Order Modal */}
      {cancellingOrder && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] flex items-end sm:items-center justify-center p-0 sm:p-4">
          <div className="w-full max-w-md bg-white rounded-t-2xl sm:rounded-xl border border-gray-200 p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-[#202124]">Cancel Order</h3>
                <p className="text-xs font-mono text-[#5F6368] mt-0.5">{cancellingOrder.orderId}</p>
              </div>
              <button
                onClick={() => setCancellingOrder(null)}
                className="p-1.5 rounded-lg text-[#5F6368] hover:bg-gray-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {!isAdmin && (!clientValidity.canCancelOrder || (cancelCutoff && !cancelCutoff.allowed)) ? (
              <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">
                <strong>Cancellation Disabled:</strong>{' '}
                {cancelCutoff && !cancelCutoff.allowed
                  ? `${cancelCutoff.reason} (Deadline: ${cancelCutoff.deadline})`
                  : 'Order cancellation is disabled for your account by Shreeji administration.'}
              </div>
            ) : (
              <>
                <p className="text-sm text-[#5F6368]">
                  Are you sure you want to cancel order <strong className="font-mono text-[#202124]">{cancellingOrder.orderId}</strong> and all associated lots? This action is recorded in the audit trail and sent to Shreeji via webhook.
                </p>
                <div>
                  <label className="block text-xs font-medium text-[#202124] mb-1">
                    Cancellation Reason (optional)
                  </label>
                  <textarea
                    rows={3}
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                    maxLength={300}
                    placeholder="e.g. Patient scan rescheduled"
                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:border-[#D71920]"
                  />
                </div>
              </>
            )}

            {actionError && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-900">{actionError}</div>
            )}

            <div className="flex justify-end gap-3 pt-2">
              <button
                onClick={() => setCancellingOrder(null)}
                className="min-h-[40px] px-4 py-2 rounded-lg border border-gray-300 text-xs font-medium text-[#202124] cursor-pointer"
              >
                Keep Order
              </button>
              <button
                onClick={() => void confirmCancelOrder()}
                disabled={submittingCancel || (!isAdmin && (!clientValidity.canCancelOrder || (cancelCutoff !== null && !cancelCutoff.allowed)))}
                className="min-h-[40px] px-5 py-2 rounded-lg bg-[#D71920] hover:bg-[#B9141A] disabled:opacity-45 text-white text-xs font-bold cursor-pointer"
              >
                {submittingCancel ? 'Cancelling...' : 'Confirm Cancellation'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

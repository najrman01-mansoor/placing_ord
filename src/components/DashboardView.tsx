import { useEffect, useMemo, useState } from 'react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  PieChart,
  Pie,
  Cell,
  LineChart,
  Line,
  Legend,
} from 'recharts';
import type {
  HospitalRecord,
  OrderLotRecord,
  OrderRecord,
  ProductRecord,
  SystemSettingsRecord,
  UserProfile,
} from '../lib/types';
import { fetchAuthorizedOrdersAndLots } from '../lib/services';
import { addDaysYmd, formatDateDMY, getZonedTodayYmd } from '../lib/utils';

type RangeKey = '3' | '7' | '30' | 'custom';

const CHART_COLORS = ['#D71920', '#202124', '#15803D', '#C2410C', '#1D4ED8', '#6B7280', '#9F1239'];

interface DashboardViewProps {
  user: UserProfile;
  hospitals: HospitalRecord[];
  products: ProductRecord[];
  settings: SystemSettingsRecord;
  refreshTrigger: number;
  onGoToPlaceOrder: () => void;
}

export function DashboardView({
  user,
  hospitals,
  products,
  settings,
  refreshTrigger,
  onGoToPlaceOrder,
}: DashboardViewProps) {
  const isAdmin = user.role === 'Admin';
  const today = getZonedTodayYmd(settings.timezone);

  const [range, setRange] = useState<RangeKey>('3');
  const [customStart, setCustomStart] = useState(() => addDaysYmd(today, -6));
  const [customEnd, setCustomEnd] = useState(() => addDaysYmd(today, 2));
  const [hospitalFilter, setHospitalFilter] = useState('');
  const [productFilter, setProductFilter] = useState('');
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [lots, setLots] = useState<OrderLotRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const dateBounds = useMemo(() => {
    if (range === 'custom') return { start: customStart, end: customEnd };
    const days = Number(range);
    return { start: addDaysYmd(today, -days + 1), end: addDaysYmd(today, 7) };
  }, [range, today, customStart, customEnd]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchAuthorizedOrdersAndLots({
      user,
      startDate: dateBounds.start,
      endDate: dateBounds.end,
      isAdmin,
    })
      .then((res) => {
        if (!cancelled) {
          setOrders(res.orders);
          setLots(res.lots);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [user, dateBounds.start, dateBounds.end, isAdmin, refreshTrigger]);

  const authorizedHospitals = useMemo(() => {
    const active = hospitals.filter((h) => h.active);
    if (isAdmin) return active;
    const ids = new Set(user.hospitalIds || []);
    return active.filter((h) => ids.has(h.id));
  }, [hospitals, user.hospitalIds, isAdmin]);

  const filteredLots = useMemo(
    () =>
      lots.filter((l) => {
        if (hospitalFilter && l.hospitalId !== hospitalFilter) return false;
        if (productFilter && l.productId !== productFilter) return false;
        return true;
      }),
    [lots, hospitalFilter, productFilter]
  );

  const filteredOrderIds = useMemo(() => new Set(filteredLots.map((l) => l.orderId)), [filteredLots]);

  const filteredOrders = useMemo(() => {
    if (!hospitalFilter && !productFilter) return orders;
    return orders.filter((o) => filteredOrderIds.has(o.orderId));
  }, [orders, filteredOrderIds, hospitalFilter, productFilter]);

  // KPI calculations (NEVER combine Dose and mCi!)
  const kpis = useMemo(() => {
    const activeLots = filteredLots.filter((l) => l.status !== 'Cancelled' && l.status !== 'Rejected');
    let doseTotal = 0;
    let mciTotal = 0;
    for (const l of activeLots) {
      if (l.unit.toLowerCase() === 'dose') doseTotal += l.quantity;
      else if (l.unit.toLowerCase() === 'mci') mciTotal += l.quantity;
    }
    const ordersToday = filteredOrders.filter((o) => {
      const subDate = (o.submittedAtIso || '').slice(0, 10);
      return subDate === today || o.orderDate === today;
    }).length;
    return {
      totalOrders: filteredOrders.length,
      totalLots: filteredLots.length,
      doseTotal: Number(doseTotal.toFixed(2)),
      mciTotal: Number(mciTotal.toFixed(2)),
      ordersToday,
      pendingOrders: filteredOrders.filter((o) => o.status === 'Submitted' || o.status === 'Processing').length,
      confirmedOrders: filteredOrders.filter((o) => o.status === 'Confirmed' || o.status === 'Dispatched' || o.status === 'Delivered').length,
      cancelledOrders: filteredOrders.filter((o) => o.status === 'Cancelled' || o.status === 'Rejected').length,
    };
  }, [filteredOrders, filteredLots, today]);

  // A. Daily Order Trend
  const dailyTrendData = useMemo(() => {
    const map = new Map<string, number>();
    for (const o of filteredOrders) {
      map.set(o.orderDate, (map.get(o.orderDate) || 0) + 1);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, count]) => ({ date: formatDateDMY(date).slice(0, 5), orders: count }));
  }, [filteredOrders]);

  // B. Product Distribution
  const productData = useMemo(() => {
    const map = new Map<string, number>();
    for (const l of filteredLots) {
      map.set(l.productName, (map.get(l.productName) || 0) + 1);
    }
    return Array.from(map.entries()).map(([name, value]) => ({ name, value }));
  }, [filteredLots]);

  // C. Hospital-wise Distribution
  const hospitalData = useMemo(() => {
    const map = new Map<string, number>();
    for (const l of filteredLots) {
      const key = l.hospitalName || 'Unspecified';
      map.set(key, (map.get(key) || 0) + 1);
    }
    return Array.from(map.entries()).map(([name, lotsCount]) => ({ name, lots: lotsCount }));
  }, [filteredLots]);

  // D. Unit-wise Quantity (Separate Dose and mCi)
  const unitData = useMemo(() => {
    const map = new Map<string, number>();
    for (const l of filteredLots) {
      if (l.status === 'Cancelled' || l.status === 'Rejected') continue;
      map.set(l.unit, (map.get(l.unit) || 0) + l.quantity);
    }
    return Array.from(map.entries()).map(([unit, qty]) => ({ unit, quantity: Number(qty.toFixed(2)) }));
  }, [filteredLots]);

  // E. Order Status Analysis
  const statusData = useMemo(() => {
    const map = new Map<string, number>();
    for (const o of filteredOrders) {
      map.set(o.status, (map.get(o.status) || 0) + 1);
    }
    return Array.from(map.entries()).map(([name, value]) => ({ name, value }));
  }, [filteredOrders]);

  // F. Submission Activity Line Chart
  const submissionData = useMemo(() => {
    const map = new Map<string, number>();
    for (const o of filteredOrders) {
      const key = (o.submittedAtIso || o.orderDate).slice(0, 13).replace('T', ' ') + 'h';
      map.set(key, (map.get(key) || 0) + 1);
    }
    return Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([slot, count]) => ({ slot: slot.slice(5), submissions: count }));
  }, [filteredOrders]);

  const activeProducts = useMemo(() => products.filter((p) => p.active), [products]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-[#202124] tracking-tight">
            Operations Overview
          </h2>
          <p className="text-sm text-[#5F6368] mt-1">
            Live radiopharmaceutical order analytics for {isAdmin ? 'all authorized hospitals' : 'your assigned hospitals'}.
          </p>
        </div>

        <div className="inline-flex items-center gap-1 p-1 bg-white border border-gray-200 rounded-lg self-start">
          {([
            ['3', '3 Days'],
            ['7', '7 Days'],
            ['30', '30 Days'],
            ['custom', 'Custom'],
          ] as Array<[RangeKey, string]>).map(([k, label]) => (
            <button
              key={k}
              onClick={() => setRange(k)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                range === k ? 'bg-[#D71920] text-white' : 'text-[#5F6368] hover:text-[#202124]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Filters Row */}
      <div className="flex flex-wrap items-center gap-3">
        {range === 'custom' && (
          <>
            <input
              type="date"
              value={customStart}
              onChange={(e) => setCustomStart(e.target.value)}
              className="min-h-[38px] px-3 py-1.5 text-xs font-mono bg-white border border-gray-300 rounded-lg"
            />
            <input
              type="date"
              value={customEnd}
              onChange={(e) => setCustomEnd(e.target.value)}
              className="min-h-[38px] px-3 py-1.5 text-xs font-mono bg-white border border-gray-300 rounded-lg"
            />
          </>
        )}
        <select
          value={hospitalFilter}
          onChange={(e) => setHospitalFilter(e.target.value)}
          className="min-h-[38px] px-3 py-1.5 text-xs bg-white border border-gray-300 rounded-lg"
        >
          <option value="">All Authorized Hospitals</option>
          {authorizedHospitals.map((h) => (
            <option key={h.id} value={h.id}>{h.name}</option>
          ))}
        </select>
        <select
          value={productFilter}
          onChange={(e) => setProductFilter(e.target.value)}
          className="min-h-[38px] px-3 py-1.5 text-xs bg-white border border-gray-300 rounded-lg"
        >
          <option value="">All Products</option>
          {activeProducts.map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
      </div>

      {/* 7 KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KpiCard label={`Total Orders (${range === 'custom' ? 'Range' : `${range}d`})`} value={kpis.totalOrders} loading={loading} />
        <KpiCard label={`Total Lots (${range === 'custom' ? 'Range' : `${range}d`})`} value={kpis.totalLots} loading={loading} />
        <KpiCard
          label="Total Quantity Ordered"
          value={`${kpis.doseTotal} Dose`}
          sub={`${kpis.mciTotal} mCi (kept separate)`}
          loading={loading}
        />
        <KpiCard label="Orders Today" value={kpis.ordersToday} loading={loading} />
        <KpiCard label="Pending Orders" value={kpis.pendingOrders} loading={loading} tone="amber" />
        <KpiCard label="Confirmed / Dispatched" value={kpis.confirmedOrders} loading={loading} tone="green" />
        <KpiCard label="Cancelled / Rejected" value={kpis.cancelledOrders} loading={loading} tone="red" />
      </div>

      {!loading && filteredOrders.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl p-10 text-center">
          <p className="text-base font-semibold text-[#202124]">No order data in this period yet</p>
          <p className="text-sm text-[#5F6368] mt-1 mb-5">
            Charts populate directly from submitted Firebase orders.
          </p>
          <button
            onClick={onGoToPlaceOrder}
            className="min-h-[42px] px-5 py-2.5 rounded-lg bg-[#D71920] hover:bg-[#B9141A] text-white text-sm font-semibold cursor-pointer"
          >
            Place First Order
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {/* A. Daily Order Trend */}
          <ChartPanel title="Daily Order Trend">
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={dailyTrendData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                <XAxis dataKey="date" tick={{ fontSize: 12, fill: '#5F6368' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#5F6368' }} />
                <Tooltip />
                <Bar dataKey="orders" fill="#D71920" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </ChartPanel>

          {/* B. Product Distribution */}
          <ChartPanel title="Product Distribution">
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie data={productData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={50} outerRadius={85} paddingAngle={2}>
                  {productData.map((_, i) => (
                    <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 12 }} />
              </PieChart>
            </ResponsiveContainer>
          </ChartPanel>

          {/* C. Hospital-wise Distribution */}
          <ChartPanel title="Hospital-wise Lot Distribution">
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={hospitalData} layout="vertical" margin={{ left: 16 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                <XAxis type="number" allowDecimals={false} tick={{ fontSize: 12, fill: '#5F6368' }} />
                <YAxis type="category" dataKey="name" width={120} tick={{ fontSize: 11, fill: '#202124' }} />
                <Tooltip />
                <Bar dataKey="lots" fill="#202124" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </ChartPanel>

          {/* D. Unit-wise Quantity */}
          <ChartPanel title="Unit-wise Quantity (Dose vs mCi Separate)">
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={unitData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                <XAxis dataKey="unit" tick={{ fontSize: 12, fill: '#5F6368' }} />
                <YAxis tick={{ fontSize: 12, fill: '#5F6368' }} />
                <Tooltip />
                <Bar dataKey="quantity" radius={[4, 4, 0, 0]}>
                  {unitData.map((entry, idx) => (
                    <Cell key={entry.unit} fill={idx === 0 ? '#15803D' : '#1D4ED8'} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </ChartPanel>

          {/* E. Order Status Analysis */}
          <ChartPanel title="Order Status Analysis">
            <ResponsiveContainer width="100%" height={240}>
              <PieChart>
                <Pie data={statusData} dataKey="value" nameKey="name" cx="50%" cy="50%" innerRadius={50} outerRadius={85} paddingAngle={2}>
                  {statusData.map((_, i) => (
                    <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />
                  ))}
                </Pie>
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 12 }} />
              </PieChart>
            </ResponsiveContainer>
          </ChartPanel>

          {/* F. Order Submission Activity */}
          <ChartPanel title="Order Submission Activity">
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={submissionData}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" />
                <XAxis dataKey="slot" tick={{ fontSize: 11, fill: '#5F6368' }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12, fill: '#5F6368' }} />
                <Tooltip />
                <Line type="monotone" dataKey="submissions" stroke="#D71920" strokeWidth={2} dot={{ r: 3 }} />
              </LineChart>
            </ResponsiveContainer>
          </ChartPanel>
        </div>
      )}
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  loading,
  tone,
}: {
  label: string;
  value: string | number;
  sub?: string;
  loading: boolean;
  tone?: 'green' | 'amber' | 'red';
}) {
  const valueColor =
    tone === 'green'
      ? 'text-[#15803D]'
      : tone === 'amber'
      ? 'text-[#C2410C]'
      : tone === 'red'
      ? 'text-[#B91C1C]'
      : 'text-[#202124]';

  return (
    <div className="bg-white border border-gray-200 rounded-xl p-4 sm:p-5">
      <div className="text-xs font-medium text-[#5F6368]">{label}</div>
      {loading ? (
        <div className="h-8 w-20 bg-gray-100 rounded mt-2 animate-pulse" />
      ) : (
        <div className={`text-2xl font-bold font-mono tabular-nums mt-1.5 ${valueColor}`}>{value}</div>
      )}
      {sub && <div className="text-xs font-mono text-[#5F6368] mt-1">{sub}</div>}
    </div>
  );
}

function ChartPanel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="bg-white border border-gray-200 rounded-xl p-5">
      <h3 className="text-sm font-semibold text-[#202124] mb-4">{title}</h3>
      {children}
    </div>
  );
}

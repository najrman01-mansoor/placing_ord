import { useMemo, useState } from 'react';
import { FlaskConical, ChevronDown, ChevronRight } from 'lucide-react';
import type { NonFdgProductionRecord } from '../lib/types';
import { diffDaysYmd, formatDateDMY, getZonedTodayYmd } from '../lib/utils';

interface NonFdgProductionViewProps {
  entries: NonFdgProductionRecord[];
  timezone?: string;
}

type FilterMode = 'upcoming' | 'all';

export function NonFdgProductionView({ entries, timezone = 'Asia/Kolkata' }: NonFdgProductionViewProps) {
  const [filterMode, setFilterMode] = useState<FilterMode>('upcoming');
  const [productFilter, setProductFilter] = useState<string>('all');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const todayYmd = getZonedTodayYmd(timezone);

  const activeEntries = useMemo(
    () => entries.filter((e) => e.active).sort((a, b) => a.date.localeCompare(b.date)),
    [entries]
  );

  const allProductNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const e of activeEntries) {
      const label = e.productName.trim();
      const key = label.toLowerCase();
      if (label && !map.has(key)) map.set(key, label);
    }
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b));
  }, [activeEntries]);

  const groupedProducts = useMemo(() => {
    const map = new Map<string, { label: string; items: NonFdgProductionRecord[] }>();
    for (const e of activeEntries) {
      if (filterMode === 'upcoming' && e.date < todayYmd) continue;
      if (productFilter !== 'all' && e.productName.trim().toLowerCase() !== productFilter.toLowerCase()) continue;
      const label = e.productName.trim();
      const key = label.toLowerCase();
      if (!map.has(key)) {
        map.set(key, { label, items: [] });
      }
      map.get(key)!.items.push(e);
    }
    return Array.from(map.values())
      .map((g) => {
        const sorted = g.items.sort((a, b) => a.date.localeCompare(b.date));
        const nextDate = sorted.find((i) => i.date >= todayYmd)?.date || '';
        return { ...g, items: sorted, nextDate };
      })
      .sort((a, b) => {
        if (a.nextDate && b.nextDate) return a.nextDate.localeCompare(b.nextDate);
        if (a.nextDate) return -1;
        if (b.nextDate) return 1;
        return a.label.localeCompare(b.label);
      });
  }, [activeEntries, filterMode, productFilter, todayYmd]);

  function toggleGroup(label: string) {
    setCollapsed((prev) => ({ ...prev, [label]: !prev[label] }));
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-[#202124] tracking-tight">
            Non-FDG Production Date
          </h2>
          <p className="text-sm text-[#5F6368] mt-1">
            Upcoming production schedule for specialty radiopharmaceuticals such as PSMA, DOPA, DOTANOC, and others.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start">
          <div className="inline-flex items-center gap-1 p-1 bg-white border border-gray-200 rounded-lg">
            <button
              type="button"
              onClick={() => setFilterMode('upcoming')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                filterMode === 'upcoming' ? 'bg-[#D71920] text-white' : 'text-[#5F6368] hover:text-[#202124]'
              }`}
            >
              Upcoming
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('all')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                filterMode === 'all' ? 'bg-[#D71920] text-white' : 'text-[#5F6368] hover:text-[#202124]'
              }`}
            >
              All Dates
            </button>
          </div>

          {allProductNames.length > 1 && (
            <select
              value={productFilter}
              onChange={(e) => setProductFilter(e.target.value)}
              className="min-h-[38px] px-3 py-1.5 text-xs bg-white border border-gray-200 rounded-lg text-[#202124]"
            >
              <option value="all">All Products</option>
              {allProductNames.map((name) => (
                <option key={name} value={name}>{name}</option>
              ))}
            </select>
          )}
        </div>
      </div>

      {groupedProducts.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl p-12 text-center text-sm text-[#5F6368]">
          {activeEntries.length === 0
            ? 'No Non-FDG production dates have been published yet.'
            : 'No upcoming production dates match this filter. Switch to All Dates to view past runs.'}
        </div>
      ) : (
        <div className="space-y-4">
          {groupedProducts.map((group) => {
            const isCollapsed = Boolean(collapsed[group.label]);
            const nextDays = group.nextDate ? diffDaysYmd(todayYmd, group.nextDate) : null;
            return (
              <div key={group.label} className="bg-white border border-gray-200 rounded-xl overflow-hidden">
                <button
                  type="button"
                  onClick={() => toggleGroup(group.label)}
                  className="w-full px-5 py-4 bg-[#F7F8FA] hover:bg-gray-100/70 transition-colors border-b border-gray-200 flex flex-wrap items-center justify-between gap-3 text-left cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-lg bg-[#FDF2F2] text-[#D71920] flex items-center justify-center shrink-0">
                      <FlaskConical className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-base font-bold text-[#202124] truncate">{group.label}</div>
                      <div className="text-xs text-[#5F6368] mt-0.5">
                        {group.items.length} scheduled date{group.items.length === 1 ? '' : 's'}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-4 shrink-0">
                    {group.nextDate && nextDays !== null && (
                      <div className="text-right">
                        <div className="text-xs font-mono font-semibold text-[#202124]">
                          Next: {formatDateDMY(group.nextDate)}
                        </div>
                        <div
                          className={`text-[11px] font-mono ${
                            nextDays === 0 ? 'text-[#D71920] font-semibold' : 'text-emerald-700'
                          }`}
                        >
                          {nextDays === 0 ? 'Today' : nextDays === 1 ? 'Tomorrow' : `In ${nextDays} days`}
                        </div>
                      </div>
                    )}
                    {isCollapsed ? (
                      <ChevronRight className="w-4 h-4 text-[#5F6368]" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-[#5F6368]" />
                    )}
                  </div>
                </button>

                {!isCollapsed && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm text-left">
                      <thead>
                        <tr className="border-b border-gray-100 text-xs text-[#5F6368]">
                          <th className="py-2.5 px-5 font-medium whitespace-nowrap">Production Date</th>
                          <th className="py-2.5 px-4 font-medium whitespace-nowrap">Day</th>
                          <th className="py-2.5 px-4 font-medium">Note</th>
                          <th className="py-2.5 px-5 font-medium text-right whitespace-nowrap">Schedule</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {group.items.map((item) => {
                          const days = diffDaysYmd(todayYmd, item.date);
                          const whenText =
                            days === 0
                              ? 'Today'
                              : days === 1
                                ? 'Tomorrow'
                                : days > 1
                                  ? `In ${days} days`
                                  : 'Completed';
                          return (
                            <tr key={item.id} className={days < 0 ? 'opacity-60' : undefined}>
                              <td className="py-3 px-5 font-mono text-xs font-semibold text-[#202124] whitespace-nowrap">
                                {formatDateDMY(item.date)}
                              </td>
                              <td className="py-3 px-4 text-xs text-[#202124] whitespace-nowrap">
                                {item.day}
                              </td>
                              <td className="py-3 px-4 text-xs text-[#5F6368] break-words">
                                {item.notes || '—'}
                              </td>
                              <td
                                className={`py-3 px-5 text-xs font-mono tabular-nums text-right whitespace-nowrap ${
                                  days === 0
                                    ? 'text-[#D71920] font-semibold'
                                    : days > 0
                                      ? 'text-emerald-700 font-medium'
                                      : 'text-[#5F6368]'
                                }`}
                              >
                                {whenText}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

import { useMemo, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import type { HolidayRecord } from '../lib/types';
import { diffDaysYmd, formatDateDMY, getZonedTodayYmd } from '../lib/utils';

interface HolidaysViewProps {
  holidays: HolidayRecord[];
  timezone?: string;
}

type FilterMode = 'upcoming' | 'all';

export function HolidaysView({ holidays, timezone = 'Asia/Kolkata' }: HolidaysViewProps) {
  const [filterMode, setFilterMode] = useState<FilterMode>('upcoming');
  const [selectedYear, setSelectedYear] = useState<string>('all');

  const todayYmd = getZonedTodayYmd(timezone);

  const activeHolidays = useMemo(
    () => holidays.filter((h) => h.active).sort((a, b) => a.date.localeCompare(b.date)),
    [holidays]
  );

  const years = useMemo(() => {
    const set = new Set<string>();
    for (const h of activeHolidays) {
      if (h.date && h.date.length >= 4) set.add(h.date.slice(0, 4));
    }
    return Array.from(set).sort();
  }, [activeHolidays]);

  const nextHoliday = useMemo(
    () => activeHolidays.find((h) => h.date >= todayYmd) || null,
    [activeHolidays, todayYmd]
  );

  const nextDaysAway = nextHoliday ? diffDaysYmd(todayYmd, nextHoliday.date) : null;

  const visibleHolidays = useMemo(() => {
    return activeHolidays.filter((h) => {
      if (filterMode === 'upcoming' && h.date < todayYmd) return false;
      if (selectedYear !== 'all' && !h.date.startsWith(selectedYear)) return false;
      return true;
    });
  }, [activeHolidays, filterMode, selectedYear, todayYmd]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-[#202124] tracking-tight">
            Company Holiday List
          </h2>
          <p className="text-sm text-[#5F6368] mt-1">
            Official holiday schedule for Shreeji Imaging and Diagnostics Centre Pvt. Ltd.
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
              All Holidays
            </button>
          </div>

          {years.length > 1 && (
            <select
              value={selectedYear}
              onChange={(e) => setSelectedYear(e.target.value)}
              className="min-h-[38px] px-3 py-1.5 text-xs bg-white border border-gray-200 rounded-lg text-[#202124]"
            >
              <option value="all">All Years</option>
              {years.map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Next Upcoming Holiday Highlight */}
      {nextHoliday && (
        <div className="bg-white border border-gray-200 border-l-4 border-l-[#D71920] rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="w-10 h-10 rounded-lg bg-[#FDF2F2] text-[#D71920] flex items-center justify-center shrink-0">
              <CalendarDays className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="text-xs font-medium text-[#5F6368]">
                {nextDaysAway === 0 ? 'Holiday Today' : 'Next Upcoming Holiday'}
              </div>
              <div className="text-base font-bold text-[#202124] mt-0.5 break-words">
                {nextHoliday.description}
              </div>
              <div className="text-xs text-[#5F6368] mt-1 font-mono tabular-nums">
                {formatDateDMY(nextHoliday.date)} · {nextHoliday.day}
              </div>
            </div>
          </div>

          <div className="text-left sm:text-right shrink-0">
            <div className="text-lg font-bold font-mono tabular-nums text-[#D71920]">
              {nextDaysAway === 0 ? 'Today' : nextDaysAway === 1 ? 'Tomorrow' : `In ${nextDaysAway} days`}
            </div>
            <div className="text-[11px] text-[#5F6368]">Plan orders accordingly</div>
          </div>
        </div>
      )}

      {/* Holiday Table */}
      <div className="bg-white border border-gray-200 rounded-xl overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead>
            <tr className="bg-[#F7F8FA] border-b border-gray-200 text-xs text-[#5F6368]">
              <th className="py-3 px-4 font-medium whitespace-nowrap">Date</th>
              <th className="py-3 px-4 font-medium whitespace-nowrap">Day</th>
              <th className="py-3 px-4 font-medium">Description</th>
              <th className="py-3 px-4 font-medium text-right whitespace-nowrap">Schedule</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {visibleHolidays.map((h) => {
              const days = diffDaysYmd(todayYmd, h.date);
              const whenText =
                days === 0
                  ? 'Today'
                  : days === 1
                    ? 'Tomorrow'
                    : days > 1
                      ? `In ${days} days`
                      : 'Completed';
              return (
                <tr key={h.id} className={days < 0 ? 'opacity-65' : undefined}>
                  <td className="py-3.5 px-4 font-mono text-xs font-semibold text-[#202124] whitespace-nowrap">
                    {formatDateDMY(h.date)}
                  </td>
                  <td className="py-3.5 px-4 text-xs text-[#202124] whitespace-nowrap">
                    {h.day}
                  </td>
                  <td className="py-3.5 px-4 text-sm text-[#202124] break-words">
                    {h.description}
                  </td>
                  <td
                    className={`py-3.5 px-4 text-xs font-mono tabular-nums text-right whitespace-nowrap ${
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
            {visibleHolidays.length === 0 && (
              <tr>
                <td colSpan={4} className="py-12 text-center text-sm text-[#5F6368]">
                  {activeHolidays.length === 0
                    ? 'No company holidays have been published yet.'
                    : 'No upcoming holidays match this filter. Switch to All Holidays to view past dates.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

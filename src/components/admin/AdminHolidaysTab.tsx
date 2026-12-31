import { useMemo, useState } from 'react';
import { doc, setDoc, updateDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';
import { Plus, Trash2, X, Save, CalendarDays, AlertCircle, CheckCircle2 } from 'lucide-react';
import { db } from '../../lib/firebase';
import type { HolidayRecord, UserProfile } from '../../lib/types';
import { logAdminAction } from '../../lib/services';
import { formatDateDMY, generateSafeId, getWeekdayName, getZonedTodayYmd } from '../../lib/utils';

interface AdminHolidaysTabProps {
  admin: UserProfile;
  holidays: HolidayRecord[];
  timezone?: string;
  onRefresh: () => Promise<void>;
}

export function AdminHolidaysTab({ admin, holidays, timezone = 'Asia/Kolkata', onRefresh }: AdminHolidaysTabProps) {
  const [draft, setDraft] = useState<Partial<HolidayRecord> | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [filterYear, setFilterYear] = useState<string>('all');

  const todayYmd = getZonedTodayYmd(timezone);

  const years = useMemo(() => {
    const set = new Set<string>();
    for (const h of holidays) {
      if (h.date && h.date.length >= 4) set.add(h.date.slice(0, 4));
    }
    return Array.from(set).sort();
  }, [holidays]);

  const sortedHolidays = useMemo(() => {
    return [...holidays]
      .filter((h) => filterYear === 'all' || h.date.startsWith(filterYear))
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [holidays, filterYear]);

  function openAddModal() {
    setMsg(null);
    setDraft({
      date: todayYmd,
      day: getWeekdayName(todayYmd),
      description: '',
      active: true,
    });
  }

  function handleDateChange(newDate: string) {
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            date: newDate,
            day: getWeekdayName(newDate) || prev.day || '',
          }
        : prev
    );
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;
    const dateVal = (draft.date || '').trim();
    const dayVal = (draft.day || getWeekdayName(dateVal)).trim().slice(0, 30);
    const descVal = (draft.description || '').trim().slice(0, 300);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateVal)) {
      setMsg({ ok: false, text: 'Please select a valid holiday date.' });
      return;
    }
    if (descVal.length < 2) {
      setMsg({ ok: false, text: 'Please enter a description (at least 2 characters).' });
      return;
    }

    setSaving(true);
    setMsg(null);
    try {
      const id = draft.id || generateSafeId('HOL');
      const payload = {
        date: dateVal,
        day: dayVal || getWeekdayName(dateVal),
        description: descVal,
        active: draft.active ?? true,
        updatedAt: serverTimestamp(),
      };

      if (draft.id) {
        await updateDoc(doc(db, 'holidays', id), payload);
      } else {
        await setDoc(doc(db, 'holidays', id), { ...payload, createdAt: serverTimestamp() });
      }

      await logAdminAction({
        actorUid: admin.uid,
        actorName: admin.fullName,
        action: draft.id ? 'holiday.updated' : 'holiday.created',
        targetType: 'holiday',
        targetId: id,
        summary: `${draft.id ? 'Updated' : 'Added'} holiday ${formatDateDMY(dateVal)} (${payload.day}) — ${descVal}.`,
      });

      setDraft(null);
      await onRefresh();
      setMsg({
        ok: true,
        text: `Holiday ${draft.id ? 'updated' : 'added'} for ${formatDateDMY(dateVal)} (${payload.day}).`,
      });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to save holiday.' });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(h: HolidayRecord) {
    setDeletingId(h.id);
    setMsg(null);
    try {
      await deleteDoc(doc(db, 'holidays', h.id));
      await logAdminAction({
        actorUid: admin.uid,
        actorName: admin.fullName,
        action: 'holiday.deleted',
        targetType: 'holiday',
        targetId: h.id,
        summary: `Deleted holiday ${formatDateDMY(h.date)} — ${h.description}.`,
      });
      await onRefresh();
      setMsg({ ok: true, text: `Deleted holiday ${formatDateDMY(h.date)}.` });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to delete holiday.' });
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-[#202124] inline-flex items-center gap-2">
            <CalendarDays className="w-4 h-4 text-[#D71920]" />
            Company Holiday List ({sortedHolidays.length})
          </h3>
          <p className="text-xs text-[#5F6368] mt-0.5">
            Active holidays appear to all approved clients under Holidays and as a notice on Place Order.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {years.length > 1 && (
            <select
              value={filterYear}
              onChange={(e) => setFilterYear(e.target.value)}
              className="min-h-[38px] px-3 py-1.5 text-xs bg-white border border-gray-300 rounded-lg text-[#202124]"
            >
              <option value="all">All Years</option>
              {years.map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={openAddModal}
            className="min-h-[38px] px-4 py-2 rounded-lg bg-[#D71920] hover:bg-[#B9141A] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Add Holiday
          </button>
        </div>
      </div>

      {msg && (
        <div
          className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
            msg.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {msg.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{msg.text}</span>
        </div>
      )}

      <div className="bg-white border border-gray-200 rounded-xl overflow-x-auto">
        <table className="w-full text-xs text-left">
          <thead>
            <tr className="bg-[#F7F8FA] border-b border-gray-200 text-[#5F6368]">
              <th className="py-3 px-4 font-medium whitespace-nowrap">Date</th>
              <th className="py-3 px-4 font-medium whitespace-nowrap">Day</th>
              <th className="py-3 px-4 font-medium">Description</th>
              <th className="py-3 px-4 font-medium whitespace-nowrap">Status</th>
              <th className="py-3 px-4 font-medium text-right whitespace-nowrap">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {sortedHolidays.map((h) => {
              const statusLabel = !h.active
                ? 'Hidden'
                : h.date === todayYmd
                  ? 'Today'
                  : h.date > todayYmd
                    ? 'Upcoming'
                    : 'Past';
              const statusClass = !h.active
                ? 'text-gray-500'
                : h.date === todayYmd
                  ? 'text-[#D71920] font-semibold'
                  : h.date > todayYmd
                    ? 'text-emerald-700 font-medium'
                    : 'text-[#5F6368]';
              return (
                <tr key={h.id} className={!h.active ? 'bg-gray-50/60' : undefined}>
                  <td className="py-3 px-4 font-mono font-semibold text-[#202124] whitespace-nowrap">
                    {formatDateDMY(h.date)}
                  </td>
                  <td className="py-3 px-4 text-[#202124] whitespace-nowrap">{h.day}</td>
                  <td className="py-3 px-4 text-[#202124] max-w-md break-words">{h.description}</td>
                  <td className={`py-3 px-4 whitespace-nowrap ${statusClass}`}>{statusLabel}</td>
                  <td className="py-3 px-4 text-right space-x-3 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => {
                        setMsg(null);
                        setDraft(h);
                      }}
                      className="text-[#202124] font-medium hover:underline cursor-pointer"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      disabled={deletingId === h.id}
                      onClick={() => void handleDelete(h)}
                      className="text-red-700 hover:underline cursor-pointer disabled:opacity-50"
                      title="Delete holiday"
                    >
                      <Trash2 className="w-3.5 h-3.5 inline" />
                    </button>
                  </td>
                </tr>
              );
            })}
            {sortedHolidays.length === 0 && (
              <tr>
                <td colSpan={5} className="py-10 text-center text-[#5F6368]">
                  No holidays listed yet. Click <strong>Add Holiday</strong> to publish your company holiday schedule.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {draft && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={handleSave} className="w-full max-w-md bg-white rounded-xl border border-gray-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="font-bold text-[#202124]">{draft.id ? 'Edit Holiday' : 'Add Holiday'}</h4>
              <button
                type="button"
                onClick={() => setDraft(null)}
                className="p-1 text-[#5F6368] hover:text-[#202124] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#5F6368] mb-1">Holiday Date *</label>
                <input
                  type="date"
                  required
                  value={draft.date || ''}
                  onChange={(e) => handleDateChange(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#5F6368] mb-1">Day *</label>
                <input
                  type="text"
                  required
                  maxLength={30}
                  value={draft.day || ''}
                  onChange={(e) => setDraft({ ...draft, day: e.target.value })}
                  placeholder="e.g. Friday"
                  className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-[#5F6368]">Description *</label>
                <span className="text-[11px] font-mono text-[#5F6368]">{(draft.description || '').length}/300</span>
              </div>
              <textarea
                required
                rows={3}
                maxLength={300}
                value={draft.description || ''}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                placeholder="e.g. Republic Day — Cyclotron & dispatch closed"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
              />
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-[#202124] cursor-pointer">
              <input
                type="checkbox"
                checked={draft.active ?? true}
                onChange={(e) => setDraft({ ...draft, active: e.target.checked })}
                className="accent-[#D71920]"
              />
              Visible to clients
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDraft(null)}
                className="px-4 py-2 text-xs font-medium border border-gray-300 rounded-lg bg-white hover:bg-gray-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2 text-xs font-semibold bg-[#D71920] hover:bg-[#B9141A] text-white rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : 'Save Holiday'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

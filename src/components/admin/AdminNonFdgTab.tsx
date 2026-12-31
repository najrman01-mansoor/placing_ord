import { useMemo, useState } from 'react';
import { doc, setDoc, updateDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';
import { Plus, Trash2, X, Save, FlaskConical, AlertCircle, CheckCircle2, ChevronDown, ChevronRight } from 'lucide-react';
import { db } from '../../lib/firebase';
import type { NonFdgProductionRecord, ProductRecord, UserProfile } from '../../lib/types';
import { logAdminAction } from '../../lib/services';
import { formatDateDMY, generateSafeId, getWeekdayName, getZonedTodayYmd } from '../../lib/utils';

interface AdminNonFdgTabProps {
  admin: UserProfile;
  entries: NonFdgProductionRecord[];
  products: ProductRecord[];
  timezone?: string;
  onRefresh: () => Promise<void>;
}

export function AdminNonFdgTab({
  admin,
  entries,
  products,
  timezone = 'Asia/Kolkata',
  onRefresh,
}: AdminNonFdgTabProps) {
  const [draft, setDraft] = useState<Partial<NonFdgProductionRecord> | null>(null);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const todayYmd = getZonedTodayYmd(timezone);

  const productSuggestions = useMemo(() => {
    const set = new Set<string>();
    for (const e of entries) {
      if (e.productName.trim()) set.add(e.productName.trim());
    }
    for (const p of products) {
      const name = p.name.trim();
      if (name && !/^f-?18\s*fdg$/i.test(name) && !/^fdg$/i.test(name)) {
        set.add(name);
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [entries, products]);

  const groupedProducts = useMemo(() => {
    const map = new Map<string, { label: string; items: NonFdgProductionRecord[] }>();
    for (const e of entries) {
      const label = e.productName.trim();
      const key = label.toLowerCase();
      if (!map.has(key)) {
        map.set(key, { label, items: [] });
      }
      map.get(key)!.items.push(e);
    }
    return Array.from(map.values())
      .map((g) => ({
        ...g,
        items: g.items.sort((a, b) => a.date.localeCompare(b.date)),
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [entries]);

  function openAddModal(presetProduct = '') {
    setMsg(null);
    setDraft({
      productName: presetProduct,
      date: todayYmd,
      day: getWeekdayName(todayYmd),
      notes: '',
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

  function toggleGroup(label: string) {
    setCollapsed((prev) => ({ ...prev, [label]: !prev[label] }));
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!draft) return;

    const prodVal = (draft.productName || '').trim().replace(/\s+/g, ' ').slice(0, 100);
    const dateVal = (draft.date || '').trim();
    const dayVal = (draft.day || getWeekdayName(dateVal)).trim().slice(0, 30);
    const notesVal = (draft.notes || '').trim().slice(0, 200);

    if (prodVal.length < 2) {
      setMsg({ ok: false, text: 'Please enter a valid product name (at least 2 characters).' });
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateVal)) {
      setMsg({ ok: false, text: 'Please select a valid production date.' });
      return;
    }

    setSaving(true);
    setMsg(null);
    try {
      const id = draft.id || generateSafeId('NFP');
      const payload = {
        productName: prodVal,
        date: dateVal,
        day: dayVal || getWeekdayName(dateVal),
        notes: notesVal,
        active: draft.active ?? true,
        updatedAt: serverTimestamp(),
      };

      if (draft.id) {
        await updateDoc(doc(db, 'nonFdgProduction', id), payload);
      } else {
        await setDoc(doc(db, 'nonFdgProduction', id), { ...payload, createdAt: serverTimestamp() });
      }

      await logAdminAction({
        actorUid: admin.uid,
        actorName: admin.fullName,
        action: draft.id ? 'non_fdg.updated' : 'non_fdg.created',
        targetType: 'nonFdgProduction',
        targetId: id,
        summary: `${draft.id ? 'Updated' : 'Added'} ${prodVal} production date ${formatDateDMY(dateVal)} (${payload.day}).`,
      });

      setDraft(null);
      await onRefresh();
      setMsg({
        ok: true,
        text: `${prodVal} production date ${draft.id ? 'updated' : 'added'}: ${formatDateDMY(dateVal)} (${payload.day}).`,
      });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to save production date.' });
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(item: NonFdgProductionRecord) {
    setDeletingId(item.id);
    setMsg(null);
    try {
      await deleteDoc(doc(db, 'nonFdgProduction', item.id));
      await logAdminAction({
        actorUid: admin.uid,
        actorName: admin.fullName,
        action: 'non_fdg.deleted',
        targetType: 'nonFdgProduction',
        targetId: item.id,
        summary: `Deleted ${item.productName} production date ${formatDateDMY(item.date)}.`,
      });
      await onRefresh();
      setMsg({ ok: true, text: `Deleted ${item.productName} date ${formatDateDMY(item.date)}.` });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to delete production date.' });
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-[#202124] inline-flex items-center gap-2">
            <FlaskConical className="w-4 h-4 text-[#D71920]" />
            Non-FDG Production Date ({groupedProducts.length} product{groupedProducts.length === 1 ? '' : 's'})
          </h3>
          <p className="text-xs text-[#5F6368] mt-0.5">
            Add non-FDG products (like PSMA, DOPA, DOTANOC) and their production dates to display to all approved clients.
          </p>
        </div>

        <button
          type="button"
          onClick={() => openAddModal('')}
          className="min-h-[38px] px-4 py-2 rounded-lg bg-[#D71920] hover:bg-[#B9141A] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
        >
          <Plus className="w-4 h-4" /> Add Product / Date
        </button>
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

      {groupedProducts.length === 0 ? (
        <div className="bg-white border border-gray-200 rounded-xl p-10 text-center text-xs text-[#5F6368]">
          No Non-FDG production dates scheduled yet. Click <strong>Add Product / Date</strong> to add PSMA, DOPA, DOTANOC, or other products.
        </div>
      ) : (
        <div className="space-y-4">
          {groupedProducts.map((group) => {
            const isCollapsed = Boolean(collapsed[group.label]);
            const upcomingCount = group.items.filter((i) => i.active && i.date >= todayYmd).length;
            return (
              <div key={group.label} className="bg-white border border-gray-200 rounded-xl overflow-hidden">
                <div className="px-4 py-3 bg-[#F7F8FA] border-b border-gray-200 flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => toggleGroup(group.label)}
                    className="flex items-center gap-2 text-left cursor-pointer"
                  >
                    {isCollapsed ? (
                      <ChevronRight className="w-4 h-4 text-[#5F6368]" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-[#5F6368]" />
                    )}
                    <span className="text-sm font-bold text-[#202124]">{group.label}</span>
                    <span className="text-[11px] font-mono text-[#5F6368]">
                      ({group.items.length} date{group.items.length === 1 ? '' : 's'} · {upcomingCount} upcoming)
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => openAddModal(group.label)}
                    className="px-2.5 py-1 text-[11px] font-semibold border border-gray-300 bg-white hover:bg-gray-50 text-[#202124] rounded-lg inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5 text-[#D71920]" /> Add Date
                  </button>
                </div>

                {!isCollapsed && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead>
                        <tr className="border-b border-gray-100 text-[#5F6368]">
                          <th className="py-2.5 px-4 font-medium whitespace-nowrap">Production Date</th>
                          <th className="py-2.5 px-4 font-medium whitespace-nowrap">Day</th>
                          <th className="py-2.5 px-4 font-medium">Note</th>
                          <th className="py-2.5 px-4 font-medium whitespace-nowrap">Status</th>
                          <th className="py-2.5 px-4 font-medium text-right whitespace-nowrap">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {group.items.map((item) => {
                          const statusLabel = !item.active
                            ? 'Hidden'
                            : item.date === todayYmd
                              ? 'Today'
                              : item.date > todayYmd
                                ? 'Upcoming'
                                : 'Past';
                          const statusClass = !item.active
                            ? 'text-gray-500'
                            : item.date === todayYmd
                              ? 'text-[#D71920] font-semibold'
                              : item.date > todayYmd
                                ? 'text-emerald-700 font-medium'
                                : 'text-[#5F6368]';
                          return (
                            <tr key={item.id} className={!item.active ? 'bg-gray-50/60' : undefined}>
                              <td className="py-2.5 px-4 font-mono font-semibold text-[#202124] whitespace-nowrap">
                                {formatDateDMY(item.date)}
                              </td>
                              <td className="py-2.5 px-4 text-[#202124] whitespace-nowrap">{item.day}</td>
                              <td className="py-2.5 px-4 text-[#5F6368] max-w-sm break-words">
                                {item.notes || '—'}
                              </td>
                              <td className={`py-2.5 px-4 whitespace-nowrap ${statusClass}`}>{statusLabel}</td>
                              <td className="py-2.5 px-4 text-right space-x-3 whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setMsg(null);
                                    setDraft(item);
                                  }}
                                  className="text-[#202124] font-medium hover:underline cursor-pointer"
                                >
                                  Edit
                                </button>
                                <button
                                  type="button"
                                  disabled={deletingId === item.id}
                                  onClick={() => void handleDelete(item)}
                                  className="text-red-700 hover:underline cursor-pointer disabled:opacity-50"
                                  title="Delete production date"
                                >
                                  <Trash2 className="w-3.5 h-3.5 inline" />
                                </button>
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

      {draft && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={handleSave} className="w-full max-w-md bg-white rounded-xl border border-gray-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="font-bold text-[#202124]">
                {draft.id ? 'Edit Production Date' : 'Add Non-FDG Production Date'}
              </h4>
              <button
                type="button"
                onClick={() => setDraft(null)}
                className="p-1 text-[#5F6368] hover:text-[#202124] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Product Name *</label>
              <input
                type="text"
                required
                list="non-fdg-product-suggestions"
                maxLength={100}
                value={draft.productName || ''}
                onChange={(e) => setDraft({ ...draft, productName: e.target.value })}
                placeholder="e.g. PSMA, DOPA, DOTANOC"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
              />
              <datalist id="non-fdg-product-suggestions">
                {productSuggestions.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#5F6368] mb-1">Production Date *</label>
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
                  placeholder="e.g. Tuesday"
                  className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-[#5F6368]">Note (optional)</label>
                <span className="text-[11px] font-mono text-[#5F6368]">{(draft.notes || '').length}/200</span>
              </div>
              <input
                type="text"
                maxLength={200}
                value={draft.notes || ''}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
                placeholder="e.g. Morning batch — confirm before 5 PM"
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
                {saving ? 'Saving...' : 'Save Date'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

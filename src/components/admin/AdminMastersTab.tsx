import { useState } from 'react';
import { doc, setDoc, updateDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';
import { Plus, Trash2, X, Save, RefreshCcw, CheckCircle2, AlertCircle } from 'lucide-react';
import { db } from '../../lib/firebase';
import {
  TRANSPORT_MODE_OPTIONS,
  type HospitalRecord,
  type ProductRecord,
  type SystemSettingsRecord,
  type UnitRecord,
  type UserProfile,
} from '../../lib/types';
import { logAdminAction, pushHospitalsToGoogleSheet } from '../../lib/services';
import { generateSafeId } from '../../lib/utils';

interface AdminMastersTabProps {
  mode: 'hospitals' | 'products';
  admin: UserProfile;
  hospitals: HospitalRecord[];
  products: ProductRecord[];
  units: UnitRecord[];
  settings?: SystemSettingsRecord;
  onRefresh: () => Promise<void>;
}

export function AdminMastersTab({ mode, admin, hospitals, products, units, settings, onRefresh }: AdminMastersTabProps) {
  const [hospDraft, setHospDraft] = useState<Partial<HospitalRecord> | null>(null);
  const [prodDraft, setProdDraft] = useState<Partial<ProductRecord> | null>(null);
  const [unitDraft, setUnitDraft] = useState<Partial<UnitRecord> | null>(null);
  const [saving, setSaving] = useState(false);
  const [syncingSheet, setSyncingSheet] = useState(false);
  const [syncMsg, setSyncMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const transportSuggestions = Array.from(
    new Set([
      ...TRANSPORT_MODE_OPTIONS,
      ...hospitals.map((h) => (h.modeOfTransport || '').trim()).filter(Boolean),
    ])
  );

  async function saveHospital(e: React.FormEvent) {
    e.preventDefault();
    if (!hospDraft?.name?.trim()) return;
    setSaving(true);
    try {
      const id = hospDraft.id || generateSafeId('HSP');
      const payload = {
        name: hospDraft.name.trim().slice(0, 160),
        code: (hospDraft.code || '').trim().slice(0, 32),
        address: (hospDraft.address || '').trim().slice(0, 300),
        city: (hospDraft.city || '').trim().slice(0, 80),
        state: (hospDraft.state || '').trim().slice(0, 80),
        modeOfTransport: (hospDraft.modeOfTransport || '').trim().slice(0, 80),
        contactPerson: (hospDraft.contactPerson || '').trim().slice(0, 120),
        contactPhone: (hospDraft.contactPhone || '').trim().slice(0, 20),
        active: hospDraft.active ?? true,
        updatedAt: serverTimestamp(),
      };
      if (hospDraft.id) await updateDoc(doc(db, 'hospitals', id), payload);
      else await setDoc(doc(db, 'hospitals', id), { ...payload, createdAt: serverTimestamp() });
      await logAdminAction({
        actorUid: admin.uid,
        actorName: admin.fullName,
        action: hospDraft.id ? 'hospital.updated' : 'hospital.created',
        targetType: 'hospital',
        targetId: id,
        summary: `${hospDraft.id ? 'Updated' : 'Added'} hospital ${payload.name}${payload.modeOfTransport ? ` (${payload.modeOfTransport})` : ''}.`,
      });
      setHospDraft(null);
      await onRefresh();

      // Push saved hospital (including Mode of Transport) to Google Sheet in the background
      if (settings && (settings.googleSheetsWebhookUrl || '').trim()) {
        setSyncMsg(null);
        void pushHospitalsToGoogleSheet({
          hospitals: [
            {
              name: payload.name,
              code: payload.code,
              address: payload.address,
              city: payload.city,
              state: payload.state,
              modeOfTransport: payload.modeOfTransport,
              contactPerson: payload.contactPerson,
              contactPhone: payload.contactPhone,
              active: payload.active,
            },
          ],
          settings,
        }).then((res) => {
          if (res.status === 'Synced') {
            setSyncMsg({ ok: true, text: `Saved and synced "${payload.name}" to Google Sheet.` });
          } else if (res.status === 'Failed') {
            setSyncMsg({ ok: false, text: `Saved locally, but Google Sheet sync failed: ${res.message}` });
          }
        });
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleSyncAllHospitalsToSheet() {
    if (!settings) return;
    setSyncingSheet(true);
    setSyncMsg(null);
    try {
      const res = await pushHospitalsToGoogleSheet({ hospitals, settings });
      setSyncMsg({ ok: res.status === 'Synced', text: res.message });
    } finally {
      setSyncingSheet(false);
    }
  }

  async function deleteHospital(h: HospitalRecord) {
    await deleteDoc(doc(db, 'hospitals', h.id));
    await logAdminAction({
      actorUid: admin.uid,
      actorName: admin.fullName,
      action: 'hospital.deleted',
      targetType: 'hospital',
      targetId: h.id,
      summary: `Deleted hospital ${h.name}.`,
    });
    await onRefresh();
  }

  async function saveProduct(e: React.FormEvent) {
    e.preventDefault();
    if (!prodDraft?.name?.trim() || !prodDraft?.code?.trim()) return;
    setSaving(true);
    try {
      const id = prodDraft.id || prodDraft.code.toLowerCase().replace(/[^a-z0-9]/g, '-') || generateSafeId('PRD');
      const payload = {
        name: prodDraft.name.trim().slice(0, 100),
        code: prodDraft.code.trim().toUpperCase().slice(0, 32),
        description: (prodDraft.description || '').trim().slice(0, 400),
        active: prodDraft.active ?? true,
        displayOrder: Number(prodDraft.displayOrder || products.length + 1),
        updatedAt: serverTimestamp(),
      };
      if (prodDraft.id) await updateDoc(doc(db, 'products', id), payload);
      else await setDoc(doc(db, 'products', id), { ...payload, createdAt: serverTimestamp() });
      await logAdminAction({
        actorUid: admin.uid,
        actorName: admin.fullName,
        action: prodDraft.id ? 'product.updated' : 'product.created',
        targetType: 'product',
        targetId: id,
        summary: `${prodDraft.id ? 'Updated' : 'Added'} product ${payload.name} (${payload.code}).`,
      });
      setProdDraft(null);
      await onRefresh();
    } finally {
      setSaving(false);
    }
  }

  async function deleteProduct(p: ProductRecord) {
    await deleteDoc(doc(db, 'products', p.id));
    await logAdminAction({
      actorUid: admin.uid,
      actorName: admin.fullName,
      action: 'product.deleted',
      targetType: 'product',
      targetId: p.id,
      summary: `Deleted product ${p.name}.`,
    });
    await onRefresh();
  }

  async function saveUnit(e: React.FormEvent) {
    e.preventDefault();
    if (!unitDraft?.name?.trim() || !unitDraft?.code?.trim()) return;
    setSaving(true);
    try {
      const id = unitDraft.id || unitDraft.code.toLowerCase().replace(/[^a-z0-9]/g, '-') || generateSafeId('UNT');
      const payload = {
        name: unitDraft.name.trim().slice(0, 40),
        code: unitDraft.code.trim().toUpperCase().slice(0, 20),
        active: unitDraft.active ?? true,
        displayOrder: Number(unitDraft.displayOrder || units.length + 1),
        updatedAt: serverTimestamp(),
      };
      if (unitDraft.id) await updateDoc(doc(db, 'units', id), payload);
      else await setDoc(doc(db, 'units', id), { ...payload, createdAt: serverTimestamp() });
      await logAdminAction({
        actorUid: admin.uid,
        actorName: admin.fullName,
        action: unitDraft.id ? 'unit.updated' : 'unit.created',
        targetType: 'unit',
        targetId: id,
        summary: `${unitDraft.id ? 'Updated' : 'Added'} unit ${payload.name}.`,
      });
      setUnitDraft(null);
      await onRefresh();
    } finally {
      setSaving(false);
    }
  }

  if (mode === 'hospitals') {
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[#202124]">Authorized Hospitals ({hospitals.length})</h3>
          <div className="flex flex-wrap items-center gap-2">
            {settings && (
              <button
                type="button"
                disabled={syncingSheet || hospitals.length === 0}
                onClick={() => void handleSyncAllHospitalsToSheet()}
                className="min-h-[38px] px-3.5 py-2 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 disabled:opacity-50 text-[#202124] text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCcw className={`w-3.5 h-3.5 ${syncingSheet ? 'animate-spin' : ''}`} />
                {syncingSheet ? 'Syncing Sheet...' : 'Sync to Google Sheet'}
              </button>
            )}
            <button
              onClick={() => setHospDraft({ active: true })}
              className="min-h-[38px] px-4 py-2 rounded-lg bg-[#D71920] hover:bg-[#B9141A] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Add Hospital
            </button>
          </div>
        </div>

        {syncMsg && (
          <div
            className={`p-3 rounded-lg border text-xs flex items-center gap-2 ${
              syncMsg.ok
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            {syncMsg.ok ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 text-amber-600" />
            )}
            <span>{syncMsg.text}</span>
          </div>
        )}

        <div className="bg-white border border-gray-200 rounded-xl overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="bg-[#F7F8FA] border-b border-gray-200 text-[#5F6368]">
                <th className="py-3 px-4 font-medium">Hospital Name</th>
                <th className="py-3 px-4 font-medium">Code</th>
                <th className="py-3 px-4 font-medium">City / State</th>
                <th className="py-3 px-4 font-medium">Mode of Transport</th>
                <th className="py-3 px-4 font-medium">Contact</th>
                <th className="py-3 px-4 font-medium">Status</th>
                <th className="py-3 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {hospitals.map((h) => (
                <tr key={h.id}>
                  <td className="py-3 px-4 font-semibold text-[#202124]">{h.name}</td>
                  <td className="py-3 px-4 font-mono text-[#5F6368]">{h.code || '—'}</td>
                  <td className="py-3 px-4 text-[#5F6368]">{[h.city, h.state].filter(Boolean).join(', ') || '—'}</td>
                  <td className="py-3 px-4 text-[#202124]">{h.modeOfTransport || '—'}</td>
                  <td className="py-3 px-4 text-[#5F6368]">{h.contactPerson || h.contactPhone || '—'}</td>
                  <td className="py-3 px-4">
                    <span className={`font-medium ${h.active ? 'text-emerald-700' : 'text-gray-500'}`}>
                      {h.active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right space-x-2">
                    <button onClick={() => setHospDraft(h)} className="text-[#202124] hover:underline cursor-pointer">Edit</button>
                    <button onClick={() => void deleteHospital(h)} className="text-red-700 hover:underline cursor-pointer">
                      <Trash2 className="w-3.5 h-3.5 inline" />
                    </button>
                  </td>
                </tr>
              ))}
              {hospitals.length === 0 && (
                <tr><td colSpan={7} className="py-8 text-center text-[#5F6368]">No hospitals added yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>

        {hospDraft && (
          <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
            <form onSubmit={saveHospital} className="w-full max-w-lg bg-white rounded-xl border border-gray-200 p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h4 className="font-bold text-[#202124]">{hospDraft.id ? 'Edit Hospital' : 'Add Hospital'}</h4>
                <button type="button" onClick={() => setHospDraft(null)} className="p-1 cursor-pointer"><X className="w-4 h-4" /></button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">Hospital Name *</label>
                  <input required value={hospDraft.name || ''} onChange={(e) => setHospDraft({ ...hospDraft, name: e.target.value })} className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">Code</label>
                  <input value={hospDraft.code || ''} onChange={(e) => setHospDraft({ ...hospDraft, code: e.target.value })} className="w-full px-3 py-2 text-sm font-mono border border-gray-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">Contact Phone</label>
                  <input value={hospDraft.contactPhone || ''} onChange={(e) => setHospDraft({ ...hospDraft, contactPhone: e.target.value })} className="w-full px-3 py-2 text-sm font-mono border border-gray-300 rounded-lg" />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">Address</label>
                  <input value={hospDraft.address || ''} onChange={(e) => setHospDraft({ ...hospDraft, address: e.target.value })} className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">City</label>
                  <input value={hospDraft.city || ''} onChange={(e) => setHospDraft({ ...hospDraft, city: e.target.value })} className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">State</label>
                  <input value={hospDraft.state || ''} onChange={(e) => setHospDraft({ ...hospDraft, state: e.target.value })} className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg" />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-[#5F6368] mb-1">Mode of Transport</label>
                  <input
                    list="transport-mode-options"
                    value={hospDraft.modeOfTransport || ''}
                    onChange={(e) => setHospDraft({ ...hospDraft, modeOfTransport: e.target.value })}
                    placeholder="Select or type (e.g. By Air, By Road, By Train)"
                    className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg"
                  />
                  <datalist id="transport-mode-options">
                    {transportSuggestions.map((opt) => (
                      <option key={opt} value={opt} />
                    ))}
                  </datalist>
                </div>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-[#202124]">
                <input type="checkbox" checked={hospDraft.active ?? true} onChange={(e) => setHospDraft({ ...hospDraft, active: e.target.checked })} className="accent-[#D71920]" />
                Active hospital
              </label>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setHospDraft(null)} className="px-4 py-2 text-xs border border-gray-300 rounded-lg cursor-pointer">Cancel</button>
                <button type="submit" disabled={saving} className="px-5 py-2 text-xs font-semibold bg-[#D71920] text-white rounded-lg inline-flex items-center gap-1.5 cursor-pointer">
                  <Save className="w-3.5 h-3.5" /> Save
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Products */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[#202124]">Product Master ({products.length})</h3>
          <button
            onClick={() => setProdDraft({ active: true, displayOrder: products.length + 1 })}
            className="min-h-[38px] px-4 py-2 rounded-lg bg-[#D71920] hover:bg-[#B9141A] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Add Product
          </button>
        </div>

        <div className="bg-white border border-gray-200 rounded-xl overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="bg-[#F7F8FA] border-b border-gray-200 text-[#5F6368]">
                <th className="py-3 px-4 font-medium">Seq</th>
                <th className="py-3 px-4 font-medium">Product Name</th>
                <th className="py-3 px-4 font-medium">Code</th>
                <th className="py-3 px-4 font-medium">Status</th>
                <th className="py-3 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {[...products].sort((a, b) => a.displayOrder - b.displayOrder).map((p) => (
                <tr key={p.id}>
                  <td className="py-3 px-4 font-mono text-[#5F6368]">{p.displayOrder}</td>
                  <td className="py-3 px-4 font-semibold text-[#202124]">{p.name}</td>
                  <td className="py-3 px-4 font-mono text-[#5F6368]">{p.code}</td>
                  <td className="py-3 px-4">
                    <span className={`font-medium ${p.active ? 'text-emerald-700' : 'text-gray-500'}`}>
                      {p.active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right space-x-2">
                    <button onClick={() => setProdDraft(p)} className="text-[#202124] hover:underline cursor-pointer">Edit</button>
                    <button onClick={() => void deleteProduct(p)} className="text-red-700 hover:underline cursor-pointer">
                      <Trash2 className="w-3.5 h-3.5 inline" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Units */}
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-[#202124]">Unit Master ({units.length})</h3>
          <button
            onClick={() => setUnitDraft({ active: true, displayOrder: units.length + 1 })}
            className="min-h-[38px] px-4 py-2 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-[#202124] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Add Unit
          </button>
        </div>

        <div className="bg-white border border-gray-200 rounded-xl overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="bg-[#F7F8FA] border-b border-gray-200 text-[#5F6368]">
                <th className="py-3 px-4 font-medium">Unit Name</th>
                <th className="py-3 px-4 font-medium">Code</th>
                <th className="py-3 px-4 font-medium">Status</th>
                <th className="py-3 px-4 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {units.map((u) => (
                <tr key={u.id}>
                  <td className="py-3 px-4 font-semibold text-[#202124]">{u.name}</td>
                  <td className="py-3 px-4 font-mono text-[#5F6368]">{u.code}</td>
                  <td className="py-3 px-4">
                    <span className={`font-medium ${u.active ? 'text-emerald-700' : 'text-gray-500'}`}>
                      {u.active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right">
                    <button onClick={() => setUnitDraft(u)} className="text-[#202124] hover:underline cursor-pointer">Edit</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {prodDraft && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={saveProduct} className="w-full max-w-md bg-white rounded-xl border border-gray-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="font-bold text-[#202124]">{prodDraft.id ? 'Edit Product' : 'Add Product'}</h4>
              <button type="button" onClick={() => setProdDraft(null)} className="p-1 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <div className="space-y-3">
              <input required placeholder="Product Name (e.g. F-18 FDG)" value={prodDraft.name || ''} onChange={(e) => setProdDraft({ ...prodDraft, name: e.target.value })} className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg" />
              <div className="grid grid-cols-2 gap-3">
                <input required placeholder="Code (e.g. FDG)" value={prodDraft.code || ''} onChange={(e) => setProdDraft({ ...prodDraft, code: e.target.value })} className="w-full px-3 py-2 text-sm font-mono border border-gray-300 rounded-lg" />
                <input type="number" placeholder="Sequence" value={prodDraft.displayOrder ?? 1} onChange={(e) => setProdDraft({ ...prodDraft, displayOrder: Number(e.target.value) })} className="w-full px-3 py-2 text-sm font-mono border border-gray-300 rounded-lg" />
              </div>
              <textarea rows={2} placeholder="Description (optional)" value={prodDraft.description || ''} onChange={(e) => setProdDraft({ ...prodDraft, description: e.target.value })} className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg" />
              <label className="inline-flex items-center gap-2 text-xs text-[#202124]">
                <input type="checkbox" checked={prodDraft.active ?? true} onChange={(e) => setProdDraft({ ...prodDraft, active: e.target.checked })} className="accent-[#D71920]" />
                Active in order dropdown
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setProdDraft(null)} className="px-4 py-2 text-xs border border-gray-300 rounded-lg cursor-pointer">Cancel</button>
              <button type="submit" disabled={saving} className="px-5 py-2 text-xs font-semibold bg-[#D71920] text-white rounded-lg cursor-pointer">Save</button>
            </div>
          </form>
        </div>
      )}

      {unitDraft && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={saveUnit} className="w-full max-w-sm bg-white rounded-xl border border-gray-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="font-bold text-[#202124]">{unitDraft.id ? 'Edit Unit' : 'Add Unit'}</h4>
              <button type="button" onClick={() => setUnitDraft(null)} className="p-1 cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <input required placeholder="Unit Name (e.g. Dose)" value={unitDraft.name || ''} onChange={(e) => setUnitDraft({ ...unitDraft, name: e.target.value })} className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg" />
            <input required placeholder="Code (e.g. DOSE)" value={unitDraft.code || ''} onChange={(e) => setUnitDraft({ ...unitDraft, code: e.target.value })} className="w-full px-3 py-2 text-sm font-mono border border-gray-300 rounded-lg" />
            <label className="inline-flex items-center gap-2 text-xs text-[#202124]">
              <input type="checkbox" checked={unitDraft.active ?? true} onChange={(e) => setUnitDraft({ ...unitDraft, active: e.target.checked })} className="accent-[#D71920]" />
              Active unit
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setUnitDraft(null)} className="px-4 py-2 text-xs border border-gray-300 rounded-lg cursor-pointer">Cancel</button>
              <button type="submit" disabled={saving} className="px-5 py-2 text-xs font-semibold bg-[#D71920] text-white rounded-lg cursor-pointer">Save</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

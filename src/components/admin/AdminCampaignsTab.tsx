import { useRef, useState } from 'react';
import { doc, setDoc, updateDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';
import {
  Megaphone,
  FileText,
  Plus,
  Trash2,
  X,
  Save,
  Upload,
  Download,
  ExternalLink,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import { db } from '../../lib/firebase';
import type {
  CampaignCategory,
  CampaignRecord,
  CampaignTone,
  ClientDocumentRecord,
  UserProfile,
} from '../../lib/types';
import { logAdminAction } from '../../lib/services';
import {
  deleteClientDocumentWithChunks,
  downloadClientDocument,
  formatFileSize,
  isSafeHttpUrl,
  uploadClientDocumentFile,
} from '../../lib/documentStorage';
import { formatDateDMY, generateSafeId } from '../../lib/utils';

interface AdminCampaignsTabProps {
  admin: UserProfile;
  campaigns: CampaignRecord[];
  documents: ClientDocumentRecord[];
  onRefresh: () => Promise<void>;
}

const CATEGORIES: CampaignCategory[] = ['Launch', 'Special Production', 'Announcement', 'Service Update'];
const TONES: Array<{ value: CampaignTone; label: string; dot: string }> = [
  { value: 'red', label: 'Brand Red (Highlight)', dot: 'bg-[#D71920]' },
  { value: 'amber', label: 'Amber (Important Notice)', dot: 'bg-amber-500' },
  { value: 'blue', label: 'Blue (Information)', dot: 'bg-blue-600' },
  { value: 'green', label: 'Green (New / Available)', dot: 'bg-emerald-600' },
];

export function AdminCampaignsTab({ admin, campaigns, documents, onRefresh }: AdminCampaignsTabProps) {
  const [campDraft, setCampDraft] = useState<Partial<CampaignRecord> | null>(null);
  const [docDraft, setDocDraft] = useState<{
    id?: string;
    title: string;
    description: string;
    storageType: 'upload' | 'link';
    externalUrl: string;
    active: boolean;
  } | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function saveCampaign(e: React.FormEvent) {
    e.preventDefault();
    if (!campDraft) return;
    const title = (campDraft.title || '').trim().slice(0, 120);
    const message = (campDraft.message || '').trim().slice(0, 600);
    const linkUrl = (campDraft.linkUrl || '').trim().slice(0, 500);
    const linkLabel = (campDraft.linkLabel || '').trim().slice(0, 40);

    if (title.length < 2 || message.length < 2) {
      setMsg({ ok: false, text: 'Enter both a title and message for the campaign.' });
      return;
    }
    if (linkUrl && !isSafeHttpUrl(linkUrl)) {
      setMsg({ ok: false, text: 'Campaign link must start with https:// or http://.' });
      return;
    }

    setSaving(true);
    setMsg(null);
    try {
      const id = campDraft.id || generateSafeId('CMP');
      const payload = {
        title,
        message,
        category: campDraft.category || 'Announcement',
        tone: campDraft.tone || 'red',
        linkLabel,
        linkUrl,
        documentId: (campDraft.documentId || '').trim().slice(0, 128),
        startDate: (campDraft.startDate || '').trim(),
        endDate: (campDraft.endDate || '').trim(),
        active: campDraft.active ?? true,
        updatedAt: serverTimestamp(),
      };

      if (campDraft.id) {
        await updateDoc(doc(db, 'campaigns', id), payload);
      } else {
        await setDoc(doc(db, 'campaigns', id), { ...payload, createdAt: serverTimestamp() });
      }

      await logAdminAction({
        actorUid: admin.uid,
        actorName: admin.fullName,
        action: campDraft.id ? 'campaign.updated' : 'campaign.created',
        targetType: 'campaign',
        targetId: id,
        summary: `${campDraft.id ? 'Updated' : 'Published'} campaign: ${title}.`,
      });

      setCampDraft(null);
      await onRefresh();
      setMsg({ ok: true, text: `Campaign "${title}" saved and ${payload.active ? 'live for clients' : 'hidden'}.` });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to save campaign.' });
    } finally {
      setSaving(false);
    }
  }

  async function deleteCampaign(c: CampaignRecord) {
    setBusyId(c.id);
    setMsg(null);
    try {
      await deleteDoc(doc(db, 'campaigns', c.id));
      await logAdminAction({
        actorUid: admin.uid,
        actorName: admin.fullName,
        action: 'campaign.deleted',
        targetType: 'campaign',
        targetId: c.id,
        summary: `Deleted campaign: ${c.title}.`,
      });
      await onRefresh();
      setMsg({ ok: true, text: `Deleted campaign "${c.title}".` });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to delete campaign.' });
    } finally {
      setBusyId(null);
    }
  }

  async function saveDocument(e: React.FormEvent) {
    e.preventDefault();
    if (!docDraft) return;
    const title = docDraft.title.trim().slice(0, 120);
    const description = docDraft.description.trim().slice(0, 240);

    if (title.length < 2) {
      setMsg({ ok: false, text: 'Enter a document title (e.g. Client Portal User Manual).' });
      return;
    }

    setSaving(true);
    setMsg(null);
    try {
      if (docDraft.id) {
        // Editing metadata only (or external URL)
        const patch: Record<string, unknown> = {
          title,
          description,
          active: docDraft.active,
          updatedAt: serverTimestamp(),
        };
        if (docDraft.storageType === 'link') {
          const url = docDraft.externalUrl.trim();
          if (!isSafeHttpUrl(url)) {
            throw new Error('Document URL must start with https:// or http://.');
          }
          patch.externalUrl = url.slice(0, 500);
        }
        await updateDoc(doc(db, 'clientDocuments', docDraft.id), patch);
        await logAdminAction({
          actorUid: admin.uid,
          actorName: admin.fullName,
          action: 'document.updated',
          targetType: 'clientDocument',
          targetId: docDraft.id,
          summary: `Updated client document: ${title}.`,
        });
        setMsg({ ok: true, text: `Updated document "${title}".` });
      } else if (docDraft.storageType === 'upload') {
        if (!selectedFile) {
          throw new Error('Please choose a file to upload (PDF, Word, Excel, image, etc., up to 5 MB).');
        }
        const id = generateSafeId('DOC');
        const info = await uploadClientDocumentFile({
          id,
          title,
          description,
          file: selectedFile,
          active: docDraft.active,
        });
        await logAdminAction({
          actorUid: admin.uid,
          actorName: admin.fullName,
          action: 'document.uploaded',
          targetType: 'clientDocument',
          targetId: id,
          summary: `Uploaded document "${title}" (${info.fileName}, ${formatFileSize(info.fileSize)}).`,
        });
        setMsg({ ok: true, text: `Uploaded "${title}" (${info.fileName}) — clients can now download it from the top bar.` });
      } else {
        const url = docDraft.externalUrl.trim();
        if (!isSafeHttpUrl(url)) {
          throw new Error('Enter a valid document link starting with https:// or http://.');
        }
        const id = generateSafeId('DOC');
        await setDoc(doc(db, 'clientDocuments', id), {
          title,
          description,
          storageType: 'link',
          fileName: '',
          mimeType: '',
          fileSize: 0,
          chunkCount: 0,
          externalUrl: url.slice(0, 500),
          active: docDraft.active,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await logAdminAction({
          actorUid: admin.uid,
          actorName: admin.fullName,
          action: 'document.created',
          targetType: 'clientDocument',
          targetId: id,
          summary: `Added document link: ${title}.`,
        });
        setMsg({ ok: true, text: `Published document link "${title}" for clients.` });
      }

      setDocDraft(null);
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      await onRefresh();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to save document.' });
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteDoc(d: ClientDocumentRecord) {
    setBusyId(d.id);
    setMsg(null);
    try {
      await deleteClientDocumentWithChunks(d.id);
      await logAdminAction({
        actorUid: admin.uid,
        actorName: admin.fullName,
        action: 'document.deleted',
        targetType: 'clientDocument',
        targetId: d.id,
        summary: `Deleted client document: ${d.title}.`,
      });
      await onRefresh();
      setMsg({ ok: true, text: `Deleted document "${d.title}".` });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to delete document.' });
    } finally {
      setBusyId(null);
    }
  }

  async function handleTestDownload(d: ClientDocumentRecord) {
    setBusyId(`dl-${d.id}`);
    setMsg(null);
    try {
      await downloadClientDocument(d);
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Download failed.' });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-8">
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

      {/* Section 1: Client Campaigns & Banners */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#202124] inline-flex items-center gap-2">
              <Megaphone className="w-4 h-4 text-[#D71920]" />
              Client Campaigns &amp; Announcements ({campaigns.length})
            </h3>
            <p className="text-xs text-[#5F6368] mt-0.5">
              Active campaigns appear right at the top of every client screen—great for new product launches, special production runs, and service updates.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setMsg(null);
              setCampDraft({ category: 'Launch', tone: 'red', active: true });
            }}
            className="min-h-[38px] px-4 py-2 rounded-lg bg-[#D71920] hover:bg-[#B9141A] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" /> New Campaign
          </button>
        </div>

        <div className="bg-white border border-gray-200 rounded-xl overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="bg-[#F7F8FA] border-b border-gray-200 text-[#5F6368]">
                <th className="py-3 px-4 font-medium">Campaign</th>
                <th className="py-3 px-4 font-medium whitespace-nowrap">Category</th>
                <th className="py-3 px-4 font-medium whitespace-nowrap">Schedule</th>
                <th className="py-3 px-4 font-medium whitespace-nowrap">Status</th>
                <th className="py-3 px-4 font-medium text-right whitespace-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {campaigns.map((c) => {
                const attachedDoc = c.documentId ? documents.find((d) => d.id === c.documentId) : null;
                return (
                  <tr key={c.id} className={!c.active ? 'bg-gray-50/60' : undefined}>
                    <td className="py-3 px-4 max-w-md">
                      <div className="font-semibold text-[#202124]">{c.title}</div>
                      <div className="text-[#5F6368] mt-0.5 line-clamp-2">{c.message}</div>
                      {attachedDoc && (
                        <div className="text-[11px] text-[#D71920] mt-1 font-medium">
                          Attached: {attachedDoc.title}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4 text-[#202124] whitespace-nowrap">{c.category}</td>
                    <td className="py-3 px-4 font-mono text-[#5F6368] whitespace-nowrap">
                      {c.startDate || c.endDate
                        ? `${c.startDate ? formatDateDMY(c.startDate) : 'Now'} → ${c.endDate ? formatDateDMY(c.endDate) : 'Open'}`
                        : 'Always on'}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span className={c.active ? 'text-emerald-700 font-semibold' : 'text-gray-500'}>
                        {c.active ? 'Active' : 'Hidden'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right space-x-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => {
                          setMsg(null);
                          setCampDraft(c);
                        }}
                        className="text-[#202124] font-medium hover:underline cursor-pointer"
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        disabled={busyId === c.id}
                        onClick={() => void deleteCampaign(c)}
                        className="text-red-700 hover:underline cursor-pointer disabled:opacity-50"
                      >
                        <Trash2 className="w-3.5 h-3.5 inline" />
                      </button>
                    </td>
                  </tr>
                );
              })}
              {campaigns.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-[#5F6368]">
                    No campaigns created yet. Click <strong>New Campaign</strong> to show an announcement on top of the client portal.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Section 2: Client Documents & User Manuals */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-[#202124] inline-flex items-center gap-2">
              <FileText className="w-4 h-4 text-[#D71920]" />
              Client Documents &amp; User Manuals ({documents.length})
            </h3>
            <p className="text-xs text-[#5F6368] mt-0.5">
              Upload a user manual or guide (PDF, Word, Excel, image up to 5 MB) or paste an external link. Clients can download active files directly from the top screen.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setMsg(null);
              setSelectedFile(null);
              setDocDraft({
                title: '',
                description: '',
                storageType: 'upload',
                externalUrl: '',
                active: true,
              });
            }}
            className="min-h-[38px] px-4 py-2 rounded-lg border border-[#202124] bg-[#202124] hover:bg-black text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Upload className="w-4 h-4" /> Upload Document
          </button>
        </div>

        <div className="bg-white border border-gray-200 rounded-xl overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="bg-[#F7F8FA] border-b border-gray-200 text-[#5F6368]">
                <th className="py-3 px-4 font-medium">Document Title</th>
                <th className="py-3 px-4 font-medium whitespace-nowrap">Type / File</th>
                <th className="py-3 px-4 font-medium whitespace-nowrap">Size</th>
                <th className="py-3 px-4 font-medium whitespace-nowrap">Status</th>
                <th className="py-3 px-4 font-medium text-right whitespace-nowrap">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {documents.map((d) => (
                <tr key={d.id} className={!d.active ? 'bg-gray-50/60' : undefined}>
                  <td className="py-3 px-4 max-w-sm">
                    <div className="font-semibold text-[#202124]">{d.title}</div>
                    {d.description && <div className="text-[#5F6368] mt-0.5">{d.description}</div>}
                  </td>
                  <td className="py-3 px-4 text-[#5F6368] font-mono whitespace-nowrap">
                    {d.storageType === 'upload' ? (d.fileName || 'Uploaded file') : 'External Link'}
                  </td>
                  <td className="py-3 px-4 font-mono text-[#5F6368] whitespace-nowrap">
                    {d.storageType === 'upload' ? formatFileSize(d.fileSize) || '—' : '—'}
                  </td>
                  <td className="py-3 px-4 whitespace-nowrap">
                    <span className={d.active ? 'text-emerald-700 font-semibold' : 'text-gray-500'}>
                      {d.active ? 'Visible' : 'Hidden'}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right space-x-3 whitespace-nowrap">
                    <button
                      type="button"
                      disabled={busyId === `dl-${d.id}`}
                      onClick={() => void handleTestDownload(d)}
                      className="text-[#D71920] font-medium hover:underline inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      {d.storageType === 'link' ? <ExternalLink className="w-3 h-3" /> : <Download className="w-3 h-3" />}
                      {d.storageType === 'link' ? 'Open' : 'Download'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMsg(null);
                        setSelectedFile(null);
                        setDocDraft({
                          id: d.id,
                          title: d.title,
                          description: d.description || '',
                          storageType: d.storageType,
                          externalUrl: d.externalUrl || '',
                          active: d.active,
                        });
                      }}
                      className="text-[#202124] font-medium hover:underline cursor-pointer"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      disabled={busyId === d.id}
                      onClick={() => void handleDeleteDoc(d)}
                      className="text-red-700 hover:underline cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5 inline" />
                    </button>
                  </td>
                </tr>
              ))}
              {documents.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-[#5F6368]">
                    No documents uploaded yet. Upload your user manual so clients can download it directly from the top screen.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Campaign Modal */}
      {campDraft && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={saveCampaign} className="w-full max-w-lg bg-white rounded-xl border border-gray-200 p-6 space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h4 className="font-bold text-[#202124]">{campDraft.id ? 'Edit Campaign' : 'New Client Campaign'}</h4>
              <button type="button" onClick={() => setCampDraft(null)} className="p-1 text-[#5F6368] hover:text-[#202124] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Headline / Title *</label>
              <input
                required
                maxLength={120}
                value={campDraft.title || ''}
                onChange={(e) => setCampDraft({ ...campDraft, title: e.target.value })}
                placeholder="e.g. Launching Ga-68 PSMA Special Production"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-[#5F6368]">Message *</label>
                <span className="text-[11px] font-mono text-[#5F6368]">{(campDraft.message || '').length}/600</span>
              </div>
              <textarea
                required
                rows={3}
                maxLength={600}
                value={campDraft.message || ''}
                onChange={(e) => setCampDraft({ ...campDraft, message: e.target.value })}
                placeholder="Share details about the special production, new product/service launch, or announcement..."
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#5F6368] mb-1">Category</label>
                <select
                  value={campDraft.category || 'Announcement'}
                  onChange={(e) => setCampDraft({ ...campDraft, category: e.target.value as CampaignCategory })}
                  className="w-full px-3 py-2 text-sm bg-white border border-gray-300 rounded-lg"
                >
                  {CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>{cat}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#5F6368] mb-1">Banner Color</label>
                <select
                  value={campDraft.tone || 'red'}
                  onChange={(e) => setCampDraft({ ...campDraft, tone: e.target.value as CampaignTone })}
                  className="w-full px-3 py-2 text-sm bg-white border border-gray-300 rounded-lg"
                >
                  {TONES.map((t) => (
                    <option key={t.value} value={t.value}>{t.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#5F6368] mb-1">Show From (optional)</label>
                <input
                  type="date"
                  value={campDraft.startDate || ''}
                  onChange={(e) => setCampDraft({ ...campDraft, startDate: e.target.value })}
                  className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#5F6368] mb-1">Show Until (optional)</label>
                <input
                  type="date"
                  value={campDraft.endDate || ''}
                  onChange={(e) => setCampDraft({ ...campDraft, endDate: e.target.value })}
                  className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
                />
              </div>
            </div>

            {documents.length > 0 && (
              <div>
                <label className="block text-xs font-medium text-[#5F6368] mb-1">Attach Document Button (optional)</label>
                <select
                  value={campDraft.documentId || ''}
                  onChange={(e) => setCampDraft({ ...campDraft, documentId: e.target.value })}
                  className="w-full px-3 py-2 text-sm bg-white border border-gray-300 rounded-lg"
                >
                  <option value="">None</option>
                  {documents.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.title} {d.fileName ? `(${d.fileName})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-[#5F6368] mb-1">Action Link Label (optional)</label>
                <input
                  maxLength={40}
                  value={campDraft.linkLabel || ''}
                  onChange={(e) => setCampDraft({ ...campDraft, linkLabel: e.target.value })}
                  placeholder="e.g. Learn More"
                  className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#5F6368] mb-1">Action Link URL (optional)</label>
                <input
                  type="url"
                  maxLength={500}
                  value={campDraft.linkUrl || ''}
                  onChange={(e) => setCampDraft({ ...campDraft, linkUrl: e.target.value })}
                  placeholder="https://..."
                  className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-[#202124] cursor-pointer">
              <input
                type="checkbox"
                checked={campDraft.active ?? true}
                onChange={(e) => setCampDraft({ ...campDraft, active: e.target.checked })}
                className="accent-[#D71920]"
              />
              Show this campaign on top of client screen
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setCampDraft(null)} className="px-4 py-2 text-xs font-medium border border-gray-300 rounded-lg bg-white hover:bg-gray-50 cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="px-5 py-2 text-xs font-semibold bg-[#D71920] hover:bg-[#B9141A] text-white rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
                <Save className="w-3.5 h-3.5" /> {saving ? 'Saving...' : 'Save Campaign'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Document Upload / Link Modal */}
      {docDraft && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <form onSubmit={saveDocument} className="w-full max-w-md bg-white rounded-xl border border-gray-200 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="font-bold text-[#202124]">{docDraft.id ? 'Edit Document' : 'Upload Client Document'}</h4>
              <button type="button" onClick={() => setDocDraft(null)} className="p-1 text-[#5F6368] hover:text-[#202124] cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            {!docDraft.id && (
              <div className="inline-flex items-center gap-1 p-1 bg-[#F7F8FA] border border-gray-200 rounded-lg w-full">
                <button
                  type="button"
                  onClick={() => setDocDraft({ ...docDraft, storageType: 'upload' })}
                  className={`flex-1 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                    docDraft.storageType === 'upload' ? 'bg-white text-[#202124] shadow-sm' : 'text-[#5F6368]'
                  }`}
                >
                  Upload File (≤ 5 MB)
                </button>
                <button
                  type="button"
                  onClick={() => setDocDraft({ ...docDraft, storageType: 'link' })}
                  className={`flex-1 py-1.5 text-xs font-semibold rounded-md cursor-pointer ${
                    docDraft.storageType === 'link' ? 'bg-white text-[#202124] shadow-sm' : 'text-[#5F6368]'
                  }`}
                >
                  External Link
                </button>
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Document Title *</label>
              <input
                required
                maxLength={120}
                value={docDraft.title}
                onChange={(e) => setDocDraft({ ...docDraft, title: e.target.value })}
                placeholder="e.g. Ordering User Manual"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#D71920]/20 focus:border-[#D71920]"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-[#5F6368] mb-1">Short Description (optional)</label>
              <input
                maxLength={240}
                value={docDraft.description}
                onChange={(e) => setDocDraft({ ...docDraft, description: e.target.value })}
                placeholder="e.g. Step-by-step guide to place, edit, or cancel orders"
                className="w-full px-3 py-2 text-sm border border-gray-300 rounded-lg"
              />
            </div>

            {!docDraft.id && docDraft.storageType === 'upload' && (
              <div>
                <label className="block text-xs font-medium text-[#5F6368] mb-1">Choose File *</label>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.png,.jpg,.jpeg"
                  onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                  className="w-full text-xs text-[#5F6368] file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border file:border-gray-300 file:text-xs file:font-semibold file:bg-[#F7F8FA] file:text-[#202124] hover:file:bg-gray-100"
                />
                {selectedFile && (
                  <p className="text-[11px] font-mono text-[#5F6368] mt-1">
                    Selected: {selectedFile.name} ({formatFileSize(selectedFile.size)})
                  </p>
                )}
              </div>
            )}

            {docDraft.storageType === 'link' && (
              <div>
                <label className="block text-xs font-medium text-[#5F6368] mb-1">Document URL (Google Drive / PDF link) *</label>
                <input
                  type="url"
                  required
                  maxLength={500}
                  value={docDraft.externalUrl}
                  onChange={(e) => setDocDraft({ ...docDraft, externalUrl: e.target.value })}
                  placeholder="https://drive.google.com/..."
                  className="w-full px-3 py-2 text-xs font-mono border border-gray-300 rounded-lg"
                />
              </div>
            )}

            <label className="inline-flex items-center gap-2 text-xs text-[#202124] cursor-pointer">
              <input
                type="checkbox"
                checked={docDraft.active}
                onChange={(e) => setDocDraft({ ...docDraft, active: e.target.checked })}
                className="accent-[#D71920]"
              />
              Show download button to clients at top of screen
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setDocDraft(null)} className="px-4 py-2 text-xs font-medium border border-gray-300 rounded-lg bg-white hover:bg-gray-50 cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={saving} className="px-5 py-2 text-xs font-semibold bg-[#D71920] hover:bg-[#B9141A] text-white rounded-lg inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
                <Save className="w-3.5 h-3.5" /> {saving ? 'Uploading...' : docDraft.id ? 'Save' : 'Publish Document'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

import { useMemo, useState } from 'react';
import { Megaphone, Download, ExternalLink, FileText, X, Loader2 } from 'lucide-react';
import type { CampaignRecord, CampaignTone, ClientDocumentRecord } from '../lib/types';
import { downloadClientDocument, formatFileSize, isSafeHttpUrl } from '../lib/documentStorage';
import { getZonedTodayYmd } from '../lib/utils';

interface CampaignTopBarProps {
  campaigns: CampaignRecord[];
  documents: ClientDocumentRecord[];
  timezone?: string;
}

const TONE_STYLES: Record<CampaignTone, { wrap: string; label: string; icon: string; btn: string }> = {
  red: {
    wrap: 'bg-[#FDF2F2] border-red-200 border-l-[#D71920] text-[#202124]',
    label: 'text-[#D71920]',
    icon: 'text-[#D71920]',
    btn: 'bg-[#D71920] hover:bg-[#B9141A] text-white',
  },
  amber: {
    wrap: 'bg-amber-50 border-amber-200 border-l-amber-500 text-amber-950',
    label: 'text-amber-800',
    icon: 'text-amber-600',
    btn: 'bg-amber-600 hover:bg-amber-700 text-white',
  },
  blue: {
    wrap: 'bg-blue-50 border-blue-200 border-l-blue-600 text-blue-950',
    label: 'text-blue-700',
    icon: 'text-blue-600',
    btn: 'bg-blue-600 hover:bg-blue-700 text-white',
  },
  green: {
    wrap: 'bg-emerald-50 border-emerald-200 border-l-emerald-600 text-emerald-950',
    label: 'text-emerald-800',
    icon: 'text-emerald-700',
    btn: 'bg-emerald-700 hover:bg-emerald-800 text-white',
  },
};

export function CampaignTopBar({ campaigns, documents, timezone = 'Asia/Kolkata' }: CampaignTopBarProps) {
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(() => new Set());
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [dlError, setDlError] = useState('');
  const [showAllCampaigns, setShowAllCampaigns] = useState(false);

  const todayYmd = getZonedTodayYmd(timezone);

  const liveCampaigns = useMemo(() => {
    return campaigns.filter((c) => {
      if (!c.active) return false;
      if (dismissedIds.has(c.id)) return false;
      if (c.startDate && todayYmd < c.startDate) return false;
      if (c.endDate && todayYmd > c.endDate) return false;
      return true;
    });
  }, [campaigns, dismissedIds, todayYmd]);

  const activeDocs = useMemo(() => documents.filter((d) => d.active), [documents]);

  if (liveCampaigns.length === 0 && activeDocs.length === 0) {
    return null;
  }

  const visibleCampaigns = showAllCampaigns ? liveCampaigns : liveCampaigns.slice(0, 1);
  const extraCount = Math.max(0, liveCampaigns.length - visibleCampaigns.length);

  async function handleDownload(d: ClientDocumentRecord) {
    setDownloadingId(d.id);
    setDlError('');
    try {
      await downloadClientDocument(d);
    } catch (err) {
      setDlError(err instanceof Error ? err.message : 'Could not download document.');
    } finally {
      setDownloadingId(null);
    }
  }

  return (
    <div className="space-y-2.5 mb-5">
      {visibleCampaigns.map((c) => {
        const tone = TONE_STYLES[c.tone || 'red'];
        const attachedDoc = c.documentId ? activeDocs.find((d) => d.id === c.documentId) : null;
        return (
          <div
            key={c.id}
            className={`rounded-xl border border-l-4 px-4 py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${tone.wrap}`}
          >
            <div className="flex items-start gap-3 min-w-0">
              <Megaphone className={`w-4 h-4 shrink-0 mt-0.5 ${tone.icon}`} />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className={`text-[11px] font-bold uppercase tracking-wider ${tone.label}`}>
                    {c.category}
                  </span>
                  <span className="text-sm font-bold text-[#202124] break-words">{c.title}</span>
                </div>
                <p className="text-xs text-[#202124]/85 mt-0.5 break-words">{c.message}</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0 sm:pl-2">
              {attachedDoc && (
                <button
                  type="button"
                  disabled={downloadingId === attachedDoc.id}
                  onClick={() => void handleDownload(attachedDoc)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60 whitespace-nowrap ${tone.btn}`}
                >
                  {downloadingId === attachedDoc.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : attachedDoc.storageType === 'link' ? (
                    <ExternalLink className="w-3.5 h-3.5" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  {attachedDoc.title}
                </button>
              )}
              {c.linkUrl && isSafeHttpUrl(c.linkUrl) && (
                <a
                  href={c.linkUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-[#202124] text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                >
                  {c.linkLabel || 'View Details'}
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
              <button
                type="button"
                aria-label="Dismiss announcement"
                onClick={() =>
                  setDismissedIds((prev) => {
                    const next = new Set(prev);
                    next.add(c.id);
                    return next;
                  })
                }
                className="p-1 text-[#5F6368] hover:text-[#202124] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        );
      })}

      {extraCount > 0 && (
        <button
          type="button"
          onClick={() => setShowAllCampaigns(true)}
          className="text-xs font-semibold text-[#D71920] hover:underline cursor-pointer"
        >
          Show {extraCount} more announcement{extraCount === 1 ? '' : 's'}
        </button>
      )}

      {/* Top Downloads / User Manuals Strip */}
      {activeDocs.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="text-xs font-semibold text-[#202124] inline-flex items-center gap-1.5 shrink-0">
            <FileText className="w-3.5 h-3.5 text-[#D71920]" />
            Guides &amp; Manuals:
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {activeDocs.map((d) => (
              <button
                key={d.id}
                type="button"
                disabled={downloadingId === d.id}
                onClick={() => void handleDownload(d)}
                title={d.description || d.fileName || d.title}
                className="px-2.5 py-1 rounded-lg border border-gray-200 bg-[#F7F8FA] hover:bg-gray-100 text-xs font-medium text-[#202124] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {downloadingId === d.id ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D71920]" />
                ) : d.storageType === 'link' ? (
                  <ExternalLink className="w-3.5 h-3.5 text-[#D71920]" />
                ) : (
                  <Download className="w-3.5 h-3.5 text-[#D71920]" />
                )}
                <span>{d.title}</span>
                {d.storageType === 'upload' && d.fileSize ? (
                  <span className="text-[10px] font-mono text-[#5F6368]">{formatFileSize(d.fileSize)}</span>
                ) : null}
              </button>
            ))}
          </div>
          {dlError && <span className="text-xs text-red-700">{dlError}</span>}
        </div>
      )}
    </div>
  );
}

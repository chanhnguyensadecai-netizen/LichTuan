import React, { useState, useEffect } from 'react';
import { Paperclip, Download, Eye, Loader2, X, FileText } from 'lucide-react';
import { ScheduleAttachment } from '../types';
import {
  downloadScheduleAttachment,
  fetchAttachmentBlob,
  formatFileSize,
} from '../lib/attachments';

interface ScheduleAttachmentsProps {
  scheduleId: string;
  attachments?: ScheduleAttachment[];
  compact?: boolean;
}

export default function ScheduleAttachments({
  scheduleId,
  attachments,
  compact = false,
}: ScheduleAttachmentsProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [preview, setPreview] = useState<{
    attachment: ScheduleAttachment;
    url: string;
    isImage: boolean;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (preview?.url) {
        URL.revokeObjectURL(preview.url);
      }
    };
  }, [preview]);

  if (!attachments || attachments.length === 0) {
    return null;
  }

  const isPreviewable = (att: ScheduleAttachment) =>
    att.mimeType === 'application/pdf' || att.mimeType.startsWith('image/');

  const handleOpen = async (att: ScheduleAttachment) => {
    if (busyId) return;
    setErrorMsg('');
    setBusyId(att.id);
    try {
      if (isPreviewable(att)) {
        const blob = await fetchAttachmentBlob(scheduleId, att);
        const url = URL.createObjectURL(blob);
        setPreview({
          attachment: att,
          url,
          isImage: att.mimeType.startsWith('image/'),
        });
      } else {
        await downloadScheduleAttachment(scheduleId, att);
      }
    } catch (err: any) {
      console.error('Attachment open error:', err);
      setErrorMsg(err?.message || 'Không thể mở tệp đính kèm.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDownload = async (e: React.MouseEvent, att: ScheduleAttachment) => {
    e.stopPropagation();
    if (busyId) return;
    setErrorMsg('');
    setBusyId(att.id);
    try {
      await downloadScheduleAttachment(scheduleId, att);
    } catch (err: any) {
      console.error('Attachment download error:', err);
      setErrorMsg(err?.message || 'Không thể tải tệp đính kèm.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <div className={`flex flex-wrap gap-1.5 print:hidden ${compact ? 'mt-1.5' : 'mt-2'}`}>
        {attachments.map((att) => {
          const isBusy = busyId === att.id;
          return (
            <div
              key={att.id}
              className="inline-flex items-center gap-1 bg-slate-100 hover:bg-red-50 border border-slate-200 hover:border-red-200 rounded-md px-2 py-0.5 text-[11px] text-slate-700 transition-colors max-w-full"
            >
              <button
                type="button"
                onClick={() => handleOpen(att)}
                disabled={isBusy}
                title={isPreviewable(att) ? `Xem hoặc tải ${att.name}` : `Tải xuống ${att.name}`}
                className="inline-flex items-center gap-1 min-w-0 text-left cursor-pointer hover:text-[#da251d] font-medium disabled:opacity-60"
              >
                {isBusy ? (
                  <Loader2 className="w-3 h-3 animate-spin text-[#da251d] shrink-0" />
                ) : (
                  <Paperclip className="w-3 h-3 text-[#da251d] shrink-0" />
                )}
                <span className="truncate max-w-[180px]">{att.name}</span>
                <span className="text-[10px] text-slate-400 shrink-0">
                  ({formatFileSize(att.size)})
                </span>
              </button>
              <button
                type="button"
                onClick={(e) => handleDownload(e, att)}
                disabled={isBusy}
                title="Tải tệp xuống"
                className="p-0.5 text-slate-400 hover:text-[#da251d] cursor-pointer shrink-0"
              >
                {isPreviewable(att) ? (
                  <Download className="w-3 h-3" />
                ) : (
                  <Eye className="w-3 h-3 hidden" />
                )}
              </button>
            </div>
          );
        })}
      </div>

      {errorMsg && (
        <p className="mt-1 text-[10px] text-red-600 font-medium print:hidden">{errorMsg}</p>
      )}

      {preview && (
        <div
          className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4 print:hidden"
          onClick={() => setPreview(null)}
        >
          <div
            className="bg-white rounded-2xl shadow-2xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50">
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="w-4 h-4 text-[#da251d] shrink-0" />
                <span className="text-sm font-bold text-slate-800 truncate">
                  {preview.attachment.name}
                </span>
                <span className="text-xs text-slate-500 shrink-0">
                  ({formatFileSize(preview.attachment.size)})
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <a
                  href={preview.url}
                  download={preview.attachment.name}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#da251d] hover:bg-red-800 text-white rounded-lg text-xs font-bold transition-colors"
                >
                  <Download className="w-3.5 h-3.5" /> Tải xuống
                </a>
                <button
                  type="button"
                  onClick={() => setPreview(null)}
                  className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-200 rounded-lg cursor-pointer"
                  title="Đóng"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 bg-slate-100 overflow-auto flex items-center justify-center min-h-[60vh]">
              {preview.isImage ? (
                <img
                  src={preview.url}
                  alt={preview.attachment.name}
                  className="max-w-full max-h-[78vh] object-contain"
                />
              ) : (
                <iframe
                  src={preview.url}
                  title={preview.attachment.name}
                  className="w-full h-[78vh] border-0 bg-white"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

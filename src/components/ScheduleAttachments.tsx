import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Paperclip,
  Download,
  Loader2,
  X,
  FileText,
  FileSpreadsheet,
  ZoomIn,
  ZoomOut,
  RotateCcw,
} from 'lucide-react';
import { ScheduleAttachment } from '../types';
import {
  fetchAttachmentBlob,
  formatFileSize,
} from '../lib/attachments';

interface ScheduleAttachmentsProps {
  scheduleId: string;
  attachments?: ScheduleAttachment[];
  compact?: boolean;
}

type ViewerContent =
  | { kind: 'pdf'; bytes: Uint8Array }
  | { kind: 'image'; url: string }
  | { kind: 'docx'; nodes: React.ReactNode[] }
  | { kind: 'excel'; sheets: Array<{ name: string; rows: string[][] }> }
  | { kind: 'text'; text: string }
  | { kind: 'unsupported'; reason: string };

interface ViewerState {
  attachment: ScheduleAttachment;
  content: ViewerContent;
  downloadUrl: string;
}

function getFileExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx + 1).toLowerCase() : '';
}

function PdfCanvasViewer({
  bytes,
  zoom,
  onNumPages,
}: {
  bytes: Uint8Array;
  zoom: number;
  onNumPages: (count: number) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [rendering, setRendering] = useState(true);
  const [pdfError, setPdfError] = useState('');
  const [containerWidth, setContainerWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1024
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateWidth = () => {
      const nextWidth = el.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 1024);
      setContainerWidth(nextWidth);
    };
    updateWidth();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateWidth);
      observer.observe(el);
      return () => observer.disconnect();
    }

    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let loadingTask: any = null;
    const renderTasks: any[] = [];

    const renderPdf = async () => {
      setRendering(true);
      setPdfError('');
      try {
        const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const workerMod = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
        pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;

        const dataCopy = new Uint8Array(bytes);
        loadingTask = pdfjsLib.getDocument({ data: dataCopy });
        const pdf = await loadingTask.promise;
        if (cancelled) return;

        onNumPages(pdf.numPages);
        const host = containerRef.current;
        if (!host) return;
        host.innerHTML = '';

        const availWidth = Math.max(240, Math.min(containerWidth - 16, 1080));
        const dpr = Math.min(window.devicePixelRatio || 1, 2);

        for (let pageNum = 1; pageNum <= pdf.numPages; pageNum++) {
          if (cancelled) break;
          const page = await pdf.getPage(pageNum);
          if (cancelled) break;

          const baseViewport = page.getViewport({ scale: 1 });
          const fitScale = availWidth / baseViewport.width;
          const displayScale = Math.max(0.4, fitScale * zoom);
          const displayViewport = page.getViewport({ scale: displayScale });
          const renderViewport = page.getViewport({ scale: displayScale * dpr });

          const pageWrapper = document.createElement('div');
          pageWrapper.className =
            'bg-white shadow-xl rounded-sm overflow-hidden mx-auto mb-4 border border-slate-700/20';
          pageWrapper.style.width = `${Math.floor(displayViewport.width)}px`;

          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(renderViewport.width);
          canvas.height = Math.floor(renderViewport.height);
          canvas.style.width = `${Math.floor(displayViewport.width)}px`;
          canvas.style.height = `${Math.floor(displayViewport.height)}px`;
          canvas.style.display = 'block';

          pageWrapper.appendChild(canvas);
          host.appendChild(pageWrapper);

          const ctx = canvas.getContext('2d');
          if (ctx) {
            const task = page.render({
              canvasContext: ctx,
              canvas,
              viewport: renderViewport,
            });
            renderTasks.push(task);
            await task.promise;
          }
        }
      } catch (err: any) {
        if (!cancelled) {
          console.error('PDF render error:', err);
          setPdfError(err?.message || 'Không thể hiển thị nội dung tệp PDF.');
        }
      } finally {
        if (!cancelled) {
          setRendering(false);
        }
      }
    };

    renderPdf();

    return () => {
      cancelled = true;
      for (const task of renderTasks) {
        try {
          task?.cancel?.();
        } catch {
          // ignore cancel errors
        }
      }
      try {
        loadingTask?.destroy?.();
      } catch {
        // ignore destroy errors
      }
    };
  }, [bytes, zoom, containerWidth, onNumPages]);

  return (
    <div className="flex-1 overflow-auto p-2 sm:p-6 bg-slate-800">
      {rendering && (
        <div className="flex items-center justify-center gap-2 py-4 text-slate-200 text-xs font-medium">
          <Loader2 className="w-4 h-4 animate-spin text-red-400" />
          Đang hiển thị trang PDF...
        </div>
      )}
      {pdfError && (
        <div className="max-w-lg mx-auto my-8 p-4 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 text-center">
          {pdfError}
        </div>
      )}
      <div ref={containerRef} className="w-full" />
    </div>
  );
}

function domNodeToReact(node: ChildNode, key: string): React.ReactNode {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }

  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();
  const children = Array.from(el.childNodes).map((child, idx) =>
    domNodeToReact(child, `${key}-${idx}`)
  );

  switch (tag) {
    case 'p':
      return <p key={key} className="mb-2.5 leading-relaxed">{children}</p>;
    case 'br':
      return <br key={key} />;
    case 'hr':
      return <hr key={key} className="my-4 border-slate-200" />;
    case 'h1':
      return <h1 key={key} className="text-xl font-bold mt-4 mb-2 text-slate-900">{children}</h1>;
    case 'h2':
      return <h2 key={key} className="text-lg font-bold mt-3.5 mb-2 text-slate-900">{children}</h2>;
    case 'h3':
      return <h3 key={key} className="text-base font-bold mt-3 mb-1.5 text-slate-800">{children}</h3>;
    case 'h4':
    case 'h5':
    case 'h6':
      return <h4 key={key} className="text-sm font-bold mt-2.5 mb-1 text-slate-800">{children}</h4>;
    case 'strong':
    case 'b':
      return <strong key={key} className="font-bold">{children}</strong>;
    case 'em':
    case 'i':
      return <em key={key} className="italic">{children}</em>;
    case 'u':
      return <u key={key}>{children}</u>;
    case 's':
    case 'del':
      return <s key={key}>{children}</s>;
    case 'blockquote':
      return <blockquote key={key} className="border-l-4 border-slate-300 pl-3 italic text-slate-600 my-2">{children}</blockquote>;
    case 'ul':
      return <ul key={key} className="list-disc pl-6 mb-2.5 space-y-1">{children}</ul>;
    case 'ol':
      return <ol key={key} className="list-decimal pl-6 mb-2.5 space-y-1">{children}</ol>;
    case 'li':
      return <li key={key}>{children}</li>;
    case 'table':
      return (
        <div key={key} className="overflow-x-auto my-3">
          <table className="w-full border-collapse border border-slate-300 text-xs">{children}</table>
        </div>
      );
    case 'thead':
      return <thead key={key} className="bg-slate-100">{children}</thead>;
    case 'tbody':
      return <tbody key={key}>{children}</tbody>;
    case 'tr':
      return <tr key={key}>{children}</tr>;
    case 'th':
      return <th key={key} className="border border-slate-300 px-2.5 py-1.5 font-bold text-left bg-slate-50">{children}</th>;
    case 'td':
      return <td key={key} className="border border-slate-300 px-2.5 py-1.5 align-top">{children}</td>;
    case 'a': {
      const href = el.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href)) {
        return (
          <a key={key} href={href} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline">
            {children}
          </a>
        );
      }
      return <span key={key}>{children}</span>;
    }
    case 'img': {
      const src = el.getAttribute('src') || '';
      if (/^data:image\/(png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=]+$/i.test(src)) {
        return <img key={key} src={src} alt={el.getAttribute('alt') || ''} className="max-w-full my-2 rounded" />;
      }
      return null;
    }
    case 'div':
      return <div key={key} className="mb-1">{children}</div>;
    case 'span':
    default:
      return <React.Fragment key={key}>{children}</React.Fragment>;
  }
}

function htmlToSafeReactNodes(html: string): React.ReactNode[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  return Array.from(doc.body.childNodes).map((node, idx) =>
    domNodeToReact(node, `doc-${idx}`)
  );
}

export default function ScheduleAttachments({
  scheduleId,
  attachments,
  compact = false,
}: ScheduleAttachmentsProps) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [viewer, setViewer] = useState<ViewerState | null>(null);
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [pdfZoom, setPdfZoom] = useState(1);
  const [pdfNumPages, setPdfNumPages] = useState(0);

  useEffect(() => {
    return () => {
      if (viewer?.downloadUrl) {
        URL.revokeObjectURL(viewer.downloadUrl);
      }
    };
  }, [viewer]);

  useEffect(() => {
    if (!viewer) return;
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setViewer(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [viewer]);

  if (!attachments || attachments.length === 0) {
    return null;
  }

  const handleOpenDirect = async (att: ScheduleAttachment) => {
    if (busyId) return;
    setErrorMsg('');
    setBusyId(att.id);
    setActiveSheetIdx(0);
    setPdfZoom(1);
    setPdfNumPages(0);

    try {
      const blob = await fetchAttachmentBlob(scheduleId, att);
      const ext = getFileExtension(att.name);
      const mime = (att.mimeType || '').toLowerCase();
      const downloadUrl = URL.createObjectURL(blob);

      if (ext === 'pdf' || mime === 'application/pdf') {
        const buffer = await blob.arrayBuffer();
        setViewer({
          attachment: att,
          downloadUrl,
          content: { kind: 'pdf', bytes: new Uint8Array(buffer) },
        });
        return;
      }

      if (
        ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(ext) ||
        mime.startsWith('image/')
      ) {
        setViewer({
          attachment: att,
          downloadUrl,
          content: { kind: 'image', url: downloadUrl },
        });
        return;
      }

      if (
        ext === 'docx' ||
        mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      ) {
        try {
          const mammothMod = await import('mammoth');
          const mammoth = (mammothMod as any).default ?? mammothMod;
          const arrayBuffer = await blob.arrayBuffer();
          const result = await mammoth.convertToHtml({ arrayBuffer });
          const nodes = htmlToSafeReactNodes(result.value || '');
          setViewer({
            attachment: att,
            downloadUrl,
            content: {
              kind: 'docx',
              nodes:
                nodes.length > 0
                  ? nodes
                  : [<p key="empty" className="text-slate-400 italic">Tài liệu Word không có nội dung văn bản.</p>],
            },
          });
          return;
        } catch (docxErr) {
          console.warn('DOCX inline render error:', docxErr);
          setViewer({
            attachment: att,
            downloadUrl,
            content: {
              kind: 'unsupported',
              reason: 'Không thể hiển thị trực tiếp cấu trúc tệp Word này trên trình duyệt.',
            },
          });
          return;
        }
      }

      if (
        ['xlsx', 'xls', 'csv'].includes(ext) ||
        mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
        mime === 'application/vnd.ms-excel' ||
        mime === 'text/csv'
      ) {
        try {
          const XLSX = await import('xlsx');
          const workbook =
            ext === 'csv' || mime === 'text/csv'
              ? XLSX.read(await blob.text(), { type: 'string' })
              : XLSX.read(await blob.arrayBuffer(), { type: 'array' });

          const sheets = workbook.SheetNames.map((sheetName) => {
            const ws = workbook.Sheets[sheetName];
            const rawRows = XLSX.utils.sheet_to_json<any[]>(ws, {
              header: 1,
              defval: '',
            });
            const normalizedRows = rawRows
              .map((row) => row.map((cell) => (cell == null ? '' : String(cell))))
              .filter((row) => row.some((cell) => cell !== ''));
            return {
              name: sheetName,
              rows: normalizedRows,
            };
          });

          setViewer({
            attachment: att,
            downloadUrl,
            content: { kind: 'excel', sheets },
          });
          return;
        } catch (xlsErr) {
          console.warn('Excel inline render error:', xlsErr);
          setViewer({
            attachment: att,
            downloadUrl,
            content: {
              kind: 'unsupported',
              reason: 'Không thể hiển thị trực tiếp tệp bảng tính này trên trình duyệt.',
            },
          });
          return;
        }
      }

      if (ext === 'txt' || mime === 'text/plain') {
        const text = await blob.text();
        setViewer({
          attachment: att,
          downloadUrl,
          content: { kind: 'text', text },
        });
        return;
      }

      setViewer({
        attachment: att,
        downloadUrl,
        content: {
          kind: 'unsupported',
          reason:
            'Định dạng tệp này (.doc/.ppt/.zip...) chưa hỗ trợ xem trực tiếp trên trình duyệt. Vui lòng bấm Tải xuống để mở bằng ứng dụng trên máy.',
        },
      });
    } catch (err: any) {
      console.error('Attachment open error:', err);
      setErrorMsg(err?.message || 'Không thể mở tệp đính kèm.');
    } finally {
      setBusyId(null);
    }
  };

  const fullscreenModal =
    viewer && typeof document !== 'undefined'
      ? createPortal(
          <div className="fixed inset-0 z-[9999] w-full h-dvh bg-slate-900 flex flex-col overflow-hidden print:hidden">
            <div className="px-2.5 sm:px-5 py-2.5 border-b border-slate-700 flex flex-wrap items-center justify-between gap-2 bg-slate-950 text-white shrink-0">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                {viewer.content.kind === 'excel' ? (
                  <FileSpreadsheet className="w-4 h-4 text-green-400 shrink-0" />
                ) : (
                  <FileText className="w-4 h-4 text-red-400 shrink-0" />
                )}
                <span className="text-xs sm:text-sm font-bold text-white truncate">
                  {viewer.attachment.name}
                </span>
                <span className="text-[11px] text-slate-400 shrink-0">
                  ({formatFileSize(viewer.attachment.size)})
                </span>
                {viewer.content.kind === 'pdf' && pdfNumPages > 0 && (
                  <span className="hidden sm:inline-block text-[11px] text-slate-300 bg-slate-800 px-2 py-0.5 rounded shrink-0">
                    {pdfNumPages} trang
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                {viewer.content.kind === 'pdf' && (
                  <div className="flex items-center gap-1 bg-slate-800 rounded-lg p-0.5 mr-1">
                    <button
                      type="button"
                      onClick={() => setPdfZoom((z) => Math.max(0.6, +(z - 0.2).toFixed(2)))}
                      className="p-1.5 text-slate-200 hover:bg-slate-700 rounded cursor-pointer"
                      title="Thu nhỏ"
                    >
                      <ZoomOut className="w-3.5 h-3.5" />
                    </button>
                    <span className="text-[11px] font-semibold px-1.5 min-w-[44px] text-center">
                      {Math.round(pdfZoom * 100)}%
                    </span>
                    <button
                      type="button"
                      onClick={() => setPdfZoom((z) => Math.min(2.4, +(z + 0.2).toFixed(2)))}
                      className="p-1.5 text-slate-200 hover:bg-slate-700 rounded cursor-pointer"
                      title="Phóng to"
                    >
                      <ZoomIn className="w-3.5 h-3.5" />
                    </button>
                    {pdfZoom !== 1 && (
                      <button
                        type="button"
                        onClick={() => setPdfZoom(1)}
                        className="p-1.5 text-slate-200 hover:bg-slate-700 rounded cursor-pointer"
                        title="Mặc định"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}

                <a
                  href={viewer.downloadUrl}
                  download={viewer.attachment.name}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#da251d] hover:bg-red-700 text-white rounded-lg text-xs font-bold transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Tải xuống</span>
                </a>
                <button
                  type="button"
                  onClick={() => setViewer(null)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-xs font-bold cursor-pointer"
                  title="Đóng (ESC)"
                >
                  <X className="w-4 h-4" />
                  <span>Đóng</span>
                </button>
              </div>
            </div>

            <div className="flex-1 bg-slate-100 overflow-hidden flex flex-col min-h-0">
              {viewer.content.kind === 'pdf' && (
                <PdfCanvasViewer
                  bytes={viewer.content.bytes}
                  zoom={pdfZoom}
                  onNumPages={setPdfNumPages}
                />
              )}

              {viewer.content.kind === 'image' && (
                <div className="flex-1 bg-slate-900 overflow-auto flex items-center justify-center p-4">
                  <img
                    src={viewer.content.url}
                    alt={viewer.attachment.name}
                    className="max-w-full max-h-full object-contain rounded shadow-lg"
                  />
                </div>
              )}

              {viewer.content.kind === 'docx' && (
                <div className="p-3 sm:p-8 flex-1 overflow-auto bg-slate-200">
                  <div className="max-w-4xl mx-auto bg-white p-6 sm:p-12 rounded-lg shadow-md border border-slate-300 text-sm text-slate-800 min-h-full">
                    {viewer.content.nodes}
                  </div>
                </div>
              )}

              {viewer.content.kind === 'excel' && (
                <div className="p-3 sm:p-4 flex-1 flex flex-col overflow-hidden bg-slate-100">
                  {viewer.content.sheets.length > 1 && (
                    <div className="flex flex-wrap gap-1.5 mb-3 shrink-0">
                      {viewer.content.sheets.map((sheet, idx) => (
                        <button
                          key={sheet.name}
                          type="button"
                          onClick={() => setActiveSheetIdx(idx)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer transition-colors ${
                            activeSheetIdx === idx
                              ? 'bg-[#da251d] text-white'
                              : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          {sheet.name}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className="flex-1 overflow-auto bg-white rounded-lg border border-slate-300 shadow-sm">
                    {(() => {
                      const activeSheet =
                        viewer.content.sheets[activeSheetIdx] || viewer.content.sheets[0];
                      if (!activeSheet || activeSheet.rows.length === 0) {
                        return (
                          <div className="p-8 text-center text-sm text-slate-400 italic">
                            Trang tính này đang trống.
                          </div>
                        );
                      }
                      return (
                        <table className="w-full border-collapse text-xs text-slate-800">
                          <tbody>
                            {activeSheet.rows.map((row, rIdx) => (
                              <tr
                                key={rIdx}
                                className={rIdx === 0 ? 'bg-slate-100 font-semibold' : 'hover:bg-slate-50/60'}
                              >
                                {row.map((cell, cIdx) => (
                                  <td
                                    key={cIdx}
                                    className="border border-slate-200 px-3 py-2 align-top whitespace-pre-wrap"
                                  >
                                    {cell}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      );
                    })()}
                  </div>
                </div>
              )}

              {viewer.content.kind === 'text' && (
                <div className="p-3 sm:p-6 flex-1 overflow-auto bg-slate-200">
                  <pre className="max-w-5xl mx-auto bg-white p-6 sm:p-10 rounded-lg border border-slate-300 shadow-md text-xs sm:text-sm text-slate-800 whitespace-pre-wrap font-sans leading-relaxed min-h-full">
                    {viewer.content.text}
                  </pre>
                </div>
              )}

              {viewer.content.kind === 'unsupported' && (
                <div className="flex-1 flex flex-col items-center justify-center p-8 text-center gap-4 bg-slate-100">
                  <div className="w-16 h-16 rounded-2xl bg-white border border-slate-200 flex items-center justify-center text-[#da251d] shadow-sm">
                    <FileText className="w-8 h-8" />
                  </div>
                  <div className="max-w-md space-y-1.5">
                    <p className="text-base font-bold text-slate-800">{viewer.attachment.name}</p>
                    <p className="text-xs text-slate-500 leading-relaxed">{viewer.content.reason}</p>
                  </div>
                  <a
                    href={viewer.downloadUrl}
                    download={viewer.attachment.name}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-[#da251d] hover:bg-red-800 text-white rounded-xl text-xs font-bold shadow-sm transition-colors"
                  >
                    <Download className="w-4 h-4" /> Tải tệp về máy
                  </a>
                </div>
              )}
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <div className={`flex flex-wrap gap-1.5 print:hidden ${compact ? 'mt-1.5' : 'mt-2'}`}>
        {attachments.map((att) => {
          const isBusy = busyId === att.id;
          return (
            <button
              key={att.id}
              type="button"
              onClick={() => handleOpenDirect(att)}
              disabled={isBusy}
              title={`Mở xem trực tiếp ${att.name}`}
              className="inline-flex items-center gap-1 bg-slate-100 hover:bg-red-50 border border-slate-200 hover:border-red-200 rounded-md px-2 py-0.5 text-[11px] text-slate-700 hover:text-[#da251d] font-medium transition-colors max-w-full cursor-pointer disabled:opacity-60 text-left"
            >
              {isBusy ? (
                <Loader2 className="w-3 h-3 animate-spin text-[#da251d] shrink-0" />
              ) : (
                <Paperclip className="w-3 h-3 text-[#da251d] shrink-0" />
              )}
              <span className="truncate max-w-[200px]">{att.name}</span>
              <span className="text-[10px] text-slate-400 shrink-0">
                ({formatFileSize(att.size)})
              </span>
            </button>
          );
        })}
      </div>

      {errorMsg && (
        <p className="mt-1 text-[10px] text-red-600 font-medium print:hidden">{errorMsg}</p>
      )}

      {fullscreenModal}
    </>
  );
}

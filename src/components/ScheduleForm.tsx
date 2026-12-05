import React, { useState, useEffect, useRef } from 'react';
import { db, auth, OperationType, handleFirestoreError } from '../lib/firebase';
import { collection, addDoc, updateDoc, doc } from 'firebase/firestore';
import { Schedule, ScheduleAttachment, ScheduleType, Priority, UserProfile } from '../types';
import { 
  X, 
  Save, 
  Calendar, 
  Clock, 
  MapPin, 
  User, 
  Users, 
  AlertCircle,
  FileText,
  Sparkles,
  Loader2,
  Mic,
  MicOff,
  Palette,
  RotateCcw,
  Paperclip
} from 'lucide-react';
import { parseScheduleWithAI } from '../services/geminiService';
import { ColoredText, stripColorTags } from '../lib/textColor';
import {
  MAX_ATTACHMENTS_PER_SCHEDULE,
  deleteScheduleAttachment,
  formatFileSize,
  uploadScheduleAttachment,
  validateAttachmentFile,
} from '../lib/attachments';

interface ScheduleFormProps {
  onSuccess: () => void;
  onCancel: () => void;
  initialData?: Schedule;
  profile: UserProfile;
}

export default function ScheduleForm({ onSuccess, onCancel, initialData, profile }: ScheduleFormProps) {
  const isEditing = Boolean(initialData?.id);

  const [formData, setFormData] = useState({
    title: '',
    description: '',
    date: new Date().toISOString().split('T')[0],
    startTime: '07:30',
    endTime: '11:00',
    location: 'Phòng họp Đảng uỷ',
    host: '',
    participants: '',
    type: 'meeting' as ScheduleType,
    priority: 'medium' as Priority,
    notes: '',
    status: 'pending' as 'pending' | 'approved' | 'rejected',
  });

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [aiText, setAiText] = useState('');
  const [isAiParsing, setIsAiParsing] = useState(false);
  const [isListening, setIsListening] = useState(false);

  const [existingAttachments, setExistingAttachments] = useState<ScheduleAttachment[]>([]);
  const [removedAttachments, setRemovedAttachments] = useState<ScheduleAttachment[]>([]);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [attachmentError, setAttachmentError] = useState('');

  const recognitionRef = useRef<any>(null);
  const baseAiTextRef = useRef('');
  const finalTranscriptRef = useRef('');
  const titleTextareaRef = useRef<HTMLTextAreaElement>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);

  const COLOR_PRESETS = [
    { label: 'Đỏ', color: '#da251d' },
    { label: 'Xanh dương', color: '#1d4ed8' },
    { label: 'Xanh lá', color: '#15803d' },
    { label: 'Cam', color: '#b45309' },
    { label: 'Tím', color: '#7e22ce' },
  ];

  const applyTitleColor = (color: string | null) => {
    const textarea = titleTextareaRef.current;
    const current = formData.title;

    if (textarea) {
      const start = textarea.selectionStart ?? 0;
      const end = textarea.selectionEnd ?? 0;

      if (start !== end) {
        const selectedRaw = current.slice(start, end);
        const cleanSelected = stripColorTags(selectedRaw);
        const replacement = color ? `<span style="color:${color}">${cleanSelected}</span>` : cleanSelected;
        const updated = current.slice(0, start) + replacement + current.slice(end);
        setFormData({ ...formData, title: updated });
        requestAnimationFrame(() => {
          textarea.focus();
          textarea.setSelectionRange(start, start + replacement.length);
        });
        return;
      }

      if (!current.trim()) {
        if (!color) return;
        const openTag = `<span style="color:${color}">`;
        const template = `${openTag}</span>`;
        setFormData({ ...formData, title: template });
        requestAnimationFrame(() => {
          textarea.focus();
          textarea.setSelectionRange(openTag.length, openTag.length);
        });
        return;
      }
    }

    const cleanAll = stripColorTags(current);
    const updatedAll = color ? `<span style="color:${color}">${cleanAll}</span>` : cleanAll;
    setFormData({ ...formData, title: updatedAll });
  };

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.stop();
        } catch {
          // ignore cleanup errors
        }
      }
    };
  }, []);

  const toggleVoiceInput = () => {
    setError('');

    if (isListening && recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        // ignore stop errors
      }
      setIsListening(false);
      return;
    }

    const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setError('Trình duyệt hiện tại chưa hỗ trợ nhập giọng nói trực tiếp. Vui lòng dùng Chrome/Safari hoặc nút Micro trên bàn phím.');
      return;
    }

    try {
      const recognition = new SpeechRecognition();
      recognition.lang = 'vi-VN';
      recognition.continuous = true;
      recognition.interimResults = true;

      baseAiTextRef.current = aiText.trim();
      finalTranscriptRef.current = '';

      recognition.onstart = () => {
        setIsListening(true);
      };

      recognition.onresult = (event: any) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const transcript = event.results[i][0].transcript;
          if (event.results[i].isFinal) {
            finalTranscriptRef.current = [finalTranscriptRef.current, transcript.trim()]
              .filter(Boolean)
              .join(' ');
          } else {
            interim += transcript;
          }
        }
        const combined = [baseAiTextRef.current, finalTranscriptRef.current, interim.trim()]
          .filter(Boolean)
          .join(' ');
        setAiText(combined);
      };

      recognition.onerror = (event: any) => {
        if (event.error === 'aborted') {
          setIsListening(false);
          return;
        }
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          setError('Vui lòng cấp quyền Micro cho trình duyệt để nhập lịch bằng giọng nói.');
        } else if (event.error === 'no-speech') {
          setError('Không nghe thấy giọng nói. Vui lòng bấm Micro và nói lại.');
        } else if (event.error === 'network') {
          setError('Lỗi kết nối mạng khi nhận diện giọng nói.');
        } else {
          setError('Không thể nhận diện giọng nói. Vui lòng thử lại.');
        }
        setIsListening(false);
      };

      recognition.onend = () => {
        setIsListening(false);
      };

      recognitionRef.current = recognition;
      recognition.start();
    } catch (err: any) {
      console.error('Voice recognition error:', err);
      setError('Không thể khởi động Micro: ' + (err?.message || 'Lỗi không xác định'));
      setIsListening(false);
    }
  };

  const handleAttachmentSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files: File[] = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length === 0) return;

    setAttachmentError('');
    const currentTotal = existingAttachments.length + pendingFiles.length;
    const remainingSlots = MAX_ATTACHMENTS_PER_SCHEDULE - currentTotal;

    if (remainingSlots <= 0) {
      setAttachmentError(`Mỗi lịch chỉ được đính kèm tối đa ${MAX_ATTACHMENTS_PER_SCHEDULE} tệp.`);
      return;
    }

    const accepted: File[] = [];
    for (const file of files.slice(0, remainingSlots)) {
      const errMsg = validateAttachmentFile(file);
      if (errMsg) {
        setAttachmentError(errMsg);
        continue;
      }
      accepted.push(file);
    }

    if (files.length > remainingSlots) {
      setAttachmentError(`Chỉ có thể thêm tối đa ${MAX_ATTACHMENTS_PER_SCHEDULE} tệp cho một lịch.`);
    }

    if (accepted.length > 0) {
      setPendingFiles((prev) => [...prev, ...accepted]);
    }
  };

  const removeExistingAttachment = (id: string) => {
    const target = existingAttachments.find((a) => a.id === id);
    if (!target) return;
    setExistingAttachments((prev) => prev.filter((a) => a.id !== id));
    setRemovedAttachments((prev) => [...prev, target]);
  };

  const removePendingFile = (idx: number) => {
    setPendingFiles((prev) => prev.filter((_, i) => i !== idx));
  };

  const sanitizeAttachmentsList = (items: ScheduleAttachment[], fallbackTime: string): ScheduleAttachment[] =>
    items.map((item) => ({
      id: item.id,
      name: item.name,
      mimeType: item.mimeType || 'application/octet-stream',
      size: item.size,
      chunkCount: item.chunkCount || 1,
      uploadedAt: item.uploadedAt || fallbackTime,
    }));

  const handleAiImport = async (autoSave = false) => {
    if (!aiText.trim()) return;
    setIsAiParsing(true);
    setError('');
    
    try {
      const parsed = await parseScheduleWithAI(aiText);
      if (parsed) {
        const newFormData = {
          ...formData,
          title: parsed.title || formData.title,
          date: parsed.date || formData.date,
          startTime: parsed.startTime || formData.startTime,
          location: parsed.location || formData.location,
          host: parsed.host || formData.host,
          participants: parsed.participants || formData.participants,
          type: (parsed.type as ScheduleType) || formData.type,
          priority: (parsed.priority as Priority) || formData.priority,
        };
        
        setFormData(newFormData);
        setAiText('');

        if (autoSave) {
          setLoading(true);
          try {
            const nowIso = new Date().toISOString();
            const finalStatus = (['admin', 'office', 'leader'].includes(profile.role)) ? 'approved' : 'pending';
            const docRef = await addDoc(collection(db, 'schedules'), {
              ...newFormData,
              status: finalStatus,
              createdBy: auth.currentUser?.uid,
              createdAt: nowIso,
              updatedAt: nowIso,
            });
            if (pendingFiles.length > 0) {
              const uploaded: ScheduleAttachment[] = [];
              for (const file of pendingFiles) {
                uploaded.push(await uploadScheduleAttachment(docRef.id, file));
              }
              await updateDoc(docRef, {
                attachments: sanitizeAttachmentsList(uploaded, nowIso),
                updatedAt: new Date().toISOString(),
              });
            }
            onSuccess();
          } catch (err: any) {
            console.error("Quick add error:", err);
            setError(
              err?.code === 'permission-denied'
                ? 'Không có quyền thêm lịch công tác hoặc tệp đính kèm. Vui lòng kiểm tra lại quyền tài khoản.'
                : 'Lỗi lưu lịch: ' + (err?.message || 'Vui lòng thử lại.')
            );
            try {
              handleFirestoreError(err, OperationType.CREATE, 'schedules');
            } catch {
              // Error already surfaced to UI
            }
          } finally {
            setLoading(false);
          }
        }
      } else {
        setError('Không thể nhận diện được thông tin từ văn bản này. Vui lòng kiểm tra lại.');
      }
    } catch (err: any) {
      console.error("AI Import error:", err);
      setError('Lỗi xử lý AI: ' + err.message);
    } finally {
      setIsAiParsing(false);
    }
  };

  useEffect(() => {
    if (initialData) {
      setFormData({
        title: initialData.title,
        description: initialData.description || '',
        date: initialData.date,
        startTime: initialData.startTime,
        endTime: initialData.endTime || '',
        location: initialData.location,
        host: initialData.host,
        participants: initialData.participants || '',
        type: initialData.type,
        priority: initialData.priority,
        notes: initialData.notes || '',
        status: initialData.status || 'pending',
      });
      setExistingAttachments(initialData.id && Array.isArray(initialData.attachments) ? initialData.attachments : []);
      setRemovedAttachments([]);
      setPendingFiles([]);
      setAttachmentError('');
    }
  }, [initialData]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setAttachmentError('');

    try {
      const nowIso = new Date().toISOString();

      if (initialData?.id) {
        const uploadedNew: ScheduleAttachment[] = [];
        for (const file of pendingFiles) {
          uploadedNew.push(await uploadScheduleAttachment(initialData.id, file));
        }

        const nextAttachments = sanitizeAttachmentsList(
          [...existingAttachments, ...uploadedNew],
          nowIso
        );

        await updateDoc(doc(db, 'schedules', initialData.id), {
          ...formData,
          attachments: nextAttachments,
          ...(initialData.createdBy ? {} : auth.currentUser?.uid ? { createdBy: auth.currentUser.uid } : {}),
          ...(initialData.createdAt ? {} : { createdAt: nowIso }),
          updatedAt: nowIso,
        });

        for (const removed of removedAttachments) {
          await deleteScheduleAttachment(initialData.id, removed);
        }
      } else {
        const finalStatus = ['admin', 'office', 'leader'].includes(profile.role) ? 'approved' : 'pending';
        const docRef = await addDoc(collection(db, 'schedules'), {
          ...formData,
          status: finalStatus,
          createdBy: auth.currentUser?.uid,
          createdAt: nowIso,
          updatedAt: nowIso,
        });

        if (pendingFiles.length > 0) {
          const uploaded: ScheduleAttachment[] = [];
          for (const file of pendingFiles) {
            uploaded.push(await uploadScheduleAttachment(docRef.id, file));
          }
          await updateDoc(docRef, {
            attachments: sanitizeAttachmentsList(uploaded, nowIso),
            updatedAt: new Date().toISOString(),
          });
        }
      }
      onSuccess();
    } catch (err: any) {
      if (
        err?.message?.includes('tệp') ||
        err?.message?.includes('2 MB') ||
        err?.message?.includes('đăng nhập')
      ) {
        setAttachmentError(err.message);
        setError(err.message);
      } else {
        setError(
          err?.code === 'permission-denied'
            ? 'Không có quyền cập nhật hoặc đính kèm tệp cho lịch này. Vui lòng đăng nhập lại hoặc liên hệ quản trị viên.'
            : 'Không thể lưu lịch công tác: ' + (err?.message || 'Lỗi không xác định.')
        );
        try {
          handleFirestoreError(err, initialData?.id ? OperationType.UPDATE : OperationType.CREATE, 'schedules');
        } catch {
          // Error already surfaced to UI
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const totalAttachments = existingAttachments.length + pendingFiles.length;

  return (
    <div className="max-w-4xl mx-auto">
      <div className="bg-white rounded-3xl shadow-xl border border-slate-100 overflow-hidden">
        <div className="bg-red-700 p-6 flex items-center justify-between">
          <div className="flex items-center gap-3 text-white">
            <div className="w-10 h-10 bg-white/10 rounded-xl flex items-center justify-center">
              <Calendar className="w-6 h-6" />
            </div>
            <div>
              <h3 className="text-xl font-bold uppercase tracking-tight">{isEditing ? 'Cập nhật lịch công tác' : 'Thêm lịch công tác mới'}</h3>
              <p className="text-red-100 text-xs opacity-80 uppercase tracking-widest font-medium">Đảng uỷ Xã</p>
            </div>
          </div>
          <button 
            onClick={onCancel}
            className="p-2 text-white/70 hover:text-white hover:bg-white/10 rounded-xl transition-colors cursor-pointer"
          >
            <X className="w-6 h-6" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-8">
          {!initialData && (
            <div className="mb-10 p-5 bg-yellow-50 border border-yellow-200 rounded-2xl">
              <div className="flex items-center gap-2 mb-3">
                <Sparkles className="w-5 h-5 text-yellow-600" />
                <h4 className="text-sm font-bold text-yellow-800 uppercase tracking-tight">Trợ lý AI - Nhập nhanh</h4>
              </div>
              <p className="text-[11px] text-yellow-700 mb-4 italic">
                Dán nội dung từ văn bản hoặc tin nhắn (ví dụ: "Thứ 2 này họp chi bộ lúc 8h sáng tại phòng 1, Đ/c Bí thư chủ trì").
              </p>
              <div className="flex flex-col sm:flex-row gap-2">
                <textarea
                  value={aiText}
                  onChange={(e) => setAiText(e.target.value)}
                  className="flex-1 px-4 py-2 text-sm bg-white border border-yellow-200 rounded-xl focus:ring-1 focus:ring-yellow-500 outline-none min-h-[84px]"
                  placeholder="Nhập nội dung lịch công tác hoặc bấm Micro để nói..."
                />
                <div className="flex sm:flex-col gap-2">
                  <button
                    type="button"
                    onClick={toggleVoiceInput}
                    disabled={isAiParsing || loading}
                    title={isListening ? 'Dừng ghi âm' : 'Nhập bằng giọng nói tiếng Việt'}
                    className={`px-4 py-2 rounded-xl font-bold text-xs shadow-sm transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer ${
                      isListening
                        ? 'bg-red-600 hover:bg-red-700 text-white animate-pulse'
                        : 'bg-white hover:bg-yellow-100 text-yellow-800 border border-yellow-300'
                    }`}
                  >
                    {isListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4 text-red-600" />}
                    {isListening ? 'Đang nghe... (Dừng)' : 'Nói (Micro)'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (isListening && recognitionRef.current) {
                        try { recognitionRef.current.stop(); } catch {}
                        setIsListening(false);
                      }
                      handleAiImport(false);
                    }}
                    disabled={isAiParsing || !aiText.trim() || loading}
                    className="px-4 py-2 bg-yellow-100 hover:bg-yellow-200 text-yellow-800 rounded-xl font-bold text-xs shadow-sm transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                  >
                    {isAiParsing && !loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
                    {isAiParsing && !loading ? 'Đang đọc...' : 'Phân tích'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (isListening && recognitionRef.current) {
                        try { recognitionRef.current.stop(); } catch {}
                        setIsListening(false);
                      }
                      handleAiImport(true);
                    }}
                    disabled={isAiParsing || !aiText.trim() || loading}
                    className="px-4 py-2 bg-red-700 hover:bg-red-800 text-white rounded-xl font-bold text-xs shadow-sm transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                  >
                    {(loading || (isAiParsing && !error)) ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                    {loading ? 'Đang lưu...' : (isAiParsing ? 'Đang đọc...' : 'Thêm vào lịch')}
                  </button>
                </div>
              </div>
              {isListening && (
                <p className="mt-2 text-[11px] font-medium text-red-600 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-red-600 animate-ping" />
                  Đang thu âm giọng nói tiếng Việt... Nói xong hãy bấm nút "Đang nghe... (Dừng)", rồi bấm "Phân tích" hoặc "Thêm vào lịch".
                </p>
              )}
              {error && (
                <div className="mt-3 p-3 bg-red-50 text-red-600 text-[11px] rounded-xl flex items-center gap-2 border border-red-100">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  {error}
                </div>
              )}
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            {/* Left Column */}
            <div className="space-y-6">
              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <label className="text-xs font-bold text-slate-500 uppercase tracking-widest flex items-center gap-2">
                    <FileText className="w-3.5 h-3.5" /> Nội dung công tác *
                  </label>
                  <div className="flex items-center gap-1.5 bg-slate-100 px-2 py-1 rounded-xl border border-slate-200">
                    <Palette className="w-3.5 h-3.5 text-slate-500 mr-0.5" />
                    {COLOR_PRESETS.map((preset) => (
                      <button
                        key={preset.color}
                        type="button"
                        onClick={() => applyTitleColor(preset.color)}
                        title={`Tô chữ màu ${preset.label} (bôi đen đoạn cần tô rồi bấm)`}
                        className="w-4 h-4 rounded-full border border-white shadow-sm hover:scale-110 transition-transform cursor-pointer"
                        style={{ backgroundColor: preset.color }}
                      />
                    ))}
                    <label
                      title="Chọn màu chữ tùy chỉnh"
                      className="w-4 h-4 rounded-full border border-slate-300 bg-gradient-to-tr from-red-500 via-yellow-400 to-blue-500 cursor-pointer overflow-hidden flex items-center justify-center hover:scale-110 transition-transform"
                    >
                      <input
                        type="color"
                        defaultValue="#da251d"
                        onChange={(e) => applyTitleColor(e.target.value)}
                        className="opacity-0 w-full h-full cursor-pointer"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => applyTitleColor(null)}
                      title="Xóa màu chữ (về mặc định)"
                      className="ml-0.5 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 hover:text-red-600 hover:bg-white rounded flex items-center gap-1 transition-colors cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" /> Mặc định
                    </button>
                  </div>
                </div>
                <textarea
                  ref={titleTextareaRef}
                  required
                  value={formData.title}
                  onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                  className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-red-500 outline-none text-sm transition-all min-h-[100px]"
                  placeholder="Ví dụ: Họp Ban Thường vụ định kỳ tháng 05/2026..."
                />
                <p className="mt-1 text-[10px] text-slate-400">
                  Mẹo: Bôi đen đoạn chữ (ví dụ [Bổ sung]) rồi bấm chọn màu bên trên để đổi màu chữ.
                </p>
                {/<span\b/i.test(formData.title) && (
                  <div className="mt-2 px-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-700">
                    <span className="text-[10px] font-bold uppercase text-slate-400 mr-1.5">Xem trước:</span>
                    <span className="font-bold"><ColoredText text={formData.title} /></span>
                  </div>
                )}

                {/* File đính kèm ngay dưới nội dung công tác */}
                <div className="mt-3 p-3.5 bg-slate-50 border border-slate-200 rounded-2xl space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-slate-600 uppercase tracking-wider flex items-center gap-1.5">
                      <Paperclip className="w-3.5 h-3.5 text-red-600" />
                      Tệp đính kèm ({totalAttachments}/{MAX_ATTACHMENTS_PER_SCHEDULE})
                    </span>
                    <input
                      ref={attachmentInputRef}
                      type="file"
                      multiple
                      accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.ppt,.pptx,.txt,.png,.jpg,.jpeg,.webp,.zip,.rar"
                      onChange={handleAttachmentSelect}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => attachmentInputRef.current?.click()}
                      disabled={loading || totalAttachments >= MAX_ATTACHMENTS_PER_SCHEDULE}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-red-50 text-red-700 border border-red-200 rounded-xl text-xs font-bold shadow-sm transition-all cursor-pointer disabled:opacity-50"
                    >
                      <Paperclip className="w-3.5 h-3.5" /> Chèn file (Word, Excel, PDF...)
                    </button>
                  </div>

                  {totalAttachments > 0 ? (
                    <div className="space-y-1.5">
                      {existingAttachments.map((att) => (
                        <div
                          key={att.id}
                          className="flex items-center justify-between gap-2 px-3 py-1.5 bg-white border border-slate-200 rounded-xl text-xs"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Paperclip className="w-3.5 h-3.5 text-red-600 shrink-0" />
                            <span className="font-semibold text-slate-700 truncate">{att.name}</span>
                            <span className="text-[10px] text-slate-400 shrink-0">
                              ({formatFileSize(att.size)})
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => removeExistingAttachment(att.id)}
                            className="p-1 text-slate-400 hover:text-red-600 cursor-pointer shrink-0"
                            title="Xóa tệp đính kèm"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                      {pendingFiles.map((file, idx) => (
                        <div
                          key={`${file.name}-${idx}`}
                          className="flex items-center justify-between gap-2 px-3 py-1.5 bg-red-50/50 border border-red-200 rounded-xl text-xs"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <Paperclip className="w-3.5 h-3.5 text-red-600 shrink-0" />
                            <span className="font-semibold text-slate-800 truncate">{file.name}</span>
                            <span className="text-[10px] text-slate-500 shrink-0">
                              ({formatFileSize(file.size)} • Mới)
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => removePendingFile(idx)}
                            className="p-1 text-slate-400 hover:text-red-600 cursor-pointer shrink-0"
                            title="Gỡ tệp"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-slate-400 italic">
                      Chèn giấy mời, tài liệu họp (Word, Excel, PDF, ảnh... tối đa 2 MB/tệp) để hiển thị ngay dưới nội dung lịch.
                    </p>
                  )}

                  {attachmentError && (
                    <p className="text-[11px] text-red-600 font-medium flex items-center gap-1.5">
                      <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      {attachmentError}
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-widest mb-2 flex items-center gap-2">
                    <Calendar className="w-3.5 h-3.5" /> Ngày *
                  </label>
                  <input
                    type="date"
                    required
                    value={formData.date}
                    onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-red-500 outline-none text-sm transition-all"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-500 uppercase tracking-widest mb-2 flex items-center gap-2">
                    <Clock className="w-3.5 h-3.5" /> Bắt đầu *
                  </label>
                  <input
                    type="time"
                    required
                    value={formData.startTime}
                    onChange={(e) => setFormData({ ...formData, startTime: e.target.value })}
                    className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-red-500 outline-none text-sm transition-all"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-widest mb-2 flex items-center gap-2">
                  <MapPin className="w-3.5 h-3.5" /> Địa điểm *
                </label>
                <input
                  type="text"
                  required
                  value={formData.location}
                  onChange={(e) => setFormData({ ...formData, location: e.target.value })}
                  className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-red-500 outline-none text-sm transition-all"
                  placeholder="Hội trường UBND Xã..."
                />
              </div>
            </div>

            {/* Right Column */}
            <div className="space-y-6">
              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-widest mb-2 flex items-center gap-2">
                  <User className="w-3.5 h-3.5" /> Người chủ trì *
                </label>
                <input
                  type="text"
                  required
                  value={formData.host}
                  onChange={(e) => setFormData({ ...formData, host: e.target.value })}
                  className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-red-500 outline-none text-sm transition-all"
                  placeholder="Đ/c Bí thư Đảng uỷ..."
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-widest mb-2 flex items-center gap-2">
                  <Users className="w-3.5 h-3.5" /> Thành phần tham dự
                </label>
                <input
                  type="text"
                  value={formData.participants}
                  onChange={(e) => setFormData({ ...formData, participants: e.target.value })}
                  className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-red-500 outline-none text-sm transition-all"
                  placeholder="Toàn thể BCH Đảng bộ..."
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-500 uppercase tracking-widest mb-2 flex items-center gap-2">
                   Ghi chú
                </label>
                <input
                  type="text"
                  value={formData.notes}
                  onChange={(e) => setFormData({ ...formData, notes: e.target.value })}
                  className="w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl focus:ring-2 focus:ring-red-500 outline-none text-sm transition-all"
                  placeholder="Chuẩn bị tài liệu báo cáo..."
                />
              </div>
            </div>
          </div>

          {error && (
            <div className="mt-6 p-3.5 bg-red-50 text-red-700 text-xs rounded-2xl flex items-center gap-2 border border-red-200 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
              <span>{error}</span>
            </div>
          )}

          <div className="mt-8 flex items-center justify-end gap-3 pt-6 border-t border-slate-100">
             <button
              type="button"
              onClick={onCancel}
              className="px-6 py-3 text-slate-600 font-bold hover:bg-slate-100 rounded-xl transition-all cursor-pointer"
            >
              Hủy bỏ
            </button>
            <button
              type="submit"
              disabled={loading}
              className="bg-red-700 hover:bg-red-800 text-white font-bold py-3 px-8 rounded-xl shadow-lg shadow-red-200 transition-all active:scale-95 flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              {loading ? 'Đang lưu...' : (
                <>
                  <Save className="w-5 h-5" />
                  {isEditing ? 'Cập nhật' : 'Thêm vào lịch'}
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

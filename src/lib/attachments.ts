import { doc, getDoc, setDoc, deleteDoc } from 'firebase/firestore';
import { auth, db } from './firebase';
import { ScheduleAttachment } from '../types';

export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024; // 2 MB per file
export const MAX_ATTACHMENTS_PER_SCHEDULE = 5;
const CHUNK_SIZE_CHARS = 720_000;
const MAX_CACHED_BLOBS = 15;

const attachmentBlobCache = new Map<string, Blob>();
const inflightBlobRequests = new Map<string, Promise<Blob>>();

function getAttachmentCacheKey(scheduleId: string, attachment: ScheduleAttachment): string {
  return `${scheduleId}:${attachment.id}:${attachment.uploadedAt || ''}:${attachment.size}`;
}

function setCachedBlob(key: string, blob: Blob) {
  if (attachmentBlobCache.has(key)) {
    attachmentBlobCache.delete(key);
  } else if (attachmentBlobCache.size >= MAX_CACHED_BLOBS) {
    const oldestKey = attachmentBlobCache.keys().next().value;
    if (oldestKey) {
      attachmentBlobCache.delete(oldestKey);
    }
  }
  attachmentBlobCache.set(key, blob);
}

const EXTENSION_MIME_MAP: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  csv: 'text/csv',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  zip: 'application/zip',
  rar: 'application/x-rar-compressed',
};

export function resolveAttachmentMimeType(file: File): string {
  const dotIdx = file.name.lastIndexOf('.');
  const ext = dotIdx >= 0 ? file.name.slice(dotIdx + 1).toLowerCase() : '';
  if (ext && EXTENSION_MIME_MAP[ext]) {
    return EXTENSION_MIME_MAP[ext];
  }
  return file.type || 'application/octet-stream';
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function validateAttachmentFile(file: File): string | null {
  if (file.size <= 0) {
    return `Tệp "${file.name}" đang trống.`;
  }
  if (file.size > MAX_ATTACHMENT_BYTES) {
    return `Tệp "${file.name}" vượt quá dung lượng tối đa 2 MB.`;
  }
  return null;
}

export async function uploadScheduleAttachment(
  scheduleId: string,
  file: File
): Promise<ScheduleAttachment> {
  const uid = auth.currentUser?.uid;
  if (!uid) {
    throw new Error('Vui lòng đăng nhập trước khi tải tệp lên.');
  }

  const validationError = validateAttachmentFile(file);
  if (validationError) {
    throw new Error(validationError);
  }

  const buffer = await file.arrayBuffer();
  const base64 = arrayBufferToBase64(buffer);
  const chunkCount = Math.max(1, Math.ceil(base64.length / CHUNK_SIZE_CHARS));
  if (chunkCount > 4) {
    throw new Error(`Tệp "${file.name}" quá lớn để lưu trữ (tối đa 2 MB).`);
  }

  const attachmentId = `att_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const mimeType = resolveAttachmentMimeType(file).slice(0, 150);
  const safeName = (file.name || 'tep_dinh_kem').slice(0, 255);
  const nowIso = new Date().toISOString();

  await setDoc(doc(db, 'schedules', scheduleId, 'attachments', attachmentId), {
    id: attachmentId,
    name: safeName,
    mimeType,
    size: file.size,
    chunkCount,
    createdBy: uid,
    createdAt: nowIso,
  });

  for (let i = 0; i < chunkCount; i++) {
    const slice = base64.slice(i * CHUNK_SIZE_CHARS, (i + 1) * CHUNK_SIZE_CHARS);
    await setDoc(
      doc(db, 'schedules', scheduleId, 'attachments', attachmentId, 'chunks', `chunk_${i}`),
      {
        index: i,
        data: slice,
      }
    );
  }

  return {
    id: attachmentId,
    name: safeName,
    mimeType,
    size: file.size,
    chunkCount,
    uploadedAt: nowIso,
  };
}

export async function fetchAttachmentBlob(
  scheduleId: string,
  attachment: ScheduleAttachment
): Promise<Blob> {
  const cacheKey = getAttachmentCacheKey(scheduleId, attachment);
  const cached = attachmentBlobCache.get(cacheKey);
  if (cached) {
    // Refresh recency
    setCachedBlob(cacheKey, cached);
    return cached;
  }

  const inflight = inflightBlobRequests.get(cacheKey);
  if (inflight) {
    return inflight;
  }

  const fetchPromise = (async () => {
    const chunkCount = Math.max(1, attachment.chunkCount || 1);
    const chunkRefs = Array.from({ length: chunkCount }, (_, i) =>
      getDoc(doc(db, 'schedules', scheduleId, 'attachments', attachment.id, 'chunks', `chunk_${i}`))
    );
    const snaps = await Promise.all(chunkRefs);

    const base64Parts: string[] = [];
    for (const snap of snaps) {
      if (!snap.exists()) {
        throw new Error(`Không tìm thấy dữ liệu tệp "${attachment.name}".`);
      }
      const data = snap.data()?.data;
      if (typeof data !== 'string') {
        throw new Error(`Dữ liệu tệp "${attachment.name}" không hợp lệ.`);
      }
      base64Parts.push(data);
    }

    const fullBase64 = base64Parts.join('');
    const bytes = base64ToUint8Array(fullBase64);
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const blob = new Blob([buffer], { type: attachment.mimeType || 'application/octet-stream' });
    setCachedBlob(cacheKey, blob);
    return blob;
  })();

  inflightBlobRequests.set(cacheKey, fetchPromise);
  try {
    return await fetchPromise;
  } finally {
    inflightBlobRequests.delete(cacheKey);
  }
}

export async function downloadScheduleAttachment(
  scheduleId: string,
  attachment: ScheduleAttachment
): Promise<void> {
  const blob = await fetchAttachmentBlob(scheduleId, attachment);
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = attachment.name;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
}

export async function deleteScheduleAttachment(
  scheduleId: string,
  attachment: ScheduleAttachment
): Promise<void> {
  const prefix = `${scheduleId}:${attachment.id}:`;
  for (const key of Array.from(attachmentBlobCache.keys())) {
    if (key.startsWith(prefix)) {
      attachmentBlobCache.delete(key);
    }
  }

  const chunkCount = Math.max(1, attachment.chunkCount || 1);
  for (let i = 0; i < chunkCount; i++) {
    try {
      await deleteDoc(
        doc(db, 'schedules', scheduleId, 'attachments', attachment.id, 'chunks', `chunk_${i}`)
      );
    } catch (err) {
      console.warn('Could not delete attachment chunk:', err);
    }
  }
  try {
    await deleteDoc(doc(db, 'schedules', scheduleId, 'attachments', attachment.id));
  } catch (err) {
    console.warn('Could not delete attachment metadata:', err);
  }
}

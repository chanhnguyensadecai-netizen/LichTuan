import { auth } from '../lib/firebase';

export interface ParsedSchedule {
  title: string;
  date: string;
  startTime: string;
  location: string;
  host: string;
  participants: string;
  type: 'meeting' | 'fieldwork' | 'event' | 'other';
  priority: 'low' | 'medium' | 'high';
}

export async function parseScheduleWithAI(text: string): Promise<ParsedSchedule | null> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new Error('Vui lòng đăng nhập để sử dụng tính năng AI.');
  }

  const idToken = await currentUser.getIdToken();
  const response = await fetch('/api/gemini/parse-schedule', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ text }),
  });

  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    console.warn('Unexpected non-JSON API response:', {
      status: response.status,
      contentType,
      redirected: response.redirected,
      url: response.url,
    });
    if (response.redirected || response.url.includes('__cookie_check') || response.url.includes('auth')) {
      throw new Error('Phiên truy cập vừa hết hạn hoặc bị chuyển hướng. Vui lòng tải lại trang (F5) rồi thử lại.');
    }
    throw new Error(`Máy chủ chưa phản hồi đúng định dạng API (${response.status}). Vui lòng tải lại trang (F5) và thử lại.`);
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(payload?.error || `Lỗi máy chủ (${response.status})`);
  }

  if (!payload?.data) {
    throw new Error('AI không trả về dữ liệu hợp lệ.');
  }

  return payload.data as ParsedSchedule;
}

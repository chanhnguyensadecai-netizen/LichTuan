import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { GoogleGenAI, Type } from '@google/genai';

const firebaseConfigPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
let firebaseProjectId = '';
try {
  const rawConfig = fs.readFileSync(firebaseConfigPath, 'utf8');
  const parsedConfig = JSON.parse(rawConfig) as { projectId?: string };
  firebaseProjectId = parsedConfig.projectId || '';
} catch (err) {
  console.warn('Could not read firebase-applet-config.json:', err);
}

const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

let cachedCerts: Record<string, string> = {};
let certsExpiresAt = 0;

async function getFirebasePublicCerts(): Promise<Record<string, string>> {
  const now = Date.now();
  if (now < certsExpiresAt && Object.keys(cachedCerts).length > 0) {
    return cachedCerts;
  }
  const res = await fetch(GOOGLE_CERTS_URL);
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase auth certificates: ${res.status}`);
  }
  const certs = (await res.json()) as Record<string, string>;
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const maxAgeSeconds = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
  cachedCerts = certs;
  certsExpiresAt = now + maxAgeSeconds * 1000;
  return certs;
}

function base64UrlDecode(input: string): Buffer {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLength = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLength), 'base64');
}

async function verifyFirebaseIdToken(token: string): Promise<{ uid: string }> {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Token không hợp lệ');
  }
  const [headerB64, payloadB64, signatureB64] = parts;
  const header = JSON.parse(base64UrlDecode(headerB64).toString('utf8')) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as {
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
  };

  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Thuật toán token không hợp lệ');
  }

  const certs = await getFirebasePublicCerts();
  const cert = certs[header.kid];
  if (!cert) {
    throw new Error('Không tìm thấy chứng chỉ xác thực phù hợp');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const signature = base64UrlDecode(signatureB64);
  if (!verifier.verify(cert, signature)) {
    throw new Error('Chữ ký xác thực không hợp lệ');
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSeconds) {
    throw new Error('Phiên đăng nhập đã hết hạn');
  }
  if (!payload.iat || payload.iat > nowSeconds + 300) {
    throw new Error('Thời gian phát hành token không hợp lệ');
  }
  if (firebaseProjectId) {
    if (payload.aud !== firebaseProjectId) {
      throw new Error('Token không thuộc dự án này');
    }
    if (payload.iss !== `https://securetoken.google.com/${firebaseProjectId}`) {
      throw new Error('Nguồn phát hành token không hợp lệ');
    }
  }
  if (!payload.sub || typeof payload.sub !== 'string') {
    throw new Error('Thiếu thông tin người dùng trong token');
  }

  return { uid: payload.sub };
}

let aiClient: GoogleGenAI | null = null;

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  if (!aiClient) {
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return aiClient;
}

export interface ApiRequestLike {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}

export interface ApiResponseLike {
  status: (code: number) => ApiResponseLike;
  json: (data: unknown) => unknown;
}

export async function handleParseSchedule(req: ApiRequestLike, res: ApiResponseLike): Promise<void> {
  if (req.method && req.method !== 'POST') {
    res.status(405).json({ error: 'Phương thức không được hỗ trợ.' });
    return;
  }

  try {
    const rawAuth = req.headers.authorization;
    const authHeader = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Vui lòng đăng nhập để sử dụng tính năng AI.' });
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      res.status(401).json({ error: 'Thiếu mã xác thực người dùng.' });
      return;
    }

    try {
      await verifyFirebaseIdToken(token);
    } catch (authErr) {
      console.warn('Auth verification failed on /api/gemini/parse-schedule:', authErr);
      res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.' });
      return;
    }

    const body = (typeof req.body === 'string' ? JSON.parse(req.body) : req.body) as { text?: unknown } | null;
    const rawText = body?.text;
    if (typeof rawText !== 'string' || !rawText.trim()) {
      res.status(400).json({ error: 'Vui lòng nhập nội dung lịch công tác để phân tích.' });
      return;
    }

    const text = rawText.trim();
    if (text.length > 10000) {
      res.status(400).json({ error: 'Nội dung quá dài (tối đa 10.000 ký tự).' });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(500).json({
        error: 'Chưa cấu hình GEMINI_API_KEY trên máy chủ. Vui lòng kiểm tra khóa API trong Settings > Secrets (hoặc Environment Variables trên Vercel).',
      });
      return;
    }

    const today = new Date().toISOString().split('T')[0];
    const prompt = `Hãy phân tích đoạn văn bản sau và trích xuất thông tin lịch công tác. 
      Văn bản: "${text}"
      Ngày hôm nay là: ${today}. Nếu văn bản nói "thứ hai tuần tới" hoặc "ngày mai", hãy tính toán ngày chính xác (định dạng YYYY-MM-DD).
      Nếu không có năm, dùng năm hiện tại.
      Các loại công việc (type) chỉ được chọn 1 trong: meeting, fieldwork, event, other.
      Độ ưu tiên (priority) chỉ được chọn 1 trong: low, medium, high.`;

    const responseSchema = {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING, description: 'Nội dung cuộc họp hoặc công việc' },
        date: { type: Type.STRING, description: 'Ngày diễn ra (YYYY-MM-DD)' },
        startTime: { type: Type.STRING, description: 'Giờ bắt đầu (HH:mm)' },
        location: { type: Type.STRING, description: 'Địa điểm' },
        host: { type: Type.STRING, description: 'Người chủ trì' },
        participants: { type: Type.STRING, description: 'Thành phần tham dự' },
        type: { type: Type.STRING, description: 'Phân loại: meeting, fieldwork, event, other' },
        priority: { type: Type.STRING, description: 'Độ ưu tiên: low, medium, high' },
      },
      required: ['title', 'date', 'startTime'],
    };

    const modelsToTry = ['gemini-4-hydrogen', 'gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
    let responseText = '';
    let lastError: unknown = null;

    for (let attempt = 0; attempt < modelsToTry.length; attempt++) {
      const model = modelsToTry[attempt];
      try {
        if (attempt > 0) {
          await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
        }
        const response = await ai.models.generateContent({
          model,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema,
          },
        });
        const candidate = response.text?.trim();
        if (candidate) {
          responseText = candidate;
          break;
        }
      } catch (err: unknown) {
        lastError = err;
        const errMsg = err instanceof Error ? err.message : String(err);
        const errStatus = (err as { status?: number })?.status;
        const isTransient =
          errStatus === 503 ||
          errStatus === 429 ||
          errMsg.includes('503') ||
          errMsg.includes('UNAVAILABLE') ||
          errMsg.includes('high demand');
        if (!isTransient && attempt === 0) {
          throw err;
        }
        console.warn(`Attempt ${attempt + 1} with ${model} failed:`, errMsg);
      }
    }

    if (!responseText) {
      if (lastError) throw lastError;
      res.status(500).json({ error: 'AI không trả về dữ liệu phân tích.' });
      return;
    }

    const cleanedText = responseText
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();

    const parsed = JSON.parse(cleanedText);
    res.json({ data: parsed });
  } catch (error: unknown) {
    const errObj = error as { status?: number; message?: string };
    console.error('Server Gemini API error:', error);
    const rawStatus = typeof errObj?.status === 'number' ? errObj.status : 500;
    const rawMsg = errObj?.message || 'Lỗi máy chủ khi xử lý AI.';
    // Map statuses intercepted by Nginx (403, 502, 503, 504) to safe JSON-preserving HTTP codes
    const status =
      rawStatus === 403 || rawStatus === 502 || rawStatus === 503 || rawStatus === 504 || rawStatus < 400 || rawStatus >= 600
        ? 500
        : rawStatus;

    let friendlyMessage = rawMsg;
    if (rawMsg.includes('503') || rawMsg.includes('UNAVAILABLE') || rawMsg.includes('high demand')) {
      friendlyMessage = 'Hệ thống AI đang quá tải tạm thời. Vui lòng thử bấm Phân tích lại sau vài giây.';
    } else if (rawMsg.includes('429') || rawMsg.includes('RESOURCE_EXHAUSTED')) {
      friendlyMessage = 'Đã vượt giới hạn lượt gọi AI tạm thời. Vui lòng thử lại sau ít phút.';
    } else if (rawMsg.includes('API_KEY_INVALID') || rawMsg.includes('PERMISSION_DENIED')) {
      friendlyMessage = 'Khóa API Gemini không hợp lệ hoặc bị từ chối quyền. Vui lòng kiểm tra lại trong Settings > Secrets.';
    }

    res.status(status).json({ error: friendlyMessage });
  }
}

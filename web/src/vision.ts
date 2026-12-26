/**
 * 零成本云端开源视觉识别客户端（对接 banju-relay POST /api/vision）：
 *   1) 上传前在浏览器端无损缩放至长边 <= 1080px JPEG（通常 80-220KB，省 60% token & 提速 2x）；
 *   2) 自动识别：
 *      - kind="chat"    ：微信/社交聊天截图，精准区分左白气泡（她）与右绿气泡（我）、表情/语音/时间；
 *      - kind="moments" ：朋友圈截图/生活照/自拍，提取画面具体细节并直出 3 条不油腻破冰话术；
 *   3) 未登录 / 断网 / 免费池暂满时返回 fallbackLocal=true，由 Composer 无感回退本地 OCR。
 */
import { authBase, loadAccount } from "./account";
import type { ChatMsg } from "./core/chatlog";

export interface VisionChatResult {
  ok: true;
  kind: "chat";
  contact_name: string;
  note: string;
  visual_summary?: string;
  mood_signal?: string;
  msgs: ChatMsg[];
  lines: string[];
  turns: string[];
  provider: string;
  cached?: boolean;
}

export interface VisionMomentsOpener {
  angle: string;
  text: string;
}

export interface VisionMomentsResult {
  ok: true;
  kind: "moments";
  caption: string;
  vibe: string;
  subtext?: string;
  details: string[];
  contact_name?: string;
  interests?: string[];
  comments?: VisionMomentsOpener[];
  openers: VisionMomentsOpener[];
  avoid?: string[];
  provider: string;
  cached?: boolean;
}

export interface VisionProfileResult {
  ok: true;
  kind: "profile";
  summary: string;
  findings: { item: string; observation: string; suggestion: string }[];
}

export interface VisionFailResult {
  ok: false;
  fallbackLocal: boolean;
  error: string;
}

export type VisionResult = VisionChatResult | VisionMomentsResult | VisionProfileResult | VisionFailResult;

/** 浏览器端把大图压缩到长边 <= 1080px 的 JPEG，既清晰可读文字又大幅减少带宽与 Token。 */
export function compressImageDataUrl(dataUrl: string, maxSide = 1080, quality = 0.82): Promise<string> {
  return new Promise((resolve) => {
    try {
      const img = new Image();
      img.onload = () => {
        try {
          const w0 = img.naturalWidth || img.width;
          const h0 = img.naturalHeight || img.height;
          if (!w0 || !h0) {
            resolve(dataUrl);
            return;
          }
          const scale = Math.min(1, maxSide / Math.max(w0, h0));
          const w = Math.max(1, Math.round(w0 * scale));
          const h = Math.max(1, Math.round(h0 * scale));
          const canvas = document.createElement("canvas");
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            resolve(dataUrl);
            return;
          }
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const out = canvas.toDataURL("image/jpeg", quality);
          resolve(out && out.length < dataUrl.length * 1.1 ? out : dataUrl);
        } catch {
          resolve(dataUrl);
        }
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    } catch {
      resolve(dataUrl);
    }
  });
}

export async function analyzeImageVision(
  rawDataUrl: string,
  hint: "auto" | "chat" | "moments" | "profile" = "auto",
): Promise<VisionResult> {
  const acct = loadAccount();
  const base = authBase();
  if (!acct?.code || !base) {
    return { ok: false, fallbackLocal: hint !== "profile", error: hint === "profile" ? "登录后可以体检朋友圈主页" : "未登录账号，切回本地识别" };
  }

  let compressed = await compressImageDataUrl(rawDataUrl, 1080, 0.82);
  if (compressed.length > 920_000) {
    compressed = await compressImageDataUrl(rawDataUrl, 860, 0.72);
  }
  if (compressed.length > 980_000) {
    return { ok: false, fallbackLocal: true, error: "图片压缩后仍过大，切回本地识别" };
  }

  try {
    const res = await fetch(`${base}/api/vision`, {
      method: "POST",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        "x-banju-token": acct.code,
      },
      body: JSON.stringify({ image: compressed, hint }),
      signal: AbortSignal.timeout(24_000),
    });
    const data = (await res.json().catch(() => null)) as
      | (VisionChatResult & { error?: string })
      | (VisionMomentsResult & { error?: string })
      | (VisionProfileResult & { error?: string })
      | { ok?: false; error?: string }
      | null;
    if (!res.ok || !data || !data.ok) {
      return {
        ok: false,
        fallbackLocal: res.status === 401 || res.status >= 500 || res.status === 429,
        error: data?.error || `云端视觉识别失败（${res.status}）`,
      };
    }
    return data;
  } catch {
    return { ok: false, fallbackLocal: hint !== "profile", error: hint === "profile" ? "朋友圈体检超时，请重试" : "云端视觉识别超时，切回本地识别" };
  }
}

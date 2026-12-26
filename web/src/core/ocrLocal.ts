import type { OcrResult } from "../types";
import { classifyWeChatChat, type WeChatFilterResult } from "./wechatFilter";

/**
 * 本地 OCR：PP-OCRv4（det + rec）直接跑在 onnxruntime-web 上。
 *
 * 为什么不再借 @gutenye/ocr-browser：它为了 DB 后处理（findContours / minAreaRect /
 * 透视变换）把 @techstark/opencv-js 整包引了进来——那是 10 MB 的 JS。聊天截图里的
 * 文字永远是横的，用不上旋转框和透视矫正；自己写连通域 + 外接矩形，一份代码几十 KB，
 * 识别质量在截图这种场景下没有差别（同一个 det / rec 模型，同一套后处理阈值）。
 *
 * 模型放在 public/ocr/ 里，跟着站点一起发，不依赖任何外部服务；
 * 只有用户真的贴了截图才会去拉这 24 MB 的模型与 wasm，平时不占带宽。
 *
 * 输出和 /api/ocr 同构，另外把每个文本框的横坐标用起来判断左右——
 * 左边是她，右边是我。这一点比让视觉模型「猜谁说的」可靠得多。
 *
 * 长截图会被切成几块分别识别：聊天截图动辄 5000px 高，整张丢进去
 * 会被等比缩到糊成一片，切块（首尾重叠 120px）才能把每一句都认出来。
 */

type Text = { text: string; box?: number[][] };

type Ort = typeof import("onnxruntime-web/wasm");

type Session = {
  run: (feeds: Record<string, unknown>) => Promise<Record<string, { data: Float32Array; dims: number[] }>>;
  inputNames: string[];
  outputNames: string[];
};

type Engine = {
  detect: (img: string) => Promise<{
    texts: Text[];
    resizedImageWidth: number;
    resizedImageHeight: number;
  }>;
};

let loading: Promise<Engine> | null = null;

const DET_PATH = "/ocr/ch_PP-OCRv4_det_infer.onnx";
const REC_PATH = "/ocr/ch_PP-OCRv4_rec_infer.onnx";
const DICT_PATH = "/ocr/ppocr_keys_v1.txt";

/** det 输入边长必须是 32 的倍数 */
const BASE = 32;
/** det 长边上限：比这更大只会更慢，见过的字不会多一个 */
const DET_MAX_SIDE = 960;
/** 单行识别的最宽输入，太长的行（整段没换行）截断反而更稳 */
const REC_MAX_W = 1600;
/** DB 输出二值化的阈值：低于它的像素不算文字 */
const DET_THRESH = 0.3;
/** 框外扩比例（DB 的 unclip_ratio），和 PaddleOCR 默认值一致 */
const UNCLIP = 1.5;
/** 单行最小尺寸，太小的是噪点 */
const MIN_SIDE = 3;
const MIN_BOX = 8;
/** 识别高度固定 48，宽度按比例 */
const REC_H = 48;
/** 一个字都没认出来的行（置信度均值过低）直接丢 */
const REC_MIN_MEAN = 0.5;

async function engine(): Promise<Engine> {
  if (!loading) {
    loading = (async () => {
      const ort: Ort = await import("onnxruntime-web/wasm");
      ort.env.wasm.numThreads = 1; // 不依赖 SharedArrayBuffer，省掉 COOP/COEP
      const [det, rec, dictText] = await Promise.all([
        ort.InferenceSession.create(DET_PATH),
        ort.InferenceSession.create(REC_PATH),
        fetch(DICT_PATH).then((r) => r.text()),
      ]);
      const dict = [...dictText.split("\n"), " "];
      const detSession = det as unknown as Session;
      const recSession = rec as unknown as Session;
      return {
        async detect(src: string) {
          const img = await loadImage(src);
          // 识别用的画布保持原分辨率（裁字用），det 再单独缩到 960 —— 直接拿
          // 1000×1500 去跑 det，wasm 单线程要三四秒；缩一半几乎不掉准确率。
          const workW = Math.max(1, img.naturalWidth || BASE);
          const workH = Math.max(1, img.naturalHeight || BASE);
          const canvas = document.createElement("canvas");
          canvas.width = workW;
          canvas.height = workH;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          if (!ctx) throw new Error("画布不可用");
          ctx.drawImage(img, 0, 0, workW, workH);

          const shrink = Math.min(1, DET_MAX_SIDE / Math.max(workW, workH));
          const inW = Math.max(BASE, Math.ceil((workW * shrink) / BASE) * BASE);
          const inH = Math.max(BASE, Math.ceil((workH * shrink) / BASE) * BASE);

          // ---- 1. 缩到 det 的输入尺寸，取像素 ----
          const detCanvas = document.createElement("canvas");
          detCanvas.width = inW;
          detCanvas.height = inH;
          const dctx = detCanvas.getContext("2d", { willReadFrequently: true });
          if (!dctx) throw new Error("画布不可用");
          dctx.imageSmoothingQuality = "high";
          dctx.drawImage(canvas, 0, 0, workW, workH, 0, 0, inW, inH);
          const px = dctx.getImageData(0, 0, inW, inH).data;

          // ---- 2. det 推理（BGR、/255，和 PaddleOCR 推理脚本一致）----
          const feed = new Float32Array(3 * inW * inH);
          const plane = inW * inH;
          for (let i = 0, p = 0; i < px.length; i += 4, p++) {
            feed[p] = px[i + 2] / 255; // B
            feed[plane + p] = px[i + 1] / 255; // G
            feed[2 * plane + p] = px[i] / 255; // R
          }
          const input = new ort.Tensor("float32", feed, [1, 3, inH, inW]);
          const out = await detSession.run({ [detSession.inputNames[0]]: input });
          const prob = out[detSession.outputNames[0]];
          const mapH = prob.dims[2];
          const mapW = prob.dims[3];

          // ---- 3. 连通域 → 外接矩形（替代 opencv 的 findContours + minAreaRect）----
          const boxes = connectedBoxes(prob.data, mapW, mapH);
          // det 空间 → 工作画布空间（裁字用原分辨率，识别更准）
          const sx = workW / mapW;
          const sy = workH / mapH;

          const texts: Text[] = [];
          for (const b of boxes) {
            // 外扩：area * unclip / perimeter，四个方向同时推
            const bw = b.x1 - b.x0;
            const bh = b.y1 - b.y0;
            const area = bw * bh;
            const per = 2 * (bw + bh);
            const grow = per > 0 ? (area * UNCLIP) / per : 0;
            const x0 = clamp(Math.floor(b.x0 * sx - grow * sx), 0, workW);
            const x1 = clamp(Math.ceil(b.x1 * sx + grow * sx), 0, workW);
            const y0 = clamp(Math.floor(b.y0 * sy - grow * sy), 0, workH);
            const y1 = clamp(Math.ceil(b.y1 * sy + grow * sy), 0, workH);
            if (x1 - x0 < MIN_BOX || y1 - y0 < MIN_BOX) continue;

            const text = await readLine(ort, recSession, dict, canvas, x0, y0, x1 - x0, y1 - y0);
            if (!text) continue;
            texts.push({
              text,
              box: [
                [x0, y0],
                [x1, y0],
                [x1, y1],
                [x0, y1],
              ],
            });
          }
          // 从上到下、从左到右，后面 mergeBubbles 依赖这个顺序
          texts.sort((a, b) => (a.box![0][1] - b.box![0][1]) || (a.box![0][0] - b.box![0][0]));
          return { texts, resizedImageWidth: workW, resizedImageHeight: workH };
        },
      };
    })().catch((e) => {
      loading = null;
      throw e;
    });
  }
  return loading as Promise<Engine>;
}

/** 单行识别：裁出来 → 高 48 → CTC 解码 */
async function readLine(
  ort: Ort,
  session: Session,
  dict: string[],
  src: HTMLCanvasElement,
  x: number,
  y: number,
  w: number,
  h: number,
): Promise<string> {
  const outW = Math.min(REC_MAX_W, Math.max(REC_H, Math.round((REC_H * w) / Math.max(1, h))));
  const line = document.createElement("canvas");
  line.width = outW;
  line.height = REC_H;
  const lctx = line.getContext("2d", { willReadFrequently: true });
  if (!lctx) return "";
  lctx.imageSmoothingQuality = "high";
  lctx.drawImage(src, x, y, w, h, 0, 0, outW, REC_H);
  const px = lctx.getImageData(0, 0, outW, REC_H).data;

  const feed = new Float32Array(3 * outW * REC_H);
  const plane = outW * REC_H;
  for (let i = 0, p = 0; i < px.length; i += 4, p++) {
    feed[p] = px[i + 2] / 255;
    feed[plane + p] = px[i + 1] / 255;
    feed[2 * plane + p] = px[i] / 255;
  }
  const input = new ort.Tensor("float32", feed, [1, 3, REC_H, outW]);
  const got = await session.run({ [session.inputNames[0]]: input });
  const out = got[session.outputNames[0]];
  const steps = out.dims[1];
  const classes = out.dims[2];
  const data = out.data;

  let text = "";
  let sum = 0;
  let n = 0;
  let prev = 0;
  for (let t = 0; t < steps; t++) {
    let best = 0;
    let bestIdx = 0;
    for (let c = 0; c < classes; c++) {
      const v = data[t * classes + c];
      if (v > best) {
        best = v;
        bestIdx = c;
      }
    }
    if (bestIdx !== 0 && bestIdx !== prev) {
      const ch = dict[bestIdx - 1];
      if (ch !== undefined) {
        text += ch;
        sum += best;
        n += 1;
      }
    }
    prev = bestIdx;
  }
  if (!text.trim()) return "";
  const mean = n ? sum / n : 0;
  return mean >= REC_MIN_MEAN ? text.trim() : "";
}

/**
 * 二值掩码上的 8 连通域，返回每个连通块的外接矩形。
 *
 * 为什么不用扫描线合并：聊天截图里同一行的字之间有间距，DB 的概率图通常
 * 已经把一行连成一片；万一断开，后面的 mergeBubbles 会按「同一侧、行距极近」
 * 再拼回去，所以这里保守地按连通块给框就好。
 */
function connectedBoxes(
  probs: Float32Array,
  w: number,
  h: number,
): { x0: number; y0: number; x1: number; y1: number }[] {
  const seen = new Uint8Array(w * h);
  const out: { x0: number; y0: number; x1: number; y1: number }[] = [];
  const stack: number[] = [];
  for (let start = 0; start < probs.length; start++) {
    if (seen[start] || probs[start] <= DET_THRESH) continue;
    let x0 = w;
    let y0 = h;
    let x1 = 0;
    let y1 = 0;
    stack.length = 0;
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const idx = stack.pop() as number;
      const x = idx % w;
      const y = (idx - x) / w;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      // 8 邻域
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const ni = ny * w + nx;
          if (seen[ni] || probs[ni] <= DET_THRESH) continue;
          seen[ni] = 1;
          stack.push(ni);
        }
      }
    }
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    if (bw < MIN_SIDE || bh < MIN_SIDE) continue;
    out.push({ x0, y0, x1, y1 });
  }
  return out;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(n, max));
}

const NOISE =
  /^(已读|未读|送达|撤回|撤回了一条消息|你撤回了一条消息|昨天.*|今天.*|前天.*|星期[一二三四五六日天].*|周[一二三四五六日天]\s*\d{1,2}[:：]\d{2}|上午.*|下午.*|晚上.*|凌晨.*|\d{1,2}[:：]\d{2}(?::\d{2})?|\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?.*|\d{1,2}[-/月]\d{1,2}日?.*|\d+分钟前|\d+小时前|.*km.*|与.{0,12}对话|请输入消息.*|发消息.*|发送|表情|更多|图片|拍摄|相册|语音|语音输入|按住\s*说话|语音\s*\d+["”']?|转账|所在位置|位置|红包|消息|动态|附近|首页|我的|私信|中国移动|中国联通|中国电信|5G|4G|Wi-?Fi|WLAN|\d{1,3}%|返回|<|\.{3}|…|\d+)$/i;

type BubbleColor = "me_colored" | "neutral" | "unknown";

/**
 * 采样文本框四周极近像素（气泡背景色），判断是不是「我」发的彩色气泡：
 * - 微信浅色绿气泡 (#95EC69) / 深色绿气泡 (#3EB575 / #28B561)：G 明显高于 R、B
 * - 抖音 / 小红书 / QQ 右侧蓝色/粉红/紫色高饱和气泡：chroma >= 42 且非中性灰白
 * 这解决了全宽多行气泡中心落在画面正中（cx ≈ 0.50）时靠坐标分不清左右的顽疾。
 */
function sampleBubbleColor(
  ctx: CanvasRenderingContext2D,
  box: number[][] | undefined,
  w: number,
  h: number,
): BubbleColor {
  if (!box || !box.length) return "unknown";
  const xs = box.map((p) => p[0]);
  const ys = box.map((p) => p[1]);
  const x0 = Math.max(0, Math.min(...xs));
  const x1 = Math.min(w - 1, Math.max(...xs));
  const y0 = Math.max(0, Math.min(...ys));
  const y1 = Math.min(h - 1, Math.max(...ys));
  const bw = x1 - x0;
  const bh = y1 - y0;
  if (bw < 6 || bh < 6) return "unknown";

  const pts: [number, number][] = [
    [clamp(Math.round(x0 - 4), 0, w - 1), clamp(Math.round((y0 + y1) / 2), 0, h - 1)],
    [clamp(Math.round(x1 + 4), 0, w - 1), clamp(Math.round((y0 + y1) / 2), 0, h - 1)],
    [clamp(Math.round(x0 + bw * 0.2), 0, w - 1), clamp(Math.round(y0 - 3), 0, h - 1)],
    [clamp(Math.round(x0 + bw * 0.5), 0, w - 1), clamp(Math.round(y0 - 3), 0, h - 1)],
    [clamp(Math.round(x0 + bw * 0.8), 0, w - 1), clamp(Math.round(y0 - 3), 0, h - 1)],
    [clamp(Math.round(x0 + bw * 0.2), 0, w - 1), clamp(Math.round(y1 + 3), 0, h - 1)],
    [clamp(Math.round(x0 + bw * 0.5), 0, w - 1), clamp(Math.round(y1 + 3), 0, h - 1)],
    [clamp(Math.round(x0 + bw * 0.8), 0, w - 1), clamp(Math.round(y1 + 3), 0, h - 1)],
  ];

  let colored = 0;
  let neutral = 0;
  for (const [px, py] of pts) {
    const d = ctx.getImageData(px, py, 1, 1).data;
    const r = d[0];
    const g = d[1];
    const b = d[2];
    const maxc = Math.max(r, g, b);
    const minc = Math.min(r, g, b);
    const chroma = maxc - minc;
    // 微信绿气泡（浅色/深色模式均覆盖）
    const isWeChatGreen = g - r >= 18 && g - b >= 18 && g >= 105;
    // 抖音/QQ/小红书高饱和蓝/粉/紫「我」气泡
    const isVividMe = chroma >= 48 && (b - r >= 24 || r - g >= 35);
    if (isWeChatGreen || isVividMe) {
      colored += 1;
    } else if (chroma <= 22) {
      neutral += 1;
    }
  }
  if (colored >= 3) return "me_colored";
  if (neutral >= 5) return "neutral";
  return "unknown";
}

/**
 * 双信号融合判定左右（谁说的）：
 * 1. 先看气泡底色：绿色/高饱和彩色气泡 = 「我」；
 * 2. 再看左右边距不对称性（而不是只看中心 cx，彻底解决长气泡 cx≈0.5 被误删的问题）；
 * 3. 严格居中且两侧留白都超过 26% 的短行（时间戳/系统灰条）返回 "" 过滤。
 */
export function classifyBubbleSide(
  x0: number,
  x1: number,
  width: number,
  color: BubbleColor = "unknown",
): "她" | "我" | "" {
  const leftRatio = x0 / Math.max(1, width);
  const rightRatio = (width - x1) / Math.max(1, width);
  const cx = (x0 + x1) / 2 / Math.max(1, width);

  // 明显居中的窄条（时间戳 / 系统提示）：两侧留白都 > 26% 且几乎对称
  if (
    color !== "me_colored" &&
    leftRatio > 0.26 &&
    rightRatio > 0.26 &&
    Math.abs(leftRatio - rightRatio) < 0.07
  ) {
    return "";
  }

  // 信号 1：气泡底色直接命中「我」
  if (color === "me_colored") return "我";

  // 信号 2：靠边不对称判定
  if (leftRatio < 0.28 && rightRatio > leftRatio + 0.04) return "她";
  if (rightRatio < 0.28 && leftRatio > rightRatio + 0.04) return "我";

  // 信号 3：铺满整行的长气泡（两侧都很贴边）且底色为白/深灰中性色 → 微信里中性色长气泡是「她」
  if (leftRatio < 0.26 && rightRatio < 0.26) {
    if (color === "neutral") return "她";
    return leftRatio <= rightRatio ? "她" : "我";
  }

  if (cx < 0.45) return "她";
  if (cx > 0.55) return "我";
  return "";
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("图片解码失败"));
    img.src = src;
  });
}

const MAX_WIDTH = 1000; // 再宽也不会更准，只会更慢
const CHUNK = 1500; // 单次识别的高度
const OVERLAP = 120; // 相邻两块的纵向重叠

type Row = {
  text: string;
  x0: number;
  x1: number;
  y: number;
  h: number;
  side: "她" | "我" | "";
  color: BubbleColor;
};

async function readRows(dataUrl: string): Promise<{ rows: Row[]; total: number; width: number }> {
  const ocr = await engine();
  const img = await loadImage(dataUrl);
  const scale = Math.min(1, MAX_WIDTH / (img.naturalWidth || MAX_WIDTH));
  const w = Math.max(1, Math.round(img.naturalWidth * scale));
  const h = Math.max(1, Math.round(img.naturalHeight * scale));

  const full = document.createElement("canvas");
  full.width = w;
  full.height = h;
  const fctx = full.getContext("2d", { willReadFrequently: true });
  if (!fctx) throw new Error("画布不可用");
  fctx.drawImage(img, 0, 0, w, h);

  const tops: number[] = [];
  if (h <= CHUNK * 1.15) {
    tops.push(0);
  } else {
    for (let y = 0; y < h; y += CHUNK - OVERLAP) tops.push(y);
  }

  const rows: Row[] = [];
  for (const top of tops) {
    const hh = Math.min(CHUNK, h - top);
    const piece = document.createElement("canvas");
    piece.width = w;
    piece.height = hh;
    const pctx = piece.getContext("2d", { willReadFrequently: true });
    if (!pctx) throw new Error("画布不可用");
    pctx.drawImage(full, 0, top, w, hh, 0, 0, w, hh);

    const got = await ocr.detect(piece.toDataURL("image/jpeg", 0.92));
    // 识别内部把高度对齐到了 32 的倍数，坐标要换回这一块的像素
    const ry = hh / (got.resizedImageHeight || hh);
    const rx = w / (got.resizedImageWidth || w);
    for (const t of got.texts) {
      const text = (t.text || "").trim();
      if (!text) continue;
      // 框的坐标是「识别用的那一版尺寸」，换回这一块的像素
      const box = t.box ? t.box.map((p) => [p[0] * rx, p[1] * ry]) : undefined;
      const xs = (box ?? []).map((p) => p[0]);
      const ys = (box ?? []).map((p) => p[1]);
      const x0 = xs.length ? Math.min(...xs) : 0;
      const x1 = xs.length ? Math.max(...xs) : w;
      const y0 = ys.length ? Math.min(...ys) : 0;
      const y1 = ys.length ? Math.max(...ys) : 0;
      const color = sampleBubbleColor(pctx, box, w, hh);
      rows.push({
        text,
        x0,
        x1,
        y: top + y0,
        h: Math.max(1, y1 - y0),
        side: classifyBubbleSide(x0, x1, w, color),
        color,
      });
    }
    if (top + hh >= h) break;
  }

  rows.sort((a, b) => a.y - b.y);
  // 重叠区会被认两遍：同一行文字、纵向挨得很近，只留一个
  const kept: Row[] = [];
  for (const r of rows) {
    const dup = kept.some(
      (k) => k.text === r.text && Math.abs(k.y - r.y) < Math.max(24, r.h),
    );
    if (!dup) kept.push(r);
  }
  return { rows: kept, total: h, width: w };
}

/**
 * 同一气泡的折行合并：
 * - 微信多行气泡行距通常在 0.45~0.85 倍字高（老阈值 0.35 太小会把一句拆成两句）；
 * - 关键修复：右侧「我」的多行气泡，最后一行若很短（左对齐在气泡内左边），坐标会偏左；
 *   只要纵向紧贴上一行、左边距对齐（|r.x0 - last.x0| < 8% 宽）或底色同属彩色气泡，就继承上一行归属并合并！
 */
function mergeBubbles(rows: Row[], width: number): { side: "她" | "我"; text: string }[] {
  const out: { side: "她" | "我"; text: string }[] = [];
  let last: Row | null = null;
  for (const r of rows) {
    if (last && last.side) {
      const gap = r.y - (last.y + last.h);
      const maxGap = Math.max(8, Math.max(r.h, last.h) * 0.88);
      const leftAligned = Math.abs(r.x0 - last.x0) < width * 0.08;
      const sameColor = r.color === last.color && r.color !== "unknown";
      const sameSide = r.side === last.side;
      if (gap >= -last.h * 0.35 && gap <= maxGap && (sameSide || (leftAligned && (sameColor || r.color === "unknown")))) {
        out[out.length - 1].text += r.text;
        last = { ...r, side: last.side, x0: Math.min(last.x0, r.x0) };
        continue;
      }
    }
    if (!r.side) continue;
    out.push({ side: r.side, text: r.text });
    last = r;
  }
  return out;
}

export async function ocrLocal(dataUrl: string): Promise<OcrResult> {
  const { rows: raw, total, width } = await readRows(dataUrl);
  // 仅当纵横比像完整手机截屏（高 > 1.55 * 宽）时，才掐掉顶部状态栏与底部输入栏；
  // PC 微信裁剪区域已经去掉了标题栏和输入框，避免误切首尾消息！
  const isFullPhone = total / Math.max(1, width) > 1.55;
  const topCut = isFullPhone ? total * 0.045 : total * 0.01;
  const botCut = isFullPhone ? total * 0.935 : total * 0.99;

  const rows = raw
    .filter((r) => r.text && !NOISE.test(r.text))
    .filter((r) => r.y > topCut && r.y < botCut)
    // 手机截屏顶部的居中短行是联系人名字/「返回」标题，不是消息
    .filter((r) => !(isFullPhone && r.side === "" && r.y < total * 0.12 && r.text.length <= 12));

  const bubbles = mergeBubbles(rows, width);

  return {
    ok: bubbles.length > 0,
    source: "本地识别",
    lines: rows.map((r) => r.text),
    turns: bubbles.map((b) => `${b.side}：${b.text}`),
    msgs: bubbles.map((b) => ({ side: b.side, text: b.text })),
    notes: [
      `本地 PP-OCRv4，识别 ${rows.length} 行，整理出 ${bubbles.length} 条消息`,
      raw.length !== rows.length ? `丢弃边缘/时间戳 ${raw.length - rows.length} 行` : "",
    ].filter(Boolean),
    dropped: rows.filter((r) => !r.side).map((r) => r.text),
    provider: "local-ppocr",
  };
}

export interface SidebarContactItem {
  name: string;
  preview: string;
  verdict: WeChatFilterResult;
}

const SIDEBAR_TIME_RE =
  /^(?:昨天|前天|刚刚|星期[一二三四五六日天]|周[一二三四五六日天]|(?:上午|下午|晚上|凌晨|早上|中午)?\s*\d{1,2}[:：]\d{2}|\d{2,4}[/-]\d{1,2}[/-]\d{1,2}|\d{1,2}月\d{1,2}日|\d{1,2}\/\d{1,2})$/;
const SIDEBAR_NOISE_RE =
  /^(?:搜索|发起群聊|通讯录|收藏|聊天文件|朋友圈|视频号|看一看|搜一搜|小程序面板|手机|更多|置顶|免打扰|未读|\+|\d+|99\+?|\[(?:图片|语音|视频|表情|动画表情|文件|链接|小程序|红包|转账|语音通话|视频通话|聊天记录|位置|名片)\])$/;
const SIDEBAR_GROUP_PREVIEW_RE =
  /^(?:\[\d+条\]\s*)?(?:\[有人@我\]|\[有全体消息\]|\[群公告\]|\[草稿\]|[^\s:：]{1,12}[:：]\s*\S)/;
const SIDEBAR_MSG_LIKE_RE =
  /^(?:\[[^\]]+\]|你撤回了一条消息|对方已|已收款|收到|好的|嗯+|哦+|哈+|行吧|谢谢|晚安|早安|在吗|没事|ok|OK)|[，。？！?!,、；;]/;

/**
 * 专门解析 PC 微信左侧会话列表截图（利用 2D 坐标将每个条目的「上行联系人名 + 下行消息预览」配对，
 * 避免把消息预览和右侧时间误当成联系人，并用名称 + 预览正文联合过滤群聊/公众号/服务号/企业微信）。
 */
export async function ocrWeChatContactList(
  dataUrl: string,
): Promise<{ contacts: SidebarContactItem[]; filteredCount: number }> {
  const { rows: raw, total, width } = await readRows(dataUrl);
  if (!raw.length) return { contacts: [], filteredCount: 0 };

  // 去掉顶部的搜索栏和右侧时间戳小框
  const topSkip = Math.min(40, total * 0.04);
  const candidates = raw
    .filter((r) => {
      const txt = r.text.trim();
      if (!txt || r.y < topSkip) return false;
      if (SIDEBAR_TIME_RE.test(txt)) return false;
      // 右半侧偏右且较短的通常是时间/未读数角标
      if (r.x0 > width * 0.62 && txt.length <= 10) return false;
      return true;
    })
    .sort((a, b) => a.y - b.y || a.x0 - b.x0);

  // 合并同一水平行（y 中心差 < 0.55 * h），只保留左侧文字（右侧通常是时间）
  const lines: { y: number; h: number; x0: number; text: string }[] = [];
  for (const r of candidates) {
    const cy = r.y + r.h / 2;
    const prev = lines[lines.length - 1];
    if (prev && Math.abs(cy - (prev.y + prev.h / 2)) < Math.max(prev.h, r.h) * 0.55) {
      if (r.x0 < width * 0.58 && !SIDEBAR_TIME_RE.test(r.text.trim())) {
        prev.text = `${prev.text} ${r.text.trim()}`.trim();
      }
      continue;
    }
    lines.push({ y: r.y, h: r.h, x0: r.x0, text: r.text.trim() });
  }

  // 在 PC 微信侧栏里，同一会话的「名称（上行）」与「最后消息预览（下行）」间距较近，
  // 而相邻两个会话行之间有明显头像行高间隔。按相邻行距自动聚成 (name, preview) 对。
  const contacts: SidebarContactItem[] = [];
  const seen = new Set<string>();
  let filteredCount = 0;

  let i = 0;
  while (i < lines.length) {
    const cur = lines[i];
    const next = lines[i + 1];
    let preview = "";
    const gap = next ? next.y - (cur.y + cur.h) : Infinity;
    // 同一联系人卡片内：下行距通常在 0 ~ 1.85 倍字高之间，且不大于 30px
    const isPairedPreview =
      Boolean(next) &&
      gap >= -4 &&
      gap <= Math.max(26, cur.h * 1.85) &&
      // 若再下一行紧贴着 next（三行连在一起），保守看间距更小的作为一组
      (!(lines[i + 2] && lines[i + 2].y - (next.y + next.h) < gap * 0.6));

    if (isPairedPreview && next) {
      preview = next.text;
      i += 2;
    } else {
      i += 1;
    }

    const name = cur.text
      .replace(/\s+(?:昨天|前天|星期[一二三四五六日天]|周[一二三四五六日天]|\d{1,2}[:：]\d{2}|\d{1,2}\/\d{1,2}).*$/, "")
      .replace(/\s+/g, " ")
      .trim();

    if (!name || name.length < 1 || name.length > 20) continue;
    if (SIDEBAR_NOISE_RE.test(name) || SIDEBAR_TIME_RE.test(name)) continue;
    // 没配对到下行预览且长得像消息句子的，直接当噪声跳过
    if (!preview && SIDEBAR_MSG_LIKE_RE.test(name)) continue;
    if (/[，。？！?!；;]/.test(name)) continue;
    if (seen.has(name)) continue;
    seen.add(name);

    let verdict = classifyWeChatChat(name, preview ? [preview] : []);
    // 微信侧栏群聊预览特有格式：「张三: 晚上吃啥」「[5条] 李四: [图片]」「[有人@我]」
    if (!verdict.blocked && preview && SIDEBAR_GROUP_PREVIEW_RE.test(preview)) {
      verdict = {
        blocked: true,
        category: "group",
        label: "群聊",
        reason: `侧栏消息预览呈群聊多人格式（「${preview.slice(0, 18)}」）`,
        title: name,
      };
    }
    if (verdict.blocked) filteredCount += 1;
    contacts.push({ name, preview, verdict });
    if (contacts.length >= 24) break;
  }

  return { contacts, filteredCount };
}

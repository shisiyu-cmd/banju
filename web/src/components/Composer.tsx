import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  MODES, SUBS, TONES, type ChatMode, type ChatSub, type ModePrefs, type TonePick,
} from "../core/mode";
import type { Api } from "../api";
import type { OcrResult } from "../types";
// 本地 OCR 那条链（onnxruntime + opencv 的 DB 后处理）值得单独一个 chunk：
// 十几 MB 的东西不该跟着首屏一起下载，只有真的贴了截图才去拉。
// 这里只留类型，运行时的模块在 runOcr 里动态 import。
import type { ocrLocal as OcrLocalFn } from "../core/ocrLocal";
import { parseTurns, type ChatMsg } from "../core/chatlog";
import { ingest, KIND_LABEL } from "../core/ingest";
import { NOW_DOING_PRESETS } from "../core/me";
import { analyzeImageVision, type VisionMomentsResult, type VisionProfileResult } from "../vision";

const SOURCE_LABEL: Record<string, string> = {
  auto: "自动识别",
  wechat: "微信",
  chat: "抖音 / 小红书",
  plain: "纯文本",
};

// 触摸设备（手机）上输入框只占一两行：占位文案太长会把输入区撑到 89px，
// 正文被挤掉一大截。桌面再给完整的说明。
// `?touch=1` 是给调试用的：桌面浏览器也能看到手机的「相册 / 拍照」分流。
const COMPACT =
  typeof window !== "undefined" &&
  (window.matchMedia("(pointer: coarse)").matches ||
    new URLSearchParams(window.location.search).has("touch"));

export interface ComposerProps {
  api: Api;
  busy: boolean;
  /** 断网：能打字、能改草稿，但这一轮判断发不出去（服务端才算得了） */
  offline?: boolean;
  conv: string;
  memorySaved: boolean;
  hint: string;
  /** draft：用户自己写好的那句，生成时按「保留意思只改自然」处理 */
  onSend: (text: string, context: string[], draft?: string) => void;
  /** 截图里认出整段对话：交给上层去重、入库、判断最后一句（附表情包/画面情绪摘要） */
  onImportChat?: (msgs: ChatMsg[], meta?: { contact_name: string; note: string; visual_summary?: string; mood_signal?: string }) => void;
  onMoments?: (result: VisionMomentsResult, source: string) => void;
  onDraftReview: (draft: string) => void;
  pendingAction?: ReactNode;
  onClear: () => void;
  /** 外部往里塞一句话（点示例、重试时用） */
  seed?: { text: string; nonce: number } | null;
  /** 显式分型与语气：用户点过的以他为准，没点就是自动 */
  modePrefs: ModePrefs;
  onModePrefs: (next: ModePrefs) => void;
  /** 推断出来的分型，自动档时显示给用户看 */
  autoMode?: { mode: ChatMode; sub: ChatSub } | null;
  /** 长列表往回翻时，在输入区上方显示「回到底部」 */
  showJump?: boolean;
  onJumpBottom?: () => void;
  /**
   * 一体输入：不用先选模式。认得出是提问（怎么回 / 要不要 / 什么意思 / 带问号）
   * 就走教练，否则当成她那句话去判断、写话术。
   */
  onAsk: (question: string) => void;
  /** 问答进行中：按钮文案与禁用跟着它走 */
  askBusy?: boolean;
  /** 追问目标：点卡片「追问」后带上这一轮，显示成一个小条 */
  askChip?: string | null;
  onClearAskChip?: () => void;
  /** 此刻真实状态（1 秒轻点注入，解决聊我时硬编活动的问题） */
  nowDoing?: string;
  onNowDoingChange?: (v: string) => void;
  /** 强势进攻模式开关：打开后首轮话术默认带强势主导推进 */
  aggressiveMode?: boolean;
  onToggleAggressive?: () => void;
  /** 打开右侧检查器的「她的档案」Tab（不再把 9 宫格塞在输入框里） */
  onOpenProfile?: () => void;
}

export function Composer({
  api: _api,
  busy,
  offline,
  conv,
  memorySaved,
  modePrefs,
  onModePrefs,
  autoMode,
  hint,
  onSend,
  onImportChat,
  onMoments,
  onDraftReview,
  pendingAction,
  onClear,
  seed,
  showJump,
  onJumpBottom,
  onAsk,
  askBusy,
  askChip,
  onClearAskChip,
  nowDoing = "",
  onNowDoingChange,
  aggressiveMode = false,
  onToggleAggressive,
  onOpenProfile,
}: ComposerProps) {
  const [text, setText] = useState("");
  // 截图识别只留一个来源标签：文字已经进 text，统一由 ingest 处理
  const [ocrBy, setOcrBy] = useState<string | null>(null);
  const [source, setSource] = useState("auto");
  const [forceAlternate, setForceAlternate] = useState(false);
  // "auto" 表示按输入内容自动切换「回她的话 / 问教练」；手动点选后仅锁定当前这一条，清空/发完自动恢复自动切换
  const [manualMode, setManualMode] = useState<"auto" | "reply" | "ask">("auto");
  const [asDraft, setAsDraft] = useState(false);
  // 输入归一在本地算：一句话 / 整段记录 / 她的话+我的草稿 / 一个提问。
  const ing = useMemo(
    () => ingest(text, source as never, { forceAlternate }),
    [text, source, forceAlternate],
  );
  useEffect(() => {
    if (!text.trim()) {
      setForceAlternate(false);
      setManualMode("auto");
    }
  }, [text]);
  // 若用户在空框先点过「问教练」，随后粘进来一整段带说话人的微信记录，自动切回「回她的话」
  useEffect(() => {
    if (manualMode === "ask" && ing.kind === "transcript") {
      setManualMode("auto");
    }
  }, [manualMode, ing.kind]);
  const [useAsContext, setUseAsContext] = useState(true);
  // 可选微调浮层（替代底部一排按钮）：默认全自动识别，需要时轻点 Sliders 展开
  const [tuneOpen, setTuneOpen] = useState(false);
  const tuneButtonRef = useRef<HTMLButtonElement>(null);
  const [customNow, setCustomNow] = useState(nowDoing);
  useEffect(() => {
    setCustomNow(nowDoing);
  }, [nowDoing]);
  const hasOverrides =
    Boolean(nowDoing) || modePrefs.tone !== "auto" || modePrefs.mode !== null || source !== "auto";
  const innerRef = useRef<HTMLDivElement>(null);
  // 保留与底栏等高的滚动余量，长草稿、标签换行时末条也能完全露出。
  useLayoutEffect(() => {
    const dock = innerRef.current?.parentElement;
    const workspace = dock?.closest<HTMLElement>(".workspace");
    if (!dock || !workspace) return;
    const transcript = workspace.querySelector(".transcript");
    const measure = () => {
      const pinned = transcript && transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight <= 64;
      workspace.style.setProperty("--dock-h", dock.offsetHeight + "px");
      if (pinned) transcript.scrollTop = transcript.scrollHeight;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(dock);
    return () => {
      observer.disconnect();
      workspace.style.removeProperty("--dock-h");
    };
  }, []);
  const [pasting, setPasting] = useState(false);
  const [thumb, setThumb] = useState<string | null>(null);
  const [ocrErr, setOcrErr] = useState<string | null>(null);
  const [momentsCard, setMomentsCard] = useState<VisionMomentsResult | null>(null);
  const [profileReview, setProfileReview] = useState<VisionProfileResult | null>(null);
  const [copiedOpener, setCopiedOpener] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const attachButtonRef = useRef<HTMLButtonElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const momentsFileRef = useRef<HTMLInputElement>(null);
  const camRef = useRef<HTMLInputElement>(null);
  const profileFileRef = useRef<HTMLInputElement>(null);
  const ocrInFlight = useRef(false);
  const activeConv = useRef(conv);
  useEffect(() => { activeConv.current = conv; }, [conv]);
  // 手机上「上传截图」先问一句：相册还是拍照。桌面直接开文件选择。
  const [attachMenu, setAttachMenu] = useState(false);

  useEffect(() => {
    if (!seed || !seed.text) return;
    setText(seed.text);
    setManualMode("auto");
    setAsDraft(false);
    setOcrBy(null);
    setThumb(null);
    setOcrErr(null);
    requestAnimationFrame(() => taRef.current?.focus());
  }, [seed]);

  useEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = Math.min(el.scrollHeight, 180) + "px";
  }, [text]);

  // 点了某一轮的「追问」：光标直接落到输入框，接着问就行
  useEffect(() => {
    if (!askChip) return;
    requestAnimationFrame(() => taRef.current?.focus());
  }, [askChip]);

  // 所有轻量浮层共用一套退出逻辑：点外面、Esc 都能收起。
  useEffect(() => {
    if (!tuneOpen && !attachMenu) return;
    function closeMenus() {
      setTuneOpen(false);
      setAttachMenu(false);
    }
    function onPointerDown(e: PointerEvent) {
      const target = e.target;
      if (target instanceof Element && target.closest(".composer-tune-wrap,.attach,.attach-row")) return;
      closeMenus();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      const wasTune = tuneOpen;
      closeMenus();
      if (wasTune) tuneButtonRef.current?.focus();
      e.stopPropagation();
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [tuneOpen, attachMenu]);

  /**
   * 截图 / 照片 → 视觉识别 → 聊天截图直入多轮上下文 / 朋友圈照片直出 3 条破冰话术。
   *
   * 优先走零成本云端开源视觉小模型（智谱 GLM-4V-Flash → Groq Llama-4-Scout），
   * 未登录/断网/通道暂满时无感回退浏览器本地 PP-OCRv4。
   */
  const runOcr = useCallback(
    (dataUrl: string, hint: "auto" | "chat" | "moments" | "profile" = "auto") => {
      if (ocrInFlight.current) return;
      ocrInFlight.current = true;
      setAttachMenu(false);
      setOcrErr(null);
      setMomentsCard(null);
      setProfileReview(null);
      setCopiedOpener(null);
      setThumb(dataUrl);
      setPasting(true);
      void (async () => {
        try {
          // 1) 优先走零成本云端开源多模态视觉识别（精准分左右气泡 + 读表情/时间 + 朋友圈破冰）
          if (!offline) {
            const vis = await analyzeImageVision(dataUrl, hint);
            if (activeConv.current !== conv) return;
            if (hint === "profile") {
              if (vis.ok && vis.kind === "profile") setProfileReview(vis);
              else setOcrErr(vis.ok ? "请上传清晰的朋友圈主页截图" : vis.error);
              return;
            }
            if (vis.ok && vis.kind !== "profile") {
              setOcrBy(vis.provider || "视觉直读");
              if (vis.kind === "moments") {
                setMomentsCard(vis);
                onMoments?.(vis, conv);
                return;
              }
              if (vis.kind === "chat") {
                const msgs = vis.msgs?.length ? vis.msgs : parseTurns(vis.turns ?? []);
                if (onImportChat && msgs.length) {
                  onImportChat(msgs, vis);
                  setText("");
                  setThumb(null);
                  return;
                }
                if (vis.turns?.length) {
                  setText(vis.turns.join("\n"));
                  setSource("auto");
                  return;
                }
              }
            } else if (!vis.ok && !vis.fallbackLocal) {
              setOcrErr(vis.error);
              return;
            }
          }
          if (hint === "profile") {
            setOcrErr("联网后再体检朋友圈主页");
            return;
          }

          // 2) 未登录 / 断网 / 云端暂忙：无缝回退本地 PP-OCRv4
          let got: OcrResult | null = null;
          try {
            const mod = (await import("../core/ocrLocal")) as { ocrLocal: typeof OcrLocalFn };
            const local = await mod.ocrLocal(dataUrl);
            if (local.lines.length) got = local;
          } catch {
            got = null;
          }
          if (activeConv.current !== conv) return;
          if (!got) {
            setOcrErr("未识别出清晰文字：登录后支持云端视觉直读聊天截图与朋友圈照片");
            return;
          }
          if (!got.lines || got.lines.length === 0) {
            setOcrErr("图里没读出对话，换一张清晰点的试试");
            return;
          }
          setOcrBy(got.provider ?? "本地识别");
          const msgs = got.msgs?.length ? got.msgs : parseTurns(got.turns ?? []);
          if (onImportChat && msgs.length) {
            onImportChat(msgs);
            setText("");
            setThumb(null);
            return;
          }
          setText(got.lines.join("\n"));
          setSource("auto");
        } catch (e) {
          setOcrErr(e instanceof Error ? e.message : "识别失败");
        } finally {
          ocrInFlight.current = false;
          setPasting(false);
        }
      })();
    },
    [conv, offline, onImportChat, onMoments],
  );

  function readFile(file: File | null | undefined, hint: "auto" | "chat" | "moments" | "profile" = "auto") {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setOcrErr("只支持图片文件");
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      setOcrErr("图片太大了（上限 12MB），换小一点的试试");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => runOcr(String(reader.result || ""), hint);
    reader.readAsDataURL(file);
  }

  // 这一句会被送去哪：默认自动识别（提问或追问→问教练，她的话/整段记录→回她的话），支持一键手动覆盖。
  const autoWantsAsk =
    ing.looksQuestion ||
    (Boolean(askChip) && ing.kind !== "transcript" && !/^(?:她|我)[：:]/.test(text.trim()));
  const asAsk =
    !asDraft &&
    (manualMode === "ask" || (manualMode === "auto" && autoWantsAsk));
  const autoSwitchedAsk = !asDraft && manualMode === "auto" && ing.looksQuestion && Boolean(text.trim());

  function submit() {
    const raw = text.trim();
    if (!raw) return;
    // 断网时这一轮发不出去：判断在服务端算，别让他等到超时才知道。
    if (offline || busy || askBusy || pasting) return;
    if (asDraft) {
      if (raw.length > 200) return;
      onDraftReview(raw);
      return;
    }
    if (asAsk) {
      if (askBusy) return;
      onAsk(raw);
      if (askChip) onClearAskChip?.();
      setText("");
      setManualMode("auto");
      setOcrBy(null);
      setThumb(null);
      setOcrErr(null);
      return;
    }
    if (busy) return;
    // 不管粘进来的是什么：判断只看她那句，上文一起带上，草稿单独交上去。
    const said = ing.hers || ing.draft || raw;
    const ctx = useAsContext ? ing.context : [];
    onSend(said, ctx, ing.draft || undefined);
    setText("");
    setManualMode("auto");
    setOcrBy(null);
    setThumb(null);
    setOcrErr(null);
  }

  // 看见「不止一句话」「带了草稿」或「无前缀多行」才弹识别预览（提问/回她切换已交给上方清晰的双段胶囊）。
  const preview =
    !asDraft && (ing.kind === "transcript" || ing.kind === "draft" || ing.unprefixedMulti) ? ing : null;

  return (
    <div className="composer-dock">
      {pendingAction}
      {showJump ? (
        <button className="jump-bottom" type="button" aria-label="回到最新回复" onClick={onJumpBottom}>
          <span aria-hidden="true">↓</span>
        </button>
      ) : null}
      <div
        ref={innerRef}
        className="composer-inner"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          readFile(e.dataTransfer.files?.[0]);
        }}
      >
        {profileReview ? (
          <section className="moments-card profile-review" aria-label="朋友圈主页体检" aria-live="polite">
            <div className="moments-head">
              <div className="moments-meta">
                <strong>朋友圈主页体检</strong>
                <p>{profileReview.summary}</p>
              </div>
              <button type="button" className="workflow-button" aria-label="关闭朋友圈主页体检" onClick={() => {
                setProfileReview(null);
                setThumb(null);
                attachButtonRef.current?.focus();
              }}>关闭</button>
            </div>
            <ul>
              {profileReview.findings.map((finding, i) => (
                <li key={`${finding.item}-${i}`}>
                  <strong>{finding.item}</strong>
                  <p>{finding.observation}</p>
                  <p>{finding.suggestion}</p>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {momentsCard ? (
          <div className="moments-card" role="region" aria-label="朋友圈与照片破冰">
            <div className="moments-head">
              {thumb ? <img className="moments-thumb" src={thumb} alt="朋友圈或照片" /> : null}
              <div className="moments-meta">
                <div className="moments-title-row">
                  <span className="pill on">朋友圈 / 照片破冰</span>
                  {momentsCard.vibe ? <span className="moments-vibe">{momentsCard.vibe}</span> : null}
                  <span className="moments-prov">{momentsCard.provider}</span>
                </div>
                {momentsCard.details?.length ? (
                  <div className="moments-details">
                    {momentsCard.details.map((d, idx) => (
                      <span className="moments-detail-chip" key={`${idx}-${d}`}>{d}</span>
                    ))}
                  </div>
                ) : null}
              </div>
              <button
                type="button"
                className="mini danger"
                title="关闭破冰卡片"
                onClick={() => {
                  setMomentsCard(null);
                  setThumb(null);
                  setOcrBy(null);
                  setCopiedOpener(null);
                }}
              >
                ×
              </button>
            </div>
            {momentsCard.subtext ? (
              <p className="moments-subtext">
                <span className="moments-subtext-tag">潜台词</span>
                <span>{momentsCard.subtext}</span>
              </p>
            ) : null}
            {momentsCard.comments?.length ? (
              <div className="moments-sec">
                <div className="moments-sec-label">朋友圈评论（轻描淡写不跪舔）</div>
                <div className="moments-openers moments-comments">
                  {momentsCard.comments.map((cm, i) => {
                    const key = `c-${i}`;
                    return (
                      <button
                        key={`${key}-${cm.text}`}
                        type="button"
                        className={"moments-opener is-comment" + (copiedOpener === key ? " copied" : "")}
                        onClick={() => {
                          void navigator.clipboard?.writeText(cm.text).catch(() => {});
                          setCopiedOpener(key);
                          window.setTimeout(() => setCopiedOpener((cur) => (cur === key ? null : cur)), 1600);
                        }}
                      >
                        <span className="moments-angle">{cm.angle}</span>
                        <span className="moments-text">{cm.text}</span>
                        <span className="moments-copy">{copiedOpener === key ? "已复制" : "复制"}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
            {momentsCard.openers?.length ? (
              <div className="moments-sec">
                {momentsCard.comments?.length ? <div className="moments-sec-label">私聊破冰（直接发微信）</div> : null}
                <div className="moments-openers">
                  {momentsCard.openers.map((op, i) => {
                    const key = `o-${i}`;
                    return (
                      <button
                        key={`${key}-${op.text}`}
                        type="button"
                        className={"moments-opener" + (copiedOpener === key ? " copied" : "")}
                        onClick={() => {
                          void navigator.clipboard?.writeText(op.text).catch(() => {});
                          setCopiedOpener(key);
                          window.setTimeout(() => setCopiedOpener((cur) => (cur === key ? null : cur)), 1600);
                        }}
                      >
                        <span className="moments-angle">{op.angle}</span>
                        <span className="moments-text">{op.text}</span>
                        <span className="moments-copy">{copiedOpener === key ? "已复制" : "复制"}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}
            {momentsCard.avoid?.length ? (
              <div className="moments-avoid" aria-label="评论雷区">
                <span className="moments-avoid-tag">别踩雷</span>
                <span>{momentsCard.avoid.join("；")}</span>
              </div>
            ) : null}
            <div className="moments-foot">
              <button
                type="button"
                className="mini"
                onClick={() => {
                  const summary = [
                    momentsCard.caption ? `她发了朋友圈文案：「${momentsCard.caption}」` : "她发了一张照片/朋友圈",
                    momentsCard.details?.length ? `画面细节：${momentsCard.details.join("、")}` : "",
                    momentsCard.subtext ? `潜台词判断：${momentsCard.subtext}` : "",
                    "我想自然破冰开场或评论，怎么聊最容易拉高情绪？",
                  ]
                    .filter(Boolean)
                    .join("，");
                  setMomentsCard(null);
                  setThumb(null);
                  onAsk(summary);
                }}
              >
                发给教练深度定制开场
              </button>
            </div>
          </div>
        ) : null}

        {!momentsCard && !profileReview && (preview || pasting || thumb) ? (
          <div className={"parse-preview" + (dragging ? " drag" : "")}>
            <div className="parse-head">
              {pasting ? <span className="pill on">识别截图中…</span> : null}
              {preview ? (
                <>
                  <span className="pill">
                    {ocrBy ? `截图 · ${ocrBy}` : KIND_LABEL[preview.kind]}
                    {preview.lines.length > 1 ? ` · ${preview.lines.length} 条` : ""}
                  </span>
                  {preview.notes.map((n) => (
                    <span key={n} className="hint">
                      {n}
                    </span>
                  ))}
                  {preview.draft ? (
                    <span className="hint draft-hint" title="生成时保留你的意思，只改到更自然">
                      草稿：{preview.draft}
                    </span>
                  ) : null}
                  {preview.kind === "question" && manualMode !== "reply" ? (
                    <>
                      <span className="hint">按提问回 · 发出去教练直接答</span>
                      <button
                        type="button"
                        className="mini"
                        onClick={() => setManualMode("reply")}
                        title="如果这是她发给你的话，点这里改按回复处理"
                      >
                        当成她的话回
                      </button>
                    </>
                  ) : null}
                  {preview.kind === "question" && manualMode === "reply" ? (
                    <button
                      type="button"
                      className="mini"
                      onClick={() => setManualMode("auto")}
                    >
                      已改按她的话回 · 还原
                    </button>
                  ) : null}
                  {preview.kind === "single" && manualMode === "ask" ? (
                    <>
                      <span className="hint">已切为「问教练」· 发出去教练直接答</span>
                      <button
                        type="button"
                        className="mini"
                        onClick={() => setManualMode("auto")}
                      >
                        改回她的话
                      </button>
                    </>
                  ) : null}
                  {preview.unprefixedMulti ? (
                    <label className="toggle">
                      <input
                        type="checkbox"
                        checked={forceAlternate}
                        onChange={(e) => setForceAlternate(e.target.checked)}
                      />
                      按一她一我拆开
                    </label>
                  ) : null}
                  {preview.kind === "transcript" || preview.kind === "draft" ? (
                    <label className="toggle">
                      <input
                        type="checkbox"
                        checked={useAsContext}
                        onChange={(e) => setUseAsContext(e.target.checked)}
                      />
                      前面几条当上文
                    </label>
                  ) : null}
                </>
              ) : null}
              {thumb ? (
                <span className="thumb-wrap">
                  <img className="thumb" src={thumb} alt="截图" />
                  <button
                    className="mini danger"
                    type="button"
                    title="移除截图"
                    onClick={() => {
                      setThumb(null);
                      setOcrBy(null);
                      setText("");
                      setOcrErr(null);
                    }}
                  >
                    ×
                  </button>
                </span>
              ) : null}
            </div>
            {preview && preview.lines.length > 1 ? (
              <div className="parse-lines">
                {preview.lines.slice(-5).map((ln, i) => (
                  <div className="parse-line" key={`${i}-${ln}`}>
                    {ln}
                  </div>
                ))}
              </div>
            ) : null}
            {ocrErr ? <div className="ocr-err">{ocrErr}</div> : null}
          </div>
        ) : null}

        {askChip ? (
          <div className="ask-chip-row" role="group" aria-label="追问目标">
            <span className="ask-chip">
              接着问：{askChip.length > 60 ? askChip.slice(0, 60) + "…" : askChip}
            </span>
            <button className="mini" type="button" title="不再针对这一轮" onClick={onClearAskChip}>
              ×
            </button>
          </div>
        ) : null}

        {attachMenu ? (
          <div className="attach-row" role="group" aria-label="上传截图">
            <button
              className="attach-opt"
              type="button"
              onClick={() => {
                setAttachMenu(false);
                fileRef.current?.click();
              }}
            >
              聊天截图识别
            </button>
            <button
              className="attach-opt"
              type="button"
              onClick={() => {
                setAttachMenu(false);
                momentsFileRef.current?.click();
              }}
            >
              朋友圈破冰
            </button>
            {COMPACT ? <button
              className="attach-opt"
              type="button"
              onClick={() => {
                setAttachMenu(false);
                camRef.current?.click();
              }}
            >
              拍一张
            </button> : null}
            <button className="attach-opt workflow-button" type="button" onClick={() => {
              setAttachMenu(false);
              profileFileRef.current?.click();
            }}>体检我的朋友圈主页</button>
            <button
              className="attach-opt ghost"
              type="button"
              onClick={() => setAttachMenu(false)}
            >
              取消
            </button>
          </div>
        ) : null}

        <div className={"composer-box" + (dragging ? " drag" : "")}>
          <input
            ref={momentsFileRef}
            className="file-hidden"
            type="file"
            accept="image/*"
            tabIndex={-1}
            aria-label="选择她的朋友圈或生活照破冰"
            onChange={(e) => {
              setAttachMenu(false);
              readFile(e.target.files?.[0], "moments");
              e.target.value = "";
            }}
          />
          <input
            ref={profileFileRef}
            className="file-hidden"
            type="file"
            accept="image/*"
            tabIndex={-1}
            aria-label="选择自己的朋友圈主页截图"
            onChange={(e) => {
              readFile(e.target.files?.[0], "profile");
              e.target.value = "";
            }}
          />
          {/* 相册：只给图片类型、不加 capture。加了 capture 会直接拉相机。 */}
          <input
            ref={fileRef}
            className="file-hidden"
            type="file"
            accept="image/*"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              setAttachMenu(false);
              readFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          {/* 拍照：capture 走系统相机。桌面没有这个入口。 */}
          <input
            ref={camRef}
            className="file-hidden"
            type="file"
            accept="image/*"
            capture="environment"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              setAttachMenu(false);
              readFile(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          {hasOverrides ? (
            <div className="composer-active-tags" aria-label="当前生效的微调条件">
              {nowDoing && onNowDoingChange ? (
                <button
                  type="button"
                  className="active-tag"
                  title="点击取消「此刻」"
                  onClick={() => {
                    onNowDoingChange("");
                    setCustomNow("");
                  }}
                >
                  <span>此刻 · {nowDoing}</span>
                  <span className="tag-x" aria-hidden="true">×</span>
                </button>
              ) : null}
              {modePrefs.tone !== "auto" ? (
                <button
                  type="button"
                  className="active-tag"
                  title="点击恢复自动语气"
                  onClick={() => onModePrefs({ ...modePrefs, tone: "auto" })}
                >
                  <span>语气 · {TONES.find((t) => t.id === modePrefs.tone)?.name ?? "自定义"}</span>
                  <span className="tag-x" aria-hidden="true">×</span>
                </button>
              ) : null}
              {modePrefs.mode ? (
                <button
                  type="button"
                  className="active-tag"
                  title="点击恢复自动目的"
                  onClick={() => onModePrefs({ ...modePrefs, mode: null, sub: null })}
                >
                  <span>
                    {MODES.find((m) => m.id === modePrefs.mode)?.name ?? ""}
                    {" · "}
                    {SUBS[modePrefs.mode].find((x) => x.id === modePrefs.sub)?.name ?? ""}
                  </span>
                  <span className="tag-x" aria-hidden="true">×</span>
                </button>
              ) : null}
              {source !== "auto" ? (
                <button
                  type="button"
                  className="active-tag"
                  title="点击恢复自动识别来源"
                  onClick={() => setSource("auto")}
                >
                  <span>来源 · {SOURCE_LABEL[source] ?? source}</span>
                  <span className="tag-x" aria-hidden="true">×</span>
                </button>
              ) : null}
            </div>
          ) : null}

          {(ocrErr && !preview) || hint ? (
            <div className={"composer-inline-hint" + (ocrErr && !preview ? " is-err" : "")} role="status" aria-live="polite">
              {ocrErr && !preview ? ocrErr : hint}
            </div>
          ) : null}

          {onNowDoingChange && nowDoing ? (
            <div className="composer-now-active" aria-label="已标记此刻状态">
              <span className="now-active-pill">
                此刻：{nowDoing}
                <button
                  type="button"
                  className="now-active-clear"
                  aria-label="清除此刻状态"
                  onClick={() => {
                    onNowDoingChange("");
                    setCustomNow("");
                  }}
                >
                  ×
                </button>
              </span>
            </div>
          ) : null}

            <div className="composer-mode-strip" role="group" aria-label="输入方式">
              <div className="composer-mode-seg">
                <button
                  type="button"
                  aria-pressed={!asAsk && !asDraft}
                  className={"composer-mode-opt" + (!asAsk && !asDraft ? " on" : "")}
                  onClick={() => {
                    setAsDraft(false);
                    setManualMode(autoWantsAsk ? "reply" : "auto");
                    taRef.current?.focus();
                  }}
                >
                  回她
                </button>
                <button
                  type="button"
                  aria-pressed={asAsk}
                  className={"composer-mode-opt" + (asAsk ? " on" : "")}
                  onClick={() => {
                    setAsDraft(false);
                    setManualMode(autoWantsAsk ? "auto" : "ask");
                    taRef.current?.focus();
                  }}
                >
                  教练
                </button>
                <button
                  type="button"
                  aria-pressed={asDraft}
                  className={"composer-mode-opt" + (asDraft ? " on" : "")}
                  onClick={() => {
                    setAsDraft(!asDraft);
                    taRef.current?.focus();
                  }}
                >改句</button>
              </div>
              <div className="composer-mode-right">
                {asDraft ? (
                  <span className="composer-mode-hint">{text.length}/200</span>
                ) : autoSwitchedAsk ? (
                  <span className="composer-mode-hint">自动问教练</span>
                ) : null}
                {onToggleAggressive ? (
                  <button
                    type="button"
                    aria-pressed={aggressiveMode}
                    className={"composer-attack-btn" + (aggressiveMode ? " on" : "")}
                    title={aggressiveMode ? "已开启强势进攻模式：话术主动控场推进（点击关闭）" : "开启强势进攻模式：拉高情绪张力与主导推进"}
                    onClick={onToggleAggressive}
                  >
                    <span className="attack-dot" aria-hidden="true" />
                    强势进攻
                  </button>
                ) : null}
              </div>
            </div>

          <div className="composer-row">
            <button
              ref={attachButtonRef}
              className="icon-btn attach composer-icon-btn"
              type="button"
              aria-label="上传聊天截图或朋友圈照片"
              title="识别聊天截图或朋友圈照片（支持 Ctrl+V 粘贴或拖入）"
              aria-expanded={attachMenu}
              disabled={pasting}
              onClick={() => {
                setTuneOpen(false);
                setAttachMenu((v) => !v);
              }}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="4" />
                <circle cx="8.5" cy="8.5" r="1.5" />
                <path d="m21 15-4.5-4.5a2 2 0 0 0-2.83 0L6 18" />
              </svg>
            </button>

            {typeof window !== "undefined" &&
            (window as { banjuDesktop?: { readClipboard?: () => Promise<string> } }).banjuDesktop?.readClipboard ? (
              <button
                type="button"
                className="composer-icon-btn"
                disabled={busy || offline}
                aria-label="读取剪贴板直接判断"
                title="一键读剪贴板直接回（全局快捷键 Ctrl/⌘+Shift+V）"
                onClick={async () => {
                  const fn = (window as { banjuDesktop?: { readClipboard?: () => Promise<string> } })
                    .banjuDesktop?.readClipboard;
                  const clip = (await fn?.().catch(() => ""))?.trim() || "";
                  if (!clip) return;
                  onSend(clip, []);
                }}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <rect x="8" y="2" width="8" height="4" rx="1" />
                  <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
                  <path d="M12 11v6M9 14l3 3 3-3" />
                </svg>
              </button>
            ) : null}

            <div className="composer-tune-wrap">
              <button
                ref={tuneButtonRef}
                type="button"
                className={"composer-icon-btn" + (tuneOpen || hasOverrides ? " on" : "")}
                aria-label="可选微调（默认全自动识别）"
                aria-haspopup="dialog"
                aria-expanded={tuneOpen}
                title="可选微调：此刻 / 语气 / 目的 / 来源"
                onClick={() => {
                  setAttachMenu(false);
                  setTuneOpen((v) => !v);
                }}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="4" y1="7" x2="20" y2="7" />
                  <circle cx="9" cy="7" r="2" fill="currentColor" />
                  <line x1="4" y1="17" x2="20" y2="17" />
                  <circle cx="15" cy="17" r="2" fill="currentColor" />
                </svg>
              </button>

              {tuneOpen ? (
                <div className="composer-tune-menu" role="dialog" aria-label="微调参数">
                  <div className="tune-head">
                    <span>默认全自动识别，需要时微调</span>
                    {hasOverrides ? (
                      <button
                        type="button"
                        className="tune-reset"
                        onClick={() => {
                          onNowDoingChange?.("");
                          setCustomNow("");
                          onModePrefs({ ...modePrefs, tone: "auto", mode: null, sub: null });
                          setSource("auto");
                        }}
                      >
                        全部自动
                      </button>
                    ) : null}
                  </div>

                  {onNowDoingChange ? (
                    <div className="tune-section">
                      <div className="tune-label">此刻</div>
                      <div className="tune-chips">
                        <button
                          type="button"
                          className={"tune-chip" + (!nowDoing ? " on" : "")}
                          onClick={() => {
                            onNowDoingChange("");
                            setCustomNow("");
                          }}
                        >
                          不说
                        </button>
                        {NOW_DOING_PRESETS.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            className={"tune-chip" + (nowDoing === preset ? " on" : "")}
                            onClick={() => {
                              onNowDoingChange(preset);
                              setCustomNow(preset);
                            }}
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                      <input
                        type="text"
                        maxLength={18}
                        className="tune-custom-input"
                        value={customNow}
                        placeholder="自定义此刻状态，如在喝酒 / 刚洗完澡"
                        aria-label="自定义此刻状态"
                        onChange={(e) => {
                          setCustomNow(e.target.value);
                          onNowDoingChange(e.target.value);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            onNowDoingChange(customNow.trim());
                            setTuneOpen(false);
                          }
                        }}
                      />
                    </div>
                  ) : null}

                  <div className="tune-section">
                    <div className="tune-label">语气</div>
                    <div className="tune-chips">
                      <button
                        type="button"
                        className={"tune-chip" + (modePrefs.tone === "auto" ? " on" : "")}
                        onClick={() => onModePrefs({ ...modePrefs, tone: "auto" })}
                      >
                        自动
                      </button>
                      {TONES.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          className={"tune-chip" + (t.id === modePrefs.tone ? " on" : "")}
                          onClick={() => onModePrefs({ ...modePrefs, tone: t.id as TonePick })}
                        >
                          {t.name}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="tune-section">
                    <div className="tune-label">
                      目的
                      {!modePrefs.mode && autoMode
                        ? `（自动：${MODES.find((m) => m.id === autoMode.mode)?.name ?? ""}）`
                        : ""}
                    </div>
                    <div className="tune-chips">
                      <button
                        type="button"
                        className={"tune-chip" + (!modePrefs.mode ? " on" : "")}
                        onClick={() => onModePrefs({ ...modePrefs, mode: null, sub: null })}
                      >
                        自动
                      </button>
                      {MODES.flatMap((m) =>
                        SUBS[m.id].map((sub) => {
                          const activeMode = modePrefs.mode === m.id && modePrefs.sub === sub.id;
                          return (
                            <button
                              key={`${m.id}-${sub.id}`}
                              type="button"
                              className={"tune-chip" + (activeMode ? " on" : "")}
                              onClick={() => onModePrefs({ ...modePrefs, mode: m.id, sub: sub.id })}
                            >
                              {m.name} · {sub.name}
                            </button>
                          );
                        }),
                      )}
                    </div>
                  </div>

                  <div className="tune-section">
                    <div className="tune-label">来源</div>
                    <div className="tune-chips">
                      {Object.entries(SOURCE_LABEL).map(([v, label]) => (
                        <button
                          key={v}
                          type="button"
                          className={"tune-chip" + (v === source ? " on" : "")}
                          onClick={() => setSource(v)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {onOpenProfile ? (
                    <div className="tune-foot">
                      <span className="hint">{memorySaved ? "已存她的长期档案" : "尚未完善她的档案"}</span>
                      <button
                        type="button"
                        className="tune-profile-btn"
                        onClick={() => {
                          setTuneOpen(false);
                          onOpenProfile();
                        }}
                      >
                        打开她的档案 →
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>

            <textarea
              ref={taRef}
              className="composer-input"
              rows={1}
              maxLength={20000}
              value={text}
              placeholder={
                offline
                  ? "现在没网：先把这句话记下来，联网再判断"
                  : asDraft
                    ? "贴上你准备发的那句话"
                    : asAsk
                      ? (askChip ? "接着问这轮对话" : "你想问教练什么？")
                      : "贴她的话，或写「我想回：…」"
              }
              aria-label={asDraft ? "待体检的草稿" : asAsk ? "想问教练的问题" : "聊天原文"}
              aria-invalid={asDraft && text.length > 200}
              onChange={(e) => setText(e.target.value)}
              onPaste={(e) => {
                const items = e.clipboardData?.items ?? [];
                for (let i = 0; i < items.length; i++) {
                  if (items[i].type.startsWith("image/")) {
                    e.preventDefault();
                    readFile(items[i].getAsFile());
                    return;
                  }
                }
              }}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  submit();
                }
              }}
            />

            {text || thumb || ocrErr || hint ? (
              <button
                className="composer-clear-icon"
                type="button"
                title="清空输入"
                aria-label="清空输入和错误提示"
                onClick={() => {
                  setText("");
                  setOcrBy(null);
                  setThumb(null);
                  setOcrErr(null);
                  onClear();
                  taRef.current?.focus();
                }}
              >
                ×
              </button>
            ) : null}

            <button
              className={"composer-send-inline" + (busy || askBusy ? " is-busy" : "")}
              type="button"
              onClick={submit}
              disabled={busy || askBusy || pasting || offline || !text.trim() || (asDraft && text.length > 200)}
              aria-label={offline ? "断网" : askBusy ? "教练在想" : busy ? "处理中" : asDraft ? "体检草稿" : asAsk ? "问教练" : "判断"}
              title={offline ? "断网时判断发不出去，联网后再试" : "发送（Ctrl/⌘ + Enter）"}
            >
              {busy || askBusy ? (
                <span aria-hidden="true" style={{ fontSize: 13, fontWeight: 700 }}>…</span>
              ) : (
                <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M8 12.5V3.5M4 7.5 8 3.5l4 4" />
                </svg>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

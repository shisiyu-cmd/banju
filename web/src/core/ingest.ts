/**
 * 输入归一：把「用户实际会粘进来的东西」精准认成四类之一。
 *
 * 1. single     —— 她发来的一句话（或她连发的 2~3 条短句）
 * 2. transcript —— 带说话人/时间戳的整段聊天记录（微信 / PC 微信 4.0 / 抖音 / 小红书 / 引用回复）
 * 3. draft      —— 她的话 + 我已经想好的草稿（「我想回：…」/「帮我改：…」）
 * 4. question   —— 明确在向教练提问（「她这样回什么意思」「这种情况怎么破」），绝不误伤女生发来的问句！
 */

export type IngestKind = "single" | "transcript" | "draft" | "question";

export interface Ingest {
  kind: IngestKind;
  /** 规范化后的对话行：「她：…」「我：…」 */
  lines: string[];
  /** 要回的那一句（她最后说的） */
  hers: string;
  /** 这一轮的上文：除 hers 之外的对话行 */
  context: string[];
  /** 用户自己写的草稿：非空时生成按「保留意思只改自然」处理 */
  draft: string;
  /** 只有内容、没有说话人前缀（给记忆/模型用） */
  turns: string[];
  source: "auto" | "wechat" | "chat" | "plain";
  /** 做了什么处理，给用户看 */
  notes: string[];
  dropped: string[];
  /** 看着像一个提问（该切「问教练」） */
  looksQuestion: boolean;
  /** 无前缀的多行消息（默认按她连发处理，UI 可一键切「按一她一我拆开」） */
  unprefixedMulti?: boolean;
}

/** 微信复制会插零宽字符，肉眼看不见 */
const ZERO_WIDTH = /[\u200b\u200e\u200f\ufeff]/g;

/** 「张三 15:32」「张三 2026/11/24 20:31」「张三 昨天 21:14」「张三 12月6日 21:14」 */
const HEADER_WITH_TIME =
  /^([^\s:：]{1,24})[\s\u00a0]+(?:(?:\d{4}[-/年])?\d{1,2}[-/月]\d{1,2}日?\s*|(?:昨天|今天|前天|星期[一二三四五六日天]|上午|下午|晚上|凌晨)\s*)*(\d{1,2}:\d{2}(?::\d{2})?)$/u;

/** 「[2026-12-06 21:14] 小雨: 晚安」「[21:14] 小雨：在吗」 */
const BRACKET_TIME_INLINE =
  /^[\[(【]\s*(?:(?:\d{4}[-/年])?\d{1,2}[-/月]\d{1,2}日?\s*)?\d{1,2}:\d{2}(?::\d{2})?\s*[\])】]\s*([^:：\s][^:：]{0,23})[:：]\s*(\S[\s\S]*)$/u;

/** 「小雨 (21:14): 在吗」 */
const NAME_PAREN_TIME =
  /^([^\s:：(（]{1,24})\s*[(（]\s*(?:(?:\d{4}[-/年])?\d{1,2}[-/月]\d{1,2}日?\s*)?\d{1,2}:\d{2}(?::\d{2})?\s*[)）]\s*[:：]?\s*([\s\S]*)$/u;

/** 微信桌面版复制常见：昵称单独一行，下面才是消息 */
const NAME_ONLY = /^[\u4e00-\u9fa5A-Za-z0-9_·.\-]{1,8}$/u;

/** 「张三：在吗」「小明: 在吗」（排除时间 21:30、URL http://） */
const INLINE = /^([^:：\s][^:：]{0,23})[:：]\s*(\S[\s\S]*)$/u;

/** 只有日期/时间戳的一行（顺手丢掉，不然会被当成她说的） */
const TIME_ONLY =
  /^(?:(?:\d{4}[-/年]\d{1,2}[-/月]\d{1,2}日?|\d{1,2}月\d{1,2}日|昨天|今天|前天|星期[一二三四五六日天]|周[一二三四五六日天])\s*)?(?:(?:上午|下午|晚上|凌晨|早上|中午)\s*)?\d{1,2}[:：]\d{2}(?::\d{2})?$/u;

/** 微信引用分隔线「- - - - - - -」或「——————」 */
const QUOTE_DIVIDER = /^[\-—─_=·\s]{5,}$/;

/** 微信引用头「「我：周末去吃日料」」或「引用 小雨：...」 */
const QUOTE_LINE = /^[「『"]([^」』"]{1,120})[」』"]$/;

/** 「[图片]」「[表情]」「[语音]」「【礼物】」这种纯媒体占位符 */
const PLACEHOLDER = /^[[(【]\s*(?:图片|表情|动画表情|语音|视频|视频通话|语音通话|位置|名片|文件|链接|小程序|音乐|红包|转账|礼物|拍一拍|引用|聊天记录)\s*[\])】]$/u;

/** 我的草稿：这几种写法后面跟的就是「我已经想好的那句」（避免把「这样回行吗」误当草稿） */
const DRAFT_MARK =
  /^(?:(?:我想回|我打算回|我准备回|我打算这么回|我想这么回|我准备这么回|我想说|我想这么发|我这样回|帮我改一下|帮我改|帮我润色|改一下|润色一下)\s*[:：]?\s*|(?:我回她|回她|我回|草稿|润色|这样回|这么回)\s*[:：\s]\s*)([\s\S]+)$/u;

const NOT_DRAFT_TAIL = /^(?:行吗|行不行|好吗|好不好|可以吗|妥吗|对吗|怎么样|合适吗)[?？]?$/u;

const NOISE = [
  "以下为新消息",
  "消息已发出，但被对方拒收",
  "消息已发出",
  "对方正在输入",
  "已撤回",
  "撤回了一条消息",
  "拍了拍",
  "语音通话",
  "视频通话",
  "邀请你",
  "加入了群聊",
  "退出了群聊",
  "你已添加",
  "以上是打招呼的内容",
  "现在可以开始聊天",
  "该消息类型暂不支持",
  "成为好友",
  "你们已经是好友",
  "开启了朋友验证",
];

const ME_WORDS = new Set(["我", "自己", "本人", "俺", "me", "Me", "ME", "我自己"]);
const HER_WORDS = new Set(["她", "他", "对方", "ta", "TA", "Ta", "她他", "女方", "女的", "她本人", "女生"]);

/**
 * 明确向教练求助的元意图线索（绝不放裸「怎么办 / 什么意思 / 是不是 / 要不要」这种女生原话高频词！）
 * 只匹配明确站在用户求助视角的话术/策略/局势问句。
 */
const COACH_META_CUE =
  /怎么回|怎么回复|如何回|如何回复|咋回|怎么接|如何接|咋接|怎么答|怎么聊|咋聊|怎么约|如何约|怎么破冰|怎么破|怎么开场|怎么升温|怎么拉扯|怎么推进|如何推进|怎么应对|怎么处理|要不要回|要不要约|要不要发|要不要问|要不要主动|要不要找她|要不要联系|该不该回|该不该约|该不该发|该不该找她|该不该主动|该不该继续|还要不要继续|还能继续吗|可以约吗|现在能约|现在适合约|隔多久回|多久回合适|什么时候回|断联几天|接下来怎么办|下一步怎么办|后面怎么办|这种情况怎么办|这局怎么办|我该怎么办|我该怎么|我该干嘛|我该说啥|我该说什么|接下来怎么|下一步怎么|后面怎么|这局怎么|这种情况怎么|这样回行吗|这么回行吗|这样说行吗|这么说行吗|这样发合适吗|这样回合适吗|这么发可以吗|这句话什么意思|她什么意思|她这是什么意思|她啥意思|女生说.{0,20}什么意思|发.{0,12}什么意思|她是不是不喜欢|她是不是在|她对我有没有|她会怎么想|帮我分析|求分析|帮我判断|帮我看看|给我出个主意|复盘一下|是不是废测|算废测吗|算不算废测|有没有戏|凉了吗|现在什么阶段|算什么阶段|冷淡了怎么办|冷场了怎么办|冷战了怎么办|不回消息怎么办|已读不回怎么办|回得很慢怎么办|约不出来怎么办|没话题了怎么办|^(?:教练|请教)[，,：:\s]?|how to reply/iu;

/** 第三人称「她 / 女生 / 对方」+ 策略问句（手机输入常不打问号，不再强依赖末尾问号） */
const COACH_THIRD_PERSON_Q =
  /(?:^(?:为什么|为啥|咋).{0,10}(?:她|女生|对方|不回|冷淡|敷衍|拉黑|推辞|拒绝|生气))|(?:(?:她|女生|对方|相亲对象).{0,16}(?:什么意思|啥意思|怎么想|为什么|为啥|是不是(?:不|在|不想|觉得|生气|敷衍|试探|冷淡|嫌)|要不要|该不该|能不能|有没有(?:戏|兴趣|好感)|怎么办|咋办|还回吗|还能|怎么聊|怎么约|喜不喜欢|喜欢我|讨厌我|生气了|敷衍))/u;

/**
 * 问教练的第三人称担忧 / 假设句（无需问号！）：
 * 女生发微信绝不会说「万一后面她再也没开口了」「要是她后面不回我了」「怕她觉得我太急」「发这句会不会太冷」。
 */
const COACH_THIRD_PERSON_WORRY =
  /(?:(?:万一|要是|如果|假如|就怕|总怕|生怕|我怕|担心|怕).{0,10}她)|(?:她.{0,12}(?:再也没|再也不|一直不回|不回我|没回我|不开口|没开口|不理我|冷掉|冷淡了|拉黑|删了我|拒绝我|没兴趣|不主动|凉了|没戏|敷衍我|回得慢|会怎么想|怎么看我|会不会觉得我))|(?:^(?:万一|要是|如果|假如).{0,16}(?:不回|没回|再也没|不开口|冷掉|冷场|尬住|聊死|没下文|拒绝))|(?:(?:这样|这么|刚才|上面|发这句).{0,6}(?:行吗|行不行|合适吗|会不会太|是不是太|有没有问题|妥不妥))|(?:^她.{0,8}(?:说分手|提分手|要分手|跟我分手|和我分手|把我删|把我拉黑|拉黑我|删了我|拒绝了我|和我冷战|跟我冷战))/u;

function isNoise(line: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (QUOTE_DIVIDER.test(t)) return true;
  if (NOISE.some((w) => t.includes(w))) return true;
  return PLACEHOLDER.test(t);
}

function isUrlOrTimePrefix(prefix: string): boolean {
  if (/^https?$/i.test(prefix)) return true;
  if (/^\d{1,2}$/.test(prefix)) return true;
  return false;
}

function detectSource(t: string): Ingest["source"] {
  if (ZERO_WIDTH.test(t)) return "wechat";
  if (HEADER_WITH_TIME.test(t) || /^.{1,24}\s+\d{1,2}:\d{2}(?::\d{2})?$/m.test(t)) return "wechat";
  if (BRACKET_TIME_INLINE.test(t) || NAME_PAREN_TIME.test(t)) return "wechat";
  const chat = /^([^:：\n]{1,24})[:：]\s*\S/m;
  for (const line of t.split("\n")) {
    const m = chat.exec(line.trim());
    if (!m) continue;
    const name = m[1].trim();
    if (isUrlOrTimePrefix(name)) continue;
    if (ME_WORDS.has(name) || HER_WORDS.has(name)) continue;
    return "chat";
  }
  return "plain";
}

/** 把 head 段解析成对话行；`prefixed` 表示至少有一行带说话人前缀 */
function parseBlocks(raw: string): {
  lines: string[];
  notes: string[];
  dropped: string[];
  prefixed: boolean;
  headerSeen: boolean;
} {
  const lines: string[] = [];
  const notes: string[] = [];
  const dropped: string[] = [];
  let prefixed = false;
  let headerSeen = false;
  let current: "她" | "我" = "她";
  let stamps = 0;
  let quotes = 0;

  const names = new Map<string, "她" | "我">();
  const whoIs = (name: string): "她" | "我" => {
    const n = name.trim();
    if (ME_WORDS.has(n)) return "我";
    if (HER_WORDS.has(n)) return "她";
    const hit = names.get(n);
    if (hit) return hit;
    const who: "她" | "我" = names.size === 0 ? "她" : names.size === 1 ? "我" : "她";
    names.set(n, who);
    return who;
  };

  const blocks = raw
    .split(/\n\s*\n/)
    .map((b) => b.split("\n").map((l) => l.trim()).filter(Boolean))
    .filter((b) => b.length > 0);

  const nameOnly =
    blocks.length >= 2 &&
    blocks.every((b) => b.length >= 2 && NAME_ONLY.test(b[0]) && !TIME_ONLY.test(b[0]) && !/[，。！？?!,.]/.test(b[0]));

  for (const blockLines0 of blocks) {
    let blockLines = blockLines0;

    const head = HEADER_WITH_TIME.exec(blockLines[0]);
    if (head && blockLines.length > 1) {
      current = whoIs(head[1]);
      headerSeen = true;
      prefixed = true;
      stamps += 1;
      blockLines = blockLines.slice(1);
    } else if (nameOnly && NAME_ONLY.test(blockLines[0])) {
      current = whoIs(blockLines[0]);
      headerSeen = true;
      prefixed = true;
      blockLines = blockLines.slice(1);
    }

    for (const ln of blockLines) {
      if (TIME_ONLY.test(ln)) {
        stamps += 1;
        continue;
      }
      if (QUOTE_DIVIDER.test(ln)) {
        continue;
      }
      if (isNoise(ln)) {
        if (ln) dropped.push(ln.slice(0, 24));
        continue;
      }

      // 微信引用行：「我：周末吃日料」
      const qm = QUOTE_LINE.exec(ln);
      if (qm) {
        const inner = qm[1].trim();
        const qi = INLINE.exec(inner);
        if (qi && !isUrlOrTimePrefix(qi[1].trim())) {
          const who = whoIs(qi[1]);
          prefixed = true;
          quotes += 1;
          lines.push(`${who}：${qi[2].trim()}`);
          continue;
        }
      }

      // [2026-12-06 21:14] 小雨: 内容
      const bt = BRACKET_TIME_INLINE.exec(ln);
      if (bt) {
        const who = whoIs(bt[1]);
        const said = bt[2].trim();
        stamps += 1;
        if (said && !isNoise(said)) {
          prefixed = true;
          lines.push(`${who}：${said}`);
        }
        continue;
      }

      // 小雨 (21:14): 内容
      const pt = NAME_PAREN_TIME.exec(ln);
      if (pt) {
        current = whoIs(pt[1]);
        stamps += 1;
        prefixed = true;
        const said = pt[2].trim();
        if (said && !isNoise(said)) {
          lines.push(`${current}：${said}`);
        }
        continue;
      }

      // 块内中途出现的「昵称 时间」行（未空行分段）
      const midHead = HEADER_WITH_TIME.exec(ln);
      if (midHead) {
        current = whoIs(midHead[1]);
        headerSeen = true;
        prefixed = true;
        stamps += 1;
        continue;
      }

      const inline = INLINE.exec(ln);
      if (inline && !isUrlOrTimePrefix(inline[1].trim())) {
        const name = inline[1].trim();
        const said = inline[2].trim();
        if (!said || isNoise(said)) {
          dropped.push(ln.slice(0, 24));
          continue;
        }
        const who = whoIs(name);
        prefixed = true;
        lines.push(`${who}：${said}`);
        continue;
      }
      lines.push(`${current}：${ln}`);
    }
  }

  if (names.size === 2) notes.push("按先出现的昵称是对面、后一个当你猜的");
  if (stamps) notes.push(`去掉 ${stamps} 处时间戳`);
  if (quotes) notes.push(`识别 ${quotes} 处引用上文`);
  if (dropped.length) notes.push(`忽略 ${dropped.length} 行系统提示/占位符`);
  return { lines, notes, dropped: dropped.slice(0, 10), prefixed, headerSeen };
}

/** 没识别到说话人的多行：仅当用户显式要求按交替拆开时才用 */
function alternate(lines: string[]): string[] {
  const bare = lines.map((l) => l.replace(/^(她|我)：/, ""));
  return bare.map((t, i) => `${i % 2 === 0 ? "她" : "我"}：${t}`);
}

export function ingest(
  text: string,
  /** 用户在「来源」里手动指定的平台；auto 就是自动认 */
  sourceHint: Ingest["source"] | "auto" = "auto",
  opts?: { forceAlternate?: boolean },
): Ingest {
  const raw0 = String(text ?? "").replace(ZERO_WIDTH, "").replace(/\r\n?/g, "\n");
  const allLines = raw0.split("\n");

  // ---- 1. 先摘草稿：最后一条「我想回：…」之后的全是草稿 ----
  let draft = "";
  let head = raw0;
  for (let i = allLines.length - 1; i >= 0; i -= 1) {
    const m = DRAFT_MARK.exec(allLines[i].trim());
    if (!m) continue;
    const rest = allLines.slice(i + 1).filter((l) => l.trim());
    const cand = [m[1].trim(), ...rest.map((l) => l.trim())].filter(Boolean).join("\n").trim();
    if (!cand || NOT_DRAFT_TAIL.test(cand)) continue;
    draft = cand;
    head = allLines.slice(0, i).join("\n");
    break;
  }
  const draftOnly = Boolean(draft) && !head.trim();

  // ---- 2. 解析对话行 ----
  const parsed = parseBlocks(head);
  let lines = parsed.lines;
  const notes = [...parsed.notes];
  const source: Ingest["source"] =
    sourceHint && sourceHint !== "auto" ? sourceHint : detectSource(head);
  if (source === "wechat") notes.unshift("认成微信记录");
  else if (source === "chat") notes.unshift("认成聊天截图/复制文本");

  const unprefixedMulti = lines.length >= 2 && !parsed.prefixed;
  if (unprefixedMulti) {
    if (opts?.forceAlternate) {
      lines = alternate(lines);
      notes.push("已按一她一你交替拆开");
    } else {
      // 真实微信里女生经常连发 2~3 条短消息，不能默认把第 2 条当成「我」
      notes.push(`识别为她连发 ${lines.length} 条（若含你的回复可切交替）`);
    }
  }

  // ---- 3. 定 hers / context ----
  const split = (l: string) => {
    const k = l.indexOf("：");
    return k >= 0 ? l.slice(k + 1) : l;
  };

  let hersIdx = -1;
  let hers = "";
  let context: string[] = [];

  if (draftOnly) {
    hersIdx = -1;
    hers = "";
    context = [];
    notes.push("没看到她的话，按你要改的这句来");
  } else if (unprefixedMulti && !opts?.forceAlternate) {
    // 她连发的多条消息：合并成一句完整原话发给引擎，保留每条在 lines 里
    hers = lines.map(split).join(" ");
    context = [];
  } else {
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (lines[i].startsWith("她：")) {
        hersIdx = i;
        break;
      }
    }
    if (hersIdx === -1) hersIdx = lines.length - 1;
    // 如果她末尾连续发了多条（例如「她：刚到家」「她：累死了」），把末尾连续的「她：」合并为 hers，避免漏掉上一句
    let startHer = hersIdx;
    while (startHer > 0 && lines[startHer - 1].startsWith("她：") && lines[hersIdx]?.startsWith("她：")) {
      startHer -= 1;
    }
    if (hersIdx >= 0 && startHer < hersIdx) {
      hers = lines.slice(startHer, hersIdx + 1).map(split).join(" ");
      context = lines.filter((_, i) => i < startHer || i > hersIdx);
    } else {
      hers = hersIdx >= 0 && lines[hersIdx] ? split(lines[hersIdx]) : "";
      context = lines.filter((_, i) => i !== hersIdx);
    }
    if (lines.length >= 2 && hersIdx !== lines.length - 1) {
      notes.push("最后一条是你说的，按她上一句来判");
    }
  }

  // ---- 4. 分类：绝不把女生发来的普通问句误当「问教练」，同时支持「她说：…怎么回」与多行末尾提问 ----
  const cleanHead = head.trim();
  const nonEmptyRaw = allLines.map((l) => l.trim()).filter(Boolean);
  const lastRaw = nonEmptyRaw[nonEmptyRaw.length - 1] || "";
  const isCoachText = (s: string) =>
    COACH_META_CUE.test(s) || COACH_THIRD_PERSON_WORRY.test(s) || COACH_THIRD_PERSON_Q.test(s);
  const quotedHerAsk =
    /^(?:她说|女生说|对方说|她发来?|她回)[：:，,\s]/u.test(cleanHead) && isCoachText(cleanHead);
  const singleLineAsk =
    !parsed.prefixed && !unprefixedMulti && lines.length <= 1 && isCoachText(cleanHead);
  const tailCoachAsk =
    nonEmptyRaw.length >= 2 &&
    !/^(?:她|我|对方|me)[：:]/iu.test(lastRaw) &&
    (COACH_META_CUE.test(lastRaw) || COACH_THIRD_PERSON_WORRY.test(lastRaw) || COACH_THIRD_PERSON_Q.test(lastRaw));
  const looksQuestion = !draft && Boolean(singleLineAsk || quotedHerAsk || tailCoachAsk);

  let kind: IngestKind = "single";
  if (draft) kind = "draft";
  else if (looksQuestion) kind = "question";
  else if (lines.length >= 2 && (parsed.prefixed || opts?.forceAlternate)) kind = "transcript";

  return {
    kind,
    lines,
    hers,
    context,
    draft,
    turns: lines.map(split),
    source,
    notes,
    dropped: parsed.dropped,
    looksQuestion,
    unprefixedMulti,
  };
}

/** 给预览用的一句话说明 */
export const KIND_LABEL: Record<IngestKind, string> = {
  single: "她的话",
  transcript: "整段记录",
  draft: "改你的草稿",
  question: "问教练",
};

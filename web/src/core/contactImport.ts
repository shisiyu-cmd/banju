/**
 * 单联系人历史记录本地导入、敏感信息脱敏与自动建档引擎（100% 浏览器本地运行，零云端上传）。
 *
 * 设计原则：
 *   1. 用户只选择「某一个」想重点聊天的对象，绝不导入全量微信库；
 *   2. 入口即走 4 类非私聊拦截（群聊 / 公众号 / 服务号 / 企业微信）；
 *   3. 本地脱敏 8 类敏感信息（手机号 / 身份证 / 银行卡 / 邮箱 / 微信号QQ / 精确门牌 / 转账金额 / 链接）；
 *   4. 自动从脱敏后的历史记录提炼她的关系档案（名字 / 年龄 / MBTI / 星座 / 画像 / 阶段 / 喜好 / 认识途径 / 雷区）
 *      与高价值记忆要点，接入本机 chatlog 与本地向量记忆，告别「从 0 积累」。
 */

import type { ChatMsg } from "./chatlog";
import type { Relation } from "./relation";
import { classifyWeChatChat, classifyWeChatTitle } from "./wechatFilter";
import { ingest } from "./ingest";

export type WeChatFilterVerdict = ReturnType<typeof classifyWeChatTitle>;

export interface SanitizeOptions {
  phones: boolean;
  idsAndCards: boolean;
  emailsAndAccounts: boolean;
  addresses: boolean;
  money: boolean;
  links: boolean;
}

export const DEFAULT_SANITIZE: SanitizeOptions = {
  phones: true,
  idsAndCards: true,
  emailsAndAccounts: true,
  addresses: true,
  money: true,
  links: true,
};

export interface RedactStats {
  phones: number;
  idsAndCards: number;
  emailsAndAccounts: number;
  addresses: number;
  money: number;
  links: number;
  total: number;
}

export interface ContactImportPreview {
  contactName: string;
  filterVerdict: WeChatFilterVerdict;
  format: "txt" | "csv" | "json";
  speakers: string[];
  selectedHerSpeaker: string;
  msgs: ChatMsg[];
  totalParsed: number;
  herCount: number;
  myCount: number;
  droppedNoise: number;
  redacted: RedactStats;
  profile: Relation;
  facts: string[];
}

const ZERO_WIDTH = /[\u200b\u200e\u200f\ufeff]/g;

const SYSTEM_NOISE_RE =
  /^(?:以下为新消息|消息已发出.*|对方正在输入.*|.*撤回了一条消息.*|.*拍了拍.*|.*加入了群聊.*|.*退出了群聊.*|你已添加.*|以上是打招呼.*|现在可以开始聊天.*|该消息类型暂不支持.*|开启了朋友验证.*|\[(?:图片|表情|动画表情|语音|视频|视频通话|语音通话|位置|名片|文件|链接|小程序|音乐|红包|转账|礼物|拍一拍|引用|聊天记录)\])$/u;

function emptyRedact(): RedactStats {
  return {
    phones: 0,
    idsAndCards: 0,
    emailsAndAccounts: 0,
    addresses: 0,
    money: 0,
    links: 0,
    total: 0,
  };
}

/** 对单条消息执行本地 PII 脱敏并累计命中统计。 */
export function sanitizeLine(
  raw: string,
  opts: SanitizeOptions = DEFAULT_SANITIZE,
  acc?: RedactStats,
): string {
  const stats = acc ?? emptyRedact();
  let s = String(raw || "").replace(ZERO_WIDTH, "").trim();
  if (!s) return "";

  const sub = (re: RegExp, mask: string, key: keyof Omit<RedactStats, "total">) => {
    s = s.replace(re, () => {
      stats[key] += 1;
      stats.total += 1;
      return mask;
    });
  };

  if (opts.links) {
    sub(/https?:\/\/[^\s"'<>）)》】]+/gi, "[链接]", "links");
  }
  if (opts.idsAndCards) {
    // 18 位中国居民身份证号
    sub(/(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g, "[证件号]", "idsAndCards");
    // 16~19 位银行卡号（支持空格/横杠分隔）
    sub(/(?<!\d)(?:\d{4}[\s-]?){3}\d{4,7}(?!\d)/g, "[卡号]", "idsAndCards");
  }
  if (opts.phones) {
    // 11 位大陆手机号（含 138-1234-5678 / 138 1234 5678）
    sub(/(?<!\d)1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g, "[手机号]", "phones");
  }
  if (opts.emailsAndAccounts) {
    sub(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[邮箱]", "emailsAndAccounts");
    s = s.replace(
      /((?:微信号|微信|vx|wx|QQ号|qq号|扣扣|支付宝账号?)\s*[:：是叫为]?\s*)[A-Za-z0-9_-]{5,24}/gi,
      (_m, p1: string) => {
        stats.emailsAndAccounts += 1;
        stats.total += 1;
        return `${p1}[账号]`;
      },
    );
  }
  if (opts.addresses) {
    // 精确楼栋/单元/室号，如「3号楼2单元1502室」「A座1208房」「幸福小区8栋401」
    sub(
      /(?:[\u4e00-\u9fa5A-Za-z0-9]{1,12}(?:小区|花园|公寓|大厦|广场|苑|府|里|村|路|街|巷))?\s*(?:\d{1,4}[号栋幢座]\s*(?:楼)?\s*(?:\d{1,3}单元\s*)?\d{2,5}[室房号]?|\d{1,3}单元\s*\d{2,5}[室房]?)/gu,
      "[详细地址]",
      "addresses",
    );
  }
  if (opts.money) {
    // 转账/红包/精确金额
    sub(/(?:转账|红包|发了|收款|付了|微信转账)\s*[¥￥]?\s*\d+(?:\.\d{1,2})?\s*元?/gu, "[金额]", "money");
    sub(/[¥￥]\s*\d+(?:\.\d{1,2})?/g, "[金额]", "money");
  }

  return s.replace(/\s{2,}/g, " ").trim();
}

/** 轻量 RFC4180 CSV 解析器（支持引号内换行与逗号）。 */
function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cur);
      cur = "";
    } else if (ch === "\n") {
      row.push(cur.replace(/\r$/, ""));
      if (row.some((c) => c.trim())) rows.push(row);
      row = [];
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur || row.length) {
    row.push(cur.replace(/\r$/, ""));
    if (row.some((c) => c.trim())) rows.push(row);
  }
  return rows;
}

interface RawRow {
  speaker: string; // "我" | "她" | 具体昵称
  text: string;
}

const ME_SPEAKERS = new Set(["我", "自己", "本人", "me", "self", "1", "true", "is_sender"]);
const HER_SPEAKERS = new Set(["她", "对方", "ta", "her", "0", "false"]);

function parseRawRecords(
  rawText: string,
  fileName = "",
): { format: "txt" | "csv" | "json"; rows: RawRow[]; droppedNoise: number } {
  const clean = String(rawText || "").replace(ZERO_WIDTH, "").trim();
  if (!clean) return { format: "txt", rows: [], droppedNoise: 0 };

  const ext = fileName.toLowerCase().split(".").pop() || "";
  let droppedNoise = 0;

  // 1) JSON 数组格式
  if (ext === "json" || (clean.startsWith("[") && clean.endsWith("]")) || (clean.startsWith("{") && clean.includes('"messages"'))) {
    try {
      const parsed = JSON.parse(clean) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === "object" && Array.isArray((parsed as { messages?: unknown[] }).messages)
          ? (parsed as { messages: unknown[] }).messages
          : null;
      if (list) {
        const rows: RawRow[] = [];
        for (const item of list) {
          if (!item || typeof item !== "object") continue;
          const o = item as Record<string, unknown>;
          const txt = String(o.text ?? o.content ?? o.StrContent ?? o.msg ?? o.message ?? "").trim();
          if (!txt || SYSTEM_NOISE_RE.test(txt)) {
            droppedNoise += 1;
            continue;
          }
          let sp = "";
          if (o.isSender !== undefined || o.IsSender !== undefined || o.is_sender !== undefined) {
            const v = o.isSender ?? o.IsSender ?? o.is_sender;
            sp = v === 1 || v === "1" || v === true ? "我" : String(o.sender ?? o.nickName ?? o.name ?? "她").trim() || "她";
          } else if (o.side === "我" || o.side === "me" || o.role === "user") {
            sp = "我";
          } else if (o.side === "她" || o.side === "her") {
            sp = "她";
          } else {
            sp = String(o.sender ?? o.name ?? o.nickname ?? o.from ?? "她").trim() || "她";
          }
          rows.push({ speaker: sp, text: txt });
        }
        return { format: "json", rows, droppedNoise };
      }
    } catch {
      /* fallback to txt */
    }
  }

  // 2) CSV 导出格式（兼容 WeChatMsg / MemoTrace / 通用 CSV）
  const firstLine = clean.split(/\r?\n/, 1)[0] || "";
  if (
    ext === "csv" ||
    (/,/.test(firstLine) && /(isSender|IsSender|StrContent|content|msg|message|sender|昵称|内容)/i.test(firstLine))
  ) {
    const csvRows = parseCsvRows(clean);
    if (csvRows.length >= 2) {
      const header = csvRows[0].map((h) => h.trim().toLowerCase());
      const contentIdx = header.findIndex((h) =>
        ["strcontent", "content", "msg", "text", "message", "内容", "消息内容"].includes(h),
      );
      const isSenderIdx = header.findIndex((h) => ["issender", "is_sender", "is_me", "是否自己"].includes(h));
      const senderIdx = header.findIndex((h) =>
        ["sender", "nickname", "nick_name", "name", "from", "side", "说话人", "昵称", "发送者"].includes(h),
      );
      const typeIdx = header.findIndex((h) => ["type", "typename", "msgtype", "消息类型"].includes(h));

      if (contentIdx >= 0) {
        const rows: RawRow[] = [];
        for (let i = 1; i < csvRows.length; i++) {
          const r = csvRows[i];
          if (typeIdx >= 0) {
            const tp = String(r[typeIdx] || "").trim().toLowerCase();
            // 过滤非文本类型（微信里 1 / text / 文本 才是普通消息）
            if (tp && !["1", "text", "文本", "普通文本", "chat"].includes(tp)) {
              droppedNoise += 1;
              continue;
            }
          }
          const txt = String(r[contentIdx] || "").trim();
          if (!txt || SYSTEM_NOISE_RE.test(txt)) {
            droppedNoise += 1;
            continue;
          }
          let sp = "她";
          if (isSenderIdx >= 0) {
            const v = String(r[isSenderIdx] || "").trim().toLowerCase();
            sp = v === "1" || v === "true" || v === "是" ? "我" : (senderIdx >= 0 ? String(r[senderIdx] || "").trim() : "") || "她";
          } else if (senderIdx >= 0) {
            sp = String(r[senderIdx] || "").trim() || "她";
          }
          rows.push({ speaker: sp, text: txt });
        }
        return { format: "csv", rows, droppedNoise };
      }
    }
  }

  // 3) 带真实说话人名字的纯文本 / PC 微信复制记录（优先保留原始说话人名，便于自动拆出多位聊天对象）
  const rawLines = clean.split(/\r?\n/);
  const explicitRows: RawRow[] = [];
  const WECHAT_HDR_RE = /^([^\s:：]{1,20})\s+(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}\s+)?\d{1,2}:\d{2}(?::\d{2})?$/;
  const INLINE_SPK_RE = /^([^\s:：]{1,16})[:：]\s*(.+)$/;
  let pendingSpeaker = "";
  let explicitHits = 0;

  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line) continue;
    const hm = WECHAT_HDR_RE.exec(line);
    if (hm) {
      pendingSpeaker = hm[1].trim();
      explicitHits += 1;
      continue;
    }
    if (pendingSpeaker) {
      if (!SYSTEM_NOISE_RE.test(line)) {
        explicitRows.push({ speaker: pendingSpeaker, text: line });
      } else {
        droppedNoise += 1;
      }
      pendingSpeaker = "";
      continue;
    }
    const im = INLINE_SPK_RE.exec(line);
    if (im && !/^https?$/i.test(im[1])) {
      const sp = im[1].trim();
      const txt = im[2].trim();
      explicitHits += 1;
      if (!txt || SYSTEM_NOISE_RE.test(txt)) {
        droppedNoise += 1;
      } else {
        explicitRows.push({ speaker: sp, text: txt });
      }
    }
  }

  if (explicitHits >= 2 && explicitRows.length >= 2) {
    return { format: "txt", rows: explicitRows, droppedNoise };
  }

  // 4) 兜底：无显式说话人前缀的纯文本（复用增强后的 ingest.ts）
  const parsed = ingest(clean, "auto");
  const rows: RawRow[] = [];
  for (const ln of parsed.lines) {
    const m = /^(她|我)：([\s\S]+)$/.exec(ln);
    if (!m) continue;
    const txt = m[2].trim();
    if (!txt || SYSTEM_NOISE_RE.test(txt)) {
      droppedNoise += 1;
      continue;
    }
    rows.push({ speaker: m[1], text: txt });
  }
  return { format: "txt", rows, droppedNoise: droppedNoise + parsed.dropped.length };
}

/** 从脱敏后的单联系人对话里本地自动提炼「她的档案」与高价值记忆要点（0 云端调用）。 */
export function extractContactProfile(
  contactName: string,
  msgs: ChatMsg[],
  existing?: Partial<Relation> | null,
): { profile: Relation; facts: string[] } {
  const herMsgs = msgs.filter((m) => m.side === "她").map((m) => m.text);
  const myMsgs = msgs.filter((m) => m.side === "我").map((m) => m.text);
  const herAll = herMsgs.join("\n");
  const allText = msgs.map((m) => m.text).join("\n");

  const profile: Relation = {
    name: existing?.name?.trim() || contactName.trim() || "",
    age: existing?.age?.trim() || "",
    mbti: existing?.mbti?.trim() || "",
    zodiac: existing?.zodiac?.trim() || "",
    profile: existing?.profile?.trim() || "",
    stage: existing?.stage?.trim() || "",
    likes: existing?.likes?.trim() || "",
    met: existing?.met?.trim() || "",
    taboo: existing?.taboo?.trim() || "",
  };

  // 1) 年龄（从她自述提取）
  if (!profile.age) {
    const ageM = /(?:我(?:今年|刚|都)?|本人)\s*([12]\d|3\d)\s*岁/u.exec(herAll);
    const bornM = /(?:我是?|本人)\s*(9\d|0[0-6])\s*年(?:的|生)?/u.exec(herAll);
    if (ageM) {
      profile.age = ageM[1];
    } else if (bornM) {
      const yy = Number(bornM[1]);
      const year = yy >= 80 ? 1900 + yy : 2000 + yy;
      const calc = new Date().getFullYear() - year;
      if (calc >= 18 && calc <= 45) profile.age = String(calc);
    }
  }

  // 2) MBTI
  if (!profile.mbti) {
    const mbtiM = /\b([IE][NS][FT][JP])\b/i.exec(herAll);
    if (mbtiM) profile.mbti = mbtiM[1].toUpperCase();
  }

  // 3) 星座
  if (!profile.zodiac) {
    const zM = /(白羊|金牛|双子|巨蟹|狮子|处女|天秤|天蝎|射手|摩羯|水瓶|双鱼)座?/u.exec(herAll);
    if (zM) profile.zodiac = zM[1];
  }

  // 4) 画像标签（职业 / 学业 / 宠物 / 作息）
  const traits: string[] = [];
  const traitRules: [RegExp, string][] = [
    [/(?:大一|大二|大三|大四|本科|在读)/u, "在校学生"],
    [/(?:研一|研二|研三|研究生|读研|考研|读博)/u, "研究生/备考中"],
    [/(?:设计师|画画|美工|插画|UI)/iu, "设计相关"],
    [/(?:程序员|写代码|前端|后端|开发|互联网)/u, "互联网/技术"],
    [/(?:老师|教书|上课|带班|教培)/u, "教师/教育"],
    [/(?:医院|值班|夜班|护士|医生|诊所)/u, "医疗相关"],
    [/(?:金融|投行|审计|会计|银行|券商)/u, "金融/财务"],
    [/(?:运营|市场|新媒体|自媒体|博主|小红书)/u, "运营/新媒体"],
    [/(?:养了?只?猫|我家猫|铲屎|主子|猫咪)/u, "养猫"],
    [/(?:养了?只?狗|遛狗|我家狗|小狗)/u, "养狗"],
    [/(?:经常加班|加班到|天天加班|996|太忙了)/u, "工作较忙常加班"],
    [/(?:失眠|熬夜|夜猫子|两点才睡|三点睡)/u, "偏夜猫子作息"],
  ];
  for (const [re, label] of traitRules) {
    if (re.test(herAll) && !traits.includes(label)) traits.push(label);
    if (traits.length >= 4) break;
  }
  if (!profile.profile && traits.length) {
    profile.profile = traits.join("，");
  }

  // 5) 喜好
  const likesSet = new Set<string>();
  const likeDict: [RegExp, string][] = [
    [/火锅/u, "火锅"],
    [/日料|刺身|寿司|烧鸟/u, "日料"],
    [/烤肉|烧烤/u, "烤肉"],
    [/奶茶|果茶/u, "奶茶"],
    [/咖啡|美式|拿铁/u, "咖啡"],
    [/喝酒|小酌|微醺|清吧|鸡尾酒|威士忌|红酒/u, "小酌/清吧"],
    [/甜品|蛋糕|提拉米苏|冰淇淋/u, "甜品"],
    [/看展|美术馆|博物馆/u, "看展"],
    [/电影|看片/u, "电影"],
    [/健身|普拉提|瑜伽|跑步/u, "健身/运动"],
    [/滑雪|徒步|露营|潜水/u, "户外运动"],
    [/旅游|旅行|出游|海边/u, "旅行"],
    [/拍照|摄影/u, "拍照"],
    [/音乐节|演唱会|livehouse/iu, "音乐现场"],
    [/猫|猫咪/u, "猫"],
    [/狗|小狗/u, "狗"],
  ];
  for (const [re, label] of likeDict) {
    if (re.test(herAll)) likesSet.add(label);
    if (likesSet.size >= 6) break;
  }
  if (!profile.likes && likesSet.size) {
    profile.likes = Array.from(likesSet).join("、");
  }

  // 6) 怎么认识
  if (!profile.met) {
    const metRules: [RegExp, string][] = [
      [/朋友介绍|闺蜜介绍|同事介绍/u, "朋友介绍"],
      [/探探/u, "探探"],
      [/soul/iu, "Soul"],
      [/青藤/u, "青藤之恋"],
      [/牵手/u, "牵手"],
      [/小红书/u, "小红书"],
      [/抖音/u, "抖音"],
      [/同事|一个公司|同部门/u, "同事"],
      [/同学|校友|一个学校/u, "同学/校友"],
      [/聚会|局上|朋友局|酒吧认识/u, "线下聚会"],
      [/健身房/u, "健身房"],
    ];
    for (const [re, label] of metRules) {
      if (re.test(allText)) {
        profile.met = label;
        break;
      }
    }
  }

  // 7) 雷区 / 不能碰
  const taboos: string[] = [];
  const tabooRules: [RegExp, string][] = [
    [/(?:刚分手|前男友|前任|上一段)/u, "慎提前任/上一段感情"],
    [/(?:不吃香菜|讨厌香菜)/u, "不吃香菜"],
    [/(?:不吃辣|不能吃辣|忌辣)/u, "不能吃辣"],
    [/(?:不喝酒|酒精过敏|不能喝)/u, "不喝酒/注意饮酒"],
    [/(?:讨厌油腻|烦死油腻|别油)/u, "反感油腻套路"],
    [/(?:别催|最烦催|压力大)/u, "别催促施压"],
    [/(?:太快了|慢慢来|不太习惯)/u, "节奏别推太急"],
    [/(?:社恐|怕生|慢热)/u, "偏慢热，降防备优先"],
  ];
  for (const [re, label] of tabooRules) {
    if (re.test(herAll) && !taboos.includes(label)) taboos.push(label);
    if (taboos.length >= 3) break;
  }
  if (!profile.taboo && taboos.length) {
    profile.taboo = taboos.join("；");
  }

  // 8) 关系阶段自动判断（按条数、双向字数比、见面/暧昧线索）
  if (!profile.stage) {
    const herChars = herMsgs.reduce((acc, s) => acc + s.length, 0);
    const myChars = myMsgs.reduce((acc, s) => acc + s.length, 0);
    const ratio = myChars > 0 ? herChars / myChars : 1;
    const metAlready = /(?:上次见面|昨天见|跟你出来|送我回家|下次再约|那次一起)/u.test(allText);
    const flirtHigh = /(?:想你|抱抱|亲|宝宝|晚安.*梦|睡不着陪我|来我家|去你家)/u.test(herAll);
    const dateTalk = /(?:周末|吃饭|喝一杯|看电影|见一面|出来玩|有空)/u.test(allText);

    if (msgs.length <= 10) {
      profile.stage = "刚加微信 · 初识破冰期";
    } else if (flirtHigh && metAlready) {
      profile.stage = "高热暧昧期 · 已见过面";
    } else if (metAlready) {
      profile.stage = "线下已见面 · 熟悉推进期";
    } else if (ratio < 0.45 && herMsgs.length >= 4) {
      profile.stage = "偏冷观望期 · 她回复偏短，控需求感";
    } else if (dateTalk && ratio >= 0.7) {
      profile.stage = "拉扯升温期 · 已聊到见面窗口";
    } else {
      profile.stage = `熟悉互动期 · 已导入 ${msgs.length} 条记录`;
    }
  }

  // 9) 提炼高价值「记住的事」（最多 12 条，去重且仅取含具体生活信息的她方消息）
  const factCue =
    /(?:喜欢|爱吃|讨厌|不吃|养了|我家猫|我家狗|下周|周末|准备去|计划去|打算去|生日|加班|出差|旅游|考试|考研|搬家|感冒|生病|过敏|公司|学校|住在|老家|岁|座|MBTI|朋友介绍|慢热|前任|前男友|不喝酒|设计师|程序员)/iu;
  const facts: string[] = [];
  const seenFact = new Set<string>();
  for (let i = herMsgs.length - 1; i >= 0 && facts.length < 12; i--) {
    const t = herMsgs[i].trim();
    if (t.length < 6 || t.length > 64) continue;
    if (!factCue.test(t)) continue;
    const norm = t.replace(/[\s\p{P}]/gu, "");
    if (seenFact.has(norm)) continue;
    seenFact.add(norm);
    facts.push(t);
  }
  facts.reverse();

  return { profile, facts };
}

/**
 * 一站式本地解析 + 4 类非私聊校验 + 8 类 PII 脱敏 + 自动建档预览。
 * 全程纯函数在浏览器本地运行，不发任何网络请求。
 */
export function buildContactImportPreview(args: {
  contactName: string;
  rawText: string;
  fileName?: string;
  herSpeaker?: string;
  maxMessages?: number;
  sanitize?: SanitizeOptions;
  existingProfile?: Partial<Relation> | null;
}): ContactImportPreview {
  const contactName = String(args.contactName || "").trim();
  const { format, rows, droppedNoise } = parseRawRecords(args.rawText, args.fileName);

  // 统计非「我」的说话人候选，方便用户多说话人文件里指定哪一个是「她」
  const speakerCounts = new Map<string, number>();
  for (const r of rows) {
    const sp = r.speaker.trim();
    if (!sp || ME_SPEAKERS.has(sp.toLowerCase())) continue;
    speakerCounts.set(sp, (speakerCounts.get(sp) || 0) + 1);
  }
  const speakers = Array.from(speakerCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([k]) => k);

  let filterVerdict = classifyWeChatChat(
    contactName,
    rows.slice(0, 80).map((r) => r.text),
  );
  if (!filterVerdict.blocked && !args.herSpeaker && speakers.length >= 3) {
    filterVerdict = {
      blocked: true,
      category: "group",
      label: "群聊",
      reason: `检测到 ${speakers.length} 位不同发言人，疑似群聊记录`,
      title: contactName,
    };
  }

  const selectedHerSpeaker =
    args.herSpeaker && speakers.includes(args.herSpeaker)
      ? args.herSpeaker
      : speakers.find((s) => contactName && s.includes(contactName)) || speakers[0] || "她";

  const sanitizeOpts = args.sanitize ?? DEFAULT_SANITIZE;
  const redacted = emptyRedact();
  const mapped: ChatMsg[] = [];
  let extraDropped = 0;

  for (const r of rows) {
    const sp = r.speaker.trim();
    const low = sp.toLowerCase();
    let side: "她" | "我" | null = null;
    if (ME_SPEAKERS.has(low)) {
      side = "我";
    } else if (HER_SPEAKERS.has(low) || sp === selectedHerSpeaker || speakers.length <= 1) {
      side = "她";
    } else {
      // 文件里混入第三方发言时直接忽略，确保只导入选定的单个聊天对象
      extraDropped += 1;
      continue;
    }

    const cleanTxt = sanitizeLine(r.text, sanitizeOpts, redacted);
    if (!cleanTxt) {
      extraDropped += 1;
      continue;
    }
    mapped.push({ side, text: cleanTxt });
  }

  const maxMessages = Math.max(20, Math.min(500, Number(args.maxMessages) || 200));
  const capped = mapped.length > maxMessages ? mapped.slice(-maxMessages) : mapped;
  const herCount = capped.filter((m) => m.side === "她").length;
  const myCount = capped.filter((m) => m.side === "我").length;

  // 单向广播/推送特征检测（0 条我方发言 + 多条长推送/链接/活动通知 → 公众号/服务号）
  if (!filterVerdict.blocked && myCount === 0 && herCount >= 3) {
    const herTexts = capped.filter((m) => m.side === "她").map((m) => m.text);
    const avgLen = herTexts.reduce((acc, s) => acc + s.length, 0) / herTexts.length;
    const promoHits = herTexts.filter((s) =>
      /(?:点击|立即|限时|优惠|活动|通知|提醒|公告|\[链接\]|文章|转发|抽奖|福利|领取|预约|关注|订阅|退订|账单|订单|快递|验证码)/.test(s),
    ).length;
    if (promoHits >= 2 || (avgLen >= 42 && promoHits >= 1)) {
      filterVerdict = {
        blocked: true,
        category: "official",
        label: "公众号 / 订阅号",
        reason: "检测到单向推送/通知特征，疑似公众号或服务号",
        title: contactName,
      };
    }
  }

  const { profile, facts } = extractContactProfile(
    contactName || (selectedHerSpeaker !== "她" ? selectedHerSpeaker : ""),
    capped,
    args.existingProfile,
  );

  return {
    contactName: contactName || profile.name || "",
    filterVerdict,
    format,
    speakers,
    selectedHerSpeaker,
    msgs: capped,
    totalParsed: mapped.length,
    herCount,
    myCount,
    droppedNoise: droppedNoise + extraDropped,
    redacted,
    profile,
    facts,
  };
}

export interface DiscoveredContact {
  id: string;
  contactName: string;
  sourceLabel: string;
  rawText: string;
  fileName?: string;
  herSpeaker?: string;
  preview: ContactImportPreview;
  /** 非私聊对象（群聊/公众号/服务号）默认不勾选，可由用户手动勾选覆盖 */
  defaultSelected: boolean;
}

function cleanFileBaseName(fileName?: string): string {
  if (!fileName) return "";
  return fileName
    .replace(/\.(txt|csv|json)$/i, "")
    .replace(/[-_\s]*(聊天记录|chat|export|wechat|记录|备份|消息).*$/i, "")
    .trim()
    .slice(0, 24);
}

/**
 * 自动从单个导出文件或粘贴文本中发现一个或多个聊天对象，形成可供多选/全不选的对象列表。
 * 支持：
 *   1. 多对象 JSON（`{ "小雨": [...], "林夕": [...] }` 或 `{ contacts: [{ name, messages }] }`）
 *   2. 多说话人 TXT / CSV（按检测到的说话人自动拆成可选对象）
 *   3. 单对象导出文件（优先取说话人名或文件名，无需用户手打名字）
 */
export function discoverContactsFromSource(args: {
  rawText: string;
  fileName?: string;
  sourceLabel?: string;
  fallbackName?: string;
  maxMessages?: number;
  sanitize?: SanitizeOptions;
  forcedVerdict?: WeChatFilterVerdict;
}): DiscoveredContact[] {
  const raw = String(args.rawText || "").replace(ZERO_WIDTH, "").trim();
  if (!raw) return [];
  const sourceLabel = args.sourceLabel || args.fileName || "粘贴记录";
  const fileBase = cleanFileBaseName(args.fileName);

  // 1) 多对象 JSON 导出（如 { "林夕": [...], "小雨": [...] } 或 { contacts: [...] }）
  if (raw.startsWith("{") || raw.startsWith("[")) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      const multiEntries: { name: string; items: unknown[] }[] = [];
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        if (Array.isArray(rec.contacts)) {
          for (const item of rec.contacts) {
            if (item && typeof item === "object") {
              const obj = item as Record<string, unknown>;
              const nm = String(obj.name || obj.contact || obj.nickname || obj.title || "").trim();
              const arr = Array.isArray(obj.messages)
                ? obj.messages
                : Array.isArray(obj.msgs)
                  ? obj.msgs
                  : Array.isArray(obj.records)
                    ? obj.records
                    : null;
              if (nm && arr && arr.length) multiEntries.push({ name: nm, items: arr });
            }
          }
        } else if (!Array.isArray(rec.messages) && !Array.isArray(rec.msgs) && !Array.isArray(rec.records)) {
          for (const [k, v] of Object.entries(rec)) {
            if (Array.isArray(v) && v.length > 0 && k.trim()) {
              multiEntries.push({ name: k.trim(), items: v });
            }
          }
        }
      }
      if (multiEntries.length > 0) {
        return multiEntries
          .map((entry, idx) => {
            const subRaw = JSON.stringify(entry.items);
            const preview = buildContactImportPreview({
              contactName: entry.name,
              rawText: subRaw,
              fileName: `${entry.name}.json`,
              maxMessages: args.maxMessages,
              sanitize: args.sanitize,
            });
            return {
              id: `${sourceLabel}::${entry.name}::${idx}`,
              contactName: preview.contactName || entry.name,
              sourceLabel,
              rawText: subRaw,
              fileName: `${entry.name}.json`,
              preview,
              defaultSelected: preview.msgs.length > 0 && !preview.filterVerdict.blocked,
            };
          })
          .filter((c) => c.preview.msgs.length > 0);
      }
    } catch {
      /* 非标准 JSON 走常规解析 */
    }
  }

  // 2) 常规 TXT / CSV / 单数组 JSON：先探测全部说话人
  const probe = buildContactImportPreview({
    contactName: fileBase || args.fallbackName || "",
    rawText: raw,
    fileName: args.fileName,
    maxMessages: args.maxMessages,
    sanitize: args.sanitize,
  });

  // 如果文件里包含多个独立说话人（且文件本身不是已明确单对象命名的）：
  // 先判断整体是否就是一段群聊记录（如命中群聊正文特征，或同一份文件里出现 >=3 位发言人且无我方分段对话），
  // 是群聊就直接标为拦截，绝不拆成十几个假联系人。
  const distinctSpeakers = probe.speakers.filter(
    (s) => s && s !== "她" && !ME_SPEAKERS.has(s.toLowerCase()),
  );
  const wholeLooksGroup =
    probe.filterVerdict.blocked && probe.filterVerdict.category === "group";
  if (distinctSpeakers.length === 2 && !fileBase && !wholeLooksGroup) {
    const rawParsed = parseRawRecords(raw, args.fileName);
    const grouped = new Map<string, RawRow[]>();
    let activeSpeaker = distinctSpeakers[0];
    for (const r of rawParsed.rows) {
      const sp = r.speaker.trim();
      if (ME_SPEAKERS.has(sp.toLowerCase())) {
        if (activeSpeaker) {
          const arr = grouped.get(activeSpeaker) ?? [];
          arr.push(r);
          grouped.set(activeSpeaker, arr);
        }
      } else if (distinctSpeakers.includes(sp)) {
        activeSpeaker = sp;
        const arr = grouped.get(sp) ?? [];
        arr.push(r);
        grouped.set(sp, arr);
      }
    }
    const out: DiscoveredContact[] = [];
    for (let i = 0; i < Math.min(distinctSpeakers.length, 12); i++) {
      const sp = distinctSpeakers[i];
      const subRows = grouped.get(sp) ?? [];
      const subRaw = subRows.map((r) => `${r.speaker}：${r.text}`).join("\n");
      if (!subRaw.trim()) continue;
      const preview = buildContactImportPreview({
        contactName: sp,
        rawText: subRaw,
        fileName: args.fileName,
        herSpeaker: sp,
        maxMessages: args.maxMessages,
        sanitize: args.sanitize,
      });
      if (preview.msgs.length === 0) continue;
      out.push({
        id: `${sourceLabel}::${sp}::${i}`,
        contactName: preview.contactName || sp,
        sourceLabel,
        rawText: subRaw,
        fileName: args.fileName,
        herSpeaker: sp,
        preview,
        defaultSelected: !preview.filterVerdict.blocked,
      });
    }
    if (out.length > 0) return out;
  }

  const autoName =
    fileBase ||
    (probe.selectedHerSpeaker && probe.selectedHerSpeaker !== "她" ? probe.selectedHerSpeaker : "") ||
    (args.fallbackName && args.fallbackName !== "默认" ? args.fallbackName : "") ||
    "微信对象";
  const finalPreview =
    autoName !== probe.contactName
      ? buildContactImportPreview({
          contactName: autoName,
          rawText: raw,
          fileName: args.fileName,
          herSpeaker: probe.selectedHerSpeaker !== "她" ? probe.selectedHerSpeaker : undefined,
          maxMessages: args.maxMessages,
          sanitize: args.sanitize,
        })
      : probe;

  const mergedPreview =
    args.forcedVerdict?.blocked && !finalPreview.filterVerdict.blocked
      ? { ...finalPreview, filterVerdict: args.forcedVerdict }
      : finalPreview;

  if (mergedPreview.msgs.length === 0) return [];
  return [
    {
      id: `${sourceLabel}::${autoName}::0`,
      contactName: mergedPreview.contactName || autoName,
      sourceLabel,
      rawText: raw,
      fileName: args.fileName,
      herSpeaker: mergedPreview.selectedHerSpeaker !== "她" ? mergedPreview.selectedHerSpeaker : undefined,
      preview: mergedPreview,
      defaultSelected: !mergedPreview.filterVerdict.blocked,
    },
  ];
}

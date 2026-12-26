// 意图识别：她这句话到底在要什么。
// 对应 `server/fusion_intent.py`，句式与顺序逐条照搬。
//
// 判据只收高精度句式 —— 宁可漏，不可错。错了会把她往反方向带。

export interface IntentPattern {
  name: string;
  pattern: string;
}

export const PATTERNS: IntentPattern[] = [
  {
    name: "complaint_no_initiative",
    pattern:
      "(你(最近|这几天|怎么|都|老是)?(怎么|为什么)?(都)?不(找|理|联系|回)我)" +
      "|(是不是不想理我)|(你是不是(有|喜欢)别人)|(你把我忘了)",
  },
  {
    name: "preoccupied",
    pattern:
      "(和|跟)(闺蜜|朋友|同学|室友|同事|家人|我妈|我爸)?.*(出去玩|出去逛|看电影|吃饭|旅游)" +
      "|(我(周末|明天|今天|晚上)?(有|要)(事|约|安排))",
  },
  {
    name: "relationship_check",
    pattern:
      "(我们(算|是)什么(关系)?)|(我们是不是发展太快)|(你到底(想|要)(怎样|怎么样)|什么想法)" +
      "|(你对我(是|什么)(感觉|想法))",
  },
  { name: "cold_signal", pattern: "(她(好像|似乎)?(回了个|只回了|只回|没回|没理我|不理我|不太想理|不想理))|(没下文)" },
  { name: "family_pressure", pattern: "((我妈|我爸妈|家里人|家里|亲戚).{0,6}(催|说|问|念|逼))" },
  {
    name: "distress",
    pattern:
      "(被(领导|老板|老师|我妈|我爸|同事).{0,6}(骂|说|凶))|(好委屈)|(我(好|很|特别)(难过|难受|烦|累))" +
      "|(想哭)|(崩溃)|(有点|好|很|太|挺|真的)(累|困|乏)(了|的|啊)?" +
      "|(烦死(了|啊|啦|的)?|心情不好|不开心|郁闷)",
  },
  { name: "ping", pattern: "^(在吗|在不在|忙吗|在干嘛|在干什么|干嘛呢)[？?。.!！~～\\s]*$" },
  { name: "reporting", pattern: "^(到家了|到了|到家|吃了|在路上了|出发了|我到了)[。.!！~～\\s]*$" },
  {
    name: "closing",
    pattern:
      "^(哦|噢|嗯|恩|行|好|好吧|知道了|随便|晚安|睡了|先这样|拜拜)[。.!！~～]*$" +
      "|^(晚安|早点睡|我先睡|明天见|先忙了)[。.!！~～，,\\s]*(明天见)?$" +
      "|^(随便|都行|随你|你定)(吧|啊|呗|呀)?[。.!！~～\\s]*$",
  },
  {
    name: "invite_push",
    pattern:
      "(几点(见|到|开始))|(在哪(见|碰|等))|(什么时候(见|碰))|(我(订|定)了)" +
      "|((明天|今天|后天|周末|晚上|下午).{0,4}(有空|有时间|方便|可以吗|行吗))" +
      "|((要不要|要不|改天|下次|这周|下周).{0,6}(一起|去|看|吃|玩|逛))" +
      "|((明天|今天|周末|晚上|下午).{0,6}(一起|去|看|吃|玩|逛))" +
      "|(老地方)",
  },
];

export const DIRECTIVES: Record<string, string> = {
  complaint_no_initiative:
    "她在抱怨你不主动。别用邀约岔开她的话——先承认一件具体的事" +
    "（你确实忙/确实回慢了），再给一个明确的时间点让她看见你不是敷衍。" +
    "不要解释苦衷，不要反过来说她也没找我，也不要给选择题。",
  preoccupied:
    "她已经有安排了，这时邀约就是撞墙。接她说的细节（跟谁、去哪、玩什么），" +
    "把「下次」轻轻埋一句就好，别问「那什么时候有空」，也别给选择题。",
  relationship_check:
    "她在要一个态度，不是要方案。给一句明确的定位（不含糊、不回避），" +
    "再加一个具体动作证明，别用「顺其自然」这类话糊过去。",
  distress:
    "她在难受。只回应情绪和具体那件事，不给建议、不讲道理、不追问细节。" +
    "要让她觉得你听懂了，不是要帮她解决。",
  closing: "她在收尾。回一句或不回，停干净，别开新话题、别留钩子。",
  family_pressure:
    "她在说家里催她。别帮她骂她妈，也别给解决方案——那是把她架上对抗的位置。" +
    "接住她的烦，给一句站在她这边的短话，不加建议。",
  cold_signal:
    "用户在描述她的冷淡。这时**不要追问、不要求证**（「你怎么了」「是不是我哪句说错了」都是减分）。" +
    "给用户一个降频的动作：隔一天再自然出现一次，说一句跟关系无关的具体事。",
  ping:
    "她只是在确认你在不在。回一句短的、带一点具体内容（在做什么），" +
    "不要长段落、不要立刻反问她「怎么了」。",
  reporting:
    "她在报备（到家了/吃了）。回一句短的确认和一个轻的情绪词就够，" +
    "别追问细节，也别借此开启新话题。",
  conflict_repair:
    "刚有过不愉快（她收着话、或你失约过），这句话是台阶，不是真的在约时间。" +
    "先认下那件具体的事，一句话，不解释苦衷、不反过来怪她。" +
    "认完就停：这一轮不要再提下次约时间——那是把台阶跳过去了。" +
    "也不要问她「还在生气吗」。",
  conflict_soft:
    "她的话里有收着的味道（行吧/随便），但你这边没有具体过错。" +
    "不要急着推进，也不要追问情绪；用一句轻松的话把气氛接回来，短一点。",
  invite_push: "她在推进见面。直接给一个确定的时间和地点，别给两个让她挑、别反问。",
};

export const ANTI_TEMPLATE = "不要用「A 还是 B 你挑一个」这类句式，不要把选择推回给她";

export const SEARCH_TERMS: Record<string, string> = {
  complaint_no_initiative: "抱怨 不主动 不找我 冷淡 消息少 消失 回应慢",
  preoccupied: "有安排 和朋友出去 没空 拒绝 推脱 改期",
  relationship_check: "关系定位 发展太快 确定关系 态度 表白",
  distress: "难过 委屈 情绪 倾诉 安慰 被骂 累",
  closing: "收尾 结束 晚安 不聊了 冷淡",
  family_pressure: "家庭 催婚 父母 压力 念叨",
  cold_signal: "冷淡 不回 敷衍 降温 抽离",
  ping: "开场 试探 在吗 开启话题",
  reporting: "报备 到家 行程 简短回应",
  conflict_repair: "冲突 修复 台阶 认错 失约 冷战",
  conflict_soft: "收着 别扭 情绪 缓和 台阶",
  invite_push: "邀约 见面 时间 地点 定时间 约会",
};

const WITHDRAW_RE = /^(行吧|随便|算了|没事|不用了|知道了|你忙|你忙吧|呵呵|拜拜)[。.!！~～\s]*$/;
const COMPLAINT_RE = /(放我鸽子|爽约|鸽我|不回我|不理我|敷衍|你是不是忘了|你忘了|又迟到|说好)/;
const EXCUSE_RE = /(临时有事|在忙|忘了|手机没电|加班|出差|没看到)/;
const ACK_RE = /^(哦|噢|嗯|恩|行|好|好吧|行吧|随便|哦哦|嗯嗯|知道了|不用了)[。.!！~～\s]*$/;
const NEUTRAL_RE =
  /^(明天再说|改天再说|改天|再说吧|以后再说|那算了|你忙|你忙吧)(吧|啊|呗|呀)?[。.!！~～\s]*$/;

/** 最近两三句里有没有冲突。返回 [是不是冲突, 依据]。 */
export function conflictRecent(history: string[] | null | undefined): [boolean, string[]] {
  const recent = (history ?? []).map((h) => String(h).trim()).slice(-4);
  const hit: string[] = [];
  for (const line of recent) {
    const said = line.slice(0, 4).includes("：") ? line.split("：").slice(1).join("：") : line;
    const w = WITHDRAW_RE.exec(said);
    const c = COMPLAINT_RE.exec(said);
    const e = EXCUSE_RE.exec(said);
    if (w) hit.push(`她说「${said.slice(0, 8)}」`);
    else if (c) hit.push(`她提过「${c[0]}」`);
    else if (e) hit.push(`你解释过「${e[0]}」`);
  }
  return [hit.length >= 1, hit.slice(0, 2)];
}

const LEADIN_RE = /^(她说|她：|她发|对方说|她刚才说)[：:，,\s]*/;

/** 用户常把话写成「她说：……」，判意图前先把这层壳去掉。 */
export function stripLeadin(text: string): string {
  let s = (text ?? "").trim();
  for (let i = 0; i < 2; i++) {
    const s2 = s.replace(LEADIN_RE, "");
    if (s2 === s) break;
    s = s2.trim();
  }
  return s;
}

const YOU_TIRED_RE = /你.{0,3}(累|困|辛苦)/;
const STRONG_DISTRESS_RE =
  /委屈|难过|想哭|崩溃|郁闷|烦死|被(领导|老板|老师|同事|我妈|我爸)|想(早点|先)?(回去|回家|睡|走)/;

function distressOk(s: string): boolean {
  if (STRONG_DISTRESS_RE.test(s)) return true;
  if (YOU_TIRED_RE.test(s)) return false;
  if (s.includes("我") || s.includes("她")) return true;
  return /^(今天|最近|现在|这两天)?(好|很|太|真的|真|有点|超级)?(累|困|乏)/.test(s);
}

export type IntentHit = [string | null, string | null];

export function detect(text: string, history?: string[] | null): IntentHit {
  if (history && history.length) {
    const s0 = stripLeadin(text);
    if (s0) {
      const [conflicted, why] = conflictRecent(history);
      if (conflicted) {
        const c = COMPLAINT_RE.exec(s0);
        if (c) return ["conflict_repair", c[0]];
        if (NEUTRAL_RE.test(s0) || WITHDRAW_RE.test(s0)) {
          return ["conflict_repair", why[0] ?? s0.slice(0, 10)];
        }
        if (ACK_RE.test(s0)) return ["conflict_soft", why[0] ?? s0.slice(0, 10)];
      }
    }
  }
  return detectPlain(text);
}

export function detectPlain(text: string): IntentHit {
  const s = stripLeadin(text);
  if (!s) return [null, null];
  for (const p of PATTERNS) {
    const m = new RegExp(p.pattern).exec(s);
    if (!m) continue;
    if (p.name === "distress" && !distressOk(s)) continue;
    return [p.name, m[0].slice(0, 20)];
  }
  return [null, null];
}

/** 给模型的具体动作。判不出来返回空串 —— 不硬塞。 */
export function directive(text: string, history?: string[] | null): [string, string | null] {
  const [name] = detect(text, history);
  if (!name) return ["", null];
  return [DIRECTIVES[name] ?? "", name];
}

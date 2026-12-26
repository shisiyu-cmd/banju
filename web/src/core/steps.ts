/** 三步剧本（与 `server/fusion_steps.py` / skill `plan3.py` 逐字对齐）。
 *
 * 单句再好也只是单句：她接了这条，手里得有第二条；她不接，得知道停几小时。
 * 目标只有三个：keep（维持线）/ wechat（换渠道）/ date（见面）。
 */
export const STAGE_IDX: Record<string, number> = { 初识: 0, 网聊: 1, 暧昧: 2, 约会: 3, 关系: 4 };

const REFUSE: Record<string, string[]> = {
  wechat: ["微信就算了", "不加", "不换", "这多不好", "算了哈", "不加你"],
  date: ["再说吧", "改天吧", "下次吧", "不太方便", "看情况"],
};

export interface Turn {
  n: number;
  目标: string;
  动作: string;
  判据: string;
  失败: string;
}

export interface StepsResult {
  goal: string;
  ok: boolean;
  missing: string[];
  turns: Turn[];
  note: string[];
  stage: string;
  her_msgs: number;
  me_msgs: number;
}

export interface StepsRec {
  ctx?: string[] | null;
  stage?: unknown;
  channel?: string | null;
  loops?: Array<{ text?: string; status?: string }> | null;
  memory?: {
    stage?: unknown;
    channel?: string | null;
    inside?: string | null;
    taboo?: string | null;
    her_msgs?: unknown;
    me_msgs?: unknown;
  } | null;
}

function stageName(v: unknown): string | null {
  if (v && typeof v === "object") {
    const o = v as { name?: unknown; stage?: unknown };
    const s = String(o.name ?? o.stage ?? "").trim();
    return s || null;
  }
  if (typeof v === "string") return v.trim() || null;
  return null;
}

function count(rec: StepsRec): [number, number] {
  let her = 0;
  let me = 0;
  for (const line of rec.ctx ?? []) {
    const s = String(line);
    if (s.startsWith("她")) her += 1;
    else if (s.startsWith("我")) me += 1;
  }
  return [her, me];
}

function metrics(rec: StepsRec) {
  const mem = rec.memory ?? {};
  let [her, me] = count(rec);
  if (typeof mem.her_msgs === "number") her = mem.her_msgs;
  if (typeof mem.me_msgs === "number") me = mem.me_msgs;
  const loops = (rec.loops ?? []).filter((l) => (l?.status ?? "open") === "open");
  return {
    stage: stageName(mem.stage) ?? stageName(rec.stage) ?? "网聊",
    her_msgs: her,
    me_msgs: me,
    loops,
    channel: rec.channel ?? mem.channel ?? "wechat",
    inside: String(mem.inside ?? "").trim(),
    taboo: mem.taboo ?? "",
  };
}

function blocked(rec: StepsRec, goal: string, n = 8): string {
  const pats = REFUSE[goal];
  if (!pats) return "";
  const recent = (rec.ctx ?? []).slice(-n).reverse();
  for (const line of recent) {
    if (line.startsWith("我")) continue;
    for (const p of pats) if (line.includes(p)) return p;
  }
  return "";
}

function gate(goal: string, m: ReturnType<typeof metrics>, temp?: string | null): string[] {
  const miss: string[] = [];
  if (goal === "wechat") {
    if (m.channel === "wechat") return ["已经在微信里了"];
    if (m.her_msgs < 3) miss.push(`她还没回够 3 条（现在 ${m.her_msgs} 条）：她对你还没形成印象`);
    if (temp === "凉") miss.push("温度还是凉：这时候提换地方，像在推销");
  } else if (goal === "date") {
    if ((STAGE_IDX[m.stage] ?? 1) < 3) miss.push(`阶段还在「${m.stage}」：见面是第三档以后的事`);
    miss.push("她没说空闲：没报窗口的邀约只能换到一个「再说」");
    miss.push("时间地点和花费他本人定：这里只给两个时段让他选");
  }
  return miss;
}

export function steps(
  rec: StepsRec,
  opts: { goal?: string; temp?: string | null; attract?: string | null; avail?: unknown } = {},
): StepsResult {
  const m = metrics(rec);
  let goal = opts.goal ?? "auto";
  if (goal === "auto") {
    goal = (STAGE_IDX[m.stage] ?? 1) >= 3 ? "date" : m.channel !== "wechat" ? "wechat" : "keep";
  }
  const miss = gate(goal, m, opts.temp);
  const blk = goal === "wechat" || goal === "date" ? blocked(rec, goal) : "";
  if (blk) {
    miss.push(`她刚把这件事挡回来过（「${blk}」）：现在再提就是把拒绝听第二遍，先换两轮新话题，等她主动问起`);
  }
  const ok = !miss.length;

  const loop = m.loops.length ? String(m.loops[0].text ?? "") : "";
  const t1do = loop
    ? `上次她说的话里有一句你还没接：${loop}`
    : m.inside
      ? `你们的梗：${m.inside}`
      : "一张图 + 一句事实（优先级：健身 > 吃漂亮饭/喝酒 > 旅游 > 逛街）";

  const t1: Turn = {
    n: 1,
    目标: "把线接上（她这条必须能接住）",
    动作: t1do,
    判据: "她回了具体内容（不是「哦」「哈哈」「好的」），或者她反问你一句",
    失败: "只回表情包/单字 → 今晚不发第二条，隔 6 小时以上换个话题重开",
  };
  const t2: Turn = {
    n: 2,
    目标: "让她多说一句关于自己的事",
    动作: "复述她一个细节 + 你自己的判断，不提问（`你天天蹲那直播间 我是真熬不住`）",
    判据: "她给了新信息：时间、地点、人、或者一句抱怨",
    失败: "她只答一个字 → 停手，把这条当收尾；下次用第三轮的目标动作开场",
  };
  const t3: Turn =
    goal === "wechat"
      ? {
          n: 3,
          目标: "换渠道（抖音/陌陌 → 微信）",
          动作: "把换的理由说成你的问题，不是她的义务（`我抖音老漏 加你微信`）",
          判据: "她给号，或者说「你加我」",
          失败: "她打哈哈/软推 → 一句认领就收（`成 微信不提了 我嘴快`），别顶第二次",
        }
      : goal === "date"
        ? {
            n: 3,
            目标: "拿到一个具体时段（不是「有空见」）",
            动作: "给两个时段让他挑：`周六下午 / 周日晚 你挑一个`——成本和时间由他本人点头",
            判据: "她选了一个，或者说「这周不行，下周」",
            失败: "她说「再说」→ 别追问，隔两天用一件新的事重开，不提见面",
          }
        : {
            n: 3,
            目标: "把这条线留成下次能开的",
            动作: "收在一件具体的事上，别收在「那你早点睡」（`我这边也收尾了 明天有个早会`）",
            判据: "她回了，且没把话堵死",
            失败: "她没回 → 这就是正常收尾，隔 24 小时以上再开，不算失败",
          };

  const note: string[] = [];
  if (miss.length) note.push(`这个目标现在还不行：${miss.join("；")}`);
  if (m.loops.length) note.push(`你手上有 ${m.loops.length} 笔欠账（open_loops）：先捞最老的那笔，别开新话题`);
  if (m.me_msgs && m.her_msgs && m.me_msgs > m.her_msgs * 1.5) {
    note.push(`账本显示你在多给（${m.me_msgs} : ${m.her_msgs}）：这三次里至少一次只回不推`);
  }
  if (!m.inside) note.push("还没有「你们的梗」：第三轮之前最好先造一个（一次共同经历）");

  return { goal, ok, missing: miss, turns: [t1, t2, t3], note, stage: m.stage, her_msgs: m.her_msgs, me_msgs: m.me_msgs };
}

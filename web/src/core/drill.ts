// 九周任务（练的不是话术，是能力）。
//
// 对应《搭讪玩家方法 1.0》的课程顺序：社交基础 → 极简框架 → 话术结构 →
// 九周任务 → 网聊核心（投资节奏 / 升级关系地图）。
//
// 这里只放「今天能做完的一件事」，每条都能在十分钟内做完、且不需要对方配合：
// 需要真人配合的任务写在「实战」里，做不了也不影响进度 —— 打卡存在本机，
// 不上传、不排名、不发朋友圈。

export interface DrillTask {
  id: string;
  text: string;
  /** 为什么练这个（一句人话，不引术语） */
  why: string;
  /** 做不完时退到的最小版本 */
  fallback?: string;
}

export interface DrillWeek {
  week: number;
  title: string;
  /** 这一周要长出来的能力 */
  goal: string;
  tasks: DrillTask[];
}

const KEY = "mrw_drill_v1";

export const DRILL_WEEKS: DrillWeek[] = [
  {
    week: 1,
    title: "一致性",
    goal: "嘴上说的和身上做的是同一件事 —— 这是所有技巧的地基。",
    tasks: [
      { id: "w1t1", text: "今天发消息前，先停三秒：这句话是我真想说的，还是想让她觉得我有趣？", why: "停三秒就能滤掉大半「表演感」。" },
      { id: "w1t2", text: "挑一条你发过的话，删掉所有形容词，看还成不成立。", why: "靠形容词撑起来的话，一删就空 —— 那本来就是空的。", fallback: "只删「真的 / 特别 / 超级」这三个。" },
      { id: "w1t3", text: "做一件你今天本来就要做的事，然后如实说一句「刚在弄这个」。", why: "「有自己的事」是最好的一致性证明，不用演。" },
    ],
  },
  {
    week: 2,
    title: "五项社交基础",
    goal: "眼神、音量、停顿、边界、松弛 —— 这五样在文字里也能练。",
    tasks: [
      { id: "w2t1", text: "发一句不超过八个字的话，不加表情，也不补第二条。", why: "能停住的人，才不像在讨回应。" },
      { id: "w2t2", text: "把一句「你觉得呢？」删掉，换成你自己的判断。", why: "把决定权一直递出去，是最常见的掉价。" },
      { id: "w2t3", text: "今天有一句话想说但没想清楚，就先不说。", why: "松弛的一半是「可以不说话」。" },
    ],
  },
  {
    week: 3,
    title: "开场",
    goal: "三句话之内给她一个「为什么是我」的理由，而不是一个问卷。",
    tasks: [
      { id: "w3t1", text: "写三个开场，全部用陈述句，一个问号都不许有。", why: "问号让对方答，陈述让对方看见你。", fallback: "只写一个也行，但要真的不发问号。" },
      { id: "w3t2", text: "找一个你和她都出现在过的场景（店、展、同一条路），写成一句话。", why: "共同场景是最低成本的由头。" },
      { id: "w3t3", text: "对着镜子说一遍你的开场，录下来听一次。", why: "文字里的僵硬，念出来最先听出来。" },
    ],
  },
  {
    week: 4,
    title: "筛选",
    goal: "判断她值不值得你继续投入 —— 不是她看不看得上你。",
    tasks: [
      { id: "w4t1", text: "列出三个你真正在意的点（作息、说话方式、对工作的态度…）。", why: "没有标准的人，只会在乎对方的评价。" },
      { id: "w4t2", text: "今天只问一个真问题，问完等她答，不自问自答。", why: "一次一个，才有来回。" },
      { id: "w4t3", text: "回看她最近五条消息，写下她主动给过你什么信息。", why: "投资是看得见的，别靠感觉。" },
    ],
  },
  {
    week: 5,
    title: "收尾三计划",
    goal: "每次聊到一个高点，都知道下一步是哪一个具体动作。",
    tasks: [
      { id: "w5t1", text: "把「改天一起吃饭」改写成包含时间或地点的一句。", why: "含糊的邀约等于把决定权丢回去。", fallback: "只加一个时间：「周四下班后」。" },
      { id: "w5t2", text: "准备一个「换场」版本：先喝一杯，聊得动再走两步。", why: "低门槛的邀约成功率更高，也更容易被拒绝得不尴尬。" },
      { id: "w5t3", text: "准备一个「不约也留钩子」的版本。", why: "窗口半开的时候，钩子比邀约更合适。" },
    ],
  },
  {
    week: 6,
    title: "话术结构",
    goal: "一句话里：接住她 + 给一点自己 + 留一个口子，不连着问。",
    tasks: [
      { id: "w6t1", text: "把最近一条回复拆成三段，看缺哪一段。", why: "缺「自己」会变成采访，缺「口子」会聊死。" },
      { id: "w6t2", text: "写一条只有陈述、没有问题的回复，并真的发出去。", why: "陈述句是最被低估的推进方式。" },
      { id: "w6t3", text: "删掉你回复里所有的「哈哈」和「嗯嗯」，看还剩什么。", why: "语气词是最容易被当成敷衍的东西。" },
    ],
  },
  {
    week: 7,
    title: "投资节奏",
    goal: "她投入多少，你投入多少 —— 不抢跑，也不装冷；一句话里要有「我」，也要有「我们」。",
    tasks: [
      { id: "w7t1", text: "今天有一次，她回得短，你也回得短，然后停住。", why: "对等不是算计，是别把自己推上去。" },
      { id: "w7t2", text: "数一下最近十轮：你写的字是她的几倍？", why: "超过三倍，基本就是你在说服。" },
      { id: "w7t3", text: "有一天不主动开新话题，看她会不会来找你。", why: "这一步不舒服，但它给出的信息最准。", fallback: "改成晚上十点后不再发新消息。" },
      { id: "w7t4", text: "把最近十轮你说的话分成三类：聊我、聊你、聊我们，各占几成？", why: "全是「你」就是在采访她，全是「我」就是在自说自话。" },
      { id: "w7t5", text: "今天只发一句「我」：你正在做的事、刚发生的一件小事，不带问题。", why: "她得看得见你这个人，才会有后面的事。", fallback: "只写八个字以内。" },
      { id: "w7t6", text: "把一句「改天吧」换成具体的「我们」：哪天、去哪、做什么。", why: "「我们」是唯一能把聊天变成见面的句子。", fallback: "先只写时间，不发出去。" },
    ],
  },
  {
    week: 8,
    title: "升级关系地图",
    goal: "从聊到见、从见到下一次，每一步都知道自己在哪一格。",
    tasks: [
      { id: "w8t1", text: "写下你现在在哪一格：没聊 / 在聊 / 聊出东西 / 约过 / 见过。", why: "不知道自己在哪，就会跳步。" },
      { id: "w8t2", text: "把下一格写成一句具体的话（时间 + 地点 + 你做什么）。", why: "地图要落到一句能发出去的话。" },
      { id: "w8t3", text: "见完面当天只发一句「到了」，不追问感受。", why: "收尾留白，比追问「今天开心吗」更有分寸。", fallback: "不发也行，第二天再说。" },
      { id: "w8t4", text: "整场约会里，一次都不问「你觉得我怎么样」这类要评价的话。", why: "问一句就从上位变下位；她要给的认可，不该由你讨。" },
      { id: "w8t5", text: "想推进的时候，用换场景 / 共同任务 / 时间边界，不用身体动作。", why: "身体推进只会让你变成追求者，她随即开始审视你。" },
      { id: "w8t6", text: "看她是不是在等一句确认：是，就给半格；不是，就一点都不给。", why: "人只抓踮脚够得到的东西，天花板太高她会放弃。" },
    ],
  },
  {
    week: 9,
    title: "复盘与动态校准",
    goal: "把这一轮做过的事看一遍：哪里是真进步，哪里只是运气。",
    tasks: [
      { id: "w9t1", text: "挑三段聊天，用教练面板各看一次窗口和投资比。", why: "复盘看数据，比看感觉准。" },
      { id: "w9t2", text: "写下一个你这九周真的变了的地方（不是技巧，是习惯）。", why: "只有变成习惯的，才带得走。" },
      { id: "w9t3", text: "给自己定下一个九周只练一件事。", why: "一次练一样，才练得成。" },
    ],
  },
];

export interface DrillState {
  done: string[];
  startedAt: number | null;
}

export function loadDrill(): DrillState {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { done: [], startedAt: null };
    const got = JSON.parse(raw) as Partial<DrillState>;
    return {
      done: Array.isArray(got.done) ? got.done.filter((x): x is string => typeof x === "string") : [],
      startedAt: typeof got.startedAt === "number" ? got.startedAt : null,
    };
  } catch {
    return { done: [], startedAt: null };
  }
}

export function saveDrill(state: DrillState): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* 隐私模式下写不进去：这一轮就当没打卡，不影响别的 */
  }
}

/**
 * 按目标状态落盘，而不是「翻转」。
 * 原因是 checkbox 套在 label 里：点方块时浏览器可能把 click 再派发一次给 label，
 * onChange 就会连着跑两遍 —— 翻转两次等于没点。这里给的是「最终应该是什么」，
 * 重复调用是幂等的。
 */
export function setDrill(id: string, on: boolean): DrillState {
  const cur = loadDrill();
  const has = cur.done.includes(id);
  const done = on ? (has ? cur.done : [...cur.done, id]) : cur.done.filter((x) => x !== id);
  const next: DrillState = {
    done,
    startedAt: cur.startedAt ?? (done.length ? Date.now() : null),
  };
  if (done.length !== cur.done.length || done.some((x, i) => x !== cur.done[i])) saveDrill(next);
  return next;
}

export function toggleDrill(id: string): DrillState {
  return setDrill(id, !loadDrill().done.includes(id));
}

export function drillProgress(done: string[]): { done: number; total: number; pct: number; weeks: number } {
  const total = DRILL_WEEKS.reduce((n, w) => n + w.tasks.length, 0);
  const set = new Set(done);
  const hit = DRILL_WEEKS.reduce((n, w) => n + w.tasks.filter((t) => set.has(t.id)).length, 0);
  const weeks = DRILL_WEEKS.filter((w) => w.tasks.every((t) => set.has(t.id))).length;
  return { done: hit, total, pct: total ? Math.round((hit / total) * 100) : 0, weeks };
}

/** 今天该练哪一条：第一个没打卡的任务；全打完就回到第一条做复盘。 */
export function nextDrill(done: string[]): { week: DrillWeek; task: DrillTask } | null {
  const set = new Set(done);
  for (const week of DRILL_WEEKS) {
    const task = week.tasks.find((t) => !set.has(t.id));
    if (task) return { week, task };
  }
  const first = DRILL_WEEKS[0];
  return { week: first, task: first.tasks[0] };
}

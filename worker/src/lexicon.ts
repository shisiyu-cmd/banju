/**
 * 判断结果 → 关键词对照表。
 *
 * 提示词里光写「接住她的情绪」「别急着推进」这种抽象话，模型只能自由发挥；
 * 这里把每个判断维度摊成一张小词表：这类该用的词、该避的词、要不要落到实物上。
 * 目标是让模型拿到的是「写什么」，不是「注意什么」。
 */

export interface LexIn {
  type?: string | null;
  temp?: string | null;
  attract?: string | null;
  stage?: string | null;
  stop_contact?: boolean | null;
  message_function?: string | null;
  shit_test?: boolean | null;
  reply?: { should?: boolean | null } | null;
  interval_hours?: number | null;
}

type Band = "hot" | "warm" | "cold";

const TEMP_BAND: Record<string, Band> = {
  热: "hot",
  温: "warm",
  冷: "cold",
  凉: "cold",
  冰: "cold",
};

interface Row {
  goal: string;
  use: string;
  avoid: string;
}

/** 类型：她这句是在干什么，所以你要干什么。 */
const BY_TYPE: Record<string, Row> = {
  A: {
    goal: "她在打趣，把这个玩笑接下去",
    use: "顺着她的话再夸张一点 / 自嘲一句 / 拿一件小事当梗",
    avoid: "认真分析她、评价她「你真会说话」",
  },
  B: {
    goal: "她在分享一件事，接住那件事本身",
    use: "在哪儿弄的 / 怎么弄的 / 弄了多久 / 我这边也有一件类似的",
    avoid: "只说「挺好的」「不错」；把话题整个转到自己身上",
  },
  C: {
    goal: "她在求一句认可，给具体的肯定",
    use: "夸具体的那一点（外形的细节 / 她身上那股劲 / 这会儿说话的样子）+ 一句我要是你也会这样",
    avoid: "空夸「你很棒」；夸完马上提要求",
  },
  D: {
    goal: "正经事，给一个确定的态度",
    use: "明确一句表态 / 一个具体安排 / 问她的想法",
    avoid: "打岔开玩笑、含糊其辞、说「再说吧」",
  },
  E: {
    goal: "收尾，短、干净、不留钩子",
    use: "好 / 收到 / 那就这样 / 你保重",
    avoid: "追问、约下次、解释一大堆",
  },
  Q: {
    goal: "她在问你，直接答",
    use: "干脆答一句 / 答完把话头递回去一句",
    avoid: "「你猜」、反问她、绕开不答",
  },
  X: {
    goal: "停联，一句收场",
    use: "一句短的收场话",
    avoid: "任何追问、任何「以后」",
  },
  N: {
    goal: "系统消息 / 通知，别当成人话接",
    use: "一句确认，或者干脆不接",
    avoid: "把她当人在聊",
  },
};

/** 温度：这一轮能推到哪一步。 */
const BY_TEMP: Record<Band, Row> = {
  hot: {
    goal: "温度高，可以往前推半步",
    use: "约一个具体的下次 / 说一句她爱听的玩笑 / 具体的时间或地点",
    avoid: "拖很久才回、把话聊死",
  },
  warm: {
    goal: "温度一般，接住再加一个小推进",
    use: "接她那句 + 一件小事 / 一个不带压力的由头",
    avoid: "连问两个问题、急着定性「我们算什么」",
  },
  cold: {
    goal: "温度低，短、平、不施压",
    use: "短句 / 一个不要求回应的由头 / 自嘲一句",
    avoid: "追问「怎么不回」、长篇表态、讲道理",
  },
};

/** 阶段：这个阶段还不能说什么。 */
const BY_STAGE: Record<string, string> = {
  初识: "别叫昵称、别提「以后」、别一次问两个问题",
  热络: "可以开点小玩笑、可以提一个具体的见面由头",
  暧昧: "可以撩一句，但要留退路，别把话堵死",
};

/** 她这会儿的情绪：决定回哪一类词（顺序即优先级）。 */
const MOODS: { name: string; re: RegExp; row: Row }[] = [
  {
    name: "委屈",
    re: /(你都不|你根本|不在乎我|没人管|不理我|不想理我|委屈|你也不|都不回|已读不回)/,
    row: {
      goal: "她觉得被冷落了",
      use: "先认一句（这两天确实顾不上）+ 问一件具体的小事",
      avoid: "解释、摆证据、反问「我哪有」",
    },
  },
  {
    name: "上火",
    re: /(气死|烦死|生气|受不了|有毛病|过分|滚|别跟我说话|别理我)/,
    row: {
      goal: "她在气头上",
      use: "先接住这股火（「换我也炸」）+ 一个具体的补救动作",
      avoid: "「别生气了」「冷静点」「你听我说」",
    },
  },
  {
    name: "绷着",
    re: /(压力|焦虑|好慌|来不及|赶不上|怕考|紧张|睡不着|心里没底)/,
    row: {
      goal: "她绷得紧",
      use: "先承认绷着累（「绷这么久谁受得了」）+ 一个马上能做的小动作",
      avoid: "「别紧张」「放轻松」（越说越绷）",
    },
  },
  {
    name: "得意",
    re: /(太开心|好开心|终于|中了|过了|拿到|成功了|搞定)/,
    row: {
      goal: "她正高兴",
      use: "跟着她一起高兴 + 问一句具体的细节（怎么弄的 / 当时什么感觉）",
      avoid: "马上转到自己、泼冷水、说「这有什么」",
    },
  },
  {
    name: "撒娇",
    re: /(讨厌|不理你了|哼|嘛\s*$|呗\s*$|呀\s*$)/,
    row: {
      goal: "她在撒娇",
      use: "顺着哄一句、带点玩笑，可以答应一个小要求",
      avoid: "一本正经地回应、跟她讲条件",
    },
  },
  {
    name: "冷下来",
    re: /^(哦|嗯|好|行|随你|随便|都行)[。.!！…\s]*$/,
    row: {
      goal: "她那头没劲了",
      use: "别连问，说一件自己的小事留个口子",
      avoid: "「你怎么了」「是不是不开心」",
    },
  },
  {
    name: "累",
    re: /(累|加班|困|撑不住|没劲|没意思|不想动|瘫)/,
    row: {
      goal: "她累了",
      use: "短、软，一句具体照顾（到家先冲个热水 / 别硬撑）+ 不要求她回",
      avoid: "说教、「早点休息」这种废话",
    },
  },
];

function moodOf(text: string): { name: string; row: Row } | null {
  const t = String(text || "");
  for (const m of MOODS) {
    if (m.re.test(t)) return { name: m.name, row: m.row };
  }
  return null;
}

/** 她在说一件具体的事：这类事有约定俗成的写法，给对了才像自己人。 */
const SCENES: { name: string; re: RegExp; row: Row }[] = [
  {
    name: "生病",
    re: /(发烧|感冒|头疼|胃疼|肚子疼|不舒服|嗓子疼|咳嗽|去医院|输液)/,
    row: {
      goal: "她不舒服",
      use: "问一句具体症状（烧到多少 / 哪边疼）+ 一个具体动作（药吃了没 / 我先给你带碗粥）",
      avoid: "多喝热水、早点休息、注意身体",
    },
  },
  {
    name: "生理期",
    re: /(大姨妈|生理期|来例假|痛经|肚子坠)/,
    row: {
      goal: "她这两天难受",
      use: "别问东问西，直接一点（红糖水我放门口 / 今天就别硬撑）",
      avoid: "「多喝热水」、开玩笑",
    },
  },
  {
    name: "考试 / 面试",
    re: /(考试|面试|笔试|复试|答辩|出分|成绩)/,
    row: {
      goal: "她有正事要扛",
      use: "问一句具体到哪一步（几号考 / 面到第几轮）+ 一句不施压的打气",
      avoid: "「加油」「你一定行」这种空话",
    },
  },
  {
    name: "生日 / 节日",
    re: /(生日|过节|新年|中秋|圣诞|七夕|情人节)/,
    row: {
      goal: "是个日子",
      use: "提一件具体的小安排（那天下班我去接你 / 有个东西想给你）",
      avoid: "只发「生日快乐」四个字",
    },
  },
  {
    name: "搬家 / 收拾",
    re: /(搬家|收拾东西|打包|租房子|看房)/,
    row: {
      goal: "她在折腾体力活",
      use: "问一句进度 + 一个具体的帮手动作（周末我过去搬箱子）",
      avoid: "「辛苦了」这种旁观的客气",
    },
  },
  {
    name: "宠物",
    re: /(猫|狗|仓鼠|宠物|喵|汪)/,
    row: {
      goal: "她在说小动物",
      use: "接住那只小家伙（叫什么 / 多大了 / 干啥坏事了），可以要张照片",
      avoid: "马上讲自己养过什么",
    },
  },
  {
    name: "喝多了",
    re: /(喝多|喝醉|断片|上头了)/,
    row: {
      goal: "她可能不安全",
      use: "先确认安不安全（在哪儿 / 有人陪没），再给一个具体安排",
      avoid: "开玩笑、追问细节",
    },
  },
  {
    // 不是拒绝，是给自己找台阶。三条对应三种接法，别一条比一条用力。
    name: "软推脱",
    re: /(太晚|太晚了|不早了|该睡了|我都睡了|卸妆|素颜|没化妆|今天不行|今天算了|改天|下次吧|明天吧|这周不行|有点累|不太想动|懒得出门)/,
    row: {
      goal: "她在软推，给她一个特别低的门槛，或者干脆给台阶",
      use: "三条各一种：① 把门槛降到几乎为零（就在你楼下 / 十几分钟到 / 坐一会儿就走）② 换一个更小的由头（不喝酒，喝杯热的）③ 给台阶（那就改天，我不催）",
      avoid: "追问「为什么不行」、说她说话不算数、「你是不是不想见我」、空邀约「有空吗」",
    },
  },
  {
    // 逐字稿里这类段落最密：她一句「打个语音呗」，接下来全看你怎么接。
    name: "要语音 / 打电话",
    re: /(打个语音|打语音|语音呗|发个语音|发语音|语音吗|打个电话|打电话|电话呗|视频吗|打个视频|开个视频|不想打字|打字太累)/,
    row: {
      goal: "她想听声音（或者懒得打字）",
      use: "三条各一种：① 接一句就答应，别推（行 我这就打 / 等我把手上这点放下）② 说一句此刻在干什么当背景（刚下地铁 等我两分钟）③ 给一个具体的时间点（十分钟后 / 洗完澡就打）",
      avoid: "「打字说吧」「现在不方便」「改天吧」，也别问「说什么」",
    },
  },
];

function sceneOf(text: string): { name: string; row: Row } | null {
  const t = String(text || "");
  for (const sc of SCENES) {
    if (sc.re.test(t)) return { name: sc.name, row: sc.row };
  }
  return null;
}

/** 从她原话里挑能直接用的「具体词」：时间、数字、实物。 */
export function herKeywords(text: string): string[] {
  const t = String(text || "");
  const out: string[] = [];
  for (const m of t.matchAll(/[一二三四五六七八九十\d]+\s*(?:点|岁|年|月|号|天|小时|分钟|斤|公里)/g)) {
    out.push(m[0].replace(/\s+/g, ""));
  }
  for (const w of CONCRETE) {
    if (t.includes(w)) out.push(w);
  }
  const uniq = [...new Set(out)].filter((w) => w.length >= 1);
  return uniq.slice(0, 3);
}

/** 落到实物上：一条话里有一个具体的东西，才不像客服。 */
const CONCRETE = [
  "面", "饭", "豆浆", "咖啡", "外卖", "楼下", "地铁", "公交", "打车",
  "手机", "耳机", "工位", "被子", "枕头", "雨", "风", "超市", "快递",
];

const firstOf = (v: unknown): string => String(v ?? "").trim();

/**
 * 把判断结果摊成关键词块。没判断结果时返回空串（照旧只有规则）。
 */
/** 四条角度各自的词。生成时要求整批覆盖到三条以上，缺哪条就按这张表补，不是笼统「换个角度」。 */
export const ANGLE_LABEL: Record<string, string> = {
  feel: "接住情绪",
  agree: "落到具体",
  joke: "轻顶一句",
  push: "往前推半步",
};

/**
 * 真实语感样例，三个来源：
 * ① 《梵公子》docx 案例里的原话；② 微信长截图 OCR 出来的干净行；
 * ③ `bot/data/fangongzi_transcripts` 里 108 份逐字稿（173 万字，现场录音与直播）抽出来的短句。
 * 只用来定语感——四到十个字、不解释、不求确认、说完就停。**别照抄**。
 */
export const REAL_LINES = [
  "你晕了没",
  "那我过来吧 十五分钟",
  "你这前后区别不大吧",
  "你嫌弃我",
  "刚睡醒",
  "路上了",
  "我到了",
  "明天吧",
  "想见你",
  "在点外卖",
  "我给你叫车",
  "有多想",
  // 以下取自逐字稿（现场/语音原话，只留不带荤的）
  "我洗个头 十分钟",
  "我提前过去",
  "我过去找你",
  "你十分钟能出门吗",
  "我这边过去挺远 你先弄",
  "你还有多久出门",
  "待会见",
  "想打就打 爱接不接",
  // 核心笔记 57 段对话里抽的干净来回（87 对里筛掉 12 对施压/荤的，再用剩下的挑语气）
  "跟你待着啊",
  "吃跟你喝呀",
  "担心你喝到头疼",
  "那我过来 十五分钟",
];

/**
 * 真人来回（3.44.47）：核心笔记 57 段对话 → 87 对「她一句 → 他一句」，
 * 硬过滤掉 12 对施压/荤的 → 40 条候选 → 再筛掉带推进意味的 → 32 条中性的，这里挑 8 条。
 * 只学句式：短、接住她那句、不解释、不追问。
 */
export const REAL_PAIRS: { her: string; him: string }[] = [
  { her: "你想做什么？", him: "跟你待在一起啊" },
  { her: "你会做饭吗？", him: "今天不去你家做 太快了" },
  { her: "哪有", him: "那我过来吧 十五分钟" },
  { her: "我都卸妆了", him: "你前后区别不大吧" },
  { her: "你在哪？", him: "准备到了" },
  { her: "你今晚回不回去", him: "行 那我定" },
  { her: "现在在收拾呢", him: "我等你" },
  { her: "今天不是很想动弹了", him: "好呀 那明后天吧" },
];

export const ANGLE_SEED: Record<string, { use: string; avoid: string }> = {
  feel: {
    use: "把她的感觉说成一个具体的状态：堵 / 闷 / 绷着 / 心里堵 / 累到不想说话 / 那股劲还没下去",
    avoid: "别劝（会好的 / 想开点）、别评价（这没什么）、别急着给方案",
  },
  agree: {
    use: "抓她话里的实物和动作回一句：那碗面 / 楼下那家 / 38度7 / 排到第几轮了 / 几点下的班",
    avoid: "别空泛地点头（是啊 / 确实），也别把她的词整个换掉",
  },
  joke: {
    use: "自嘲或轻轻顶一句：我这手艺 / 笑死 / 服了 / 我这边也差不多烂 / 你这嘴",
    avoid: "别拿她难受的事开玩笑，别损她本人",
  },
  push: {
    use: "给一个不施压的小由头：顺路 / 我这边多一份 / 楼下就有 / 明天捎给你 / 出来走十分钟",
    avoid: "别问「要不要一起」这种要她表态的问句，别提「以后」",
  },
};

export function lexBlock(a: LexIn | null | undefined, text = ""): string {
  if (!a) return "";
  const lines: string[] = [];

  const t = firstOf(a.type).slice(0, 1).toUpperCase();
  const row = BY_TYPE[t];
  if (row) lines.push(`- 类型 ${t}：${row.goal}。可用：${row.use}；别：${row.avoid}`);

  const band = TEMP_BAND[firstOf(a.temp)];
  if (band) {
    const tr = BY_TEMP[band];
    lines.push(`- 温度 ${tr.goal.replace("温度", "")}：可用：${tr.use}；别：${tr.avoid}`);
  }

  const stage = firstOf(a.stage);
  const stageHint = BY_STAGE[stage];
  if (stageHint) lines.push(`- 阶段 ${stage}：${stageHint}`);
  // 往上一步是一级一级走的：跨两级就会显得急，也容易被当成别有用心。
  if (stage === "暧昧" && (band === "hot" || band === "warm")) {
    lines.push(
      "- 关系推进只跨半步：这一轮最多到「想见你」这一级；她没提过，就别写表白、别写身体接触。要往前就用一句自圆其说的话垫一下（「跟你聊天不费劲，才想多见一次」）。",
    );
  }

  const mood = moodOf(text);
  const scene = sceneOf(text);
  if (scene) {
    lines.push(`- 她在说「${scene.name}」（${scene.row.goal}）：可用：${scene.row.use}；别：${scene.row.avoid}`);
  }
  const words = herKeywords(text);
  if (words.length) {
    lines.push(`- 她原话里具体的词：${words.join(" / ")}（至少一条用上其中一个原词，别全换说法）`);
  }
  if (mood) {
    lines.push(`- 她这会儿的情绪是「${mood.name}」（${mood.row.goal}）：可用：${mood.row.use}；别：${mood.row.avoid}`);
  }

  if (a.shit_test === true) {
    lines.push("- 她这句是试探：别自证、别急着表白，可以轻顶一句再用一件具体的事落地");
  }
  if (a.stop_contact === true) {
    lines.push("- 判断已经标了停联：只写收场话，一个字都别多");
  } else if (a.reply && a.reply.should === false) {
    lines.push("- 判断是「先别急着回」：写出来也留到之后再发，内容要轻，别追问");
  }
  const hours = Number(a.interval_hours ?? 0);
  if (Number.isFinite(hours) && hours >= 6) {
    lines.push(`- 隔了 ${Math.round(hours)} 小时才回：别提「刚看到」，找一个自然的由头`);
  }

  if (!lines.length) return "";

  const pick = CONCRETE.slice(0, 8).join(" / ");
  lines.push(`- 语感参考（真人这么说话，学语气，别照抄）：${REAL_LINES.join(" / ")}`);
  if (REAL_PAIRS.length) {
    const pairs = REAL_PAIRS.slice(0, 6)
      .map((p) => `她「${p.her}」→ 他「${p.him}」`)
      .join("；");
    lines.push(`- 真人来回（学的是「短、接住、不解释」，别照抄内容）：${pairs}`);
  }
  return [
    "关键词（照这些词写，别绕成道理）：",
    ...lines,
    `- 每条至少落一个具体的实物或动作（${pick} 这类），别整条都是感受`,
  ].join("\n");
}

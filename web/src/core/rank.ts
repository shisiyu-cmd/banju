// 候选排序（和 server/fusion_rank.py 同一套规则）：生成 3 条，把最像真人随口回的那条排前面。
//
// 为什么不让模型自己挑：同一个模型给自己写的话打分，偏好「更长、更周到」的那条，
// 正好和「短、随口、接得住」相反。规则打分免费、稳定、可解释。

const MAX_Q = 1;

// 编城市是最扎眼的事实错误：人在 A 城，回一句「来 B 城了」就把整段关系搞崩。
// 城市表只是「常见城市」候选，真正允许的集合由 memory（含用户档案）里的城市决定，
// 所以换城市、换用户都不用改代码。
const CITY_LIST = [
  "沈阳", "大连", "鞍山", "辽宁", "广州", "深圳", "北京", "上海", "杭州", "成都",
  "重庆", "武汉", "西安", "南京", "苏州", "天津", "青岛", "长沙", "厦门", "郑州",
  "济南", "福州", "昆明", "合肥", "哈尔滨", "长春", "石家庄", "太原", "南昌",
  "宁波", "无锡", "东莞", "佛山", "温州", "常州", "徐州", "洛阳", "南宁", "贵阳",
];

const AI_WORDS = [
  "总之", "首先", "其次", "另外", "作为", "希望", "相信", "理解", "建议",
  "总的来说", "一句话", "换个角度", "其实我", "说实话", "讲真", "而且",
  "不过呢", "需要注意的是",
];

const Q_SCHOOL = /哪个学校|哪所学校|哪个大学|哪个校区|哪上学|在哪上|哪读书|什么学校/;
const A_SCHOOL = /大学|学院|校区|学校|在读|读研|读大|大[一二三四]|研[一二三]/;
const Q_WHERE = /哪的|哪里|哪儿|在哪|什么地方|哪个城市|哪个学校|哪所学校|哪个大学|哪上学|在哪上|哪读书/;
const A_WHERE = /这边|这儿|那儿|在那|附近|学校|大学|宿舍|本地|外地|在家|校区|地铁|\d{1,2}\s*号|城里|市里/;
const Q_WHEN = /几点|什么时候|啥时候|多晚|多久/;
const A_WHEN = /\d{1,2}\s*点|刚|早上|中午|晚上|下午|上午|一会儿|马上|下课/;
const Q_DOING = /干嘛|干啥|在干|忙什么|忙啥|做什么/;
const A_DOING = /上课|下课|吃饭|食堂|图书馆|宿舍|睡觉|写|作业|复习|实习|打工|刚/;
const Q_AGE = /多大|几岁|年龄/;
const A_AGE = /\d{2}/;
const Q_WHATSUP = /咋了|怎么了|发生什么|啥事/;
const A_WHATSUP = /没啥|没事|就是|刚|在想|想|有点/;

const TAIL_OK = /[啊吧呢哈嘛哦呀嘞]$/;
const CLOSING_HER = /^(哦|哦哦|嗯|嗯嗯|好|好的|行|行吧|好吧|算了)[。.!！~～\s]*$/;
const PUSH_AWAY = /你忙|先忙|那算了|不打扰|改天/;
// 邀约动作：她没问、我却一直在约，是最招人烦的一类。
const INVITE_CUE =
  /明晚|后天|周末|食堂门口|门口|碰头|碰|见面|见你|等你|别迟到|我先到|我提前|提前十分钟|到时候我找|我过去|我来了/;
const INVITE_PLAN =
  /(明晚|明天|后天|周末|今晚|待会|下班).{0,10}(见|碰|吃|来|去|门口|等你)|食堂门口|楼下等你|门口碰|见面|出来坐/;
// 她说过不敢 / 不想见。这时候任何约会动作都是负分，不是「再推一把」。
const REFUSE_MEET =
  /我不敢|不太敢|不敢见|不敢去|有点怕|我害怕|害怕|不想见|先不见|别约|见面就算|不见了吧|再说吧.{0,4}见|缓一缓|还没准备好/;
// 她拒绝见面之后，连地点/时间/等位/吃饭都算在「还在这件事上」。
const MEET_TOPIC =
  /食堂|门口|桌|先到|提前|等你|等我|等着|接你|几点|六点|明晚|明天|后天|周末|过来|我过去|我坐|别迟到|约|吃饭|吃啥|吃点|外卖|尝|碗|饭点/;
// 拿她的害怕打趣（「胆儿这么小」「这都不敢」）。别用裸「胆」：
// 「我胆子也就一般大」是共情，会被误伤。
const TEASE_FEAR =
  /胆儿?这么小|胆子?小|小胆|你怂|怂了|太怂|好怂|这么怂|这都不敢|不敢啊|怕什么|至于吗|至于嘛/;

function herRefusedMeet(history: string[], her = ""): boolean {
  if (REFUSE_MEET.test(String(her ?? ""))) return true;
  const hers = (history ?? []).filter((c) => String(c).startsWith("她"));
  return hers.slice(-10).some((c) => REFUSE_MEET.test(String(c)));
}
const PUNCT_ALL = /[\s，。！？、；：,.!?;:~…—"'“”‘’（）()]/g;
const PUNCT_BAD = /[；;（）()【】\[\]《》]/;
const PERIOD_END = /[。.]$/;

function bigrams(text: string): Set<string> {
  const t = String(text ?? "").toLowerCase().replace(PUNCT_ALL, "");
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i += 1) out.add(t.slice(i, i + 2));
  return out;
}

function overlap(a: string, b: string): number {
  const ga = bigrams(a);
  const gb = bigrams(b);
  if (!ga.size || !gb.size) return 0;
  let n = 0;
  ga.forEach((g) => { if (gb.has(g)) n += 1; });
  return n / ga.size;
}

function similarity(a: string, b: string): number {
  const ga = bigrams(a);
  const gb = bigrams(b);
  if (!ga.size || !gb.size) return 0;
  let n = 0;
  ga.forEach((g) => { if (gb.has(g)) n += 1; });
  return n / (ga.size + gb.size - n);
}

function answerFit(her: string, text: string): [number, string] {
  const kinds: Array<[RegExp, RegExp, string]> = [
    [Q_SCHOOL, A_SCHOOL, "她问哪个学校"],
    [Q_WHERE, A_WHERE, "她问在哪"],
    [Q_WHEN, A_WHEN, "她问时间"],
    [Q_DOING, A_DOING, "她问在干嘛"],
    [Q_AGE, A_AGE, "她问年龄"],
    [Q_WHATSUP, A_WHATSUP, "她问怎么了"],
  ];
  for (const [qRe, aRe, label] of kinds) {
    if (qRe.test(her || "")) {
      return aRe.test(text || "") ? [0.9, `答到了（${label}）`] : [-0.9, `没答到（${label}）`];
    }
  }
  return [0, ""];
}

export interface RankRow {
  text: string;
  score: number;
  why: string[];
}

function cityConflict(text: string, her: string, memory: string): string {
  const mem = memory ?? "";
  const allowed = new Set(CITY_LIST.filter((c) => mem.includes(c)));
  const bad = CITY_LIST.find((c) => text.includes(c) && !allowed.has(c) && !(her ?? "").includes(c));
  return bad ?? "";
}

export function score(
  text: string,
  her = "",
  cap = 20,
  history: string[] = [],
  memory = "",
): [number, string[]] {
  const t = String(text ?? "").trim();
  if (!t) return [-99, ["空"]];
  const n = [...t].length;
  const c = Math.max(1, Math.floor(cap || 1));
  let s = 0;
  const why: string[] = [];

  const ratio = n / c;
  if (ratio > 1) { s -= 3; why.push("超长"); }
  else if (ratio >= 0.5) { s += 1; why.push("长度合适"); }
  else if (ratio >= 0.3) { s += 0.2; why.push("偏短"); }
  else { s -= 0.8; why.push("太短像敷衍"); }

  const [fit, fitWhy] = answerFit(her, t);
  s += fit;
  if (fitWhy) why.push(fitWhy);
  const ov = overlap(her, t);
  if (fit === 0) {
    if (ov >= 0.34) { s += 0.6; why.push("接着说她那句"); }
    else if (ov > 0) { s += 0.2; why.push("沾到她那句"); }
  } else if (ov > 0) {
    s += 0.2;
    why.push("还用到她的词");
  }

  const q = (t.match(/[？?]/g) ?? []).length;
  if (q === 0) { s += 0.3; why.push("没反问"); }
  else if (q <= MAX_Q) s += 0.1;
  else { s -= 1; why.push("问太多"); }

  const worst = history.reduce((m, h) => Math.max(m, similarity(t, h)), 0);
  if (worst >= 0.5) { s -= 2; why.push("和之前说过的话重复"); }
  else if (worst >= 0.34) { s -= 0.6; why.push("有点重复"); }

  const hits = AI_WORDS.filter((w) => t.includes(w));
  if (hits.length) { s -= Math.min(1.5, 0.5 * hits.length); why.push(`书面词 ${hits.slice(0, 2).join("/")}`); }

  if (PUNCT_BAD.test(t)) { s -= 0.3; why.push("标点像写文章"); }
  if ((t.match(/[，,]/g) ?? []).length > 2) { s -= 0.4; why.push("逗号太多"); }
  if (PERIOD_END.test(t)) s -= 0.1;

  if (TAIL_OK.test(t)) { s += 0.2; why.push("收尾口语"); }

  const badCity = cityConflict(t, her, memory);
  if (badCity) {
    s -= 1.2;
    why.push(`编了个城市（${badCity}）`);
  }

  if (CLOSING_HER.test(String(her ?? "").trim()) && PUSH_AWAY.test(t)) {
    s -= 0.4;
    why.push("她收线了还往外推");
  }

  // 刚约过又约：前面几轮已经在说「明晚食堂门口」了，这条还在约。
  if (INVITE_CUE.test(t) && history.some((h) => INVITE_PLAN.test(h ?? ""))) {
    s -= 1.2;
    why.push("刚约过又约");
  }

  // 她说了「我不敢」还提见面 / 定时间 / 「我先到」——比复读更伤，直接压到底。
  if (INVITE_CUE.test(t) && herRefusedMeet(history, her)) {
    s -= 2;
    why.push("她说了不敢见，别再约");
  }
  // 连「食堂/桌/等你」这类地点时间都别碰：一个字没提「见」，读起来还是在安排。
  if (MEET_TOPIC.test(t) && herRefusedMeet(history, her)) {
    s -= 2.5;
    why.push("她说了不敢见，别再提那件事");
  }
  // 拿她的害怕打趣（「胆儿这么小」「这都不敢」）——她说不的时候不是撒娇。
  if (herRefusedMeet(history, her) && TEASE_FEAR.test(t)) {
    s -= 1.6;
    why.push("拿她的害怕开玩笑");
  }

  return [Math.round(s * 1000) / 1000, why];
}

export function rank(
  scripts: string[],
  her = "",
  cap = 20,
  history: string[] = [],
  memory = "",
): RankRow[] {
  return (scripts ?? [])
    .map((x) => {
      const [s, why] = score(x, her, cap, history, memory);
      return { text: x, score: s, why };
    })
    .sort((a, b) => b.score - a.score);
}

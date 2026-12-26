// 会话备忘：浏览器端（半句）没有服务端记忆，提示词里只有最近 12–20 条上下文。
// 这里从 localStorage 的**完整时间线**里提炼三类东西，塞回提示词：
//   1. 她是谁（年龄/学生/城市/回话长度）——别把她当陌生人
//   2. 她的雷区（说过不敢见面、不喜欢什么）——这轮一个字都别碰
//   3. 我已经铺过的计划（约过见面、说过的事实）——别重复
//
// 为什么不缓存：派生成本很低（一千条以内都是字符串正则），而缓存一旦跟
// 时间线不同步，就会出现「她明明说了不敢，提示词里还写着可以约」这种事故。

import type { ChatMsg } from "./chatlog";

/** 她拒绝见面 / 表达害怕：与 server/fusion_model.py 的 REFUSE_MEET_RE 同一套词。 */
export const REFUSE_MEET =
  /我不敢|不太敢|不敢见|不敢去|有点怕|我害怕|害怕|不想见|先不见|别约|见面就算|不见了吧|缓一缓|还没准备好/;

/** 我方已经铺过的见面计划。 */
const INVITE = /明晚|明天|后天|周末|食堂门口|门口碰|碰头|见你|等你|我先到|我提前|别迟到/;

/** 她说过的雷区：「不喜欢…」「别问…」「不想聊…」。 */
const TABOO = /(?:不(?:太)?喜欢|别问|不想说|不想聊|烦这个|别提)([^，。,.!?！？]{1,10})/;

const SCHOOL = /([\u4e00-\u9fa5]{2,6}大学)/;
const YEAR = /大[一二三四]|研[一二三]/;
const AGE = /(\d{2})\s*岁/;

/** 学生信号：只认校园动作，食堂/外卖不算（踩过坑，食堂谁都能去）。 */
const STUDENT = /(大学|学院|上课|下课|学期|期末|考试|宿舍|辅导员|军训)/;

const CITIES = [
  "沈阳", "广州", "北京", "上海", "深圳", "杭州", "成都", "西安", "武汉", "南京",
  "天津", "重庆", "长春", "哈尔滨", "大连", "鞍山", "青岛", "苏州", "长沙", "郑州",
  "济南", "合肥", "福州", "厦门", "昆明", "贵阳", "南宁", "兰州", "太原", "石家庄",
];

export interface ConvMemo {
  /** 拼好的提示词块；没提炼出东西时为空串。 */
  text: string;
  /** 她在最近 10 条里拒绝过见面。 */
  refused: boolean;
  /** 我方最近 8 条里已经约过。 */
  invited: boolean;
}

/** 我上一条在干什么：只认五种，认不出就空着（不瞎猜）。 */
function actionOf(text: string): string {
  const t = String(text ?? "");
  if (/对不起|是我不对|我错|抱歉|原谅/.test(t)) return "道歉";
  if (/见面|见一面|一起|出来|碰|等你|我去找你|约/.test(t)) return "邀约";
  if (/别|没事|理解|懂你|抱抱|辛苦了|不容易/.test(t)) return "安慰";
  if (/[？?]|吗$|呢$|多久|什么时候|哪天/.test(t)) return "提问";
  if (/^我/.test(t)) return "说自己";
  return "";
}

function median(nums: number[]): number {
  const s = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

/** 从完整时间线提炼备忘。msgs 不足时返回空（不下结论）。 */
export function convMemo(msgs: ChatMsg[]): ConvMemo {
  const her = (msgs ?? []).filter((m) => m.side === "她");
  const mine = (msgs ?? []).filter((m) => m.side === "我");
  const lines: string[] = [];
  if (!her.length && !mine.length) return { text: "", refused: false, invited: false };

  const herAll = her.map((m) => m.text).join(" ");
  const mineAll = mine.map((m) => m.text).join(" ");

  // 1. 她是谁 —— 样本太薄不下结论（一句「26」会被算成「中位 4 字 100%」）
  const who: string[] = [];
  if (her.length >= 3) {
    const lens = her.map((m) => [...m.text].length);
    const med = median(lens);
    const shortRatio = Math.round(
      (her.filter((m) => [...m.text].length <= 4).length / her.length) * 100,
    );
    who.push(`回话一般 ${med} 字（≤4 字占 ${shortRatio}%）`);
  }
  const age = herAll.match(AGE);
  if (age) who.push(`${age[1]} 岁`);
  if (STUDENT.test(herAll)) who.push("学生");
  const city = CITIES.find((c) => herAll.includes(c));
  if (city) who.push(`提过 ${city}`);
  if (who.length) lines.push("关于她：" + who.join("、") + "——别把她当陌生人，也别写长");

  // 2. 我已经说过的事实 —— 她知道的就别再当新消息说一遍
  const told: string[] = [];
  const school = mineAll.match(SCHOOL);
  if (school) told.push(school[1]);
  const myCity = CITIES.find((c) => mineAll.includes(c));
  if (myCity) told.push(myCity);
  const myYear = mineAll.match(YEAR);
  if (myYear) told.push(myYear[0]);
  if (told.length) {
    lines.push(`我说过：${Array.from(new Set(told)).join("、")}——这些她知道了，别再重复介绍`);
  }

  // 3. 她的雷区
  const taboos: string[] = [];
  for (const m of her) {
    const t = m.text.match(TABOO);
    if (t) taboos.push(t[1].trim());
  }
  if (taboos.length) {
    lines.push(`她说过不喜欢：${Array.from(new Set(taboos)).slice(0, 3).join("、")}——别再碰`);
  }

  // 4. 拒绝见面：只在最近 10 条里算（更早的可能早就翻篇了）
  const refused = her.slice(-10).some((m) => REFUSE_MEET.test(m.text));
  if (refused) {
    lines.push(
      "她说过不敢/不想见面：这一轮别提见面、食堂、时间地点，也别说 我先到/提前到/等你",
    );
  }

  // 5. 我方已经约过
  const inviteLine = mine.slice(-8).map((m) => m.text).find((t) => INVITE.test(t));
  const invited = Boolean(inviteLine);
  if (invited && !refused) {
    const hit = (inviteLine ?? "").match(INVITE)?.[0] ?? "见面";
    lines.push(`我已经约过（${hit}）：别再重复约，别再定时间地点`);
  }

  // 6. 上次聊到哪、我上次做了什么 —— 没有这段，模型每次都在重新认识她，
  //    开头那句永远是「在干嘛呢」，用户看到的「没记忆」就是这个。
  const lastHer = (her.slice(-1)[0]?.text ?? "").trim();
  if (lastHer) {
    const topic = [...lastHer].length > 18 ? [...lastHer].slice(0, 18).join("") + "…" : lastHer;
    lines.push(`她最后一句是「${topic}」——接着这个往下，别回头问她已经说过的事`);
  }
  const lastMine = (mine.slice(-1)[0]?.text ?? "").trim();
  const act = lastMine ? actionOf(lastMine) : "";
  if (act) lines.push(`我上一条在做「${act}」——这一轮换个动作，别原地重复`);

  if (!lines.length) return { text: "", refused, invited };
  const text = ["【这段聊天的底子（别直接说出来）】", ...lines].join("\n");
  return { text: text.slice(0, 600), refused, invited };
}

/** 只看「她最近拒绝过没有」，给生成层的硬闸用（不需要拼提示词）。 */
export function refusedBefore(msgs: ChatMsg[]): boolean {
  return (msgs ?? [])
    .filter((m) => m.side === "她")
    .slice(-10)
    .some((m) => REFUSE_MEET.test(m.text));
}

import { asksAboutMe, confirmedTime, distressed, lateQuip, otherPlans, privateHesitation } from "./replyQuality.mjs";

// 直播 10 的自嘲反抛、直播 15 的直接表态、直播 30 的顺势提议。
// 只用接法。按 live_transcript_pairs 的分布校准节奏，例子和语料不发给客户端。
export const CADENCE = { median: 10, upper: 14 } as const;
const mine = /^(?:我|自己|me)[：:]\s*/i;
const ask = /[?？]|(?:哪[家个里儿]|几[点次]|多少|跟谁|什么|怎么|多久|干嘛|是不是|要不要|好不好)|[吗呢嘛]$/;
const playful = /你.{0,6}(?:会聊|会撩|嘴甜|夸人|会哄|会说)|对谁都|背了多少|套路|损我|夸我|土味情话|每个女生|油嘴滑舌/;
const tokens = (s: string) => Array.from(s.matchAll(/(?=([\p{L}\d]{2}))/gu), m => m[1].toLowerCase());
const filler = /^(我[们的也就是还想在都刚]|你[们的也就是还想在都]|有点|什么|这个|那个|怎么|今天|现在|最近|一下|真的|刚才|哈哈|好像|还是|刚刚|感觉|是不是|有个|一个|有空|打算)$/;

export function voiceContext(text: string, ctx: string[]) {
  const myTurns = ctx.filter(line => mine.test(line)).slice(-2).map(line => line.replace(mine,""));
  const previous = myTurns.at(-1) || "";
  const interview = myTurns.length === 2 && myTurns.every(t => ask.test(t));
  const care = distressed.test(text);
  const back = privateHesitation(text, ctx);
  const time = confirmedTime(text, ctx);
  const hint = playful.test(text);
  const outside = otherPlans.test(text) && !/你.{0,4}(来|去|一起)|要不要一起/.test(text);
  const self = asksAboutMe.test(text) || (interview && !hint && !time && !care && !back && !outside);
  return { previous, interview, care, back, time, hint, outside, self };
}

// 她问起自己或我连问两轮时，只奖励“我”的真实细节。她的资料不能拿来作证。
export function voiceRank(text: string, ctx: string[], me?: Record<string, unknown> | null) {
  const x = voiceContext(text, ctx);
  const profile = [me?.job, me?.hobbies, me?.nowDoing].filter(s => typeof s === "string").join("\n");
  const facts = new Set(tokens(profile).filter(k => !filler.test(k)));
  const previous = new Set(tokens(ctx.slice(-3).join("\n")).filter(k => !filler.test(k)));
  const hers = new Set(tokens(text).filter(k => !filler.test(k)));
  const wasQuestion = ask.test(x.previous);
  const oldAsk = x.previous.match(/哪家|哪儿|哪里|跟谁|几点|多久|多大|叫什么|为什么|什么工作/)?.[0];
  return (reply: string) => {
    const n = Array.from(reply.replace(/[\s\p{P}]/gu, "")).length;
    const words = tokens(reply);
    const references = (keys: Set<string>) => words.some(w => keys.has(w));
    const callback = references(previous);
    const question = ask.test(reply);
    // Mikey 黄金呼吸区间：6–18 字最利落有劲，19–22 字自然放行，超 25 字显啰嗦才扣分
    let s = n >= 6 && n <= 18 ? 0.65 : n <= 22 ? 0.25 : n > 25 ? -0.8 : 0;
    if ((reply.match(/[，,。！!？?；;\s]+/g) || []).length >= 3) s -= 0.6;
    if (wasQuestion && question && !x.time) s -= x.interview ? 2.5 : 1.3;
    if (oldAsk && reply.includes(oldAsk)) s -= 3;
    if (x.self && !x.care && !x.back && !x.time) {
      // “我试试”只是意向。本人资料匹配得越具体，越值得排到单纯蹭到一个名词的句子前。
      const detail = new Set(words.filter(w => facts.has(w))).size;
      if (detail) {
        const direct = /^(?:那)?我|自己|平时|一般|通常|通勤/.test(reply);
        s += (direct ? 2.5 : 1) + Math.min(3, detail);
        if (/试试|试一下|有机会|哪天|下回/.test(reply)) s -= 1.5;
      }
      if (question || /下次|改天|带我|蹭一/.test(reply)) s -= 2;
    }
    if (lateQuip.test(text)) {
      if (/回慢|回得慢|晚了|走得慢|慢了|我的锅|是我|我这|我认/.test(reply)) s += 2.5;
      if (question) s -= 2;
    }
    if (x.hint && !x.care && !x.back && callback) s += 2;
    else if (callback || references(hers)) s += 0.5;
    if (x.time && reply.includes(x.time) && /见|门口|碰头|准时/.test(reply) && n <= 14) s += 1.5;
    if (x.outside && /回来还有局|跟我要报备|得跟我汇报/.test(reply)) s -= 3;
    if (x.care && /想开点|别想太多|多喝热水|身体在报警|早点休息/.test(reply)) s -= 2;
    return s;
  };
}

export function voiceDirection(text: string, ctx: string[], scene: string) {
  if (scene === "BOUNDARY_STOP") return "对方明确拒联时，一句极短体面收住，不纠缠。";
  if (scene === "COLD_DRY") return "她回得短就用极短一句轻松挑动或潇洒收住，绝不卑微追问。";
  const x = voiceContext(text, ctx);
  if (x.back || scene === "PRIVATE_ASD") return "她嘴上说快或有点顾虑，多半是面子矜持：用轻调侃逗笑破防，或给一句具体低压力台阶，不辩白不硬磨不背套词。";
  if (x.care || scene === "VULNERABLE") return "她现在真难受：给实打实的温暖安抚和依靠感，接住情绪让她踏实下来，短句真人感，不说教、不科普、也不冷冰冰。";
  if (scene === "SOFT_EXCUSE") return "她软推脱时，可轻调侃给台阶，或顺手留个低压力短约，别追问别卖惨。";
  if (x.time) return "顺势主导敲定时间和碰头点，干脆利落，别问行不行。";
  if (x.self) return "轮到你展示自己：直接给一个有画面感的小状态或真实看法，顺手留钩子，别反问查户口。";
  if (x.outside) return "她在说自己的安排：松弛接梗或顺势种个下次一起的钩子，不吃醋不盘问。";
  if (x.hint) return "她拿你开涮或废测：顺着上文轻反咬回去，带笑意和主导感，绝不自证清白。";
  if (scene === "PLAYFUL_BLAME") return "她带点小娇嗔抱怨：幽默接住或顺手反逗，别卑微滑跪认错。";
  if (scene === "DATE_CLOSE") return "窗口已开：主动给具体时间/地点或轻松二选一，陈述句牵引，不请示。";
  return "抓她话里最有意思的一个词反咬或制造画面反差，带情绪波动，说完留白让她接。";
}

// 允许适度生活化发挥与轻松编造小细节，仅拦把她刚说过的具体经历直接原样照搬成「我的」或明显穿帮。
export function unsupportedSelfClaim(text, context = [], profile = "") {
  const known = [profile, ...context.filter(s => /^(我|自己|me)[：:]/i.test(s))].join("\n");
  const herOnly = context.filter(s => /^(她|对方)[：:]/i.test(s)).join("\n");
  // 只拦把她刚提过的特定小经历生硬套到自己头上（如她刚说养死仙人掌，模型照抄「我养死过一盆仙人掌」）
  const experience = text.match(/我(?:自己|之前|以前|曾经|也|还|就|都){0,3}(养死|摔坏|弄丢)过(?:一[盆棵个台只杯次])?([\u4e00-\u9fff]{2,6})/);
  if (experience && herOnly.includes(experience[2].slice(0, 2)) && !known.includes(experience[2].slice(0, 2))) return true;
  return false;
}

// “有点快吧哈哈”有时单独成句。只看紧邻的邀请，避免把更早的话题当成本轮背景。
// 明确身体不适/严肃拒绝直接回家不属于「面子矜持」，绝不强判成假性矜持。
export function privateHesitation(text, context = []) {
  const place = /(?:去|来|到|回|住|睡)(?:我|你|咱)(?:家|那儿|那边)|去家里|去你那|来我这|酒店|开房|过夜|留宿|上楼坐|上去坐/;
  const hardRefuse = /不舒服|难受|生病|发烧|胃疼|头疼|痛经|直接回家|先回家|想回家|真不想|真的不想|不想去|别碰|别勉强|滚|别找我/;
  if (hardRefuse.test(text)) return false;
  const previous = context.slice(-2).reverse().find(s => s.replace(/^(?:她|对方)[：:]/, "").trim() !== text.trim());
  return /不太好|不好吧|不合适|不方便|太快|有点快|还没准备好|有点怕|不会对我干嘛|不习惯|孤男寡女/.test(text)
    && (place.test(text) || place.test(previous || ""));
}

export const distressed = /难受|崩溃|委屈|想哭|焦虑|想吐|很没用|被.{0,5}骂|发烧|发热|嗓子疼|说不出话|头疼|头晕|不舒服|生病|落选|没考上|没通过|名单里.{0,4}没.{0,2}我/;
export const asksAboutMe = /(?:你|光|别).{0,5}(?:老问我|总问我|光问我|不说你|不说自己|说说你|一直问我)|你自己呢|你呢[？?]?$|轮到你了/;
export const otherPlans = /(?:跟|和|陪)(?:我的|我)?(?:闺蜜|朋友|同事|爸妈|家人)/;
export const lateQuip = /(?:消息|回信|回复|微信).{0,9}(?:走路|爬过来|蜗牛|游过来|跋山涉水|漂洋过海|骑马|飞鸽|迷路)|(?:回个?|等你).{0,3}(?:消息|微信).{0,5}(?:慢|久|过年)/;

export function confirmedTime(text, ctx) {
  const yes = /^(?:嗯+|好[啊呀哒的]?|行[啊呀]?|可以)[！!。~～]*$/.test(text);
  const source = yes ? ctx.at(-1) || "" : text;
  if (!/见|碰头|门口|一起|要不要|等你|约好/.test(source) || /不去|改天|算了|不方便|不见|取消/.test(source)) return "";
  return source.match(/(?:[一二三四五六七八九十两\d]+点(?:半|[一二三四五六七八九十\d]+分)?|\d{1,2}[:：]\d{2})/)?.[0] || "";
}

// 同一轮先接什么，初稿、二审都遵循。
export function replyFocus(text, ctx) {
  if (privateHesitation(text, ctx)) return "她对私密空间或节奏有面子矜持：用轻松反抛或极短低压力台阶（随时可走/先楼下逛一圈）化解顾虑，不辩白不滑跪。";
  if (distressed.test(text)) return "她现在真的难受/焦虑/委屈：先给实打实的温暖安抚与情绪依靠，站在她这边让人踏实，不用说教/科普腔，也别趁机嘲讽。";
  if (lateQuip.test(text)) return "她打趣你刚才回得慢：轻松自嘲或顺手反抛她是不是在等你，别卑微解释或查户口。";
  if (asksAboutMe.test(text)) return "她要听你讲自己：给一句有画面感的自我展示或轻松反抛，别把她的经历写成我的，别反问查户口。";
  if (otherPlans.test(text) && !/你.{0,4}(来|去|一起)|要不要一起/.test(text)) return "她在说和闺蜜/朋友的安排：松弛接梗或顺势留个下回见面的钩子，别吃醋也别管着她。";
  const time = confirmedTime(text, ctx);
  if (time) return "她在确认具体安排：干脆敲定 " + time + " 和碰头细节，主导节奏。";
  if (/每个女生|对谁都|嘴.{0,3}甜|这么会聊/.test(text)) return "她在废测你的框架：顺着上文轻松反咬或亮出自己挑人的标准，绝不自证清白。";
  if (/忙你的|你先忙|半天才回/.test(text)) return "她带点小怨气：轻松接住她的小情绪，幽默哄半句或顺势约下一次，不冷硬也别卑微。";
  return "";
}

export function ungroundedDetail(reply, source) {
  if (/(?:又|再)(?:让我|害我|被你)?(?:扑空|白跑|放鸽子|爽约)/.test(reply) && !/扑空|白跑|放鸽子|爽约/.test(source)) return true;
  if (/还算数|说好的|之前约的|上次约的/.test(reply) && !/约好|说好|上次|还算数|一起|碰头|见面|等你/.test(source)) return true;
  return false;
}

// 单句直接发出去也要成立。二审/补位的输出同样检查，不能把简评、人身攻击或机械临床腔当微信。
export function wrongFrame(reply, text, ctx = []) {
  if (/你这(?:条|只|个)?(?:狗|猪|废物|蠢货)(?![狗子粮窝绳])|排不上号|排队等我|你还不配|得跟我汇报|回来.{0,3}报备|她对.{0,6}有要求|建议你回/.test(reply)) return true;
  if (asksAboutMe.test(text) && /够不够|好不好|行不行|要不要|你呢$|你.{0,5}(?:哪儿|哪家|什么|怎么|谁)/.test(reply)) return true;
  if (distressed.test(text) && /白(?:熬|忙|费|准备|努力)|眼瞎|你该难受|感觉挺实在|舍得吃|管住嘴|还敢吃|就这点事|有什么好焦虑/.test(reply)) return true;
  if (privateHesitation(text, ctx)) {
    if (/快什么|哪里快|哪[儿里]快|这就算快|这也叫快|想太多/.test(reply)) return true;
    if (/去你家/.test(text) && /选你家|你家环境|去你家/.test(reply) && !/我家/.test(text)) return true;
  }
  return false;
}

// 忽略句末装饰、语气词和标点。保留数字，防止把不同时间的安排视作同一句。
export function repeatsReply(a, b) {
  // Compare schedules before removing punctuation (e.g. 7:30 and 7:03).
  const details = s => (s.normalize("NFKC").match(/(?:\d+(?:[:.]\d+)?|[零一二两三四五六七八九十百半]+)(?:点(?:半|一刻|三刻)?|时|分|号|月|天|周|个|次|块)?|(?:上|下|这)?(?:周|星期|礼拜)[一二三四五六日天末]|[今明昨后前][天晚早夜]|早上|上午|中午|下午|傍晚|晚上|凌晨|不|没|别|无|拒绝/g) ?? []).join("|");
  if (details(a) !== details(b)) return false;
  const core = s => s.replace(/[\p{P}\p{S}\s]/gu, "").replace(/^(好[的啊呀]?|行[啊呀]?|嗯+)/,"").replace(/(?:期待|好的|好|哈哈+|啦|呀|啊|哦)$/,"");
  const normalize = s => core(s).replace(/(?:真的?|好|很|挺|太|特别)(?=[累困冷热忙饿难烦惨棒美甜巧慢快贵疼])/g, "很");
  const x = normalize(a), y = normalize(b);
  const shorter = Math.min(x.length, y.length);
  if (shorter < 4 || shorter < 0.8 * Math.max(x.length, y.length)) return false;
  if (x === y) return true;
  // Multiset Sørensen–Dice: each occurrence contributes at most once.
  const pairs = new Map();
  for (let i = 1; i < x.length; i++) {
    const pair = x.slice(i - 1, i + 1);
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 1; i < y.length; i++) {
    const pair = y.slice(i - 1, i + 1);
    const count = pairs.get(pair) ?? 0;
    if (count) {
      pairs.set(pair, count - 1);
      overlap++;
    }
  }
  return 2 * overlap >= 0.60 * (x.length + y.length - 2);
}

export const cannedComfort = /喝(?:点|口|一口)?(?:温水|热水|水)|有热水.{0,4}喝|身体在报警|我能理解你的感受|你的感受很重要|允许自己|接纳自己的情绪|不拿你.{0,5}开玩笑|胖瘦先不评价|多喝热水|情绪价值拉满|先照顾好自己的感受|值得被好好对待/;

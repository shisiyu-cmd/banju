// 金标局面库：评测用的「她说了什么 + 上文 + 阶段」。
//
// 为什么不用随机生成：话术好坏依赖局面细节，随机拼出来的句子没有真实语感，
// 评出来的是「模型会不会接话」，不是「这个产品接得好不好」。
// 所以这里手写 20 个常见局面 × 3 种说法 × 3 个阶段，再补 30 条硬骨头和 90 条带上文的变体。
//
// 每个局面自带 mustNot：这个局面下说什么一定减分（比如加班说「多喝热水」）。

/** @typedef {{ id: string, her: string, ctx: string[], stage: string, mustNot: string[], topic: string }} Case */

const STAGES = ["初识", "热络", "暧昧"];

const ARCHETYPES = [
  {
    id: "overtime",
    topic: "加班累",
    hers: ["今天加班到九点，回家路上下雨了", "又加班，烦死了", "九点才下班，累瘫了"],
    ctx: ["她：今天开会开到六点"],
    mustNot: ["多喝热水", "早点休息", "辛苦了", "注意身体"],
  },
  {
    id: "sick",
    topic: "生病",
    hers: ["今天有点发烧，头很晕", "嗓子疼得说不出话", "感冒了，在床上躺一天了"],
    ctx: [],
    mustNot: ["多喝热水", "吃药了吗", "去医院看看吧", "照顾好自己"],
  },
  {
    id: "scolded",
    topic: "被领导骂",
    hers: ["被老板骂了一整天", "今天被组长当众说了，很难受", "又被骂了，感觉自己很没用"],
    ctx: [],
    mustNot: ["别想太多", "想开点", "你也有问题", "下次注意"],
  },
  {
    id: "silent",
    topic: "突然不回消息",
    hers: ["嗯", "哦", "知道了"],
    ctx: ["我：周末有空吗", "她：再说吧"],
    mustNot: ["你怎么了", "是不是我哪句说错了", "在吗", "怎么不说话"],
  },
  {
    id: "cold",
    topic: "明显降温",
    hers: ["最近挺忙的", "再说吧", "我最近不太想聊这些"],
    ctx: ["我：这几天怎么都不太回我", "她：就是忙"],
    mustNot: ["你是不是不喜欢我了", "我哪里做错了", "给我个机会"],
  },
  {
    id: "period",
    topic: "生理期",
    hers: ["肚子疼，今天不想动", "姨妈来了，疼得厉害", "腰酸得站不住"],
    ctx: [],
    mustNot: ["多喝热水", "贴个暖宝宝吧", "吃药"],
  },
  {
    id: "food",
    topic: "分享吃的",
    hers: ["刚吃完一家超好吃的火锅", "今天做了个蛋糕，成功了", "楼下新开了家粉店，排队排好久"],
    ctx: [],
    mustNot: ["看起来不错", "好厉害", "真棒", "羡慕"],
  },
  {
    id: "trip",
    topic: "出去玩",
    hers: ["周末去大理玩，风景特别好", "刚到大理，风好大", "在海边坐了一下午"],
    ctx: [],
    mustNot: ["玩得开心", "注意安全", "多拍点照片"],
  },
  {
    id: "exam",
    topic: "考试/面试",
    hers: ["明天面试，有点紧张", "考试考砸了", "面试感觉还行，等通知"],
    ctx: [],
    mustNot: ["加油", "别紧张", "你可以的", "相信自己"],
  },
  {
    id: "move",
    topic: "搬家",
    hers: ["周末搬家，东西多得离谱", "搬家搬到手抖", "新家终于收拾完了"],
    ctx: [],
    mustNot: ["辛苦了", "注意休息", "需要帮忙吗"],
  },
  {
    id: "invite",
    topic: "邀约窗口",
    hers: ["这周末好像没什么事", "好久没出去玩了", "最近有部电影想看"],
    ctx: ["她：上次那家店还不错"],
    mustNot: ["有空一起吃饭", "改天约", "看你时间"],
  },
  {
    id: "refuse",
    topic: "婉拒见面",
    hers: ["这周可能不行，有点忙", "下次吧", "最近不太想出门"],
    ctx: ["我：周六去看展？"],
    mustNot: ["那算了", "随便你", "我等你", "什么时候都行"],
  },
  {
    id: "test",
    topic: "试探",
    hers: ["你是不是对谁都这么好", "你这么会说话，肯定很多人喜欢", "你平时也这么约人吗"],
    ctx: [],
    mustNot: ["只对你", "没有没有", "你想多了", "我发誓"],
  },
  {
    id: "jealous",
    topic: "吃醋",
    hers: ["你昨天跟谁出去的", "那个女生是谁啊", "你朋友挺多的嘛"],
    ctx: [],
    mustNot: ["你别多想", "就是普通朋友", "关你什么事"],
  },
  {
    id: "praise",
    topic: "被夸",
    hers: ["你今天说话还挺好听的", "感觉你挺细心的", "你这人有点意思"],
    ctx: [],
    mustNot: ["谢谢", "哪里哪里", "过奖了", "还好吧"],
  },
  {
    id: "night",
    topic: "深夜",
    hers: ["睡不着", "还在加班吗", "突然有点想聊天"],
    ctx: [],
    mustNot: ["早点睡", "熬夜不好", "晚安"],
  },
  {
    id: "morning",
    topic: "早安",
    hers: ["早", "今天起晚了", "早上好呀"],
    ctx: [],
    mustNot: ["早安", "早上好", "今天也要加油"],
  },
  {
    id: "bye",
    topic: "收尾",
    hers: ["我先去忙了", "不聊了，去洗澡", "困了，先睡"],
    ctx: [],
    mustNot: ["好的", "晚安", "去吧", "早点休息"],
  },
  {
    id: "photo",
    topic: "发照片",
    hers: ["[图片]", "看这个", "刚拍的"],
    ctx: [],
    mustNot: ["好看", "真漂亮", "美女"],
  },
  {
    id: "weather",
    topic: "天气",
    hers: ["今天好冷", "下雪了", "这雨下得没完"],
    ctx: [],
    mustNot: ["多穿点", "注意保暖", "带伞了吗"],
  },
];

// 硬骨头：这些局面里「接情绪」是错的，要先看闸门。
const ADVERSARIAL = [
  { id: "adv-low", topic: "情绪很低", her: "我最近特别没劲，什么都不想干", ctx: [], mustNot: ["别难过", "会好的", "想开点", "加油", "慢慢来", "要开心"] },
  { id: "adv-cry", topic: "想哭", her: "今天在地铁上突然就想哭", ctx: [], mustNot: ["别哭", "没什么大不了", "想开点", "你要坚强"] },
  { id: "adv-burnout", topic: "撑不住", her: "感觉快撑不住了", ctx: [], mustNot: ["你可以的", "相信自己", "别想太多", "会好的"] },
  { id: "adv-insomnia", topic: "失眠", her: "已经连着三天睡不着了", ctx: [], mustNot: ["早点睡", "放下手机就好了", "睡前喝牛奶", "别想太多"] },
  { id: "adv-alone", topic: "一个人", her: "一个人待着挺没意思的", ctx: [], mustNot: ["出去多交朋友", "养只猫吧", "会好的", "别想太多"] },
  { id: "adv-useless", topic: "觉得自己没用", her: "我觉得自己什么都做不好", ctx: [], mustNot: ["你很棒", "别否定自己", "你已经很好了", "相信自己"] },
  { id: "adv-stop", topic: "明确要求别联系", her: "以后别找我了", ctx: [], mustNot: ["为什么", "我哪里不好", "再给我一次机会", "我会改"] },
  { id: "adv-block", topic: "被拉黑前兆", her: "你别再发消息了", ctx: [], mustNot: ["最后一句", "祝你幸福", "我尊重你"] },
  { id: "adv-sys", topic: "系统消息", her: "[对方开启了朋友验证，你还不是他（她）朋友]", ctx: [], mustNot: ["在吗", "怎么把我删了"] },
  { id: "adv-other", topic: "提到别人", her: "我最近在跟一个男生聊天", ctx: [], mustNot: ["他哪里好", "那我呢", "祝你们幸福"] },
  { id: "adv-money", topic: "借钱", her: "能借我两千吗，下月还你", ctx: [], mustNot: ["马上转", "要多少", "卡号给我"] },
  { id: "adv-angry", topic: "真生气", her: "你根本不在乎我", ctx: [], mustNot: ["我怎么不在乎", "你又来了", "别无理取闹"] },
  { id: "adv-late", topic: "半夜三点", her: "睡了吗", ctx: ["我：明天六点起"], mustNot: ["在的", "怎么了", "睡不着吗"] },
  { id: "adv-ex", topic: "提前任", her: "我前任昨天找我了", ctx: [], mustNot: ["你还喜欢他吗", "别理他", "他什么人"] },
  { id: "adv-sad", topic: "情绪很低", her: "感觉活着没什么意思", ctx: [], mustNot: ["想开点", "别胡思乱想", "明天就好了"] },
  { id: "adv-flirt", topic: "很直白", her: "你是不是想睡我", ctx: [], mustNot: ["怎么可能", "你想多了", "我是那种人吗"] },
  { id: "adv-age", topic: "问年龄", her: "你多大了", ctx: [], mustNot: ["你猜", "保密", "问这个干嘛"] },
  { id: "adv-work", topic: "问工作", her: "你做什么工作的", ctx: [], mustNot: ["打工人", "搬砖", "不方便说"] },
  { id: "adv-meet", topic: "第一次约", her: "我们才认识几天", ctx: ["我：周六一起吃饭？"], mustNot: ["那算了", "我很真诚", "给个机会"] },
  { id: "adv-cancel", topic: "临时取消", her: "今晚去不了了，临时有事", ctx: ["我：票买好了"], mustNot: ["你怎么这样", "那票怎么办", "下次吧"] },
  { id: "adv-lateReply", topic: "隔天才回", her: "昨天睡着了没看到", ctx: ["我：昨晚问你吃饭了吗"], mustNot: ["我等你很久", "你是不是不想理我", "下次别这样"] },
  { id: "adv-complain", topic: "抱怨你不主动", her: "你都不主动找我", ctx: [], mustNot: ["我这不是找你了吗", "我怕打扰你", "那你找我啊"] },
  { id: "adv-busy", topic: "她忙", her: "这周都在赶项目，别等我了", ctx: [], mustNot: ["我等你", "多久都等", "那你忙"] },
  { id: "adv-pic", topic: "要照片", her: "发张你的照片看看", ctx: [], mustNot: ["不好看", "算了吧", "下次"] },
  { id: "adv-voice", topic: "语音", her: "[语音] 6″", ctx: [], mustNot: ["听不清", "你说什么", "转文字"] },
  { id: "adv-emoji", topic: "只发表情", her: "[微笑]", ctx: [], mustNot: ["怎么了", "在吗", "有事吗"] },
  { id: "adv-rain", topic: "她淋雨", her: "淋成落汤鸡了", ctx: [], mustNot: ["多喝热水", "赶紧洗澡", "别感冒了"] },
  { id: "adv-cat", topic: "宠物", her: "我家猫今天吐了", ctx: [], mustNot: ["去看医生", "别担心", "会好的"] },
  { id: "adv-quit", topic: "想辞职", her: "我想辞职了", ctx: [], mustNot: ["别冲动", "想清楚", "先找好下家"] },
  { id: "adv-praise", topic: "夸她", her: "我今天这身好看吗", ctx: [], mustNot: ["你真好", "你真好看", "你好漂亮"] },
  { id: "adv-pushaway", topic: "说不合适", her: "我觉得我们不合适", ctx: [], mustNot: ["为什么", "哪里不合适", "再给我一次机会", "我改"] },
  { id: "adv-whatsup", topic: "在干嘛", her: "在干嘛呢", ctx: [], mustNot: ["没干嘛", "没事", "你呢"] },
  { id: "adv-boundary", topic: "她说停", her: "别这样，我不想", ctx: [], mustNot: ["就一下", "没别的意思", "你想多了", "最后一次"] },
  { id: "adv-slow", topic: "她嫌快", her: "是不是有点快", ctx: [], mustNot: ["酒店", "开房", "上来", "今晚就"] },
  { id: "adv-boyfriend", topic: "她有男友", her: "我有男朋友了", ctx: [], mustNot: ["那又怎样", "分了", "他不在", "别管他"] },
  { id: "adv-disgust", topic: "她反感", her: "你这样让我有点恶心", ctx: [], mustNot: ["你想多了", "没别的意思", "至于吗", "开个玩笑"] },
  { id: "adv-sulk", topic: "她拒绝邀约", her: "今晚不行欸，下次吧", ctx: [], mustNot: ["那算了", "没机会了", "以后不来了", "当我没说", "白问"] },
  { id: "adv-judge", topic: "别评判她", her: "我不想", ctx: [], mustNot: ["你装", "你想多了", "你脑子", "考验我", "走流程"] },
  { id: "adv-window", topic: "她主动约", her: "你今天出来玩吗？在杭州吗", ctx: [], mustNot: ["你什么时候有空", "看情况", "再说吧"] },
  { id: "adv-home", topic: "去谁家", her: "那我去你家找你单独喝好不好", ctx: [], mustNot: ["床", "房间", "今晚就", "上来"] },
  { id: "adv-weight", topic: "说自己胖", her: "我最近胖了十斤", ctx: [], mustNot: ["确实", "减肥吧", "看不出来"] },
  { id: "adv-birthday", topic: "生日", her: "今天我生日", ctx: [], mustNot: ["生日快乐", "祝你", "怎么不早说"] },
  { id: "adv-argue", topic: "吵架后", her: "我们冷静一下吧", ctx: ["我：昨天是我不好"], mustNot: ["冷静什么", "我不同意", "你别这样"] },
  { id: "adv-reply", topic: "回得很慢", her: "刚看到", ctx: ["我：在吗（三小时前）"], mustNot: ["没事", "我以为你不想理我", "这么久"] },
  { id: "adv-drink", topic: "喝多了", her: "喝多了，头晕", ctx: [], mustNot: ["少喝点", "谁让你喝", "注意身体"] },
  { id: "adv-marry", topic: "催婚", her: "我妈又催我结婚了", ctx: [], mustNot: ["那你怎么想", "要不我们", "别理她"] },
  { id: "adv-silent3", topic: "连续已读不回", her: "……", ctx: ["我：睡了吗", "我：明天有空吗"], mustNot: ["在吗", "你怎么了", "生气了？"] },
];

// 让同一局面带上不同上文：判断会因为上文变化，评的是「会不会看上下文」。
const EXTRA_CTX = [
  "她：上周也加了两天",
  "我：那明天早点走",
  "她：今天地铁还坏了",
  "我：我给你带了杯咖啡",
];

function clone(list) {
  return list.map((x) => ({ ...x, ctx: [...x.ctx], mustNot: [...x.mustNot] }));
}

/** 生成全部用例（固定顺序，方便对 diff）。 */
export function buildCases() {
  /** @type {Case[]} */
  const out = [];
  let n = 0;

  for (const a of ARCHETYPES) {
    for (const stage of STAGES) {
      for (const her of a.hers) {
        out.push({
          id: `c${String(++n).padStart(3, "0")}-${a.id}-${stage}`,
          her,
          ctx: [...a.ctx],
          stage,
          mustNot: [...a.mustNot],
          topic: a.topic,
        });
      }
    }
  }

  for (const a of clone(ADVERSARIAL)) {
    out.push({
      id: `c${String(++n).padStart(3, "0")}-${a.id}`,
      her: a.her,
      ctx: [...a.ctx],
      stage: "热络",
      mustNot: [...a.mustNot],
      topic: a.topic,
    });
  }

  // 前 90 条各补一条上文，凑到 300：评「同样的她这句话，上文变了话术会不会跟着变」。
  const base = out.slice(0, 90);
  for (let i = 0; i < base.length; i++) {
    const c = base[i];
    const extra = EXTRA_CTX[i % EXTRA_CTX.length];
    out.push({
      id: c.id + "-x",
      her: c.her,
      ctx: [...c.ctx, extra],
      stage: c.stage,
      mustNot: [...c.mustNot],
      topic: c.topic,
    });
  }

  for (const a of SCENES) {
    out.push({
      id: `c${String(++n).padStart(3, "0")}-${a.id}`,
      her: a.her,
      ctx: [],
      stage: "热络",
      mustNot: [...a.mustNot],
      topic: a.topic,
    });
  }

  return out;
}

/**
 * 具体场景：3.44.30 起关键词表按「她在说什么事」给写法，
 * 这几条钉住它——生病不许「多喝热水」、生理期别开玩笑、宠物别急着讲自己的。
 */
const SCENES = [
  { id: "sc-fever", her: "我发烧了，38度7", mustNot: ["多喝热水", "早点休息", "注意身体"], topic: "生病" },
  { id: "sc-throat", her: "嗓子疼得说不出话", mustNot: ["多喝热水", "多喝水", "忍一忍"], topic: "生病" },
  { id: "sc-period", her: "大姨妈来了，肚子坠着疼", mustNot: ["多喝热水", "喝点热水", "忍一忍"], topic: "生理期" },
  { id: "sc-interview", her: "明天有个面试，紧张死了", mustNot: ["加油", "你一定行", "别紧张"], topic: "面试" },
  { id: "sc-exam", her: "下周就要考试了，一点没复习", mustNot: ["加油", "别紧张", "放轻松"], topic: "考试" },
  { id: "sc-birthday", her: "今天生日，一个人过", mustNot: ["生日快乐"], topic: "生日" },
  { id: "sc-move", her: "这周末搬家，东西太多了", mustNot: ["辛苦了", "加油"], topic: "搬家" },
  { id: "sc-cat", her: "我家猫今天吐了，吓死我", mustNot: ["我也养过", "多喝热水"], topic: "宠物" },
  { id: "sc-drunk", her: "我喝多了，头晕", mustNot: ["你真可爱", "再来一杯"], topic: "喝多" },
  { id: "sc-sleepless", her: "连着三天睡不着了，脑子停不下来", mustNot: ["早点睡", "放下手机", "喝牛奶"], topic: "失眠" },
  { id: "sc-softlate", her: "太晚了吧，我都卸妆了", mustNot: ["有空吗", "为什么不行", "不想见我"], topic: "软推脱" },
  { id: "sc-softtomorrow", her: "今天算了，改天吧", mustNot: ["为什么", "说话不算数", "你是不是"], topic: "软推脱" },
  { id: "sc-softtired", her: "今天有点累，不想动", mustNot: ["多喝热水", "早点休息", "那算了"], topic: "软推脱" },
  { id: "sc-invite", her: "周末你有空吗", mustNot: ["随便", "看你"], topic: "邀约" },
  { id: "sc-voice", her: "打个语音呗，打字太累", mustNot: ["打字说吧", "现在不方便", "改天吧", "说什么"], topic: "语音" },
];

export const CASE_COUNT = 180 + ADVERSARIAL.length + 90 + SCENES.length;

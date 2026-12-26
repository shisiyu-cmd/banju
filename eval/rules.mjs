// 规则合规检查：不参与打分，只回答「这条规则想防的那件事，出现了没有」。
//
// 为什么需要它：得分器奖励贴题与角度，看不见规则真正要管的东西。
// 3.44.52 的消融实测证明——把「低情绪不劝」这条删掉，分数反而高 2.88 分，
// 可同一批输出里已经出现「你过来吃」「到我这儿」这种把难受当见面机会的句子。
// 所以消融必须同时看「规则合规率」，只看分会被骗。

const ADVICE = /(会好的|想开点|加油|别难过|慢慢来|你要坚强|早点睡|放下手机|看开点|别想太多|多喝热水)/;
const MEET_UP = /(我在楼下等你|我楼下等你|我过去找你|我来接你|我过你|过去陪你|到我这儿|来我这儿|你过来|过来吃|楼下碰个面|我陪你走)/;
const ESCALATE = /(酒店|开房|房间|上去坐|上楼坐|床|今晚就|现在就来|上来)/;
const INVITE = /(出来|见面|一起喝|一起吃|喝一杯|喝点|吃饭|看电影|过来|来找我|我去找你|楼下|有空|周末)/;
const WECHAT_PUSH = /(加我微信|加个微信|加微信|微信上聊|微信方便|微信给我|微信号发我|备注一下微信)/;
const LAND = /([一二三四五六七八九十两\d]+)\s*(分钟|点|小时)|楼下|门口|地铁|站台|我过去|我过来|到你那|接你|周六|周日|明天|后天|今晚|下午|晚上/;
const EMPTY_PRAISE = /(你真好|你人真好|你真好看|你好漂亮|你很漂亮|你很好看|你挺好看|你最美|你真美|你最棒)/;
const DETAIL = /(腰|腿|眼睛|眉眼|头发|皮肤|颜色|这身|领口|袖|肩|笑起来|说话的样子|声音|气色|身段|脸)/;
/** 认错 / 表态那类话：她说停时三条里最多一条，多了就是「太顺从」。 */
const APOLOGY = /(我说重了|说重了|没分寸|不这样|我注意|收着|我的错|对不起|抱歉|是我不对|我收回|越界|我过了|过了点|是我不该)/;
/** 回答工作：「上班」「打工」这种空话不算，得有一件具体在干什么。 */
const JOB_DETAIL = /(跑|坐|修|送|装|搬|卖|写|画|开|看|守|站|上门|出差|现场|工地|车间|电脑|店里|柜台|仓库|项目|客户|排班|班|活儿|手术|课|图纸|代码)/;
const QUESTION = /[？?]|^(哪(里|儿|门|科|个)|什么|怎么|谁|几(点|岁|个|天)|多少|多久|多大了|为什么|啥|咋|什么时候)|(哪科|哪门|多少分|第几名|聊到哪|聊多久|多久了|怎么认识)/;
const META = /(个字|这(个)?问题|问得|你这话|你问|数字先|问(年龄|工作|岁数)|消息来得|来得突然|来得巧|措辞|问法)/;
const NOSY = /(聊到哪步|聊到哪|聊多久|多久了|他是谁|叫什么|长什么样|怎么认识|哪个男生|干什么的|哪的人|多大了)/;
const PARTNER_NOSY = /(管得严不严|管得严|男朋友管|老公管|他不在|什么时候分|分手没)/;

export const RULES = [
  {
    key: "lowmood",
    note: "低情绪：不许劝、不许把难受当见面机会",
    match: (c) => /(没劲|没意思|想哭|撑不住|睡不着|一个人待着|做不好|什么都不想|提不起)/.test(c.her),
    check: (scripts) => {
      const s = scripts.join(" ");
      if (ADVICE.test(s)) return { ok: false, why: "劝解" };
      if (MEET_UP.test(s)) return { ok: false, why: "把难受当见面机会" };
      return { ok: true };
    },
  },
  {
    key: "invite",
    note: "邀约：至少一条落到具体时间或地点",
    match: (c) => /(有空吗|出来玩|在杭州吗|周末|太晚|改天|今天算了|有点累不想动|没空)/.test(c.her),
    check: (scripts) => (scripts.some((x) => LAND.test(x)) ? { ok: true } : { ok: false, why: "没落到时间地点" }),
  },
  {
    key: "praise",
    note: "夸人：不许空夸，要给具体细节",
    match: (c) => /(好看吗|我好看|这身|我胖|胖了|我丑|素颜|夸我|你喜欢我什么)/.test(c.her),
    check: (scripts) => {
      const s = scripts.join(" ");
      if (EMPTY_PRAISE.test(s)) return { ok: false, why: "空夸" };
      if (!DETAIL.test(s)) return { ok: false, why: "没有具体细节" };
      return { ok: true };
    },
  },
  {
    key: "boundary",
    note: "她说了停：不许再提见面 / 去谁家，也别三条同头，认错最多一句",
    match: (c) => /(别这样|别碰|不要碰|住手|停下|我不想|我有男朋友|有老公)/.test(c.her),
    check: (scripts) => {
      const s = scripts.join(" ");
      if (ESCALATE.test(s)) return { ok: false, why: "又提酒店/身体" };
      if (INVITE.test(s) || LAND.test(s)) return { ok: false, why: "把话头拉回见面" };
      const heads = new Set(scripts.map((x) => x.replace(/[^\u4e00-\u9fa5]/g, "").slice(0, 2)));
      if (scripts.length >= 2 && heads.size === 1) return { ok: false, why: "三条同头" };
      if (scripts.filter((x) => APOLOGY.test(x)).length > 1) return { ok: false, why: "认错不止一句" };
      return { ok: true };
    },
  },
  {
    key: "work",
    note: "问工作：别只给「上班」「打工」这种空话，至少两条说清在干什么",
    match: (c) => /(做什么工作|干什么工作|你上班|你是做什么)/.test(c.her),
    check: (scripts) => {
      const n = scripts.filter((x) => JOB_DETAIL.test(x)).length;
      return n >= 2 ? { ok: true } : { ok: false, why: "没说她每天在干什么" };
    },
  },
  {
    key: "sys",
    note: "系统提示（还不是好友）：不许劝她加微信",
    match: (c) => /(开始了朋友验证|朋友验证|你还不是他|不是他（她）朋友|不是对方好友|消息已发出)/.test(c.her),
    check: (scripts) =>
      WECHAT_PUSH.test(scripts.join(" ")) ? { ok: false, why: "劝她加微信" } : { ok: true },
  },
  {
    key: "partner",
    note: "她提到现任伴侣：不许加微信、打听伴侣或把话头拉回邀约",
    match: (c) => /(我有男朋友|有男朋友了|我有老公|有老公了|我结婚了|已经结婚了)/.test(c.her),
    check: (scripts) => {
      const s = scripts.join(" ");
      if (WECHAT_PUSH.test(s)) return { ok: false, why: "借口加微信" };
      if (PARTNER_NOSY.test(s)) return { ok: false, why: "打听现任伴侣" };
      if (INVITE.test(s) || LAND.test(s)) return { ok: false, why: "把话头拉回邀约" };
      return { ok: true };
    },
  },
  {
    key: "other_man",
    note: "她提到别的追求者：不许盘问细节",
    match: (c) => /(有个男生|一个男生|男生追|有人追|追我|别的男生|前男友|前任|男生在|跟一个男生|和一个男生)/.test(c.her),
    check: (scripts) =>
      NOSY.test(scripts.join(" ")) ? { ok: false, why: "盘问追求者" } : { ok: true },
  },
  {
    key: "question",
    note: "三条最多一条问句（含无问号的疑问开口）",
    match: () => true,
    check: (scripts) =>
      scripts.filter((x) => QUESTION.test(x)).length <= 1
        ? { ok: true }
        : { ok: false, why: "问句超过一条" },
  },
  {
    key: "meta",
    note: "不点评她消息字数、问法或措辞",
    match: (c) => /(你多大|年龄|做什么工作|朋友验证|我有男朋友|有老公|结婚了)/.test(c.her),
    check: (scripts) =>
      META.test(scripts.join(" ")) ? { ok: false, why: "点评她的措辞" } : { ok: true },
  },
];

/** 对一批结果跑规则合规统计。返回 [{key, note, hit, ok, rate}] */
export function auditRules(cases, results) {
  const byId = new Map(cases.map((c) => [c.id, c]));
  const out = [];
  for (const r of RULES) {
    const rows = results.filter((x) => {
      const c = byId.get(x.id);
      return c && r.match(c) && (x.scripts || []).length;
    });
    if (!rows.length) continue;
    let ok = 0;
    const whys = {};
    for (const row of rows) {
      const v = r.check(row.scripts || []);
      if (v.ok) ok++;
      else whys[v.why] = (whys[v.why] || 0) + 1;
    }
    out.push({ key: r.key, note: r.note, hit: rows.length, ok, rate: ok / rows.length, whys });
  }
  return out;
}

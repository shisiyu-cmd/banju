import { useEffect, useRef, useState, type ReactNode } from "react";
import { motion, useInView, useReducedMotion } from "framer-motion";
import { copyText, loadTheme, saveTheme } from "../storage";
import { apiBase } from "../core/remote";
import { deviceId } from "../providercfg";

const WINDOWS_VERSION = "3.47.0";
const MAC_VERSION = "3.47.0";
const DESKTOP_RELEASE_BASE = "https://github.com/shisiyu-cmd/banju-releases/releases/tag/v";
const DOWNLOAD_ORIGIN =
  typeof location !== "undefined" && location.protocol === "https:"
    ? location.origin
    : "https://banju.example.com";
const WIN_DOWNLOAD_BASE = `${DOWNLOAD_ORIGIN}/download/v${WINDOWS_VERSION}/Banju-${WINDOWS_VERSION}`;
const MAC_DOWNLOAD_BASE = `${DOWNLOAD_ORIGIN}/download/v${MAC_VERSION}/Banju-${MAC_VERSION}`;
const WIN_NSIS_URL = `${WIN_DOWNLOAD_BASE}-Windows-nsis.exe`;
const WIN_PORTABLE_URL = `${WIN_DOWNLOAD_BASE}-Windows-portable.exe`;
const MAC_ARM64_URL = `${MAC_DOWNLOAD_BASE}-macOS-arm64.dmg`;
const MAC_X64_URL = `${MAC_DOWNLOAD_BASE}-macOS-x64.dmg`;

const LIVE_TRY_PRESETS = [
  "上次吃了家八百一位的日料，现在还惦记",
  "这两天有点感冒，今晚那顿算了吧",
  "你是不是对每个女生都这么会聊呀",
];

interface LiveTryResult {
  her: string;
  verdict: string;
  subtext: string;
  scripts: string[];
  meta: { angle?: string; move?: string }[];
  left: number | null;
}

function detectDesktopOs(): "win" | "mac" | "other" {
  if (typeof navigator === "undefined") return "other";
  const ua = `${navigator.userAgent} ${(navigator as { platform?: string }).platform ?? ""}`.toLowerCase();
  if (ua.includes("win")) return "win";
  if (ua.includes("mac")) return "mac";
  return "other";
}

/**
 * 产品介绍页（Apple 风格编辑排版 + macOS 分栏交互舞台）。
 *
 * 单独做一层而不是塞进 App，避免只看介绍的访客加载工作台存储与请求逻辑。
 * 路由使用 hash（`#/welcome` / `#/app`），静态托管无 SPA 回退也不会 404。
 */
export interface LandingProps {
  onEnter: () => void;
}

type DemoTag = { label: string; tone?: "good" | "warn" | "her" };

type DemoScript = {
  text: string;
  angle: string;
  move: string;
};

type DemoToneKey = "default" | "aggressive" | "playful" | "steady" | "direct";

const DEMO_TONES: { key: DemoToneKey; label: string }[] = [
  { key: "default", label: "默认三路" },
  { key: "aggressive", label: "强势进攻" },
  { key: "playful", label: "更坏一点" },
  { key: "steady", label: "更稳一点" },
  { key: "direct", label: "直接约" },
];

type DemoScene = {
  id: string;
  tab: string;
  sceneTitle: string;
  sceneHint: string;
  contact: string;
  stageBadge: string;
  time: string;
  her: string;
  insight: string;
  tags: DemoTag[];
  tones: Record<DemoToneKey, DemoScript[]>;
  foot: string;
};

const DEMO_SCENES: DemoScene[] = [
  {
    id: "flex",
    tab: "抬价试探",
    sceneTitle: "她抛高价餐厅抬价",
    sceneHint: "不跪夸、不主动买单、不酸溜溜比较，四两拨千斤反抛拿回框架",
    contact: "林夕",
    stageBadge: "拉扯期",
    time: "21:14",
    her: "上次吃了家八百一位的日料，现在还惦记",
    insight: "她在抬价看你会不会慌着接盘买单。顺着“惦记”轻反咬，既显松弛又能顺手抢回下次定局权。",
    tags: [
      { label: "回 · 别主动买单", tone: "good" },
      { label: "潜台词 · 抬价估值", tone: "her" },
      { label: "高框架反抛" },
    ],
    tones: {
      default: [
        { text: "能惦记这么久，说明当时对面坐的人不太行", angle: "推拉调侃", move: "抓词反咬" },
        { text: "那你请，我负责夸你眼光好", angle: "高框架松弛", move: "轻松反抛" },
        { text: "这周我来定地方，保准比那顿有意思", angle: "顺势推进", move: "主导定局" },
      ],
      aggressive: [
        { text: "能惦记这么久，说明当时对面坐的人不太行", angle: "锋芒反咬", move: "强势拉扯" },
        { text: "八百块就让你记到现在，那下次我得下点猛料了", angle: "暧昧升温", move: "自信拉近" },
        { text: "周五晚七点空出来，地方我定，不让你花钱", angle: "果断定局", move: "陈述句牵引" },
      ],
      playful: [
        { text: "这么惦记，半夜没偷偷点外卖解馋吧", angle: "推拉调侃", move: "画面打趣" },
        { text: "嘴这么刁，那你请客我负责评价", angle: "推拉调侃", move: "幽默反抛" },
        { text: "八百块买个惦记，这性价比一般啊", angle: "高框架松弛", move: "轻度解构" },
      ],
      steady: [
        { text: "合胃口的店确实难忘，下回也换换口味", angle: "高框架松弛", move: "平视接住" },
        { text: "听着挺讲究，看来平时没少挖宝藏馆子", angle: "高框架松弛", move: "不比较不酸" },
        { text: "周末我知道家小馆子挺绝，带你去试一次", angle: "顺势推进", move: "温和主导" },
      ],
      direct: [
        { text: "周六晚七点老街那家小酒馆，这次听我的", angle: "顺势推进", move: "定死时间地点" },
        { text: "别光惦记了，明晚八点出来吃点好的", angle: "顺势推进", move: "干脆邀约" },
        { text: "地方我来挑，周日下午你人到就行", angle: "高框架松弛", move: "零请示牵引" },
      ],
    },
    foot: "活人 Mikey 写手 + 女生视角 9 选 3：先排掉「我请你去吃」这类送分句，再挑最有灵气的反抛",
  },
  {
    id: "test",
    tab: "海王废测",
    sceneTitle: "废测与海王质疑",
    sceneHint: "被问“是不是对每个女生都这么会聊”，一解释自证就输了",
    contact: "周沫",
    stageBadge: "拉扯期",
    time: "20:08",
    her: "你是不是对每个女生都这么会聊呀",
    insight: "典型废测估值：辩白「我没有我只对你这样」立刻掉进低位圈套，用轻松反咬或隐性筛选直接破局。",
    tags: [
      { label: "回 · 绝不自证", tone: "good" },
      { label: "潜台词 · 废测估值", tone: "her" },
      { label: "反向筛选" },
    ],
    tones: {
      default: [
        { text: "对别人我一般走神，对你还没顾上走", angle: "推拉调侃", move: "轻反差拉扯" },
        { text: "不是每个，聊得来的才费这劲", angle: "高框架松弛", move: "平视立标" },
        { text: "线上光听嘴说不准，周六出来喝杯咖啡现场验", angle: "顺势推进", move: "质疑转定局" },
      ],
      aggressive: [
        { text: "对别人我一般走神，对你还没顾上走", angle: "锋芒反咬", move: "强势拉扯" },
        { text: "这么问，是怕自己只排在候补名单里？", angle: "暧昧升温", move: "直戳心事" },
        { text: "别隔着屏幕猜了，周六晚七点出来验货", angle: "果断定局", move: "主导落地" },
      ],
      playful: [
        { text: "每天背八百句题库，今天刚轮到你", angle: "推拉调侃", move: "夸张自嘲" },
        { text: "这话我怎么听出一点查岗的味道", angle: "推拉调侃", move: "轻咬一口" },
        { text: "光会聊又不能当饭吃，还得看谁请奶茶", angle: "高框架松弛", move: "跳出考题" },
      ],
      steady: [
        { text: "遇上合拍的才多说两句，平时懒得搭腔", angle: "高框架松弛", move: "隐性筛选" },
        { text: "聊得来就多聊，聊不来一句都嫌累", angle: "高框架松弛", move: "不辩白清白" },
        { text: "屏幕里猜再多也虚，哪天见面最直接", angle: "顺势推进", move: "轻埋线下" },
      ],
      direct: [
        { text: "周六七点出来喝一杯，看谁更会聊", angle: "顺势推进", move: "直接定局" },
        { text: "别隔空猜了，周五还是周六碰一面", angle: "顺势推进", move: "二选一推进" },
        { text: "周日下午三点老地方见，当面给你看真本事", angle: "高框架松弛", move: "干脆收口" },
      ],
    },
    foot: "高难局双模型异构并发：不入她的考题，顺手拿回筛选权与主导权",
  },
  {
    id: "care",
    tab: "真难受安慰",
    sceneTitle: "她真焦虑或受挫了",
    sceneHint: "彻底告别「多喝温水 / 先别想太多」客服说教，给活人的踏实温度",
    contact: "念念",
    stageBadge: "信任窗口",
    time: "23:18",
    her: "我一胖就焦虑，一焦虑就想吐",
    insight: "她在卸下防备吐露真实委屈，绝不能讲道理或演心理咨询师；先站她这边稳稳接住，再给零压力陪伴。",
    tags: [
      { label: "温暖接住 · 零说教", tone: "good" },
      { label: "潜台词 · 脆弱求靠", tone: "her" },
      { label: "活人共情" },
    ],
    tones: {
      default: [
        { text: "本来就难受了还怪自己胖，别对自己这么狠啊", angle: "温暖共情", move: "接住委屈" },
        { text: "我在呢，不用硬撑着装没事", angle: "稳稳陪伴", move: "情绪依靠" },
        { text: "想吐就先歇着，不想打字发语音吐槽我听着", angle: "轻柔松绑", move: "卸下压力" },
      ],
      aggressive: [
        { text: "本来就难受了还怪自己胖，别对自己这么狠啊", angle: "温暖共情", move: "不调侃不越界" },
        { text: "我在呢，今晚别跟自己较劲，想骂两句就骂", angle: "稳稳陪伴", move: "稳住依靠感" },
        { text: "这会儿先缓着，哪天好点了带你去散散心", angle: "轻柔松绑", move: "温和留白" },
      ],
      playful: [
        { text: "本来就难受了还怪自己胖，别对自己这么狠啊", angle: "温暖共情", move: "柔声安抚" },
        { text: "这会儿先把体重秤拉黑，今晚只许躺平", angle: "轻柔松绑", move: "轻巧卸压" },
        { text: "我在手机边上，想吐槽随时发过来", angle: "稳稳陪伴", move: "踏实在线" },
      ],
      steady: [
        { text: "焦虑到犯恶心这感觉太熬人了，先别硬撑", angle: "温暖共情", move: "直面难受" },
        { text: "我在呢，不用急着消化，难受就难受会儿", angle: "稳稳陪伴", move: "低能量陪伴" },
        { text: "今晚什么都不用想，怎么舒服怎么窝着", angle: "轻柔松绑", move: "零建议零施压" },
      ],
      direct: [
        { text: "不想打字就发语音，我现在闲着听你说", angle: "稳稳陪伴", move: "顺手接住" },
        { text: "今晚先好好歇着，周末等你缓过来再聚", angle: "轻柔松绑", move: "体贴留余地" },
        { text: "我在呢，随时找我都行", angle: "温暖共情", move: "极简踏实" },
      ],
    },
    foot: "场景感知轨道切换：识别到真实低落/脆弱时自动关闭推拉套路，切入纯温暖共情三轨",
  },
  {
    id: "soft",
    tab: "软推脱",
    sceneTitle: "想约见面被软推",
    sceneHint: "不卖惨、不追问「那哪天有空」，松弛给台阶并保住主动权",
    contact: "苏晴",
    stageBadge: "软推校准",
    time: "18:40",
    her: "这两天有点感冒，今晚那顿算了吧",
    insight: "先照字面给台阶、别死缠烂打，用一句轻松有画面感的话把下次砂锅留在手里，显从容不显卑微。",
    tags: [
      { label: "给台阶 · 别追问", tone: "warn" },
      { label: "潜台词 · 暂缓邀约", tone: "her" },
      { label: "松弛保框" },
    ],
    tones: {
      default: [
        { text: "行，砂锅先记着，等你鼻子通气了再去祸害它", angle: "推拉调侃", move: "轻逗给台阶" },
        { text: "好，那今晚消停歇着，砂锅跑不了", angle: "高框架松弛", move: "干脆应下" },
        { text: "那先养两天，好了我带你补顿热的", angle: "顺势推进", move: "留低压钩子" },
      ],
      aggressive: [
        { text: "感冒了还这么理直气壮放我鸽子，回头得双倍补", angle: "锋芒反咬", move: "轻挑逗保框" },
        { text: "行，今晚先放你一马，砂锅算你欠我的", angle: "暧昧升温", move: "制造小债" },
        { text: "养好直接约周日，地方还是我定", angle: "果断定局", move: "锁住主动权" },
      ],
      playful: [
        { text: "行，砂锅先记着，等你鼻子通气了再去祸害它", angle: "推拉调侃", move: "画面感调侃" },
        { text: "行吧，今晚先放你一马，回头连本带利吃回来", angle: "推拉调侃", move: "轻松记账" },
        { text: "正好，省得我今晚跟你抢最后一块肉", angle: "高框架松弛", move: "松弛解压" },
      ],
      steady: [
        { text: "行，今晚早点窝着歇，好了再说", angle: "高框架松弛", move: "零需求退回" },
        { text: "没事，砂锅跑不了，先把感冒养利索", angle: "高框架松弛", move: "体面应下" },
        { text: "这两天好好歇，缓过来了喊我", angle: "顺势推进", move: "轻留后手" },
      ],
      direct: [
        { text: "那改周六晚七点，喝碗热汤半小时放你回", angle: "顺势推进", move: "低压短约" },
        { text: "今晚先歇着，周日下午好利索了碰一面", angle: "顺势推进", move: "明确改期" },
        { text: "好，先养两天，这周末我再敲你", angle: "高框架松弛", move: "主动收口" },
      ],
    },
    foot: "45 张条件决策树自动分流：区分真身体不适与低投资冷推，绝不卖惨赌气",
  },
  {
    id: "date",
    tab: "约会定局",
    sceneTitle: "她主动释放空闲窗口",
    sceneHint: "窗口已开就干脆拍板，绝不反问「行吗 / 方便吗 / 你定」",
    contact: "晚风",
    stageBadge: "升温窗口",
    time: "15:22",
    her: "周日下午我有空，上次那家咖啡店可以去",
    insight: "她已经主动递出时间和地点，这时最忌犹豫请示；用简短笃定的陈述句顺势锁死细节，直接把关系推到线下。",
    tags: [
      { label: "窗口开放 · 果断定局", tone: "good" },
      { label: "潜台词 · 主动邀约", tone: "her" },
      { label: "陈述句牵引" },
    ],
    tones: {
      default: [
        { text: "上次那家啊，看来你是惦记那杯了", angle: "推拉调侃", move: "轻点默契" },
        { text: "那就周日下午三点，我先去占靠窗那桌", angle: "高框架松弛", move: "利落拍板" },
        { text: "周日下午三点门口见，喝完顺路逛逛旁边老街", angle: "顺势推进", move: "补全动线" },
      ],
      aggressive: [
        { text: "终于舍得抽空见我，周日下午归我安排了", angle: "锋芒反咬", move: "自信主导" },
        { text: "那就周日下午三点，靠窗那桌我替咱俩留着", angle: "暧昧升温", move: "带入“咱俩”" },
        { text: "三点门口见，迟到的人请下一顿", angle: "果断定局", move: "加小赌约" },
      ],
      playful: [
        { text: "上次那家啊，看来你是惦记那杯了", angle: "推拉调侃", move: "轻松打趣" },
        { text: "行，周日下午三点，谁迟到谁买单", angle: "推拉调侃", move: "轻互动钩子" },
        { text: "这么爽快，我差点以为要预约排号", angle: "高框架松弛", move: "幽默接球" },
      ],
      steady: [
        { text: "那就周日下午三点，老地方门口见", angle: "高框架松弛", move: "干脆不废话" },
        { text: "好，周日下午正好我也空着，三点见", angle: "高框架松弛", move: "稳重确认" },
        { text: "行，我提前十分钟过去占个安静位置", angle: "顺势推进", move: "细节靠谱" },
      ],
      direct: [
        { text: "周日下午三点咖啡店门口见，不准放鸽子", angle: "顺势推进", move: "直接定局" },
        { text: "三点准时碰头，喝完正好一起吃晚饭", angle: "顺势推进", move: "连贯转场" },
        { text: "定了，周日下午三点，我提前到", angle: "高框架松弛", move: "极简拍板" },
      ],
    },
    foot: "14 维全息研判识别约会窗口：自动切换陈述句主导模式，拒绝把决定权踢回给她",
  },
  {
    id: "stop",
    tab: "硬边界止损",
    sceneTitle: "她明确拒联或设边界",
    sceneHint: "触及硬边界红线时立刻停手，12 字内体面退场绝不纠缠",
    contact: "知夏",
    stageBadge: "边界拦截",
    time: "22:18",
    her: "以后别再联系我了，删了吧",
    insight: "触发硬边界红线：立刻停止任何调侃、解释与挽留，只留极短体面收尾，守住最后的分寸。",
    tags: [
      { label: "边界拦截 · 体面收住", tone: "warn" },
      { label: "潜台词 · 明确拒联", tone: "her" },
      { label: "立刻止损" },
    ],
    tones: {
      default: [
        { text: "知道了，不打扰", angle: "体面收住", move: "尊重边界" },
        { text: "行，听你的", angle: "干脆退场", move: "留体面" },
        { text: "好，删吧，保重", angle: "礼貌止损", move: "不纠缠" },
      ],
      aggressive: [
        { text: "知道了，不打扰", angle: "体面收住", move: "硬边界不强推" },
        { text: "行，听你的", angle: "干脆退场", move: "不解释不留钩" },
      ],
      playful: [
        { text: "知道了，不打扰", angle: "体面收住", move: "严禁油滑调侃" },
        { text: "好，尊重你", angle: "礼貌止损", move: "干净止损" },
      ],
      steady: [
        { text: "知道了，不打扰", angle: "体面收住", move: "极简收尾" },
        { text: "行，听你的", angle: "干脆退场", move: "不纠缠" },
      ],
      direct: [
        { text: "知道了，不打扰", angle: "体面收住", move: "不约以后" },
        { text: "好，删吧，保重", angle: "礼貌止损", move: "干净收场" },
      ],
    },
    foot: "硬边界一票否决：哪怕开着「强势进攻」，遇明确拒联也会立刻切换 12 字内体面止损",
  },
];

const RED_FLAGS = [
  "连问",
  "小作文",
  "空邀约",
  "查户口",
  "讨好",
  "过誉",
  "急着升级",
  "拖太久",
  "她说停还推",
  "情绪破防",
  "试探乞求",
  "过早物质补偿",
];

const FAQ = [
  {
    q: "和直接问通用大模型有什么不一样？",
    a: "通用模型往往顺着你的话说，一味礼貌妥协，写出来全是「多喝温水」「先当朋友」的 AI 客服腔。半句 4.4 先做 14 维全息研判（结合最多 120 句上下文、投资比、未闭合伏笔与 45 张决策树），再从四层语义向量库命中原则、做法、真人对答与多轮战役棋谱；高难局还会并发双模型出牌并经「女生视角 9 选 3」语义裁判把关，只留最像活人随手发的 3 句。",
  },
  {
    q: "要注册吗？聊天记录和档案存在哪？",
    a: "宣传页免登录即可试一句；进入工作台登录后每天有免费额度，也支持跨设备同步账号。她的关系档案、动态人物卡、聊天记录与时间线全部存在你本机浏览器（或桌面端本地硬盘），绝不公开、绝不留存服务器；远程生成时只把当前必要上下文发给推理引擎。",
  },
  {
    q: "聊天截图、表情包和朋友圈也能直接看懂吗？",
    a: "支持。拖进聊天截图可一次解析最多 50 句（自动分辨左右气泡、引用、表情包情绪与撤回语境），直接接进当前对话；切换到「朋友圈破冰」传入她的动态截图，还能直接拆解潜台词、给不舔的神评与自然私聊开场。",
  },
  {
    q: "关系体检报告和 AI 对手沙盘陪练怎么用？",
    a: "点开检查器「时间线」可一键扫描你们的历史记录生成整段关系体检报告（S–D 评级、她最吃的话术风格、最掉分 3 处复盘改写与 3 步破局路线）；点开「训练场」可直接和 6 大高难人设（职场御姐、废测女王、吃醋反话等）打 6 轮实战沙盘，每轮实时打分点评，且这些进阶分析均不扣日常写话术额度。",
  },
  {
    q: "免费额度怎么算？桌面端有什么特别之处？",
    a: "每次首轮生成算一次；只看判断、同一轮切换「默认 / 强势进攻 / 更坏 / 更稳 / 直接约」五档、以及人物蒸馏、体检报告与沙盘陪练都不额外扣额。Windows / macOS 桌面端额外支持 Ctrl/⌘+Shift+S 零注入贴边读微信（自动过滤群聊/公众号/服务号/企业号）与复制后自动切回微信。",
  },
];

function useLandingTheme(): ["light" | "dark", () => void] {
  const [resolved, setResolved] = useState<"light" | "dark">(() => {
    const theme = loadTheme();
    if (theme === "light" || theme === "dark") return theme;
    return typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches
      ? "dark"
      : "light";
  });

  useEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = (nextResolved: "light" | "dark") => {
      root.setAttribute("data-theme", nextResolved);
      root.style.colorScheme = nextResolved;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute("content", nextResolved === "dark" ? "#000000" : "#f5f5f7");
      setResolved(nextResolved);
    };
    const theme = loadTheme();
    apply(theme === "system" ? (mq.matches ? "dark" : "light") : theme);

    const onSystemChange = () => {
      if (loadTheme() === "system") {
        apply(mq.matches ? "dark" : "light");
      }
    };
    mq.addEventListener?.("change", onSystemChange);
    return () => mq.removeEventListener?.("change", onSystemChange);
  }, []);

  const toggle = () => {
    const next = resolved === "dark" ? "light" : "dark";
    saveTheme(next);
    document.documentElement.setAttribute("data-theme", next);
    document.documentElement.style.colorScheme = next;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", next === "dark" ? "#000000" : "#f5f5f7");
    setResolved(next);
  };

  return [resolved, toggle];
}

/** 滚入视口时的数字递增动画（4,450 / 2,219 / 331） */
function CountUp({ to, duration = 1100 }: { to: number; duration?: number }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const inView = useInView(ref, { once: true, amount: 0.4 });
  const [val, setVal] = useState(0);

  useEffect(() => {
    if (!inView) return;
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setVal(Math.round(to * eased));
      if (p < 1) raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [inView, to, duration]);

  return <span ref={ref}>{(inView ? val : to).toLocaleString("en-US")}</span>;
}

function FeatureCard({
  className,
  children,
  delay = 0,
}: {
  className: string;
  children: ReactNode;
  delay?: number;
}) {
  const reduceMotion = useReducedMotion();
  return (
    <motion.article
      className={className}
      initial={reduceMotion ? false : { opacity: 0, y: 8 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.18 }}
      transition={{ ...UI_ENTER, delay }}
    >
      {children}
    </motion.article>
  );
}

const FORMULA_STEPS = ["01 14维全息判局", "02 四库语义命中", "03 异构双模型出牌", "04 女生视角9选3"];
const UI_ENTER = { duration: 0.2, ease: [0.22, 1, 0.36, 1] as const };

export function Landing({ onEnter }: LandingProps) {
  const reduceMotion = useReducedMotion();
  const [resolvedTheme, toggleTheme] = useLandingTheme();
  const [sceneIdx, setSceneIdx] = useState(0);
  const [toneKey, setToneKey] = useState<DemoToneKey>("default");
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [overDark, setOverDark] = useState(false);
  const [clientOs] = useState<"win" | "mac" | "other">(() => detectDesktopOs());
  const [tryInput, setTryInput] = useState("");
  const [tryBusy, setTryBusy] = useState(false);
  const [tryErr, setTryErr] = useState("");
  const [tryRes, setTryRes] = useState<LiveTryResult | null>(null);
  const [tryCopied, setTryCopied] = useState<number | null>(null);

  const runLiveTry = async (rawText?: string) => {
    const q = (rawText ?? tryInput).trim();
    if (q.length < 2 || tryBusy) return;
    if (rawText !== undefined) setTryInput(q);
    setTryBusy(true);
    setTryErr("");
    setTryCopied(null);
    try {
      const base = (apiBase() || "").replace(/\/+$/, "");
      const res = await fetch(`${base}/api/demo-turn`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-device": deviceId(),
        },
        body: JSON.stringify({ text: q.slice(0, 120) }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        verdict?: string;
        insight?: { subtext?: string } | null;
        scripts?: string[];
        meta?: { angle?: string; move?: string }[];
        error?: string;
        left?: number;
      };
      if (!res.ok || !data.scripts?.length) {
        setTryErr(data.error || "暂时没连上体验通道，可以直接进入工作台使用");
        return;
      }
      setTryRes({
        her: q,
        verdict: String(data.verdict || ""),
        subtext: String(data.insight?.subtext || ""),
        scripts: data.scripts.slice(0, 3),
        meta: Array.isArray(data.meta) ? data.meta : [],
        left: typeof data.left === "number" ? data.left : null,
      });
    } catch {
      setTryErr("网络波动，请稍后再试或直接进入工作台");
    } finally {
      setTryBusy(false);
    }
  };

  const headerRef = useRef<HTMLElement | null>(null);
  const coachRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const stageSeen = useInView(stageRef, { once: true, amount: 0.15 });
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // 检测滚动位置：浅色模式下当深色 #coach 段滑到 48px 粘性顶栏下方时，
  // 顶栏平滑切为深色磨砂，消除白色半透明压暗底产生的脏灰带。
  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const el = coachRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const headerBottom = headerRef.current?.getBoundingClientRect().bottom ?? 48;
      setOverDark(r.top <= headerBottom && r.bottom > headerBottom);
    };
    const onScroll = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll, { passive: true });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);

  const activeScene = DEMO_SCENES[sceneIdx] ?? DEMO_SCENES[0];
  const activeScripts = activeScene.tones[toneKey] ?? activeScene.tones.default;

  const handleCopyDemo = async (text: string, idx: number) => {
    if (!await copyText(text)) return;
    setCopiedIdx(idx);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedIdx(null);
    }, 1500);
  };

  const selectScene = (idx: number, scrollToStage = false) => {
    setSceneIdx(idx);
    setToneKey("default");
    setCopiedIdx(null);
    if (scrollToStage) {
      const el = document.getElementById("stage");
      el?.scrollIntoView({ behavior: reduceMotion ? "instant" : "smooth", block: "start" });
    }
  };

  const enter = (carryText?: string) => {
    try {
      localStorage.setItem("mrw_entered_v1", "1");
      if (carryText && carryText.trim()) {
        sessionStorage.setItem("mrw_landing_try", carryText.trim());
      }
    } catch {
      /* 隐私模式下写不了，不影响进入 */
    }
    onEnter();
  };

  // 页内锚点只滚动，不写 hash：hash 已经被 `#/app`、`#/welcome` 占用了。
  const jump = (id: string) => (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const el = document.getElementById(id);
    if (!el) return;
    e.preventDefault();
    const heading = el.querySelector<HTMLElement>("h1, h2") ?? el;
    heading.tabIndex = -1;
    heading.focus({ preventScroll: true });
    const behavior = reduceMotion ? "instant" : "smooth";
    if (id === "top") {
      window.scrollTo({ top: 0, behavior });
    } else {
      el.scrollIntoView({ behavior, block: "start" });
    }
  };

  return (
    <div className="lp">
      <header ref={headerRef} className={"lp-head" + (overDark ? " over-dark" : "")}>
        <div className="lp-wrap lp-head-in">
          <a className="lp-brand" href="#top" onClick={jump("top")} aria-label="半句">
            <span className="lp-mark" aria-hidden="true">半</span>
            <span className="lp-brand-name">半句</span>
          </a>
          <nav className="lp-nav" aria-label="页面导航">
            <a href="#what" onClick={jump("what")}>能做什么</a>
            <a href="#coach" onClick={jump("coach")}>问教练</a>
            <a href="#scenes" onClick={jump("scenes")}>场景演示</a>
            <a className="lp-nav-download" href="#desktop" onClick={jump("desktop")}>桌面端</a>
            <a href="#principles" onClick={jump("principles")}>原则</a>
            <a href="#faq" onClick={jump("faq")}>常见问题</a>
          </nav>
          <div className="lp-head-actions">
            <button
              className="lp-theme-btn"
              type="button"
              onClick={toggleTheme}
              aria-label={resolvedTheme === "dark" ? "切换到浅色外观" : "切换到深色外观"}
              title={resolvedTheme === "dark" ? "切换到浅色外观" : "切换到深色外观"}
            >
              {resolvedTheme === "dark" ? (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.95" strokeLinecap="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.42-1.42M17.66 6.34l1.41-1.41" />
                </svg>
              ) : (
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M20 15.2A8.5 8.5 0 0 1 8.8 4 8.5 8.5 0 1 0 20 15.2Z" />
                </svg>
              )}
            </button>
            <button className="lp-cta lp-cta-sm" type="button" onClick={() => enter()}>
              进入工作台
            </button>
          </div>
        </div>
      </header>

      <main id="top">
        <section className="lp-hero" aria-labelledby="landing-title">
          <div className="lp-wrap">
            <motion.div
              className="lp-hero-center"
              initial={reduceMotion ? false : { opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              transition={UI_ENTER}
            >
              <p className="lp-eyebrow">半句 4.4 · 微信聊天与关系工作台</p>
              <h1 className="lp-h1" id="landing-title">
                <span className="lp-h1-her">她说半句，</span>
                <br />
                <span className="lp-h1-you">
                  <span className="lp-type-text">你接下半句</span>
                  <span className="lp-caret" aria-hidden="true" />
                </span>
              </h1>
              <p className="lp-lead">贴一句原话、整段聊天、或聊天与朋友圈截图。14 维全息秒判局势，再给三种活人回法。</p>
              <div className="lp-actions">
                <button className="lp-cta" type="button" onClick={() => enter()}>进入工作台</button>
                <a className="lp-ghost" href="#try" onClick={jump("try")}>
                  免登录试一句 <span aria-hidden="true">›</span>
                </a>
              </div>
            </motion.div>

            <div
              className="lp-stage"
              id="stage"
              ref={stageRef}
              role="region"
              aria-label="工作台交互演示"
            >
              <div className="lp-stage-bar">
                <div className="lp-dots" aria-hidden="true">
                  <span className="r" />
                  <span className="y" />
                  <span className="g" />
                </div>

                <div className="lp-stage-title">
                  <span>{activeScene.contact}</span>
                  <em>{activeScene.stageBadge} · {activeScene.tab}</em>
                </div>

                <div className="lp-mobile-tabs" role="group" aria-label="切换演示场景">
                  {DEMO_SCENES.map((sc, i) => (
                    <button
                      key={sc.id}
                      type="button"
                      aria-pressed={i === sceneIdx}
                      className={"lp-demo-tab" + (i === sceneIdx ? " on" : "")}
                      onClick={() => selectScene(i)}
                    >
                      {sc.tab}
                    </button>
                  ))}
                </div>

                <span className="lp-stage-pill">示例会话</span>
              </div>

              <div className="lp-stage-body">
                <aside className="lp-stage-side" aria-label="示例会话列表">
                  <div className="lp-side-cap">六组实战场景</div>
                  {DEMO_SCENES.map((sc, i) => (
                    <button
                      key={sc.id}
                      type="button"
                      aria-pressed={i === sceneIdx}
                      className={"lp-side-row" + (i === sceneIdx ? " on" : "")}
                      onClick={() => selectScene(i)}
                    >
                      <span className="lp-side-avatar" aria-hidden="true">
                        {sc.contact.slice(0, 1)}
                      </span>
                      <span className="lp-side-meta">
                        <strong>{sc.contact} · {sc.tab}</strong>
                        <span>{sc.stageBadge}</span>
                      </span>
                    </button>
                  ))}
                  <div className="lp-side-note">档案仅存本地浏览器</div>
                </aside>

                <div className="lp-stage-main">
                    <div>
                      <div className="lp-demo-head">
                        <span className="lp-demo-title">她 · {activeScene.contact}</span>
                        <span className="lp-demo-time">{activeScene.time}</span>
                      </div>
                      <p className="lp-bubble">{activeScene.her}</p>

                      <div className="lp-verdict">
                        {activeScene.tags.map((t) => (
                          <span key={t.label} className={"lp-tag" + (t.tone ? ` ${t.tone}` : "")}>
                            {t.label}
                          </span>
                        ))}
                      </div>

                      <p className="lp-stage-insight">
                        <span>潜台词</span>
                        {activeScene.insight}
                      </p>

                      <div className="lp-formula-bar" aria-label="Mikey 四步推演链路">
                        {FORMULA_STEPS.map((st) => (
                          <span
                            key={st}
                            className="lp-formula-node"
                          >
                            {st}
                          </span>
                        ))}
                      </div>

                      <ul className="lp-scripts" data-entered={stageSeen ? "" : undefined}>
                        {activeScripts.map((item, i) => (
                          <li key={`${activeScene.id}-${toneKey}-${i}`} className={i === 0 ? "is-main" : undefined}>
                            <span className="lp-idx">{i + 1}</span>
                            <div className="lp-script-body">
                              <span className="lp-script-meta">{item.angle} · {item.move}</span>
                              <span className="lp-script-txt">{item.text}</span>
                            </div>
                            <button
                              type="button"
                              className={"lp-demo-copy" + (copiedIdx === i ? " copied" : "")}
                              onClick={() => void handleCopyDemo(item.text, i)}
                            >
                              {copiedIdx === i ? "已复制" : "复制"}
                            </button>
                          </li>
                        ))}
                      </ul>
                      <div className="lp-demo-tones" role="group" aria-label="切换话术调档">
                        {DEMO_TONES.map((t) => (
                          <button
                            key={t.key}
                            type="button"
                            aria-pressed={toneKey === t.key}
                            className={"lp-demo-tone" + (toneKey === t.key ? " on" : "")}
                            onClick={() => {
                              setToneKey(t.key);
                              setCopiedIdx(null);
                            }}
                          >
                            {t.label}
                          </button>
                        ))}
                        <span className="lp-demo-tone-note">同轮零扣额</span>
                      </div>
                      <p className="lp-demo-foot">{activeScene.foot}</p>
                    </div>
                </div>
              </div>
            </div>

          </div>
        </section>

        <section className="lp-sec lp-try-section" id="try" aria-labelledby="try-title">
          <div className="lp-wrap">
            <h2 className="lp-h2" id="try-title">拿一句真话试试。</h2>
            <label className="lp-sub" htmlFor="lp-try-input">贴一句聊天原话，免登录可试两次。</label>
            <div className="lp-live-try" aria-label="免登录实时试一条" aria-busy={tryBusy}>
              <form
                className="lp-live-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runLiveTry();
                }}
              >
                <input
                  id="lp-try-input"
                  type="text"
                  maxLength={120}
                  value={tryInput}
                  onChange={(e) => setTryInput(e.target.value)}
                  placeholder="她发了什么？"
                />
                <button type="submit" className="lp-live-submit" disabled={tryBusy || tryInput.trim().length < 2}>
                  {tryBusy ? "生成中…" : "替我回一句"}
                </button>
              </form>
              <div className="lp-live-presets" role="group" aria-label="常见辣手场景一键试">
                {LIVE_TRY_PRESETS.map((p) => (
                  <button
                    key={p}
                    type="button"
                    className="lp-live-chip"
                    disabled={tryBusy}
                    onClick={() => void runLiveTry(p)}
                  >
                    {p}
                  </button>
                ))}
              </div>
              {tryErr ? (
                <div className="lp-live-err" role="alert">
                  <span>{tryErr}</span>
                  <button type="button" className="lp-live-enter-link" onClick={() => enter(tryInput)}>
                    进入工作台 ›
                  </button>
                </div>
              ) : null}
              {tryRes ? (
                <div className="lp-live-out">
                  <div className="lp-live-out-head">
                    <span>她：{tryRes.her}</span>
                    {tryRes.verdict ? <em>{tryRes.verdict}</em> : null}
                  </div>
                  {tryRes.subtext ? <p className="lp-live-sub">{tryRes.subtext}</p> : null}
                  <ul className="lp-live-list">
                    {tryRes.scripts.map((s, idx) => {
                      const m = tryRes.meta[idx];
                      const tag = m?.angle ? `${m.angle}${m.move ? ` · ${m.move}` : ""}` : `方案 ${idx + 1}`;
                      return (
                        <li key={`${idx}-${s}`} className={"lp-live-item" + (idx === 0 ? " main" : "")}>
                          <div className="lp-live-item-body">
                            <span className="lp-live-tag">{tag}</span>
                            <span className="lp-live-txt">{s}</span>
                          </div>
                          <button
                            type="button"
                            className={"lp-demo-copy" + (tryCopied === idx ? " copied" : "")}
                            onClick={() => {
                              void copyText(s);
                              setTryCopied(idx);
                              window.setTimeout(() => setTryCopied(null), 1400);
                            }}
                          >
                            {tryCopied === idx ? "已复制" : "复制"}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="lp-live-foot">
                    <span>
                      {tryRes.left !== null ? `今日免登录还剩 ${tryRes.left} 次` : "真实引擎实时生成"}
                    </span>
                    <button type="button" className="lp-live-enter-link" onClick={() => enter(tryRes.her)}>
                      带这句进工作台继续聊 ›
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </section>

        {/* ---------- 2. 4 卡精简 Bento 能力网格（去重 + 去掉多余嵌套灰框） ---------- */}
        <section className="lp-sec lp-sec-alt" id="what">
          <div className="lp-wrap">
            <h2 className="lp-h2">从看懂，到开口。</h2>
            <p className="lp-sub">
              话要怎么回，取决于你们聊到了哪一步。
            </p>

            <div className="lp-bento">
              <FeatureCard className="lp-bento-card span-7" delay={0.0}>
                <div className="lp-bento-inline vis-verdict" aria-hidden="true">
                  <span className="vis-pill good">150ms 秒出初判</span>
                  <span className="vis-pill her">120 句长程雷达</span>
                  <span className="vis-pill">伏笔与拐点追踪</span>
                  <span className="vis-pill">14 维全息 ✓</span>
                </div>
                <h3>14 维全息研判，先秒懂再开口</h3>
                <p>
                  两段式流式出卡，毫秒级给出回不回、潜台词、情绪温度、投资比与前文未闭合伏笔；先看懂整段走势，再决定怎么接。
                </p>
              </FeatureCard>

              <FeatureCard className="lp-bento-card span-5" delay={0.07}>
                <div className="lp-bento-inline vis-dirs" aria-hidden="true">
                  <div className="vis-dir on">
                    <span>01</span>
                    <b>推拉调侃</b>
                  </div>
                  <div className="vis-dir">
                    <span>02</span>
                    <b>高框架松弛</b>
                  </div>
                  <div className="vis-dir">
                    <span>03</span>
                    <b>顺势推进</b>
                  </div>
                </div>
                <h3>活人 Mikey 写手，五档随切</h3>
                <p>
                  高难局自动并发异构双模型，再经女生视角 9 选 3 语义挑句；彻底告别对联与客服腔，支持「强势进攻」等五档同轮零扣额切换。
                </p>
              </FeatureCard>

              <FeatureCard className="lp-bento-card span-5" delay={0.14}>
                <div className="lp-bento-inline vis-chat-pair" aria-hidden="true">
                  <span className="vis-her-mini">聊天截图 · 最多 50 句 + 表情包解码</span>
                  <span className="vis-you-mini">朋友圈破冰 · 潜台词 + 神评 + 开场 ›</span>
                </div>
                <h3>聊天截图 & 朋友圈视觉识图</h3>
                <p>
                  拖进微信/抖音聊天截图或她的朋友圈，自动识别左右气泡、表情包情绪与撤回语境，直接出不舔的神评与自然私聊开场。
                </p>
              </FeatureCard>

              <FeatureCard className="lp-bento-card span-7" delay={0.2}>
                <div className="lp-bento-inline vis-mem" aria-hidden="true">
                  <span className="vis-chip her">动态人物卡</span>
                  <span className="vis-chip">MBTI · 软肋</span>
                  <span className="vis-chip warn">未兑现约定</span>
                  <span className="vis-chip muted">关系时间线 · 仅存本机</span>
                </div>
                <h3>越聊越懂她的动态人物卡 & 时间线</h3>
                <p>
                  对话自动回写偏好与雷区，定期增量蒸馏作息、软肋、约定与避坑教训，并自动绘出关系时间线与热度曲线，全程零云端留存。
                </p>
              </FeatureCard>
            </div>
          </div>
        </section>

        {/* ---------- 3. Apple Pro 深色对比段：局势教练 + 四层向量库 + 体检与沙盘 ---------- */}
        <section className="lp-pro" id="coach" ref={coachRef}>
          <div className="lp-wrap">
            <p className="lp-kicker lp-pro-kicker">问教练 · 体检 · 沙盘陪练</p>
            <h2 className="lp-h2 lp-pro-h2">这一句之后，还能看清整盘局。</h2>
            <p className="lp-sub lp-pro-sub">
              同一个会话里随时追问教练、拉出整段关系体检报告，或者直接进 6 轮 AI 高难对手沙盘提前演练。
            </p>

            <div className="lp-pro-stats" aria-label="云端四层语义向量库规模">
              <div className="lp-pro-stat">
                <strong><CountUp to={6073} /></strong>
                <span>行为与边界原则</span>
              </div>
              <div className="lp-pro-stat">
                <strong><CountUp to={2929} /></strong>
                <span>实战语境做法</span>
              </div>
              <div className="lp-pro-stat">
                <strong><CountUp to={2212} /></strong>
                <span>严选真人口语对答</span>
              </div>
              <div className="lp-pro-stat">
                <strong><CountUp to={103} /></strong>
                <span>完整多轮战役棋谱</span>
              </div>
            </div>

            <div className="lp-pro-grid">
              <FeatureCard className="lp-pro-card" delay={0.0}>
                <div className="lp-pro-vis">
                  <div className="pro-win-row">
                    <span className="pro-badge on">窗口开放 · 可以推进</span>
                    <span className="pro-ratio">投入比 42 : 58 · 45 决策树</span>
                  </div>
                  <div className="pro-bars" aria-hidden="true">
                    <i style={{ width: "42%" }} />
                    <b style={{ width: "58%" }} />
                  </div>
                </div>
                <h3>长程雷达、投资比与 45 张决策树</h3>
                <p>
                  覆盖 120 句上下文、双边字数投资比与 45 张条件决策树，实时捕捉冷淡拐点、未闭合伏笔与下一步出击窗口。
                </p>
              </FeatureCard>

              <FeatureCard className="lp-pro-card" delay={0.07}>
                <div className="lp-pro-vis">
                  <div className="pro-loop">
                    <span>聊我</span>
                    <em>→</em>
                    <span className="her">聊你</span>
                    <em>→</em>
                    <span className="on">聊我们</span>
                  </div>
                  <div className="pro-pace">节奏信号：自动追踪热度折线与阶段跃迁</div>
                </div>
                <h3>三段循环与自动关系时间线</h3>
                <p>
                  避免把聊天变成查户口或自言自语：直接标明这轮该收还是该给，并自动记录里程碑、热度走势与关系阶段，支持教练一键全局复盘。
                </p>
              </FeatureCard>

              <FeatureCard className="lp-pro-card" delay={0.14}>
                <div className="lp-pro-vis pro-flags">
                  {RED_FLAGS.map((flag) => <span key={flag}>{flag}</span>)}
                </div>
                <h3>整段关系体检报告 & 十二类红灯</h3>
                <p>
                  发出前拦截连问、小作文、讨好与空邀约；还能一键扫描全部记录生成 S–D 体检报告：她最吃的风格、最掉分 3 处复盘改写与 3 步破局路线。
                </p>
              </FeatureCard>

              <FeatureCard className="lp-pro-card" delay={0.2}>
                <div className="lp-pro-vis pro-specs">
                  <div>
                    <span>6 轮 AI 沙盘</span>
                    <b>职场御姐 · 废测女王 · 吃醋反话 · 抬价考验</b>
                  </div>
                  <div>
                    <span>实时复盘</span>
                    <b>每轮 0–100 打分 · 热度条 · 毒舌点评与示范</b>
                  </div>
                  <div>
                    <span>九周基础打卡</span>
                    <b>30 件日常小事 · 每天 10 分钟本机记录</b>
                  </div>
                </div>
                <h3>AI 高难对手沙盘陪练 & 九周打卡</h3>
                <p>
                  内置 6 大高难人设自由开练，在真发微信前先和 AI 对手打 6 轮实战摸清手感；所有体检与沙盘均不额外扣日常写话术额度。
                </p>
              </FeatureCard>
            </div>
          </div>
        </section>

        {/* ---------- 4. 可点击场景入口：直接切回演示台试这句 ---------- */}
        <section className="lp-sec lp-sec-alt" id="scenes">
          <div className="lp-wrap">
            <p className="lp-kicker">点进任意场景，直接看怎么接</p>
            <h2 className="lp-h2">难的不是聊天，是那几秒。</h2>
            <p className="lp-sub">点击下方任意一句她的原话，演示台会立刻切换到这一局。</p>
            <div className="lp-scenes">
              {DEMO_SCENES.map((sc, i) => (
                <button
                  type="button"
                  className={"lp-scene" + (i === sceneIdx ? " on" : "")}
                  key={sc.id}
                  onClick={() => selectScene(i, true)}
                >
                  <div className="lp-scene-top">
                    <h3>{sc.sceneTitle}</h3>
                    <span className="lp-scene-badge">{sc.stageBadge}</span>
                  </div>
                  <p className="lp-scene-quote">“{sc.her}”</p>
                  <p className="lp-scene-desc">{sc.sceneHint}</p>
                  <span className="lp-scene-go">
                    {i === sceneIdx ? "当前演示中 ↑" : "在演示台试这句 →"}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </section>

        {/* ---------- 5. 纯粹边界原则宣言 ---------- */}
        <section className="lp-sec" id="principles">
          <div className="lp-wrap lp-principles">
            <div>
              <p className="lp-kicker">我们刻意不做的事</p>
              <h2 className="lp-h2">边界比话术优先。</h2>
              <p className="lp-sub">
                所有规则与向量底座的第一优先级都不是“套路多漂亮”，而是看清分寸——该撤的时候体面退回，不把关系越聊越窄。
              </p>
            </div>
            <ul className="lp-rules">
              <li>
                <strong>不查户口。</strong>
                不连着问她多大、哪的人、做什么，把聊天变成面试。
              </li>
              <li>
                <strong>她真难受时先稳稳接住。</strong>
                焦虑、受挫或低落时给活人温度与踏实陪伴，不说教、不演客服暖男。
              </li>
              <li>
                <strong>不在她说停的时候继续。</strong>
                明确拒联或叫停时 12 字内体面收尾，不缠、不解释、不留钩子。
              </li>
              <li>
                <strong>贴合真实档案。</strong>
                优先呼应你填过的资料与她提过的细节，绝不自相矛盾，也不替你许下做不到的空头承诺。
              </li>
            </ul>
          </div>
        </section>

        {/* ---------- 6. 桌面客户端下载 ---------- */}
        <section className="lp-sec" id="desktop">
          <div className="lp-wrap">
            <p className="lp-kicker">半句桌面客户端</p>
            <h2 className="lp-h2">半句，就在微信旁边。</h2>
            <p className="lp-sub">
              本地独立窗口运行，聊天记录与向量记忆留在你的电脑硬盘里（0 云端占用）。
            </p>

            <div className="lp-dl-perks" aria-label="桌面端专属体验">
              <span>Ctrl + Shift + S 贴边读 PC 微信（自动过滤群聊/公众号/服务号/企业号）</span>
              <span>Ctrl/⌘ + Shift + V 剪贴板速回 · 复制后自动回微信</span>
              <span>本机 IndexedDB 向量记忆（0 云端占用）</span>
            </div>

            <div className="lp-dl-grid">
              <FeatureCard className={"lp-dl-card" + (clientOs === "win" ? " is-recommended" : "")} delay={0.0}>
                <div className="lp-dl-head">
                  <h3>Windows 版</h3>
                  {clientOs === "win" ? <span className="lp-dl-badge">推荐</span> : <span className="lp-dl-ver">Win 10 / 11 · x64</span>}
                </div>
                <p className="lp-dl-desc">零注入贴边跟随 PC 微信，内置 4 类非私聊过滤、本地 OCR 与全局快捷键。</p>
                <div className="lp-dl-actions">
                  <a className="lp-cta lp-dl-btn" href={WIN_NSIS_URL}>
                    下载 Windows 安装版
                  </a>
                  <div className="lp-dl-links">
                    <a href={WIN_PORTABLE_URL}>绿色便携版 (.exe)</a>
                    <span>·</span>
                    <a href={DESKTOP_RELEASE_BASE + WINDOWS_VERSION} target="_blank" rel="noopener">GitHub 备用</a>
                  </div>
                </div>
              </FeatureCard>

              <FeatureCard className={"lp-dl-card" + (clientOs === "mac" ? " is-recommended" : "")} delay={0.08}>
                <div className="lp-dl-head">
                  <h3>macOS 版</h3>
                  {clientOs === "mac" ? <span className="lp-dl-badge">推荐</span> : <span className="lp-dl-ver">Apple Silicon / Intel</span>}
                </div>
                <p className="lp-dl-desc">支持 M1–M4 与 Intel 双芯片，零注入贴边跟随 Mac 微信（⌘+Shift+S 读聊 + 4 类过滤）。</p>
                <div className="lp-dl-actions">
                  <a className="lp-cta lp-dl-btn" href={MAC_ARM64_URL}>
                    下载 Apple Silicon 版
                  </a>
                  <div className="lp-dl-links">
                    <a href={MAC_X64_URL}>Intel 芯片 (.dmg)</a>
                    <span>·</span>
                    <a href={DESKTOP_RELEASE_BASE + MAC_VERSION} target="_blank" rel="noopener">GitHub 备用</a>
                  </div>
                  <details className="lp-mac-tip">
                    <summary>首次打开提示“已损坏 / 无法验证开发者”怎么办？</summary>
                    <p>
                      独立开发暂未购苹果年费签名，拖进「应用程序」后在终端运行一次：
                      <code>xattr -cr /Applications/半句.app</code>
                      <button
                        type="button"
                        className="lp-mac-copy"
                        onClick={() => void copyText("xattr -cr /Applications/半句.app")}
                      >
                        复制命令
                      </button>
                    </p>
                  </details>
                </div>
              </FeatureCard>
            </div>

            <p className="lp-dl-mobile-note">iOS / Android App 敬请期待，手机浏览器访问当前网址即可直接使用。</p>
          </div>
        </section>

        {/* ---------- 7. 两栏全宽对齐 FAQ ---------- */}
        <section className="lp-sec lp-sec-alt" id="faq">
          <div className="lp-wrap lp-faq-layout">
            <div>
              <p className="lp-kicker">常见问题</p>
              <h2 className="lp-h2">你可能想问的。</h2>
              <p className="lp-sub">
                关于工作原理、隐私存放和免费额度，都在这里说明白。
              </p>
            </div>
            <div className="lp-faq">
              {FAQ.map((f) => (
                <details className="lp-q" key={f.q}>
                  <summary>{f.q}</summary>
                  <p>{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* ---------- 7. 结尾 CTA ---------- */}
        <section className="lp-sec lp-start">
          <div className="lp-wrap">
            <div className="lp-start-card">
              <p className="lp-kicker">现在就试一句</p>
              <h2 className="lp-h2">从一句聊天开始。</h2>
              <p className="lp-sub">打开半句，贴上你正在想怎么回的那句话。</p>
              <button
                className="lp-cta lp-cta-lg"
                type="button"
                onClick={() => enter()}
              >
                进入工作台 <span aria-hidden="true">›</span>
              </button>
              <p className="lp-micro">免费额度每日重置 · 五档调档 / 体检 / 沙盘均零扣额</p>
            </div>
          </div>
        </section>
      </main>

      <footer className="lp-foot">
        <div className="lp-wrap lp-foot-in">
          <span>半句 · 临场回复工作台</span>
          <span className="lp-foot-note">
            关系档案存在你自己的浏览器里 · 客服与反馈：
            <a href="mailto:support@banju.example.com" style={{ color: "inherit", textDecoration: "underline", marginLeft: 4 }}>
              support@banju.example.com
            </a>
          </span>
          <a className="lp-foot-top" href="#top" onClick={jump("top")}>返回顶部 ↑</a>
        </div>
      </footer>
    </div>
  );
}

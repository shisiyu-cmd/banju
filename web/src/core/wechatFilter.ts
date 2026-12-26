/**
 * 微信非一对一私聊过滤器（群聊 / 公众号 / 服务号 / 企业号 / 系统通知）。
 * 与 desktop/wechat-filter.cjs 保持完全一致的规则，在前端 OCR 识别后执行第二层兜底拦截。
 */

export type WeChatFilterCategory = "group" | "official" | "service" | "wecom";

export interface WeChatFilterResult {
  blocked: boolean;
  category?: WeChatFilterCategory;
  label?: string;
  reason?: string;
  title?: string;
}

const GROUP_TITLE_COUNT_RE = /[(（]\s*\d{1,4}\s*[)）]\s*$/;
const GROUP_TITLE_WORD_RE =
  /(?:折叠的群聊|群聊|交流群|通知群|内部群|工作群|项目群|业主群|相亲群|拼车群|校友群|粉丝群|答疑群|学习群|打卡群|接龙群|福利群|团购群|家族群|家庭群|班级群|班群|宿舍群|寝室群|吃瓜群|闲置群|租房群|求职群|内推群|互助群|拼单群|拼团群|游戏群|开黑群|车友群|讨论组|聊天室|一家人|相亲相爱)$/;
const GROUP_TITLE_BROAD_RE =
  /(?:工作|项目|班级|宿舍|寝室|业主|校友|拼车|相亲|团购|福利|答疑|学习|打卡|闲置|租房|内推|互助|家庭|家族|公司|部门|同事|通知|交流|内部|拼单|游戏|开黑|车友|吃瓜|二手|快递|外卖|户外|运动|羽毛球|篮球|足球|滑雪|露营|徒步|骑行|健身|摄影|读书|考研|考公|实习|兼职|代购|吃货|美食|宠物|家长|同学|老乡|同乡|粉丝|会员|官方|售后|交友|脱单|剧本杀|狼人杀).{0,4}群|^\d{2,4}[届级]?.{0,8}(?:班|群)$|^.{3,}群$/;
const GROUP_BODY_RE =
  /(@所有人|邀请.{1,20}加入了群聊|加入了群聊|修改群名为|移出了群聊|群公告|群接龙|发起了群收款|通过扫描.{1,16}二维码加入群聊|撤回了一条群消息|\[(?:有人@我|有全体消息|群公告)\])/;

const OFFICIAL_TITLE_RE =
  /^(?:订阅号消息|订阅号|公众号|服务号|服务通知|微信支付|微信收款助手|微信记账本|微信运动|微信团队|微信安全中心|微信游戏|微信读书|微信公开课|微信听书|微信小店|腾讯新闻|腾讯客服|腾讯会议|腾讯文档|腾讯视频|腾讯公益|QQ邮箱提醒|QQ安全中心|文件传输助手|语音记事本|朋友推荐消息|折叠置顶聊天|折叠的群聊|看一看|视频号|摇一摇|漂流瓶|群发助手|新的朋友|通讯录|搜索)$/;
const SERVICE_BRAND_TITLE_RE =
  /(?:官方旗舰店|旗舰店|官方商城|微商城|小商店|官方号|官方账号|公众号|服务号|订阅号|客服中心|官方客服|客户服务|在线客服|售后客服|官方助手|小助手|微助手|消息中心|通知中心|服务中心|政务服务|便民服务|网上营业厅|营业厅|微生活|微校园|微教务|教务处|学生处|图书馆|融媒体|日报|晚报|晨报|周刊|杂志|头条|资讯|快讯|新闻网|电视台|出版社|研究院|研究所|医院|门诊|体检中心|疾控中心|银行|信用卡|证券|基金|保险|速运|快递|物流|外卖|打车|出行|航空|机场|地铁|公交|铁路12306|12306|中国移动|中国联通|中国电信|供电|水务|燃气|微众银行|支付宝|菜鸟|顺丰|圆通|中通|申通|韵达|极兔|京东|淘宝|天猫|拼多多|盒马|山姆|美团|饿了么|滴滴|高德|携程|飞猪|瑞幸|星巴克|麦当劳|肯德基|海底捞|国家政务|税务|社保|医保|公积金|交警|医院挂号|有限公司|集团|工作室|传媒)$/;
const OFFICIAL_PREFIX_RE =
  /^(?:中国|国家|[\u4e00-\u9fa5]{2,4}(?:省|市|区|县)).{0,10}(?:银行|移动|联通|电信|邮政|铁路|航空|税务|政务|医保|社保|公安|交警|医院|大学|学院|新闻|日报|图书馆|地铁|公交)/;
const OFFICIAL_BODY_RE =
  /(阅读原文|进入公众号|关注公众号|往期推荐|精选文章|点击查看全文|图文消息|订阅号消息|写留言|分享收藏在看|点击下方关注|长按识别二维码关注|\[链接\]|\[小程序\]|更新了\d+篇|精选推荐|限时福利|立即领取|点击参与)/;
const SERVICE_BODY_RE =
  /(服务详情|支付凭证|付款成功|收款通知|交易提醒|账单详情|账单通知|账单提醒|订单通知|发货通知|快递已签收|已签收|派送中|取件码|验证码为|验证码[:：]?\s*\d{4,6}|预约成功|退款通知|余额变动|还款提醒|点击查看订单|点击进入小程序|退订通知|会员到期提醒|尊敬的(?:用户|客户|会员)|扣款成功|充值成功|入账通知)/;

const WECOM_TITLE_AT_RE = /@\s*[\u4e00-\u9fa5A-Za-z0-9·_-]{2,24}\s*$/;
const WECOM_TITLE_WORD_RE = /(?:企业微信|企业号|官方客服|专属客服|课程顾问|专属顾问|售后服务|在线客服|官方助手)$/;
const WECOM_BODY_RE =
  /(来自企业微信|企业微信联系人|该公司已通过企业微信认证|已实名企业|添加企业微信|企业认证|企业微信客服|由企业微信提供)/;

const CATEGORY_LABEL: Record<WeChatFilterCategory, string> = {
  group: "群聊",
  official: "公众号 / 订阅号",
  service: "服务号 / 系统通知",
  wecom: "企业号 / 企业微信",
};

export function classifyWeChatTitle(title: string): WeChatFilterResult {
  const t = String(title || "").replace(/\s+/g, " ").trim();
  if (!t) return { blocked: false };

  if (GROUP_TITLE_COUNT_RE.test(t) || GROUP_TITLE_WORD_RE.test(t) || GROUP_TITLE_BROAD_RE.test(t)) {
    return {
      blocked: true,
      category: "group",
      label: CATEGORY_LABEL.group,
      reason: `检测到群聊「${t}」`,
      title: t,
    };
  }
  if (WECOM_TITLE_AT_RE.test(t) || WECOM_TITLE_WORD_RE.test(t)) {
    return {
      blocked: true,
      category: "wecom",
      label: CATEGORY_LABEL.wecom,
      reason: `检测到企业微信联系人「${t}」`,
      title: t,
    };
  }
  if (OFFICIAL_TITLE_RE.test(t)) {
    const isService = /(?:服务号|服务通知|微信支付|收款助手|记账本)/.test(t);
    const cat: WeChatFilterCategory = isService ? "service" : "official";
    return {
      blocked: true,
      category: cat,
      label: CATEGORY_LABEL[cat],
      reason: `检测到${CATEGORY_LABEL[cat]}「${t}」`,
      title: t,
    };
  }
  if (SERVICE_BRAND_TITLE_RE.test(t) || OFFICIAL_PREFIX_RE.test(t)) {
    const isOfficial = /(?:公众号|订阅号|日报|晚报|晨报|周刊|杂志|头条|资讯|快讯|新闻网|融媒体|电视台|出版社|研究院|研究所)/.test(t);
    const cat: WeChatFilterCategory = isOfficial ? "official" : "service";
    return {
      blocked: true,
      category: cat,
      label: CATEGORY_LABEL[cat],
      reason: `检测到${CATEGORY_LABEL[cat]}「${t}」`,
      title: t,
    };
  }
  return { blocked: false, title: t };
}

/** 微信窗口标题、截断名和状态文字都不能用来选档案。 */
export function wechatContact(title: string): string | undefined {
  const name = title.normalize("NFKC").trim();
  if (!name || name.length > 32 || /[\r\n]|\.\.\.|\*{2}|正在输入|^默认$|^(微信|WeChat|Weixin)(\s*\(\d+\))?$/i.test(name)
    || Object.hasOwn(Object.prototype, name) || classifyWeChatTitle(name).blocked) return;
  return name.replace(/\s+/g, " ");
}

export function classifyWeChatChat(title: string, lines: string[]): WeChatFilterResult {
  const byTitle = classifyWeChatTitle(title);
  if (byTitle.blocked) return byTitle;

  const cleanLines = (Array.isArray(lines) ? lines : [])
    .map((s) => String(s || "").trim())
    .filter(Boolean);
  if (!cleanLines.length) return { blocked: false, title: String(title || "").trim() };

  if (!String(title || "").trim() && cleanLines[0] && cleanLines[0].length <= 28) {
    const topCheck = classifyWeChatTitle(cleanLines[0]);
    if (topCheck.blocked) return topCheck;
  }

  const joined = cleanLines.join("\n");
  if (GROUP_BODY_RE.test(joined)) {
    return {
      blocked: true,
      category: "group",
      label: CATEGORY_LABEL.group,
      reason: "聊天内容命中群聊特征（@所有人/入群/群公告）",
      title: String(title || "").trim(),
    };
  }
  if (WECOM_BODY_RE.test(joined)) {
    return {
      blocked: true,
      category: "wecom",
      label: CATEGORY_LABEL.wecom,
      reason: "聊天内容命中企业微信认证/外部联系人标识",
      title: String(title || "").trim(),
    };
  }
  if (OFFICIAL_BODY_RE.test(joined)) {
    return {
      blocked: true,
      category: "official",
      label: CATEGORY_LABEL.official,
      reason: "聊天内容命中公众号图文/菜单特征",
      title: String(title || "").trim(),
    };
  }
  if (SERVICE_BODY_RE.test(joined)) {
    return {
      blocked: true,
      category: "service",
      label: CATEGORY_LABEL.service,
      reason: "聊天内容命中服务号/账单/订单通知特征",
      title: String(title || "").trim(),
    };
  }

  return { blocked: false, title: String(title || "").trim() };
}

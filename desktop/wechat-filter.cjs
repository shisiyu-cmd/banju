/**
 * PC 微信非一对一私聊过滤器（群聊 / 公众号 / 服务号 / 企业号 / 系统号）。
 * 纯本地静态规则，零注入、零协议读取，与 web/src/core/wechatFilter.ts 保持同源规则。
 */

const GROUP_TITLE_COUNT_RE = /[(（]\s*\d{1,4}\s*[)）]\s*$/;
const GROUP_TITLE_WORD_RE =
  /(?:折叠的群聊|群聊|交流群|通知群|内部群|工作群|项目群|业主群|相亲群|拼车群|校友群|粉丝群|答疑群|学习群|打卡群|接龙群|福利群|团购群|家族群|一家人)$/;
const GROUP_BODY_RE =
  /(@所有人|邀请.{1,20}加入了群聊|加入了群聊|修改群名为|移出了群聊|群公告|群接龙|发起了群收款|通过扫描.{1,16}二维码加入群聊|撤回了一条群消息)/;

const OFFICIAL_TITLE_RE =
  /^(?:订阅号消息|订阅号|公众号|服务号|服务通知|微信支付|微信收款助手|微信记账本|微信运动|微信团队|微信安全中心|微信游戏|微信读书|腾讯新闻|腾讯客服|腾讯会议|QQ邮箱提醒|文件传输助手|语音记事本|朋友推荐消息|折叠置顶聊天|看一看|视频号|摇一摇|漂流瓶)$/;
const SERVICE_BRAND_TITLE_RE =
  /(?:官方旗舰店|旗舰店|官方号|公众号|服务号|订阅号|客服中心|官方客服|客户服务|银行|信用卡|速运|快递|物流|外卖|出行|航空|铁路12306|中国移动|中国联通|中国电信|微众银行|支付宝|菜鸟|顺丰|京东|美团|饿了么|携程|国家政务|税务|社保|医保|交警|医院挂号)$/;
const OFFICIAL_BODY_RE =
  /(阅读原文|进入公众号|关注公众号|往期推荐|精选文章|点击查看全文|图文消息|订阅号消息|写留言|分享收藏在看|点击下方关注|长按识别二维码关注)/;
const SERVICE_BODY_RE =
  /(服务详情|支付凭证|付款成功|收款通知|交易提醒|账单详情|账单通知|账单提醒|订单通知|发货通知|快递已签收|取件码|验证码为|预约成功|退款通知|余额变动|还款提醒|点击查看订单|点击进入小程序|退订通知|会员到期提醒)/;

// 企业微信外部联系人在微信顶部标题栏固定以「姓名@企业名」形式呈现
const WECOM_TITLE_AT_RE = /@\s*[\u4e00-\u9fa5A-Za-z0-9·_-]{2,24}\s*$/;
const WECOM_TITLE_WORD_RE = /(?:企业微信|企业号|官方客服|专属客服|课程顾问|专属顾问|售后服务|在线客服|官方助手)$/;
const WECOM_BODY_RE =
  /(来自企业微信|企业微信联系人|该公司已通过企业微信认证|已实名企业|添加企业微信|企业认证|企业微信客服|由企业微信提供)/;

const CATEGORY_LABEL = {
  group: "群聊",
  official: "公众号 / 订阅号",
  service: "服务号 / 系统通知",
  wecom: "企业号 / 企业微信",
};

/**
 * 仅凭微信聊天标题栏判断（Layer 1：截屏/OCR 前 0ms 拦截）。
 * @param {string} title
 * @returns {{ blocked: boolean, category?: 'group'|'official'|'service'|'wecom', label?: string, reason?: string, title?: string }}
 */
function classifyWeChatTitle(title) {
  const t = String(title || "").replace(/\s+/g, " ").trim();
  if (!t) return { blocked: false };

  if (GROUP_TITLE_COUNT_RE.test(t) || GROUP_TITLE_WORD_RE.test(t)) {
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
    const cat = isService ? "service" : "official";
    return {
      blocked: true,
      category: cat,
      label: CATEGORY_LABEL[cat],
      reason: `检测到${CATEGORY_LABEL[cat]}「${t}」`,
      title: t,
    };
  }
  if (SERVICE_BRAND_TITLE_RE.test(t)) {
    return {
      blocked: true,
      category: "service",
      label: CATEGORY_LABEL.service,
      reason: `检测到服务号/官方号「${t}」`,
      title: t,
    };
  }
  return { blocked: false, title: t };
}

/**
 * 结合标题栏与 OCR 文本进行二次兜底识别（Layer 2：防标题缺失或系统号改名）。
 * @param {string} title
 * @param {string[]} lines
 */
function classifyWeChatChat(title, lines) {
  const byTitle = classifyWeChatTitle(title);
  if (byTitle.blocked) return byTitle;

  const cleanLines = (Array.isArray(lines) ? lines : [])
    .map((s) => String(s || "").trim())
    .filter(Boolean);
  if (!cleanLines.length) return { blocked: false, title: String(title || "").trim() };

  // 如果未通过 UIA 拿到标题，尝试用 OCR 顶部第一行（极短标题行）补判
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

module.exports = {
  classifyWeChatTitle,
  classifyWeChatChat,
  CATEGORY_LABEL,
};

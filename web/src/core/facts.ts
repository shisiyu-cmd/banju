// 事实与人物锚点自动抽取（零延迟本地规则版，支持宠物/饮食/禁忌/约定/工作作息/共同梗）：
// 无需用户手填档案，从近期多轮对话里自动沉淀她的真实生活锚点，供写话术自然带入、摆脱人机感。

export interface Fact {
  kind: "person" | "preference" | "plan" | "taboo" | "anchor";
  text: string;
  confidence: number;
}

const FAMILY = /(我妈|我爸妈|我爸|家里|家里人|亲戚).{0,4}(催|念|说|问)/;
const PREFERENCE = /(我)?(?:很|挺|超|特别|特|最)?(喜欢|爱吃|想吃|种草|爱喝|迷上|讨厌|不喜欢|受不了)([^，。！？,.!?]{1,12})/;
const PLAN = /(明天|后天|周末|周六|周日|下周|晚上|改天|下次).{0,4}(一起|去|看|见|请|吃|喝)([^，。！？,.!?]{1,10})/;
const TABOO = /(我不吃|我不能吃|我过敏|我不喝|我讨厌|我怕|我对(?=[^，。！？,.!?]{1,8}(?:过敏|不耐受|忌口)))([^，。！？,.!?]{1,12})/;
const PET = /(?:我家|我养了?|我那只|家里有)(?:一只|两只|条)?([小大]?[\u4e00-\u9fff]{0,4}(?:猫|狗|布偶|银渐层|英短|美短|橘猫|柯基|柴犬|金毛|泰迪|比熊|萨摩耶|边牧|兔子))/;
const LIFE_ROLE = /(?:我在|最近在|每天|刚)(加班|实习|考研|考公|出差|学车|健身|减肥|值班|写论文|带娃|做设计|做运营|当老师|当护士)/;
const PROMISE = /(欠(?:我|你)一顿|下次(?:请|带)(?:我|你)[^，。！？,.!?]{1,10}|说好了[^，。！？,.!?]{1,12})/;

function cleanTail(s: string): string {
  return String(s || "")
    .replace(/[呀啊呢哦嘛吧啦哈]+$/g, "")
    .trim();
}

/**
 * 从她说的话里自动抽取人物锚点与约定。
 * 注意主语永远是「她」：她嘴里的「我」就是她自己。
 */
export function extractFacts(texts: string[]): Fact[] {
  const out: Fact[] = [];
  const seen = new Set<string>();
  const push = (f: Fact) => {
    const t = f.text.trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    out.push({ ...f, text: t });
  };

  // 取最近 10 条她的话（逐条扫描避免跨句误拼）
  const recent = (texts ?? [])
    .slice(-10)
    .map((x) => String(x ?? "").replace(/^她[：:]\s*/, "").trim())
    .filter(Boolean);
  if (!recent.length) return out;

  for (let i = recent.length - 1; i >= 0; i--) {
    const s = recent[i];

    const fam = FAMILY.exec(s);
    if (fam) {
      const who = fam[1];
      let label: string;
      if (who.includes("妈") && s.includes("婚")) label = "她妈在催婚";
      else if (!s.includes("婚")) label = "她家里在催";
      else label = "她家里在催婚";
      push({ kind: "person", text: label, confidence: 0.7 });
    }

    const pet = PET.exec(s);
    if (pet && pet[1]) {
      push({ kind: "anchor", text: `她养了${cleanTail(pet[1])}`, confidence: 0.85 });
    }

    const taboo = TABOO.exec(s);
    if (taboo && taboo[2]) {
      const val = cleanTail(taboo[2]);
      if (val.length >= 1) {
        push({ kind: "taboo", text: `她${taboo[1].replace(/^我/, "")}${val}`, confidence: 0.8 });
      }
    }

    const pref = PREFERENCE.exec(s);
    if (pref && pref[3]) {
      const word = pref[2];
      const pred = /讨厌|不喜欢|受不了/.test(word) ? "讨厌" : word === "爱吃" || word === "想吃" || word === "种草" ? word : "喜欢";
      const obj = cleanTail(pref[3]);
      if (obj && obj.length >= 2) {
        push({ kind: pred === "讨厌" ? "taboo" : "preference", text: `她${pred}${obj}`, confidence: 0.7 });
      }
    }

    const prom = PROMISE.exec(s);
    if (prom && prom[1]) {
      push({ kind: "plan", text: `共同约定：${cleanTail(prom[1]).slice(0, 18)}`, confidence: 0.8 });
    }

    const plan = PLAN.exec(s);
    if (plan) {
      // 「周六见吧」里的“吧”表明还在提议，保留语气，避免误记为已约定。
      const snippet = plan[0].trim().slice(0, 20);
      if (snippet.length >= 3) push({ kind: "plan", text: `提到${snippet}`, confidence: 0.55 });
    }

    const role = LIFE_ROLE.exec(s);
    if (role && role[1]) {
      push({ kind: "person", text: `近期在${role[1]}`, confidence: 0.65 });
    }

    if (out.length >= 6) break;
  }

  return out.slice(0, 6);
}

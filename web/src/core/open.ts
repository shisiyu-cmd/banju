// 主体：这句用「我 / 我们 / 接她的」中的哪一个当主语。
//
// 对应 server/fusion_open.py 的 _subject_hint。判断只依赖三件事：
// 她这条是不是收尾、我是不是已经连发、她这条给了几个字。

export interface SubjectHint {
  advice: string;
  why: string;
}

export function subjectOf(
  a: Record<string, unknown> | null | undefined,
): SubjectHint | null {
  if (!a) return null;
  const reply = (a.reply ?? {}) as { should?: boolean };
  if (reply.should === false) {
    return { advice: "我们", why: "她这条是收尾，别接着问她；用「我们」把画面拉回两个人" };
  }
  const mem = (a.memory ?? {}) as { mine_streak?: number };
  if (Number(mem.mine_streak ?? 0) >= 2) {
    return { advice: "我们", why: "你已经连发，先说一件自己的事，别加问句" };
  }
  const her = String(a.text ?? "");
  if (her.length <= 3) {
    return { advice: "我", why: "她只给了几个字，主语用「我」，给她一个可以接的东西" };
  }
  return { advice: "接她的", why: "她刚给了内容，先接住再把话收回到自己身上" };
}

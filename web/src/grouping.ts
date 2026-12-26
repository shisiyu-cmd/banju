// 把回合按「天」分组：同一天的消息连成一簇，日期只出现一次。
//
// 为什么要分组：一段关系是跨天聊的，几十条消息平铺下来全是时间戳，
// 眼睛找不到「那天发生了什么」。分组之后，日期是路标，消息是内容。

export interface DayGroup<T> {
  key: string;
  label: string;
  items: { turn: T; index: number; tight: boolean; showTime: boolean }[];
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

function keyOf(ts?: number): string {
  const d = ts ? new Date(ts * 1000) : new Date();
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

const WEEK = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export function dayLabel(ts?: number): string {
  const d = ts ? new Date(ts * 1000) : new Date();
  const now = new Date();
  const diff = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
  if (diff === 0) return "今天";
  if (diff === 1) return "昨天";
  if (diff > 1 && diff < 7) return `${diff} 天前`;
  const md = `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  if (d.getFullYear() !== now.getFullYear()) {
    return `${d.getFullYear()} 年 ${md}`;
  }
  return `${md} ${WEEK[d.getDay()]}`;
}

/**
 * 分组规则：
 * - 跨天一定断开
 * - 同一天里，两条消息间隔 < 10 分钟就算「连着说」，后面的收紧间距
 *   （时间戳也不重复显示，否则一屏全是 20:19）
 */
export function groupTurns<T extends { ts?: number }>(turns: T[]): DayGroup<T>[] {
  const out: DayGroup<T>[] = [];
  let cur: DayGroup<T> | null = null;
  let prevTs: number | undefined;

  turns.forEach((turn, index) => {
    const key = keyOf(turn.ts);
    if (!cur || cur.key !== key) {
      cur = { key, label: dayLabel(turn.ts), items: [] };
      out.push(cur);
      prevTs = undefined;
    }
    const gap = turn.ts && prevTs ? turn.ts - prevTs : Infinity;
    cur.items.push({
      turn,
      index,
      tight: prevTs !== undefined && gap < 600,
      showTime: prevTs === undefined || gap >= 600,
    });
    prevTs = turn.ts ?? prevTs;
  });

  return out;
}

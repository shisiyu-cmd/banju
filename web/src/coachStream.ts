// A legacy relay still answers JSON. Only the final event is a completed, billable reply.
export async function readCoachReply<T>(
  response: Response, progress: (text: string, status: boolean) => void,
): Promise<T> {
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    return response.json();
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("教练连接中断，请重试");
  const decoder = new TextDecoder();
  let buffer = "", preview = "";
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop()!;
      for (const frame of frames) {
        const event = /^event: *(.*)$/m.exec(frame)?.[1]?.trim();
        const body = /^data: *(.*)$/m.exec(frame)?.[1];
        if (!body) continue;
        const data = JSON.parse(body);
        if (event === "done") return data;
        if (event === "error") throw new Error(data.error || "问答失败");
        if (event === "status") progress(data.text, true);
        if (event === "delta") {
          preview += data.text;
          progress(preview, false);
        }
      }
      if (done) throw new Error("教练连接中断，请重试");
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

// The workspace stores chats locally. Save only completed cards, never tokens or raw references.
export function coachStore<T extends { answer?: string; history: unknown[] }>(email?: string) {
  const key = email ? "mrw_coach_v1:" + email.toLowerCase() : "";
  const load = (): Map<string, T> => {
    try {
      const rows = new Map<string, T>(JSON.parse(key && localStorage.getItem(key) || "[]"));
      return new Map([...rows].filter(([, card]) => typeof card?.answer === "string" && Array.isArray(card.history)));
    } catch { return new Map(); }
  };
  const save = (name: string, card?: T, renameTo?: string) => {
    if (!key) return;
    try {
      const rows = load();
      const previous = rows.get(name);
      rows.delete(name);
      if (renameTo && previous) rows.set(renameTo, previous);
      if (card) rows.set(name, card);
      if (!rows.size) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify([...rows].slice(-30)));
    } catch { /* Storage full or disabled. The active card is still available in memory. */ }
  };
  return { load, save };
}

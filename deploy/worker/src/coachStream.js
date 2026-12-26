// Only forward visible answer text. Never expose provider reasoning fields or raw frames.
export function visibleAnswer(raw) {
  return raw.replace(/<think\b[^>]*>[\s\S]*?(?:<\/think\s*>|$)/gi, "")
    .replace(/<[^>]*$/, "").trim();
}

export async function readCoachStream(response, emit, maxBytes) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "", raw = "", sent = "", bytes = 0, complete = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      bytes += value?.length || 0;
      if (bytes > maxBytes) throw new Error("oversized");
      pending += decoder.decode(value, { stream: !done });
      const lines = pending.split(/\r?\n/);
      pending = done ? "" : lines.pop();
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") return visibleAnswer(raw);
        if (!data) continue;
        const packet = JSON.parse(data);
        if (packet.error) throw new Error("upstream");
        const choice = packet.choices?.[0];
        if (choice?.finish_reason === "stop") complete = true;
        const delta = choice?.delta?.content;
        if (typeof delta !== "string" || !delta) continue;
        raw += delta;
        // Keep scripts behind the final coachReply validation, including split section labels.
        const preview = visibleAnswer(raw).replace(/^【局势】\s*[:：]?\s*/, "").split("【")[0].trim();
        if (preview.length > sent.length && preview.startsWith(sent)) {
          emit("delta", { text: preview.slice(sent.length) });
          sent = preview;
        }
      }
      if (done) break;
    }
    if (!complete) throw new Error("incomplete");
    return visibleAnswer(raw);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function coachEvents(generate, headers, refund) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (event, data) => controller.enqueue(encoder.encode(
        "event: " + event + "\ndata: " + JSON.stringify(data) + "\n\n"));
      try {
        send("status", { text: "检索策略中…" });
        const result = await generate(send);
        const data = await result.json();
        if (result.ok) send("done", data);
        else send("error", { error: data.error || "问答失败" });
      } catch {
        await refund();
        send("error", { error: "问答中断，请重试" });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: {
    ...headers, "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store, no-transform",
  } });
}

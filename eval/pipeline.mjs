// 仅 --live --pipeline 使用，模拟工作台先判断再按卡生成。复用同一个轮次。
export async function evaluatePipeline(api, headers, body, send = fetch) {
  const post = (path, data) => send(api + path, {
    method: "POST", headers, body: JSON.stringify(data),
  });
  const analysisResponse = await post("/api/analyze", body);
  if (!analysisResponse.ok) throw Error("analyze HTTP " + analysisResponse.status);
  const data = await analysisResponse.json();
  const a = data.analysis;
  if (!a?.reply || typeof a.reply.should !== "boolean") throw Error("判断缺少回复决策");
  if (a.reply.should === false) return { scripts: [], stopped: true, error: "" };
  if (data.scripts?.length) return { scripts: data.scripts, error: "" };
  const verdict = data.arbiter === "l2_semantic" || a.stage?.calibrated_by === "l2"
    ? {
      ...a.reply, temp: a.temp, attract: a.attract, stage: a.stage?.stage,
      tension: a.tension, fast_track: a.fast_track, subtext: data.insight?.subtext,
      move: data.insight?.move, if_warm: data.insight?.if_warm, if_cold: data.insight?.if_cold,
    } : undefined;
  const response = await post("/api/turn", { ...body, stream: true, verdict });
  if (!response.ok) throw Error("turn HTTP " + response.status);
  const raw = await response.text();
  if (/^\s*\{/.test(raw)) {
    const json = JSON.parse(raw);
    return { scripts: json.scripts ?? [], error: json.gen_error ?? "" };
  }
  const visible = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const type = block.match(/^event:\s*(script|done)/m)?.[1];
    if (!type) continue;
    const item = JSON.parse(block.match(/^data:\s*(.+)$/m)?.[1] ?? "null");
    if (type === "script") visible[item.i] = item.text;
    else {
      if (visible.some((text, i) => text !== item.scripts?.[i])) throw Error("流式预览与最终结果不一致");
      return { scripts: item.scripts ?? [], error: item.gen_error ?? "" };
    }
  }
  throw Error("流式响应缺少 done");
}

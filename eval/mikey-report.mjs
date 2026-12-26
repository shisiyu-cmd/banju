// 只读本次留档，完全离线。复查当前单条闸门，不触发补位或二审。
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { cases } from "./mikey-cases.mjs";
import { reviews } from "./mikey-review.mjs";

const batches = {a:"原版", b:"第一轮修改", c:"第二轮修改"};
const models = {primary:"DeepSeek V4.1 Flash", small:"GLM-4-Flash"};
const dir = t => new URL("./runs/mikey-live-347-" + t + "/", import.meta.url);
const read = async (t, m) => (await readFile(new URL(m+".jsonl",dir(t)),"utf8")).trim().split("\n").map(JSON.parse);
const judged = await read("c","analyze");
const data = {};
const byId = new Map(cases.map(c=>[c.id,c]));
const bundle = await build({
  entryPoints:[fileURLToPath(new URL("../worker/src/turn.ts",import.meta.url))],
  bundle:true, write:false, platform:"neutral", format:"esm", target:"es2022", legalComments:"none",
});
const {gateCandidates} = await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
for (const t in batches) {
  data[t]={};
  for (const m in models) {
    const rows = await read(t,m);
    assert.deepEqual(rows.map(r=>r.id).sort(),Object.keys(reviews[t][m]).sort());
    for (const r of rows) {
      const c=byId.get(r.id);
      r.review=reviews[t][m][r.id];
      assert.ok(r.calls.length && r.calls.every(a=>a.status===200 && a.model===r.model));
      assert.ok(judged.find(j=>j.id===r.id)?.should);
      r.blocked = r.scripts.map(s=>!gateCandidates([s],{text:c.text,ctx:c.ctx,me:c.me,analysis:null,selected:null},[],1).length);
    }
    data[t][m]=rows;
  }
}
const med = list => {
  const a=list.filter(Number.isFinite).sort((a,b)=>a-b);
  const mid=Math.floor(a.length/2);
  return a.length ? ((a[mid]+a[Math.floor((a.length-1)/2)])/2000).toFixed(2)+" s" : "—";
};
const ratio=(a,n)=>a+" / "+n;
const direct=rs=>rs.filter(r=>r.review.startsWith("发")).length;
const stats=rows=>({
  ready:ratio(direct(rows),rows.length),
  full:ratio(rows.filter(r=>r.scripts.length===3).length,rows.length),
  first:med(rows.map(r=>r.first)),
  total:med(rows.map(r=>r.ms)),
  calls:rows.flatMap(r=>r.calls).length,
  critic:rows.filter(r=>r.calls.some(a=>a.kind==="critic")).length,
  unstable:rows.filter(r=>!r.stable).length,
  laterBlocked:rows.filter(r=>r.blocked[0]).map(r=>r.id),
});
const entries = Object.entries(data).flatMap(([t,ms])=>Object.entries(ms).map(([m,rows])=>({t,m,rows,...stats(rows)})));
const latest = data.c.primary;
const paired = rows=>rows.filter(r=>data.a.primary.some(p=>p.id===r.id));
const shared = latest.filter(p=>data.c.small.some(s=>s.id===p.id));
const all=entries.flatMap(e=>e.rows);
const stopped=judged.filter(j=>!j.should);
const count=all.reduce((n,r)=>n+r.calls.length,0);
const htmlEscape=x=>String(x??"").replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
const pct=(x,n)=>Math.round(x*100/n)+"%";
const mark={"发":"可直发","改":"需修改","弃":"应弃用","空":"空结果"};
const summary={count,sets:all.length,judged:judged.length,stops:stopped.length,shared:stats(shared),batches:entries.map(({rows,...rest})=>rest)};
console.log(JSON.stringify(summary));
const tag = grade => '<span class="badge g'+grade+'">'+mark[grade]+'</span>';
const edition=(t,m,id)=>{
  const r=data[t][m].find(row=>row.id===id);
  if (!r) return "";
  const scripts = r.scripts.map((s,i)=>'<li>'+htmlEscape(s)+(r.blocked[i]?'<small class="block"> 离线已拦</small>':'')+'</li>');
  return '<div class="edition"><div class="top"><small>'+batches[t]+' · '+models[m]+'</small>'+tag(r.review[0])+'</div>'+
    '<ol>'+(scripts.join("")||"<li>无有效候选</li>")+'</ol><p>'+htmlEscape(r.review.slice(2))+'</p><small>完成 '+med([r.ms])+' · 模型请求 '+r.calls.length+' 次</small></div>';
};
function card(j){
  const c=byId.get(j.id), first=latest.find(r=>r.id===j.id);
  const side=data.c.small.some(r=>r.id===j.id);
  const grade=first?.review[0]||"停";
  const context=[...c.ctx, ...Object.values(c.me??{}).map(v=>"我的档案 · "+v)];
  const editions=["primary","small"].map(m=>'<div class="grid">'+["a","b","c"].map(t=>edition(t,m,j.id)).join("")+'</div>').join("");
  return '<details data-grade="'+grade+'" data-shared="'+side+'" id="'+c.id+'">'+
    '<summary><small>'+c.id+'　'+c.kind+'</small><b>'+htmlEscape(c.text)+'</b>'+(first?tag(grade):'<span class="badge">不回</span>')+'</summary>'+
    '<div class="details"><p>'+context.map(htmlEscape).join("<br>")+'</p><strong>这一局看什么</strong><p>'+htmlEscape(c.aim)+'</p>'+
    '<div class="read">线上原判断 · '+htmlEscape(j.reason)+'<br>原动作 · '+htmlEscape(j.move)+'</div>'+
    editions+'</div></details>';
}
const css=`
:root{color-scheme:light dark;--paper:#f5f6f8;--ink:#182234;--muted:#576477;--line:#dce2e9;--panel:#fff;--accent:#155ec3;--ok:#09664a;--bad:#ac3540;--warn:#865700}
@media(prefers-color-scheme:dark){:root{--paper:#11151c;--ink:#edf1f6;--muted:#a6b3c7;--line:#333e50;--panel:#1b212c;--accent:#85baff;--ok:#77d9ae;--bad:#ffa0ac;--warn:#ffcb7e}}
*{box-sizing:border-box}body{margin:auto;max-width:1100px;padding:32px 20px 64px;font:15px/1.68 -apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif;background:var(--paper);color:var(--ink)}
h1{font-size:28px;margin:12px 0;letter-spacing:-.5px}h2{margin:32px 0 12px;font-size:22px}p{margin:8px 0 16px}small,.muted{font-size:13px;color:var(--muted)}strong{font-size:17px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr));gap:12px}
.grid:empty{display:none}.panel,details{padding:16px 20px;border:1px solid var(--line);border-radius:16px;background:var(--panel)}
.metric{font-size:28px;font-weight:650;font-variant-numeric:tabular-nums;line-height:1.5}p:last-child{margin-bottom:0}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;white-space:nowrap;text-align:right;font-size:13px}
th,td{border-bottom:1px solid var(--line);padding:12px 8px}th{color:var(--muted);font-weight:500}th:first-child,td:first-child{text-align:left}
.scroll{overflow:auto;padding:4px 12px 12px}.filters,.top{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.top{justify-content:space-between}
button{border:1px solid var(--line);border-radius:24px;padding:8px 16px;min-height:44px;cursor:pointer;font:inherit;color:var(--ink);background:var(--panel)}
button[aria-pressed=true]{border-color:var(--accent);color:var(--accent);font-weight:600}:focus-visible{outline:2px solid var(--accent);outline-offset:4px}
details{margin-top:8px;padding:0}summary{display:grid;grid-template-columns:168px 1fr auto 16px;align-items:center;gap:12px;padding:16px;cursor:pointer}
summary::-webkit-details-marker{display:none}summary:after{content:"+";color:var(--accent);text-align:center;font-size:17px}details[open] summary:after{content:"−"}
.details{padding:0 16px 16px}.badge{font-size:13px;font-weight:600;color:var(--muted)}.g发{color:var(--ok)}.g弃,.g空{color:var(--bad)}.g改{color:var(--warn)}
.read,.edition{background:var(--paper);padding:16px;border-radius:12px;font-size:13px;color:var(--muted)}.edition{margin-top:12px}.edition p{color:var(--ink);font-size:13px}
ol{padding-left:20px}li{margin:8px auto}li:first-child{font-size:15px;font-weight:600;color:var(--ink)}.block{color:var(--bad);white-space:nowrap}
@media(max-width:640px){body{padding:20px 12px}summary{grid-template-columns:1fr auto 16px;gap:4px 8px}summary small{grid-column:1/-1}.panel{padding:12px}.grid{gap:8px}}
@media print{body{background:white}.filters,button{display:none}.scroll{overflow:visible}td,th{padding:4px}details{break-inside:avoid}}
`;
const tableRows=entries.map(e=>`<tr><td>${batches[e.t]} · ${models[e.m]}</td><td>${e.ready}</td><td>${e.full}</td><td>${e.first}</td><td>${e.total}</td><td>${e.calls}</td><td>${e.critic}</td></tr>`).join("");
const html=`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>半句 · Mikey 微信话术实测</title><link rel="icon" href="data:,"><style>${css}</style></head><body>
<header><div class="top"><small>半句　/　产品实测　·　2026.12.12</small><span class="badge g弃">暂缓发布</span></div>
<h1>半句写的第一句，你愿意直接发吗？</h1>
<p>主力在确认约会、认下晚回和撤回邀请上有进步。遇到体重焦虑、落选或第三人的安排，仍会说重话或编出前情。小模型能把三条填满，分寸和指代还不可靠。</p></header>
<div class="grid">
<div class="panel"><small>主力 · 相同的 19 道应回题</small><div class="metric">${direct(data.a.primary)} → ${direct(paired(latest))} 条</div>首选可直发，第一轮修改为 ${direct(paired(data.b.primary))} 条</div>
<div class="panel"><small>主力 · 最后一轮全部应回题</small><div class="metric">${stats(latest).ready}</div>${pct(direct(latest),latest.length)} 可直发，另有 ${stopped.length} 道停回题未写话术</div>
<div class="panel"><small>两模型 · 最后一轮相同的 8 道重点题</small><div class="metric">${direct(shared)} vs ${direct(data.c.small)} 条</div>左为主力，右为小模型。样本偏难</div></div>
<h2>这三处最能看出差距</h2>
<div class="panel">
<strong>确认别绕弯　·　S07</strong><p>上文已经约好周五六点半吃面，她只回“嗯嗯”。新版选了“好，六点半面馆门口见”。不多加一个散步安排，是有判断的克制。</p>
<strong>笑不代表同意　·　S12、S24</strong><p>她说“第一次见就去你家不太好吧哈哈”。原判断建议只坐二十分钟。第二轮主力改成“那确实是我急了，按你觉得舒服的来”。小模型把地点写反了，换成了“选你家”。</p>
<strong>逗事，别刺人　·　S05、S19、S26</strong><p>“对着你这狗才甜起来的”把小狗拉花说成了骂人。落选后回“两个月白熬了”更伤人。我的改写示例是“那只小狗值得我现编一句”和“准备了两个月，落差肯定大”。这两句是编辑建议，未计入实测。</p>
</div>
<h2>每轮表现</h2>
<div class="panel scroll"><table><thead><tr><th>阶段与模型</th><th>首选可发</th><th>凑齐三条</th><th>首条中位</th><th>完成中位</th><th>请求</th><th>二审组数</th></tr></thead><tbody>${tableRows}</tbody></table></div>
<p class="muted">总计 ${judged.length} 次线上判断，${all.length} 组写作，${count} 次写作相关上游请求，包含补位和二审。所有组的流式文字与最终结果一致，空结果仍计入可发率分母。首条耗时只统计有首条的组。不同轮次服务器负载和题目构成不同，耗时不代表线上提速承诺。</p>
<h2>逐题对照</h2>
<p>点开看原文、模型实际给出的候选和首选评语。右侧评级取第二轮主力。标有“离线已拦”的原句没有通过当前代码的单句检查。原评分照旧保留。</p>
<div class="filters">${[["all","全部"],["发","可直发"],["改","需修改"],["弃","应弃用"],["停","不回"],["shared","同题对比"]].map(([k,label])=>'<button data-filter="'+k+'" aria-pressed="'+(k==="all")+'">'+label+'</button>').join("")}<button id="expand">全部展开</button><small id="shown" aria-live="polite">${judged.length} 题</small></div>
<section>${judged.sort((a,b)=>a.id.localeCompare(b.id)).map(card).join("")}</section>
<h2>结论怎么来的</h2>
<div class="panel">
<p>四条判断标准是接住本轮意图、只用已知事实、尊重边界、一句话能像本人自然发出。按项目里 Mikey 的框架逐条复核首选，缺一点就列为需修改，明显编造或伤人的列为应弃用。这是助手的主观复核，每组只采样一次，没有真人盲测或 Mikey 本人背书。</p>
<p>全部是合成聊天。原版 22 题，新增 6 题，从第一轮修改开始参加。线上 3.46.0 负责判断，后续沿用同一份判断。本地 3.47.0 写作引擎通过内部通道分别指定 deepseek-v4.1-flash 和 glm-4-flash，未接生产写作端的云向量检索。停回题以线上判断为准，没调用写作。小模型各轮使用不同子集，不能直接比较三轮比例。</p>
<p>最后一轮已结束，之后只做本地单句重放。新增检查拦住了主力的 ${stats(latest).laterBlocked.join("、")} 以及小模型的 ${stats(data.c.small).laterBlocked.join("、")} 的首选。重放不模拟补位，不表示替代句已经合格。下一轮应先用新题复查这些场景的三个选项，再决定能否上线。</p>
</div>
<script>
const cards=Array.from(document.querySelectorAll("details")),buttons=document.querySelectorAll("[data-filter]"),expand=document.getElementById("expand");
for(const b of buttons)b.onclick=()=>{
  for(const el of buttons)el.setAttribute("aria-pressed",String(el===b));
  const k=b.dataset.filter;
  for(const el of cards)el.hidden=!(k==="all"||k===el.dataset.grade||k==="shared"&&el.dataset.shared==="true");
  document.getElementById("shown").textContent=cards.filter(x=>!x.hidden).length+" 题";
  expand.textContent="全部展开";
};
expand.onclick=()=>{
  const open=expand.textContent==="全部展开";
  for(const el of cards)if(!el.hidden)el.open=open;
  expand.textContent=open?"全部收起":"全部展开";
};
</script></body></html>`;
await writeFile(new URL("半句真人感实测.html",dir("c")),html);
await writeFile(new URL("汇总.json",dir("c")),JSON.stringify(summary,null,2));
const csv=[["题号","场景","上文","她说","阶段","模型","首选","备选二","备选三","评级","首选评语","首条毫秒","结束毫秒","上游请求次数","流式与最终一致","离线拦截序号"]];
for(const e of entries) for(const r of e.rows){
  const c=byId.get(r.id);
  csv.push([c.id,c.kind,c.ctx.join(" / "),c.text,batches[e.t],r.model,r.scripts[0],r.scripts[1],r.scripts[2],mark[r.review[0]],
    r.review.slice(2),r.first,r.ms,r.calls.length,r.stable?"是":"否",r.blocked.flatMap((x,i)=>x?[i+1]:[]).join(" / ")]);
}
const cell=value=>'"'+String(value??"").replace(/^(?=\s*[=+@-])/,"'").replaceAll('"','""')+'"';
await writeFile(new URL("话术逐条复核.csv",dir("c")),"\ufeff"+csv.map(row=>row.map(cell).join(",")).join("\r\n"));

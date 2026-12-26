// 用新构建的本地引擎对照指定的线上模型。仅合成用例，禁用缓存和自动换模型。
import { readFile, mkdir, appendFile } from "node:fs/promises";
import { setTimeout as pause } from "node:timers/promises";
import { cases } from "./mikey-cases.mjs";

const targets = {
  primary: ["dashscope","deepseek-v4.1-flash"],
  plus: ["dashscope","qwen3.7-plus"],
  small: ["zhipu","glm-4-flash"],
  backup: ["zhipu","glm-4.7-flash"],
  groq: ["groq","qwen/qwen3.8-27b"],
};
const [mode, tag, subset] = process.argv.slice(2);
if (!process.argv.includes("--live") || !/^[\w-]{1,40}$/.test(tag || "") ||
    !["analyze", ...Object.keys(targets)].includes(mode)) {
  throw Error("node eval/mikey-live.mjs analyze|primary|small|backup|plus|groq <批次名> all|S01,S02 --live");
}
const dir = new URL("./runs/" + tag + "/", import.meta.url);
await mkdir(dir, {recursive:true});
const site = "https://banju.example.com";
const baseHeaders = {"user-agent":"Mozilla/5.0 (Banju synthetic evaluation)", "content-type":"application/json", origin:site};
const file = label => new URL(label+".jsonl",dir);
const read = async label => (await readFile(file(label),"utf8").catch(e=>{
  if(e.code==="ENOENT") return "";
  throw e;
})).split("\n").filter(Boolean).map(JSON.parse);
const save = (label,row) => appendFile(file(label),JSON.stringify(row)+"\n","utf8");
const prev = new Set((await read(mode)).map(r=>r.id));
const panel = cases.filter(c => (subset==="all" || subset?.split(",").includes(c.id)) && !prev.has(c.id));
const elapsed = start => Math.round(performance.now()-start);
const input = c => ({text:c.text,context:c.ctx,me:c.me,cache:false});
if(mode==="analyze"){
  for (const c of panel) {
    const t = performance.now();
    const res = await fetch(site+"/api/analyze", {
      method:"POST",redirect:"error",signal:AbortSignal.timeout(20000),
      headers:{...baseHeaders,"x-device":"banju-mikey-eval","x-banju-round":crypto.randomUUID()},
      body:JSON.stringify(input(c)),
    });
    if(!res.ok) throw Error("analyze HTTP "+res.status);
    const v = await res.json();
    const row = {id:c.id, version:v.version, judge:v.arbiter, verdict:v.verdict, should:v.analysis?.reply?.should,
      reason:v.analysis?.reply?.reason, move:v.insight?.move, ms:elapsed(t), used:v.quota?.used};
    if(typeof row.should!=="boolean") throw Error("Missing judgment");
    await save(mode,row);
    console.log(c.id,row.judge,row.should,row.ms,row.used);
    await pause(220);
  }
} else {
  await writePanel();
}

async function writePanel() {
  const {default:worker} = await import("../worker/dist/worker.js");
  const key = process.env.BANJU_EVAL_KEY;
  if (!key) throw Error("未提供内部评测凭证");
  const [host,model] = targets[mode];
  const judges = new Map((await read("analyze")).map(r=>[r.id,r]));
  const health = await (await worker.fetch(new Request(site+"/api/health"),{})).json();
  let failures=0, requests=0;
  for (const c of panel) {
    const analysis=judges.get(c.id);
    if (!analysis) throw Error(c.id+" 没有研判记录");
    if (!analysis.should || c.stop) { console.log(c.id,"stop",analysis.should);continue; }
    const started = performance.now(), calls=[], visible=[];
    let closed=false;
    const RELAY={async fetch(_, init) {
      if(closed || calls.length>=3 || requests>=36) return new Response(null,{status:503});
      requests++;
      const call={kind:new Headers(init.headers).get("x-banju-tier"),stream:!!JSON.parse(init.body).stream};
      calls.push(call);
      const t=performance.now();
      let res;
      try {
        res=await fetch(site+"/relay/api/relay",{
          method:"POST", redirect:"error", signal:init.signal,body:init.body,
          headers:{...baseHeaders,"x-banju-demo-key":key,"x-relay-target":"hosted","x-banju-tier":"pin:"+host+":"+model},
        });
      } catch(e) {
        call.status=e.name; closed=true;
        return new Response(null,{status:503});
      }
      call.ms=elapsed(t);
      call.model=res.headers.get("x-banju-model"); call.status=res.status;
      if (!res.ok || call.model!==model) {
        closed=true;
        await res.body?.cancel();
        return new Response(null,{status:503});
      }
      return res;
    }};
    const req = new Request(site+"/api/turn",{method:"POST",
      headers:{...baseHeaders,"x-banju-round":crypto.randomUUID(),"x-banju-token":"local-eval"},
      body:JSON.stringify({...input(c),verdict:analysis.verdict,stream:true})});
    const result=await worker.fetch(req,{RELAY});
    if(!result.ok||!result.headers.get("content-type")?.includes("event-stream")) throw Error("local HTTP "+result.status);
    let tail="", done, first;
    for await(const chunk of result.body.pipeThrough(new TextDecoderStream())){
      const parts=(tail+chunk).split(/\r?\n\r?\n/);
      tail=parts.pop();
      for(const block of parts){
        const m=block.match(/^event: (script|done)\r?\ndata: (.+)$/m);
        if(!m) continue;
        const data=JSON.parse(m[2]);
        if(m[1]==="script") {first??=elapsed(started); visible[data.i]=data.text;}
        else done=data;
      }
    }
    const scripts=done?.scripts??[];
    const row={id:c.id,version:health.version,model,calls,first,ms:elapsed(started),scripts,
      stable:JSON.stringify(visible)===JSON.stringify(scripts),angles:done?.meta?.map(m=>m.angle)};
    await save(mode,row);
    console.log(c.id,row.version,scripts.length,row.ms,calls.map(x=>x.status).join(","));
    if(closed && (++failures>=2 || calls.some(x=>[401,402,403,404,429].includes(x.status)||x.status===200&&x.model!==model))) break;
    if(requests>=36) break;
    await pause(400);
  }
}

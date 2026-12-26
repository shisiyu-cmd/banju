// 管理后台单页 HTML（独立模块，零 inline onclick 字符串拼接、零 alert/confirm 弹窗阻塞）

export const ADMIN_HTML = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>半句 · 管理后台</title>
<style>
  :root{color-scheme:dark;--bg:#0b0c10;--card:#10131b;--card2:#151924;--line:#222836;--text:#e9ecf3;--muted:#8590a6;--accent:#5b74ff;--ok:#22c55e;--err:#ef4444;--warn:#f59e0b}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--text);font:14px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
  header{position:sticky;top:0;z-index:20;padding:14px 22px;background:rgba(11,12,16,.9);backdrop-filter:blur(10px);border-bottom:1px solid var(--line);display:flex;gap:10px;align-items:center;flex-wrap:wrap}
  h1{font-size:16px;margin:0;font-weight:600;letter-spacing:.2px}
  .grow{flex:1}
  main{padding:20px 22px 60px;max-width:1180px;margin:0 auto}
  input,select,button,textarea{font:inherit;color:inherit}
  input,select,textarea{background:#141822;border:1px solid #2b3244;border-radius:9px;padding:8px 11px;outline:none;transition:border-color .15s}
  input:focus,select:focus,textarea:focus{border-color:var(--accent)}
  select.mini{padding:5px 8px;border-radius:7px;font-size:12.5px}
  button{background:var(--accent);border:1px solid transparent;border-radius:9px;padding:8px 14px;color:#fff;cursor:pointer;transition:opacity .15s,transform .08s,background .15s,border-color .15s;white-space:nowrap;user-select:none}
  button:hover:not(:disabled){opacity:.9}
  button:active:not(:disabled){transform:scale(.97)}
  button:disabled{opacity:.48;cursor:not-allowed}
  button.ghost{background:#151924;border-color:#2b3244;color:#cfd6e6}
  button.ghost:hover:not(:disabled){background:#1c2231;border-color:#3a435a}
  button.sm{padding:5px 10px;font-size:12.5px;border-radius:7px}
  button.danger{background:#341b22;border-color:#682a36;color:#ff9aa7}
  button.confirming{background:#b91c1c;border-color:#ef4444;color:#fff;font-weight:600}
  button.ok{background:#153823;border-color:#24693f;color:#86efac}
  table{width:100%;border-collapse:collapse;margin-top:12px}
  th,td{text-align:left;padding:10px 8px;border-bottom:1px solid #1b202e;font-size:13.5px;vertical-align:middle}
  th{color:var(--muted);font-weight:500;font-size:12.5px}
  tr:hover td{background:rgba(255,255,255,.018)}
  .table-wrap{overflow-x:auto}
  .tag{display:inline-block;padding:2px 8px;border-radius:999px;background:#1b2233;color:#9fb0d0;font-size:12px}
  .tag.on{background:#15301f;color:#6ee7a8}
  .tag.off{background:#33191d;color:#ff9aa7}
  .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:12px;margin-bottom:16px}
  .stat{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px 16px}
  .stat b{display:block;font-size:24px;margin-top:4px;font-variant-numeric:tabular-nums}
  .muted{color:var(--muted);font-size:12.5px}
  code{background:#171d2a;padding:2px 7px;border-radius:6px;font-size:12.5px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
  .card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin-top:14px}
  .tabs{display:flex;gap:6px;flex-wrap:wrap;margin:14px 0 4px;padding:5px;background:var(--card);border:1px solid var(--line);border-radius:12px}
  .tab{background:transparent;border:0;color:var(--muted);padding:7px 14px;border-radius:8px;font-size:13.5px;font-weight:500}
  .tab.active{background:var(--accent);color:#fff}
  .tab .badge{display:inline-block;margin-left:5px;padding:0 6px;border-radius:999px;background:rgba(255,255,255,.14);font-size:11.5px;font-variant-numeric:tabular-nums}
  .output-box{margin-top:12px;padding:12px;background:#131823;border:1px solid #2b3550;border-radius:10px}
  .output-box textarea{width:100%;min-height:92px;margin-top:8px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px;resize:vertical}
  .login-gate{max-width:420px;margin:70px auto;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:24px;text-align:center}
  .login-gate h2{margin:0 0 8px;font-size:18px}
  .login-gate p{margin:0 0 18px;color:var(--muted);font-size:13px}
  .login-gate .row{justify-content:center}
  .hide{display:none!important}
  #toasts{position:fixed;right:18px;bottom:18px;z-index:999;display:flex;flex-direction:column;gap:8px;max-width:360px;pointer-events:none}
  .toast{pointer-events:auto;padding:10px 14px;border-radius:10px;background:#181e2c;border:1px solid #2e3850;color:#eef2fb;font-size:13px;box-shadow:0 8px 28px rgba(0,0,0,.45);animation:tin .16s ease-out}
  .toast.ok{border-color:#22693e;background:#11261a;color:#a7f3d0}
  .toast.err{border-color:#7f2530;background:#2b1217;color:#fecaca}
  @keyframes tin{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
</style></head><body>
<header>
  <h1>半句 · 管理后台</h1>
  <span class="muted" id="who"></span>
  <span class="grow"></span>
  <input id="key" type="password" placeholder="管理员口令" autocomplete="off" style="width:210px">
  <button id="login">进入</button>
  <span class="muted hide" id="sync-status"></span>
  <button class="ghost hide" id="logout">退出</button>
</header>

<main>
  <div id="gate" class="login-gate">
    <h2>管理员验证</h2>
    <p>请在右上角或下方输入管理员口令登录（仅保存在当前标签页会话，关闭自动退出）。</p>
    <div class="row">
      <input id="key-main" type="password" placeholder="输入管理员口令" autocomplete="off" style="flex:1;min-width:200px">
      <button id="login-main">进入后台</button>
    </div>
    <div id="login-err" class="muted" style="color:#fca5a5;margin-top:10px;min-height:18px"></div>
  </div>

  <div id="app" class="hide">
    <div class="stats" id="stats"></div>

    <div class="tabs" id="tabs">
      <button class="tab active" data-tab="users">客户管理<span class="badge" id="b-users">0</span></button>
      <button class="tab" data-tab="codes">卡密<span class="badge" id="b-codes">0</span></button>
      <button class="tab" data-tab="invites">邀请码<span class="badge" id="b-invites">0</span></button>
      <button class="tab" data-tab="orders">充值订单<span class="badge" id="b-orders">0</span></button>
      <button class="tab" data-tab="turns">反馈统计<span class="badge" id="b-turns">0</span></button>
      <button class="tab" data-tab="samples">样本与GitHub<span class="badge" id="b-samples">0</span></button>
      <button class="tab" data-tab="channels">通道健康</button>
      <button class="tab" data-tab="tickets">用户工单<span class="badge" id="b-tickets">0</span></button>
      <button class="tab" data-tab="errors">错误日志<span class="badge" id="b-errors">0</span></button>
    </div>

    <!-- 1. 客户管理 -->
    <section id="pane-users">
      <div class="card">
        <div class="row">
          <strong>开一个新账号</strong>
          <span class="muted">建好后复制「账号码」发给客户</span>
        </div>
        <div class="row" style="margin-top:10px">
          <input id="n-name" placeholder="客户名字 / 备注" style="width:200px">
          <input id="n-quota" type="number" value="50" min="1" max="5000" style="width:100px" title="每天次数">
          <input id="n-days" type="number" value="30" min="0" max="3650" style="width:100px" title="有效天数">
          <select id="n-plan"><option value="trial">试用版</option><option value="free">免费版</option><option value="month">月卡</option><option value="quarter">季卡</option><option value="year">年卡</option></select>
          <button id="create">创建账号</button>
        </div>
        <div id="created" class="hide output-box"></div>
      </div>

      <div class="card">
        <div class="row">
          <strong>客户列表</strong>
          <input id="user-q" placeholder="搜索名字 / 账号码 / 套餐…" style="width:230px;margin-left:8px">
          <span class="muted" id="user-count"></span>
          <span class="grow"></span>
          <span class="muted">操作后自动同步</span>
        </div>
        <div class="table-wrap">
          <table>
            <thead><tr>
              <th>名字</th><th>账号码</th><th>套餐</th><th>每日额度</th><th>今日已用</th><th>到期</th><th>状态</th><th>操作</th>
            </tr></thead>
            <tbody id="rows"></tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- 2. 卡密 -->
    <section id="pane-codes" class="hide">
      <div class="card">
        <div class="row">
          <strong>卡密管理</strong>
          <span class="muted">生成后复制发给买家，在会员页输入即开通</span>
          <span class="grow"></span>
          <select id="c-plan">
            <option value="month">月卡 ¥8.9</option>
            <option value="quarter">季卡 ¥18.9</option>
            <option value="year">年卡 ¥68.9</option>
          </select>
          <input id="c-n" type="number" value="10" min="1" max="50" style="width:80px" title="生成张数">
          <button id="c-gen">生成卡密</button>
          <button class="ghost sm" id="c-reload">刷新</button>
        </div>
        <div id="c-out" class="hide output-box"></div>
        <div id="codes" class="muted" style="margin-top:10px">切换到此页自动加载…</div>
      </div>
    </section>

    <!-- 3. 邀请码 -->
    <section id="pane-invites" class="hide">
      <div class="card">
        <div class="row">
          <strong>邀请码管理</strong>
          <span class="muted">注册时填码即免验证直通</span>
          <span class="grow"></span>
          <input id="i-quota" type="number" value="30" min="0" max="5000" style="width:82px" title="每日次数(0=默认)">
          <input id="i-days" type="number" value="30" min="0" max="3650" style="width:82px" title="有效天数(0=默认)">
          <input id="i-uses" type="number" value="1" min="1" max="1000" style="width:70px" title="可用次数">
          <input id="i-valid" type="number" value="30" min="0" max="3650" style="width:82px" title="码有效天数(0=永久)">
          <input id="i-n" type="number" value="5" min="1" max="100" style="width:70px" title="生成条数">
          <button id="i-gen">生成邀请码</button>
          <button class="ghost sm" id="i-reload">刷新</button>
        </div>
        <div id="i-out" class="hide output-box"></div>
        <div id="invites" class="muted" style="margin-top:10px">切换到此页自动加载…</div>
      </div>
    </section>

    <!-- 4. 订单 -->
    <section id="pane-orders" class="hide">
      <div class="card">
        <div class="row">
          <strong>充值订单</strong>
          <span class="grow"></span>
          <button class="ghost sm" id="o-reload">刷新</button>
        </div>
        <div id="orders" class="muted" style="margin-top:10px">切换到此页自动加载…</div>
      </div>
    </section>

    <!-- 5. 反馈 -->
    <section id="pane-turns" class="hide">
      <div class="card">
        <div class="row">
          <strong>反馈与准率飞轮</strong>
          <span class="muted">按轮去重准率 · 采纳率 · 不准原因 · 短板场景</span>
          <span class="grow"></span>
          <select class="mini" id="t-filter" title="按动作筛选">
            <option value="all">全部事件</option>
            <option value="verdict">仅看准 / 不准</option>
            <option value="down">仅看不准</option>
            <option value="copy">仅看复制</option>
            <option value="retry">仅看换个说法</option>
          </select>
          <label class="muted row" style="gap:4px;cursor:pointer"><input type="checkbox" id="t-full"> 含匿名原文</label>
          <button class="ghost sm" id="t-export">导出 JSON</button>
          <button class="ghost sm" id="t-reload">刷新</button>
        </div>
        <div id="turns" class="muted" style="margin-top:12px">切换到此页自动加载…</div>
      </div>
    </section>

    <!-- 5.5 自愿脱敏样本池与私有 GitHub 同步 -->
    <section id="pane-samples" class="hide">
      <div class="card">
        <div class="row">
          <strong>私有 GitHub 数据仓库同步</strong>
          <span class="muted" id="gh-token-state">检测 Secret 状态中…</span>
          <span class="grow"></span>
          <button class="ok" id="sp-sync">一键同步到私有 GitHub</button>
          <button class="ghost sm" id="sp-export">导出 JSONL</button>
        </div>
        <div class="row" style="margin-top:10px">
          <input id="gh-repo" placeholder="私有仓库名（如 shisiyu-cmd/banju-dataset）" style="width:290px">
          <input id="gh-branch" placeholder="分支（默认 main）" value="main" style="width:120px">
          <label class="muted row" style="gap:4px;cursor:pointer"><input type="checkbox" id="sp-approved-only"> 仅同步已审核</label>
          <button class="ghost" id="gh-save">保存仓库配置</button>
        </div>
        <p class="muted" style="margin:8px 0 0;font-size:12px">安全校验：后端会自动检查目标仓库必须为 Private 私有库才允许写入，且前后端均执行 8 类 PII 脱敏。需在 Worker 配置 Secret：<code>GITHUB_DATASET_TOKEN</code>。</p>
      </div>
      <div class="card">
        <div class="row">
          <strong>用户自愿贡献的脱敏对话样本池</strong>
          <span class="muted" id="sp-counts"></span>
          <span class="grow"></span>
          <select class="mini" id="sp-filter" title="按状态筛选">
            <option value="all">全部样本</option>
            <option value="pending">待审核</option>
            <option value="approved">已通过（待同步）</option>
            <option value="synced">已同步 GitHub</option>
            <option value="rejected">已剔除</option>
          </select>
          <button class="ghost sm" id="sp-reload">刷新</button>
        </div>
        <div id="samples" class="muted" style="margin-top:12px">切换到此页自动加载…</div>
      </div>
    </section>

    <!-- 5.8 多通道模型健康与熔断看板 -->
    <section id="pane-channels" class="hide">
      <div class="card">
        <div class="row">
          <strong>多源模型通道与熔断监控</strong>
          <span class="muted" id="ch-meta"></span>
          <span class="grow"></span>
          <button id="ch-probe">一键全通道测活</button>
          <button class="ghost sm" id="ch-reload">刷新</button>
        </div>
        <div class="muted" style="font-size:12px;margin-top:6px">
          遇火山欠费/403 会自动熔断 5 分钟并无缝切至 Groq / 智谱；充值后点「一键全通道测活」即可立即恢复绿灯。
        </div>
        <div id="channels" class="muted" style="margin-top:12px">切换到此页自动加载…</div>
        <div id="ch-probe-out" style="margin-top:10px"></div>
      </div>
    </section>

    <!-- 6. 用户工单与客服配置 -->
    <section id="pane-tickets" class="hide">
      <div class="card">
        <div class="row">
          <strong>客服展示配置</strong>
          <span class="muted">修改后前端「反馈与客服」弹窗实时生效，免重新发版</span>
        </div>
        <div class="row" style="margin-top:10px">
          <input id="sup-email" placeholder="客服邮箱（如 support@banju.example.com）" style="width:230px">
          <input id="sup-hours" placeholder="服务时间说明" style="width:260px">
          <input id="sup-wechat" placeholder="可选：客服微信号（留空不展示）" style="width:210px">
          <input id="sup-notice" placeholder="可选：顶部公告" style="width:210px">
          <button id="sup-save">保存配置</button>
        </div>
      </div>

      <div class="card">
        <div class="row">
          <strong>用户提交的反馈 / 工单</strong>
          <span class="muted" id="tk-counts"></span>
          <span class="grow"></span>
          <select class="mini" id="tk-filter" title="按状态筛选">
            <option value="all">全部工单</option>
            <option value="open">仅看待处理</option>
            <option value="done">仅看已解决</option>
          </select>
          <button class="ghost sm" id="tk-reload">刷新</button>
        </div>
        <div id="tickets" class="muted" style="margin-top:12px">切换到此页自动加载…</div>
      </div>
    </section>

    <!-- 7. 错误日志 -->
    <section id="pane-errors" class="hide">
      <div class="card">
        <div class="row">
          <strong>错误日志</strong>
          <span class="muted">最近 7 天 / 最多 500 条</span>
          <span class="grow"></span>
          <button class="ghost sm" id="err-test">造一条测试错误</button>
          <button class="danger sm" data-act="clear-errors">清空日志</button>
          <button class="ghost sm" id="err-reload">刷新</button>
        </div>
        <div id="errors" class="muted" style="margin-top:10px">切换到此页自动加载…</div>
      </div>
    </section>
  </div>
</main>

<div id="toasts"></div>

<script>
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
try { localStorage.removeItem('banju_admin_key'); } catch {}
let KEY = sessionStorage.getItem('banju_admin_key') || '';
const ADMIN_BASE = location.pathname.replace(/\\/+$/, '') + '/api/';

let ALL_USERS = [];
let ACTIVE_TAB = 'users';
const LOADED_TABS = new Set();
let AUTO_TIMER = 0;

function markSynced() {
  const el = $('#sync-status');
  if (el) el.textContent = '自动同步 · ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
}

function toast(msg, kind = 'info') {
  const el = document.createElement('div');
  el.className = 'toast ' + (kind === 'ok' ? 'ok' : kind === 'err' ? 'err' : '');
  el.textContent = msg;
  $('#toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; setTimeout(() => el.remove(), 200); }, kind === 'err' ? 4500 : 2600);
}

async function copyText(text, label) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    toast('已复制' + (label ? '：' + label : ''), 'ok');
  } catch {
    toast('复制失败，请手动选中复制', 'err');
  }
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function fmt(ts) { return ts ? new Date(ts * 1000).toISOString().slice(0, 10) : '不限'; }
function fmtTime(ts) { return ts ? new Date(ts * 1000).toLocaleString('zh-CN', { hour12: false }) : '-'; }

async function api(path, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  const method = (opts.method || 'GET').toUpperCase();
  const url = method === 'GET'
    ? ADMIN_BASE + path + (path.includes('?') ? '&' : '?') + '_t=' + Date.now()
    : ADMIN_BASE + path;
  try {
    const res = await fetch(url, {
      ...opts,
      cache: 'no-store',
      signal: ctrl.signal,
      headers: { 'content-type': 'application/json', 'x-admin-key': KEY, ...(opts.headers || {}) },
    });
    const text = await res.text();
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch {}
    if (!res.ok) {
      const msg = data.error || (res.status === 429 ? '请求太频繁，稍等几秒再点' : 'HTTP ' + res.status);
      if (res.status === 401 && !opts.isLogin) {
        KEY = '';
        sessionStorage.removeItem('banju_admin_key');
        setLoggedIn(false);
        toast('登录状态已失效，请重新输入口令', 'err');
      }
      throw new Error(msg);
    }
    return data;
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('请求超时（15 秒），请重试');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function runBtn(btn, pendingText, fn) {
  if (!btn || btn.disabled) return;
  const orig = btn.textContent;
  btn.disabled = true;
  if (pendingText) btn.textContent = pendingText;
  try {
    await fn();
  } catch (e) {
    toast(e && e.message ? e.message : '操作失败', 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = orig;
  }
}

function needConfirm(btn, confirmLabel) {
  if (btn.dataset.confirmed === '1') {
    clearTimeout(Number(btn.dataset.ctimer || 0));
    btn.dataset.confirmed = '';
    btn.classList.remove('confirming');
    return true;
  }
  btn.dataset.origLabel = btn.dataset.origLabel || btn.textContent;
  btn.dataset.confirmed = '1';
  btn.classList.add('confirming');
  btn.textContent = confirmLabel || '再点确认';
  const t = setTimeout(() => {
    btn.dataset.confirmed = '';
    btn.classList.remove('confirming');
    if (btn.dataset.origLabel) btn.textContent = btn.dataset.origLabel;
  }, 4000);
  btn.dataset.ctimer = String(t);
  return false;
}

const DAY_OPTS = [30, 90, 180, 365].map((n) => '<option value="' + n + '">+' + n + ' 天</option>').join('');
const QUOTA_OPTS = [30, 60, 90, 150].map((n) => '<option value="' + n + '">+' + n + ' 次</option>').join('');
const PLANS_FOR_SELECT = [['trial', '试用版'], ['free', '免费版'], ['month', '月卡'], ['quarter', '季卡'], ['year', '年卡']];

function planSelect(u) {
  const opts = PLANS_FOR_SELECT.map(([v, n]) =>
    '<option value="' + v + '"' + (u.plan === v ? ' selected' : '') + '>' + n + '</option>').join('');
  return '<select class="mini" data-act="plan" data-id="' + u.id + '" id="p' + u.id + '" title="套餐">' + opts + '</select>';
}

function renderUsers() {
  const q = ($('#user-q').value || '').trim().toLowerCase();
  const list = q
    ? ALL_USERS.filter((u) =>
        String(u.name || '').toLowerCase().includes(q) ||
        String(u.token || '').toLowerCase().includes(q) ||
        String(u.plan || '').toLowerCase().includes(q))
    : ALL_USERS;
  $('#user-count').textContent = q ? ('匹配 ' + list.length + ' / ' + ALL_USERS.length) : ('共 ' + ALL_USERS.length + ' 位');
  $('#b-users').textContent = String(ALL_USERS.length);
  const rows = list.map((u) => {
    const expired = u.expires_at && u.expires_at * 1000 < Date.now();
    const state = u.disabled ? '<span class="tag off">已停用</span>'
      : expired ? '<span class="tag off">已到期</span>'
      : '<span class="tag on">正常</span>';
    return '<tr>'
      + '<td>' + esc(u.name) + '</td>'
      + '<td><code>' + esc(u.token) + '</code> <button class="ghost sm" data-act="copy" data-val="' + esc(u.token) + '">复制</button></td>'
      + '<td>' + planSelect(u) + '</td>'
      + '<td>' + u.quota_daily + '</td>'
      + '<td>' + u.used_today + '</td>'
      + '<td>' + fmt(u.expires_at) + '</td>'
      + '<td>' + state + '</td>'
      + '<td><div class="row">'
      + '<select class="mini" id="d' + u.id + '" title="加多少天">' + DAY_OPTS + '</select>'
      + '<button class="ghost sm" data-act="extend" data-id="' + u.id + '">加天数</button>'
      + '<select class="mini" id="q' + u.id + '" title="加多少次">' + QUOTA_OPTS + '</select>'
      + '<button class="ghost sm" data-act="bump" data-id="' + u.id + '">加次数</button>'
      + '<button class="ghost sm" data-act="toggle" data-id="' + u.id + '" data-val="' + (u.disabled ? '0' : '1') + '">' + (u.disabled ? '启用' : '停用') + '</button>'
      + '<button class="danger sm" data-act="remove" data-id="' + u.id + '">删除</button>'
      + '</div></td></tr>';
  }).join('');
  $('#rows').innerHTML = rows || '<tr><td colspan="8" class="muted">' + (q ? '没有匹配的客户' : '还没有客户') + '</td></tr>';
}

async function loadOverview(isLogin = false) {
  const ov = await api('overview', { isLogin });
  $('#stats').innerHTML = [
    ['客户总数', ov.users],
    ['在用账号', ov.active],
    ['今日账号调用', ov.calls_today],
    ['今日游客调用', ov.guest_calls_today],
  ].map(([k, v]) => '<div class="stat"><span class="muted">' + k + '</span><b>' + v + '</b></div>').join('');
  if (ov.users != null) $('#b-users').textContent = String(ov.users);
  if (ov.codes_unused != null) $('#b-codes').textContent = String(ov.codes_unused);
  if (ov.invites_active != null) $('#b-invites').textContent = String(ov.invites_active);
  if (ov.orders_pending != null) $('#b-orders').textContent = String(ov.orders_pending);
  if (ov.errors_recent != null) $('#b-errors').textContent = String(ov.errors_recent);
  if (ov.turns_total != null) $('#b-turns').textContent = String(ov.turns_total);
  if (ov.samples_pending != null && $('#b-samples')) $('#b-samples').textContent = String(ov.samples_pending);
  if (ov.tickets_open != null) $('#b-tickets').textContent = String(ov.tickets_open);
  markSynced();
}

async function loadUsers() {
  const d = await api('users');
  ALL_USERS = d.items || [];
  renderUsers();
  LOADED_TABS.add('users');
}

async function loadCodes(silent = false) {
  const box = $('#codes');
  if (!silent && !LOADED_TABS.has('codes')) box.innerHTML = '<span class="muted">加载中…</span>';
  const d = await api('codes');
  const items = d.items || [];
  $('#b-codes').textContent = String(items.filter((x) => !x.used_by).length);
  LOADED_TABS.add('codes');
  if (!items.length) { box.innerHTML = '<span class="muted">还没有生成过卡密</span>'; return; }
  box.innerHTML = '<div class="table-wrap"><table><thead><tr><th>卡密</th><th>套餐</th><th>天数</th><th>每日次数</th><th>状态</th><th>生成时间</th></tr></thead><tbody>'
    + items.map((c) => '<tr>'
      + '<td><code>' + esc(c.code) + '</code> <button class="ghost sm" data-act="copy" data-val="' + esc(c.code) + '">复制</button></td>'
      + '<td>' + esc(c.plan) + '</td>'
      + '<td>' + c.days + '</td>'
      + '<td>' + c.quota_daily + '</td>'
      + '<td>' + (c.used_by ? '<span class="tag off">已用</span>' : '<span class="tag on">可用</span>') + '</td>'
      + '<td class="muted">' + fmtTime(c.created_at) + '</td>'
      + '</tr>').join('')
    + '</tbody></table></div>';
}

async function loadInvites(silent = false) {
  const box = $('#invites');
  if (!silent && !LOADED_TABS.has('invites')) box.innerHTML = '<span class="muted">加载中…</span>';
  const d = await api('invites');
  const items = d.items || [];
  $('#b-invites').textContent = String(items.filter((x) => x.state === '可用').length);
  LOADED_TABS.add('invites');
  if (!items.length) { box.innerHTML = '<span class="muted">还没有生成过邀请码</span>'; return; }
  box.innerHTML = '<div class="table-wrap"><table><thead><tr><th>邀请码</th><th>每日次数</th><th>天数</th><th>已用 / 上限</th><th>状态</th><th>谁用的</th><th>生成时间</th><th>操作</th></tr></thead><tbody>'
    + items.map((c) => '<tr>'
      + '<td><code>' + esc(c.code) + '</code> <button class="ghost sm" data-act="copy" data-val="' + esc(c.code) + '">复制</button></td>'
      + '<td>' + (c.quota_daily || '默认') + '</td>'
      + '<td>' + (c.days || '默认') + '</td>'
      + '<td>' + c.uses + ' / ' + c.max_uses + '</td>'
      + '<td>' + esc(c.state) + '</td>'
      + '<td class="muted">' + esc(c.used_by || '-') + '</td>'
      + '<td class="muted">' + fmtTime(c.created_at) + '</td>'
      + '<td>' + (c.state === '可用' ? '<button class="danger sm" data-act="revoke" data-val="' + esc(c.code) + '">作废</button>' : '') + '</td>'
      + '</tr>').join('')
    + '</tbody></table></div>';
}

async function loadOrders(silent = false) {
  const box = $('#orders');
  if (!silent && !LOADED_TABS.has('orders')) box.innerHTML = '<span class="muted">加载中…</span>';
  const d = await api('orders');
  const items = d.items || [];
  $('#b-orders').textContent = String(items.filter((x) => x.status !== 'paid').length);
  LOADED_TABS.add('orders');
  if (!items.length) { box.innerHTML = '<span class="muted">还没有订单</span>'; return; }
  box.innerHTML = '<div class="table-wrap"><table><thead><tr><th>订单号</th><th>邮箱</th><th>套餐</th><th>金额</th><th>状态</th><th>下单时间</th><th>操作</th></tr></thead><tbody>'
    + items.map((o) => '<tr>'
      + '<td><code>' + esc(o.order_no) + '</code></td>'
      + '<td>' + esc(o.email || '-') + '</td>'
      + '<td>' + esc(o.plan) + '</td>'
      + '<td>¥' + o.amount + '</td>'
      + '<td>' + (o.status === 'paid' ? '<span class="tag on">已开通</span>' : '<span class="tag">待确认</span>') + '</td>'
      + '<td class="muted">' + fmtTime(o.created_at) + '</td>'
      + '<td>' + (o.status === 'paid' ? '' : '<button class="ok sm" data-act="paid" data-id="' + o.id + '">已收款，开通</button>') + '</td>'
      + '</tr>').join('')
    + '</tbody></table></div>';
}

const ACTION_BADGE = {
  verdict_up: '<span class="tag on">准</span>',
  verdict_down: '<span class="tag off">不准</span>',
  verdict_clear: '<span class="tag">取消评价</span>',
  copy: '<span class="tag" style="background:#1a2544;color:#93b4ff">复制</span>',
  retry: '<span class="tag" style="background:#332611;color:#fcd34d">换说法</span>',
  ask: '<span class="tag">追问</span>',
};

let LAST_TURNS_DATA = null;

async function loadTurns(silent = false) {
  const box = $('#turns');
  if (!silent && !LOADED_TABS.has('turns')) box.innerHTML = '<span class="muted">加载中…</span>';
  const filter = ($('#t-filter') && $('#t-filter').value) || 'all';
  const full = $('#t-full') && $('#t-full').checked ? '1' : '0';
  const d = await api('turns?limit=60&filter=' + encodeURIComponent(filter) + '&full=' + full);
  LAST_TURNS_DATA = d;
  LOADED_TABS.add('turns');
  const t = d.totals || {};
  const fw = d.flywheel || {};
  if (t.events != null) $('#b-turns').textContent = String(t.events);

  const kpi = '<div class="stats" style="margin-bottom:12px">'
    + '<div class="stat"><span class="muted">判断准率（按轮去重）</span><b>' + (t.up_rate == null ? '—' : Math.round(t.up_rate * 100) + '%') + '</b><span class="muted">准 ' + (t.up || 0) + ' / 不准 ' + (t.down || 0) + '</span></div>'
    + '<div class="stat"><span class="muted">话术采纳率</span><b>' + (fw.adopt_rate == null ? '—' : Math.round(fw.adopt_rate * 100) + '%') + '</b><span class="muted">复制 ' + (fw.copies || 0) + ' / 换说法 ' + (fw.retries || 0) + '</span></div>'
    + '<div class="stat"><span class="muted">累计反馈事件</span><b>' + (t.events || 0) + '</b><span class="muted">覆盖 ' + (t.turns || 0) + ' 轮对话</span></div>'
    + '</div>';

  const chips = [];
  const reasons = (d.by_reason || []).filter((x) => x.reason);
  if (reasons.length) {
    chips.push('<div class="muted" style="margin-bottom:6px"><strong style="color:#fca5a5">不准原因：</strong>' + reasons.map((x) => '<span class="tag off" style="margin-right:5px">' + esc(x.reason) + ' × ' + x.n + '</span>').join('') + '</div>');
  }
  const angles = (fw.by_angle || []).filter((x) => x.angle);
  if (angles.length) {
    chips.push('<div class="muted" style="margin-bottom:6px"><strong>最常被复制轨道：</strong>' + angles.map((x) => '<span class="tag" style="margin-right:5px">' + esc(x.angle) + ' × ' + x.n + '</span>').join('') + '</div>');
  }
  const types = (d.by_type || []).filter((x) => x.type);
  if (types.length) {
    chips.push('<div class="muted" style="margin-bottom:6px"><strong>按分型准率：</strong>' + types.map((x) => {
      const rate = x.up + x.down > 0 ? Math.round((x.up / (x.up + x.down)) * 100) + '%' : '-';
      return '<span class="tag" style="margin-right:5px">' + esc(x.type) + '型 ' + rate + ' (' + x.up + '准/' + x.down + '不准)</span>';
    }).join('') + '</div>');
  }
  const weak = (fw.weak_spots || []).filter((x) => x.retries > 0);
  if (weak.length) {
    chips.push('<div class="muted" style="margin-bottom:8px"><strong>高频「换个说法」场景：</strong>' + weak.slice(0, 5).map((x) => '<span class="tag" style="margin-right:5px">' + esc(x.type) + '型/' + esc(x.stage) + ' (换' + x.retries + '/复' + x.copies + ')</span>').join('') + '</div>');
  }

  const rows = (d.recent || []).map((r) => {
    const an = (r.analysis && typeof r.analysis === 'object') ? r.analysis : {};
    const sc = Array.isArray(r.scripts) ? r.scripts : [];
    const chosenScript = (r.chosen != null && sc[r.chosen]) ? sc[r.chosen] : (sc[0] || '-');
    const metaTag = [an.type ? an.type + '型' : '', an.stage || '', an.chosen_angle || ''].filter(Boolean).join(' · ') || '-';
    const reasonHtml = an.reason ? ' <span class="tag off">' + esc(an.reason) + '</span>' : '';
    const herCell = r.her ? esc(r.her) : (r.her_len ? '<span class="muted">匿名（' + r.her_len + '字）</span>' : '—');
    return '<tr>'
      + '<td class="muted" style="white-space:nowrap">' + fmtTime(r.ts) + '</td>'
      + '<td style="white-space:nowrap">' + (ACTION_BADGE[r.action] || esc(r.action)) + reasonHtml + '</td>'
      + '<td style="white-space:nowrap">' + esc(metaTag) + '</td>'
      + '<td>' + esc(chosenScript) + '</td>'
      + '<td class="muted">' + herCell + '</td>'
      + '</tr>';
  }).join('');

  box.innerHTML = kpi
    + chips.join('')
    + (rows ? '<div class="table-wrap"><table><thead><tr><th>时间</th><th>反馈动作</th><th>分型 / 轨道</th><th>采纳或首条候选</th><th>她原话</th></tr></thead><tbody>' + rows + '</tbody></table></div>' : '<span class="muted">当前筛选下还没有反馈记录</span>');
}

async function loadErrors(silent = false) {
  const box = $('#errors');
  if (!silent && !LOADED_TABS.has('errors')) box.innerHTML = '<span class="muted">加载中…</span>';
  const d = await api('errors?limit=30');
  const list = d.errors || [];
  $('#b-errors').textContent = String(list.length);
  LOADED_TABS.add('errors');
  if (!list.length) { box.innerHTML = '<span class="muted">最近没有错误</span>'; return; }
  box.innerHTML = list.map((e) =>
    '<div style="padding:8px 0;border-bottom:1px solid rgba(255,255,255,.06)">'
    + '<div class="row" style="gap:8px"><code>' + esc(e.path) + '</code>'
    + '<span class="muted">' + fmtTime(e.ts) + '</span>'
    + '<span class="muted">' + esc(e.ip || '-') + '</span></div>'
    + '<div style="color:#ff8b8b;font-size:12.5px;margin-top:2px">' + esc(e.message) + '</div>'
    + (e.detail ? '<pre style="white-space:pre-wrap;font-size:11.5px;color:#9aa3b2;margin:4px 0 0">' + esc(e.detail) + '</pre>' : '')
    + '</div>'
  ).join('');
}

const TICKET_CAT = {
  reply: '回复效果',
  feature: '功能建议',
  billing: '充值与卡密',
  bug: 'Bug 报错',
  other: '其他',
};

async function loadSupportCfg() {
  try {
    const cfg = await api('support');
    if ($('#sup-email')) $('#sup-email').value = cfg.email || 'support@banju.example.com';
    if ($('#sup-hours')) $('#sup-hours').value = cfg.hours || '';
    if ($('#sup-wechat')) $('#sup-wechat').value = cfg.wechat || '';
    if ($('#sup-notice')) $('#sup-notice').value = cfg.notice || '';
  } catch {}
}

async function loadTickets(silent = false) {
  const box = $('#tickets');
  if (!silent && !LOADED_TABS.has('tickets')) box.innerHTML = '<span class="muted">加载中…</span>';
  const st = ($('#tk-filter') && $('#tk-filter').value) || 'all';
  const [d] = await Promise.all([api('tickets?status=' + encodeURIComponent(st)), LOADED_TABS.has('tickets') ? Promise.resolve() : loadSupportCfg()]);
  LOADED_TABS.add('tickets');
  const items = d.items || [];
  const c = d.counts || {};
  $('#b-tickets').textContent = String(c.open || 0);
  if ($('#tk-counts')) $('#tk-counts').textContent = '待处理 ' + (c.open || 0) + ' · 已解决 ' + (c.done || 0);
  if (!items.length) { box.innerHTML = '<span class="muted">当前筛选下还没有用户工单</span>'; return; }
  box.innerHTML = items.map((tk) => {
    const isDone = tk.status === 'done';
    const catTag = tk.category === 'billing' || tk.category === 'bug' ? 'tag off' : 'tag';
    const stateTag = isDone ? '<span class="tag on">已解决</span>' : '<span class="tag off">待处理</span>';
    return '<div style="padding:12px 0;border-bottom:1px solid rgba(255,255,255,.07)">'
      + '<div class="row" style="gap:8px;margin-bottom:6px">'
      + '<code>#' + tk.id + '</code>'
      + stateTag
      + '<span class="' + catTag + '">' + esc(TICKET_CAT[tk.category] || tk.category) + '</span>'
      + '<span class="muted">' + fmtTime(tk.ts) + '</span>'
      + (tk.contact ? '<span class="muted">联系：<code>' + esc(tk.contact) + '</code> <button class="ghost sm" data-act="copy" data-val="' + esc(tk.contact) + '">复制</button></span>' : '')
      + (tk.app_ver ? '<span class="muted">v' + esc(tk.app_ver) + '</span>' : '')
      + '<span class="grow"></span>'
      + '<button class="' + (isDone ? 'ghost' : 'ok') + ' sm" data-act="tk-toggle" data-id="' + tk.id + '" data-val="' + (isDone ? 'open' : 'done') + '">' + (isDone ? '重新打开' : '标为已解决') + '</button>'
      + '<button class="danger sm" data-act="tk-del" data-id="' + tk.id + '">删除</button>'
      + '</div>'
      + '<div style="white-space:pre-wrap;font-size:13.5px;line-height:1.55;margin:4px 0 8px">' + esc(tk.message) + '</div>'
      + '<div class="row" style="gap:6px">'
      + '<input id="tkn-' + tk.id + '" placeholder="处理备注（仅管理员可见）" value="' + esc(tk.admin_note || '') + '" style="flex:1;min-width:200px;padding:6px 10px;font-size:12.5px">'
      + '<button class="ghost sm" data-act="tk-note" data-id="' + tk.id + '">保存备注</button>'
      + '</div>'
      + '</div>';
  }).join('');
}

let LAST_SAMPLES_DATA = null;
const SAMPLE_STATUS_LABEL = { pending: '待审核', approved: '已通过', synced: '已同步', rejected: '已剔除' };
async function loadSamples(silent = false) {
  const box = $('#samples');
  if (!silent && !LOADED_TABS.has('samples')) box.innerHTML = '<span class="muted">加载中…</span>';
  const st = ($('#sp-filter') && $('#sp-filter').value) || 'all';
  const d = await api('samples?status=' + encodeURIComponent(st));
  LAST_SAMPLES_DATA = d;
  LOADED_TABS.add('samples');
  const s = d.summary || {};
  const gh = d.github || {};
  if ($('#b-samples')) $('#b-samples').textContent = String((s.pending || 0) + (s.approved || 0));
  if ($('#sp-counts')) $('#sp-counts').textContent = '共 ' + (s.total || 0) + ' 条 · 待审 ' + (s.pending || 0) + ' · 已通过 ' + (s.approved || 0) + ' · 已同步 ' + (s.synced || 0);
  if ($('#gh-repo') && !$('#gh-repo').value && gh.repo) $('#gh-repo').value = gh.repo;
  if ($('#gh-branch') && gh.branch) $('#gh-branch').value = gh.branch;
  if ($('#gh-token-state')) {
    $('#gh-token-state').innerHTML = gh.token_configured
      ? '<span class="tag on">GITHUB_DATASET_TOKEN 已就绪</span>'
      : '<span class="tag off">未配置 GITHUB_DATASET_TOKEN（可先导出 JSONL）</span>';
  }
  const items = d.items || [];
  if (!items.length) {
    box.innerHTML = '<span class="muted">当前筛选下还没有自愿贡献样本（用户在卡片点准/不准后勾选匿名贡献，或在设置开启后自动进入此处）</span>';
    return;
  }
  box.innerHTML = items.map((it) => {
    const tagCls = it.status === 'synced' || it.status === 'approved' ? 'tag on' : (it.status === 'rejected' ? 'tag off' : 'tag');
    const ctxTxt = (it.ctx || []).length ? '<div class="muted" style="font-size:12px;margin:3px 0">上文：' + esc((it.ctx || []).join(' ｜ ')) + '</div>' : '';
    const scTxt = (it.scripts || []).length ? '<div class="muted" style="font-size:12px;margin:3px 0">话术：' + esc((it.scripts || []).join(' / ')) + '</div>' : '';
    return '<div style="padding:11px 0;border-bottom:1px solid rgba(255,255,255,.07)">'
      + '<div class="row" style="gap:8px;margin-bottom:4px">'
      + '<code>#' + it.id + '</code>'
      + '<span class="' + tagCls + '">' + esc(SAMPLE_STATUS_LABEL[it.status] || it.status) + '</span>'
      + '<span class="tag">' + esc(it.user_verdict || 'manual') + (it.reason ? ' · ' + esc(it.reason) : '') + '</span>'
      + (it.stage ? '<span class="muted">' + esc(it.stage) + '</span>' : '')
      + '<span class="muted">' + fmtTime(it.ts) + '</span>'
      + (it.synced_path ? '<span class="muted">→ <code>' + esc(it.synced_path) + '</code></span>' : '')
      + '<span class="grow"></span>'
      + (it.status !== 'approved' && it.status !== 'synced' ? '<button class="ok sm" data-act="sp-status" data-id="' + it.id + '" data-val="approved">通过</button>' : '')
      + (it.status !== 'rejected' && it.status !== 'synced' ? '<button class="ghost sm" data-act="sp-status" data-id="' + it.id + '" data-val="rejected">剔除</button>' : '')
      + '<button class="danger sm" data-act="sp-del" data-id="' + it.id + '">删除</button>'
      + '</div>'
      + '<div style="font-size:13.5px;margin:3px 0"><b>她：</b>' + esc(it.her) + '</div>'
      + ctxTxt
      + scTxt
      + '</div>';
  }).join('');
}

async function loadChannels(silent = false) {
  const box = $('#channels');
  if (!silent && !LOADED_TABS.has('channels')) box.innerHTML = '<span class="muted">加载中…</span>';
  const d = await api('channels');
  LOADED_TABS.add('channels');
  if ($('#ch-meta')) $('#ch-meta').textContent = '视觉同图缓存：' + (d.vision_cached || 0) + ' 张';
  const items = d.items || [];
  box.innerHTML = items.map((it) => {
    const tag = it.status === 'ready'
      ? '<span class="pill ok">就绪</span>'
      : it.status === 'cooldown'
        ? '<span class="pill err">熔断中（剩 ' + it.cooldown_s + 's）</span>'
        : '<span class="pill">未配置</span>';
    const costTag = it.free ? '<span class="pill ok">免费档</span>' : '<span class="pill warn">按量付费</span>';
    const m = it.metrics;
    const stats = m && m.attempts ? '近 24 小时 ' + m.attempts + ' 次 · 成功 '
      + Math.round(m.success_rate * 100) + '% · 命中占比 ' + Math.round(m.hit_share * 100)
      + '% · 429 ' + m.rate_limited + ' 次 · 首包 P95 ' + (m.p95_headers_ms == null ? '—' : '≤ ' + m.p95_headers_ms + 'ms') : '';
    return '<div style="padding:10px 12px;border:1px solid var(--border);border-radius:10px;margin-bottom:8px;display:flex;align-items:center;gap:10px;flex-wrap:wrap">'
      + '<strong>' + esc(it.name) + '</strong>'
      + tag + costTag
      + '<span class="muted" style="font-size:12.5px">' + esc(it.role) + '</span>'
      + (stats ? '<span class="muted" style="font-size:12.5px">' + esc(stats) + '</span>' : '')
      + '</div>';
  }).join('');
}

const TAB_LOADERS = {
  users: loadUsers,
  codes: loadCodes,
  invites: loadInvites,
  orders: loadOrders,
  turns: loadTurns,
  samples: loadSamples,
  channels: loadChannels,
  tickets: loadTickets,
  errors: loadErrors,
};

async function switchTab(tab) {
  ACTIVE_TAB = tab;
  $$('#tabs .tab').forEach((el) => el.classList.toggle('active', el.dataset.tab === tab));
  Object.keys(TAB_LOADERS).forEach((k) => {
    const p = $('#pane-' + k);
    if (p) p.classList.toggle('hide', k !== tab);
  });
  // 每次切 Tab 都静默拉最新数据（已加载过则不闪白）
  try {
    await Promise.all([loadOverview(), TAB_LOADERS[tab](true)]);
  } catch (e) {
    toast('加载失败：' + (e.message || '未知错误'), 'err');
  }
}

function showCodeDrawer(boxEl, title, codes) {
  const txt = codes.join(String.fromCharCode(10));
  boxEl.classList.remove('hide');
  boxEl.innerHTML = '<div class="row"><strong>' + esc(title) + '</strong><span class="grow"></span>'
    + '<button class="sm" data-act="copy-drawer">一键复制全部</button>'
    + '<button class="ghost sm" data-act="close-drawer">收起</button></div>'
    + '<textarea readonly>' + esc(txt) + '</textarea>';
}

function setLoggedIn(on) {
  $('#app').classList.toggle('hide', !on);
  $('#gate').classList.toggle('hide', on);
  $('#key').classList.toggle('hide', on);
  $('#login').classList.toggle('hide', on);
  $('#sync-status').classList.toggle('hide', !on);
  $('#logout').classList.toggle('hide', !on);
  $('#who').textContent = on ? '已登录（关闭标签页自动退出）' : '';
  clearInterval(AUTO_TIMER);
  if (on) {
    AUTO_TIMER = setInterval(() => {
      if (!KEY || document.hidden) return;
      Promise.all([loadOverview(), TAB_LOADERS[ACTIVE_TAB](true)]).catch(() => {});
    }, 30000);
  }
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && KEY) {
    Promise.all([loadOverview(), TAB_LOADERS[ACTIVE_TAB](true)]).catch(() => {});
  }
});

async function doLogin(inputEl, btnEl) {
  const k = (inputEl.value || '').trim();
  if (!k) { toast('请先输入管理员口令', 'err'); inputEl.focus(); return; }
  $('#login-err').textContent = '';
  KEY = k;
  await runBtn(btnEl, '验证中…', async () => {
    try {
      await loadOverview(true);
      await loadUsers();
      sessionStorage.setItem('banju_admin_key', KEY);
      $('#key').value = '';
      $('#key-main').value = '';
      setLoggedIn(true);
      toast('登录成功', 'ok');
    } catch (e) {
      KEY = '';
      $('#login-err').textContent = e.message || '登录失败';
      throw e;
    }
  });
}

$('#login').onclick = () => doLogin($('#key'), $('#login'));
$('#login-main').onclick = () => doLogin($('#key-main'), $('#login-main'));
$('#key').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#login').click(); });
$('#key-main').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#login-main').click(); });

$('#logout').onclick = () => {
  KEY = '';
  LOADED_TABS.clear();
  ALL_USERS = [];
  sessionStorage.removeItem('banju_admin_key');
  setLoggedIn(false);
  toast('已退出登录');
};

$('#tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-tab]');
  if (!btn) return;
  switchTab(btn.dataset.tab);
});

$('#user-q').addEventListener('input', renderUsers);
$('#c-reload').onclick = () => runBtn($('#c-reload'), '刷新中…', async () => { await Promise.all([loadOverview(), loadCodes(true)]); toast('卡密列表已刷新', 'ok'); });
$('#i-reload').onclick = () => runBtn($('#i-reload'), '刷新中…', async () => { await Promise.all([loadOverview(), loadInvites(true)]); toast('邀请码列表已刷新', 'ok'); });
$('#o-reload').onclick = () => runBtn($('#o-reload'), '刷新中…', async () => { await Promise.all([loadOverview(), loadOrders(true)]); toast('订单列表已刷新', 'ok'); });
$('#t-reload').onclick = () => runBtn($('#t-reload'), '刷新中…', async () => { await Promise.all([loadOverview(), loadTurns(true)]); toast('反馈已刷新', 'ok'); });
$('#t-filter').onchange = () => { loadTurns(true).catch((e) => toast(e.message || '筛选失败', 'err')); };
$('#t-full').onchange = () => { loadTurns(true).catch((e) => toast(e.message || '加载失败', 'err')); };
$('#t-export').onclick = () => {
  if (!LAST_TURNS_DATA) { toast('暂无可导出的反馈数据', 'err'); return; }
  const blob = new Blob([JSON.stringify(LAST_TURNS_DATA, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'banju-feedback-report-' + new Date().toISOString().slice(0, 10) + '.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('已导出反馈 JSON 报告', 'ok');
};
$('#err-reload').onclick = () => runBtn($('#err-reload'), '刷新中…', async () => { await Promise.all([loadOverview(), loadErrors(true)]); toast('错误日志已刷新', 'ok'); });
$('#tk-reload').onclick = () => runBtn($('#tk-reload'), '刷新中…', async () => { await Promise.all([loadOverview(), loadTickets(true)]); toast('工单列表已刷新', 'ok'); });
$('#sp-reload').onclick = () => runBtn($('#sp-reload'), '刷新中…', async () => { await Promise.all([loadOverview(), loadSamples(true)]); toast('样本池已刷新', 'ok'); });
$('#ch-reload').onclick = () => runBtn($('#ch-reload'), '刷新中…', async () => { await loadChannels(true); toast('通道状态已刷新', 'ok'); });
$('#ch-probe').onclick = () => runBtn($('#ch-probe'), '测活中…', async () => {
  const res = await api('channels/probe', { method: 'POST' });
  const rows = (res.results || []).map((r) => {
    const pill = r.ok ? '<span class="pill ok">健康</span>' : '<span class="pill err">异常</span>';
    return '<div style="padding:7px 10px;border:1px solid var(--border);border-radius:8px;margin-top:6px;display:flex;align-items:center;gap:10px;font-size:13px">'
      + '<b>' + esc(r.name) + '</b>' + pill + '<span>' + esc(r.msg) + '</span>'
      + '<span class="muted" style="margin-left:auto">' + (r.ms || 0) + ' ms</span></div>';
  }).join('');
  if ($('#ch-probe-out')) $('#ch-probe-out').innerHTML = rows;
  await loadChannels(true);
  toast('全通道测活完成', 'ok');
});
$('#sp-filter').onchange = () => { loadSamples(true).catch((e) => toast(e.message || '筛选失败', 'err')); };
$('#gh-save').onclick = () => runBtn($('#gh-save'), '保存中…', async () => {
  await api('samples', {
    method: 'PATCH',
    body: JSON.stringify({
      action: 'config',
      repo: $('#gh-repo').value.trim(),
      branch: $('#gh-branch').value.trim() || 'main',
    }),
  });
  toast('私有 GitHub 仓库配置已保存', 'ok');
});
$('#sp-sync').onclick = () => runBtn($('#sp-sync'), '同步中…', async () => {
  const res = await api('samples/sync-github', {
    method: 'POST',
    body: JSON.stringify({
      repo: $('#gh-repo').value.trim(),
      branch: $('#gh-branch').value.trim() || 'main',
      approved_only: Boolean($('#sp-approved-only') && $('#sp-approved-only').checked),
    }),
  });
  await Promise.all([loadOverview(), loadSamples(true)]);
  toast(res.synced ? ('已同步 ' + res.synced + ' 条样本到 ' + res.repo + ' (' + res.path + ')') : (res.message || '没有待同步样本'), 'ok');
});
$('#sp-export').onclick = () => {
  if (!LAST_SAMPLES_DATA || !(LAST_SAMPLES_DATA.items || []).length) { toast('暂无可导出的脱敏样本', 'err'); return; }
  const lines = (LAST_SAMPLES_DATA.items || [])
    .filter((x) => x.status !== 'rejected')
    .map((x) => JSON.stringify({ ts: x.ts, her: x.her, ctx: x.ctx, verdict: x.verdict, scripts: x.scripts, user_verdict: x.user_verdict, reason: x.reason, chosen: x.chosen, stage: x.stage }));
  const blob = new Blob([lines.join(String.fromCharCode(10)) + String.fromCharCode(10)], { type: 'application/x-ndjson' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'banju-samples-' + new Date().toISOString().slice(0, 10) + '.jsonl';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast('已导出脱敏 JSONL 样本集', 'ok');
};
$('#tk-filter').onchange = () => { loadTickets(true).catch((e) => toast(e.message || '筛选失败', 'err')); };
$('#sup-save').onclick = () => runBtn($('#sup-save'), '保存中…', async () => {
  await api('support', {
    method: 'PATCH',
    body: JSON.stringify({
      email: $('#sup-email').value.trim(),
      hours: $('#sup-hours').value.trim(),
      wechat: $('#sup-wechat').value.trim(),
      notice: $('#sup-notice').value.trim(),
    }),
  });
  toast('客服配置已更新，全站即时生效', 'ok');
});

$('#err-test').onclick = () => runBtn($('#err-test'), '发送中…', async () => {
  await api('errors/test', { method: 'POST' });
  await Promise.all([loadOverview(), loadErrors(true)]);
  toast('已写入一条测试错误', 'ok');
});

$('#create').onclick = () => runBtn($('#create'), '创建中…', async () => {
  const name = $('#n-name').value.trim();
  if (!name) throw new Error('请填写客户名字或备注');
  const rawDays = $('#n-days').value.trim();
  const d = await api('users', { method: 'POST', body: JSON.stringify({
    name,
    quota_daily: Number($('#n-quota').value) || 50,
    days: rawDays === '0' ? 0 : (Number(rawDays) || 30),
    plan: $('#n-plan').value,
  }) });
  $('#n-name').value = '';
  const box = $('#created');
  box.classList.remove('hide');
  box.innerHTML = '<div class="row"><span>已创建 <b>' + esc(d.name) + '</b>，账号码：<code>' + esc(d.token) + '</code></span>'
    + '<button class="sm" data-act="copy" data-val="' + esc(d.token) + '">复制账号码</button>'
    + '<button class="ghost sm" data-act="close-drawer">收起</button></div>';
  await Promise.all([loadOverview(), loadUsers()]);
  toast('账号创建成功，列表已自动更新', 'ok');
});

$('#c-gen').onclick = () => runBtn($('#c-gen'), '生成中…', async () => {
  const d = await api('codes', { method: 'POST', body: JSON.stringify({ plan: $('#c-plan').value, n: Number($('#c-n').value) || 10 }) });
  showCodeDrawer($('#c-out'), '已生成 ' + d.count + ' 张卡密', d.codes || []);
  await Promise.all([loadOverview(), loadCodes(true)]);
  toast('已生成 ' + d.count + ' 张卡密', 'ok');
});

$('#i-gen').onclick = () => runBtn($('#i-gen'), '生成中…', async () => {
  const d = await api('invites', { method: 'POST', body: JSON.stringify({
    n: Number($('#i-n').value) || 5,
    quota_daily: Number($('#i-quota').value) || 0,
    days: Number($('#i-days').value) || 0,
    max_uses: Number($('#i-uses').value) || 1,
    valid_days: Number($('#i-valid').value) || 0,
  }) });
  showCodeDrawer($('#i-out'), '已生成 ' + (d.codes ? d.codes.length : 0) + ' 条邀请码', d.codes || []);
  await Promise.all([loadOverview(), loadInvites(true)]);
  toast('邀请码生成成功', 'ok');
});

// 统一事件委托：零 inline onclick，每个按钮自带加载态、错误捕获、两步确认
document.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;
  const id = Number(btn.dataset.id || 0);
  const val = btn.dataset.val || '';

  if (act === 'copy') { copyText(val, val); return; }
  if (act === 'close-drawer') { const box = btn.closest('.output-box'); if (box) box.classList.add('hide'); return; }
  if (act === 'copy-drawer') {
    const box = btn.closest('.output-box');
    const ta = box && box.querySelector('textarea');
    if (ta) copyText(ta.value, '全部内容');
    return;
  }

  if (act === 'extend') {
    const d = Number(($('#d' + id) || {}).value) || 30;
    const body = { id, add_days: d };
    if ((($('#p' + id) || {}).value) === 'trial') body.plan = 'month';
    runBtn(btn, '处理中…', async () => {
      await api('users', { method: 'PATCH', body: JSON.stringify(body) });
      await Promise.all([loadOverview(), loadUsers()]);
      toast('已增加 ' + d + ' 天', 'ok');
    });
    return;
  }

  if (act === 'bump') {
    const n = Number(($('#q' + id) || {}).value) || 30;
    const body = { id, add_quota: n };
    if ((($('#p' + id) || {}).value) === 'trial') body.plan = 'month';
    runBtn(btn, '处理中…', async () => {
      await api('users', { method: 'PATCH', body: JSON.stringify(body) });
      await Promise.all([loadOverview(), loadUsers()]);
      toast('每日额度已 +' + n + ' 次', 'ok');
    });
    return;
  }

  if (act === 'toggle') {
    const dis = val === '1';
    runBtn(btn, '处理中…', async () => {
      await api('users', { method: 'PATCH', body: JSON.stringify({ id, disabled: dis }) });
      await Promise.all([loadOverview(), loadUsers()]);
      toast(dis ? '已停用该账号' : '已重新启用', 'ok');
    });
    return;
  }

  if (act === 'remove') {
    if (!needConfirm(btn, '确认删除？')) return;
    runBtn(btn, '删除中…', async () => {
      await api('users', { method: 'DELETE', body: JSON.stringify({ id }) });
      await Promise.all([loadOverview(), loadUsers()]);
      toast('已删除客户', 'ok');
    });
    return;
  }

  if (act === 'revoke') {
    if (!needConfirm(btn, '确认作废？')) return;
    runBtn(btn, '作废中…', async () => {
      await api('invites', { method: 'PATCH', body: JSON.stringify({ code: val }) });
      await Promise.all([loadOverview(), loadInvites(true)]);
      toast('邀请码已作废', 'ok');
    });
    return;
  }

  if (act === 'paid') {
    if (!needConfirm(btn, '确认开通？')) return;
    runBtn(btn, '开通中…', async () => {
      await api('orders', { method: 'PATCH', body: JSON.stringify({ id }) });
      await Promise.all([loadOrders(true), loadUsers(), loadOverview()]);
      toast('订单已标记收款并开通', 'ok');
    });
    return;
  }

  if (act === 'clear-errors') {
    if (!needConfirm(btn, '确认清空？')) return;
    runBtn(btn, '清空中…', async () => {
      await api('errors', { method: 'DELETE' });
      await Promise.all([loadErrors(true), loadOverview()]);
      toast('错误日志已清空', 'ok');
    });
    return;
  }

  if (act === 'tk-toggle') {
    const nextStatus = val === 'done' ? 'done' : 'open';
    runBtn(btn, '处理中…', async () => {
      await api('tickets', { method: 'PATCH', body: JSON.stringify({ id, status: nextStatus }) });
      await Promise.all([loadTickets(true), loadOverview()]);
      toast(nextStatus === 'done' ? '已标为已解决' : '已重新打开工单', 'ok');
    });
    return;
  }

  if (act === 'tk-note') {
    const note = (($('#tkn-' + id) || {}).value || '').trim();
    runBtn(btn, '保存中…', async () => {
      await api('tickets', { method: 'PATCH', body: JSON.stringify({ id, admin_note: note }) });
      toast('工单备注已保存', 'ok');
    });
    return;
  }

  if (act === 'tk-del') {
    if (!needConfirm(btn, '确认删除？')) return;
    runBtn(btn, '删除中…', async () => {
      await api('tickets', { method: 'DELETE', body: JSON.stringify({ id }) });
      await Promise.all([loadTickets(true), loadOverview()]);
      toast('已删除该工单', 'ok');
    });
    return;
  }

  if (act === 'sp-status') {
    runBtn(btn, '更新中…', async () => {
      await api('samples', { method: 'PATCH', body: JSON.stringify({ id, status: val }) });
      await Promise.all([loadSamples(true), loadOverview()]);
      toast(val === 'approved' ? '已审核通过' : '已剔除该样本', 'ok');
    });
    return;
  }

  if (act === 'sp-del') {
    if (!needConfirm(btn, '确认删除？')) return;
    runBtn(btn, '删除中…', async () => {
      await api('samples', { method: 'PATCH', body: JSON.stringify({ id, action: 'delete' }) });
      await Promise.all([loadSamples(true), loadOverview()]);
      toast('已删除该样本', 'ok');
    });
    return;
  }
});

document.addEventListener('change', (e) => {
  const sel = e.target.closest('select[data-act="plan"]');
  if (!sel) return;
  const id = Number(sel.dataset.id || 0);
  const plan = sel.value;
  sel.disabled = true;
  api('users', { method: 'PATCH', body: JSON.stringify({ id, plan }) })
    .then(async () => {
      await Promise.all([loadOverview(), loadUsers()]);
      toast('套餐已更新', 'ok');
    })
    .catch((err) => {
      toast('修改套餐失败：' + (err.message || '未知错误'), 'err');
      loadUsers().catch(() => {});
    })
    .finally(() => { sel.disabled = false; });
});

(async () => {
  if (!KEY) { setLoggedIn(false); return; }
  try {
    await loadOverview(true);
    await loadUsers();
    setLoggedIn(true);
  } catch {
    KEY = '';
    sessionStorage.removeItem('banju_admin_key');
    setLoggedIn(false);
  }
})();
</script>
</body></html>`;

// 账号页面：登录 / 注册 / 忘记密码
//
// 一个页面三个 tab，登录成功后显示账号码（bj_xxx），客户直接把它填进 App 设置。
// 没有前端构建步骤——就是一段 HTML + 原生 JS，部署即生效。

export const ACCOUNT_HTML = `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>半句 · 登录</title>
<style>
  :root{color-scheme:dark}
  *{box-sizing:border-box}
  body{margin:0;min-height:100dvh;background:radial-gradient(900px 480px at 70% -10%,#16203a,transparent 60%),#0b0c10;
       color:#e9ecf3;font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;
       display:grid;place-items:center;padding:24px}
  .card{width:min(420px,100%);background:rgba(18,21,29,.86);border:1px solid #232838;border-radius:18px;padding:26px 24px;
        box-shadow:0 18px 60px rgba(0,0,0,.5);backdrop-filter:blur(12px)}
  h1{font-size:19px;margin:0 0 2px}
  .sub{color:#8b93a6;font-size:13px;margin-bottom:20px}
  .tabs{display:flex;gap:6px;background:#0f1219;border:1px solid #1e2432;border-radius:12px;padding:4px;margin-bottom:18px}
  .tabs button{flex:1;background:transparent;border:0;color:#98a0b0;padding:9px 6px;border-radius:9px;font:inherit;cursor:pointer}
  .tabs button.on{background:#1b2233;color:#e9ecf3}
  label{display:block;font-size:12.5px;color:#8b93a6;margin:12px 0 6px}
  input{width:100%;background:#12151f;border:1px solid #2a3040;border-radius:10px;padding:12px 13px;color:#e9ecf3;font:inherit;outline:none}
  input:focus{border-color:#5b74ff;box-shadow:0 0 0 3px rgba(91,116,255,.15)}
  .btn{width:100%;margin-top:18px;background:#5b74ff;border:0;border-radius:11px;padding:12px;color:#fff;font:inherit;font-weight:600;cursor:pointer}
  .btn:disabled{opacity:.55;cursor:default}
  .btn.ghost{background:transparent;border:1px solid #2a3040;color:#c9d1e2;font-weight:400}
  .msg{margin-top:14px;font-size:13.5px;min-height:20px}
  .msg.err{color:#ff9aa7}
  .msg.ok{color:#6ee7a8}
  .hint{color:#6b7383;font-size:12.5px;margin-top:14px}
  .code{display:flex;gap:8px;align-items:center;background:#0f1219;border:1px dashed #33406b;border-radius:10px;padding:10px 12px;margin-top:12px}
  .code code{flex:1;font-size:13px;color:#9fb0ff;word-break:break-all}
  .code button{background:#1b2233;border:1px solid #2a3040;color:#c9d1e2;border-radius:8px;padding:6px 10px;font:inherit;cursor:pointer}
  .hidden{display:none}
  a{color:#8fa2ff}
</style></head>
<body>
<div class="card">
  <h1>半句</h1>
  <div class="sub">她说半句，你接下半句</div>

  <div class="tabs" id="tabs">
    <button data-tab="login" class="on">登录</button>
    <button data-tab="reg">注册</button>
    <button data-tab="forgot">忘记密码</button>
  </div>

  <!-- 登录 -->
  <form id="pane-login">
    <label>邮箱</label>
    <input id="l-email" type="email" autocomplete="username" placeholder="you@example.com">
    <label>密码</label>
    <input id="l-pass" type="password" autocomplete="current-password" placeholder="至少 8 位">
    <button class="btn" type="submit" id="l-btn">登录</button>
    <div class="msg" id="l-msg"></div>
  </form>

  <!-- 注册 -->
  <form id="pane-reg" class="hidden">
    <label>邮箱</label>
    <input id="r-email" type="email" autocomplete="email" placeholder="you@example.com">
    <label>密码</label>
    <input id="r-pass" type="password" autocomplete="new-password" placeholder="至少 8 位">
    <button class="btn" type="submit" id="r-btn">注册</button>
    <div class="msg" id="r-msg"></div>
    <div class="hint">注册后会发一封验证邮件，点里面链接才能登录。</div>
  </form>

  <!-- 忘记密码 -->
  <form id="pane-forgot" class="hidden">
    <label>注册邮箱</label>
    <input id="f-email" type="email" autocomplete="email" placeholder="you@example.com">
    <button class="btn" type="submit" id="f-btn">发重置链接</button>
    <div class="msg" id="f-msg"></div>
    <div class="hint">链接 30 分钟内有效，用过一次就失效。</div>
  </form>

  <!-- 设置新密码（从邮件链接进来） -->
  <form id="pane-reset" class="hidden">
    <div class="sub" style="margin-bottom:8px">给 <b id="reset-mail">这个邮箱</b> 设置新密码</div>
    <label>新密码</label>
    <input id="reset-pass" type="password" autocomplete="new-password" placeholder="至少 8 位">
    <label>再输一次</label>
    <input id="reset-pass2" type="password" autocomplete="new-password" placeholder="再输一次">
    <button class="btn" type="submit" id="reset-btn">保存新密码</button>
    <div class="msg" id="reset-msg"></div>
  </form>

  <!-- 登录成功 -->
  <div id="pane-done" class="hidden">
    <div class="msg ok" id="d-hello"></div>
    <label>你的账号码</label>
    <div class="code"><code id="d-code">—</code><button id="d-copy" type="button">复制</button></div>
    <div class="hint">把它填进 App 的「设置 → 账号码」，额度就按这个账号算。</div>
    <button class="btn ghost" id="d-relay" type="button">打开半句</button>
    <button class="btn ghost" id="d-out" type="button">退出登录</button>
  </div>
</div>

<script>
const $ = (s) => document.querySelector(s);
const SITE = location.origin.includes('workers.dev')
  ? 'https://banju.example.com'
  : location.origin;

const RESET_TOKEN = new URLSearchParams(location.search).get('reset') || '';

function showReset() {
  ['login', 'reg', 'forgot'].forEach((n) => $('#pane-' + n).classList.add('hidden'));
  $('#tabs').classList.add('hidden');
  $('#pane-reset').classList.remove('hidden');
}

$('#pane-reset').onsubmit = async (e) => {
  e.preventDefault();
  const p1 = $('#reset-pass').value;
  const p2 = $('#reset-pass2').value;
  if (p1.length < 8) { say($('#reset-msg'), '密码至少 8 位', false); return; }
  if (p1 !== p2) { say($('#reset-msg'), '两次输入不一样', false); return; }
  const btn = $('#reset-btn');
  btn.disabled = true;
  say($('#reset-msg'), '保存中…', true);
  const { ok, data } = await post('/api/auth/reset', { token: RESET_TOKEN, password: p1 });
  btn.disabled = false;
  if (!ok) { say($('#reset-msg'), data.error || '保存失败', false); return; }
  say($('#reset-msg'), '改好了，回登录页登录', true);
  history.replaceState(null, '', '/account');
  setTimeout(() => location.href = '/account?reset-done=1', 900);
};

function tab(name) {
  ['login', 'reg', 'forgot'].forEach((n) => {
    $('#pane-' + n).classList.toggle('hidden', n !== name);
  });
  [...$('#tabs').children].forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
}
$('#tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (b) tab(b.dataset.tab);
});

function say(el, text, ok) {
  el.textContent = text || '';
  el.className = 'msg ' + (text ? (ok ? 'ok' : 'err') : '');
}

async function post(path, body) {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

$('#pane-login').onsubmit = async (e) => {
  e.preventDefault();
  const btn = $('#l-btn');
  btn.disabled = true;
  say($('#l-msg'), '登录中…', true);
  const { ok, data } = await post('/api/auth/login', {
    email: $('#l-email').value, password: $('#l-pass').value,
  });
  btn.disabled = false;
  if (!ok) { say($('#l-msg'), data.error || '登录失败', false); return; }
  localStorage.setItem('banju_session', data.session);
  showDone(data);
};

$('#pane-reg').onsubmit = async (e) => {
  e.preventDefault();
  const btn = $('#r-btn');
  btn.disabled = true;
  say($('#r-msg'), '提交中…', true);
  const { ok, data } = await post('/api/auth/register', {
    email: $('#r-email').value, password: $('#r-pass').value,
  });
  btn.disabled = false;
  if (!ok) { say($('#r-msg'), data.error || '注册失败', false); return; }
  if (data.mail_sent) {
    say($('#r-msg'), '注册成功，去邮箱点验证链接（记得看垃圾箱）', true);
  } else if (data.verify_url) {
    say($('#r-msg'), '', true);
    $('#r-msg').innerHTML = '注册成功。邮箱服务还没配，先点这里验证：<br>'
      + '<a href="' + data.verify_url + '">立即验证邮箱</a>';
  } else {
    say($('#r-msg'), '注册成功，但验证邮件没发出去，请联系管理员', false);
  }
};

$('#pane-forgot').onsubmit = async (e) => {
  e.preventDefault();
  const btn = $('#f-btn');
  btn.disabled = true;
  say($('#f-msg'), '提交中…', true);
  const { ok, data } = await post('/api/auth/forgot', { email: $('#f-email').value });
  btn.disabled = false;
  if (!ok) { say($('#f-msg'), data.error || '提交失败', false); return; }
  if (data.mail_sent) say($('#f-msg'), '如果这个邮箱注册过，重置链接已经发出', true);
  else if (data.reset_url) {
    $('#f-msg').innerHTML = '邮箱服务还没配，先点这里重置：<br><a href="' + data.reset_url + '">设置新密码</a>';
  } else say($('#f-msg'), '如果这个邮箱注册过，重置链接已经发出', true);
};

function showDone(d) {
  ['login', 'reg', 'forgot'].forEach((n) => $('#pane-' + n).classList.add('hidden'));
  $('#tabs').classList.add('hidden');
  $('#pane-done').classList.remove('hidden');
  $('#d-hello').textContent = (d.name || d.email) + '，已登录（' + (d.plan || '') + ' · 每天 ' + (d.quota_daily || 0) + ' 次）';
  $('#d-code').textContent = d.code || '—';
}

$('#d-copy').onclick = async () => {
  const t = $('#d-code').textContent;
  try { await navigator.clipboard.writeText(t); $('#d-copy').textContent = '已复制'; }
  catch { $('#d-copy').textContent = '复制失败'; }
  setTimeout(() => { $('#d-copy').textContent = '复制'; }, 1500);
};
$('#d-relay').onclick = () => { location.href = SITE; };
$('#d-out').onclick = async () => {
  const s = localStorage.getItem('banju_session');
  if (s) await fetch('/api/auth/logout', { method: 'POST', headers: { authorization: 'Bearer ' + s } });
  localStorage.removeItem('banju_session');
  location.reload();
};

if (RESET_TOKEN) { showReset(); }

// 已登录就直接显示
(async () => {
  if (RESET_TOKEN) return;
  const s = localStorage.getItem('banju_session');
  if (!s) return;
  const r = await fetch('/api/auth/me', { headers: { authorization: 'Bearer ' + s } });
  if (!r.ok) { localStorage.removeItem('banju_session'); return; }
  const d = await r.json();
  showDone({ name: d.email, email: d.email, plan: d.plan, quota_daily: d.quota_daily, code: d.code });
})();
</script>
</body></html>`;

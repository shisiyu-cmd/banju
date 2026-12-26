// 启动失败时把原因**画在屏幕上**。
//
// 为什么放在 index.html 里：如果 JS 包本身加载失败、或者在模块求值阶段就抛错，
// React 根本没机会渲染，用户看到的就是一片黑 —— 在手机上你既看不到控制台，
// 也没法打开设置去导出日志。这段是唯一还在跑的东西，所以由它来报信。
(function () {
  var shown = false;
  function show(text) {
    if (shown) return;
    shown = true;
    var d = document.createElement("pre");
    d.id = "__boot_error";
    d.style.cssText = [
      "position:fixed", "inset:0", "z-index:99999", "margin:0", "padding:16px",
      "background:#1a0d10", "color:#ff9b9b", "font:12px/1.5 monospace",
      "white-space:pre-wrap", "word-break:break-word", "overflow:auto",
      "-webkit-user-select:text", "user-select:text"
    ].join(";");
    d.textContent = "半句启动失败\n\n" + text +
      "\n\n（这段文字可以长按复制）";
    document.body.appendChild(d);
  }
  function mounted() {
    var root = document.getElementById("root");
    return !!(root && root.childElementCount > 0);
  }
  function sameOrigin(url) {
    try {
      return new URL(url, location.href).origin === location.origin;
    } catch (_) {
      return false;
    }
  }
  window.addEventListener("error", function (e) {
    var t = e.target;
    if (t && (t.tagName === "SCRIPT" || t.tagName === "LINK")) {
      // 第三方脚本（Turnstile 之类）加载失败不该把整个应用画成红的：
      // 业务侧自己有降级（验证码不带 token 也能发）。
      if (!sameOrigin(t.src || t.href || "")) return;
      show("资源加载失败：" + (t.src || t.href));
      return;
    }
    // 已经渲染出界面之后再抛的错，交给应用自己的错误提示，
    // 不要整屏盖住用户正在看的东西。
    if (mounted()) {
      try { console.error(e.message, e.filename, e.lineno); } catch (_) {}
      return;
    }
    var err = e.error;
        var extra = err && err.stack ? "\n\n" + err.stack : "";
        show((e.message || "未知错误") + "\ncol=" + (e.colno || "?") + (e.filename ? "\n" + e.filename + ":" + e.lineno : "") + extra);
  }, true);
  window.addEventListener("unhandledrejection", function (e) {
    if (mounted()) {
      try { console.error("unhandledrejection", e.reason); } catch (_) {}
      return;
    }
    var r = e.reason;
    show("未处理的异常：" + (r && (r.stack || r.message) || r));
  });
  // React 挂载的守夜人：4 秒还没内容就报到
  setTimeout(function () {
    var root = document.getElementById("root");
    if (root && root.childElementCount === 0) {
      show("4 秒了还没渲染出内容。\nUA: " + navigator.userAgent +
           "\norigin: " + location.origin + "\nindexedDB: " + (typeof indexedDB) +
           "\nserviceWorker: " + (navigator.serviceWorker ? "有" : "无"));
    }
  }, 4000);
})();

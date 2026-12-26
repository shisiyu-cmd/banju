/**
 * PC 微信无侵入贴边伴侣桥接（Windows Win32/UIA + macOS AppleScript/System Events）。
 * 零注入 / 零 Hook / 零协议读取：
 *   1. 跟踪 PC 微信主窗口位置，让半句自动吸附在微信右侧；
 *   2. 只读获取当前聊天栏标题，第一时间过滤群聊 / 公众号 / 服务号 / 企业微信联系人；
 *   3. 复制回复后把系统焦点温和交还给微信窗口（绝不自动发送）。
 */

const { spawn, execFile } = require("node:child_process");

const MAC_BOUNDS_SCRIPT = `
tell application "System Events"
  if not (exists process "WeChat") then return "NOT_RUNNING"
  tell process "WeChat"
    if (count of windows) is 0 then return "NO_WINDOW"
    set w to front window
    set p to position of w
    set s to size of w
    set isFront to frontmost
    set isMin to false
    try
      set isMin to value of attribute "AXMinimized" of w
    end try
    return (item 1 of p as text) & "," & (item 2 of p as text) & "," & (item 1 of s as text) & "," & (item 2 of s as text) & "," & (isMin as text) & "," & (isFront as text)
  end tell
end tell
`;

const MAC_INSPECT_SCRIPT = `
tell application "System Events"
  if not (exists process "WeChat") then return "NOT_RUNNING"
  tell process "WeChat"
    if (count of windows) is 0 then return "NO_WINDOW"
    set w to front window
    set p to position of w
    set s to size of w
    set wx to item 1 of p
    set wy to item 2 of p
    set ww to item 1 of s
    set wh to item 2 of s
    set isMin to false
    try
      set isMin to value of attribute "AXMinimized" of w
    end try
    set hdr to ""
    try
      set minX to wx + (ww * 0.28)
      set maxX to wx + ww - 80
      set maxY to wy + 86
      set bestX to 999999
      repeat with el in (entire contents of w)
        try
          set r to role of el
          if r is "AXStaticText" or r is "AXButton" then
            set txt to ""
            try
              set txt to value of el as text
            end try
            if txt is "" or txt is "missing value" then
              try
                set txt to title of el as text
              end try
            end if
            if txt is not "" and txt is not "missing value" and (length of txt) <= 48 then
              set ep to position of el
              set ex to item 1 of ep
              set ey to item 2 of ep
              if ey >= (wy + 4) and ey <= maxY and ex >= minX and ex <= maxX and ex < bestX then
                if txt is not "微信" and txt is not "搜索" and txt is not "发起群聊" and txt is not "聊天信息" then
                  set bestX to ex
                  set hdr to txt
                end if
              end if
            end if
          end if
        end try
      end repeat
    end try
    return (wx as text) & "|" & (wy as text) & "|" & (ww as text) & "|" & (wh as text) & "|" & (isMin as text) & "|" & hdr
  end tell
end tell
`;

const MAC_FOCUS_SCRIPT = `
tell application "WeChat" to activate
return "OK"
`;

function runOsaScript(script, timeoutMs = 2400) {
  return new Promise((resolve) => {
    execFile("osascript", ["-e", script], { timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) {
        const msg = String(stderr || err.message || "");
        const permDenied = /not allowed assistive|1719|1002|accessibility|辅助功能/i.test(msg);
        resolve({ ok: false, permDenied, stderr: msg });
        return;
      }
      resolve({ ok: true, out: String(stdout || "").trim() });
    });
  });
}

const PS_BRIDGE_SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @"
using System;
using System.Text;
using System.Runtime.InteropServices;

public class BanjuWin32 {
  [StructLayout(LayoutKind.Sequential)]
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
}
"@
Add-Type -AssemblyName UIAutomationClient | Out-Null
Add-Type -AssemblyName UIAutomationTypes | Out-Null

function Find-WeChatWindow {
  $pids = New-Object System.Collections.Generic.HashSet[uint32]
  foreach ($name in @('WeChat', 'Weixin')) {
    foreach ($p in (Get-Process -Name $name -ErrorAction SilentlyContinue)) {
      [void]$pids.Add([uint32]$p.Id)
    }
  }
  if ($pids.Count -eq 0) { return $null }

  $script:best = $null
  $script:bestArea = 0
  $cb = [BanjuWin32+EnumWindowsProc]{
    param($hWnd, $lParam)
    if (-not [BanjuWin32]::IsWindowVisible($hWnd)) { return $true }
    $wpid = [uint32]0
    [void][BanjuWin32]::GetWindowThreadProcessId($hWnd, [ref]$wpid)
    if (-not $pids.Contains($wpid)) { return $true }
    $rect = New-Object BanjuWin32+RECT
    if (-not [BanjuWin32]::GetWindowRect($hWnd, [ref]$rect)) { return $true }
    $w = $rect.Right - $rect.Left
    $h = $rect.Bottom - $rect.Top
    if ($w -lt 480 -or $h -lt 360) { return $true }
    $sb = New-Object System.Text.StringBuilder 128
    [void][BanjuWin32]::GetClassName($hWnd, $sb, 128)
    $cls = $sb.ToString()
    $bonus = if ($cls -eq 'WeChatMainWndForPC' -or $cls -like 'Qt*QWindowIcon') { 10000000 } else { 0 }
    $area = ($w * $h) + $bonus
    if ($area -gt $script:bestArea) {
      $script:bestArea = $area
      $fg = [BanjuWin32]::GetForegroundWindow()
      $script:best = @{
        found = $true
        hwnd = $hWnd.ToInt64()
        left = $rect.Left
        top = $rect.Top
        right = $rect.Right
        bottom = $rect.Bottom
        width = $w
        height = $h
        minimized = [BanjuWin32]::IsIconic($hWnd)
        active = ($fg -eq $hWnd)
        className = $cls
      }
    }
    return $true
  }
  [void][BanjuWin32]::EnumWindows($cb, [IntPtr]::Zero)
  return $script:best
}

function Read-WeChatHeader($w) {
  if ($null -eq $w -or $w.minimized) { return '' }
  try {
    $root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$w.hwnd)
    if ($null -eq $root) { return '' }
    $cond = New-Object System.Windows.Automation.OrCondition(
      (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text)),
      (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button))
    )
    $els = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond)
    $minX = $w.left + [Math]::Min(260, [int]($w.width * 0.28))
    $maxX = $w.right - 90
    $maxY = $w.top + 86
    $bestName = ''
    $bestX = 999999
    $limit = [Math]::Min($els.Count, 260)
    for ($i = 0; $i -lt $limit; $i++) {
      $el = $els.Item($i)
      $name = $el.Current.Name
      if ([string]::IsNullOrWhiteSpace($name)) { continue }
      $name = $name.Trim()
      if ($name.Length -lt 1 -or $name.Length -gt 48) { continue }
      if ($name -match '^(最小化|最大化|关闭|置顶|取消置顶|搜索|聊天信息|更多|发送|语音|视频|发起群聊|微信)$') { continue }
      $r = $el.Current.BoundingRectangle
      if ($r.IsEmpty) { continue }
      if ($r.Top -ge ($w.top + 4) -and $r.Bottom -le $maxY -and $r.Left -ge $minX -and $r.Left -le $maxX) {
        if ($r.Left -lt $bestX) {
          $bestX = $r.Left
          $bestName = $name
        }
      }
    }
    return $bestName
  } catch {
    return ''
  }
}

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
while (($line = [Console]::In.ReadLine()) -ne $null) {
  $cmd = $line.Trim()
  if ($cmd -eq 'exit') { break }
  try {
    if ($cmd -eq 'bounds') {
      $w = Find-WeChatWindow
      if ($null -eq $w) {
        Write-Output '{"found":false}'
      } else {
        Write-Output ($w | ConvertTo-Json -Compress)
      }
    } elseif ($cmd -eq 'inspect') {
      $w = Find-WeChatWindow
      if ($null -eq $w) {
        Write-Output '{"found":false}'
      } else {
        $w.header = Read-WeChatHeader $w
        Write-Output ($w | ConvertTo-Json -Compress)
      }
    } elseif ($cmd -eq 'focus') {
      $w = Find-WeChatWindow
      if ($null -ne $w -and -not $w.minimized) {
        [void][BanjuWin32]::SetForegroundWindow([IntPtr]$w.hwnd)
        Write-Output '{"ok":true}'
      } else {
        Write-Output '{"ok":false}'
      }
    } else {
      Write-Output '{"found":false}'
    }
  } catch {
    Write-Output '{"found":false}'
  }
}
`;

class WeChatDockBridge {
  constructor() {
    this.proc = null;
    this.buf = "";
    this.queue = [];
    this.busy = false;
  }

  isSupported() {
    return process.platform === "win32" || process.platform === "darwin";
  }

  async macBounds() {
    const r = await runOsaScript(MAC_BOUNDS_SCRIPT, 1600);
    if (!r.ok) {
      return {
        found: false,
        permissionRequired: r.permDenied ? "accessibility" : undefined,
      };
    }
    if (!r.out || r.out === "NOT_RUNNING" || r.out === "NO_WINDOW") return { found: false };
    const parts = r.out.split(",");
    if (parts.length < 4) return { found: false };
    const left = Number(parts[0]);
    const top = Number(parts[1]);
    const width = Number(parts[2]);
    const height = Number(parts[3]);
    if (!Number.isFinite(left) || !Number.isFinite(width) || width < 360 || height < 300) {
      return { found: false };
    }
    return {
      found: true,
      coords: "dip",
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      minimized: parts[4] === "true",
      active: parts[5] === "true",
    };
  }

  async macInspect() {
    const r = await runOsaScript(MAC_INSPECT_SCRIPT, 3200);
    if (!r.ok) {
      return {
        found: false,
        permissionRequired: r.permDenied ? "accessibility" : undefined,
      };
    }
    if (!r.out || r.out === "NOT_RUNNING" || r.out === "NO_WINDOW") return { found: false };
    const parts = r.out.split("|");
    if (parts.length < 5) return { found: false };
    const left = Number(parts[0]);
    const top = Number(parts[1]);
    const width = Number(parts[2]);
    const height = Number(parts[3]);
    if (!Number.isFinite(left) || !Number.isFinite(width) || width < 360 || height < 300) {
      return { found: false };
    }
    return {
      found: true,
      coords: "dip",
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      minimized: parts[4] === "true",
      header: parts.slice(5).join("|").trim(),
    };
  }

  async macFocus() {
    const r = await runOsaScript(MAC_FOCUS_SCRIPT, 1200);
    return { ok: r.ok };
  }

  ensureProc() {
    if (!this.isSupported()) return null;
    if (this.proc && !this.proc.killed) return this.proc;
    try {
      const encoded = Buffer.from(PS_BRIDGE_SCRIPT, "utf16le").toString("base64");
      const child = spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", encoded],
        { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] },
      );
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        this.buf += chunk;
        let idx;
        while ((idx = this.buf.indexOf("\n")) >= 0) {
          const line = this.buf.slice(0, idx).trim();
          this.buf = this.buf.slice(idx + 1);
          const pending = this.queue.shift();
          if (pending) {
            clearTimeout(pending.timer);
            try {
              pending.resolve(JSON.parse(line));
            } catch {
              pending.resolve({ found: false });
            }
          }
        }
      });
      child.on("exit", () => {
        this.proc = null;
        this.buf = "";
        while (this.queue.length) {
          const p = this.queue.shift();
          clearTimeout(p.timer);
          p.resolve({ found: false });
        }
      });
      this.proc = child;
      return child;
    } catch {
      return null;
    }
  }

  request(cmd, timeoutMs = 2400) {
    if (!this.isSupported()) return Promise.resolve({ found: false, supported: false });
    const child = this.ensureProc();
    if (!child || !child.stdin.writable) return Promise.resolve({ found: false });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const i = this.queue.findIndex((q) => q.timer === timer);
        if (i >= 0) this.queue.splice(i, 1);
        resolve({ found: false, timeout: true });
      }, timeoutMs);
      this.queue.push({ resolve, timer });
      try {
        child.stdin.write(`${cmd}\n`);
      } catch {
        clearTimeout(timer);
        this.queue.pop();
        resolve({ found: false });
      }
    });
  }

  getBounds() {
    if (process.platform === "darwin") return this.macBounds();
    return this.request("bounds", 1500);
  }

  inspectWithHeader() {
    if (process.platform === "darwin") return this.macInspect();
    return this.request("inspect", 2600);
  }

  focusWeChat() {
    if (process.platform === "darwin") return this.macFocus();
    return this.request("focus", 1200);
  }

  dispose() {
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.stdin.write("exit\n");
      } catch {
        /* ignore */
      }
      try {
        this.proc.kill();
      } catch {
        /* ignore */
      }
    }
    this.proc = null;
  }
}

module.exports = { WeChatDockBridge };

# -*- coding: utf-8 -*-
"""APK 静态侦察：不解包 dex，只做结构与字符串层面的取证。

用法：
    python -X utf8 tools/apk_recon.py <apk 路径> [--out 报告路径]

产出：
    - 结构判定：React Native / Flutter / 原生 / WebView 壳
    - 端点：http(s) URL、API 主机、路径前缀
    - 提示词痕迹：You are / system prompt / 角色设定类字符串
    - 计费痕迹：SKU、订阅、paywall、credits
    - 第三方 SDK：Firebase / RevenueCat / Stripe / Sentry / Adjust 等
"""

import io
import os
import re
import sys
import zipfile
from collections import Counter

TEXT_EXT = (".js", ".json", ".txt", ".html", ".xml", ".properties", ".bundle", ".dex", ".so", ".lua", ".pb")

PATTERNS = {
    "url": re.compile(r"https?://[A-Za-z0-9._~:/?#\[\]@!$&'()*+,;=%-]{6,120}"),
    "host": re.compile(r"\b(?:api|app|www|cdn|auth|billing|pay|relay)\.[a-z0-9-]+\.[a-z]{2,12}\b"),
    "path": re.compile(r"/(?:api|v1|v2|v3)/[A-Za-z0-9_/-]{2,60}"),
    "prompt": re.compile(r"(?i)(you are (?:a|an|the)\s|system prompt|act as |your role is|respond as|assistant:)", re.S),
    "billing": re.compile(r"(?i)\b(subscription|purchase|credits?|paywall|trial|restore purchase|sku|price[_ ]?id|revenuecat)\b"),
    "ai": re.compile(r"(?i)\b(gpt-?4|gpt-?3\.?5|claude|gemini|openai|anthropic|deepseek|groq|together\.ai|replicate)\b"),
}

SDK_HINTS = [
    ("Firebase", ("firebase", "firebaseio.com", "google-services")),
    ("RevenueCat", ("revenuecat", "purchases_flutter", "Purchases")),
    ("Stripe", ("stripe", "js.stripe.com")),
    ("Sentry", ("sentry.io", "sentry_dsn")),
    ("Adjust", ("adjust.com",)),
    ("AppsFlyer", ("appsflyer",)),
    ("OneSignal", ("onesignal",)),
    ("Amplitude", ("amplitude",)),
    ("Mixpanel", ("mixpanel",)),
    ("OpenAI", ("api.openai.com",)),
    ("Anthropic", ("api.anthropic.com",)),
    ("Supabase", ("supabase.co",)),
    ("Mixpanel", ("mixpanel",)),
]

PRINTABLE = re.compile(rb"[\x20-\x7e]{6,}")


def strings_from(blob, min_len=6):
    out = []
    for m in PRINTABLE.finditer(blob):
        s = m.group().decode("ascii", "ignore").strip()
        if len(s) >= min_len:
            out.append(s)
    return out


def sniff_structure(names, apk):
    kinds = []
    joined = "\n".join(names)
    if "assets/index.android.bundle" in names:
        kinds.append("React Native（assets/index.android.bundle）")
    if any(n.startswith("lib/arm64-v8a/libapp.so") or n.endswith("/libapp.so") for n in names):
        kinds.append("Flutter（libapp.so）")
    if any(n.endswith(".dex") for n in names):
        kinds.append("原生 Java/Kotlin（classes*.dex）")
    if "assets/www/index.html" in names or any(n.startswith("assets/www/") for n in names):
        kinds.append("WebView 壳（assets/www/）")
    if any(n.startswith("assets/") and n.endswith((".js", ".jsbundle")) for n in names):
        kinds.append("JS bundle（assets/*.js）")
    if "res/xml/network_security_config.xml" in names:
        kinds.append("有 network_security_config（可能允许明文或固定证书）")
    if any("google-services.json" in n for n in names):
        kinds.append("Firebase 配置（google-services.json）")
    return kinds


def main():
    if len(sys.argv) < 2:
        print("用法: python -X utf8 tools/apk_recon.py <apk> [--out 报告]")
        return 2
    apk = sys.argv[1]
    out = None
    if "--out" in sys.argv:
        out = sys.argv[sys.argv.index("--out") + 1]
    if not os.path.exists(apk):
        print("找不到文件:", apk)
        return 2

    zf = zipfile.ZipFile(apk)
    infos = zf.infolist()
    names = [i.filename for i in infos]
    sizes = sorted(((i.file_size, i.filename) for i in infos), reverse=True)

    lines = []
    add = lines.append
    add("# APK 静态侦察报告")
    add("")
    add("- 文件: `%s`" % apk)
    add("- 大小: %.2f MB / %d 个条目" % (os.path.getsize(apk) / 1048576.0, len(infos)))
    add("")
    add("## 结构判定")
    add("")
    for k in sniff_structure(names, apk):
        add("- " + k)
    add("")
    add("### 最大的 15 个条目")
    add("")
    add("| 大小 | 条目 |")
    add("|---|---|")
    for sz, nm in sizes[:15]:
        add("| %.1f KB | `%s` |" % (sz / 1024.0, nm))
    add("")

    # 收集字符串
    buckets = {k: Counter() for k in PATTERNS}
    sdk_hits = Counter()
    prompt_samples = []
    text_entries = [i for i in infos if i.filename.lower().endswith(TEXT_EXT) and i.file_size < 40 * 1048576]

    for info in text_entries:
        try:
            blob = zf.read(info)
        except Exception:
            continue
        for s in strings_from(blob):
            for key, rx in PATTERNS.items():
                if rx.search(s):
                    buckets[key][s[:160]] += 1
            low = s.lower()
            for name, keys in SDK_HINTS:
                if any(k.lower() in low for k in keys):
                    sdk_hits[name] += 1
        if info.filename.endswith((".js", ".bundle", ".json", ".txt")) and len(prompt_samples) < 40:
            for s in strings_from(blob, 40):
                if PATTERNS["prompt"].search(s):
                    prompt_samples.append((info.filename, s[:200]))

    def dump(title, key, limit=25):
        add("## " + title)
        add("")
        if not buckets[key]:
            add("（无）")
            add("")
            return
        for s, n in buckets[key].most_common(limit):
            add("- `%s`%s" % (s, "" if n == 1 else "  ×%d" % n))
        add("")

    dump("端点：完整 URL", "url")
    dump("端点：主机名", "host")
    dump("端点：路径", "path")
    dump("AI 厂商痕迹", "ai")
    dump("计费痕迹", "billing")

    add("## 第三方 SDK")
    add("")
    if sdk_hits:
        for name, n in sdk_hits.most_common():
            add("- %s（命中 %d 条字符串）" % (name, n))
    else:
        add("（无）")
    add("")

    add("## 提示词痕迹（样本）")
    add("")
    if prompt_samples:
        for fn, s in prompt_samples[:20]:
            add("- `%s` → %s" % (fn, s))
    else:
        add("（未在明文里找到；若为 RN/Flutter，提示词可能只在服务端）")
    add("")

    text = "\n".join(lines)
    if out:
        os.makedirs(os.path.dirname(out), exist_ok=True)
        io.open(out, "w", encoding="utf-8", newline="\n").write(text)
        print("已写入", out)
    print(text[:6000])
    return 0


if __name__ == "__main__":
    sys.exit(main())

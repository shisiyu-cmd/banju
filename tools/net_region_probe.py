#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""net_region_probe.py —— 出口 IP 与「地区信号」体检。

用途：在换节点 / 挂平板上号之前，先确认这条出口在 Google 眼里像不像「正常人家」。
只打公开的只读接口，不改任何设置。

用法：
    python -X utf8 tools/net_region_probe.py
    python -X utf8 tools/net_region_probe.py --proxy http://user:pass@host:port
    python -X utf8 tools/net_region_probe.py --proxy socks5h://127.0.0.1:1080   # 需 pip install pysocks

输出：每个探测器一行结论，最后给一份「像不像住宅 + 是否适合养号」的判断。

判断口径（不是绝对的，只是经验阈值）：
    hosting=False 且 proxy=False      → 网络类型像住宅
    ASN 属于常见家宽运营商             → 更像真实家庭
    反向 DNS 有家宽风格主机名           → 加分
    Google / YouTube 返回的区域一致    → 该出口对 Google 的定位稳定
    时区与出口地理位置差 > 2 小时       → 明显的时区不一致，风控敏感点
"""
from __future__ import annotations

import argparse
import json
import re
import socket
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
TIMEOUT = 12

# 常见住宅/移动运营商的 ASN 名称里会出现的词（仅用于提示，不是白名单）
HOME_ASN_HINTS = (
    "comcast", "verizon", "at&t", "charter", "spectrum", "cox", "centurylink",
    "frontier", "windstream", "mediacom", "xfinity", "telus", "rogers", "bell",
    "bt ", "sky broadband", "virgin media", "talktalk", "orange", "free sas",
    "vodafone", "telefonica", "deutsche telekom", "kddi", "softbank", "ntt",
    "docomo", "china telecom", "china unicom", "china mobile", "hinet",
)
# 明显的数据中心 / 云厂商
DC_ASN_HINTS = (
    "amazon", "aws", "google llc", "google cloud", "microsoft", "azure",
    "digitalocean", "linode", "vultr", "ovh", "hetzner", "contabo", "oracle",
    "alibaba", "tencent", "cloudflare", "leaseweb", "choopa", "m247",
    "datacamp", "hostinger", "ionos", "scaleway", "colocation",
)


def build_opener(proxy: str | None):
    handlers = []
    if proxy:
        handlers.append(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
        if proxy.startswith("socks"):
            try:  # 让 socks 走 PySocks
                import socks  # noqa: F401
                from sockshandler import SocksiPyHandler  # type: ignore
                handlers = [SocksiPyHandler(socks.SOCKS5,
                                            urllib.parse.urlparse(proxy).hostname,
                                            urllib.parse.urlparse(proxy).port or 1080)]
            except Exception:
                print("· 提示：socks 代理需要 pip install pysocks，否则会忽略 --proxy")
    else:
        handlers.append(urllib.request.ProxyHandler({}))  # 明确不使用系统代理
    ctx = ssl.create_default_context()
    handlers.append(urllib.request.HTTPSHandler(context=ctx))
    return urllib.request.build_opener(*handlers)


def get(opener, url: str, headers: dict | None = None) -> tuple[int, str]:
    req = urllib.request.Request(url, headers={"User-Agent": UA, **(headers or {})})
    t0 = time.time()
    try:
        with opener.open(req, timeout=TIMEOUT) as r:
            body = r.read(400_000).decode("utf-8", "replace")
            return r.status, body
    except urllib.error.HTTPError as e:
        return e.code, e.read(20000).decode("utf-8", "replace")
    except Exception as e:  # 网络层失败
        return 0, f"{type(e).__name__}: {e}"


def probe_ipapi(opener) -> dict:
    st, body = get(opener, "http://ip-api.com/json/?fields=status,country,countryCode,"
                            "regionName,city,isp,org,as,asname,reverse,proxy,hosting,timezone,query")
    if st != 200:
        return {"_err": body[:120]}
    try:
        return json.loads(body)
    except Exception:
        return {"_err": "bad json"}


def probe_ipinfo(opener) -> dict:
    st, body = get(opener, "https://ipinfo.io/json")
    if st != 200:
        return {"_err": body[:120]}
    try:
        return json.loads(body)
    except Exception:
        return {"_err": "bad json"}


def probe_cf_trace(opener) -> dict:
    st, body = get(opener, "https://www.cloudflare.com/cdn-cgi/trace")
    if st != 200:
        return {}
    return dict(l.split("=", 1) for l in body.splitlines() if "=" in l)


def probe_google(opener) -> dict:
    """Google 首页 + 搜索结果页：看是否被要求验证、以及它认定的语言/国家。"""
    out = {}
    st, body = get(opener, "https://www.google.com/")
    out["home_status"] = st
    out["home_sorry"] = ("sorry/index" in body) or ("unusual traffic" in body.lower())
    m = re.search(r'"countryCode":"([A-Z]{2})"', body)
    if m:
        out["country"] = m.group(1)
    m = re.search(r'/(?:search|webhp)\?[^"]*?gl=([a-z]{2})', body)
    if m:
        out["gl"] = m.group(1)
    st2, body2 = get(opener, "https://www.google.com/search?q=weather")
    out["search_status"] = st2
    out["search_sorry"] = ("sorry/index" in body2) or ("unusual traffic" in body2.lower())
    out["search_host"] = "blocked" if st2 in (0, 403, 429) else "ok"
    return out


def probe_youtube(opener) -> dict:
    st, body = get(opener, "https://www.youtube.com/")
    out = {"status": st}
    m = re.search(r'"GL":"([A-Z]{2})"', body)
    if m:
        out["GL"] = m.group(1)
    m = re.search(r'"countryCode":"([A-Z]{2})"', body)
    if m:
        out["countryCode"] = m.group(1)
    out["consent_wall"] = "consent.youtube.com" in body
    return out


def probe_dns() -> dict:
    """系统 DNS 解析器与目标解析结果（判断是否有 DNS 泄漏，只能看本地侧）。"""
    try:
        host = socket.gethostname()
        ips = sorted({i[4][0] for i in socket.getaddrinfo("www.google.com", 443,
                                                          proto=socket.IPPROTO_TCP)})
        return {"host": host, "google_resolved": ips}
    except Exception as e:
        return {"_err": str(e)}


def judge(ipapi: dict, ipinfo: dict, g: dict, yt: dict, cf: dict) -> list[str]:
    notes: list[str] = []
    hosting = ipapi.get("hosting")
    proxy = ipapi.get("proxy")
    asname = (ipapi.get("asname") or ipapi.get("as") or "").lower()
    isp = (ipapi.get("isp") or "").lower()
    rev = (ipapi.get("reverse") or "").lower()

    if hosting is True or proxy is True:
        notes.append("✗ IP 库标记为 hosting/proxy —— Google 极可能判为机房或代理")
    elif hosting is False and proxy is False:
        notes.append("✓ IP 库未标记 hosting/proxy")
    else:
        notes.append("? IP 库没给出 hosting/proxy 字段")

    if any(k in asname or k in isp for k in DC_ASN_HINTS):
        notes.append(f"✗ ASN 像数据中心：{ipapi.get('asname') or ipapi.get('as')}")
    elif any(k in asname or k in isp for k in HOME_ASN_HINTS):
        notes.append(f"✓ ASN 像家宽运营商：{ipapi.get('asname') or ipapi.get('as')}")
    else:
        notes.append(f"? ASN 需人工确认：{ipapi.get('asname') or ipapi.get('as')}")

    if rev and not any(k in rev for k in ("amazonaws", "cloud", "server", "vps", "host")):
        notes.append(f"✓ 反向解析像用户线路：{rev}")
    elif rev:
        notes.append(f"✗ 反向解析像机房：{rev}")

    ip_tz = ipapi.get("timezone")
    if ip_tz:
        notes.append(f"· IP 所在时区：{ip_tz}（设备时区应与它一致，差 >2 小时是风控敏感点）")

    if g.get("home_sorry") or g.get("search_sorry"):
        notes.append("✗ Google 已弹验证页（sorry / unusual traffic）——这条出口目前是脏的")
    elif g.get("home_status") == 200 and g.get("search_status") == 200:
        notes.append("✓ Google 首页与搜索都不需要验证")

    if g.get("country") or yt.get("GL") or yt.get("countryCode"):
        notes.append(f"· Google 认定国家：首页 {g.get('country')} / YouTube GL {yt.get('GL')} "
                     f"countryCode {yt.get('countryCode')}")
    if cf.get("loc"):
        notes.append(f"· Cloudflare 视角国家：{cf.get('loc')}（colo {cf.get('colo')}）")
    if yt.get("consent_wall"):
        notes.append("? YouTube 出现同意墙（欧盟/英国常见），养号前先在设备上点掉")
    return notes


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--proxy", default=None, help="http://host:port 或 socks5h://host:port")
    ap.add_argument("--json", action="store_true", help="只输出 JSON，便于存档对比")
    args = ap.parse_args()

    opener = build_opener(args.proxy)
    ipapi = probe_ipapi(opener)
    ipinfo = probe_ipinfo(opener)
    cf = probe_cf_trace(opener)
    g = probe_google(opener)
    yt = probe_youtube(opener)
    dns = probe_dns()

    if args.json:
        print(json.dumps({"ipapi": ipapi, "ipinfo": ipinfo, "cloudflare": cf,
                          "google": g, "youtube": yt, "dns": dns}, ensure_ascii=False, indent=2))
        return 0

    print("=" * 68)
    print("出口 IP 与地区信号体检")
    print("=" * 68)
    if ipapi.get("_err"):
        print("ip-api 失败：", ipapi["_err"])
    print(f"IP        : {ipapi.get('query') or ipinfo.get('ip')}")
    print(f"位置      : {ipapi.get('country')} {ipapi.get('regionName')} {ipapi.get('city')}")
    print(f"运营商    : {ipapi.get('isp')}")
    print(f"ASN       : {ipapi.get('asname') or ipapi.get('as')}")
    print(f"反向解析  : {ipapi.get('reverse') or '(无)'}")
    print(f"时区      : {ipapi.get('timezone')}")
    print(f"标记      : hosting={ipapi.get('hosting')} proxy={ipapi.get('proxy')}")
    print(f"ipinfo    : {ipinfo.get('org') or ipinfo.get('_err', '')}")
    print(f"CF trace  : loc={cf.get('loc')} colo={cf.get('colo')} ip={cf.get('ip')}")
    print(f"Google    : 首页 {g.get('home_status')} 搜索 {g.get('search_status')} "
          f"country={g.get('country')} sorry={g.get('home_sorry') or g.get('search_sorry')}")
    print(f"YouTube   : {yt.get('status')} GL={yt.get('GL')} cc={yt.get('countryCode')} "
          f"consent={yt.get('consent_wall')}")
    print(f"本地 DNS  : google.com → {', '.join(dns.get('google_resolved', [])) or dns.get('_err')}")
    print("-" * 68)
    for n in judge(ipapi, ipinfo, g, yt, cf):
        print(n)
    print("=" * 68)
    return 0


if __name__ == "__main__":
    sys.exit(main())

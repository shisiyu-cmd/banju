# -*- coding: utf-8 -*-
"""打印局域网访问地址，给手机扫码/手输用。"""

from __future__ import annotations

import socket
import sys


def lan_ips():
    ips = []
    try:
        # 连一个外网地址（不会真的发包走远），让系统选出默认网卡的出口 IP
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ips.append(s.getsockname()[0])
        s.close()
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip not in ips and not ip.startswith("127."):
                ips.append(ip)
    except Exception:
        pass
    return ips


# 这些网段不是真局域网：198.18/15 是代理软件常用的假地址，
# 100.64/10 是运营商的 CGNAT，手机连不上。
def _usable(ip):
    if ip.startswith(("198.18.", "198.19.", "100.64.", "100.65.", "127.")):
        return False
    return ip.startswith(("192.168.", "10.", "172.")) or True


def main():
    port = sys.argv[1] if len(sys.argv) > 1 else "8770"
    scheme = sys.argv[2] if len(sys.argv) > 2 else "http"
    ips = [ip for ip in lan_ips() if _usable(ip)]
    # 192.168 最常见，排前面
    ips.sort(key=lambda ip: (not ip.startswith("192.168."), ip))
    if not ips:
        print("  没找到局域网 IP，确认电脑连着 Wi-Fi / 网线")
        return
    for ip in ips:
        print("    %s://%s:%s/" % (scheme, ip, port))
    print()
    print("  如果手机打不开：")
    print("    1) 确认手机和电脑在同一个 Wi-Fi（不要一个 5G 一个 2.4G 的不同网络）")
    print("    2) Windows 防火墙第一次会弹窗，要选「允许访问」")
    print("    3) 有些公司/校园网禁止设备互访，换手机热点试试")


if __name__ == "__main__":
    main()

# -*- coding: utf-8 -*-
"""自签证书：给局域网用的 HTTPS。

为什么需要
----------
手机通过 Wi-Fi 访问时，HTTP 是明文的：同一个 Wi-Fi 下的任何设备
都能看到她的原话、你的记录、以及登录 token。

自签证书的问题是浏览器会警告「不受信任」。这是**预期行为** ——
真正的解法是本地 CA（`mkcert`）或公网域名证书；自签只是让链路加密起来，
不解决「你是谁」的问题。

用法：
    python -X utf8 tools/make_cert.py            # 生成到 data/tls/
    python -X utf8 server/app.py --tls           # 用 data/tls 里的证书
"""

from __future__ import annotations

import datetime
import ipaddress
import os
import socket
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT = os.path.join(ROOT, "data", "tls")


def local_ips():
    ips = ["127.0.0.1"]
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ips.append(s.getsockname()[0])
        s.close()
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip not in ips:
                ips.append(ip)
    except Exception:
        pass
    return [ip for ip in ips if not ip.startswith(("198.18.", "100.64."))]


def make(hostname="localhost"):
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.x509.oid import NameOID

    os.makedirs(OUT, exist_ok=True)
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    subject = issuer = x509.Name([
        x509.NameAttribute(NameOID.COMMON_NAME, hostname),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, "半句 local"),
    ])

    sans = [x509.DNSName(hostname)]
    for ip in local_ips():
        try:
            sans.append(x509.IPAddress(ipaddress.ip_address(ip)))
        except ValueError:
            pass

    now = datetime.datetime.now(datetime.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - datetime.timedelta(minutes=5))
        .not_valid_after(now + datetime.timedelta(days=825))
        .add_extension(x509.SubjectAlternativeName(sans), critical=False)
        .add_extension(x509.BasicConstraints(ca=True, path_length=None),
                       critical=True)
        .sign(key, hashes.SHA256())
    )

    key_path = os.path.join(OUT, "key.pem")
    crt_path = os.path.join(OUT, "cert.pem")
    with open(key_path, "wb") as f:
        f.write(key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.TraditionalOpenSSL,
            encryption_algorithm=serialization.NoEncryption()))
    with open(crt_path, "wb") as f:
        f.write(cert.public_bytes(serialization.Encoding.PEM))
    try:
        os.chmod(key_path, 0o600)
    except Exception:
        pass
    return crt_path, key_path


def main():
    try:
        crt, key = make()
    except ImportError:
        print("缺少 cryptography：pip install cryptography")
        return 1
    print("证书:", crt)
    print("私钥:", key, "（权限已收到仅本人可读）")
    print("包含的地址:")
    for ip in local_ips():
        print("   https://%s:8770/" % ip)
    print()
    print("启动: python -X utf8 server\\app.py --tls")
    print("手机上会提示证书不受信任，选择「继续访问」即可（链路仍然加密）。")
    return 0


if __name__ == "__main__":
    sys.exit(main())

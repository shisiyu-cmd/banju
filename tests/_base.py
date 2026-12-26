# -*- coding: utf-8 -*-
"""测试公共准备：把数据库指到临时目录，别污染真实运行数据。"""

from __future__ import annotations

import io
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
SERVER = os.path.join(ROOT, "server")
EXPERIMENTS = os.path.join(ROOT, "experiments")
for p in (SERVER, EXPERIMENTS):
    if p not in sys.path:
        sys.path.insert(0, p)

# 管理员口令：测试里固定，否则 init() 会随机生成一个，admin_token() 登不上。
# 必须在 import fusion_config 之前设，因为 cfg.ADMIN_PIN 是 import 时读的。
os.environ.setdefault("MRW_ADMIN_PIN", "admin1234")

import fusion_config as cfg  # noqa: E402

_TMP = tempfile.mkdtemp(prefix="mrw-test-")
cfg.DATA_DIR = _TMP
cfg.RUNTIME_DIR = os.path.join(_TMP, "runtime")
cfg.DB_PATH = os.path.join(cfg.RUNTIME_DIR, "test.db")
cfg.PRIVACY = "strict"
os.makedirs(cfg.RUNTIME_DIR, exist_ok=True)

import fusion_accounts as accounts  # noqa: E402

accounts.init()


def principle_texts():
    import fusion_knowledge as kb
    return [e["text"] for e in kb.load()["k"]]


def assert_no_principle(test, blob, allow=None):
    """断言一段文本里没有任何课程原则原文（8 字以上片段也算）。

    allow 里是获准外发的例句（k_evidence.example，最多 35 字），
    落在这些字符串内部的片段不算泄漏。
    """
    blob = blob if isinstance(blob, str) else str(blob)
    allowed = [a for a in (allow or []) if a]
    hits = []
    for t in principle_texts():
        if len(t) < 8:
            continue
        for i in range(len(t) - 7):
            frag = t[i:i + 8]
            if frag in blob and not any(frag in a for a in allowed):
                hits.append(frag)
                break
    test.assertEqual(hits, [], "出现原则原文片段：%r" % hits[:3])

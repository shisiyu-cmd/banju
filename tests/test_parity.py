# -*- coding: utf-8 -*-
"""内核移植的对拍门（Python 侧包装）。

TS 内核与 Python 内核必须逐字段一致。真正的比较在 `web/scripts/parity.mjs`，
这里只负责：找得到 node 就跑，找不到就跳过 —— 不让缺工具链的环境红一片。

为什么要把这一步放进测试
-----------------------
因为「重写内核」最危险的失败是**悄悄变笨**：正则差一个字符、阈值差 0.001，
用户能感觉到，但两边的单元测试都是绿的。对拍是唯一能挡住它的东西，
所以它必须和被移植的对象一起跑。
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
WEB = os.path.join(ROOT, "web")
FIXTURES = os.path.join(ROOT, "data", "fixtures", "kernel.json")


def _node():
    exe = shutil.which("node")
    if exe:
        return exe
    # 开发机上 node 没进 PATH，用仓库内的工具链
    local = os.path.join(ROOT, "..", ".tools", "node", "node.exe")
    if os.path.exists(local):
        return os.path.abspath(local)
    return None


class TestKernelParity(unittest.TestCase):
    def setUp(self):
        self.node = _node()
        if not self.node:
            self.skipTest("没有 node")
        if not os.path.isdir(os.path.join(WEB, "node_modules", "esbuild")):
            self.skipTest("web/node_modules 里没有 esbuild")

    def test_fixtures_exist_and_recent(self):
        self.assertTrue(os.path.exists(FIXTURES),
                        "先跑 python -X utf8 tools/make_fixtures.py")

    def test_parity_all_green(self):
        # fixture 是在 UTC+8 生成的：「现在 N 点」这类文案吃本地时区，
        # 在 UTC+9 的机器上会整体偏一小时。把 TZ 钉成 fixture 的时区，
        # 对拍才只反映代码差异（parity.mjs 里也有一层同样的兜底）。
        env = dict(os.environ)
        env.setdefault("TZ", "Asia/Shanghai")
        r = subprocess.run(
            [self.node, os.path.join("scripts", "parity.mjs")],
            cwd=WEB, capture_output=True, text=True, encoding="utf-8",
            errors="replace", timeout=300, env=env,
        )
        out = (r.stdout or "") + (r.stderr or "")
        self.assertEqual(r.returncode, 0,
                         "TS 内核与 Python 内核对不上：\n" + out[-3000:])
        self.assertIn("失败 0", out, out[-1500:])


if __name__ == "__main__":
    unittest.main()

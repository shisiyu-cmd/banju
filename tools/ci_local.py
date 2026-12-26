# -*- coding: utf-8 -*-
"""本地跑一遍 CI 会跑的东西（没网也能验证）。

CI 在 GitHub 上跑；这份脚本让你在提交前先自己过一遍，
省得推上去红一片再改。

    python -X utf8 tools/ci_local.py

三步，任何一步失败就停：
  1. 重新生成夹具，和仓库里的比 —— 不一致说明内核改了但夹具没提交
  2. Python 测试
  3. TS 对拍（需要 node + web/node_modules）
"""

from __future__ import annotations

import filecmp
import io
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def run(cmd, cwd=None, label=""):
    print("\n==> %s" % (label or " ".join(cmd)))
    r = subprocess.run(cmd, cwd=cwd or ROOT)
    if r.returncode != 0:
        print("!! 失败：%s" % (label or cmd))
        sys.exit(r.returncode)


def case_digest(path):
    """只对 cases 做摘要。

    元数据（生成时间、内核标记）变了不算分叉 —— 真正要比的是判断结果。
    """
    import hashlib
    import json
    data = json.load(io.open(path, encoding="utf-8"))
    blob = json.dumps(data.get("cases", []), ensure_ascii=False,
                      sort_keys=True).encode("utf-8")
    return hashlib.sha256(blob).hexdigest()


def check_fixtures():
    """重新生成一遍，比较判断结果有没有变。"""
    print("\n==> 检查夹具是否与内核同步")
    fixtures = os.path.join(ROOT, "data", "fixtures", "kernel.json")
    if not os.path.exists(fixtures):
        print("!! 没有夹具，先跑 tools/make_fixtures.py")
        sys.exit(1)

    before = fixtures + ".before"
    shutil.copyfile(fixtures, before)
    try:
        subprocess.run([sys.executable, "-X", "utf8",
                        os.path.join(ROOT, "tools", "make_fixtures.py")],
                       cwd=ROOT, check=True)
        if case_digest(before) != case_digest(fixtures):
            print("!! 夹具和内核不一致：")
            print("   改了 server/ 或 web/src/core/ 之后，请把新的 "
                  "data/fixtures/kernel.json 一起提交")
            sys.exit(1)
        print("   ok：夹具与内核一致")
    finally:
        if os.path.exists(before):
            os.remove(before)


def main():
    check_fixtures()
    run([sys.executable, "-X", "utf8", "tests/run_all.py", "-q"],
        label="Python 测试")

    node = shutil.which("node")
    if not node:
        local = os.path.abspath(os.path.join(ROOT, "..", ".tools", "node", "node.exe"))
        node = local if os.path.exists(local) else None
    if not node:
        print("\n==> 跳过 TS 对拍（没有 node）")
        return
    if not os.path.isdir(os.path.join(ROOT, "web", "node_modules")):
        print("\n==> 跳过 TS 对拍（web/node_modules 不存在）")
        return
    run([node, os.path.join("scripts", "parity.mjs")],
        cwd=os.path.join(ROOT, "web"), label="TS 对拍")

    print("\n全部通过。")


if __name__ == "__main__":
    main()

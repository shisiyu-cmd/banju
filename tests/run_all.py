# -*- coding: utf-8 -*-
"""一次跑完所有测试。

用法:
    python tests/run_all.py            # 全部，按文件并行（默认 4 进程）
    python tests/run_all.py -j 1       # 全部，串行（排查顺序问题时用）
    python tests/run_all.py -j 8       # 进程开多一点
    python tests/run_all.py test_api   # 只跑一个文件（串行，输出原样）

为什么并行：全量串行 220 秒，其中 test_auth 一个文件就 55 秒，而它大部分时间
花在等本机 ollama 算句向量上（每个 /api/analyze 要 6 秒）。这些等待互不相干，
拆到进程里跑就能叠起来。每个测试文件本来就把数据库指到自己的临时目录
（tests/_base.py），进程之间不共享状态，所以可以安全并行。

不用 pytest：这台机器上装了没装都无所谓，标准库够用，
少一个依赖就少一个「在我这边跑不起来」的理由。
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
import time
import unittest
from concurrent.futures import ProcessPoolExecutor, as_completed

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

DEFAULT_JOBS = min(4, os.cpu_count() or 1)


def all_modules():
    names = []
    for n in sorted(os.listdir(HERE)):
        if n.startswith("test_") and n.endswith(".py"):
            names.append(n[:-3])
    return names


def run_one(name: str, verbose: bool):
    """在一个独立进程里跑一个测试文件，返回 (name, 用时, 用例数, 失败数, 输出)。"""
    cmd = [sys.executable, "-X", "utf8", "-m", "unittest", name]
    env = dict(os.environ)
    env["PYTHONIOENCODING"] = "utf-8"
    t0 = time.time()
    got = subprocess.run(cmd, cwd=HERE, env=env, capture_output=True, text=True,
                         encoding="utf-8", errors="replace")
    took = time.time() - t0
    out = (got.stdout or "") + (got.stderr or "")
    total, bad = 0, 0
    for line in out.splitlines():
        if line.startswith("Ran ") and " test" in line:
            total = int(line.split()[1])
        if line.startswith("FAILED"):
            for part in line.replace("(", "").replace(")", "").split(","):
                if "failure" in part or "error" in part:
                    num = part.split("=")[-1].strip()
                    if num.isdigit():
                        bad += int(num)
    if got.returncode != 0 and bad == 0:
        bad = 1
    skipped = sum(int(n) for n in re.findall(r"^(?:OK|FAILED) \(.*?skipped=(\d+)", out, re.M))
    if got.returncode != 0 and not verbose:
        keep = [l for l in out.splitlines()
                if l.startswith(("FAIL:", "ERROR:", "AssertionError", "Traceback"))][:6]
        out = "\n".join(keep)
    return name, took, total, bad, out, skipped


def main():
    argv = sys.argv[1:]
    quiet = "-q" in argv
    argv = [a for a in argv if a != "-q"]

    jobs = DEFAULT_JOBS
    for i, a in enumerate(argv):
        if a in ("-j", "--jobs") and i + 1 < len(argv):
            jobs = max(1, int(argv[i + 1]))
    if "-j" in argv or "--jobs" in argv:
        idx = argv.index("-j") if "-j" in argv else argv.index("--jobs")
        argv = argv[:idx] + argv[idx + 2:]

    if argv:
        names = ["test_%s" % a if not a.startswith("test_") else a for a in argv]
        loader = unittest.TestLoader()
        suite = loader.loadTestsFromNames(names)
        runner = unittest.TextTestRunner(verbosity=1 if quiet else 2, buffer=not quiet)
        result = runner.run(suite)
        total = result.testsRun
        bad = len(result.failures) + len(result.errors)
        print("\n" + "=" * 60)
        print("共 %d 个用例，失败 %d，通过 %d" % (total, bad, total - bad))
        return 1 if bad else 0

    names = all_modules()
    print("并行 %d 进程，%d 个测试文件" % (jobs, len(names)))
    t0 = time.time()
    rows = []
    if jobs == 1:
        for n in names:
            rows.append(run_one(n, verbose=not quiet))
            print("  %-26s %6.1fs  %s" % (rows[-1][0], rows[-1][1],
                                          "OK" if not rows[-1][3] else "FAILED"), flush=True)
    else:
        with ProcessPoolExecutor(max_workers=jobs) as pool:
            futs = {pool.submit(run_one, n, not quiet): n for n in names}
            for fut in as_completed(futs):
                got = fut.result()
                rows.append(got)
                print("  %-26s %6.1fs  %s" % (got[0], got[1],
                                              "OK" if not got[3] else "FAILED"), flush=True)

    took = time.time() - t0
    rows.sort(key=lambda r: -r[1])
    bad_rows = [r for r in rows if r[3]]
    total_cases = sum(r[2] for r in rows)
    bad_cases = sum(r[3] for r in rows)
    skipped = sum(r[5] for r in rows)
    for row in rows:
        if row[5]:
            print("  %s 跳过 %d 项" % (row[0], row[5]))

    if bad_rows:
        print("\n" + "-" * 60)
        for name, took_i, _, bad, out, _ in bad_rows:
            print("\n[%s] %d 个失败，用时 %.1fs" % (name, bad, took_i))
            if out.strip():
                print(out.strip()[:2000])

    print("\n" + "=" * 60)
    print("最慢的三个：" + "，".join("%s %.1fs" % (r[0], r[1]) for r in rows[:3]))
    print("共 %d 个用例，失败 %d，跳过 %d，通过 %d（%.1fs，%d 进程）"
          % (total_cases, bad_cases, skipped, total_cases - bad_cases - skipped, took, jobs))
    return 1 if bad_cases else 0


if __name__ == "__main__":
    sys.exit(main())

# -*- coding: utf-8 -*-
"""可观测性：结构化日志 + Prometheus 指标。

为什么自己写一个
----------------
1. 这个服务是**纯标准库**的，装 prometheus_client 会把「双击 启动.bat 就能跑」
   这个真实优势弄没（还得先 pip install）。
2. 需要的东西很少：请求计数、状态码分布、延迟分位、模型调用、错误率。
   一百多行足够，比引一个框架可控。

日志
----
`data/runtime/app.log`，一行一个 JSON。字段固定：
    ts, level, event, rid, method, path, status, ms, user, note

用 JSONL 而不是文本的理由：文本日志想按字段筛就得写正则，
而正则总会在你想数「哪些接口 500 最多」的时候背叛你。

指标
----
内存里维护计数器 + 延迟环形缓冲，`/metrics` 输出 Prometheus 文本格式
（这是事实标准，Grafana / VictoriaMetrics / 云监控都能直接抓）。
进程重启清零 —— 这个量级的服务不需要持久化指标。
"""

from __future__ import annotations

import atexit
import json
import os
import threading
import time
import uuid

import fusion_config as cfg

_LOCK = threading.Lock()
_LOG_PATH = None
_COUNTERS = {
    "http_requests_total": 0,
    "http_errors_total": 0,
    "model_calls_total": 0,
    "model_failures_total": 0,
    "stream_requests_total": 0,
    "client_gone_total": 0,
}
_BY_PATH = {}
_BY_STATUS = {}
_BY_LAYER = {}         # 候选来自哪一层：first/refill/last/refused/cut/refine
_BY_GONE = {}          # 断连发生在哪：generate / stream
_LATENCY = []          # 最近 N 条请求耗时，用于算分位
_LATENCY_MAX = 512
_START = time.time()


def _path():
    global _LOG_PATH
    if _LOG_PATH is None:
        _LOG_PATH = os.path.join(cfg.RUNTIME_DIR, "app.log")
        os.makedirs(os.path.dirname(_LOG_PATH), exist_ok=True)
    return _LOG_PATH


def new_request_id():
    return uuid.uuid4().hex[:12]


def log(event, level="info", **fields):
    """写一行 JSONL。写日志永远不能让请求失败。"""
    rec = {"ts": round(time.time(), 3), "level": level, "event": event}
    for k, v in fields.items():
        if v is not None:
            rec[k] = v
    try:
        with io_open_append() as fh:
            fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
    except Exception:
        pass
    return rec


class io_open_append(object):
    """上下文管理器：打开日志文件追加写。

    每次 open/close 而不是长期持有句柄 —— 服务是多线程的，
    长期句柄要自己处理并发，而日志量很小，open 的成本可以忽略。
    """

    def __enter__(self):
        self.fh = open(_path(), "a", encoding="utf-8", newline="\n")
        return self.fh

    def __exit__(self, *exc):
        try:
            self.fh.close()
        except Exception:
            pass
        return False


def observe(method, path, status, ms, user=None, note=None):
    """记一次请求：计数 + 延迟 + 落一行日志。"""
    with _LOCK:
        _COUNTERS["http_requests_total"] += 1
        if status >= 500 or status == 0:
            _COUNTERS["http_errors_total"] += 1
        if path.startswith("/api/analyze/stream"):
            _COUNTERS["stream_requests_total"] += 1
        _BY_PATH[path] = _BY_PATH.get(path, 0) + 1
        _BY_STATUS[status] = _BY_STATUS.get(status, 0) + 1
        _LATENCY.append(ms)
        if len(_LATENCY) > _LATENCY_MAX:
            del _LATENCY[: len(_LATENCY) - _LATENCY_MAX]
    log("http", method=method, path=path, status=status,
        ms=round(ms, 1), user=user, note=note)


def model_call(ok, provider=None, ms=None, layers=None, stopped=None):
    """记一次生成。

    layers 是「这次交出去的候选分别出自哪一层」的计数
    （first 首轮 / refill 补写 / last 最后一搏 / refused 拒绝特例 /
      refine 阶段修正 / cut 超长截断补位）。

    为什么要记这个：候选全来自 last 就说明首轮 prompt 写废了，
    这时候该改提示词，而不是继续加固闸门。没有分层数据就只能凭感觉加规则。
    """
    with _LOCK:
        _COUNTERS["model_calls_total"] += 1
        if not ok:
            _COUNTERS["model_failures_total"] += 1
        for k, n in (layers or {}).items():
            if n:
                _BY_LAYER[k] = _BY_LAYER.get(k, 0) + int(n)
                _COUNTERS["model_scripts_by_layer"] = (
                    _COUNTERS.get("model_scripts_by_layer", 0) + int(n))
    log("model", level="info" if ok else "warn", provider=provider, ms=ms,
        ok=bool(ok), layers=layers or None, stopped=stopped or None)


def client_gone(where="stream"):
    """浏览器已经走了，生成提前收手。

    记下来的用处：这条计数涨得快，说明用户在等第一句话的时候就已经关了页面
    —— 要么首轮太慢，要么界面让人以为卡死了。它同时也是「断连传播真的生效」
    的现场证据（否则只有单测能证明）。
    """
    with _LOCK:
        _COUNTERS["client_gone_total"] += 1
        _BY_GONE[where] = _BY_GONE.get(where, 0) + 1
    log("client_gone", level="info", where=where)


def _pct(values, p):
    """分位数，线性插值（和 numpy.percentile 一致）。

    早先用的是「最近秩」，100 个样本的 p99 会返回 99 而不是 99.01 ——
    在样本量小的时候会系统性偏低，看板上的 p99 会骗人。
    """
    if not values:
        return 0.0
    s = sorted(values)
    if len(s) == 1:
        return round(float(s[0]), 1)
    pos = (p / 100.0) * (len(s) - 1)
    lo = int(pos)
    hi = min(len(s) - 1, lo + 1)
    val = s[lo] + (s[hi] - s[lo]) * (pos - lo)
    return round(val, 1)


def snapshot():
    """给 /api/metrics 用：一份人能读的快照。"""
    with _LOCK:
        counters = dict(_COUNTERS)
        lat = list(_LATENCY)
        by_path = dict(_BY_PATH)
        by_status = dict(_BY_STATUS)
        by_layer = dict(_BY_LAYER)
    total = max(1, counters["http_requests_total"])
    return {
        "uptime_s": int(time.time() - _START),
        "counters": counters,
        "error_rate": round(100.0 * counters["http_errors_total"] / total, 2),
        "latency_ms": {
            "p50": _pct(lat, 50), "p95": _pct(lat, 95), "p99": _pct(lat, 99),
            "max": round(max(lat), 1) if lat else 0.0,
            "samples": len(lat),
        },
        "by_path": dict(sorted(by_path.items(), key=lambda kv: -kv[1])[:12]),
        "by_status": by_status,
        # 候选来源分布：first 占比高说明首轮就够用，last 占比高说明提示词该改
        "scripts_by_layer": dict(sorted(by_layer.items(), key=lambda kv: -kv[1])),
        "client_gone_by_where": dict(_BY_GONE),
        "log_file": _path(),
    }


def prometheus():
    """Prometheus 文本格式。指标名按 expfmt 约定用 snake_case。"""
    with _LOCK:
        counters = dict(_COUNTERS)
        lat = list(_LATENCY)
        by_status = dict(_BY_STATUS)
        by_layer = dict(_BY_LAYER)
        by_gone = dict(_BY_GONE)
        total = counters["http_requests_total"]
    lines = [
        "# HELP mrw_uptime_seconds 进程运行时长",
        "# TYPE mrw_uptime_seconds gauge",
        "mrw_uptime_seconds %d" % int(time.time() - _START),
        "# HELP mrw_http_requests_total 收到的 HTTP 请求数",
        "# TYPE mrw_http_requests_total counter",
        "mrw_http_requests_total %d" % total,
        "# HELP mrw_http_errors_total 5xx 请求数",
        "# TYPE mrw_http_errors_total counter",
        "mrw_http_errors_total %d" % counters["http_errors_total"],
        "# HELP mrw_stream_requests_total 流式请求数",
        "# TYPE mrw_stream_requests_total counter",
        "mrw_stream_requests_total %d" % counters["stream_requests_total"],
        "# HELP mrw_model_calls_total 模型调用数",
        "# TYPE mrw_model_calls_total counter",
        "mrw_model_calls_total %d" % counters["model_calls_total"],
        "# HELP mrw_model_failures_total 模型调用失败数",
        "# TYPE mrw_model_failures_total counter",
        "mrw_model_failures_total %d" % counters["model_failures_total"],
        "# HELP mrw_request_duration_ms 请求耗时分位（最近 512 条）",
        "# TYPE mrw_request_duration_ms gauge",
    ]
    for p in (50, 95, 99):
        lines.append('mrw_request_duration_ms{quantile="0.%02d"} %s'
                     % (p, _pct(lat, p)))
    lines.append("# HELP mrw_http_status_total 按状态码的请求数")
    lines.append("# TYPE mrw_http_status_total counter")
    for code, n in sorted(by_status.items()):
        lines.append('mrw_http_status_total{code="%s"} %d' % (code, n))
    lines.append("# HELP mrw_scripts_by_layer_total 候选话术按来源层的计数")
    lines.append("# TYPE mrw_scripts_by_layer_total counter")
    for layer, n in sorted(by_layer.items()):
        lines.append('mrw_scripts_by_layer_total{layer="%s"} %d' % (layer, n))
    lines.append("# HELP mrw_client_gone_total 客户端提前断开、生成就地收手的次数")
    lines.append("# TYPE mrw_client_gone_total counter")
    for where, n in sorted(by_gone.items()):
        lines.append('mrw_client_gone_total{where="%s"} %d' % (where, n))
    return "\n".join(lines) + "\n"


@atexit.register
def _flush():
    """退出时把一句结束日志写下来，方便对齐「服务到底跑了几次」。"""
    log("stop", uptime_s=int(time.time() - _START))

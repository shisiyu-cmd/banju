# -*- coding: utf-8 -*-
"""限流与登录防爆破。

为什么放在独立模块
------------------
限流是**跨请求的状态**，塞进 app.py 会让请求处理函数变成有状态的东西。
单独一个模块，内存里几张表，规则写在一处，测试也好写。

两种不同的限制
--------------
1. **登录防爆破**：按「用户名 + IP」计数，15 分钟内失败 5 次就锁 15 分钟。
   防的是猜密码 —— 密码是 PBKDF2 200k 轮，暴力猜成本很高，但没必要让人一直猜。
2. **接口限流**：按 IP 的滑动窗口。防的是刷接口把模型额度烧光、或者拿它当免费 API。

为什么是内存而不是数据库
------------------------
重启清零在单机服务上是可接受的：攻击者没法靠「让进程重启」来重置计数
（他做不到），而持久化会引入写库开销和清理逻辑。等真上多实例再换 Redis。
"""

from __future__ import annotations

import threading
import time

_LOCK = threading.Lock()

# key -> [时间戳...]
_HITS = {}
_LOGIN_FAILS = {}


def _prune(bucket, key, window):
    now = time.time()
    arr = [t for t in bucket.get(key, []) if now - t < window]
    bucket[key] = arr
    return arr


def hit(key, limit, window):
    """滑动窗口限流。返回 (允许?, 还要等几秒)。"""
    now = time.time()
    with _LOCK:
        arr = [t for t in _HITS.get(key, []) if now - t < window]
        if len(arr) >= limit:
            wait = max(1, int(arr[0] + window - now))
            _HITS[key] = arr
            return False, wait
        arr.append(now)
        _HITS[key] = arr
        # 顺手清理老 key，避免长时间运行内存只涨不降
        if len(_HITS) > 4096:
            for k in list(_HITS):
                if not _prune(_HITS, k, window):
                    _HITS.pop(k, None)
        return True, 0


def login_blocked(name, ip):
    """返回剩余锁定秒数；没被锁返回 0。"""
    key = ("%s|%s" % (name, ip)).lower()
    with _LOCK:
        arr = _prune(_LOGIN_FAILS, key, 15 * 60)
        if len(arr) >= 5:
            return max(1, int(arr[0] + 15 * 60 - time.time()))
        return 0


def login_failed(name, ip):
    key = ("%s|%s" % (name, ip)).lower()
    with _LOCK:
        arr = _prune(_LOGIN_FAILS, key, 15 * 60)
        arr.append(time.time())
        _LOGIN_FAILS[key] = arr


def login_ok(name, ip):
    """登录成功后清掉计数，免得「试对了还被锁」。"""
    key = ("%s|%s" % (name, ip)).lower()
    with _LOCK:
        _LOGIN_FAILS.pop(key, None)


def reset():
    """测试用：清空所有计数。"""
    with _LOCK:
        _HITS.clear()
        _LOGIN_FAILS.clear()

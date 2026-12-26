# -*- coding: utf-8 -*-
"""表达系统测试：解析、质量闸门、成本记账。

质量闸门里的每一条都对应一次实测翻车：
「？」结尾、「是不是」句、「对不起」、「问这个干嘛 我又不是客服」（抄例子）。
"""

from __future__ import annotations

import os
import unittest

import _base  # noqa: F401
import fusion_model as model

_SERVER = _base.SERVER


class TestParse(unittest.TestCase):
    def test_two_lines(self):
        m, s = model.parse("方法：先接情绪\n话术：被骂一小时 换谁都得蔫")
        self.assertIn("先接情绪", m)
        self.assertEqual(s, "被骂一小时 换谁都得蔫")

    def test_fullwidth_colon(self):
        _, s = model.parse("方法：X\n话术：周四记下了")
        self.assertEqual(s, "周四记下了")

    def test_no_prefix_takes_last_line(self):
        _, s = model.parse("随便说点什么\n那就周四见")
        self.assertEqual(s, "那就周四见")

    def test_strips_quotes(self):
        _, s = model.parse("话术：「周四见」")
        self.assertEqual(s, "周四见")


class TestQualityGate(unittest.TestCase):
    def test_good_scripts_pass(self):
        for s in ["被骂一小时 换谁都得蔫", "周四记下了 到点我过去",
                  "九点半 老地方等我", "嗯", "行 那就周四"]:
            with self.subTest(s=s):
                self.assertIsNone(model.is_bad(s), model.is_bad(s))

    def test_question_rejected(self):
        for s in ["想出去走走还是喝杯咖啡放松一下？",
                  "笑这么开心 是不是想起我上回摔那跤",
                  "要不要一起去", "你觉得怎么样"]:
            with self.subTest(s=s):
                self.assertEqual(model.is_bad(s), "问句")

    def test_apology_rejected_normally(self):
        for s in ["我错了 咱们聊别的吧", "对不起 我今晚太忙",
                  "原谅我这次", "抱歉没顾上看"]:
            with self.subTest(s=s):
                self.assertEqual(model.is_bad(s), "道歉")

    def test_apology_allowed_when_correcting(self):
        self.assertIsNone(model.is_bad("是我记错了 周四", {"message_function": "correction"}))

    def test_generic_rejected(self):
        for s in ["挺好的", "加油 你可以的", "没事的 别难过"]:
            with self.subTest(s=s):
                self.assertEqual(model.is_bad(s), "空泛评价")

    def test_punct_and_emoji(self):
        self.assertEqual(model.is_bad("好呀。"), "标点")
        self.assertEqual(model.is_bad("好呀~"), "标点")
        self.assertEqual(model.is_bad("好呀😀"), "emoji")

    def test_too_long(self):
        # 用户规定硬上限 30 字（含标点）——31 字就该判太长
        self.assertEqual(model.SCRIPT_MAX, 30)
        self.assertEqual(model.is_bad("好" * 30), None)
        self.assertEqual(model.is_bad("好" * 31), "太长")
        self.assertEqual(model.is_bad("好" * (model.SCRIPT_MAX + 1)), "太长")

    def test_example_copy_rejected(self):
        for s in model.EXAMPLE_SCRIPTS:
            with self.subTest(s=s):
                self.assertEqual(model.is_bad(s), "抄例子")

    def test_written_language(self):
        self.assertEqual(model.is_bad("首先我说明一下"), "书面语")


class TestSimilar(unittest.TestCase):
    def test_identical(self):
        self.assertGreater(model._similar("周四见", "周四见"), 0.99)

    def test_different(self):
        self.assertLess(model._similar("周四见", "笑成这样 捡到钱了"), 0.3)

    def test_partial(self):
        self.assertGreater(model._similar("周四老地方见", "周四老地方 我提前到"), 0.3)


class TestPrompt(unittest.TestCase):
    def test_prompt_has_dialogue_roles(self):
        analysis = {"text": "哦"}
        selected = {"state": "类型 E", "hints": ["提示一"], "goal": ["目标"]}
        p = model.build_prompt(analysis, selected, context=["她：你今天怎么这么晚",
                                                            "我：刚忙完"])
        self.assertIn("她：你今天怎么这么晚", p)
        self.assertIn("我：刚忙完", p)
        self.assertIn("她（刚刚发来的这条）：哦", p)

    def test_prompt_without_context(self):
        p = model.build_prompt({"text": "哦"}, {"hints": []}, context=None)
        self.assertIn("她（刚刚发来的这条）：哦", p)


class TestProviders(unittest.TestCase):
    def test_probe_always_has_stub(self):
        self.assertIn("stub", model.probe())

    def test_embedding_is_separate_from_chat(self):
        """对话模型和向量模型是两条路：删掉本地对话模型，检索不能跟着断。

        bge-m3 走 EMBED_URL（Ollama 的 /api/embed），和 chat 供应商注册表无关。
        """
        import fusion_config as _cfg
        self.assertTrue(_cfg.EMBED_URL.startswith("http"))
        import fusion_knowledge as kb
        st = kb.stats()
        self.assertIn("backend", st)
        self.assertIn(st["backend"], ("dense", "sparse", "none"))


class TestForcedProvider(unittest.TestCase):
    """锁死后端的行为。

    这条链很容易被写歪：`MRW_MODEL` 曾经只是个声明在配置里的死变量，
    README 说「MRW_MODEL=stub 就是演示模式」，实际什么也没做。
    所以这里既测行为，也测「配置真的生效」。
    """

    def setUp(self):
        import fusion_config as cfg
        self.cfg = cfg
        self.saved = cfg.MODEL_PROVIDER
        self.saved_key = cfg.api_key
        model.probe._cache = None
        cfg.api_key = lambda: "sk-fake"
        # 注册表里只留内置那条，且没有 key → 模拟「什么都没配」
        import fusion_providers as prov
        self._prov_saved = prov.load()
        st = prov.load()
        st["items"] = [it for it in st["items"] if it.get("builtin")]
        for it in st["items"]:
            it["api_key"] = ""
        prov.save(st)

    def tearDown(self):
        cfg = self.cfg
        cfg.MODEL_PROVIDER = self.saved
        import fusion_providers as prov
        if getattr(self, "_prov_saved", None):
            prov.save(self._prov_saved)
        cfg.api_key = self.saved_key
        model.probe._cache = None

    def test_auto_mode_degrades(self):
        self.cfg.MODEL_PROVIDER = ""
        self.assertEqual(model.probe()[0], "deepseek")

    def test_forced_deepseek_ok(self):
        self.cfg.MODEL_PROVIDER = "deepseek"
        self.assertEqual(model.probe(), ["deepseek"])
        self.assertTrue(model.forced_mode())

    def test_forced_deepseek_without_key_is_empty(self):
        self.cfg.MODEL_PROVIDER = "deepseek"
        self.cfg.api_key = lambda: ""
        model.probe._cache = None
        self.assertEqual(model.probe(), [], "锁了 deepseek 又没有 key，不能悄悄换后端")
        self.assertIn("key", model.unavailable_reason())

    def test_forced_unknown_provider_is_empty(self):
        """锁了一个注册表里不存在的 provider：必须空，不能偷偷换。"""
        self.cfg.MODEL_PROVIDER = "ollama"   # 本地千问已删，这个名字不再认
        model.probe._cache = None
        self.assertEqual(model.probe(), [])
        self.assertTrue(model.unavailable_reason())

    def test_forced_stub(self):
        self.cfg.MODEL_PROVIDER = "stub"
        self.assertEqual(model.probe(), ["stub"])

    def test_generate_fails_loudly(self):
        self.cfg.MODEL_PROVIDER = "deepseek"
        self.cfg.api_key = lambda: ""
        model.probe._cache = None
        out = model.generate({"text": "在吗"}, {"hints": []})
        self.assertEqual(out["scripts"], [])
        self.assertIn("key", out["error"])
        self.assertEqual(out["provider"], "deepseek")

    def test_invalid_value_falls_back_to_auto(self):
        """写错的值要当自动模式。

        用子进程测：reload(fusion_config) 会把 _base 里改过的 DATA_DIR
        重置回真实路径，后面的测试就会往真库里写数据。
        """
        import os
        import subprocess
        import sys
        code = ("import sys; sys.path.insert(0, %r); import fusion_config as c; "
                "print(c.MODEL_PROVIDER == '')" % _SERVER)
        env = dict(os.environ)
        env["MRW_MODEL"] = "gpt-9"
        out = subprocess.run([sys.executable, "-c", code], capture_output=True,
                             text=True, env=env, encoding="utf-8")
        self.assertEqual(out.stdout.strip(), "True",
                         "MRW_MODEL=gpt-9 应该被当成自动模式：%s" % out.stderr)


class TestApiKeySource(unittest.TestCase):
    """key 从哪来：环境变量 > config.local.json > 空。

    双击 启动.bat 时没有环境变量，只认文件。这条链断了的表现是
    「明明配了 key 却在用本地模型」，而且没有任何报错。
    """

    def setUp(self):
        import fusion_config as cfg
        self.cfg = cfg
        self.saved_path = cfg.LOCAL_CONF
        self.saved_env = __import__("os").environ.pop("DEEPSEEK_API_KEY", None)

    def tearDown(self):
        import os
        self.cfg.LOCAL_CONF = self.saved_path
        if self.saved_env is not None:
            os.environ["DEEPSEEK_API_KEY"] = self.saved_env

    def _write(self, obj):
        import io
        import json
        import os
        import tempfile
        path = os.path.join(tempfile.mkdtemp(), "config.local.json")
        with io.open(path, "w", encoding="utf-8") as fh:
            json.dump(obj, fh)
        self.cfg.LOCAL_CONF = path
        return path

    def test_from_local_file(self):
        self._write({"deepseek_api_key": "sk-from-file"})
        self.assertEqual(self.cfg.api_key(), "sk-from-file")

    def test_env_wins(self):
        import os
        self._write({"deepseek_api_key": "sk-from-file"})
        os.environ["DEEPSEEK_API_KEY"] = "sk-from-env"
        self.assertEqual(self.cfg.api_key(), "sk-from-env")

    def test_missing_file_is_empty(self):
        self.cfg.LOCAL_CONF = "Z:/definitely/not/here.json"
        self.assertEqual(self.cfg.api_key(), "")

    def test_broken_file_is_empty(self):
        import os
        import tempfile
        path = os.path.join(tempfile.mkdtemp(), "config.local.json")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write("{not json")
        self.cfg.LOCAL_CONF = path
        self.assertEqual(self.cfg.api_key(), "", "坏文件只当没配，不能让服务起不来")


class TestLedger(unittest.TestCase):
    """台账链。注意：篡改用例会把最后一行改坏，必须还原。

    `_base` 给整个测试进程只建一个临时目录，ledger.jsonl 是所有用例共享的；
    以前这个用例改完不还原，后面跑 test_api 的 /health 就会看到 chain_ok=false
    —— 单独跑都能过，一起跑才红，属于测试互相污染，不是产品缺陷。
    """

    def setUp(self):
        import fusion_config as cfg
        self.path = cfg.RUNTIME_DIR + "/ledger.jsonl"
        self.saved = None
        if os.path.exists(self.path):
            with open(self.path, "rb") as fh:
                self.saved = fh.read()

    def tearDown(self):
        if self.saved is None:
            if os.path.exists(self.path):
                os.remove(self.path)
            return
        with open(self.path, "wb") as fh:
            fh.write(self.saved)

    def test_append_and_verify(self):
        import fusion_ledger_crypto as ledger
        ledger.append({"kind": "test", "provider": "stub", "cost": 0})
        ok, bad, total = ledger.verify()
        self.assertTrue(ok)
        self.assertIsNone(bad)
        self.assertGreaterEqual(total, 1)

    def test_tamper_detected(self):
        import io
        import json
        import fusion_config as cfg
        import fusion_ledger_crypto as ledger
        ledger.append({"kind": "test", "provider": "stub", "cost": 0})
        path = cfg.RUNTIME_DIR + "/ledger.jsonl"
        with io.open(path, encoding="utf-8") as fh:
            lines = fh.readlines()
        obj = json.loads(lines[-1])
        obj["cost"] = 999
        lines[-1] = json.dumps(obj, ensure_ascii=False) + "\n"
        with io.open(path, "w", encoding="utf-8", newline="\n") as fh:
            fh.writelines(lines)
        ok, bad, total = ledger.verify()
        self.assertFalse(ok, "改了一行必须能被发现")
        self.assertEqual(bad, total)


if __name__ == "__main__":
    unittest.main()

class TestOutboundHeaders(unittest.TestCase):
    """出站请求头：这两样少一样，OpenCode Go 这类网关就直接拒。

    - User-Agent：默认的 Python UA 会被 WAF 当爬虫（Cloudflare error 1010）
    - x-opencode-session：OpenCode Go 要求每个对话带稳定会话 id，
      不带返回 400 MissingSessionID
    """

    def test_config_has_ua(self):
        import fusion_config as _cfg
        self.assertTrue(_cfg.HTTP_UA)
        self.assertNotIn("Python-urllib", _cfg.HTTP_UA)

    def test_headers_include_session(self):
        item = {"api_key": "sk-x", "base_url": "https://x/v1", "model": "m"}
        h = model._headers(item, session="mrw-abc")
        self.assertEqual(h["Authorization"], "Bearer sk-x")
        self.assertEqual(h["x-opencode-session"], "mrw-abc")
        self.assertIn("mrw", h["User-Agent"])

    def test_headers_without_session_use_process_default(self):
        """没显式传会话时也必须带一个稳定 id —— OpenCode Go 不带就 400。

        以前这里断言「不带」，实测网关直接拒；现在默认发进程级 uuid，
        同一个进程里两次调用必须是同一个值。
        """
        item = {"api_key": "sk-x", "base_url": "https://x/v1", "model": "m"}
        h1 = model._headers(item)
        h2 = model._headers(item)
        self.assertIn("x-opencode-session", h1)
        self.assertTrue(h1["x-opencode-session"])
        self.assertEqual(h1["x-opencode-session"], h2["x-opencode-session"])

    def test_session_id_is_stable_per_conversation(self):
        import fusion_pipeline as pipe
        a1 = pipe._session_id(1, "小林")
        a2 = pipe._session_id(1, "小林")
        b = pipe._session_id(1, "另一个人")
        self.assertEqual(a1, a2)
        self.assertNotEqual(a1, b)
        self.assertTrue(a1.startswith("mrw-"))

class TestUnavailableReason(unittest.TestCase):
    """`unavailable_reason()` 必须真去问注册表，而不是自己编。

    实测翻车：注册表里 deepseek 的 key 齐全、`/suggest` 每次 4–8 秒真打模型，
    `/health` 却一直回 ready=false —— 因为这里只看 cfg.MODEL_PROVIDER。
    状态标志撒谎比没有状态更糟：看的人会以为链路断了。
    """

    def setUp(self):
        self._saved_load = model.providers.load
        self._saved_provider = model.cfg.MODEL_PROVIDER
        model.cfg.MODEL_PROVIDER = ""
        model.probe._cache = None

    def tearDown(self):
        model.providers.load = self._saved_load
        model.cfg.MODEL_PROVIDER = self._saved_provider
        model.probe._cache = None

    def _registry(self, items):
        model.providers.load = lambda: {"active": (items[0]["id"] if items else ""),
                                        "items": items}

    def test_ready_when_registry_has_usable_item(self):
        self._registry([{"id": "deepseek", "enabled": True,
                         "base_url": "https://example.invalid/v1",
                         "api_key": "sk-test", "model": "deepseek-v4.1-flash"}])
        self.assertEqual(model.unavailable_reason(), "")

    def test_disabled_item_is_not_ready(self):
        self._registry([{"id": "deepseek", "enabled": False,
                         "base_url": "https://example.invalid/v1",
                         "api_key": "sk-test", "model": "deepseek-v4.1-flash"}])
        self.assertIn("桩模型", model.unavailable_reason())

    def test_stub_only_is_reported_as_stub(self):
        self._registry([])
        self.assertIn("桩模型", model.unavailable_reason())

    def test_forced_provider_without_it_mentions_its_name(self):
        self._registry([])
        model.cfg.MODEL_PROVIDER = "ollama"
        model.probe._cache = None
        self.assertIn("ollama", model.unavailable_reason())

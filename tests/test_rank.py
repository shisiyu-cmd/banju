"""候选排序的把关测试（对应 server/fusion_rank.py）。

这些用例全部来自真实对话里踩过的坑，不是构造出来的：
- 「你哪的 → 七点 刚下课正往食堂走」是答非所问；
- 「你是哪个学校的 → 我学校食堂特别难吃」是绕开问题；
- memory 里写着「城市 沈阳」，候选回「来广州了」是编事实；
- 她说「哦哦」，候选回「那你忙吧」是把她往外推。
"""
import os
import sys
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "server"))

import fusion_rank as rank  # noqa: E402


class TestAnswerFit(unittest.TestCase):
    def test_where_question_prefers_place(self):
        rows = rank.rank(["七点 刚下课正往食堂走", "沈阳 在这边念书"], "你哪的", 14)
        self.assertEqual(rows[0]["text"], "沈阳 在这边念书")

    def test_school_question_needs_school(self):
        rows = rank.rank(["我学校食堂特别难吃", "东北大学 浑南这边"], "你是哪个学校的", 16)
        self.assertEqual(rows[0]["text"], "东北大学 浑南这边")

    def test_whatsup_question(self):
        rows = rank.rank(["我九点后才开饭", "没啥 就惦记你晚饭"], "咋了", 12)
        self.assertEqual(rows[0]["text"], "没啥 就惦记你晚饭")
        self.assertIn("答到了", "".join(rows[0]["why"]))

    def test_plain_question_not_forced(self):
        # 不是问句时不该硬套「答到了」
        _, why = rank.score("还行 刚吃完", "食堂人真多", 14)
        self.assertFalse(any("答到了" in w for w in why))


class TestPenalties(unittest.TestCase):
    def test_city_conflict(self):
        rows = rank.rank(
            ["来广州了，现在去楼下买肠粉", "定位那是之前挂的，我人就在沈阳"],
            "那你现在怎么没在沈阳", 16, memory="学校 东北大学；城市 沈阳")
        self.assertEqual(rows[0]["text"], "定位那是之前挂的，我人就在沈阳")
        self.assertTrue(any("编了个城市" in w for row in rows for w in row["why"]))

    def test_city_allowed_when_in_memory(self):
        _, why = rank.score("在沈阳刚下课", "你哪的", 14, memory="城市 沈阳")
        self.assertFalse(any("编了个城市" in w for w in why))

    def test_repetition(self):
        rows = rank.rank(
            ["食堂十块能吃到撑", "刚打完饭回宿舍"],
            "外卖超过10块", 14, history=["食堂十块能吃到撑 阿姨还多给一勺"])
        self.assertEqual(rows[0]["text"], "刚打完饭回宿舍")

    def test_push_away_after_closing(self):
        rows = rank.rank(["嗯嗯 那你忙吧", "食堂饭点人挤人 刚吃完"], "哦哦", 12)
        self.assertEqual(rows[0]["text"], "食堂饭点人挤人 刚吃完")

    def test_ai_words(self):
        rows = rank.rank(["总之希望你能理解", "刚到家 正换鞋"], "到家了吗", 14)
        self.assertEqual(rows[0]["text"], "刚到家 正换鞋")

    def test_too_long_is_last(self):
        rows = rank.rank(["今天食堂人多吗？你吃了吗？", "刚吃完 食堂人多"], "咋了", 12)
        self.assertEqual(rows[0]["text"], "刚吃完 食堂人多")
        self.assertIn("超长", "".join(rows[-1]["why"]))

    def test_question_flood(self):
        rows = rank.rank(["你今天干嘛了？吃了吗？几点睡？", "刚下课 正准备吃饭"], "在吗", 14)
        self.assertEqual(rows[0]["text"], "刚下课 正准备吃饭")


class TestRankShape(unittest.TestCase):
    def test_sorted_and_explained(self):
        rows = rank.rank(["a", "刚到家 正换鞋"], "咋了", 12)
        self.assertEqual(len(rows), 2)
        self.assertGreaterEqual(rows[0]["score"], rows[1]["score"])
        self.assertTrue(all("why" in r and "text" in r for r in rows))

    def test_empty_scripts(self):
        self.assertEqual(rank.rank([], "在吗", 12), [])


class TestInviteRepeat(unittest.TestCase):
    """约过一次就别再约：真实记录里连着三轮都在「明晚食堂门口」。"""

    def test_repeat_invite_loses(self):
        hist = ["她：可以", "我：那明晚食堂门口碰"]
        rows = rank.rank(["那明晚食堂门口见", "那我带你去吃锅包肉"], "可以", 14, hist)
        self.assertEqual(rows[0]["text"], "那我带你去吃锅包肉")
        self.assertIn("刚约过又约", "".join(rows[-1]["why"]))

    def test_no_history_no_penalty(self):
        sc, why = rank.score("那明晚食堂门口见", "可以", 14, ["她：可以"])
        self.assertNotIn("刚约过又约", why)

    def test_her_asking_meet_does_not_matter_here(self):
        # 排序层只看「我说过没有」；她主动约不约由 generate 的闸门判。
        hist = ["我：明天见"]
        sc, why = rank.score("那明晚别迟到哈", "明天见吗", 14, hist)
        self.assertIn("刚约过又约", why)


class TestHerRefusedMeet(unittest.TestCase):
    """她说了「我不敢」之后，任何约会动作都得压到底。"""

    def test_detects_refusal(self):
        self.assertTrue(rank.REFUSE_MEET.search("我不敢"))
        self.assertTrue(rank.REFUSE_MEET.search("有点怕 先不见吧"))
        self.assertTrue(rank.REFUSE_MEET.search("还没准备好"))
        self.assertFalse(rank.REFUSE_MEET.search("我在食堂"))

    def test_history_or_current_line(self):
        hist = ["她：是 到时候我找你", "她：我不敢"]
        self.assertTrue(rank._her_refused_meet(hist))
        self.assertTrue(rank._her_refused_meet([], "我不敢"))
        self.assertFalse(rank._her_refused_meet(["她：好", "我：那先这样"]))

    def test_invite_after_refusal_loses_hard(self):
        hist = ["她：是 到时候我找你", "我：是 到时候我找你", "她：我不敢"]
        rows = rank.rank(
            ["那我先到 你随意", "那不见 就聊着", "哈哈 那我不催你"],
            "我不敢", 14, hist,
        )
        worst = rows[-1]
        self.assertIn("她说了不敢见，别再约", "".join(worst["why"]))
        self.assertLess(worst["score"], rows[0]["score"])

    def test_teasing_her_fear_is_penalised(self):
        """「胆儿这么小呢 我又不凶」——她说不的时候这句是嘲笑，不是调节气氛。"""
        hist = ["她：我不敢"]
        rows = rank.rank(
            ["胆儿这么小呢 我又不凶", "行 那我先记着", "不着急 这阵子先聊着"],
            "我不敢", 14, hist,
        )
        self.assertEqual("胆儿这么小呢 我又不凶", rows[-1]["text"])
        self.assertIn("拿她的害怕开玩笑", "".join(rows[-1]["why"]))
        self.assertFalse(any("拿她的害怕" in "".join(r["why"]) for r in rows[:2]))


if __name__ == "__main__":
    unittest.main()

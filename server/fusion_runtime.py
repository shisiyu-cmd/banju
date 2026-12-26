# -*- coding: utf-8 -*-
"""判断层门面：实现已拆到 runtime/ 包里，这里只做 re-export。

历史原因，全项目都 `import fusion_runtime as runtime`；
拆包时保留这个模块名，调用方一行都不用改。
"""

from __future__ import annotations

from runtime.lexicon import *          # noqa: F401,F403
from runtime.detectors import *        # noqa: F401,F403
from runtime.detectors import _detect_type_rules  # noqa: F401  (训练脚本要用它做基线)
from runtime.scoring import *          # noqa: F401,F403
from runtime.gate import *             # noqa: F401,F403
from runtime.decide import *           # noqa: F401,F403
from runtime.judge import *            # noqa: F401,F403
from runtime.decide import _quick_temp  # noqa: F401  (测试直接用)

__all__ = ["analyze", "judge", "detect_type", "decide_reply", "advance_gate",
           "temp_prior", "attract_prior", "features", "compute_interval",
           "interval_tier", "detect_stop_contact", "detect_correction",
           "detect_shit_test", "emotion_at_you", "build_cautions",
           "build_correction_note", "norm", "ctx_needs_reply"]

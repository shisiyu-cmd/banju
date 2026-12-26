import { useEffect, useState } from "react";
import { Sheet } from "./Sheet";
import {
  MBTI_LIST,
  ZODIAC_LIST,
  loadMe,
  pushMe,
  saveMe,
  type MeProfile,
} from "../core/me";

interface Props {
  open: boolean;
  onClose: () => void;
  onSaved: (me: MeProfile) => void;
}

const STYLE_CHIPS = ["短句直接", "带点幽默", "偏沉稳", "少用表情", "轻松不油腻"] as const;

/**
 * 新用户注册成功后的「完善我的档案」引导卡（全部选填，可一键跳过）。
 * 填完直接喂给【可用事实白名单】，避免生成时缺真实信息或偏离个人说话风格。
 */
export function MeOnboardingDialog({ open, onClose, onSaved }: Props) {
  const [form, setForm] = useState<MeProfile>({});

  useEffect(() => {
    if (open) setForm(loadMe());
  }, [open]);

  const setField = (k: keyof MeProfile) => (v: string) => {
    setForm((prev) => ({ ...prev, [k]: v }));
  };

  const toggleStyleChip = (chip: string) => {
    setForm((prev) => {
      const cur = (prev.style ?? "").trim();
      const parts = cur ? cur.split(/[、，,\s]+/).filter(Boolean) : [];
      const exists = parts.includes(chip);
      const next = exists ? parts.filter((x) => x !== chip) : [...parts, chip];
      return { ...prev, style: next.join("、") };
    });
  };

  const handleSkip = () => {
    try {
      localStorage.setItem("mrw_me_onboarded_v1", "1");
    } catch {
      /* 忽略隐私模式 */
    }
    onClose();
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned: MeProfile = { ...loadMe() };
    for (const k of ["city", "age", "job", "school", "style", "mbti", "zodiac", "avoid"] as const) {
      const val = (form[k] ?? "").trim();
      if (val) cleaned[k] = val;
      else delete cleaned[k];
    }
    saveMe(cleaned);
    void pushMe(cleaned);
    try {
      localStorage.setItem("mrw_me_onboarded_v1", "1");
    } catch {
      /* 忽略隐私模式 */
    }
    onSaved(cleaned);
    onClose();
  };

  const styleVal = form.style ?? "";

  return (
    <Sheet open={open} onClose={handleSkip} label="完善你的档案" className="me-onboard-sheet">
      <div className="sheet me-onboard-card">
        <button type="button" className="sheet-close-btn" aria-label="跳过并关闭" onClick={handleSkip}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>
        <div className="sheet-head">
          <h2>完善你的档案</h2>
          <p>花 20 秒填一下基本情况，回复会更贴合你的真实身份，绝不瞎编（全部选填）</p>
        </div>
        <form className="me-onboard" onSubmit={handleSave}>

        <div className="me-onboard-grid">
          <label className="me-onboard-field">
            <span>所在城市</span>
            <input
              type="text"
              placeholder="如：上海、杭州"
              maxLength={24}
              value={form.city ?? ""}
              onChange={(e) => setField("city")(e.target.value)}
            />
          </label>
          <label className="me-onboard-field">
            <span>年龄</span>
            <input
              type="text"
              placeholder="如：25"
              maxLength={12}
              value={form.age ?? ""}
              onChange={(e) => setField("age")(e.target.value)}
            />
          </label>
          <label className="me-onboard-field">
            <span>职业 / 方向</span>
            <input
              type="text"
              placeholder="如：产品、设计、在读"
              maxLength={32}
              value={form.job ?? ""}
              onChange={(e) => setField("job")(e.target.value)}
            />
          </label>
          <label className="me-onboard-field">
            <span>学校（可选）</span>
            <input
              type="text"
              placeholder="在读或想提再填"
              maxLength={32}
              value={form.school ?? ""}
              onChange={(e) => setField("school")(e.target.value)}
            />
          </label>
          <label className="me-onboard-field">
            <span>MBTI</span>
            <select value={form.mbti ?? ""} onChange={(e) => setField("mbti")(e.target.value)}>
              <option value="">不填也行</option>
              {MBTI_LIST.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label className="me-onboard-field">
            <span>星座</span>
            <select value={form.zodiac ?? ""} onChange={(e) => setField("zodiac")(e.target.value)}>
              <option value="">不填也行</option>
              {ZODIAC_LIST.map((z) => (
                <option key={z} value={z}>
                  {z}座
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="me-onboard-field">
          <span>平时说话风格</span>
          <div className="me-onboard-chips">
            {STYLE_CHIPS.map((c) => {
              const on = styleVal.includes(c);
              return (
                <button
                  key={c}
                  type="button"
                  className={"me-onboard-chip" + (on ? " on" : "")}
                  onClick={() => toggleStyleChip(c)}
                >
                  {c}
                </button>
              );
            })}
          </div>
          <input
            type="text"
            placeholder="也可自由补充，如：简短直接、不爱发波浪号"
            maxLength={60}
            value={styleVal}
            onChange={(e) => setField("style")(e.target.value)}
          />
        </div>

        <label className="me-onboard-field">
          <span>绝对别提的事（可选）</span>
          <input
            type="text"
            placeholder="如：前任、工资、身高"
            maxLength={60}
            value={form.avoid ?? ""}
            onChange={(e) => setField("avoid")(e.target.value)}
          />
        </label>

        <div className="me-onboard-actions">
          <button type="button" className="me-onboard-skip" onClick={handleSkip}>
            先跳过，稍后再填
          </button>
          <button type="submit" className="me-onboard-save">
            保存并开始使用
          </button>
        </div>
        </form>
      </div>
    </Sheet>
  );
}

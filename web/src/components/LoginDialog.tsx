import { useState } from "react";
import { Sheet } from "./Sheet";

export interface LoginDialogProps {
  open: boolean;
  error: string | null;
  onClose: () => void;
  onSubmit: (name: string, password: string) => void;
}

export function LoginDialog({ open, error, onClose, onSubmit }: LoginDialogProps) {
  const [name, setName] = useState("admin");
  const [password, setPassword] = useState("");

  return (
    <Sheet open={open} onClose={onClose} label="登录">
      <form
        className="sheet"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(name.trim(), password);
        }}
      >
        <div className="sheet-head">
          <h2>登录</h2>
        </div>

        <div className="sheet-form">
          <label className="sheet-field">
            <span className="sheet-label">用户名</span>
            <input
              type="text"
              autoComplete="username"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="sheet-field">
            <span className="sheet-label">密码</span>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
        </div>

        <p className="sheet-hint">
          {error ?? "默认管理员 admin，密码在 server/fusion_config.py 或 MRW_ADMIN_PIN"}
        </p>

        <div className="sheet-actions">
          <button className="sheet-btn" type="button" onClick={onClose}>
            取消
          </button>
          <button className="sheet-btn primary" type="submit">
            登录
          </button>
        </div>
      </form>
    </Sheet>
  );
}

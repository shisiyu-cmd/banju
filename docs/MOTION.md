# 动效与交互检查记录

> 2026-11-09，版本 3.36.0

---

## 一、参考的开源项目 / 公开方案

| 来源 | 用到的点 |
|---|---|
| Josh Comeau《Springs and Bounces in Native CSS》 | 用 `linear()` 写弹簧曲线，不引第三方库 |
| [motion.dev/docs/css](https://motion.dev/docs/css) | 同样是「CSS 变量 + linear()」的弹簧做法 |
| [Open WebUI](https://github.com/open-webui/open-webui) / LobeChat | 聊天界面共同做法：新消息淡入 + 上浮 8~12px，200~300ms，只动 transform/opacity |

没有引入 framer-motion / GSAP —— 这个产品要长期维护，
多一个运行时依赖就是多一处风险；CSS 能做的就用 CSS 做。

---

## 二、实际加了什么

新增 `web/src/motion.css`（约 200 行）：

| 元素 | 动效 |
|---|---|
| 回合卡片 | 淡入 + 上浮 10px + 轻微缩放，280ms 弹簧 |
| 弹窗 | 用 `@starting-style` + `overlay/display allow-discrete` 做原生进出场 |
| 遮罩 | 淡入 |
| Toast | 从下方 10px 弹入 |
| 按钮 / chip | 按下缩到 0.97，弹簧回弹 |
| 会话项 | 按下缩 0.99；拖动时抬到 1.02 + 阴影 |
| 输入区 | 聚焦时边框高亮 + 3px 光晕 |
| 生成中 | 主按钮呼吸 |
| 流式文本 | 光标 blink（`.streaming-caret`） |

全都遵守 `prefers-reduced-motion: reduce`（系统开了「减少动态效果」就全部关掉）。

弹簧曲线用 `linear()` 近似 stiffness 235 / damping 10，
老浏览器回退到 `cubic-bezier(0.22, 1.28, 0.36, 1)`。

---

## 三、逐个操作检查结果

在调试浏览器里对着真实 DOM 跑了一遍（`http://127.0.0.1:8770`）：

| 操作 | 结果 |
|---|---|
| 打开设置弹窗 | ✅ `open:true`、`opacity:1`、`transition: opacity, transform, overlay, display` |
| 账号弹窗 | ✅ 三个 tab（登录/注册/忘记密码），字段正确 |
| 切到「注册」 | ✅ 出现「注册后会发一封验证邮件」提示 |
| 切到「忘记密码」 | ✅ 只剩邮箱一个输入框 |
| 新建对话 | ✅ 侧栏 +1 |
| 点示例句 | ✅ 填进输入框 |
| 点判断（真实模型） | ✅ 出话术，回合带 `turn-in` 动画 |
| 复制 | ✅ Toast「已复制」，动画 `toast-in` |
| 记忆面板 | ✅ 打开、布局正常 |
| 主题切换 | ⚠️ 发现 bug，见下 |
| 浅色主题 | ✅ 实际截图确认可读（不是白底白字） |

---

## 四、这轮修掉的三个 bug

### ① 「跟随系统」在深色系统下变成浅色

```js
// 之前
if (theme === "system") root.removeAttribute("data-theme");
```

属性被删掉后，CSS 落到 `:root` 的**浅色**默认变量上 ——
系统和选项的含义正好相反。

改成始终写入 `data-theme`（包括 `system`），CSS 里的
`@media (prefers-color-scheme: dark) :root[data-theme="system"]` 才会生效。

### ② 已登录还显示「未登录」

云账号登录后，顶栏那个「未登录」chip 是服务端模式的 `user` 状态，
和云账号没关系，看着像没登录成功。现在有账号时不再显示。

### ③ 邮箱太长会把顶栏挤变形

账号 chip 加了 `max-width: 190px`（手机上 110px）+ 省略号，长邮箱截断显示。

---

## 五、还没验的

| 项 | 原因 |
|---|---|
| 导出 / 导入 | 需要选文件，桌面自动化不好可靠点 |
| 删除会话的确认框 | 同上（会弹 confirm） |
| 会话拖拽排序 | 需要按住拖动，鼠标序列容易误触 |
| 手机上的动效观感 | 需要真机看帧率 |
| iOS Safari 的 `@starting-style` | Safari 17.4+ 支持，旧版本会退化成无动画 |

这几项建议你在真机上点一遍，有问题我再改。

# 前端交互层（Radix + Motion）

> 2026-11-13。视觉仍是手写 CSS；这里只记「行为」和「动效」两层的取舍，避免以后有人再引一整套 UI 库把玻璃主题推翻。

## 为什么只引两件，而不是一套 UI 框架

- AntD / MUI：自带一整套排版、阴影、圆角、色板，等于把 124 KB 手写 CSS（56 个变量、`data-theme`、`backdrop-filter` 玻璃层）全部作废重写，主包还要再 +300 KB。
- Tailwind / shadcn：与现有 8 个 CSS 文件形成双轨，改一个按钮要在两套体系之间对齐。
- 缺的其实只有两件事：**弹层行为**（焦点陷阱、滚动锁、方向键、typeahead）和**动效**（列表让位、转场）。所以只引 Radix Primitives + framer-motion。

## 结构

| 文件 | 职责 |
| --- | --- |
| `web/src/components/Sheet.tsx` | Radix Dialog 包装：遮罩、`aria-modal`、焦点归还；另导出 `lockScroll(on)` 给原生 `<dialog>` 用 |
| `web/src/components/Select.tsx` | Radix Select，触发器/菜单仍用 `.dd-btn` / `.dd-menu` / `.dd-item` |
| `web/src/ui.ts` | `switchView(fn)`（View Transitions + `flushSync`）、`haptic(pattern)` |
| `web/src/sheet.css` | 弹层定位（`position:fixed` 居中）、进出场弹簧、`reduced-motion` |
| `web/src/components/TurnCard.tsx` | `motion.article layout="position"`，进出场与列表让位 |
| `web/src/motion.css` | 只保留 CSS 能做的部分（弹窗、遮罩、View Transition）；`.turn` 的进场已交给 Motion，别再加 CSS 动画 |

## 几个踩过的坑

1. **`dialog.sheet-dialog` 的样式不会命中 Radix 的 div**。旧 CSS 用元素选择器写宽度和 `margin:auto`，换成 div 后必须自己 `position:fixed; left:50%; top:50%; transform:translate(-50%,-50%)`。
2. **别同时用 CSS 动画和 Motion 管同一个元素**。`animation-fill-mode: both` 会一直压着 inline transform，`layout` 动画看起来像没生效。
3. **Radix Select 的触发器要自己收省略号**：`[data-radix-select-value]` 默认不裁剪，长模型名会压到箭头上，需要 `min-width:0; overflow:hidden; text-overflow:ellipsis`。
4. **View Transitions 必须 `flushSync`**：React 异步提交会在快照之后才更新 DOM，转场就变成「旧页 → 旧页」。
5. **原生 `<dialog>` 不锁背景滚动**，iOS 上手指照样推着页面跑；`SettingsDialog` 因此补了 `lockScroll(open)`。
6. **原生 `<dialog>` 里放 Radix Select 会「点了没反应」**。`showModal()` 让 dialog 进入浏览器 top layer，dialog 之外的一切都是 inert；Radix 把菜单 Portal 到 `body`，既在 dialog 底下看不见，也拿不到焦点。判断方法：点开触发器后 `document.querySelector('[role=listbox]')` 为 `null` 就是这个坑。设置里的 MBTI / 星座因此写成 `MePick`：列表**就地展开在字段下面**（不 Portal、不做绝对定位），跟着弹层滚动，既不被 top layer 压住，也不被 `.dialog-form` 的 `overflow` 裁掉；样式完全跟主题（`.me-list` / `.me-opt`，选中行 `--accent-soft` 底 + 勾）。也不用原生 `<select>`：它弹的是系统菜单，颜色圆角字号都跟不了主题。
7. **吸底栏要跨满整行**。设置弹层宽屏是两列网格，`.dialog-actions.sticky` 不写 `grid-column: 1 / -1` 就只占右半列，左侧内容会和「关闭」按钮并排挤在一起。

## 选模型（2026-11-14）

- 打开「编辑」后自动 `POST /api/providers/models`（450ms 防抖），把端点返回的模型做成弹层内嵌的可搜索列表；不用 Portals（见坑 6）。
- 保存 / 使用后自动实测一次，界面上是 `路由确认：<served> · <ms> · 回「<sample>」`；`requested !== served` 时变成 `⚠ 请求的是 A，实际返回 B`。

## 代价

主包 320 KB → 556 KB（gzip 111 → 188 KB），本地模式包不变（1,214 KB，按需加载）。移动端首屏多约 77 KB gzip，换来的是键盘可用的下拉、锁住的背景、不抖的列表。

## 字体（2026-11-14）

`-apple-system` 只在苹果设备上生效，Windows 上中文落微软雅黑、拉丁落 Segoe UI，两套字形拼在一起就是「不像 iOS」。现在自托管两支字体：

| 字体 | 用途 | 来源 | 体积 |
| --- | --- | --- | --- |
| Inter（latin / latin-ext） | 拉丁字母与数字，骨架接近 SF Pro | `@fontsource-variable/inter` | 2 片，约 100 KB |
| MiSans VF（56 片 unicode-range） | 中文，低对比、笔画均匀，观感接近苹方 | `misans`（小米，可商用） | 4.47 MB，**按需只下载用到的片** |

- 生成脚本：`tools/pack_fonts.py` → `web/public/fonts/`（`fonts.css` + 切片），`index.html` 里一行 `<link rel="stylesheet" href="/fonts/fonts.css">`。
- 字体栈：`-apple-system, "SF Pro Text", "SF Pro Display", "Inter", "MiSans VF", "PingFang SC", "Hiragino Sans GB", system-ui, "Segoe UI", "Microsoft YaHei", sans-serif`（苹果设备仍然优先系统 SF / 苹方，不浪费带宽）。
- 排版微调：正文 `letter-spacing: -0.004em`（中文不再被挤）、`font-synthesis: none`；12–13px 的小字统一 500 字重（MiSans 400 在小字号下偏细）；时间戳/额度用 `tabular-nums`。
- 实测：首页加载 17 个切片（约 1.2 MB，二次访问走缓存），`document.fonts` 里 Inter 与 MiSans VF 均为 `loaded`。

## 浅色主题（2026-11-14，v3）

深色完全不动，浅色单独一份 `web/src/theme-light.css`（最后引入，所有选择器都带 `html[data-theme="light"]` 作用域）。

- **白纸 + 发丝线**，不用彩色玻璃：`--bg #f5f6f8`、卡片纯白、`1px rgba(16,20,28,.085)` 描边 + 双层极浅投影，画布只有两团 20% 不到的径向色（`#e9f0fb` 右上 / `#fbf2ea` 左下）。
- **主话术是纸卡不是按钮**：淡靛蓝底（`#f7f9ff → #eef2fd`）+ 3px 左侧墨蓝竖线 + 深墨字，复制按钮才用实心；`#2b4a9e` 只留给「可点」和「结论」。
- **判断结论整条淡底**（`.verdict` 绿/红 8%），一眼能看出回不回。
- **顶栏冷白不透明**（`rgba(250,251,253,.88)`），滚动内容不会从缝里透字；`.relation-strip` 用 `0 -18px 0 0 #f5f6f8` 的实心投影向上盖住吸顶缝。
- **减噪**：顶栏去掉重复的「未登录」、模型 chip 无模型名时显示「本地」；底栏 `来源/分型/语气` 常态透明、hover 才浮底；`关系档案` 从实心蓝胶囊改 7% 蓝底；`清空` 常态灰字、hover 才红。
- **宽度**：≥1500px 内容列 760 → 820。

主题解析写在 `App.tsx`：`system` 时用 `matchMedia` 解成明确的 `light` / `dark` 写到 `data-theme`，CSS 不必再为 `system` 复制一遍媒体查询。


# 客户管理 UI 规范（panel 视觉体系）

> 适用范围：`panel.css` / `panel.html` / `panel.js` 渲染的「客户管理」面板（采集总表 / 公海池 / 我的客户 / 客户详情 / 新建/编辑 / 加入发件任务弹窗）。
> 本文档是后续修改「客户管理」UI 的唯一参照，所有色值、圆角、间距一律取自 `panel.css` 的既有 token，不得另起一套。

## 0. 设计语言一句话

**墨绿 + 灰绿中性色、白卡片、低饱和浅底** 的极简风格；主色深绿 `#146b55`，全站只用一种强调色，状态用「绿 / 黄 / 橙棕」三色语义，无蓝、无紫、无渐变色。

---

## 1. 颜色系统（设计 token）

面板通过 CSS 变量定义，**浅色模式**：

| Token | 色值 | 用途 |
|---|---|---|
| `--ink` | `#172522` | 主文字（近墨绿黑） |
| `--muted` | `#586b65` | 次要文字 / 说明 / 表格表头 |
| `--line` | `#dae3df` | 边框 / 分隔线 |
| `--paper` | `#ffffff` | 卡片 / 弹窗 / 控件背景 |
| `--accent` | `#146b55` | 主色（深绿，主按钮 / 激活态 / 链接强调） |
| `--tint` | `#e8f4ee` | 主色浅底（选中态 / 浅标签底） |
| 页面背景 | `#f5f7f7` | `:host` 背景，极浅灰绿 |

**深色模式**（`prefers-color-scheme: dark`）：

| Token | 色值 | 用途 |
|---|---|---|
| `--ink` | `#ebf2ef` | 主文字 |
| `--muted` | `#adc1b8` | 次要文字 |
| `--line` | `#37473f` | 边框 |
| `--paper` | `#212d27` | 卡片/弹窗/控件背景 |
| `--tint` | `#273e33` | 浅底 |
| `--accent` | `#8acdb2` | 主色（浅绿） |
| 页面背景 | `#1a211e` | `:host` 背景 |

> 开发原则：**永远通过 `var(--xxx)` 取色，不要硬编码色值**。改一套配色只需改 `:host` 里的 token。

### 状态色 / 语义色（硬编码，属于固定语义）

| 场景 | 色值 | 说明 |
|---|---|---|
| 焦点框 `:focus-visible` | `#208c73`（2px 实线，offset 2px） | 比主色略亮，保证对比 |
| 错误提示 `#notice` / `#dialogNotice` | `#934316` | 橙棕，表单/操作失败 |
| 错误文字 `#recordError` | `#a34a24` | 记录保存错误 |
| 弹窗遮罩 `dialog::backdrop` | `#18282455` | 半透明墨绿 |
| 表头底色 `th` | `#f6f8f7`（深色 `#28352d`） | 极浅灰绿 |

### 状态标签（`.tag`）

| 标签 | 文字色 | 底色 |
|---|---|---|
| 默认（通用） | 继承 `--ink` | `#eef2f1` |
| `regular`（熟客）/ `talking`（完成发信） | `--accent` | `--tint` |
| `negotiating`（成交中）/ `queued`（已加入任务） | `#755409`（深色 `#f0dca5`） | `#fcf3d9`（深色 `#493e24`） |

---

## 2. 字体与排版

- 字体族：`"Inter", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`（英文 Inter，中文 PingFang SC）
- 基准字号：`14px`
- 标题 `h1/h2`：`clamp(21px, 2vw, 29px)`，字重 `550`，字距 `-0.035em`
- 表格字号：`13px`；表头字重 `500`；次要说明 `small` 用 `--muted`

---

## 3. 圆角

| 元素 | 圆角 |
|---|---|
| 按钮 / 输入框 / 下拉 | `7px` |
| 状态标签 `.tag` | `5px` |
| 工作区卡片 `.workspace` / 弹窗 `dialog` | `12px` |

---

## 4. 组件规范

### 按钮 / 输入 / 下拉
- 边框 `1px solid var(--line)`，背景 `var(--paper)`，文字 `var(--ink)`
- 最小高度 `34px`，内边距 `5px 11px`
- hover（可点时）边框变 `var(--accent)`；disabled `opacity: .5`
- **主按钮 `.primary`**：背景 `var(--accent)`，边框 `var(--accent)`，文字 `white`（深色模式背景 `#275e48`）
- 复选框 `accent-color: var(--accent)`

### 表格
- `width:100%`，`border-collapse:collapse`，左对齐，字号 `13px`
- 单元格内边距 `11px 10px`，行间 `border-bottom: 1px solid var(--line)`
- 首列（勾选框）`padding-left:16px`、宽 `32px`；第 2 列公司名 `min-width:155px`；第 3 列联系方式 `min-width:145px` 且 `overflow-wrap:anywhere`；第 4 列起 `white-space:nowrap`
- 表头：`color: var(--muted)`，底色 `#f6f8f7`，字重 `500`

### 标签（状态）
- `inline-block`，圆角 `5px`，内边距 `4px 7px`，底色见「状态色」表

### 弹窗 `dialog`
- 内边距 `22px`，宽 `520px`，`max-width: min(520px, 94vw)`，`max-height: 90dvh` 可滚动
- 圆角 `12px`，背景 `var(--paper)`，文字 `var(--ink)`
- 遮罩 `#18282455`
- 关闭按钮 `.close`：无边框、字号 `22px`、右浮动

### 顶部页签 / 筛选 tab
- 页签 `#pages`：间距 `6px`，下边框 `1px solid var(--line)`
- 激活态 `[aria-current=page]` / 筛选选中 `[aria-pressed=true]`：底色 `var(--tint)`，文字 `var(--accent)`，无边框

### 布局区块
- `header/footer/.toolbar/.actions/#filters` 均为 `flex`，`gap:9px`，`flex-wrap:wrap`
- `#filters` 底部 `border-bottom: 1px solid var(--line)`，间距 `gap:3px`
- 表单 `label`：`display:grid; gap:5px; font-size:13px`（label 在上、控件在下）

---

## 5. 间距（常用值，非严格 4px 阶梯）

| 用途 | 值 |
|---|---|
| 微间距（页签内、filter 内） | `3px` / `5px` / `6px` |
| 常规间距（header/footer/toolbar/actions） | `9px` |
| 表格单元格 | `11px 10px` |
| 区块内边距（filters/toolbar/footer） | `13px 16px` |
| 弹窗内边距 | `22px` |
| 主区域外边距 | `clamp(14px, 3vw, 40px)` |
| header 与内容间距 | `20px` |

---

## 6. 响应式（`@media (max-width:550px)`）

- 页签间距收窄（`padding-inline:8px`、`gap:0`）
- `#toolbar/#filters/footer` 内边距 `9px`；主区域 `10px`
- 搜索框 `flex-basis:100%`（独占一行）
- 弹窗内边距 `16px`

---

## 7. 落地检查清单（改 UI 后自检）

1. 所有颜色走 `var(--*)`，无新增硬编码色值（状态色除外，见第 1 节）
2. 圆角仅用 `5px / 7px / 12px` 三档
3. 主按钮唯一强调色是 `--accent`，不引入第二主色
4. 状态标签用 `.tag` + 既有 class（`regular/talking/negotiating/queued`），语义色不变
5. 弹窗宽不超过 `520px`，可滚动 `90dvh`
6. 深色模式与浅色模式都需可见（焦点框、标签、主按钮在深色下已单独定义）

---

## 附：与本插件「自动化获客」视图的差异（提醒，勿混用）

`runtime/frontend/views.css`（自动化获客）用的是**另一套配色**：青绿 `#0f766e` 主色 + 青柠 `#c8f23c` 强调 + slate `#66758b` 中性色，色值硬编码、无 token。

- 改「客户管理」→ 对齐本规范（`panel.css` 绿色系）
- 改「自动化获客 / 发信任务」→ 属于同事负责的 `views.css`，勿动
- 若要全插件统一视觉，需与同事协商，不在此规范范围内

# 聊天页五问题修复 · 设计注记（当前稿：变体三 v9，2026-11-23）

> 本文件描述**当前定稿状态**，逐轮补丁已合并。实测数值为 2026-11-23 浏览器实测，以重测为准。
> 实施计划（行为契约 / 实现细节 / 测试用例 / 入口与验收提示词）见 `docs/plans/2026-11-23-chat-ui-parity-translation-zh/`，实施以该目录为准。

## 效果图

| 文件 | 说明 |
|---|---|
| `chat-five-fixes-variant-3-card.html` | **主效果图（定稿候选）**：聊天页 + 侧栏，组件样式逐字对齐源码 |
| `sidebar-status-variant-compare.html` | 会话状态标识：现状对照 + 三变体并排（同数据同比例）；顶部有「操作钮浮层」开关 |
| `chat-five-fixes-variant-1-faithful.html` / `-2-toolbar.html` | 首轮另两个方向，已被变体三取代，仅留档 |

## 原型中三处「待确认」的裁决（2026-11-23）

用户裁决「就按照现在的原型图去做」，原型默认值即定稿：

1. **滚动条位置** = 居中（卡片右缘与侧栏右边线之间两侧各 7px）。
2. **会话卡的隐藏操作钮组**（占用标题 46–70px）= 不改悬停浮层，本批不处理。
3. **翻译进行中的「中止」入口** = 不提供；翻译开始后自行跑完。

## 一、五个问题的当前解法

### 1. 侧栏滚动条位置
- 现状：`.sidebar__sessions { padding: 0 2px 8px }`，滚动条槽紧贴卡片右缘（2px），距侧栏右边框线 12px。
- 改法：`.sidebar__sessions { margin-right: -5px; padding: 0 7px 8px 2px }`——列表盒向右延伸 5px，滚动条槽两侧各留 7px；卡片位置与宽度不变（实测 202px）。
- 备选「紧贴拖动栏」：`margin-right: -12px; padding: 0 14px 8px 2px`（槽距卡片 14px、距边线 1px）。主效果图底部有三档 4 倍放大对照（现状 / 居中 / 紧贴）。
- 滚动条外观不变（全局 `main.css`：8px，容器悬停才显形）。
- 拖拽手柄的真实形态：侧栏右侧一条**独立的 5px 透明条**（`AppLayout.vue` `.resize-handle`，悬停变 accent），位于侧栏右边框线之外。主效果图已按此画。

### 2. 主会话页横向滚动条（根因已定位并复现，2026-11-23）
- **根因**：气泡外层容器 `.bubble-wrap` 是按内容自适应宽度、不拉伸的 flex 项，且**没有最大宽度**。Markdown 表格（`width: max-content`）、代码块长行、行内公式、Mermaid 图的「最小宽度」很大，把外层顶开；这些元素自身虽有内部滚动，但外层先被撑开，内部滚动永不触发，于是整个消息区出现横向滚动条。气泡自己的 `max-width: 85%` 是百分比，约束不了按内容自适应的父容器。
- **复现数据**（真实浏览器 + 源码原样 CSS，主区宽 1115px）：代码块长行溢出 1310px、4 列普通表格 628px、宽公式 587px、宽 Mermaid 613px；长链接、长英文串、长行内代码、大图片、用户消息**不溢出**。给 `.bubble-wrap` 加 `max-width: 100%` 后全部归零。
- **改法**：`.bubble-wrap` 加 `max-width: 100%`（一行）。**不加** `overflow-x: hidden`（会掩盖将来的回归并裁掉内容），**不加**多余的 `overflow-wrap`（实测长链接本就能折行）。原型早期版本里的这两条是定位根因前的示意写法，v9 已删除并换成真正的修复。
- **同根的遗留上限**：消息流里还有 4 处钉着 752px（流式翻译行、轮末改动摘要失败提示行、流式工具调用框、轮末文件改动卡片），是更早一版列宽的遗留值；气泡放开到整列后它们会比气泡窄 48px（列宽 800px、上限 752px），须一并放开。

### 3. 时间行（用户 / AI 同形态）
- 两者都在**气泡内底部**的 meta 行：上方 1px 浅线（`border-top: 1px solid var(--color-border)`）+ 时钟 svg + `0.6875rem` tabular-nums。
- 用户：「你 · 发送于 HH:mm:ss」；AI：「0:42 · 结束于 HH:mm:ss」。
- 与现状的差异：用户时间现在在气泡**外**下方（`.bubble-caption`），需移入气泡内并与 `.bubble__meta` 归一；`.bubble__meta` 由 `inline-flex` 改为 `display: flex; width: 100%`（为了承载右侧的复制钮）。
- 现状 caption 行还承载「来自队列」标签（`parentTaskId`）与导出快照门控，移入时须一并处理；`formatEndedAt` 的签名有 tdd 钉（`tdd-user-message-time-verify` S2），不动。

### 4. 复制 / 翻译按钮
- **复制钮**：单独留在 meta 行最右端（`.bubble__copy` 的视觉语言：13px 图标、radius-sm、hover panel-soft 底描边）。
- **翻译控件合并为一个按钮**（用户裁决）：「查看译文 / 查看原文」切换钮，固定在气泡 role 行右端（思考块在标题行右端），不随状态换位置。形态沿用 `TranslationChrome.vue` `.swap-pill`。
- **文案 = 点击后的结果；颜色 = 翻译状态。**

  | 翻译状态 | 当前显示 | 按钮 | 颜色 | 图标 |
  |---|---|---|---|---|
  | 未翻译 / 已中止 | 原文 | 查看译文（点击即开始翻译） | 默认灰 | 译 |
  | 翻译中 | 译文 | 查看原文（切回原文，翻译不中断） | 蓝 | 旋转的刷新箭头 |
  | 翻译中 | 原文 | 查看译文 | 蓝 | 旋转的刷新箭头 |
  | 完成 | 译文 | 查看原文 | 绿 | 双向箭头 |
  | 完成 | 原文 | 查看译文 | 绿 | 双向箭头 |
  | 失败 | 部分译文 | **重新翻译**（仅重译失败段）+ 查看原文 | **红** + 默认灰 | 刷新箭头 / 双向箭头 |
  | 失败 | 原文 | 重新翻译 + 查看译文 | 红 + 默认灰 | 同上 |

- 颜色配方沿用现有语义色：蓝 = accent-strong 字 + accent 45% 描边 + accent 10% 底；绿 = success-strong 字 + success 45% 描边 + success 12% 底；红 = danger 字 + danger 45% 描边 + danger 8% 底（同现有 `.tr-entry--error`）。
- 正文表现沿用现状：点「查看译文」后立即切到译文视图（顶部 2px 进度线 + 已译段渐显 + 未译段 shimmer，`TranslationViewport.vue`），完成后进度线走满；失败时译文视图保留已译段，底部错误条**只留失败原因**。
- 与现状的差异：
  - 删除 `TranslateButton.vue` 的入口钮（「翻译」/「翻译中… N%」/「重试」）与 `TranslationChrome.vue` 的徽标 `.tr-tag`；切换钮 `.swap-pill` 承担全部状态（新增 `--live` / `--done` / `--error` 修饰类；文案「返回译文」统一为「查看译文」）。
  - 正文错误条（`TranslationViewport.vue` `.tr-viewport__error`、`ThinkingBlock.vue` `.think-row__tr-error`）去掉自带的「重试」钮，避免与「重新翻译」重复。
  - 进行中不再有「中止」入口（现状的中止方式就是点「翻译中…」按钮）。见文首待确认第 3 条。
- 思考块：按钮仅在展开态、或已有翻译（非 stopped）时出现（沿用现状 `entryVisible || chromeVisible` 门控）。

### 5. 折叠思考 / 工具块比正文宽
- 根因（源码已核）：气泡 `max-width: 85%`，而 `.think-row` / `.tool-row` 是 `width: 100%`。
- 改法：`.bubble--user` / `.bubble--assistant` 的 `max-width` 由 85% 改 100%，与工具行同占整列。
- 状态点只改侧栏：会话总览页的状态点**本来就是 6px 圆点**、空闲不显示且有既有契约守卫（早先的明确决定），本批不动。此前注记写「总览页同构 22px 方块」有误，已更正。

## 二、侧栏（`AppSidebar.vue` 1:1）

品牌行含「CL」方标、新会话按钮（「+」+ 新会话 + `Ctrl N`）、搜索框（放大镜 + 输入 + 「/」角标）、页签「全部 / 项目」+ 批量删除钮、双行会话卡（**紧贴堆叠，无间距**）、底栏配置入口 + 折叠触发器。

## 三、会话状态标识：变体 A·状态点（用户选定）

原状：名称左侧 22×22px 状态方块。执行中=黄呼吸、重试中=红呼吸、已中断=红静态、已完成=绿静态、空闲=灰。

**定稿（变体 A）**：方块改为 **7px 圆点**，位置与五态语义不变；名称左缘距卡片左缘由 41px 变为 26px（多出 15px），各卡保持左对齐。

| 状态 | 表现 |
|---|---|
| 执行中 | warn 色呼吸点（1.2s，opacity 1↔0.55）+ 柔和光环（`box-shadow: 0 0 0 3px` 同色 18%） |
| 重试中 | danger 色呼吸点 + 光环 |
| 已中断 | danger 色实心点，无光环 |
| 已完成 | success 色实心点，无光环 |
| 空闲 | 槽位保留但不可见 |

- `role="img"` / `aria-label` / `title` 沿用现有四态文案，不依赖颜色单一通道；呼吸动效尊重 `prefers-reduced-motion`。
- 落选方案留档于 `sidebar-status-variant-compare.html`：B 左缘条（卡片左缘 3×18px 短条）、C 安静常态（已完成/空闲不显示，活跃/异常态出文字）。
- 背景事实：「已完成」是粘性终态（`session-display-status.ts`），列表里多数卡会带绿点——用户在知情后选择了保留五态。

## 四、附带发现：隐藏的操作钮组占用标题宽度（未改动，待用户决定）

`.session-card__ops` 用 `opacity: 0` 隐藏但仍占布局，每张卡吃掉标题 46px（2 钮）～70px（3 钮）。标题可用宽度实测：

| | 现状 | A | B | C |
|---|---|---|---|---|
| 只改状态标识 | 72 / 96px | 87 / 111 | 102 / 126 | 102 / 126 |
| 再把操作钮改为悬停浮层 | 150 / 150 | 165 / 165 | 180 / 180 | 180 / 180 |

（左值=活动卡带 3 个钮，右值=普通卡带 2 个钮。）

浮层做法：操作钮组绝对定位在卡片右上角，位置与现状一致（距卡片右缘 11px、上缘 9px），带同底色渐隐遮罩盖住标题尾部。对比页顶部开关可切换查看，默认关（=现状行为）。

## 五、用户已裁决事项（轨迹）

- 方向选变体三；要求效果图与实际实现 1:1，不接受简化示意。
- 时间行：用户与 AI 都在气泡内、上方带浅线。
- 复制钮贴气泡最右端（meta 行）；去掉与按钮重复的状态徽标。
- 翻译入口与切换合并为一个「查看译文 / 查看原文」按钮：未翻译灰、进行中蓝、完成绿、失败红「重新翻译」+「查看原文」；细节交由设计把控。
- 气泡最长延伸到与工具行同宽。
- 侧栏做成与实际程序一致；品牌「CL」方标**保留**（第四轮曾被误删，已恢复）。
- 会话状态方块改为**变体 A 状态点**（已选定）。
- 滚动条：离拖动栏太远，「应该在中间」——已按卡片右缘与拖动栏之间正中实现，是否即用户本意待确认。

## 六、实施影响面（出计划时逐项核对）

- 状态灯同时存在于 `AppSidebar.vue` 与 `pages/SessionsPage.vue`，但**只改侧栏**：总览页本来就是 6px 圆点、空闲不渲染且有既有契约守卫，本批不动（见 §一·5）。侧栏保留 `.session-card__status` 元素与 `--session-status-color` 变量，改动集中在 CSS（22px 方块 → 7px 圆点、光环只给呼吸态、空闲透明）。
- 引用了 `.session-card__status` / `--session-status-color` 的验证脚本：`scripts/tdd-sidebar-structure-verify.ts`、`tdd-session-status-notification-verify.ts`、`tdd-sidebar-card-pin-verify.ts`、`tdd-b-layout-sidebar-verify.ts`、`cdp-turn-sync-e2e.mjs`——需逐个核对断言。
- 滚动条位置只动 `.sidebar__sessions` 的 margin / padding；`SessionsPage.vue` 的滚动容器是整页 `.sessions-page`，没有侧栏右边线，不适用。
- 翻译按钮改动涉及三个挂载点（均引用 `TranslateButton` / `TranslationChrome` / `TranslationViewport`）：`MessageBubble.vue`（挂载点 A，落库消息）、`MessageList.vue`（挂载点 B，流式回复的 chrome 行，约 :487–505）、`ThinkingBlock.vue`（挂载点 C，思考块）——三处都要移除入口钮、让切换钮按状态加修饰类；`TranslationChrome.vue` 徽标删除并新增状态修饰类；`TranslationViewport.vue` 与 `ThinkingBlock.vue` 的错误条去掉重试钮；`TranslateButton.vue` 改完后无调用方；以及现有翻译相关 tdd 卷。

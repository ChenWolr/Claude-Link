# Claude Link

Claude Link 是一个基于 Electron 的 Claude Code 桌面客户端。它调用本机安装的 Claude Code CLI，通过 Claude Agent SDK 建立会话，把模型输出、工具调用、权限交互和任务状态展示在桌面界面中。

Claude Link 不直接实现一套聊天模型，也不把用户输入原样转发到某个 HTTP 接口。每条用户消息都会由 Claude Agent SDK 创建或恢复一次 Claude Code query，配置、工作目录、权限模式和会话状态都会进入这条原生链路。所有聊天 prompt 统一经流式输入（AsyncIterable）包装发送。

## 界面预览

**主界面**——会话视图、输入工具栏与右侧活动总览：

![主界面：会话视图与活动总览](assets/screenshot-config.png)

**配置页**——供应商库、行为、外观、Skill、IM 与关于：

![配置页：供应商与连接设置](assets/screenshot-main.png)

> 截图摄于较早版本（配置页尚未包含 IM/关于 tab），当前界面以实际应用为准。

## 主要功能

- **Claude Code 会话**：使用本机 Claude Code CLI，支持连续会话、会话恢复和中断（中断按钮长按 1 秒防误触，Esc 急停兜底）；新会话采用「暂态草稿」模式——点「新会话」不立即落库，首条消息发送时才物化为数据库记录，草稿跨视图保活。首条消息发送即触发自动命名：先以首行输入落 ≤20 字兜底标题（sk- 密钥自动掩码），随后由模型概括 16 字以内标题升级覆盖（答卷验收防思考过程泄漏；概括失败不强行凑名，保留槽位并在后续对话与回复结束时自动重试，每会话最多尝试 3 次；首条消息 ≤8 字直接落名，不喂 LLM；仅附件无文字时用文件名截前 15 字），手动改名永不被覆盖。
- **多供应商与模型库**：在设置页维护多个供应商及其模型（模型列表支持从端点查询或手动添加），每个模型可一键行内测试连接；会话工具栏单独选择当前供应商和实际模型；模型与思考强度选择器在生成中不禁用，改动「下一条消息起生效」，思考强度还展示「上回合实际生效」值（从引擎 JSONL 读取真值）。
- **配置投影**：配置同时通过进程环境变量和 SDK 内联 settings 注入 Claude Code，工作目录的 `.claude/settings.local.json` 按需投影（原子写入、内容不变跳过、不投影端点凭据）。
- **上下文占用**：顶栏圆环实时展示上下文已用占比——回合内 SDK 控制通道事件驱动采样（节流+变化门限），回合末以官方 `claude -p /context` 探针校准；容量分母优先取供应商库内按模型配置的窗口覆盖（模型条目 contextWindow），其次引擎上报窗口，缺省 200k。长按圆环 1 秒发送原生 `/compact` 压缩，压缩后弹出账单横幅（压缩前后 token 数）；刷新连续超时自动熔断退避。
- **流式输出**：展示正文、思考摘要（展开态内滚动跟随）、工具调用、工具结果、子 Agent 活动分栏、回合计时浮岛（四态阶段徽章）与回复耗时；用户消息气泡脚注展示发送时刻（当天 HH:mm、跨天自动带日期），回复脚注另含「结束于」时刻；回合结束时刻落库，重启后仍随浮岛展示。
- **统一交互弹窗**：权限确认、AskUserQuestion、文本/表单输入和本地确认共用同一交互队列，支持 7 种交互形态；启动时恢复未决弹窗。
- **自绘文件选择器**：工作空间选目录（会话工具栏/桥接设置两入口）、附件选择、导出保存位置全部使用自绘 FilePickerDialog 弹窗（不再调 Windows 原生对话框）——三模式选目录/选文件（可多选）/另存为（覆盖确认），支持新建文件夹、面包屑与地址栏输入（Ctrl+L）、快捷位置+驱动器左栏、行内重命名（F2）与移入回收站（Del），跨盘慢盘探测韧性（单盘卡顿只剔除该盘不锁死弹窗）；文件内容读取仍留在主进程，安全边界不变。
- **Slash Commands**：读取 Claude Code SDK 的命令快照并按会话隔离，菜单标注内置命令、用户 Skill、项目命令、插件命令来源，并按 Skill 管理的停用配置过滤；命令目录变更不再自动重探（自动同步已停用）；Skill 页单作用域手动「刷新」或会话开启时探测，暂态会话也能立即使用命令菜单。
- **Skill 管理**：设置页独立 tab 单栏管理全局与项目 Skill——顶部工具栏左为作用域下拉（全局 `~/.claude/skills` + 自动发现的项目工作区目录，目录自动来自最近工作区、会话工作目录与默认工作区），右为搜索框（按名称或描述过滤）；列表头展示作用域名与数量，附「全部 / 已启用 / 已禁用」三态筛选与唯一「刷新」钮（全局态重探引擎并刷新键名映射、新发现以「+N」徽标标注；项目态定向重扫当前项目目录）。列表为单列行：启用/停用开关、描述、frontmatter 名与目录名不一致时显示「键名=目录名」提示、同名跨作用域联动徽章。停用即刻生效于新会话：模型不再加载该 Skill、斜杠菜单不再展示、键入执行被引擎本地拦截；已建会话保持创建时的停用快照；Skill 删除或改名后残留的停用开关键会在设置页标出，经确认后一键清理失效键。
- **MCP Server 管理**：设置页独立 tab 管理 MCP 服务器——管理库增删改（经 SDK 注入，仅 Claude Link 会话可见），用户级/项目级磁盘配置三作用域查看、启停与行内测试连接（单台三作用域主进程取明文现探、按栏位批量探活，默认超时 30s 对齐 CLI 口径、条目 `timeoutMs` 可覆盖 1–120s）；支持 JSON 批量导入（粘贴即解析预览、逐条勾选、导入目标跟随当前栏位，与目标栏位现有条目同名一律预览标「将跳过」并跳过（三作用域同口径；仅陈旧快照漏标同名时用户级/项目级 upsert 才实际覆盖并透明计入覆盖数））与 JSON 导出（当前作用域全量 `{"mcpServers":{…}}` 进剪贴板，网页版改一次性票据下载；env/headers 明文全程不出主进程）；新增/编辑保存位置跟随入口栏位不可手改，项目级写入/探活/导出限已知项目目录集（随最近工作区 12 条上限）；启停仅对新会话生效（进行中会话保持创建时的启停快照，外部残留孤儿禁用键不压制引擎原生 MCP），服务器定义的增删改对所有会话的下一条消息即时生效。
- **附件**：图片作为图像内容发送（单张 ≤10 MiB、最长边 8000px，编码后单次请求约 ≤30 MiB；预览缩略图按 EXIF 方向转正），文档和普通文件（单个 ≤30 MiB、单次总预算 50 MiB、最多 10 个）保存到会话附件目录，由 Claude Code 的 Read 工具读取；暂态会话附件在物化时自动转正，草稿区超出上限时明确提示被忽略的文件。
- **任务队列**：开启队列开关后，回复生成中也能继续发送消息（自动入队）；回合结束后按分钟制间隔（1–60 分钟，默认 5）倒计时串行执行，到点时若回合仍在进行则自动顺延不丢失；支持任务暂停、拖拽排序、插队「立即执行」；回合失败或中断触发熔断（全部任务转暂停，开关关闭时不熔断）；应用重启后队列待命、不自动执行。
- **代码改动面板**：按需读取工作目录的 Git 状态和 diff，并排/内联双视图、词级 diff、语法高亮（超 1500 行自动关闭）、Ctrl+F 搜索与跳转、上下文行数（3/5/10/20）与全文切换、未跟踪目录逐文件列出、冲突文件显式标注、文件列表超 500 条截断汇总，以及「纸面工坊」视觉（纸卡舞台、SVG 缎带桥、行号中廊贴码）；空仓库（尚无任何提交）自动回退空树基线，非 git 仓库或 git 不可用时给出可读失败态；工具调用与消息详情的 diff 复用同一渲染器弹窗；diff 弹窗支持「打开方式…」直达系统对话框，网页端断线重连后自动补拉自愈。
- **回合文件改动**：每个回合结束后，在最终回复下方自动折叠展示「本回合动了 N 个文件、±多少行」的轮末改动卡（Write/Edit/MultiEdit/NotebookEdit 每次成功落盘即留快照，随会话删除级联清理）；展开逐文件列出 ± 行数、编辑次数与「首改 / git 基线 / 意图 diff / 二进制或快照缺失」徽标，点击单文件懒加载完整 diff 弹窗（并排/内联、上下文行数与全文、Ctrl+F 搜索）。会话内首次改动的文件若在 git 仓库中且有 HEAD 版本，以首次查看时点冻结的 git HEAD 内容为基线出正式 unified diff（上下文 3/5/10/20 与全文档位真实生效；此后中途 commit、重启应用、任何时候再看，历史首改 diff 恒不漂移；git 不可得时回退首改意图合成）；目录前缀超长时头部省略、保留尾部区分段，同名不同路径一眼可辨。快照缺失（二进制文件等）时按编辑意图合成兜底 diff 并明确标注，快照与意图均不可用则诚实降级；同文件 Windows 下大小写、斜杠方向与相对/绝对拼写变体归一为同一文件分组。
- **错误韧性**：API 重试显示权威进度状态卡（attempt/max_retries 原生序号，恢复/停止/耗尽三终态），重试中可一键立即停止、终态落库为可折叠记录（最后错误/HTTP 状态/实际经过/累计退避）；`reasoning_replay` 上游错误自动重试一次并给出行动建议（可关闭）；`model_not_found`、鉴权、计费、无效请求等确定性错误快败并落库精确诊断；卡顿看门狗按模型/工具双区静默分类，超限自动中断（合法无心跳的长工具豁免硬杀、仅提示）；渲染进程崩溃自动恢复（计数式 reload 限 2 次防循环）。
- **后台与通知**：支持最小化到托盘后台运行（托盘常驻/随开关联动；点窗口 X 仅隐藏到托盘，右键托盘「退出」才是真正退出；存在待确认弹窗时托盘 tooltip 追加「⏳ N 项待确认」）、离开会话后完成/网络中断系统通知（点击通知聚焦主窗并切换到对应会话）、会话五态状态灯（空闲/运行/重试/完成/中断）。
- **IM 桥接**：把飞书与微信私聊消息桥接到本机会话——在设置页「IM」tab 启用并配置后，授权用户在 IM 里发消息即等价于在桌面端对话，回复自动回传；支持 /new、/stop、/help 命令与连发消息自动合并，授权用户（每平台一位）的私聊对应一个自动创建的会话。
- **网页访问（局域网）**：设置页「网页访问」tab 一键开启后，局域网设备扫码或复制链接（访问令牌内嵌于链接）即可在浏览器中使用与桌面端同一套 Claude Link 界面——会话聊天、交互弹窗、任务队列、配置与 Skill/MCP 管理全量可用；32 位访问令牌鉴权、Host 白名单防 DNS rebinding、鉴权失败限速，重新生成令牌立即断开全部网页端；网页端导出经一次性下载票据由浏览器直接下载。
- **会话管理**：Quiet Console 侧栏——新会话（Ctrl+N）、`/` 聚焦标题搜索（250ms 防抖，仅匹配会话标题）、按置顶/今天/昨天/本周更早/更早日期分组、会话置顶（行内置顶钮，置顶组浮顶、项目分组内置顶优先）、每行时间列、项目分组开关、批量多选物理删除（含附件文件）、后台会话待确认角标；置顶组内按置顶时刻倒序且不打乱最近操作排序、运行中会话也可删除（删除前自动停队列与引擎进程）、暂态草稿不可置顶；`/sessions` 会话管理页路由保留但已无 UI 入口（仅手输地址可达）。
- **Claude 计划与子 Agent**：右侧任务面板五分区「计划 / 队列 / 子Agent / 后台 / 改动」。「Claude 计划」区只读展示 TodoWrite 与 TaskCreate/Update/List/Get 产出的计划快照（Todo 完成度划线、Task 可展开依赖；快照持久化于 `claude_plan_state` 表，TodoWrite 全量替换、Task 系列增量合并，单调 revision 防旧事件回退，会话删除级联清理，重启后恢复）；子 Agent（Agent/Task/Workflow/Skill 派生）按回合聚合到「子Agent」区，实时思考与正文从第一秒起可见，完成后冻结真实耗时，工具行「查看过程 →」一键定位对应组；后台任务（后台 Bash / Monitor / 后台子 Agent）以 task_* 事件驱动卡片——运行中实时计时、进度时间线、终态输出查看，卡片按会话桶隔离不串扰，跨回合保留至下一条消息发出。
- **会话导出**：把会话渲染为 JPEG 或 PNG 长图（先选格式；隐藏窗口 sandbox 隔离分段截图，PNG 走 worker 线程编码）。超长会话按安全边界自动分页成多张（上限 100 张，超预算单条指明条目序号快速失败）；单张另存为支持覆盖确认，多张目录批量排他不覆盖；看门狗 90 秒无进展重置、连续 5 分钟无进展才终止，健康长导出不限总时长，捕获/编码阶段可随时取消；网页端发起的导出免选保存位置，产物经一次性下载票据由浏览器逐文件落盘。
- **主题与显示设置**：11 套主题色板（10 套浅色 + 1 套深色「终端」，深色主题下滚动条/表单等原生控件自动呈深色样式）和三档字体缩放。
- **应用内更新**：设置页「关于」tab 一键检查 GitHub Releases 新版本，启动 5 秒后也自动静默检查一次；发现新版自动弹窗展示版本对比与下载进度，侧栏亮「可更新」徽标，下载完成后一键重启安装。

## 工作方式

一次聊天回合的链路如下：

```text
Vue renderer
  │ IPC
  ▼
Electron main process
  │
  ├─ 解析会话供应商、实际模型、权限和工作目录
  ├─ 构造 Claude Agent SDK Options（流式输入包装）
  ├─ 动态加载 SDK，调用 query()（resume 失败自动清 id 重试一次）
  ├─ 接收 SDKMessage 并转换为 Claude Link 事件
  ├─ 写入 SQLite，并通过 IPC 推送给 renderer
  └─ 处理权限、AskUserQuestion、elicitation 和用户对话
       │
       ▼
本机 Claude Code CLI
  │
  ├─ 读取进程环境变量 + SDK 内联 settings
  ├─ 读取工作目录下的 .claude/settings.local.json
  ├─ 调用 Anthropic 或兼容端点
  └─ 执行 Read、Write、Edit、Bash、Task 等 Claude Code 工具
```

生产聊天的唯一后端是 `src/main/modules/sdk-backend.ts`，`chat-backend.ts` 只负责重新导出它。主进程使用动态 `import()` 加载纯 ESM 的 Claude Agent SDK，并通过 `pathToClaudeCodeExecutable` 指向系统中实际解析到的 Claude Code 可执行文件。

中断分路径：用户长按/Esc 立即硬杀收口；看门狗、上游致命错误与队列触发的系统中断采用两段式——先 `query.interrupt()` 给出有界优雅窗（约 5 秒），超时才 `AbortController` 硬杀兜底；旧回合迟到的进程退出事件由「回合代际守卫」拦截，不会误伤新回合的状态。

流末没有收到 `result` 时，主进程会合成 `aborted` 终态，避免界面一直处于发送中。回合成功结束时，占坑释放（`deleteEntry` + `emitExit`）与 post-turn 上下文快照严格同序——UI 立即可发送下一条消息，上下文刷新在后台进行。

## 供应商与模型

设置页维护供应商档案，供应商档案包含名称、备注、Base URL、加密 API Key 和模型列表。API Key 在主进程内解密，renderer 只接收掩码，例如 `sk-…****xxxx`。

供应商库是可选项库，不表示全局默认供应商。真正的选用发生在会话工具栏中。会话当前模型的解析顺序为：

1. 会话级供应商和模型覆盖值。
2. 全局最近使用的供应商和模型。
3. 供应商库中的第一项及其第一项模型。

会话覆盖指向已删除的供应商或模型时，自动按上述顺序回退并给出一次性提示；供应商库为空时回落到旧版直配字段链。

当前会话只保留一个实际模型 ID，例如 `glm-4.6`。`sonnet`、`haiku`、`opus` 和 `fable` 只作为 Claude Code 内部兼容别名，不在用户界面中作为实际模型使用。每次 query 都会把以下环境变量统一映射到当前实际模型：

```text
ANTHROPIC_MODEL
ANTHROPIC_DEFAULT_SONNET_MODEL
ANTHROPIC_DEFAULT_HAIKU_MODEL
ANTHROPIC_DEFAULT_OPUS_MODEL
ANTHROPIC_DEFAULT_FABLE_MODEL
ANTHROPIC_SMALL_FAST_MODEL
CLAUDE_CODE_SUBAGENT_MODEL
```

Task 和 Agent 工具的调用参数还会进行第二层模型改写，普通子 Agent 使用当前会话实际模型，`fork` 类型保持 Claude Code 原生行为。

运行中切换模型/思考强度不需要等回合结束：选择器始终可用，改动对「下一条消息」生效（每次 spawn 现读会话配置，无 SDK setModel 通道）。

模型列表支持两种维护方式：「从端点查询」（自动兼容 Anthropic 与 OpenAI 两种响应风格，15 秒超时，结果按供应商缓存 1 小时）与手动输入（保存时格式清洗：同供应商内重复 ID 报错，含白名单外字符的条目静默剔除）。每个模型行内「测试」按钮发起真实连通性测试（90 秒内必出结果，支持多行并行）；档案未配置 API Key 时测试与会话均不拦截（key-less 放行：模型查询省略凭据头、注入链按空 key 处理），测试实现为按该供应商+模型真实 spawn 本机 Claude Code CLI（与会话同一套 env 注入）；密钥解密失败（换机/重装常见）时面板显示「密钥损坏，请重新输入」，测试快速失败。回合起点检测到实际连接与上一回合不同时（首回合也会落一条「初始化」提示），会话内落一条「连接漂移」系统消息留痕。

## 配置与权限

Claude Link 的配置由全局配置、供应商档案、会话配置和 Claude Code 原生 settings 共同组成。

- `advancedJson` 保存全局 Claude settings JSON（permissions/hooks/env 等），是高级设置的单一数据源；高级 JSON 编辑器已随多供应商化移除，当前无 UI 维护入口，由主进程投影、env 注入与模型解析消费（可手改存储文件生效）。
- 历史上的「表单字段 ↔ 高级 JSON」双向同步已随 settings.json 导入/自动检测链路删除；`parseClaudeSettings` 的 peek 语义（不静默删除未识别字段）作为纯函数与契约测试保留。
- API Key 使用 Electron `safeStorage` 加密保存，系统不支持时才降级为明文存储。
- 保存配置、供应商增删改、会话选模型、切换工作目录时，如果设置了工作目录，就按需原子写入该目录的 `.claude/settings.local.json`（基于投影快照做三方合并：Claude Link 所有权键以应用配置为准，文件中用户或 Claude Code 自行新增的其他键保留，已被外部删除的键保持删除）。该文件以高级设置 JSON 的全部顶层键为基底，叠加权限与思考档相关键（默认档非 medium 时）做合并；env 仅保留用户自写条目，端点凭据一律剔除——凭据只走进程环境变量和 SDK 内联 settings。
- 权限模式支持 `default`、`acceptEdits`、`plan` 和 `bypassPermissions`；会话可覆盖全局默认档，也可在运行中通过工具栏切档——回合进行中经 SDK 控制请求即时生效，无运行回合时对下一条消息生效；切档成功会清除本会话已记忆的「本会话总是允许」放行。
- 最大轮次（max turns）在行为面板配置（默认 200），直发、失败重发、任务队列与 IM 桥接四条执行链统一读取该值。
- 引擎后台请求六开关（auto-memory、后台任务、cron、反馈问卷、遥测、非必要流量）默认全开，以环境变量和 SDK settings 双通道注入；当前版本不在界面暴露。
- 需要工具执行的自动化测试应使用 `bypassPermissions`，否则 query 可能停在等待权限确认的状态。

## 统一交互系统

Claude Agent SDK 的 `canUseTool`、`onElicitation`、`onUserDialog`、`supportedDialogKinds` 四个 hook 支持会被主进程转换为统一的交互提示。提示进入 renderer 的 Pinia 交互队列后，由 `InteractionPrompt.vue` 展示，用户选择后再经 IPC 返回 SDK。

同一套队列覆盖 7 种交互形态：

- 工具权限确认（含「本会话总是允许」会话级放行，仅对主流程生效、子 Agent 不搭车）
- AskUserQuestion 单选和多选
- 文本、长文本和表单输入（含向导式分步表单）
- 本地确认弹窗

权限弹窗待决期间，卡顿看门狗自动暂停硬杀判定。回合被中断时，未答复的弹窗按取消来源回给 SDK：用户显式拒绝（选择「拒绝」选项、点取消按钮——权限弹窗上该按钮文案即「拒绝」——或按 Esc 的主动取消）按「用户拒绝」处理，系统取消（中断/超时/会话删除等）按中性「工具调用已取消」处理（不伪造用户意愿）；看门狗/上游致命错误/队列触发的系统取消会另落一条可见系统消息。每次提交或取消都会写入 `interaction_history`（本地确认弹窗无会话归属、不落库；主进程对中断、超时、渲染崩溃等场景兜底补写），切换会话时加载最近 8 条；应用启动时会恢复未决弹窗。渲染层每 30 秒与主进程对账自愈，主进程对 pending 弹窗设 10 分钟兜底超时；API 重试排期期间看门狗同样暂停（有界宽限后恢复管辖）。

## 附件与文件安全边界

附件的物理文件由主进程复制到用户数据目录下的会话附件目录，renderer 只持有附件 ID、文件名、MIME、大小和预览摘要，不接收绝对路径、存储键或哈希。

- 预算：单次最多 10 个附件；图片单张 10 MiB、最长边 8000px；文档/文件单个 30 MiB；单次传输总预算 50 MiB；图片编码后单次请求约 ≤30 MiB。读入内存前先按 stat 早退（超 32 MiB 不进 Buffer），粘贴与拖放字节链另有 32 MiB 上界。
- 仅 JPEG/PNG/GIF/WebP 四种直传为 image block（魔数核实，改扩展名伪装一律拒绝；PDF 另有 %PDF 魔数复核），SVG/BMP 等按文档/文件走 Read 通道；图片附件转换为 SDK image block 直接随消息发送。
- 文档和普通文件保存在会话附件目录，并通过 `additionalDirectories` 交给 Claude Code 的 Read 工具。
- 暂存文件采用 `.part` 写入后原子重命名，拒绝符号链接，并在 MIME、magic byte、尺寸和附件预算上校验。
- 带 EXIF 方向标记的 JPEG 在缩略图预览中按方向转正（发给模型的图片保持原字节）；文件名做 Windows 安全净化（非法字符替换、Windows 保留设备名加前缀、纯点串兜底、basename 超 100 字符裁剪并加短哈希后缀、超长扩展名截断插哈希）。
- 暂态（未落库）会话的附件物理文件照常写入会话附件目录，记录先存内存登记，会话物化时自动转正；发送失败「重新编辑」时附件可克隆复用。
- 暂存前按「已有草稿 + 本次新增」做余量组合预检，超限项不落盘、以明确提示返回——文件选择、粘贴、拖放、重新编辑克隆四条入口同一口径。应用启动时先按消息/任务引用修正草稿状态（reconcile），再清扫数据库无记录的孤儿文件与超 1 小时的遗留 `.part` 临时文件。
- 导出窗口使用最小附件快照，不暴露附件 ID、路径、storage key 和哈希，也不调用完整的 `window.claudeLink` API。

## Slash Commands

Claude Link 使用 Claude Agent SDK 的命令发现结果，不维护一份独立的静态命令列表。主进程按 `sessionId` 保存命令快照，命令发生变化时向 renderer 推送全量替换。

命令来源会根据 SDK 初始化信息和项目文件证据分类为：Claude Code 内置命令、用户 Skill、项目命令、插件命令、内部命令、已移除命令和来源未知。来源未知不进菜单，以计数行保留为可见差异状态。

命令快照之外还有一条热刷新链：应用启动时探测一次「全局兜底快照」，文件监视器盯住用户级 `~/.claude/{commands,skills}` 与项目级 `<工作目录>/.claude/{commands,skills}` 四个目录，磁盘变更经指纹比对和节流后重新探测并广播（自动重探已停用，仅会话开启时探测与设置页手动刷新）；广播为主窗口级一次性全局快照，活跃会话即时消费（暂态无条件采纳；已物化会话仅在命令集为空时回填，已有非空 per-session 精确集不被覆盖），非活跃会话切回时经 load 拉取。暂态会话与未探测完成的会话直接消费兜底快照，保证斜杠菜单随时可用。项目 `.claude/commands` 子目录命令按「目录:文件名」命名空间识别；同名命令按插件/内置 > 用户 Skill > 项目的优先级确定来源。用户 Skill 来源的命令会按 Skill 管理停用配置过滤（暂态会话按当前配置，已建会话按创建时钉住值）。per-session 快照另带用户级与项目级「出生指纹」；磁盘变更后重开会话命令菜单时若指纹已变，菜单显示「可能不是最新」并自动触发一次免费重探（探测完成后全量覆盖）。本地 Claude Code 缺失或命令探测失败时，菜单显示明确失败文案（如「未检测到本地 Claude Code」）而非永久「正在读取」，斜杠菜单每次打开经约 1.5 秒去抖重拉命令快照。

## 上下文占用与压缩

顶栏上下文圆环的数据来自两条链路：

- **回合内采样**：经 SDK 控制通道 `getContextUsage`（上游 count_tokens）轮询，assistant/tool_result 事件驱动、8 秒节流加变化门限，单飞防并发。
- **回合末探针**：每回合结束后 spawn 官方 `claude -p /context --resume <sid>`（45 秒预算、空 settings 来源防劫持、全终态兜底、可打断单飞），以原生结果为准刷新圆环；`/clear` 回合不调度，中断回合按取消来源兜底调度。
- **手动 /context 对账**：在会话中手动执行 `/context` 时，SDK 返回的原生报告会被解析并与同代 runtime 快照对账——一致则标记 fresh，冲突则显式降级为「上次采样」而不伪装实时。

显示口径为「已用 / 完整窗口容量」占比；容量分母优先取供应商库内按模型配置的窗口覆盖（模型条目 contextWindow），其次引擎上报的实际窗口，缺省 200k。无数据显「待刷新」，数据过期显「上次采样」并降透明度。回合 turn usage 永不驱动圆环（只作估计参考）。重启后打开旧会话，圆环以数据库持久化的上次占用值预填（标注「上次会话记录值，等待刷新」），并自动追加一次免费探针升级为精确值。上下文刷新连续 3 次超时会熔断 10 分钟，期间不再发起昂贵的精确计数（官方探针不受影响），期满自动恢复；切换模型或删除会话立即重置。

长按圆环 1 秒（红色进度环画满）即发送原生 `/compact` 压缩上下文；压缩完成后弹 3 秒账单横幅（如「已压缩上下文：91.0k → 1.6k（清出 89.4k）」，账单数字缺失时按手动/自动压缩分流兜底文案），圆环随 post-compaction 快照与探针结果回落。

## 任务队列

任务队列是「生成中排队 + 定时串行执行」的调度器（v3 语义）：

- 设置页开启「队列任务」并配置间隔（1–60 分钟，默认 5 分钟）。
- 开关打开后，回复生成中也能继续发送消息：消息与附件自动入队，聊天流中带「来自队列」标记。
- 当前回合结束后按间隔倒计时，到点自动执行下一个任务；任务卡与面板实时显示 ETA。
- 倒计时或生成中用户直发消息（插话）会立即顶掉当前倒计时并进入该回合；回合结束后按间隔重新全量倒计时。
- 任务级操作：暂停/恢复、拖拽排序、插队「立即执行」（暂停任务执行前自动解禁）；恢复单个或全部任务：若倒计时已在走则不打断不重置，待命态恢复则立即开始全量倒计时。
- 回合失败、中断或执行异常（含附件构造与 spawn 失败）触发熔断：全部待执行任务转暂停，面板出现待命栏与「全部恢复」；将被自动重试的瞬时失败（reasoning_replay）同样先熔断，自动重试成功且期间无人工队列操作时整批自动恢复并落一条系统提示。
- 到点时若直发仍在准备/发送窗口中，按 1 秒间隔自动顺延重试（不设上限）；若用户回合已实际执行（活动回合占坑），则收口待命、待该回合结束后重新按间隔倒计时——任务均不丢失也不并发抢占。
- 队列开关关闭时，回合失败不再触发熔断，已有任务保持原状态。
- 已执行历史为内存态（本次运行最多 50 条），应用重启后清零且队列待命，不自动执行任何任务。

## IM 桥接（飞书 / 微信）

设置页「IM」tab 可把飞书与微信的**私聊**消息桥接到 Claude Link 会话：

- **飞书**：在飞书开放平台创建自建应用，填入 App ID 与 App Secret（凭据只存本机并经系统加密，界面不回显明文），支持一键「测试连接」；走官方 SDK 长连接，断线自动重连。默认国内版（open.feishu.cn），可在设置页切换国际版 Lark（open.larksuite.com）；授权用户失配时可在面板两段式确认清除授权用户，下一个私聊用户重新捕获。
- **微信**：设置页生成二维码，手机扫码确认即完成登录，无需任何开发者凭据；登录态失效后重新扫码即可。微信平台限制：机器人只能回复你最近 24 小时内发过消息的会话；图片/文件/视频消息暂不支持（收到占位提示），语音自动转为文字。
- **授权用户**：只有「授权用户」发来的消息会触发对话，首个与你私聊的用户自动成为授权用户；微信退出登录会一并清除授权用户，重新扫码后由下一个私聊用户重新成为。
- **会话关系**：授权用户（每平台一位）的私聊对应一个自动创建的会话（如「[飞书] 昵称」），正常出现在会话列表中，可查看、搜索与删除；删除后对方下一条消息会自动重建新会话。IM 端可用 `/new` 换绑新会话、`/stop` 中断当前回复、`/help` 查看命令。桥接会话在桌面端为只读（仅可查看），对话须回到 IM 端进行。
- 连发的多条消息会短暂合并后一起发送给模型；回复过长时微信按 4000 字分段回传，飞书以富文本单条发送。IM tab「全局」面板可设桥接会话工作目录与「处理中提示」开关（开启后每批消息开始处理时先回一条「（正在处理…）」占位）。

## 网页访问（局域网）

设置页「网页访问」tab 开启「启用网页访问」后，Claude Link 在本机 0.0.0.0 上提供一个 HTTP + WebSocket 服务（默认端口 8790，可改 1024–65535，改动后自动重启监听），局域网设备即可在浏览器中使用网页版 Claude Link：

- **连接方式**：开启后自动生成 32 位访问令牌，状态卡列出局域网 IPv4 地址 URL（`http://<IP>:<端口>/#token=<令牌>`）并附二维码，扫码或复制链接直达；令牌也可在网页端登录浮层手动输入，验证通过后记住登录（刷新免重输）。链接中的令牌走 URL hash 片段，不进入任何 HTTP 请求行。
- **完整能力**：网页版与桌面端跑同一份界面代码，主进程能力全量复用——聊天与流式输出、权限确认等交互弹窗应答、任务队列、附件、代码改动面板、配置与 Skill/MCP 管理均可用；系统托盘、原生通知、文件选择与打开等原生动作作用于桌面主机（远控语义）。
- **网页端差异**：`http://<局域网IP>` 为非安全上下文，剪贴板等浏览器受限 API 自动降级（复制走 execCommand 回退）；会话长图导出与 MCP 配置 JSON 导出免选保存位置，产物经一次性下载链接（10 分钟有效、单次使用）由浏览器直接下载，不走桌面另存为。
- **断线自愈**：断线按 1/2/4/8/15s 退避自动重连（网络恢复或切回前台立即重试），重连后自动对齐会话列表、运行中回合与待决交互弹窗；令牌失效（close 4001）才清本地凭据回登录浮层。
- **安全边界**：令牌是唯一登录凭据（常量时间比对），疑似泄漏可在设置页一键重新生成（所有网页端立即断开）；Host 白名单只放行 localhost、IP 字面量与自定义 allowedHosts（防 DNS rebinding，最多 8 条，可填隧道/反向代理域名走 https）；同 IP 10 分钟内 5 次鉴权失败拒绝连接；静态资源仅白名单扩展名、拒绝路径穿越；WS 升级另校验 Origin 同源（或 allowedHosts 条目的 http/https 形态），非浏览器客户端凭令牌仍可接入。明文 HTTP 仅限可信局域网使用。
- **产物滞后提示**：若网页端加载的渲染产物与主进程构建版本不一致（如开发模式改码后未重新 build），页面顶部会出现可关闭的诊断横条。

## 应用内更新

设置页最后一个 tab「关于」提供应用内更新：

- 「检查更新」按钮常可点（仅安装过程中禁用）；应用启动 5 秒后也会自动静默检查一次，失败不打扰。若发现的新版本 Release 资产不完整（latest.yml 缺失），会明确报错提示而非静默当作已是最新；GitHub 暂无任何发布版本或最新 Release 误标 pre-release 时也会给出对应说明。
- 更新源为 GitHub Releases，经 `latest.yml` 比较版本号；发现新版自动弹出更新弹窗（版本对比、更新说明、下载进度），侧栏品牌行亮「可更新」徽标，点击直达关于 tab。
- 磁盘剩余空间不足 500 MB 时拦截下载并提示；下载完成后点「立即重启更新」退出应用并由安装器覆盖安装（Windows 下走 NSIS 安装向导，可改安装目录，装完不保证自动重启应用）；选择「稍后提醒」则本次运行内同版本不再自动弹窗，重启应用后下次启动检查会重新弹一次。
- 开发模式（`npm run dev`）下更新功能不可用。

## 数据与进程结构

```text
src/
├── main/                          # Electron 主进程
│   ├── index.ts                   # 应用入口、窗口、托盘和数据库初始化
│   ├── ipc-handlers.ts            # IPC handler 注册（104 个 regInvokeHandler，另 export-image-manager 2 个经注册表 + 7 个裸 handle，全进程共 113 个 invoke + 1 个单向 on）
│   ├── ipc-registry.ts            # invoke 注册表（ipcMain.handle 等价包装 + 网页端 invokeFromWeb 复用）
│   ├── modules/
│   │   ├── sdk-backend.ts         # Claude Agent SDK 聊天后端（约 5000 行）
│   │   ├── cli-shared.ts          # 环境注入、事件持久化等共享逻辑
│   │   ├── sdk-interactions.ts    # SDK 交互适配
│   │   ├── sdk-permissions.ts     # 权限 settings 与会话级放行
│   │   ├── sdk-command-registry.ts# Slash Commands 快照与来源分类
│   │   ├── sdk-command-options.ts # query/probe Options 统一组装
│   │   ├── sdk-command-origin.ts  # 命令来源磁盘证据扫描
│   │   ├── command-source-watcher.ts # 命令目录监视热刷新
│   │   ├── project-skills.ts / sdk-skill-overrides.ts # Skill 枚举与停用注入
│   │   ├── config-manager.ts      # 配置、供应商库与 safeStorage
│   │   ├── claude-settings-projection.ts / settings-projection-merge.ts / settings-writer.ts
│   │   ├── connection-tester.ts   # 模型行内连接测试
│   │   ├── model-resolver.ts      # 端点模型列表查询
│   │   ├── attachment-*.ts        # 附件策略、存储、服务和消息构造
│   │   ├── task-queue-engine.ts   # 队列调度引擎（熔断/倒计时/插队）
│   │   ├── changes-panel.ts       # Git 改动面板
│   │   ├── topic-analyzer.ts      # 会话自动命名主题分析
│   │   ├── chat-send-locks.ts     # 会话发送互斥锁
│   │   ├── reasoning-replay-auto-retry.ts # 上游错误自动重试
│   │   ├── bridge/                # IM 桥接（飞书/微信适配、扫码登录、绑定）
│   │   ├── app-updater.ts         # 应用内更新（electron-updater）
│   │   ├── mcp/                   # MCP Server 管理（配置纯函数/扫描/探活/会话注入/磁盘写入）
│   │   ├── cli-detector.ts / window-state.ts / session-completion-notifier.ts / workspace-history.ts
│   │   ├── push-bus.ts            # 主→渲染推送总线（桌面单播 + 网页广播双投递）
│   │   ├── turn-diff.ts / turn-diff-checkpoint.ts / turn-projection.ts # 回合文件 diff、快照检查点与回合投影
│   │   ├── web-access/            # 局域网网页访问（HTTP 静态 + WS RPC + 令牌鉴权）
│   │   ├── fs-picker.ts / interaction-prompts.ts / link-guard.ts / chat-backend.ts # 选择器元数据、交互弹窗队列、导航拦截、后端 re-export
│   │   └── export-image-*.ts      # 长图导出与 PNG worker
│   └── database/                  # SQLite 连接、迁移（V17）和 repositories
├── preload/                       # contextBridge，主窗口 134 方法 + 导出窗口 9 方法
├── renderer/                      # Vue 页面、组件、Pinia stores
│   ├── pages/                     # ChatPage、ConfigPage（8 tab）、SessionsPage
│   ├── components/                # 聊天、配置、供应商、任务、改动面板与 layout（含 UpdateDialog）
│   ├── composables/               # use-chat、use-stream、use-hold-action 等
│   ├── stores/                    # Pinia stores（session、config、task、interaction、turn-diff 等）
│   ├── web/                       # 网页访问渲染端桥（web-bridge.ts，浏览器端替换 window.claudeLink）
│   ├── router/ / utils/           # 路由与渲染层工具
│   └── export/                    # 隐藏导出窗口的独立入口
└── shared/                        # 主进程与 renderer 共用的类型和纯逻辑
    ├── types/                     # config、session、message、bridge、update、turn-file-diff、IPC 等类型
    ├── bridge/                    # 渠道会话键与出站消息整形
    ├── session-model.ts           # 会话实际模型解析与 env 映射
    ├── context-usage.ts           # 上下文 canonical 契约、对账与账单
    ├── effort-truth.ts / thinking-resolver.ts # 思考强度真值与档位投影
    ├── permission-resolver.ts     # 全局默认/会话覆盖权限解析
    ├── queue-eta.ts / queue-config.ts # 队列 ETA 与分钟制配置
    ├── command-routing.ts / command-filter.ts # 命令识别匹配与 Skill 停用过滤
    ├── max-turns.ts / model-context-windows.ts # 轮次上限与上下文窗口纯函数
    ├── post-turn-probe.ts / web-access-protocol.ts # 回合末 /context 探针参数与网页访问协议契约
    ├── upstream-errors.ts / api-retry-state.ts # 上游错误分类与 API 重试边沿状态机
    ├── session-display-status.ts / auto-session-name.ts # 会话五态展示解析与自动命名判据
    └── stall-watchdog.ts          # 卡顿分类纯函数
```

应用使用 Electron 的主进程、preload 和 renderer 三进程模型。主进程持有 SQLite、供应商密钥、附件绝对路径和 SDK query 句柄，renderer 只通过 preload 暴露的结构化 API 访问能力。

数据库文件位于 Electron `userData` 目录的 `claude-link.db`（schema V17），附件位于同级 `attachments/` 目录。核心数据包括会话（含供应商/模型/权限/思考强度/Skill 停用覆盖与上下文缓存列）、消息、任务、附件、Claude 计划快照、回合文件改动快照与首改 git 基线、交互历史和 IM 桥接绑定（bridge_bindings）。

## 技术栈

| 层 | 技术 |
|---|---|
| 桌面容器 | Electron 35 |
| 前端 | Vue 3.5、TypeScript 5.8、Pinia 3 |
| 构建 | electron-vite 3、electron-builder 26 |
| 数据库 | better-sqlite3 |
| 配置存储 | electron-store、Electron safeStorage |
| Claude Code 接入 | `@anthropic-ai/claude-agent-sdk` |
| IM 桥接 | @larksuiteoapi/node-sdk（飞书官方 SDK）、qrcode（微信扫码登录） |
| 应用内更新 | electron-updater（GitHub Releases）、sanitize-html（更新说明净化） |
| 网页访问 | ws（局域网 WebSocket 服务，web-access-server） |
| Markdown | markdown-it、KaTeX、Mermaid、highlight.js、task-lists、diff2html（仅 markdown diff 代码块） |
| Diff 渲染 | 自研渲染器（词级 diff、hljs 高亮、SVG 缎带桥） |
| 任务队列拖拽 | vue-draggable-plus |
| 长图导出 | Electron hidden window、worker_threads、PNG 编码 worker（pngjs） |

## 开发

### 前置条件

- Node.js 20 或更高版本
- 已安装 Claude Code CLI：

```bash
npm install -g @anthropic-ai/claude-code
```

### 安装与运行

```bash
npm install
npm run dev
```

主进程和 preload 的修改需要重启 Electron 应用，renderer 修改可以由开发模式热重载。

改动渲染层后如需网页端验证 → 重启 `npm run dev` 刷新 `out/renderer` 产物（dev 热重载不覆盖静态产物），禁止拿旧产物断言双端差异。

### 常用命令

```bash
npm run dev
npm run typecheck
npm run typecheck:scripts
npm run selftest
npm run selftest:native
npm run build
npm run rebuild
npm run package:win
```

命令块中的每一行都可以直接复制到 Windows `cmd.exe`、PowerShell 或 Bash 执行。不要把后面的说明文字写在同一行，Windows shell 会把它们传给 npm 或 electron-builder 作为参数。

- `npm run dev`：启动开发模式
- `npm run typecheck`：检查 node 与 web 两个 TypeScript project
- `npm run typecheck:scripts`：检查 scripts/ 目录的独立 TS project
- `npm run selftest`：运行静态自测（全部静态契约脚本）；默认仅静态链，设 `CLAUDE_LINK_RUN_NATIVE_E2E=1` 时追加 native E2E 门禁链
- `npm run selftest:native`：运行静态自测加原生 Claude Code 链路
- `npm run build`：构建 Electron 应用（`package:win` 已内含此步，单独执行用于本地验证）
- `npm run rebuild`：重编译 better-sqlite3 原生模块
- `npm run package:win`：构建并打包 Windows NSIS 安装包（内含 `npm run build`，防止陈旧产物上包；构建失败会短路不打包）

`selftest` 使用 `tsx` 执行，不启动 Electron。静态链由 `scripts/run-selftest-static.ts` 逐行执行 `scripts/selftest-static-list.txt` 中的全部契约脚本（数量以 scripts/selftest-static-list.txt 为准，当前 260），覆盖 settings 映射、供应商库、会话模型选择器、连接完整性、上下文用量（含熔断）、队列语义 v3、引擎后台开关、思考强度真值、命令矩阵与原生命令、IM 桥接、Skill 管理、应用内更新、回归场景、卡顿看门狗、权限默认档、图片导出、PNG 编码、diff 渲染器族、思考内滚、布局契约、文件选择器（驱动器枚举韧性 + 路径工具 + 文件操作：重命名/回收站删除/资源管理器定位）、弹窗壳几何等。另有 CDP 门禁：`test:cdp`、`test:cdp:commands-e2e`、`test:cdp:real-window`、`test:cdp:context-e2e`、`test:cdp:readonly-e2e`、`test:cdp:layout`、`test:cdp:web-access`；以及应用内更新全链 E2E 裸脚本 `node scripts/cdp-update-e2e.mjs`（需先 `npm run package:win`，配合 `scripts/serve-update-feed.mjs` 本地伪装更新源）。

如果启动时出现 `NODE_MODULE_VERSION` 或 `better-sqlite3` ABI 错误，先执行：

```bash
npm run rebuild
```

所有缓存、依赖下载和构建临时文件统一放在专用缓存目录，不要把临时产物写入系统盘用户目录或源码目录。

### 发版 runbook

1. bump `package.json` version → commit → `git tag v<version>`（在发版分支打 tag 并推送）。
2. 关闭 dev 实例后运行 `npm run release:gate`：内含 `package:win` 链构建 + 六项静态断言（干净树 / tag 指向 HEAD / asar 构建指纹无 -dirty / 归一链入包 / latest.yml 与安装包 sha512·size 一致 / 产物存在）+ 更新全链 E2E，全绿才继续。
3. GitHub 建 Release：选刚推的 tag，贴 release body（尽量用 markdown），上传 `dist-electron/claude-link-<version>-setup.exe` 与 `dist-electron/latest.yml`（blockmap 不必传）。
4. `npm run release:gate:post` 全绿才算发版完成：远端 latest 指向 / 资产 sha512 一致性 / releases.atom 首 entry 校验，并用上一版 tag 的源码回放真实 atom 内容，当场预览「旧版用户将看到的更新说明」。

直连 GitHub 不可达时，可设 CLAUDE_LINK_PROXY/HTTPS_PROXY 环境变量或用 --proxy 指定代理。

## 测试约定

- 纯逻辑优先通过 `src/shared` 的行为测试覆盖。
- 跨进程接线通过读取源码的结构契约测试固定通道、注册和生命周期不变量。
- 新增功能需要在 `scripts/` 增加对应的 selftest，并向 `scripts/selftest-static-list.txt` 尾部追加一行。
- 真实 Electron、CDP 和 Claude Code 测试需要使用自动权限模式，涉及 `/init` 等写文件命令时尤其如此。
- GUI 的像素级布局、hover 和弹窗视觉仍需在真实 Electron 窗口中确认。

## 安全边界

Claude Link 会执行 Claude Code 产生的本地工具调用，因此工作目录和权限模式决定了实际副作用范围。应用不会把密钥发送给 renderer，也不会通过 IPC 暴露附件绝对路径。

涉及文件写入、shell 命令、外部链接、Git 操作和导出窗口的路径都在主进程校验。导航和 `window.open` 由 link guard 处理，外部链接交给系统浏览器，应用窗口不会加载任意外部页面。

使用 `bypassPermissions` 前，应确认工作目录、供应商配置和 Claude Code 工具权限符合预期。生产环境建议从 `default` 或 `acceptEdits` 开始，在确有需要时再切换到自动权限模式。

## 参考项目

Claude Link 的部分功能实现参考了以下开源项目：

- [openhanako](https://github.com/liliMozi/openhanako)：带记忆、人格与自主性的个人 AI Agent。
- [contrast](https://github.com/stewartlord/contrast)：Electron 编写的 Diff 工具，为代码改动面板与 Diff 渲染提供参考。
- [desktop-cc-gui](https://github.com/zhukunpenglinyutong/desktop-cc-gui)：基于 Tauri 的多引擎 AI 编程桌面客户端（Claude Code、Codex、Gemini、OpenCode 等），为桌面客户端形态与多供应商接入提供参考。

## 通知

窗口失焦时，任务完成/网络中断会发送 Windows 系统通知并闪烁任务栏（开关见设置页「离开会话后通知」）；点击通知会聚焦主窗并切换到对应会话。若通知中心有记录但右下角横幅不弹，属于 Windows 系统层压制，请依次自查：

1. **每应用横幅开关**：Windows 设置 → 系统 → 通知 → Claude Link → 开启「显示通知横幅」。
2. **专注助手**：开启勿扰/仅优先时横幅会被静默（通知中心仍有记录），需调整专注助手设置。
3. **开发模式（`npm run dev`）**：应用已在主进程统一设置 `com.clauedelink.app`（AUMID），但 dev 下 `electron.exe` 没有承载该 AUMID 的开始菜单快捷方式，横幅可能不弹或异常，横幅问题请以打包版验证为准。

## License

MIT

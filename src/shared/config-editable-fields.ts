// config-editable-fields.ts — 设置页可编辑（持久化）字段单源（round-004 G1，R3-P2-01）。
// 原数组字面在 ConfigPage.vue 内部（PERSISTED_FIELDS），装载期编辑保护（config-store.loadConfig
// 合并）需要渲染层与页面共用同一字段清单——故上移 shared（tsconfig.node/web 双 include 面，
// 零 Electron 依赖、零新增 IPC 通道）。
//
// 语义：loadConfig 慢回包不得覆写「在飞期间被编辑」的字段；对清单内每个字段 k，
// 若 current[k]（发起请求后的内存值）相对 before[k]（发起请求前留底）发生变化，
// 则视为装载期编辑——回包合并时取 current[k] 并记入 preservedFields；其余字段与所有
// 非清单字段一律取回包 loaded（主进程权威值，含清洗派生态）。

/** 设置页用户可编辑且参与 700ms 防抖自动保存的字段清单（原样自 ConfigPage.vue PERSISTED_FIELDS 上移）。 */
export const CONFIG_PERSISTED_FIELDS = [
  'provider', 'providerName', 'providerNote', 'apiKey', 'apiBaseUrl',
  'defaultModel', 'advancedJson', 'permissionMode', 'maxTurns', 'queueEnabled', 'taskDelayMinutes', 'themePaletteId', 'fontScale', 'defaultThinkingLevel', 'disableAutoMemory', 'disableBackgroundTasks', 'disableCron', 'disableFeedbackSurvey', 'disableTelemetry', 'disableNonessentialTraffic',
  'notifyOnLeave', 'minimizeToTray', 'autoRetryReasoningReplay', 'skillOverrides', 'skillAutoSync',
  // 子 Agent 默认后台运行（A3）：开关直写 store.config.subagentAlwaysBackground，同一快照
  // 比对链 700ms 防抖自动保存落盘（D1 默认开）。
  'subagentAlwaysBackground',
  // 网页访问（局域网）P5：开关/端口/allowedHosts 写 store.config.webAccess（纯 JSON 形状，
  // 结构化克隆兼容），经同一快照比对走既有 700ms 防抖自动保存链；主进程 CONFIG_SAVE 落地前
  // syncWebAccessServer 即时启停（P3 接线），保存完成信号驱动本页状态卡刷新（ConfigPage watch）。
  'webAccess',
  // 翻译引擎组（2026-11-20 第三轮 R6 p5b）：引擎列表（启停/端点/order）经同一 700ms
  // 防抖链落盘。
  'translation',
] as const;

/** 字段名。 */
type EditableField = (typeof CONFIG_PERSISTED_FIELDS)[number];

/**
 * 装载回包合并（纯函数）：对清单内每个字段 k，
 * `JSON.stringify(current[k]) !== JSON.stringify(before[k])`（装载在飞期间被改动）→
 * 取 `current[k]` 并把 k 记入 preservedFields；其余字段与所有非清单字段一律取 loaded。
 * before/loaded 须为普通对象（IPC/JSON 往返形态）；current 可为 reactive proxy（比较走
 * 序列化字符串，读写均安全）。
 */
export function mergePreservedEdits(
  before: Partial<Record<EditableField, unknown>> | null | undefined,
  current: Partial<Record<EditableField, unknown>>,
  loaded: Partial<Record<EditableField, unknown>>,
): { config: Partial<Record<EditableField, unknown>>; preservedFields: EditableField[] } {
  const config = { ...loaded } as Partial<Record<EditableField, unknown>>;
  const preservedFields: EditableField[] = [];
  for (const k of CONFIG_PERSISTED_FIELDS) {
    const changed = JSON.stringify(current[k]) !== JSON.stringify(before?.[k]);
    if (changed) {
      config[k] = current[k];
      preservedFields.push(k);
    }
  }
  return { config, preservedFields };
}

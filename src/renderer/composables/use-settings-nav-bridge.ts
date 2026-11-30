// use-settings-nav-bridge.ts — 设置页 ZCode 左侧分组导航的跨组件桥接层（P4，ui-v2 round-001）。
//
// 单一真相源三件：
//   1. SETTINGS_TAB_IDS / SettingsTabId / resolveSettingsTab —— 设置子页白名单与解析纯函数
//      （AppSidebar 高亮与 ConfigPage 深链 ?tab= 同源消费；非法/缺失一律回落 'connection'）。
//   2. cliDiagModalOpen —— CLI 诊断弹窗开关：侧栏底部 CLI 状态胶囊（写）⇄ ConfigPage Teleport
//      弹窗（读），跨组件传参不落路由。
//   3. mcpStalePending / settingsNavMeta —— 设置导航实时元数据：ConfigPage（数据在手的唯一写方）
//      写入，侧栏导航纯展示读（Skill/MCP 计数、IM/网页访问状态绿点、MCP 待扫提示点）。
//
// 模块级单例形态：AppSidebar 常驻挂载而 ConfigPage 随路由装卸，状态挂模块级（非 pinia）——
// 生命周期与路由解耦，重复挂载/卸载不丢态、不串会话（全部为导航展示态，无敏感数据）。
import { ref, reactive } from 'vue';

/** 设置子页白名单（8 项有序；与 ConfigPage 面板 v-show 及侧栏导航项一一对应）。 */
export const SETTINGS_TAB_IDS = ['connection', 'behavior', 'appearance', 'skill', 'mcp', 'im', 'web', 'about'] as const;

export type SettingsTabId = (typeof SETTINGS_TAB_IDS)[number];

/** 白名单解析：合法 id 原样返回；非法/缺失（含非 string 的对象/数组/数字）统一回落 'connection'。 */
export function resolveSettingsTab(raw: unknown): SettingsTabId {
  if (typeof raw === 'string' && (SETTINGS_TAB_IDS as readonly string[]).includes(raw)) {
    return raw as SettingsTabId;
  }
  return 'connection';
}

/** CLI 诊断弹窗开关（侧栏底部胶囊 → ConfigPage Teleport 弹窗）。 */
export const cliDiagModalOpen = ref(false);

/** MCP 快照失效待扫提示（ConfigPage 订阅回写；侧栏 MCP 项提示点消费）。 */
export const mcpStalePending = ref(false);

/** 设置导航实时元数据（ConfigPage 写 / 侧栏读；null = 尚未就绪，徽标隐藏）。 */
export const settingsNavMeta = reactive({
  skillCount: null as number | null,
  mcpCount: null as number | null,
  imActive: false,
  webAccessRunning: false,
});

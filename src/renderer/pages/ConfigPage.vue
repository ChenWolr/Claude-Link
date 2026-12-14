<script setup lang="ts">
// ConfigPage.vue — 设置页。
// 结构：ZCode 内嵌圆角舞台 settings-frame（顶栏随路由隐藏，左侧分组设置导航在 AppSidebar，桥接层
// use-settings-nav-bridge 单源）内单栏内容列；工作区 flex:1 填满剩余高度，连接页=供应商列表+详情复合面板，行为/外观共用同一 solo 卡片；
// 关于 tab 为扉页式重设计（2026-09-29 A 案：about-hero 扉页+8 态更新舞台，不走 .section/.field 表单形态）。
// 行为/外观页内部排版严格保留原字段顺序/文案/控件（r9：仅装入统一面板，禁止重排）。
// 所有滚动发生在面板内部；尺寸除个别固定装饰件（tab/列表项 2px 指示边框）外全部 rem（随 fontScale 等比缩放）。
import { computed, onMounted, onUnmounted, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useConfigStore, lastSaveFailed } from '../stores/config-store';
import { useCommandStore } from '../stores/command-store';
import ProviderManager from '../components/providers/ProviderManager.vue';
import ThemeSelector from '../components/config/ThemeSelector.vue';
import BridgeSettings from '../components/config/BridgeSettings.vue';
import McpSettings from '../components/config/McpSettings.vue';
import ReleaseNotesView from '../components/common/ReleaseNotesView.vue';
import { THEME_PALETTES, FONT_SCALE_SIZES } from '../../shared/constants';
import { sanitizeTaskDelayMinutes } from '../../shared/queue-config';
import { sanitizeMaxTurns } from '../../shared/max-turns';
import { findStaleSkillKeys, isStaleKeyScanReady, loadSkillProjectDirs, mergeGlobalUserSkills, normalizeDirKey, type CommandItem } from '../../shared/project-skills';
// 网页访问（局域网）P5：sanitize 与主进程同源（端口夹取/Host 归一）；信息卡视图类型。
import { sanitizeWebAccessConfig, WEB_ACCESS_DEFAULT_PORT } from '../../shared/web-access-protocol';
// round-004 G1（R3-P2-01）：可编辑字段清单单源上移 shared——装载期编辑保护（config-store
// loadConfig 合并）与页面快照共用同一清单。
import { CONFIG_PERSISTED_FIELDS } from '../../shared/config-editable-fields';
import type { WebAccessConfig } from '../../shared/types/config';
// 翻译引擎设置块（2026-11-20 第三轮 R6 p5b；2026-11-22 扩容批次 p6/W5 起付费引擎凭据表单与
// 模板编辑区已随引擎整链移除）：类型与出厂种子单一真相源在 shared（与主进程共用）。
// 2026-12-01 五项增强批次 P2：endpoint 输入框整节点拆除（5 引擎固定官方域、sanitize 统一剥离
// 存量脏值——种子常量与 endpoint 表单引用随之零消费，出厂域仅供引擎装配层消费）。
import type {
  TranslationConfig,
  TranslationEngineConfig,
  TranslationEngineKind,
} from '../../shared/types/config';
import {
  DEFAULT_TRANSLATION_ENGINES,
  type TranslationProbeResult,
} from '../../shared/translation-core';
import type { WebAccessInfoView } from '../../shared/types/ipc';
import { useInteractionStore } from '../stores/interaction-store';
import type { ProjectDirEntry, ProjectDirSkill } from '../../shared/types/command';
import type { AppUpdateState } from '@shared/types/update';
import { BUILD_REV, BUILD_TIME } from '@shared/build-info';
import { aboutCheckButtonLabel, latestVersionText } from '../../shared/update-presentation';
import { useUpdateStore } from '../stores/update-store';
import { copyTextToClipboard } from '../utils/clipboard';
import {
  cliDiagModalOpen,
  mcpStalePending,
  resolveSettingsTab,
  settingsNavMeta,
  type SettingsTabId,
} from '../composables/use-settings-nav-bridge';
import iconUrl from '../assets/icon.png';

// D3-1（2026-11-15 eight-issues）：web 运行时判定（与 App.vue 同式——__claudeLinkWebBridge 标记门控；
// 桌面端恒 false，copyWebAccessLink 据此分流剪贴板链路）。
const isWebRuntime = typeof window !== 'undefined' && (window as any).__claudeLinkWebBridge === true;

const store = useConfigStore();
const commandStore = useCommandStore();
const interactionStore = useInteractionStore();
const toast = ref<string | null>(null);
const toastType = ref<'success' | 'error'>('success');
// 批次5.1-5：IM tab 切回时经 BridgeSettings.refresh 重拉 config/bindings（owner 首捕获后可见）。
const bridgeSettingsRef = ref<{ refresh: () => Promise<void> } | null>(null);
// MCP tab 切回时经 McpSettings.refresh 重拉快照（v-show 常挂，onMounted 只跑一次）。
const mcpSettingsRef = ref<{ refresh: () => Promise<void> } | null>(null);

// 分类标签页：连接（供应商/模型可选项库）/ 行为 / 外观 / Skill（Skill 管理独立设置页）/ MCP（MCP 服务器管理）/ IM（飞书/微信机器人）/ 网页访问（局域网直连服务）/ 关于（扉页：身份+版本+应用内更新）。
// P4（ui-v2）：白名单与解析单源迁至 use-settings-nav-bridge（与侧栏设置导航高亮同源）；
// TabId 别名保留既有内部引用形态。
type TabId = SettingsTabId;
const route = useRoute();
const activeTab = ref<TabId>(resolveSettingsTab(route.query.tab));

// 深链与侧栏切换双向同步：watch 整个 query 对象（每次导航都是新引用）——徽标对象式 push
// 携带每次变化的 v 参数，同 query 重复导航也能触发回跳（P3-2 死点击修复）；解析统一走
// resolveSettingsTab 白名单（非法/缺失回落 'connection'，T6）。页面内不再直接改 activeTab
// ——切换唯一入口 = 侧栏导航（router.replace 落 query → 本 watch 回流，单向数据流）。
watch(() => route.query, (q) => {
  activeTab.value = resolveSettingsTab(q.tab);
});

// 自动保存：监听所有用户可编辑的持久化字段，700ms 防抖落盘，确保所有配置都永久保存。
// 用快照字符串比对建立基线，避免 saveConfig 回写 config 时触发死循环；
// cliPath/cliVersion/workingDirectory 由系统维护（自动检测/未开放编辑），不纳入快照。
const PERSISTED_FIELDS = CONFIG_PERSISTED_FIELDS;

// hb10-CFG-04：'projection-failed' = 保存本身成功但 settings.local.json 投影失败（可见性）。
const saveStatus = ref<'idle' | 'saving' | 'saved' | 'error' | 'projection-failed'>('idle');
let initialized = false;
let lastSavedSnapshot = '';
let saveTimer: ReturnType<typeof setTimeout> | null = null;
// F-R2-2（round-002）：导航 MCP 计数刷新的请求代际守卫（先例 McpSettings.refreshGen 同款）——
// refreshSettingsNavMcpCount 四调用点（performInit/onMounted/snapshotChanged 订阅/切 mcp tab）
// 多拍并发，MCP_SNAPSHOT_GET 每次独立 async 收集无在途去重，回包乱序时旧 snap（旧
// userServers/projectDirs 快照）与实时 managed 拼合可覆盖新拍结果；入口自增代际，回包后代际
// 失守即早退不写。声明必须先于 activeTab 的 immediate watch 首拍执行点：函数声明提升而 let
// 不提升，深链 ?tab=mcp 时该 watch 在 setup 期同步首拍即调本函数——声明置函数旁曾致 TDZ
// ReferenceError（cdp-web-access W-mcp-* 4 用例红，round-002 复修实证）。
// （注释措辞规避 watch＋activeTab 相邻字面量：该 ASCII 串是 tdd-skill-overrides ㉓ 等源码钉的
// indexOf 首锚，前置出现会劫持锚点破钉——终态 selftest 首跑 156/327 红实证。）
let navMcpCountGen = 0;
let savedIndicatorTimer: ReturnType<typeof setTimeout> | null = null;

function configSnapshot(): string {
  return JSON.stringify(PERSISTED_FIELDS.map((f) => store.config[f]));
}

function scheduleAutoSave(): void {
  saveStatus.value = 'saving';
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    if (!initialized) return;
    try {
      // P2-1：撞在途保存（{saved:false}）时基线不动并显式重排防抖——watch 对不变的快照
      // 不会自行再触发，链式补存必须在这里递一程；仅真实落定（saved=true）才前移基线。
      const r = await store.saveConfig();
      if (!r.saved) {
        scheduleAutoSave();
        return;
      }
      lastSavedSnapshot = configSnapshot();
      // hb10-CFG-04：投影失败可见——状态前移 + P4 起错误 Toast（保存徽标已随横向 Tab 栏
      // 移除，可见性唯一载体 = toast；不吞错，重入修改自动重存重试）。
      saveStatus.value = store.config.projectionOk === false ? 'projection-failed' : 'saved';
      if (store.config.projectionOk === false) {
        showToast('设置保存失败（原生配置投影失败），请检查 settings.local.json 权限后重试', 'error');
      }
      if (savedIndicatorTimer) clearTimeout(savedIndicatorTimer);
      savedIndicatorTimer = setTimeout(() => { saveStatus.value = 'idle'; }, 2000);
    } catch {
      // P4：自动保存失败不再静默（旧「立即保存」按钮承担的显式报错入口已移除）——
      // toast 可见报错；状态机置 error，下次修改 watch 照常重排保存链（重入重试）。
      saveStatus.value = 'error';
      showToast(store.error ?? '设置保存失败，请稍后重试', 'error');
    }
  }, 700);
}

// P2-1：有界重试直至真实落定——撞在途保存（{saved:false}）时轮询重试，供手动保存与卸载
// flush 共用；40×150ms=6s 上限防永久挂起（超限返回 false，由调用方置 error 态不前移基线）。
async function saveUntilSettled(maxTries = 40): Promise<boolean> {
  let r = await store.saveConfig();
  for (let i = 1; !r.saved && i < maxTries; i++) {
    await new Promise((res) => setTimeout(res, 150));
    r = await store.saveConfig();
  }
  return r.saved;
}

watch(configSnapshot, (snap) => {
  if (!initialized) return; // 初次加载期间不自动保存
  if (snap === lastSavedSnapshot) return; // 回写或无变化不触发
  scheduleAutoSave();
});

async function refreshNativeSettingsDiagnostic(workingDir: string | null): Promise<void> {
  if (!workingDir) {
    store.invalidateNativeSettingsDiagnostic();
    return;
  }
  await store.loadNativeSettingsDiagnostic(workingDir);
}

async function performInit() {
  // H1（F5 重做）：上次保存失败（含卸载 flush 失败）时，先用手头内存值重存一次——
  // config-store 失败时不清内存 config，此刻仍是失败时的编辑值；一旦下方 loadConfig()
  // 用主进程旧值覆写，失败编辑就永久丢失。成功结局的清标志由 config-store saveConfig
  // 成功路径完成；失败结局进 catch 同样清标志（A1 边沿饥饿，见 catch 内注释）。
  // 两种结局都不阻塞页面初始化（页面照常显示主进程值）。
  if (lastSaveFailed.value) {
    try {
      await store.saveConfig();
    } catch {
      // A1（契约普查 2026-09-08）：重存失败时下方 loadConfig() 马上会用主进程旧值覆写
      // 内存 config，「内存值仍是失败编辑」的标志语义已死；若保持 true，后续一切新失败
      // 停在 true→true（无 false→true 边沿，全局 toast 不再弹），退回 F5 原静默丢失形态。
      // 清标志恢复边沿：此后任何新失败 App.vue 都可再次触达。
      lastSaveFailed.value = false;
    }
  }
  // R3-P2-01（round-004 G1）：loadConfig 慢回包不再覆写装载期编辑（store 内合并），返回值
  // 即「装载在飞期间被保留编辑」的字段名集——据此补存，防覆盖后编辑静默丢失。
  const preservedDuringLoad = await store.loadConfig();
  // 装载基线：取在 loadConfig 之后——此后快照一旦漂移，只可能是收口前的编辑，
  // 收口时补存（round-003 F2，R2-P2-02）。复审 R2 探针实证：初始化窗口 111–260ms
  //（快链路），随 CLI 探测与诊断 IO 线性放大（慢链 2.5s+），窗口内编辑确定性静默丢失。
  // 收口判定覆盖两个子窗，各自证据：① 装载期被回包覆盖（复审 R3 探针 A：getConfig 减速
  // 2500ms，slowed ×3 全部 saveCount=0）→ preservedDuringLoad 非空；② 收口前被基线并入
  //（round-003 F2，R2-P2-02）→ currentSnapshot !== loadedSnapshot。
  const loadedSnapshot = configSnapshot();
  await store.detectCli();
  // F1（验收 P2-2）：装载完成后补刷导航 MCP 计数——onMounted 首拍可早于 loadConfig() 读到空
  // mcpServers（托管域守卫为 0）；此处以装载后的 config 修正一次。fire-and-forget，不阻塞
  // 初始化链；置于 detectCli 之后以保持 G1-08b 的 loadConfig→detectCli 相邻性契约钉。
  void refreshSettingsNavMcpCount();
  await store.loadStorageInfo();
  await refreshNativeSettingsDiagnostic(store.config.workingDirectory);
  initialized = true;
  // 收口对账：窗口内的编辑被 watch(configSnapshot) 与防抖回调的 !initialized 早退错过
  //（两道门都以 initialized 为闸），此处补存一次；必须先置 initialized=true 再调度，
  // 防抖回调才可越门。保存成功后既有链路会把 lastSavedSnapshot 前移到真实落定值。
  const currentSnapshot = configSnapshot();
  if (preservedDuringLoad.length > 0 || currentSnapshot !== loadedSnapshot) {
    // IR1-P3-01：preservedDuringLoad 非空时 loadedSnapshot 已含未保存编辑——不得把它前移成
    // 已保存基线（保存失败或改 B 再改回 A 时 watch 命中 snap===lastSavedSnapshot 会静默漏存）。
    // 置空串强制下一拍 watch 视为漂移并补存；无保留编辑时维持原行为。
    lastSavedSnapshot = preservedDuringLoad.length > 0 ? '' : loadedSnapshot;
    scheduleAutoSave();
  } else {
    lastSavedSnapshot = currentSnapshot;
  }
}

onMounted(performInit);

// ── 布局：内容列 .settings-col 默认 880px 居中（连接页 980px），随 ZCode 舞台 flex:1 填满。
// 工作区不再锁定 3:2 比例、不再用 ResizeObserver 实测舞台尺寸——改为 flex:1 填满舞台剩余高度，
// 高度自然跟随窗口，消除「最大化(宽窗)左右 letterboxing / 还原(窄窗)底部大留白」两态不一致。

// 工作目录可能由自动检测、工作区切换或主进程配置流程更新；诊断必须跟随当前 cwd，
// 不得继续展示旧目录的 settings 来源和 CLAUDE.md candidates。
watch(
  () => store.config.workingDirectory,
  (workingDir) => {
    if (!initialized) return;
    void refreshNativeSettingsDiagnostic(workingDir);
  },
);

// 切页卸载时立即落盘 pending 的自动保存：原 700ms 防抖期间若用户填完即切走（去会话发消息），
// pending 保存不保证在发消息前执行，导致"填了没生效、需手动点保存"。卸载时强制 flush 修复此时序缺陷。
// F5：flush 顺序收口——保存成功（.then）后才前移 lastSavedSnapshot 基线；失败进 .catch 置
// error 态且不前移基线。原先「基线先行 + fire-and-forget」在保存失败时会被 watch 的
// 「无变化」短路吞掉且组件已卸载无从重试（纯静默丢失）。卸载后无 toast 展示位，失败至少留状态标记。
onBeforeUnmount(() => {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
    // P2-1：卸载 flush 有界重试至真实落定；仅真实保存完成才前移基线（失败/超限置 error
    // 态不前移，跨卸载可感知走 H1 lastSaveFailed 链）。
    void saveUntilSettled()
      .then((saved) => {
        if (saved) lastSavedSnapshot = configSnapshot();
        else saveStatus.value = 'error';
      })
      .catch(() => {
        saveStatus.value = 'error';
      });
  }
});

// 高级 JSON 编辑器已随多供应商化移除；advancedJson（全局 permissions/hooks/env）暂无 UI
// 维护入口——settings.json 导入/自动检测死链路已于 2026-09-20 整链删除，
// advancedJson 只能手改存储文件或经 SDK settings 生效。

function showToast(message: string, type: 'success' | 'error' = 'success'): void {
  toastType.value = type;
  toast.value = message;
  setTimeout(() => {
    toast.value = null;
  }, 3000);
}

// P4：手动「立即保存」入口已随横向 Tab 栏移除——所有设置即时生效，落盘唯一通道 =
// scheduleAutoSave 防抖链 + onBeforeUnmount 离页 flush（saveUntilSettled 有界重试仍被
// flush 消费，撞在途保存不丢）。

function handleThemeSelect(paletteId: string) {
  store.config.themePaletteId = paletteId;
  applyTheme(paletteId);
}

function applyTheme(paletteId: string) {
  const palette = THEME_PALETTES.find((p) => p.id === paletteId);
  if (!palette) return;
  const root = document.documentElement;
  root.style.setProperty('--color-bg', palette.colors.bg);
  root.style.setProperty('--color-panel', palette.colors.panel);
  root.style.setProperty('--color-panel-soft', palette.colors.panelSoft);
  root.style.setProperty('--color-border', palette.colors.border);
  root.style.setProperty('--color-border-strong', palette.colors.borderStrong ?? (palette.isDark ? '#3D444D' : 'rgba(0, 0, 0, 0.12)'));
  root.style.setProperty('--color-text-sub', palette.colors.textSub ?? palette.colors.textMuted);
  root.style.setProperty('--color-text', palette.colors.text);
  root.style.setProperty('--color-text-muted', palette.colors.textMuted);
  root.style.setProperty('--color-accent', palette.colors.accent);
  root.style.setProperty('--color-accent-strong', palette.colors.accentStrong);
  root.style.setProperty('--color-on-accent', palette.colors.onAccent);
  root.style.setProperty('--color-btn-ink', palette.colors.btnInk ?? palette.colors.accent);
  root.style.setProperty('--color-on-btn-ink', palette.colors.onBtnInk ?? palette.colors.onAccent);
  root.style.setProperty('--color-danger', palette.colors.danger);
  root.style.colorScheme = palette.isDark ? 'dark' : 'light';
}

function applyFontScale(scale: string) {
  const root = document.documentElement;
  root.style.setProperty('--font-size-base', FONT_SCALE_SIZES[scale] ?? '16px');
}

// 外观字号分段控件（P8 ui-v2 恢复 seg 三档形态，G3-03 契约规格）：FONT_SCALE_OPTIONS 三档由
// 固定档序 + FONT_SCALE_SIZES 派生（数值 parseInt 单源，不重定义常量）；selectFontScale 写 store
// （fontScale ∈ PERSISTED_FIELDS，走既有 700ms 防抖自动保存落盘）+ applyFontScale 即时生效。
const FONT_SCALE_LABELS: Record<string, string> = { small: '小', medium: '中', large: '大' };
const FONT_SCALE_OPTIONS = (['small', 'medium', 'large'] as const).map((value) => ({
  value,
  label: `${FONT_SCALE_LABELS[value]} ${parseInt(FONT_SCALE_SIZES[value] ?? '', 10)}`,
}));

type FontScaleValue = (typeof FONT_SCALE_OPTIONS)[number]['value'];

function selectFontScale(scale: FontScaleValue): void {
  store.config.fontScale = scale;
  applyFontScale(scale);
}

// 分段控件方向键（roving tabindex；Owner 裁决：到端点停、不做 % 循环回绕；焦点跟随当前档）。
function onFontScaleKeydown(e: KeyboardEvent): void {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
  const opts = FONT_SCALE_OPTIONS;
  const current = opts.findIndex((o) => o.value === store.config.fontScale);
  const at = current === -1 ? 0 : current;
  const next = (e.key === 'ArrowLeft' || e.key === 'ArrowUp')
    ? Math.max(0, at - 1)
    : Math.min(opts.length - 1, at + 1);
  if (next === at) return;
  e.preventDefault();
  selectFontScale(opts[next].value);
  const seg = e.currentTarget as HTMLElement | null;
  const btn = seg?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next];
  btn?.focus();
}

// 默认思考强度：写 config.defaultThinkingLevel，走 PERSISTED_FIELDS 自动保存（700ms 防抖）。
function handleThinkingLevelChange(e: Event) {
  const level = (e.target as HTMLSelectElement).value;
  store.config.defaultThinkingLevel = level as typeof store.config.defaultThinkingLevel;
}

// 默认权限：写 config.permissionMode（全局默认；会话内可各自覆盖）。走 PERSISTED_FIELDS 自动保存。
function handlePermissionModeChange(e: Event) {
  const mode = (e.target as HTMLSelectElement).value;
  store.config.permissionMode = mode as typeof store.config.permissionMode;
}

// 队列间隔输入夹取：失焦时把越界/非法值收敛到 1-60（NaN/空回落默认 5），与主进程清洗同源。
function clampTaskDelayMinutes(): void {
  store.config.taskDelayMinutes = sanitizeTaskDelayMinutes(store.config.taskDelayMinutes);
}

// 最大轮次输入夹取（F2）：失焦时把清空/非正数/小数收敛为正整数（非法回落默认 200），
// 与主进程 sanitizeMaxTurns 同源——防止 v-model.number 的空串/0 经自动保存入库后，
// sdk-command-options 的 >0 守卫静默丢旗标（=会话无轮次上限运行）。
function clampMaxTurns(): void {
  store.config.maxTurns = sanitizeMaxTurns(store.config.maxTurns);
}

// ── 翻译引擎设置块（2026-11-20 第三轮 R6 p5b，01 §5.6.1）──────────────────────
// 引擎列表编辑写 store.config.translation → 既有 700ms 防抖自动保存链。一键探测经
// translateProbe(apply)（PROBE 通道；apply=true 时主进程落盘新序并返回 appliedOrder，本页据它
// 即时重排引擎列表）。2026-11-22 扩容批次 p6/W5：注册/付费层（付费官方引擎）与模板引擎
// 整链移除，添加入口随之删除（评审 P1-4 条 3 终态裁决：无任何可添加 kind，保留空
// select 是负体验）；出厂种子条目可禁不可删（保零配置回退线）。

// P1 2026-12-01 终态五 kind（google-gtx/baidu-web 两死引擎 + 2026-11-24 停服引擎整链剔除——
// 名称/端点映射两键同步增删；2026-12-01 起火山翻译接入顶替停服位次）。
const TRANSLATION_KIND_NAMES: Record<TranslationEngineKind, string> = {
  'bing-web': 'Bing（免费）',
  'alibaba-web': '阿里翻译',
  'volcengine-web': '火山翻译',
  'sogou-web': '搜狗翻译',
  'youdao-web': '有道（免费）',
};

function translationKindName(kind: string): string {
  return TRANSLATION_KIND_NAMES[kind as TranslationEngineKind] ?? kind;
}

/** translation 节兜底（老配置/渲染层 defaultConfig 无键时建种子——读路径主进程 sanitize 恒产出，
 *  此兜底只为防御初始化窗口期的空引用）。 */
function ensureTranslationNode(): TranslationConfig {
  if (!store.config.translation) {
    store.config.translation = { engines: DEFAULT_TRANSLATION_ENGINES.map((e) => ({ ...e })) };
  }
  return store.config.translation as TranslationConfig;
}

/** 引擎列表展示序（order 升序；元素引用与 store 共享——行内 v-model 直接落 store）。 */
const trEnginesSorted = computed<TranslationEngineConfig[]>(() => {
  const t = store.config.translation;
  if (!t) return [];
  return [...t.engines].sort((a, b) => a.order - b.order);
});

// P1-B 代理面回撤（2026-11-22 扩容批次 p8/W4）：翻译出站代理输入整链拆除——translation 节的
// 显式出站代理字段已删（存量键经 sanitize 读路径剥离），出站代理仅剩 env > 系统代理链
//（useProxy:true 引擎消费；休眠机械面评审 P3-7：无出厂/UI 入口消费者）。

function moveTranslationEngine(index: number, delta: -1 | 1): void {
  const t = ensureTranslationNode();
  const sorted = [...t.engines].sort((a, b) => a.order - b.order);
  const target = index + delta;
  if (target < 0 || target >= sorted.length) return;
  [sorted[index], sorted[target]] = [sorted[target], sorted[index]];
  t.engines = sorted.map((e, i) => ({ ...e, order: i }));
}

// 引擎添加入口与模板表单已随 2026-11-22 扩容批次 p6/W5 引擎整链移除（评审 P1-4 条 3
// 终态裁决：本批无任何可添加 kind，保留空 select 是负体验；用户添加条目的删除按钮因再无可
// 添加条目成死路径一并删——出厂种子条目可禁不可删）。

// 一键探测（照 PROVIDER_TEST_MODEL 行内测试先例）：检查连通性 = translateProbe(false)；
// 按结果应用 = translateProbe(true) → appliedOrder 即时重排本地引擎列表（主进程已落盘同序）。
const trProbePending = ref(false);
const trApplyPending = ref(false);
const trProbeResult = ref<TranslationProbeResult | null>(null);

async function runTranslationProbe(apply: boolean): Promise<void> {
  if (trProbePending.value || trApplyPending.value) return; // 防重入（在飞禁用）
  if (apply) trApplyPending.value = true;
  else trProbePending.value = true;
  try {
    const result = await window.claudeLink.translateProbe(apply);
    trProbeResult.value = result;
    if (apply && result.appliedOrder) {
      const t = ensureTranslationNode();
      const byId = new Map(t.engines.map((e) => [e.id, e]));
      const reordered: TranslationEngineConfig[] = [];
      for (const id of result.appliedOrder) {
        const engine = byId.get(id);
        if (engine) reordered.push(engine);
      }
      // appliedOrder 外残留条目（理论上不会——apply 覆盖全量 id）保序殿后，防御性。
      for (const engine of t.engines) {
        if (!result.appliedOrder.includes(engine.id)) reordered.push(engine);
      }
      t.engines = reordered.map((e, i) => ({ ...e, order: i }));
    }
  } catch (error) {
    showToast(error instanceof Error ? error.message : '翻译引擎探测失败', 'error');
  } finally {
    trProbePending.value = false;
    trApplyPending.value = false;
  }
}

// 付费引擎凭据表单已随 2026-11-22 扩容批次 p6/W5 引擎整链移除（评审 P1-4 条 5）。

// ── Skill 管理（B2 独立设置页）────────────────────────────────────────────
// 数据源：commandStore.globalSnapshot（引擎全局探测的未过滤快照，App.vue 全局订阅回写）。
// v1 只列 user-skill 来源，按 name 排序；项目/插件来源不进本页（边界见计划 §3.1）。
type SkillFilterId = 'all' | 'on' | 'off';
const skillSearch = ref('');
const skillFilter = ref<SkillFilterId>('all');

// S2-P2-2：null（无快照）与 status==='loading'（探测在飞/启动空窗回填）同属「探测中」——
// 状态条走同一占位；本 computed 仅表述「全局引擎探针自身状态」（视图门控改由 isActiveScopePending
// 承担——P2a 解耦后项目级作用域永不被全局探针遮挡）。
const skillProbePending = computed(() => {
  const snapshot = commandStore.globalSnapshot;
  return !snapshot || snapshot.status === 'loading';
});

// P2a（2026-11-27 计划 §2.4）：引擎全局快照是否就绪（ready=有清单 / empty=探测成功的真空终态）。
// mergeGlobalUserSkills 的 engineReady 入参（引擎就绪判定）共用此 computed。
const engineGlobalReady = computed(() => {
  const s = commandStore.globalSnapshot?.status;
  return s === 'ready' || s === 'empty';
});

// 冷启动自愈（2026-09-15）：globalSnapshot 的广播可能早于 App.vue 订阅注册而永久丢失，本页
// 纯被动消费会永停「正在探测」——Skill tab 激活时按需拉一次。幂等在 ensureGlobalSnapshot 内
// （ready/empty/stale 定态直接返回 + in-flight 锁；loading/degraded/error 放行，失败态重拉见 B-1），反复切 tab 不产生拉取风暴。
// 项目目录同拍现查（2026-09-17 方案 B）：新目录自然纳入、被删目录自然消失（窗口 = 一次进 tab）。
watch(activeTab, (tab) => {
  if (tab === 'skill') { commandStore.resetSkillFreshState(); void commandStore.ensureGlobalSnapshot(); void ensureProjectDirs(); }
  // 批次5.1-5：IM tab 激活重拉（组件 v-show 常挂，onMounted 只跑一次，切 tab 需手动刷新）；
  // P4：同拍刷新侧栏导航 IM 状态点。
  if (tab === 'im') { void bridgeSettingsRef.value?.refresh?.(); void refreshImNavMeta(); }
  // MCP tab 激活重拉快照（同上：v-show 常挂，磁盘 ~/.claude.json/.mcp.json 可能已被终端改动）。
  // E1：进 tab 复位快照失效标记（非活跃期收到的信号只标 stale，此处兜底重拉）；
  // P4：同拍刷新侧栏导航 MCP 计数。
  if (tab === 'mcp') { mcpStalePending.value = false; void mcpSettingsRef.value?.refresh?.(); void refreshSettingsNavMcpCount(); }
  // P5 网页访问 tab 激活重拉状态卡（运行状态/URL/令牌是主进程侧易变数据；保存完成后的
  // 刷新另由 watch(saveStatus) 承担）。
  if (tab === 'web') void refreshWebAccessInfo();
}, { immediate: true });

// ── 项目级 Skill 管理（P6 ui-v2 2026-11-29：ZCode 单栏 z-resource-list；原方案 B 双栏 master-detail 已退场）────
// 作用域状态：'global' = 用户级（~/.claude/skills，快照 user-skill 子集）；
// 'project' = 某历史目录（主进程直读 <dir>\.claude\skills 的磁盘全集，不经引擎探测）。
type SkillScope = { kind: 'global' } | { kind: 'project'; path: string };
const skillScope = ref<SkillScope>({ kind: 'global' });
const projectDirs = ref<ProjectDirEntry[]>([]);

// C-4（review 2026-09-18 §3-6）：请求代际守卫（先例 config-store.nativeSettingsDiagnosticRequestId
// 同款）——慢旧响应乱序返回时不得覆盖新请求结果（坏目录场景旧响应可拖秒级）；与 P2-4 的
// in-flight 共享叠加（共享消并发、代卫消串行乱序）。
let projectDirsRequestId = 0;

// C-5（review 2026-09-18 §3-7）：装载状态——首拍状态条不再误显「0 个目录」（rail 为 P6 ui-v2
// 单栏化前旧称，现为全宽状态条）；reject 不再静默永久退化（错误可见 + 状态条重试入口）。
// 失败仍保留旧值不抛页面（B9 语义不变）。
const projectDirsPending = ref(false);
const projectDirsError = ref<string | null>(null);
// P2a（2026-11-27 计划 §2.4）：视图作用域等待门控——与 skillProbePending（引擎探针自身状态）解耦。
// 项目作用域只看项目目录装载（引擎探测再慢也不遮挡项目级列表）；全局作用域仅在「引擎探测中且
// 磁盘直读兜底尚无数据且目录装载也在进行」的首装冷启动窗口整页占位——磁盘兜底一旦有数据立即放行。
const isActiveScopePending = computed(() => {
  if (skillScope.value.kind === 'project') {
    return projectDirsPending.value && projectDirs.value.length === 0;
  }
  return skillProbePending.value && userSkillsDisk.value.length === 0 && projectDirsPending.value;
});
// X-1/X-2（2026-09-19 独立评审 §2）：fm 名→目录名映射「至少成功装载一次」旗标（首访前 false）。
// 未装载时全局开关键集不可信（fm≠dir 条目回退 slash 名键）：D-1 清理入口不列失效键（X-1）、
// 全局卡片开关禁用 + title 提示（X-2「键名映射读取中」；W-2 超时态分化「键名映射读取超时」）；
// 项目条目 dirName 恒来自磁盘枚举不受门控。
// 空映射 ≠ 未装载：真零用户级 skill 的合法空在首次成功装载后旗标即为 true（二者以此区分）。
const userSkillDirNamesReady = ref(false);
// Y-1（2026-09-19 X-123 批评审 §2）：用户根枚举超时态（载荷 userSkillDirNamesTimedOut）——映射
// 内容不可信时不覆盖槽/不置就绪旗标（X-1/X-2 门控自然兜住），状态条以独立轻提示呈现（rail 为
// P6 ui-v2 单栏化前旧称；不写 projectDirsError：项目目录与用户根两源独立）；每次装载前复位，不跨拍残留。
const userDirNamesTimedOut = ref(false);

// 每次进 tab 现查（覆盖式更新）。E-7：经 shared 装载状态机（桩可测），resolve 写目录 /
// reject 写 projectDirsError，catch 不再吞到无形；代际失守（C-4）直接作废，不动 pending——
// 更新中的请求会在自身落定时收敛状态。
// P2a（2026-11-27 计划 §2.4）：opts 可选参透传 getSkillProjectDirs——bypassCache 穿透坏目录
// 负缓存（项目级「重新枚举」/ 全局「立即刷新」并发双刷 / 添加目录后重拉），dir 定向重枚举。
// A-M1（fix-r2 round-002）：返回 Promise<boolean>——false=本次载荷被代际守卫丢弃（过期请求，
// 调用方不得据此消费 projectDirs / 切作用域），true=请求已收敛；既有 void 调用方零影响。
async function ensureProjectDirs(opts?: { bypassCache?: boolean; dir?: string }): Promise<boolean> {
  const requestId = ++projectDirsRequestId;
  projectDirsPending.value = true;
  projectDirsError.value = null;
  userDirNamesTimedOut.value = false;
  const r = await loadSkillProjectDirs(() => window.claudeLink.getSkillProjectDirs(opts));
  if (requestId !== projectDirsRequestId) return false;
  if (r.ok) {
    projectDirs.value = r.dirs;
    // Y-1：用户根枚举超时（载荷标记）与「合法空」区分——超时映射内容不可信：不覆盖映射槽、
    // 不置就绪旗标（首访超时 ready 保持 false，X-1 清理门控与 X-2 开关禁用自然兜住；曾装载过
    // 则保留旧映射，消费旧值为已申报残面）；不写 projectDirsError（两源独立），状态条独立超时提示（rail 为 P6 ui-v2 单栏化前旧称）。
    // P2-3（fix-r1 round-001）：userSkillsDisk 写入移入非超时 else 分支——超时拍不覆盖既有
    // 磁盘直读条目（原无条件写入会在超时拍把磁盘直读卡片瞬间清空全灭）。
    if (r.userSkillDirNamesTimedOut) {
      userDirNamesTimedOut.value = true;
    } else {
      // P2a：磁盘直读兜底条目同拍写入（引擎未就绪时 mergeGlobalUserSkills 秒开视图的数据源）。
      userSkillsDisk.value = r.userSkillsDisk;
      // R-1：同拍载荷携带全局 fm 名→目录名映射 → 写 commandStore.userSkillDirNames 槽
      //（ChatInput '/' 菜单过滤同源消费）；代卫失守早退时同样不写（与 projectDirs 同生命周期）。
      commandStore.userSkillDirNames = r.userSkillDirNames;
      // X-1/X-2：映射就绪旗标与映射槽同拍写入（X-1 清理入口门控 / X-2 全局开关禁用共用）。
      userSkillDirNamesReady.value = true;
    }
  } else {
    projectDirsError.value = r.error;
  }
  projectDirsPending.value = false;
  return true;
}

// P2a（2026-11-27 计划 §2.4）：全局「立即刷新」并发双刷——引擎重探（refreshGlobalCommands 现可
// 中止卡死探针并重启）+ 磁盘目录 bypassCache 重拉（allSettled：两路独立成败互不拖累）。
// P6：不再有独立「立即刷新」按钮，本包装层改由唯一单作用域手动「刷新」钮的全局分支消费。
async function handleGlobalSkillRefresh(): Promise<void> {
  await Promise.allSettled([commandStore.refreshGlobal(), ensureProjectDirs({ bypassCache: true })]);
}

// ── P6（2026-11-29 ui-v2）：唯一单作用域手动「刷新」钮（z-group-head 右侧）────────────
// 全局态 → handleGlobalSkillRefresh（引擎重探 + 磁盘目录/映射 bypassCache 重拉，T3）；
// 项目态 → ensureProjectDirs({ bypassCache: true, dir }) 定向单目录重枚举（穿透坏目录负缓存，
// 不触发全局 CLI 重探、不触碰其他项目目录，T4）。busy 态独立于 projectDirsPending/globalRefreshing
//（后者可由进 tab 现查等其他触发置位），finally 复位保证异常/代际丢弃路径不卡死（T10c）。
const activeSkillScopeRefreshing = ref(false);
async function handleActiveSkillScopeRefresh(): Promise<void> {
  if (activeSkillScopeRefreshing.value) return;
  activeSkillScopeRefreshing.value = true;
  try {
    if (skillScope.value.kind === 'global') {
      await handleGlobalSkillRefresh();
    } else if (skillScope.value.kind === 'project') {
      // 项目态：bypassCache + dir 定向单目录重枚举（不触发全局 CLI 重探，T4）。
      await ensureProjectDirs({ bypassCache: true, dir: activeProjectDir.value?.path });
    }
  } finally {
    activeSkillScopeRefreshing.value = false;
  }
}

// ── P6：作用域下拉开合（z-scope-trigger / z-scope-menu）──────────────────────────
// 选完即收：由作用域切换收敛 watcher（见下方 R-3 块之后的收敛块）统一收口（含幽灵回退路径
// ——回退时菜单同样收起，但搜索/筛选上下文按 H3-02e 裁决不清）。组件外点击关闭：document
// 级监听随页面生命周期。
const skillScopeWrapRef = ref<HTMLElement | null>(null);
const skillScopeMenuOpen = ref(false);
function toggleSkillScopeMenu(): void {
  skillScopeMenuOpen.value = !skillScopeMenuOpen.value;
}
function onDocClickCloseScopeMenu(e: MouseEvent): void {
  if (!skillScopeMenuOpen.value) return;
  const el = skillScopeWrapRef.value;
  if (!el || !el.contains(e.target as Node)) skillScopeMenuOpen.value = false;
}

// R-3 幽灵作用域回退：现查刷新后选中目录已不在清单（被删/淘汰）→ 自动回全局作用域。
// A-2/D-10（review 2026-09-18）：比较改 normalizeDirKey 相等——原 path 原串全等在同键不同写法
//（recent 淘汰换幸存串：大小写/斜杠/尾分隔符）时误判「不在清单」→ 误回退全局；用户停在全局
// 时不触发。已知限制（登记不实施）：realpath 级等价类（映射盘↔UNC/8.3/\\?\）不在归一范围。
watch(projectDirs, (dirs) => {
  const scope = skillScope.value;
  if (scope.kind === 'project' && !dirs.some((d) => normalizeDirKey(d.path) === normalizeDirKey(scope.path))) skillScope.value = { kind: 'global' };
});

// H3（E-2 形态 B）：作用域切换收敛重置——skillSearch 清空 + skillFilter 复位（源订阅自动覆盖
// 全部赋值点：下拉选项内联赋值 / 幽灵回退 / 未来新增入口）。守卫三层：
// ① same-scope 早退（kind 维 + 项目路径归一等价维——同作用域重复点击不清空搜索上下文）；
// ② 幽灵回退签名守卫（prev=project → next=global 且 prev.path 已不在 projectDirs 归一键清单）
//   早退——目录消失自动回退非用户主动切换，按裁决不重置（watch(projectDirs) 块内零重置赋值）；
// ③ 菜单收口不受守卫限制（无论是否重置，下拉都应收起）。
watch(skillScope, (next, prev) => {
  const sameScope =
    next.kind === prev.kind &&
    (next.kind === 'global' ||
      (next.kind === 'project' && prev.kind === 'project' && normalizeDirKey(next.path) === normalizeDirKey(prev.path)));
  const isGhostFallback =
    prev.kind === 'project' &&
    next.kind === 'global' &&
    !projectDirs.value.some((d) => normalizeDirKey(d.path) === normalizeDirKey(prev.path));
  if (sameScope || isGhostFallback) {
    skillScopeMenuOpen.value = false;
    return;
  }
  skillSearch.value = '';
  skillFilter.value = 'all';
  skillScopeMenuOpen.value = false;
  // F1（验收 P3-1）：实际切域收起详情弹窗（same-scope 早退 / 幽灵回退不收，语义同搜索上下文保留）。
  skillDetail.value = null;
});

// UI13-P8（契约 #4 后半）：项目 Skill 目录清单变化信号（skills:projectDirsChanged）——Skill tab
// 活跃时收到即重拉项目清单（主进程 watcher 指纹变化 → 广播，含会话自建目录；非活跃 tab 忽略，
// 进 tab 时既有现查兜底）。订阅生命周期随页面（ConfigPage 路由级挂载）；stop 句柄卸载反注册。
let stopSkillDirsChanged: (() => void) | null = null;
onMounted(() => {
  stopSkillDirsChanged = window.claudeLink.onSkillsProjectDirsChanged(() => {
    if (activeTab.value === 'skill') void ensureProjectDirs();
  });
  // P6：作用域下拉组件外点击关闭监听（随页面生命周期）。
  document.addEventListener('click', onDocClickCloseScopeMenu);
  // F1（验收 P1-1）：冷深链 /config?tab=mcp 挂载即单次刷新——上方 watch(activeTab, { immediate: true })
  // 首拍在 setup 期同步执行，此刻 v-show 常挂的 McpSettings 尚未挂载（mcpSettingsRef=null），refresh
  // 静默 no-op；挂载完成后在此补一次。非 mcp tab 挂载不触发多余探测。
  if (activeTab.value === 'mcp') void mcpSettingsRef.value?.refresh?.();
  // P4：进设置页首拍拉侧栏导航元数据（MCP 计数 / IM 状态点；Skill 计数由 userSkills watch
  // 即时写入，网页访问绿点由 refreshWebAccessInfo/保存链写）。失败静默降级为徽标隐藏。
  void refreshSettingsNavMcpCount();
  void refreshImNavMeta();
});

// E1（2026-11-15 eight-issues）：MCP 快照失效信号订阅（mcp:snapshotChanged，E2 广播面）——与
// stopSkillDirsChanged 并列同形态：MCP tab 活跃即重拉快照；非活跃仅标 stale（mcpStalePending，
// P4 起单源在 use-settings-nav-bridge 桥接层，消费面=侧栏 MCP 项 `snav__item--stale` 提示点；
// 进 tab 时 activeTab watch mcp 分支复位 false+既有 refresh 兜底重拉，点随之消失）。
// 订阅生命周期随页面；卸载时 stop 句柄 + 通道级 removeMcpSnapshotListener 双重反注册。
let stopMcpSnapshotChanged: (() => void) | null = null;
onMounted(() => {
  stopMcpSnapshotChanged = window.claudeLink.onMcpSnapshotChanged(() => {
    if (activeTab.value === 'mcp') void mcpSettingsRef.value?.refresh?.();
    else mcpStalePending.value = true;
    void refreshSettingsNavMcpCount();
  });
});
onBeforeUnmount(() => {
  stopSkillDirsChanged?.();
  stopSkillDirsChanged = null;
  document.removeEventListener('click', onDocClickCloseScopeMenu);
  stopMcpSnapshotChanged?.();
  stopMcpSnapshotChanged = null;
  window.claudeLink.removeMcpSnapshotListener();
  // P4：弹窗宿主随页卸载——复位桥接开态（Esc/遮罩监听由 cliDiagModalOpen watch 同步摘除）。
  cliDiagModalOpen.value = false;
});

// ── P4（ui-v2 round-001）：设置导航实时元数据（写侧）──────────────────────────
// 桥接层 settingsNavMeta 是侧栏 ZCode 导航徽标/状态点的唯一数据源；ConfigPage 是数据在手
// 的唯一写方（侧栏纯展示读）。MCP 计数 = 托管域（store.config.mcpServers）+ 用户级 + 各项目
// 目录服务器合计（与 McpSettings 三作用域清单口径一致）；IM 状态 = 任一平台 connected；Skill 计数 = 全局 user-skill 全集（探测中
// 且磁盘兜底无数据时置 null = 徽标隐藏）；网页访问运行态随状态卡刷新同步。
// （代际守卫说明与声明见顶部 let 状态区 navMcpCountGen——声明须先于 activeTab 的 immediate watch 首拍执行点。）
async function refreshSettingsNavMcpCount(): Promise<void> {
  const gen = ++navMcpCountGen;
  try {
    const snap = await window.claudeLink.getMcpSnapshot();
    if (gen !== navMcpCountGen) return; // 已有更新拍在途，本回包为旧拍快照，丢弃不写
    // F1（验收 P2-2）：口径并入托管域 store.config.mcpServers（config-store 编辑值；onMounted
    // 首拍可早于 performInit 的 loadConfig()，此刻为默认 []——非数组守卫为 0）+ 用户级 + 各项目目录。
    const managed = Array.isArray(store.config.mcpServers) ? store.config.mcpServers.length : 0;
    settingsNavMeta.mcpCount = managed + snap.userServers.length + snap.projectDirs.reduce((n, d) => n + d.servers.length, 0);
  } catch {
    /* 快照不可达时保留旧计数（导航徽标为展示态，不弹错） */
  }
}

async function refreshImNavMeta(): Promise<void> {
  try {
    const entries = await window.claudeLink.bridgeGetStatus();
    settingsNavMeta.imActive = entries.some((e) => e.status === 'connected');
  } catch {
    settingsNavMeta.imActive = false;
  }
}

// 当前选中的项目目录条目（全局作用域 / 目录已被现查淘汰 → null）；匹配同走归一键（A-2/D-10）。
const activeProjectDir = computed(() =>
  skillScope.value.kind === 'project'
    ? projectDirs.value.find((d) => normalizeDirKey(d.path) === normalizeDirKey((skillScope.value as { kind: 'project'; path: string }).path)) ?? null
    : null,
);

// 作用域全集：全局 = userSkills（引擎快照 user-skill 子集 ∪ 磁盘直读兜底，dirName 同源挂载——
// R-1 起全局与项目同口径）；项目 = 目录 skills。开关键经 skillKey 取值（P2-3 键名口径：一律
// 目录名）。目录匹配同走归一键（A-2/D-10，与幽灵回退/activeProjectDir 同口径）。
const scopeItems = computed<Array<{ name: string; dirName?: string; description: string }>>(() =>
  skillScope.value.kind === 'global'
    ? userSkills.value
    : (projectDirs.value.find((d) => normalizeDirKey(d.path) === normalizeDirKey((skillScope.value as { path: string }).path))?.skills ?? []),
);

// P6（2026-11-29 ui-v2）：启用率微条（scopeEnabledRatio）/同步来源徽标（syncSourceBadge）/
// 首字母章（monogramOf）随总览卡一并移除——状态反馈收敛到按需状态条与分组头计数。

// 同名联动徽章判定（R-2 按作用域计数，计划 §3.3 口径）：名字出现于 ≥2 个「作用域」
// （'global' / `project:<path>`）的全集才徽章——单目录同名已由主进程去重，逐条计数会把
// 同目录两条同名误判为「跨作用域」。开关按 Skill 名全局生效（config.skillOverrides），
// 同名跨作用域必然联动——徽章只提示事实。
const dupSkillNames = computed(() => {
  const scopesByName = new Map<string, Set<string>>();
  const record = (name: string, scope: string) => {
    let set = scopesByName.get(name);
    if (!set) { set = new Set<string>(); scopesByName.set(name, set); }
    set.add(scope);
  };
  for (const s of userSkills.value) record(s.name, 'global');
  for (const dir of projectDirs.value) {
    for (const s of dir.skills) record(s.name, `project:${dir.path}`);
  }
  return new Set([...scopesByName].filter(([, set]) => set.size >= 2).map(([name]) => name));
});

// 分组头 meta 的已启用计数（零后端，按 skillOverrides 现值派生）。
// R-1：按 skillKey（目录名口径）与开关同键——旧 s.name 口径对 fm≠dir 条目读无效键，计数与
// 开关态相悖。P6：项目行 meta 收敛为目录名/会话数；projectEnabledCount 随双栏 rail 移除
// （双栏 rail 为 P6 ui-v2 单栏化前方案，已退场）。
const globalEnabledCount = computed(() => userSkills.value.filter((s) => isSkillEnabled(skillKey(s))).length);

// 全局作用域条目 = 引擎快照 user-skill 子集 ∪ ~/.claude/skills 磁盘直读兜底（P2a §2.2.5 经
// mergeGlobalUserSkills 合并去重）：引擎就绪（ready|empty）时挂 dirName 后按 (dirName ?? name)
// 小写键去重合并（磁盘补描述/补新条目）；引擎未就绪时磁盘直映（秒开可用、开关可操作）。
// R-1（review 2026-09-18 验收 §3 R-1）：dirName 挂载与映射槽同源——下游 skillKey（dirName ?? name）/
// 开关/统计/可见性过滤/D-1 全集统一到目录名口径；映射未命中（fm==dir 公共形态）skillKey 回退
// slash 名（与收口前行为一致）。
const userSkills = computed<CommandItem[]>(() => {
  const snapshot = commandStore.globalSnapshot;
  // 引擎 user-skill 子集（快照无目录名，merge 内经 attachUserSkillDirNames 挂载）；P2a：磁盘直读兜底经
  // mergeGlobalUserSkills 合并去重（引擎就绪去重合并 / 未就绪磁盘直映秒开）。
  const engineItems: CommandItem[] = snapshot
    ? snapshot.commands.filter((c) => c.origin === 'user-skill').slice().sort((a, b) => a.name.localeCompare(b.name))
        .map((c) => ({ name: c.name, description: c.description, source: 'sdk' as const }))
    : [];
  return mergeGlobalUserSkills(engineItems, userSkillsDisk.value, commandStore.userSkillDirNames, engineGlobalReady.value);
});
// P2a（2026-11-27 计划 §2.2.5）：SKILL_PROJECT_DIRS_GET 载荷 userSkillsDisk（~/.claude/skills 磁盘
// 直读完整条目）——引擎未就绪时经 mergeGlobalUserSkills 直映为可展示条目（秒开可用、开关可操作）。
const userSkillsDisk = ref<ProjectDirSkill[]>([]);

// P4：Skill 计数 → 侧栏导航徽标（桥接 settingsNavMeta）。探测中且磁盘兜底无数据时置 null
//（徽标隐藏，不显假 0）；就绪后随全集（引擎 user-skill ∪ 磁盘直读合并去重）实时重算。
watch([userSkills, skillProbePending], () => {
  settingsNavMeta.skillCount = skillProbePending.value && userSkillsDisk.value.length === 0
    ? null
    : userSkills.value.length;
}, { immediate: true });

// 开关语义：checked = 启用。启用 = 未禁用（键缺失或值非 'off' 均视为启用）；?. 防御存量存储缺键形态。
function isSkillEnabled(name: string): boolean {
  return store.config.skillOverrides?.[name] !== 'off';
}

// P2-3 键名口径（2026-09-18 Phase 0-2 实验裁决，单键定案）：引擎 skillOverrides 只认目录名
// （模型清单过滤与键入拦截都在目录名层，frontmatter 名键全链零效果）——开关键一律取目录名。
// 项目条目带 dirName（真实子目录名）；user-skill 快照项无该字段，回退 name（快照名=目录名公共形态）。
function skillKey(s: { name: string; dirName?: string }): string {
  return s.dirName ?? s.name;
}

// 拨开 → 删除该键（不落 'on' 残值，空配置在主进程不加 settings 键）；拨关 → 置 'off'。
// 整体替换对象触发 PERSISTED_FIELDS 快照比对 → 既有 700ms 防抖自动保存（卸载 flush 兜底）。
// B-2（review 2026-09-18 §3-11）：next 改 null 原型对象——旧展开字面量形态下 `next['__proto__']`
// 走 Object.prototype setter 静默 no-op（该名 skill 开关无效）；null 原型让赋值/删除都落在自有
// 属性语义（saveConfig 的 JSON 往返归一为普通对象，IPC 安全）。
function setSkillEnabled(name: string, enabled: boolean): void {
  const next: Record<string, 'off'> = Object.assign(Object.create(null), store.config.skillOverrides ?? {});
  if (enabled) delete next[name];
  else next[name] = 'off';
  store.config.skillOverrides = next;
}

// P6 ui-v2 单栏化前的双栏方案起项目条目非 SdkCommand，按结构最小宽度取 { name, dirName? }（开关只消费开关键 skillKey，
// 按目录名全局生效——键名口径见 skillKey 注释）。P6（H4-03）：切换附页内 toast 反馈——同名
// Skill 跨作用域联动，新会话生效（字面全文件恰 1 次，仅挂本 change handler；原生 disabled
// checkbox 不发 change，门控天然防误弹）。
function handleSkillToggle(skill: { name: string; dirName?: string }, e: Event): void {
  const enabled = (e.target as HTMLInputElement).checked;
  setSkillEnabled(skillKey(skill), enabled);
  showToast(`『${skill.name}』已${enabled ? '启用' : '禁用'}（同名 Skill 跨作用域联动，新会话生效）`);
}

// ── P6：Skill 详情弹窗状态（z-row-item 行主体点击打开；Teleport 到 body）──────────────
const skillDetail = ref<{ name: string; dirName?: string; description: string } | null>(null);
function openSkillDetail(skill: { name: string; dirName?: string; description: string }): void {
  skillDetail.value = skill;
}
function closeSkillDetail(): void {
  skillDetail.value = null;
}
// F1（验收 P3-1）：Esc 关闭 + 监听随开关联动挂卸 + 卸载兜底清理（1:1 仿 cliDiag 弹窗形态）。
function onSkillDetailKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') closeSkillDetail();
}

watch(skillDetail, (open) => {
  if (open) window.addEventListener('keydown', onSkillDetailKeydown);
  else window.removeEventListener('keydown', onSkillDetailKeydown);
});

onUnmounted(() => {
  window.removeEventListener('keydown', onSkillDetailKeydown);
});

// F1（验收 P3-1）：切 tab 收起详情弹窗（Teleport 弹窗不跨 tab 残留）。必须为独立 watch——不可
// 并入上方主 watch(activeTab)：其 immediate 首拍在 setup 期同步执行，早于本块 const 声明（TDZ）。
watch(activeTab, () => {
  skillDetail.value = null;
});

// 纯前端过滤：搜索（名称+描述，大小写不敏感）× 状态 chips（全部/已启用/已禁用）——作用于当前作用域。
const visibleSkills = computed(() => {
  const q = skillSearch.value.trim().toLowerCase();
  return scopeItems.value.filter((s) => {
    const enabled = isSkillEnabled(skillKey(s));
    const matchQuery = !q || `${s.name} ${s.description}`.toLowerCase().includes(q);
    const matchFilter = skillFilter.value === 'all' || (skillFilter.value === 'on' ? enabled : !enabled);
    return matchQuery && matchFilter;
  });
});

// 右栏标题路径：全局 = ~/.claude/skills；项目 = <path>\.claude\skills（引擎加载 project skill 的同款目录约定）。
const scopePathText = computed(() =>
  skillScope.value.kind === 'global'
    ? '~/.claude/skills'
    : `${activeProjectDir.value?.path ?? ''}\\.claude\\skills`,
);

// C-8（review 2026-09-18 §3-10）：stale 提示臂与 snapshotAgeText 已删——globalSnapshot 的写入者
// （setGlobalFallback 只产 ready/empty；load() 回填只产 loading/degraded/cache 副本）不产 stale，
// 该臂不可达；stale 仅存在于 per-session 快照（commands-get 指纹比对），不在本页数据链上。

// B-1（review 2026-09-18）：degraded/error 态显式重试入口。
// P1-2（fix-r1 round-001）：改走 handleGlobalSkillRefresh——原 ensureGlobalSnapshot 被 60s 节流与
// globalFallback 非空守卫双重封死（探测失败后点击无效）；refreshGlobalCommands 无条件中止卡死
// 探针并重启，并发 bypassCache 重拉磁盘目录。重复触发由按钮 :disabled="commandStore.globalRefreshing"
// 承担（函数名保留，tdd-skill-probe-retry ⑦ 接线零破坏）。
function retryGlobalSnapshot(): void {
  void handleGlobalSkillRefresh();
}

// D-1（review 2026-09-18 §3-3）+ R-1：死键识别——键 ∈ skillOverrides 但 ∉（全局 userSkills 经
// skillKey 的键集（目录名口径，含 dirName——收口前写入的无效 fm 名键不再被误认有效，可被标出
// 清理）∪ 当前已枚举项目目录 skills 的 skillKey 全集）者列为「疑似失效」；未挂载项目目录的键
// 不在全集、也会被列出（防误删由清理入口的确认步骤兜底），不做自动清理。
const staleSkillKeys = computed<string[]>(() => {
  // X-1（2026-09-19 独立评审 §2）：三「假失效」窗口（快照非 ready / 目录 pending / 目录 error /
  // 映射未就绪）下已知全集不完整——恒返回 []（skill-stale-row 的 v-if 长度判定与
  // cleanupStaleSkillKeys 同以此为一道闸门），防确认弹窗诱导误删有效禁用键。
  if (!isStaleKeyScanReady({
    snapshotStatus: commandStore.globalSnapshot?.status,
    projectDirsPending: projectDirsPending.value,
    projectDirsError: projectDirsError.value,
    userSkillDirNamesReady: userSkillDirNamesReady.value,
  })) return [];
  const dirKeys: string[] = [];
  for (const dir of projectDirs.value) {
    for (const s of dir.skills) dirKeys.push(skillKey(s));
  }
  return findStaleSkillKeys(store.config.skillOverrides, userSkills.value.map((s) => skillKey(s)), dirKeys);
});

// D-1 清理写路径：requestConfirm 确认后逐键 delete、整体替换触发自动保存（与开关拨动同链落盘）。
async function cleanupStaleSkillKeys(): Promise<void> {
  const keys = staleSkillKeys.value;
  if (keys.length === 0) return;
  const ok = await interactionStore.requestConfirm({
    title: '清理失效 Skill 开关键',
    message: `以下 ${keys.length} 个开关键不属于当前可见的任何 Skill（对应 Skill 可能已删除或改名）：${keys.join('、')}。确认从配置移除？`,
    confirmText: '清理',
    cancelText: '取消',
    danger: false,
  });
  if (!ok) return;
  const next: Record<string, 'off'> = { ...(store.config.skillOverrides ?? {}) };
  for (const k of keys) delete next[k];
  store.config.skillOverrides = next;
}

// ── 网页访问（局域网）（P5，docs/plans/2026-10-20-web-access-plan.md §3-P5）────────────
// 三个配置字段（enabled/port/allowedHosts）经 writable computed 直写 store.config.webAccess
//（整体替换对象 → 纯 JSON 形状，saveConfig 的 JSON 往返脱代理兼容），纳入 PERSISTED_FIELDS
// 走既有自动保存链；主进程保存落地前 sync 即时启停。状态卡数据 = webAccessGetInfo()。
// 缺失/非法兜底：读侧 `?.` + 默认值（渲染期零副作用写），写侧整体替换确保键恒为合法对象。
const webAccessInfo = ref<WebAccessInfoView | null>(null);
const webAccessInfoError = ref<string | null>(null);
// 「显示」切换：本地组件态持明文（来自 getInfo），重生成后复位隐藏（令牌卫生）。
const showWebAccessToken = ref(false);

async function refreshWebAccessInfo(): Promise<void> {
  try {
    webAccessInfo.value = await window.claudeLink.webAccessGetInfo();
    webAccessInfoError.value = null;
  } catch (e) {
    // 状态获取失败不崩页：保留旧数据 + 独立错误行提示。
    webAccessInfoError.value = e instanceof Error ? e.message : '网页访问状态获取失败';
  }
  // P4：运行态同步侧栏导航绿点（桥接 settingsNavMeta；侧栏「网页访问」项消费）。
  settingsNavMeta.webAccessRunning = webAccessInfo.value?.status?.state === 'running';
}

// 写基准：以当前值（缺失回落默认）展开，调用方叠加补丁后整体替换。
function waRaw(): WebAccessConfig {
  return {
    enabled: store.config.webAccess?.enabled ?? false,
    port: store.config.webAccess?.port ?? WEB_ACCESS_DEFAULT_PORT,
    allowedHosts: store.config.webAccess?.allowedHosts ?? [],
  };
}

// 启用开关：写后由快照 watch 触发自动保存（700ms 防抖）→ 主进程保存落地前 sync 即时启停。
const waEnabled = computed({
  get: () => store.config.webAccess?.enabled ?? false,
  set: (enabled: boolean) => {
    store.config.webAccess = sanitizeWebAccessConfig({ ...waRaw(), enabled });
  },
});

// 端口：输入中不做归一（避免逐键把中间态夹回 8790 干扰输入），失焦时夹取。
const waPort = computed({
  get: () => store.config.webAccess?.port ?? WEB_ACCESS_DEFAULT_PORT,
  set: (port: number) => {
    store.config.webAccess = { ...waRaw(), port };
  },
});
// 失焦夹取：非有限整数/越界（<1024 或 >65535）回落 8790，与主进程 sanitize 同源。
function clampWaPort(): void {
  store.config.webAccess = sanitizeWebAccessConfig(waRaw());
}

// Host 白名单：文本框逗号（半/全角）分隔 ⇄ string[]；输入中仅做拆分剔除空段，
// 失焦时走同一 sanitize 归一（小写化/去重/上限 8 条）。
const waAllowedHostsText = computed({
  get: () => (store.config.webAccess?.allowedHosts ?? []).join(', '),
  set: (text: string) => {
    const allowedHosts = text
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    store.config.webAccess = { ...waRaw(), allowedHosts };
  },
});
function normalizeWaAllowedHosts(): void {
  store.config.webAccess = sanitizeWebAccessConfig(waRaw());
}

// 保存完成即刷新状态卡（含投影失败——配置已落 store，sync 已按新值执行）。
watch(saveStatus, (status) => {
  if (status === 'saved' || status === 'projection-failed') void refreshWebAccessInfo();
});

// 状态卡三态收窄（模板不做联合类型收窄，vue-tsc 稳妥）：running/error 各自取出带判别字段的
// 具体成员，off/空态走兜底分支。
const waRunning = computed(() =>
  webAccessInfo.value?.status?.state === 'running' ? webAccessInfo.value.status : null,
);
const waStatusError = computed(() =>
  webAccessInfo.value?.status?.state === 'error' ? webAccessInfo.value.status : null,
);

// 令牌掩码：前 4 + **** + 后 4（≤8 字符整体打码；正常 32 字符令牌不触该分支）。
function maskWebAccessToken(token: string): string {
  if (token.length <= 8) return '****';
  return `${token.slice(0, 4)}****${token.slice(-4)}`;
}

// 重新生成令牌：渲染层 requestConfirm 本地二次确认（不经主进程）→ 重生成（主进程同时踢掉
// 全部已认证网页连接）→ 刷新状态卡（新令牌/新 URL/新二维码）。
async function regenerateWebAccessToken(): Promise<void> {
  const ok = await interactionStore.requestConfirm({
    title: '重新生成网页访问令牌',
    message: '重新生成后旧令牌立即失效，所有已连接的网页端将被断开，需用新令牌重新登录。确认重新生成？',
    confirmText: '重新生成',
    cancelText: '取消',
    danger: true,
  });
  if (!ok) return;
  try {
    await window.claudeLink.webAccessRegenerateToken();
    showToast('网页访问令牌已重新生成，网页端需用新令牌重新登录');
  } catch (e) {
    showToast(e instanceof Error ? e.message : '令牌重新生成失败', 'error');
  }
  showWebAccessToken.value = false;
  await refreshWebAccessInfo();
}

// 复制链接：桌面端交主进程 webAccess:copyLink 落主机剪贴板（通道内做 URL 白名单校验）；
// D3-1（2026-11-15 eight-issues）：网页端不再经 IPC 写桌面主机剪贴板（对网页用户不可达且等于
// 假报成功）——走 utils/clipboard.ts 既有降级链（浏览器 clipboard API → execCommand，
// 失败返回 false），失败 toast 给「请手动选择地址栏复制」指引。
async function copyWebAccessLink(): Promise<void> {
  const url = webAccessInfo.value?.urls?.[0];
  if (!url) return;
  if (isWebRuntime) {
    const ok = await copyTextToClipboard(url);
    showToast(ok ? '连接链接已复制到剪贴板' : '复制失败，请手动选择地址栏复制', ok ? undefined : 'error');
    return;
  }
  try {
    await window.claudeLink.webAccessCopyLink(url);
    showToast('连接链接已复制到剪贴板');
  } catch (e) {
    showToast(e instanceof Error ? e.message : '复制失败', 'error');
  }
}

// 关于 tab：版本展示 + 应用内检查更新（消费全局 update-store——订阅单主化见 store 头注释，
// 本页不再直接订阅更新广播通道，removeAllListeners 互踩点已消除）。
const updateStore = useUpdateStore();


const updateStatus = computed<AppUpdateState['status']>(() => updateStore.status);

// R1：按钮常可点——仅 installing 禁用（dev 的 unavailable 也可点，点击后状态文案自解释；
// checking/available/downloading 的重入由主进程守卫兜底，pending 防抖由 store.check 兜底）。
const aboutCheckEnabled = computed(() => updateStore.status !== 'installing');

const updateStatusText = computed(() => {
  switch (updateStatus.value) {
    case 'unavailable': return '开发模式下不可用（打包构建后可检查更新）';
    case 'checking': return '正在检查…';
    case 'available': return `发现新版本 v${updateStore.state.newVersion ?? ''}，准备下载…`;
    case 'downloading': {
      const p = updateStore.state.progress;
      return p ? `正在下载 ${p.percent}%（${Math.round(p.transferred / 1048576)}/${Math.round(p.total / 1048576)} MB）` : '正在下载…';
    }
    case 'downloaded': return `新版本 v${updateStore.state.newVersion ?? ''} 已就绪，点击「重启更新」安装`;
    case 'installing': return '正在重启安装…';
    case 'error': return `失败：${updateStore.state.error ?? '未知错误'}`;
    case 'latest': return '已是最新版本';
    default: return '点击按钮检查 GitHub 上的最新版本';
  }
});

function runCheckForUpdate(): void {
  void updateStore.check();
}

function runInstallUpdate(): void {
  void updateStore.install();
}

// 扉页静态文案（2026-09-29 A 案）。
const ABOUT_TAGLINE = '基于 Electron 的 Claude Code 桌面客户端——调用本机 CLI，经 Claude Agent SDK 建立原生会话。';
// 三个 URL 与主进程 modules/app-updater.ts 的 GITHUB_OWNER/REPO 同源（主进程模块不可被 renderer import，静态重复）。
const ABOUT_LINKS = {
  repo: 'https://github.com/ChenWolr/Claude-Link',
  releases: 'https://github.com/ChenWolr/Claude-Link/releases',
  license: 'https://github.com/ChenWolr/Claude-Link#license',
} as const;

// 更新舞台图标章色调（纯展示映射）：八态 → 六色调。
const updateStageTone = computed(() => {
  switch (updateStatus.value) {
    case 'unavailable': return 'warn';
    case 'checking': case 'installing': case 'downloading': return 'busy';
    case 'latest': return 'ok';
    case 'available': case 'downloaded': return 'new';
    case 'error': return 'fail';
    default: return 'idle';
  }
});

// ── P4（ui-v2 round-001）：CLI 诊断弹窗 ─────────────────────────────────────
// 旧页面顶 CLI 横幅 / 存储目录 details / 原生 settings 诊断 details 三块整体迁入本弹窗
//（裁决 D4：regression-tests.ts 断言的警示文案与诊断链路逐字保留）。开关单源在
// use-settings-nav-bridge（侧栏底部 CLI 状态胶囊写，本页读）。关闭三路：遮罩点击 / 关闭钮 /
// Esc；Esc 监听随开关联动挂卸 + 组件卸载兜底清理；离开设置页时随手复位（侧栏胶囊下次
// 点击重新打开，不留陈旧开态）。
function closeCliDiag(): void {
  cliDiagModalOpen.value = false;
}

function onCliDiagKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') closeCliDiag();
}

watch(cliDiagModalOpen, (open) => {
  if (open) window.addEventListener('keydown', onCliDiagKeydown);
  else window.removeEventListener('keydown', onCliDiagKeydown);
});

onUnmounted(() => {
  window.removeEventListener('keydown', onCliDiagKeydown);
});

// 重新检测：CLI 探测 + 原生 settings 诊断一并刷新（detectingCli 在途由按钮 :disabled 防重入）。
async function reDetectCli(): Promise<void> {
  if (store.detectingCli) return;
  await store.detectCli();
  await refreshNativeSettingsDiagnostic(store.config.workingDirectory);
}
</script>

<template>
  <section class="settings">
    <!-- P4（ui-v2）：ZCode 内嵌圆角舞台——顶栏已随路由隐藏（AppLayout），返回/导航由侧栏
         设置导航承担；舞台底色 panel-soft + 14px 圆角（1:1 对齐原型 settings-frame）。 -->
    <div class="settings-frame" :class="{ 'is-conn-layout': activeTab === 'connection' }">
      <div class="settings-frame__scroll" :class="{ 'is-conn-layout': activeTab === 'connection' }">
        <div class="settings-col" :class="{ 'is-conn-layout': activeTab === 'connection' }">
          <div v-if="toast" :class="['toast', `toast--${toastType}`]">{{ toast }}</div>
          <div v-if="store.error && !toast" class="toast toast--error">{{ store.error }}</div>

          <!-- 高级 JSON 编辑器已随多供应商化移除（连接配置由供应商库维护；
               config.advancedJson 仍承载全局 permissions/hooks/env，暂无 UI 维护入口）-->

          <!-- 连接：页头 + 供应商/模型可选项库（列表 + 详情复合面板，内部滚动；测试在模型行内） -->
          <div v-show="activeTab === 'connection'" role="tabpanel" aria-labelledby="cfg-tab-connection" class="conn-panel">
            <div class="settings-page-head">
              <div>
                <h2 class="settings-page-head__title">连接</h2>
                <p class="settings-page-head__sub">设置页只维护可选的供应商与模型</p>
              </div>
            </div>
            <div class="wb-connection">
              <ProviderManager />
            </div>
          </div>

        <!-- 行为：ZCode 卡片行版式（P8 ui-v2，原型 renderBehaviorTab 区域 1:1）。
             8 字段顺序/文案/钳制与 5 引擎免费翻译卡严格保留（G3-04 防倒退钉不放松）。 -->
        <div v-show="activeTab === 'behavior'" role="tabpanel" aria-labelledby="cfg-tab-behavior" class="solo-card">
          <div class="mscroll">
            <div class="behavior-zcode">
              <h3 class="section-title">行为</h3>
              <p class="z-page-sub">所有调整即时生效</p>
              <div class="z-card">
                <div class="z-row">
                  <div class="z-row__main">
                    <span class="z-row__title">最大轮次</span>
                    <span class="z-row__desc">单次会话最大工具调用轮数（<code>--max-turns</code>）。</span>
                  </div>
                  <input v-model.number="store.config.maxTurns" class="z-input-num" type="number" min="1" @blur="clampMaxTurns" />
                </div>
                <div class="z-row field field--toggle">
                  <div class="z-row__main">
                    <span class="z-row__title">开启队列任务</span>
                    <span class="z-row__desc">开启后：回复生成中可在会话框继续输入并发送，消息与附件自动加入队列，当前回复结束后按下方间隔自动逐个执行。关闭后：回复生成中禁止发送，队列不自动执行；重新开启后点「恢复」/「立即执行」或完成一次会话可重新调度。</span>
                  </div>
                  <input v-model="store.config.queueEnabled" type="checkbox" class="z-switch" />
                </div>
                <div class="z-row">
                  <div class="z-row__main">
                    <span class="z-row__title">队列任务间隔（分钟）</span>
                    <span class="z-row__desc">回复结束 / 上一队列任务完成后，等待多少分钟执行下一个队列任务。手填 1-60，最低 1 分钟。</span>
                  </div>
                  <input
                    v-model.number="store.config.taskDelayMinutes"
                    class="z-input-num"
                    type="number"
                    min="1"
                    max="60"
                    @blur="clampTaskDelayMinutes"
                  />
                </div>
                <div class="z-row">
                  <div class="z-row__main">
                    <span class="z-row__title">默认思考强度</span>
                    <span class="z-row__desc">新会话默认档；「工作流」档成本最高（Beta）。会话内可单独调整。</span>
                  </div>
                  <select class="z-select" :value="store.config.defaultThinkingLevel" @change="handleThinkingLevelChange">
                    <option value="low">低</option>
                    <option value="medium">中</option>
                    <option value="high">高</option>
                    <option value="xhigh">超高</option>
                    <option value="max">极限</option>
                    <option value="ultracode">工作流</option>
                  </select>
                </div>
                <div class="z-row">
                  <div class="z-row__main">
                    <span class="z-row__title">默认权限</span>
                    <span class="z-row__desc">新会话默认档；会话内可单独调整。</span>
                  </div>
                  <select class="z-select" :value="store.config.permissionMode" @change="handlePermissionModeChange">
                    <option value="default">默认模式</option>
                    <option value="plan">规划模式</option>
                    <option value="acceptEdits">代理模式</option>
                    <option value="bypassPermissions">自动模式</option>
                  </select>
                </div>
                <div class="z-row field field--toggle">
                  <div class="z-row__main">
                    <span class="z-row__title">离开会话后通知</span>
                    <span class="z-row__desc">窗口失焦时，任务完成/网络中断弹系统通知并闪烁任务栏。若不弹横幅，请检查 Windows 设置 → 系统 → 通知 → Claude Link 的『显示通知横幅』与专注助手。</span>
                  </div>
                  <input v-model="store.config.notifyOnLeave" type="checkbox" class="z-switch" />
                </div>
                <div class="z-row field field--toggle">
                  <div class="z-row__main">
                    <span class="z-row__title">后台运行</span>
                    <span class="z-row__desc">开启后托盘图标常驻右下角；关闭窗口最小化到托盘，右键托盘「退出」才结束程序。</span>
                  </div>
                  <input v-model="store.config.minimizeToTray" type="checkbox" class="z-switch" />
                </div>
                <!-- B10（D11-F1）：README「可关闭」承诺的 UI 入口——开关直写既有配置字段
                     autoRetryReasoningReplay（默认开），经 PERSISTED_FIELDS 自动保存链落盘；
                     主进程韧性层每次回合终态点读 getConfig()，保存后对后续错误即时生效。 -->
                <div class="z-row field field--toggle">
                  <div class="z-row__main">
                    <span class="z-row__title">上游错误自动重试</span>
                    <span class="z-row__desc">命中 reasoning_replay 等上游错误时自动原样重试一次；关闭后不再自动重发，仅提示错误。</span>
                  </div>
                  <input v-model="store.config.autoRetryReasoningReplay" type="checkbox" class="z-switch" />
                </div>
                <!-- A3（2026-12-05 七项修复）：子 Agent 默认后台运行开关（默认开）——开关直写既有配置
                     字段 subagentAlwaysBackground，经 PERSISTED_FIELDS 自动保存链落盘；开启时主进程
                     解锁后台任务注入并挂 PreToolUse 自动后台化，关闭时完整恢复旧行为。第 9 项追加，
                     前 8 项顺序零变动（护 tdd-config-core-g1-g5 / tdd-ui-v2-p8）。 -->
                <div class="z-row field field--toggle">
                  <div class="z-row__main">
                    <span class="z-row__title">子 Agent 默认后台运行</span>
                    <span class="z-row__desc">开启后，模型派生的子 Agent 自动在后台异步并发运行，不阻塞当前对话输入；关闭后恢复默认同步行为。</span>
                  </div>
                  <input v-model="store.config.subagentAlwaysBackground" type="checkbox" class="z-switch" />
                </div>
              </div>

              <!-- 翻译引擎（2026-11-20 第三轮 R6 p5b，01 §5.6.1）：引擎列表编辑 + 一键探测；
                   编辑走 700ms 防抖自动保存链。P8：外层卡片化（z-card），内部行结构原样。 -->
              <div class="z-card tr-eng-section">
                <div class="z-card__head">
                  <span>翻译引擎</span>
                  <span class="z-card__head-note">免费网页翻译 · 失败自动降级</span>
                </div>

              <!-- 引擎列表：每行 = 启用开关 + 中文名 + 首位「优先」标识 + 上移/下移。
                   2026-11-22 扩容批次 p6/W5：添加入口整块与删除按钮随注册/付费层
                   （付费官方引擎）与模板引擎整链移除——出厂种子条目可禁不可删（保零配置回退线）。
                   p7/W4：useProxy 勾选随 google-gtx 剔除删除（kind 收窄后是对已删成员的比较；
                   useProxy 字段与 sanitize 透传保留——机械休眠面评审 P3-7）。
                   p8：出站代理输入随 P1-B 代理面回撤整链拆除（出站代理仅剩 env > 系统代理链）。
                   2026-12-01 五项增强批次 P2：endpoint 覆盖输入随「5 引擎固定官方域 + sanitize
                   统一剥离存量脏值」整节点拆除（bing-web 域名恒 cn.bing.com 出厂装配）。 -->
              <div class="tr-eng-list">
                <div v-for="(engine, index) in trEnginesSorted" :key="engine.id" class="tr-eng-row">
                  <label class="tr-eng-switch" :title="engine.enabled ? '已启用（点击禁用）' : '已禁用（点击启用）'">
                    <input v-model="engine.enabled" type="checkbox" />
                    <span>{{ engine.enabled ? '启用' : '禁用' }}</span>
                  </label>
                  <span class="tr-eng-name">{{ translationKindName(engine.kind) }}</span>
                  <span v-if="engine.order === 0" class="tr-eng-first">优先</span>
                  <span class="tr-eng-actions">
                    <button type="button" class="tr-eng-btn" :disabled="index === 0" aria-label="上移" title="上移（提高优先级）" @click="moveTranslationEngine(index, -1)">↑</button>
                    <button type="button" class="tr-eng-btn" :disabled="index === trEnginesSorted.length - 1" aria-label="下移" title="下移（降低优先级）" @click="moveTranslationEngine(index, 1)">↓</button>
                  </span>
                </div>
              </div>

              <!-- 一键探测：结果表每行 = 绿/红圆点 + 引擎名 + latencyMs + error 摘要（禁用引擎不出行）；
                   按结果应用 = 可用引擎按延迟升序重排 order 落盘（失败引擎保序殿后、不自动禁用）。 -->
              <div class="tr-probe-row">
                <button type="button" class="test-btn" :disabled="trProbePending || trApplyPending" @click="runTranslationProbe(false)">
                  <span v-if="trProbePending" class="tr-probe-spinner" aria-hidden="true" />
                  {{ trProbePending ? '检测中…' : '检查连通性' }}
                </button>
                <button type="button" class="test-btn" :disabled="trProbePending || trApplyPending || !trProbeResult" @click="runTranslationProbe(true)">
                  <span v-if="trApplyPending" class="tr-probe-spinner" aria-hidden="true" />
                  {{ trApplyPending ? '应用中…' : '按结果应用' }}
                </button>
                <span class="tr-eng-note">检测失败可能是暂时网络问题；应用只重排顺序，不会自动禁用任何引擎。</span>
              </div>
              <div v-if="trProbeResult" class="tr-probe-result" data-testid="translate-probe-result">
                <div v-for="row in trProbeResult.engines" :key="row.id" class="tr-probe-line">
                  <span :class="['tr-probe-dot', row.ok ? 'ok' : 'fail']" aria-hidden="true" />
                  <span class="tr-probe-name">{{ translationKindName(row.kind) }}</span>
                  <span v-if="row.ok" class="tr-probe-latency">{{ row.latencyMs }} ms</span>
                  <span v-else class="tr-probe-error" :title="row.error">{{ row.error }}</span>
                </div>
                <p v-if="trProbeResult.appliedOrder" class="tr-probe-applied">已按检测结果重排引擎优先级并保存。</p>
              </div>

              <!-- 2026-11-22 扩容批次 p6/W5：模板编辑区与付费引擎凭据表单已随注册/付费层整链
                   移除（评审 P1-4 条 3/条 5；出卷清单 EX-P6-3/EX-P6-4 结构钉承载删净面）。 -->
              </div>
            </div>
          </div>
        </div>

        <!-- 外观：ZCode 卡片版式（P8 ui-v2，原型 renderAppearanceTab 区域 1:1）——
             ThemeSelector 色板网格 + 三档分段字号（seg radiogroup，恢复 G3-03 契约形态：
             label 隐式激活 bug 消除、方向键可选、端点停）。applyTheme 14 变量完整同步不放松。 -->
        <div v-show="activeTab === 'appearance'" role="tabpanel" aria-labelledby="cfg-tab-appearance" class="solo-card">
          <div class="mscroll">
            <div class="appearance-zcode">
              <h3 class="section-title">外观</h3>
              <p class="z-page-sub">切换主题色板与全局字号即时生效</p>
              <div class="z-card">
                <div class="appearance-theme-row">
                  <ThemeSelector :selected-id="store.config.themePaletteId" @select="handleThemeSelect" />
                </div>
                <div class="z-row appearance-font-row">
                  <div class="z-row__main">
                    <span id="cfg-font-scale-label" class="field-label">字号</span>
                    <span class="z-row__desc">小/中/大三档，全局缩放所有文字与间距，切换即时生效。</span>
                  </div>
                  <div class="font-seg" role="radiogroup" aria-labelledby="cfg-font-scale-label" @keydown="onFontScaleKeydown">
                    <button
                      v-for="opt in FONT_SCALE_OPTIONS"
                      :key="opt.value"
                      type="button"
                      class="font-seg__opt"
                      :class="{ 'font-seg__opt--active': store.config.fontScale === opt.value }"
                      role="radio"
                      :aria-checked="store.config.fontScale === opt.value"
                      :tabindex="store.config.fontScale === opt.value ? 0 : -1"
                      @click="selectFontScale(opt.value)"
                    >{{ opt.label }}</button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- IM：平台导航双栏（BridgeSettings 自管加载与状态订阅，v-show 保持常挂不重置扫码链） -->
        <div v-show="activeTab === 'im'" role="tabpanel" aria-labelledby="cfg-tab-im" class="solo-card">
          <BridgeSettings ref="bridgeSettingsRef" />
        </div>

        <!-- Skill：Option A v2 ZCode 单栏统一重构（2026-11-29 P6，视觉与交互唯一基准
             docs/prototypes/ui-five-points-2026-11-29/option-a-zcode-native-v2.html renderSkillTab）。
             旧嵌套双栏（.skill-md-body 左 rail/右 main）、统计三卡、「已启用 X/Y」启用率微条、
             同步来源徽标、自动同步开关（.skill-sync-bar）、「立即刷新/重新枚举」双按钮与
             「＋ 添加目录 / ＋ 添加项目目录」入口全部移除；自动同步已彻底停用——目录磁盘变更
             不再自动触发后台 CLI 引擎重探（src/main/index.ts triggerGlobalProbe 无条件跳过），
             刷新只经本页单作用域手动「刷新」钮与会话开启时探测。
             全局与项目作用域共用同一套单栏结构：z-toolbar（作用域下拉 + 搜索）→ 按需状态条 →
             z-group-head（作用域名 + 数量 + 三态筛选 + 唯一刷新钮）→ z-resource-list 单列行。
             数据/安全链原样保留：ensureProjectDirs 代际守卫 + userSkillDirNames 映射槽 + 超时三元
             分化、mergeGlobalUserSkills、isActiveScopePending、幽灵回退、staleSkillKeys 清理、
             跨作用域同名联动；行点击开详情弹窗（Teleport），行内开关 @click.stop 不误弹。 -->
        <div v-show="activeTab === 'skill'" role="tabpanel" aria-labelledby="cfg-tab-skill" class="solo-card">
          <div class="skill-zcode" data-testid="skill-manage-section">
            <div class="settings-page-head">
              <div>
                <h2 class="settings-page-head__title">Skill</h2>
                <p class="settings-page-head__sub">管理全局与项目 Skill 的启停（仅影响新会话）</p>
              </div>
            </div>

            <!-- 工具栏（全局/项目同一套）：左=作用域下拉（全局 Skill + 自动发现项目目录，底部来源说明）
                 右=搜索框。原型 z-toolbar/z-scope-*/z-search 1:1。 -->
            <div class="z-toolbar">
              <div ref="skillScopeWrapRef" class="z-scope-wrap">
                <button
                  type="button"
                  class="z-scope-trigger"
                  data-testid="skill-scope-trigger"
                  aria-label="切换 Skill 作用域"
                  :aria-expanded="skillScopeMenuOpen ? 'true' : 'false'"
                  @click="toggleSkillScopeMenu"
                >
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <template v-if="skillScope.kind === 'global'"><circle cx="12" cy="12" r="10" /><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20M2 12h20" /></template>
                    <template v-else><path d="M3 6l2-2h5l2 2h9v12H3z" /></template>
                  </svg>
                  <span>{{ skillScope.kind === 'global' ? '全局' : '项目' }}</span>
                  <span class="sep">·</span>
                  <span class="z-scope-current">{{ skillScope.kind === 'global' ? '~/.claude/skills' : activeProjectDir?.name ?? '…' }}</span>
                  <svg class="z-scope-caret" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
                </button>
                <div v-if="skillScopeMenuOpen" class="z-scope-menu" role="menu" aria-label="Skill 作用域清单">
                  <div class="pop-head">用户级</div>
                  <button
                    type="button"
                    :class="['z-scope-opt', { 'z-scope-opt--active': skillScope.kind === 'global' }]"
                    role="menuitem"
                    @click="skillScope = { kind: 'global' }"
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M2 12h20" /></svg>
                    <div class="z-scope-opt__info">
                      <span class="z-scope-opt__name">全局 Skill</span>
                      <span class="z-scope-opt__path">~/.claude/skills</span>
                    </div>
                    <span class="z-scope-opt__cnt">{{ userSkills.length }}</span>
                  </button>
                  <div class="pop-head z-scope-pop-gap">项目工作区（自动发现）</div>
                  <button
                    v-for="dir in projectDirs"
                    :key="dir.path"
                    type="button"
                    :class="['z-scope-opt', { 'z-scope-opt--active': skillScope.kind === 'project' && normalizeDirKey(skillScope.path) === normalizeDirKey(dir.path) }]"
                    role="menuitem"
                    :title="dir.path"
                    @click="skillScope = { kind: 'project', path: dir.path }"
                  >
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6l2-2h5l2 2h9v12H3z" /></svg>
                    <div class="z-scope-opt__info">
                      <span class="z-scope-opt__name">{{ dir.name }}<span v-if="dir.isDefault" class="z-scope-opt__default">默认</span></span>
                      <span class="z-scope-opt__path">{{ dir.path }}</span>
                    </div>
                    <span class="z-scope-opt__cnt">{{ dir.skills.length }} · {{ dir.sessionCount }} 会话</span>
                  </button>
                  <div class="z-scope-menu__foot">目录自动来自最近工作区、会话工作目录与默认工作区；已删除的目录不再显示。</div>
                </div>
              </div>
              <div class="z-search-wrap">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
                <input
                  v-model="skillSearch"
                  class="z-search"
                  data-testid="skill-search"
                  type="search"
                  placeholder="搜索 Skill 名称或描述…"
                  aria-label="搜索 Skill"
                />
              </div>
            </div>

            <!-- 按需状态条（正常态零噪音）：目录 pending / 目录 error / 用户根超时三态（两源独立，
                 C-5/Y-1/Z-1 语义原样）；全局作用域另有引擎探测占位与 degraded/error 重试（B-1）。 -->
            <div v-if="projectDirsPending" class="skill-md-rail__status" role="status">项目目录读取中…</div>
            <div v-else-if="projectDirsError" class="skill-md-rail__status skill-md-rail__status--error" role="alert">
              <span class="skill-md-rail__status-text">{{ projectDirsError }}</span>
              <button type="button" class="skill-md-rail__status-retry" @click="ensureProjectDirs()">重试</button>
            </div>
            <div v-else-if="userDirNamesTimedOut" class="skill-md-rail__status skill-md-rail__status--warn" role="status">
              <span class="skill-md-rail__status-text">{{ userSkillDirNamesReady ? '用户级 Skill 键名映射读取超时，正在使用上次成功读取的映射' : '用户级 Skill 键名映射读取超时，全局开关暂不可用' }}</span>
              <button type="button" class="skill-md-rail__status-retry" @click="ensureProjectDirs()">重试</button>
            </div>
            <template v-if="skillScope.kind === 'global'">
              <div v-if="skillProbePending" class="snap-status snap-status--neutral" role="status">
                <template v-if="userSkillsDisk.length > 0">本地磁盘直读（引擎后台同步中…）</template>
                <template v-else>正在从 Claude Code 引擎探测全局 Skill…</template>
              </div>
              <!-- 首臂 skillProbePending（computed）不向 vue-tsc 传递非空收窄，后续臂用 ?. 取值
                   （实际不可达 null：这些臂仅在 skillProbePending=false 即快照非空时求值） -->
              <div
                v-else-if="commandStore.globalSnapshot?.status === 'degraded' || commandStore.globalSnapshot?.status === 'error'"
                class="snap-status"
                role="status"
              >
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                  <path d="M12 9v4"></path><path d="M12 17h.01"></path><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"></path>
                </svg>
                <span>{{ commandStore.globalSnapshot?.error || '命令读取异常，可继续输入或发送' }}</span>
                <button type="button" class="snap-status__retry" :disabled="commandStore.globalRefreshing" @click="retryGlobalSnapshot">重试引擎探测</button>
              </div>
            </template>

            <!-- 列表头（全局/项目同一套）：左=作用域色点 + 名称 + 数量（列表匹配数）+ 全局手动刷新
                 轻量 +delta（仅 globalSkillDelta > 0 时）+ 当前作用域计数 meta；右=三态筛选 + 唯一
                 单作用域手动「刷新」钮（全局态→引擎重探+映射重拉；项目态→定向 bypassCache 单目录
                 重枚举，不触碰全局与其他项目）。 -->
            <div class="z-group-head">
              <div class="z-group-head__left">
                <div class="z-group-title">
                  <span :class="['z-scope-dot', { 'z-scope-dot--project': skillScope.kind === 'project' }]" aria-hidden="true"></span>
                  {{ skillScope.kind === 'global' ? '全局 Skill' : activeProjectDir?.name ?? '…' }}
                  <span class="num">{{ visibleSkills.length }}</span>
                </div>
                <span
                  v-if="skillScope.kind === 'global' && commandStore.globalSkillDelta > 0"
                  class="z-tag z-delta-tag"
                  :title="`本次刷新新发现 ${commandStore.globalSkillDelta} 个全局 Skill`"
                >+{{ commandStore.globalSkillDelta }}</span>
                <span class="skill-md-item__meta">
                  <template v-if="skillScope.kind === 'global'">
                    <!-- C-6：探测中且磁盘兜底无数据时显「…」占位（不误显 共0·0 启用） -->
                    <template v-if="skillProbePending && userSkillsDisk.length === 0">共 …</template>
                    <template v-else>共 {{ userSkills.length }} · {{ globalEnabledCount }} 启用</template>
                  </template>
                  <template v-else-if="activeProjectDir">{{ activeProjectDir.sessionCount }} 个会话在使用 · {{ activeProjectDir.isDefault ? '默认工作区' : '最近目录' }}</template>
                </span>
                <div class="z-seg" role="group" aria-label="状态筛选">
                  <button type="button" :class="{ active: skillFilter === 'all' }" @click="skillFilter = 'all'">全部</button>
                  <button type="button" :class="{ active: skillFilter === 'on' }" @click="skillFilter = 'on'">已启用</button>
                  <button type="button" :class="{ active: skillFilter === 'off' }" @click="skillFilter = 'off'">已禁用</button>
                </div>
              </div>
              <button
                type="button"
                class="btn-z"
                data-testid="skill-scope-refresh"
                :disabled="activeSkillScopeRefreshing"
                :title="skillScope.kind === 'global' ? '重探全局 Skill 清单并刷新目录名映射' : '重扫当前项目目录的 Skill 清单'"
                @click="handleActiveSkillScopeRefresh"
              >
                <svg :class="{ 'z-spin': activeSkillScopeRefreshing }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" /></svg>
                <span>{{ activeSkillScopeRefreshing ? '刷新中…' : '刷新' }}</span>
              </button>
            </div>

            <!-- 加载占位臂（isActiveScopePending）→ 空态臂（v-else-if）→ 列表臂（v-else）：
                 loading 与空态互斥（加载/刷新进行中绝不闪「暂无 Skill」）。 -->
            <div v-if="isActiveScopePending" class="skill-md-probe" role="status">
              {{ skillScope.kind === 'global' ? '正在从 Claude Code 引擎探测已加载的 Skill…' : '正在读取项目 Skill 清单…' }}
            </div>
            <div v-else-if="visibleSkills.length === 0" class="z-empty" data-testid="skill-empty">
              <!-- C-7 三态空态：全局真零（放置引导）/ 全局筛选零 / 项目真零 / 项目筛选零 -->
              <template v-if="skillScope.kind === 'global'">
                <template v-if="userSkills.length === 0">
                  <div class="z-empty__title">还没有全局 Skill</div>
                  <div class="z-empty__desc">在 <code>~/.claude/skills</code> 放置 Skill 目录后点击「刷新」即可加载。</div>
                  <div class="z-empty__path">~/.claude/skills\&lt;名称&gt;\SKILL.md</div>
                </template>
                <template v-else>
                  <div class="z-empty__title">当前筛选下无匹配的全局 Skill</div>
                  <div class="z-empty__desc">请调整搜索词或状态筛选条件。</div>
                </template>
              </template>
              <template v-else>
                <template v-if="scopeItems.length === 0">
                  <div class="z-empty__title">该项目还没有项目级 Skill</div>
                  <div class="z-empty__desc">在 <code>{{ activeProjectDir?.path }}\.claude\skills</code> 放置后点击「刷新」即可加载。</div>
                </template>
                <template v-else>
                  <div class="z-empty__title">当前筛选下无匹配的项目 Skill</div>
                  <div class="z-empty__desc">请调整搜索词或状态筛选条件。</div>
                </template>
              </template>
            </div>
            <div v-else class="z-resource-list" data-testid="skill-resource-list">
              <div
                v-for="skill in visibleSkills"
                :key="`${skillKey(skill)}::${skill.name}`"
                :class="['z-row-item', { 'is-off': !isSkillEnabled(skillKey(skill)) }]"
              >
                <div class="z-item-ico" aria-hidden="true">
                  <svg viewBox="0 0 24 24"><path d="m21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.21 1.21 0 0 0 1.72 0L21.64 5.36a1.21 1.21 0 0 0 0-1.72Z" /><path d="m14 7 3 3" /></svg>
                </div>
                <!-- 行主体：点击开详情弹窗（开关在 z-item-actions，@click.stop 不冒泡误弹）。 -->
                <div class="z-item-body" data-testid="skill-row" :data-skill-name="skill.name" role="button" tabindex="0" @click="openSkillDetail(skill)" @keydown.enter="openSkillDetail(skill)" @keydown.space.prevent="openSkillDetail(skill)">
                  <div class="z-item-title-line">
                    <span class="z-item-name">{{ skill.name }}</span>
                    <!-- R-1：fm≠dir 条目「键名=目录名」提示（开关键口径=目录名；fm==dir 不显示） -->
                    <span
                      v-if="skill.dirName !== undefined && skill.dirName !== skill.name"
                      class="skill-card__keyhint"
                      title="该 Skill 的 frontmatter 名与目录名不一致；开关键（skillOverrides 键）使用目录名"
                    >键名 {{ skill.dirName }}</span>
                    <span v-if="dupSkillNames.has(skill.name)" class="dup-badge" title="该名称同时存在于多个作用域，开关按名全局生效">同名 · 联动</span>
                  </div>
                  <div class="z-item-desc" :title="skill.description">{{ skill.description || '（无描述）' }}</div>
                </div>
                <div class="z-item-actions">
                  <!-- X-2/W-2：映射未就绪时全局开关键集不可信——禁用 + title 提示（超时拍按
                       userDirNamesTimedOut 分化）；项目条目 dirName 恒来自磁盘枚举不受门控。
                       @click.stop：开关点击只切状态，不冒泡误开详情弹窗。 -->
                  <input
                    type="checkbox"
                    class="switch"
                    :checked="isSkillEnabled(skillKey(skill))"
                    :disabled="skillScope.kind === 'global' && !userSkillDirNamesReady"
                    :title="skillScope.kind === 'global' && !userSkillDirNamesReady ? (userDirNamesTimedOut ? '键名映射读取超时' : '键名映射读取中') : undefined"
                    :aria-label="`启用 skill ${skill.name}`"
                    @click.stop
                    @change="handleSkillToggle(skill, $event)"
                  />
                </div>
              </div>
            </div>

            <!-- E5（三级收口文案明示）：link 级语义在共用说明段文末明示——Claude Link 不在 link 层
                 存放 Skill 文件（全局=~/.claude/skills、项目=<项目>\.claude\skills 原生目录），
                 本面板只管理启停开关；「清理失效键」是 link 层唯一的维护动作（清掉指向已不存在
                 Skill 的开关键），不触碰原生目录内容。文案随本段双作用域可见（不分作用域渲染）。 -->
            <p class="skill-note">项目目录自动来自最近工作区、会话工作目录与默认工作区（已删除的目录不再显示）；开关按 Skill 名全局生效，同名 Skill 跨作用域联动。禁用仅对 Claude Link 内新建的会话生效；开关即刻保存，新会话即刻生效。Claude Link 不存储 Skill，仅管理启停；『清理失效键』即 link 级维护动作。</p>

            <!-- D-1：死键清理入口（手动确认式，不做自动清理；确认弹窗列出疑似键明细） -->
            <div v-if="staleSkillKeys.length > 0" class="skill-stale-row">
              <span class="skill-stale-row__text">发现 {{ staleSkillKeys.length }} 个失效开关键（对应 Skill 已不存在或已改名）</span>
              <button type="button" class="skill-stale-row__btn" @click="cleanupStaleSkillKeys()">清理失效键</button>
            </div>
          </div>
        </div>

        <!-- MCP：ZCode 单栏（P7 ui-v2：McpSettings 自管加载与启停，.mcp-single + z-toolbar 统一
             工具栏，v-show 常挂）。启停写 AppConfig.mcpOverrides（键带作用域前缀）经主进程
             setMcpOverride 落盘，不经渲染层 config 整包保存链。
             精简包裹容器 .mcp-panel——面板重构无需再改本文件。 -->
        <div v-show="activeTab === 'mcp'" role="tabpanel" aria-labelledby="cfg-tab-mcp" class="solo-card">
          <div class="mcp-panel">
            <McpSettings ref="mcpSettingsRef" />
          </div>
        </div>

        <!-- 网页访问（局域网）：ZCode 卡片版式（P8 ui-v2，原型 renderWebTab 区域 1:1）——
             安全警告条 + 配置卡 + 状态卡 + 令牌卡 + allowedHosts 折叠区。
             （P5，docs/plans/2026-10-20-web-access-plan.md §3-P5。字段写 store.config.webAccess
             走 PERSISTED_FIELDS 自动保存链；主进程 CONFIG_SAVE 落地前 sync 即时启停，保存完成
             信号驱动状态卡刷新；web tab 激活时重拉 getInfo） -->
        <div v-show="activeTab === 'web'" role="tabpanel" aria-labelledby="cfg-tab-web" class="solo-card">
          <div class="mscroll">
            <div class="web-zcode" data-testid="web-access-section">
              <h3 class="section-title">网页访问（局域网）</h3>
              <p class="z-page-sub">在局域网浏览器或手机端使用同一套 Claude Link 界面</p>

              <!-- 安全警告条（原型 .web-warn-strip 1:1）：明文 HTTP 风险两条文案逐字保留 -->
              <div class="web-warn-strip" data-testid="web-warn-strip">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg>
                <div class="web-warn-strip__body">
                  <p>开启后局域网内持有令牌的设备可完全操控本机 Claude Link（含文件浏览与发送），请仅在可信网络使用。</p>
                  <p>仅限可信局域网使用（明文 HTTP）。</p>
                </div>
              </div>

              <div class="z-card">
                <div class="z-row">
                  <div class="z-row__main">
                    <span class="z-row__title">启用网页访问</span>
                    <span class="z-row__desc">开启后本机在下方端口提供网页版界面，局域网设备扫码或复制链接（令牌在链接中）即可完整使用 Claude Link；关闭后立即停止监听并断开全部网页连接。</span>
                  </div>
                  <input v-model="waEnabled" type="checkbox" class="z-switch" />
                </div>
                <div class="z-row">
                  <div class="z-row__main">
                    <span class="z-row__title">监听端口</span>
                    <span class="z-row__desc">1024–65535，保存后按新端口重启监听。网页端自行改端口会断开自身连接，建议在本机修改网页访问设置。</span>
                  </div>
                  <input v-model.number="waPort" class="z-input-num" type="number" min="1024" max="65535" @blur="clampWaPort" />
                </div>
              </div>

              <div class="z-card">
                <div class="z-card__head">
                  <span>服务状态与扫码直达</span>
                  <span :class="['z-tag', waRunning ? 'z-tag--ok' : 'z-tag--neutral']">{{ waRunning ? `运行中 · 端口 ${waRunning.port}` : '已关闭' }}</span>
                </div>
                <!-- 状态卡：off 警示行 / running 逐条 URL（首条带二维码）/ error message -->
                <div class="webacc-status" data-testid="web-access-status">
                  <div v-if="webAccessInfoError" class="webacc-status__line webacc-status__line--error">状态获取失败：{{ webAccessInfoError }}</div>
                  <template v-if="waRunning">
                    <div class="webacc-status__line webacc-status__line--ok">运行中 · 端口 {{ waRunning.port }}</div>
                    <img v-if="webAccessInfo?.qrDataUrl" class="webacc-qr" :src="webAccessInfo.qrDataUrl" alt="网页访问连接二维码（扫码直达）" />
                    <ol class="webacc-urls">
                      <li v-for="url in webAccessInfo?.urls ?? []" :key="url"><code>{{ url }}</code></li>
                    </ol>
                    <p v-if="(webAccessInfo?.urls ?? []).length === 0" class="webacc-status__line">未发现可用的局域网 IPv4 地址（本机可能仅有虚拟网卡）。</p>
                    <p class="webacc-status__line">若上述地址无法打开：请确认应用正在运行、访问的 IP 与列表一致（VPN/虚拟网卡地址也在此列）；仍不通时需在 Windows 防火墙放行该端口（管理员运行：netsh advfirewall firewall add rule name="Claude Link Web Access" dir=in action=allow protocol=TCP localport=&lt;端口&gt; profile=any）。</p>
                  </template>
                  <div v-else-if="waStatusError" class="webacc-status__line webacc-status__line--error">
                    启动失败（端口 {{ waStatusError.port }}）：{{ waStatusError.message }}
                  </div>
                  <div v-else class="webacc-status__line webacc-status__line--warn">网页访问已关闭 · 局域网设备无法连接；已连接设备将被断开</div>
                </div>
              </div>

              <!-- 令牌区：掩码/显示切换/复制链接/重新生成（requestConfirm 本地二次确认） -->
              <div class="z-card">
                <div class="z-card__head">
                  <span>访问令牌</span>
                </div>
                <div class="z-row webacc-token">
                  <div class="z-row__main">
                    <span class="z-row__desc">令牌是网页端登录本机的唯一凭据；疑似泄漏请立即重新生成，所有网页端将被断开。</span>
                  </div>
                  <div class="webacc-token__row">
                    <code class="webacc-token__value">{{ webAccessInfo?.token ? (showWebAccessToken ? webAccessInfo.token : maskWebAccessToken(webAccessInfo.token)) : '（未生成，开启网页访问后自动生成）' }}</code>
                    <button v-if="webAccessInfo?.token" type="button" class="webacc-btn" @click="showWebAccessToken = !showWebAccessToken">{{ showWebAccessToken ? '隐藏' : '显示' }}</button>
                    <button type="button" class="webacc-btn" :disabled="!(webAccessInfo?.urls?.length)" @click="copyWebAccessLink()">复制链接</button>
                    <button type="button" class="webacc-btn webacc-btn--danger" @click="regenerateWebAccessToken()">重新生成令牌</button>
                  </div>
                </div>
              </div>

              <!-- 高级：allowedHosts（隧道/反代域名）折叠行 -->
              <details class="webacc-advanced">
                <summary>高级 · Host 白名单（allowedHosts）</summary>
                <div class="z-row">
                  <div class="z-row__main">
                    <span class="z-row__title">Host 白名单（allowedHosts）</span>
                    <span class="z-row__desc">除 localhost 与局域网 IP 外额外放行的 Host，逗号分隔（用于隧道/反向代理域名）；最多 8 条，失焦自动小写化并去重。</span>
                  </div>
                  <input v-model="waAllowedHostsText" class="z-input-num" type="text" placeholder="隧道/反代域名，如 link.example.top" @blur="normalizeWaAllowedHosts" />
                </div>
              </details>
            </div>
          </div>
        </div>

        <!-- 关于：扉页式（A 案 2026-09-29 重设计；P8 ui-v2 对齐原型 renderAboutTab——
             品牌扉页 + 更新舞台容器 about-update-stage + 3 外链卡 grid）；
             更新链消费 update-store（订阅单主化），链接经 link-guard openExternal 打开（零新 IPC）；
             网页版隐藏桌面安装钮（isWebRuntime，T11；UpdateDialog 同款裁决）。 -->
        <div v-show="activeTab === 'about'" role="tabpanel" aria-labelledby="cfg-tab-about" class="solo-card">
          <div class="mscroll">
            <div class="about-wrap">
              <div class="about-hero">
                <img class="about-hero__icon" :src="iconUrl" alt="Claude Link 应用图标">
                <h3 class="about-hero__name">Claude Link</h3>
                <p class="about-hero__tagline">{{ ABOUT_TAGLINE }}</p>
                <div class="about-hero__pills">
                  <span class="about-pill about-pill--current">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 2v4"/><path d="M14 2v4"/><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M12 12v6"/><path d="M9 18h6"/></svg>
                    <span data-testid="about-version">v{{ updateStore.currentVersion || '…' }}</span>
                    <span class="about-hero__build" data-testid="about-build-rev">build {{ BUILD_REV }}{{ BUILD_TIME ? ` · ${BUILD_TIME.slice(0, 16).replace('T', ' ')} UTC` : '' }}</span>
                  </span>
                  <span class="about-pill">最新 <span data-testid="about-latest-version">{{ latestVersionText(updateStore.state.latestVersion) }}</span></span>
                  <span class="about-pill">MIT 许可</span>
                </div>
                <hr class="about-hero__divider">
              </div>
              <div class="about-update-stage">
                <div class="about-stage">
                  <span class="about-stage__icon" :class="`about-stage__icon--${updateStageTone}`">
                    <svg v-if="updateStageTone === 'ok'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>
                    <svg v-else-if="updateStageTone === 'new'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>
                    <svg v-else-if="updateStatus === 'downloading'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg>
                    <svg v-else-if="updateStageTone === 'fail'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="m15 9-6 6"/><path d="m9 9 6 6"/></svg>
                    <svg v-else-if="updateStageTone === 'warn'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/></svg>
                    <svg v-else :class="{ 'about-spin': updateStatus === 'checking' || updateStatus === 'installing' || updateStore.checkPending }" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>
                  </span>
                  <p class="about-stage__text" aria-live="polite" data-testid="about-status">{{ updateStatusText }}</p>
                  <div v-if="updateStatus === 'downloading' && updateStore.state.progress" class="about-progress">
                    <div class="about-progress__track">
                      <div class="about-progress__fill" :style="{ width: `${updateStore.state.progress.percent}%` }"></div>
                    </div>
                    <div class="about-progress__meta">
                      <span>{{ updateStore.state.progress.percent }}%</span>
                      <span>{{ Math.round(updateStore.state.progress.transferred / 1048576) }}/{{ Math.round(updateStore.state.progress.total / 1048576) }} MB</span>
                    </div>
                  </div>
                  <div class="about-stage__actions">
                    <button
                      v-if="updateStatus === 'downloaded' && !isWebRuntime"
                      type="button"
                      class="btn-update btn-update--primary"
                      data-testid="about-install-btn"
                      @click="runInstallUpdate"
                    >重启更新（v{{ updateStore.state.newVersion }}）</button>
                    <button
                      type="button"
                      class="btn-update"
                      data-testid="about-check-btn"
                      :disabled="!aboutCheckEnabled"
                      @click="runCheckForUpdate"
                    >{{ aboutCheckButtonLabel(updateStore.checkPending) }}</button>
                  </div>
                </div>
                <details v-if="updateStore.state.releaseNotes" class="about-notes">
                  <summary>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
                    更新说明
                  </summary>
                  <ReleaseNotesView :notes="updateStore.state.releaseNotes" />
                </details>
              </div>
              <div class="about-hero__links">
                <a class="about-link-card" :href="ABOUT_LINKS.repo" target="_blank" rel="noreferrer">
                  <span class="about-link-card__label">
                    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>GitHub 仓库
                  </span>
                  <span class="about-link-card__arrow" aria-hidden="true">↗</span>
                </a>
                <a class="about-link-card" :href="ABOUT_LINKS.releases" target="_blank" rel="noreferrer">
                  <span class="about-link-card__label">Releases 更新日志</span>
                  <span class="about-link-card__arrow" aria-hidden="true">↗</span>
                </a>
                <a class="about-link-card" :href="ABOUT_LINKS.license" target="_blank" rel="noreferrer">
                  <span class="about-link-card__label">开源许可</span>
                  <span class="about-link-card__arrow" aria-hidden="true">↗</span>
                </a>
              </div>
              <p class="about-hero__copyright">© {{ new Date().getFullYear() }} Claude Link · MIT License</p>
            </div>
          </div>
        </div>
        </div>
      </div>
    </div>
  </section>

  <!-- P6：Skill 详情弹窗（列表行点击打开；Teleport 到 body 规避面板 overflow 裁剪；
       遮罩 @click.self / 关闭钮两路关闭；字段口径=目录名键（skillOverrides）与作用域路径）。 -->
  <Teleport to="body">
    <div v-if="skillDetail" class="skill-detail-mask" data-testid="skill-detail-mask" @click.self="closeSkillDetail">
      <div class="skill-detail" role="dialog" aria-modal="true" :aria-label="`Skill 详情：${skillDetail.name}`">
        <div class="skill-detail__head">
          <h3 class="skill-detail__title">{{ skillDetail.name }}</h3>
          <button class="skill-detail__close" type="button" aria-label="关闭" @click="closeSkillDetail">×</button>
        </div>
        <div class="skill-detail__body">
          <div class="skill-detail__desc">{{ skillDetail.description || '（无描述）' }}</div>
          <div class="skill-detail__grid">
            <div class="skill-detail__row"><span class="skill-detail__label">作用域</span><span class="skill-detail__val">{{ skillScope.kind === 'global' ? '全局 Skill（~/.claude/skills）' : `${activeProjectDir?.name ?? ''}（${scopePathText}）` }}</span></div>
            <div class="skill-detail__row"><span class="skill-detail__label">状态</span><span class="skill-detail__val">{{ isSkillEnabled(skillKey(skillDetail)) ? '已启用（新会话可用）' : '已禁用' }}</span></div>
            <div class="skill-detail__row"><span class="skill-detail__label">目录键名 (skillOverrides)</span><span class="skill-detail__val skill-detail__mono">{{ skillKey(skillDetail) }}</span></div>
            <div class="skill-detail__row"><span class="skill-detail__label">跨作用域联动</span><span class="skill-detail__val">{{ dupSkillNames.has(skillDetail.name) ? '是（同名 Skill 开关联动）' : '否' }}</span></div>
            <div class="skill-detail__row"><span class="skill-detail__label">文件路径</span><span class="skill-detail__val skill-detail__mono">{{ scopePathText }}\{{ skillDetail.dirName ?? skillDetail.name }}\SKILL.md</span></div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>

  <!-- P4：CLI 诊断弹窗（旧页面顶横幅/存储 details/原生 settings details 三块整体迁入；
       裁决 D4：regression-tests 断言的警示文案逐字保留）。开关单源在桥接层 cliDiagModalOpen
       （侧栏底部 CLI 状态胶囊写）；遮罩点击/关闭钮/Esc 三路关闭。 -->
  <Teleport to="body">
    <div v-if="cliDiagModalOpen" class="cli-diag-mask" @click.self="closeCliDiag">
      <div class="cli-diag" role="dialog" aria-modal="true" aria-label="CLI 与数据存储目录">
        <div class="cli-diag__head">
          <h3 class="cli-diag__title">CLI 与数据存储目录</h3>
          <button class="cli-diag__close" type="button" aria-label="关闭" @click="closeCliDiag">×</button>
        </div>
        <div class="cli-diag__body">
          <section class="cli-diag__section">
            <div v-if="store.detectingCli" class="cli-diag__val cli-diag__val--muted">正在检测 Claude Code CLI...</div>
            <div v-else-if="store.cliStatus?.installed" class="cli-diag__val cli-diag__val--ok">
              Claude Code CLI 已安装 — {{ store.cliStatus.version }} (<code class="cli-diag__mono" :title="store.cliStatus?.path ?? undefined">{{ store.cliStatus.path }}</code>)
            </div>
            <div v-else class="cli-diag__val cli-diag__val--warn">
              未检测到 Claude Code CLI。请先安装：<code class="cli-diag__mono">npm install -g @anthropic-ai/claude-code</code>
            </div>
            <button type="button" class="cli-diag__redetect" :disabled="store.detectingCli" @click="reDetectCli">重新检测</button>
          </section>

          <section v-if="store.storageInfo" class="cli-diag__section">
            <div class="cli-diag__label">配置与数据存储目录</div>
            <div class="cli-diag__row"><span>根目录</span><code class="cli-diag__mono">{{ store.storageInfo.userData }}</code></div>
            <div class="cli-diag__row"><span>配置文件</span><code class="cli-diag__mono">{{ store.storageInfo.config }}</code></div>
            <div class="cli-diag__row"><span>工作空间历史</span><code class="cli-diag__mono">{{ store.storageInfo.workspaces }}</code></div>
            <div class="cli-diag__row"><span>会话数据库</span><code class="cli-diag__mono">{{ store.storageInfo.db }}</code></div>
          </section>

          <section v-if="store.nativeSettingsDiagnostic" class="cli-diag__section">
            <div class="cli-diag__label">Claude Code 原生 settings 诊断</div>
            <div class="cli-diag__row"><span>工作目录</span><code class="cli-diag__mono">{{ store.nativeSettingsDiagnostic.cwd }}</code></div>
            <div class="cli-diag__row"><span>生效键名</span><code class="cli-diag__mono">{{ store.nativeSettingsDiagnostic.effectiveKeys.join(', ') || '（无）' }}</code></div>
            <!-- G2 警示：原生层敏感 env 键名（只显键名，值零泄露）；三层全空整块不渲染。 -->
            <template v-if="store.nativeSettingsDiagnostic.envKeysBySource.length > 0">
              <div class="cli-diag__row">
                <span>env 警示</span>
                <code class="cli-diag__mono">原生 settings env 影响连接的键（值不显示）：原生层优先级 managed &lt; user &lt; project &lt; local &lt; Claude Link 显式注入，下列键会参与会话连接</code>
              </div>
              <div v-for="entry in store.nativeSettingsDiagnostic.envKeysBySource" :key="entry.source + entry.path" class="cli-diag__row">
                <span>{{ entry.source }} 层</span>
                <code class="cli-diag__mono">{{ entry.path }}：{{ entry.envKeys.join('、') }}</code>
              </div>
            </template>
            <div class="cli-diag__row"><span>CLAUDE.md 候选</span><code class="cli-diag__mono">{{ store.nativeSettingsDiagnostic.claudeMdCandidates.join(', ') || '（无）' }}</code></div>
            <div class="cli-diag__row">
              <span>settings 来源</span>
              <code class="cli-diag__mono">{{ store.nativeSettingsDiagnostic.sources.map((source) => source.source + (source.path ? ` (${source.path})` : '')).join(' → ') || '（无）' }}</code>
            </div>
          </section>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* r6-r9：设置页不再整页滚动——P4（ui-v2）起滚动发生在 ZCode 内嵌舞台内部。 */
.settings {
  flex: 1 1 0;
  min-height: 0;
  width: 100%;
  display: flex;
  overflow: hidden;
}

/* ── P4（ui-v2 round-001）：ZCode 内嵌圆角舞台（1:1 对齐原型 settings-frame /
   frame__scroll / col 三层）——顶栏已随路由隐藏，返回/导航由侧栏设置导航承担；
   panel-soft 底 + border + 14px 圆角，滚动全部在舞台 scroll 层。 ── */
.settings-frame {
  flex: 1;
  min-width: 0;
  min-height: 0;
  background: var(--color-panel-soft);
  border: 1px solid var(--color-border);
  border-radius: 14px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.settings-frame__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 1.75rem 2.25rem 2.625rem;
}

/* 连接页变体：舞台不整页滚（供应商列表+详情复合面板撑满、面板内部各自滚动），列放宽 980px。 */
.settings-frame__scroll.is-conn-layout {
  overflow: hidden;
  /* 原型 1:1（option-a-zcode-native-v2.html:515）：clamp(14px, 2.4vh, 24px) clamp(16px, 3vw, 36px) */
  padding: clamp(14px, 2.4vh, 24px) clamp(16px, 3vw, 36px);
  display: flex;
  flex-direction: column;
}

/* 内容列（原型 settings-col：默认 880px 居中）；min-height:100% 保证 solo 卡在
   内容不足时仍撑满 scroll 层高度（内容超高时自然增长触发滚动）。 */
.settings-col {
  width: 100%;
  max-width: 880px;
  margin: 0 auto;
  min-height: 100%;
  display: flex;
  flex-direction: column;
}

.settings-col.is-conn-layout {
  flex: 1;
  min-height: 0;
  max-width: 980px;
}

/* 连接页页头（原型 settings-page-head：大标题 + muted 副标，右槽留给页内主操作）。 */
.settings-page-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.875rem;
  margin-bottom: 1.25rem;
}

.settings-page-head__title {
  margin: 0;
  font-size: 1.375rem;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.settings-page-head__sub {
  margin: 3px 0 0;
  font-size: 0.78125rem;
  color: var(--color-text-muted);
}

/* 连接页面板：页头（不缩）+ 复合面板（撑满剩余高度）。 */
.conn-panel {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.is-conn-layout .settings-page-head {
  flex-shrink: 0;
  margin-bottom: clamp(0.75rem, 1.8vh, 1.25rem);
}

/* 页内提示条（toast）：随内容列全宽，成功/错误双态配色沿用。 */
.toast {
  width: 100%;
  flex: none;
  border-radius: var(--radius-md);
  padding: 0.625rem 0.875rem;
  margin-bottom: 1rem;
  font-size: 0.8125rem;
}

.toast--success {
  border: 1px solid var(--color-accent);
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
  color: var(--color-accent-strong);
}

.toast--error {
  border: 1px solid var(--color-fail-strong);
  background: color-mix(in srgb, var(--color-fail) 12%, transparent);
  color: var(--color-fail-strong);
}

.test-btn {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel-soft);
  color: var(--color-text);
  padding: 0.5rem 0.875rem;
  font-size: 0.8125rem;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.test-btn:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

/* spin keyframes 供翻译引擎探测/关于页检查图标复用（.tr-probe-spinner/.about-spin）。 */
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

/* P4：wb-connection 连接页复合面板容器（列内纵向：页头下整块撑满）。 */
.wb-connection {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  /* 容器查询锚点：ProviderManager 的 @container(max-width:460px) 以它为参考，
     按面板实际宽度（而非视口）决定「列表+详情」双栏/堆叠。 */
  container-type: inline-size;
}

/* P4：MCP 面板精简包裹容器（Wave 3 P5/P7 重构 MCP 面板不再回改本文件）。 */
.mcp-panel {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.solo-card {
  flex: 1;
  min-width: 0;
  min-height: 0;
  width: 100%;
  display: flex;
  flex-direction: column;
  background: var(--color-panel);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  box-shadow: var(--ring-light), var(--elevation-1);
  overflow: hidden;
}

.solo-card .mscroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

/* 设置页表单滚动容器：内容溢出时常驻低对比度滚动条（全局 overlay 滚动条 hover 才显现，
   表单溢出时无任何提示，用户误以为「下面没内容」；此处改常驻、hover 加深，仍保持细条风格）。 */
.solo-card .mscroll::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--color-text-muted) 28%, transparent);
}

.solo-card .mscroll::-webkit-scrollbar-thumb:hover {
  background: var(--color-text-muted);
}

/* 统一面板内部分组表单：字段间 hairline 分隔，标签/描述分层，控件精致化。 */
.section {
  display: flex;
  flex-direction: column;
  padding: 1.5rem;
}

.section-title {
  margin: 0 0 1.125rem;
  font-size: 1rem;
  font-weight: 700;
  color: var(--color-text);
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

/* 标题前 accent 竖条：给分组一个视觉锚点（不改变文案与结构）。 */
.section-title::before {
  content: '';
  width: 0.25rem;
  height: 1rem;
  border-radius: var(--radius-pill);
  background: var(--color-accent);
}

.field {
  display: grid;
  gap: 0.5rem;
  padding: 0.875rem 0;
}

/* 连续字段之间用 hairline 分隔（外观页单个字段无内部分隔线）。 */
.field + .field {
  border-top: 1px solid var(--color-border);
}

.field-label {
  color: var(--color-text);
  font-size: 0.875rem;
  font-weight: 600;
  line-height: 1.4;
}

.field-desc {
  color: var(--color-text-muted);
  font-size: 0.75rem;
  line-height: 1.5;
}

.field-desc code {
  font-family: var(--font-mono);
  font-size: 0.9em;
  color: var(--color-accent-strong);
  background: color-mix(in srgb, var(--color-accent) 10%, transparent);
  padding: 0.1rem 0.35rem;
  border-radius: var(--radius-xs);
}

select,
input[type='text'],
input[type='number'] {
  width: 100%;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-panel-soft);
  color: var(--color-text);
  padding: 0.5625rem 0.75rem;
  font-size: 0.875rem;
  font-variant-numeric: tabular-nums;
  transition: border-color var(--duration-fast) var(--ease-out), box-shadow var(--duration-fast) var(--ease-out);
}

select:hover,
input[type='text']:hover,
input[type='number']:hover {
  border-color: var(--color-border-strong);
}

/* 主题网格与下方字号字段之间也补一条 hairline（与行为页字段节奏一致）。 */
.section .theme-selector {
  margin-bottom: 0.875rem;
}

.section .theme-selector + .field {
  border-top: 1px solid var(--color-border);
}

/* 字号分段控件（P8 ui-v2 恢复 seg 三档形态，G3-03i 契约：紧随 hairline 规则之后；
   配色全 token 无硬编码 hex；active 底=accent 12% color-mix、字=accent-strong）。 */
.font-seg {
  display: flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.1875rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-panel-soft);
}

.font-seg__opt {
  border: 0;
  border-radius: var(--radius-xs);
  background: transparent;
  color: var(--color-text-muted);
  padding: 0.3125rem 0.75rem;
  font-size: 0.75rem;
  font-weight: 550;
  font-family: inherit;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}

.font-seg__opt:hover {
  color: var(--color-text);
}

.font-seg__opt--active {
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
  color: var(--color-accent-strong);
}

.font-seg__opt:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 1px;
}

/* ════════ P8 ui-v2：ZCode 设置卡片行版式（原型 .z-card/.z-row 1:1；
   行为/外观/网页访问面板容器）════════ */
.behavior-zcode,
.appearance-zcode,
.web-zcode {
  display: flex;
  flex-direction: column;
  gap: 0.875rem;
  padding: 1.5rem;
}

.z-page-sub {
  margin: -0.375rem 0 0;
  font-size: 0.75rem;
  color: var(--color-text-muted);
}

.z-card {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel);
  overflow: hidden;
}

.z-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.6875rem 1rem;
  border-bottom: 1px solid var(--color-border);
  font-size: 0.78rem;
  font-weight: 650;
  color: var(--color-text-muted);
}

.z-card__head-note {
  font-size: 0.6875rem;
  font-weight: 500;
  color: var(--color-text-muted);
  opacity: 0.85;
}

.z-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 1rem;
  padding: 0.8125rem 1rem;
  border-top: 1px solid color-mix(in srgb, var(--color-border) 75%, transparent);
}

.z-card > .z-row:first-child,
.z-card__head + .z-row {
  border-top: 0;
}

.z-row__main {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  min-width: 0;
}

.z-row__title {
  font-size: 0.845rem;
  font-weight: 550;
  color: var(--color-text);
}

.z-row__desc {
  font-size: 0.75rem;
  color: var(--color-text-muted);
  line-height: 1.5;
}

.z-row__main code {
  font-family: var(--font-mono);
  font-size: 0.9em;
  color: var(--color-accent-strong);
  background: color-mix(in srgb, var(--color-accent) 10%, transparent);
  padding: 0.1rem 0.35rem;
  border-radius: var(--radius-xs);
}

/* 2026-12-05 七项修复 A5（D7）：网格第二列 auto 按最长 option 内在宽度计轨，控件须贴右停放
   （justify-self:end）——原 width:min(10.5rem,100%) 默认 start 导致右侧留白错位；max-width:100%
   保证窄窗随 minmax(0,1fr) 收窄零溢出。同页复用 .z-input-num 的行右缘同基准齐平。 */
.z-select,
.z-input-num {
  width: 10.5rem;
  max-width: 100%;
  justify-self: end;
}

.webacc-advanced .z-input-num {
  width: 20rem;
  max-width: 100%;
  justify-self: end;
}

/* 行内开关（原生 checkbox 换皮，v-model 契约不变）：与 .field--toggle 同形。 */
.z-switch {
  appearance: none;
  -webkit-appearance: none;
  position: relative;
  width: 2.75rem;
  height: 1.5rem;
  margin: 0;
  border-radius: var(--radius-pill);
  background: var(--color-border);
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--duration-base) var(--ease-out);
}

.z-switch::before {
  content: '';
  position: absolute;
  top: 50%;
  left: 0.1875rem;
  width: 1.125rem;
  height: 1.125rem;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
  transform: translateY(-50%);
  transition: transform var(--duration-base) var(--ease-spring);
}

.z-switch:checked {
  background: var(--color-accent);
}

.z-switch:checked::before {
  transform: translateY(-50%) translateX(1.25rem);
}

.z-switch:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

/* 网页访问安全警告条（原型 .web-warn-strip 1:1）。 */
.web-warn-strip {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  padding: 10px 14px;
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, var(--color-warn) 40%, transparent);
  background: color-mix(in srgb, var(--color-warn) 9%, var(--color-panel));
  color: var(--color-warn-strong);
  font-size: 12.5px;
}

.web-warn-strip svg {
  width: 16px;
  height: 16px;
  flex: none;
  margin-top: 1px;
}

.web-warn-strip__body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.web-warn-strip__body p {
  margin: 0;
  line-height: 1.5;
}

/* 布尔开关项：标题与描述在左（竖直堆叠同一列）、开关在右跨两行居中。
   原生 checkbox 用 CSS 重塑为 switch，保留 <input type="checkbox"> 与 v-model 绑定不变
   （可访问性不损失）。 */
.field--toggle {
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: 0.5rem 1.5rem;
}

.field--toggle .field-label,
.field--toggle .field-desc {
  grid-column: 1;
}

.field--toggle input[type='checkbox'] {
  grid-column: 2;
  grid-row: 1 / span 2;
  align-self: center;
}

.field--toggle input[type='checkbox'] {
  appearance: none;
  -webkit-appearance: none;
  position: relative;
  width: 2.75rem;
  height: 1.5rem;
  margin: 0;
  border-radius: var(--radius-pill);
  background: var(--color-border);
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--duration-base) var(--ease-out);
}

.field--toggle input[type='checkbox']::before {
  content: '';
  position: absolute;
  top: 50%;
  left: 0.1875rem;
  width: 1.125rem;
  height: 1.125rem;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
  transform: translateY(-50%);
  transition: transform var(--duration-base) var(--ease-spring);
}

.field--toggle input[type='checkbox']:checked {
  background: var(--color-accent);
}

.field--toggle input[type='checkbox']:checked::before {
  transform: translateY(-50%) translateX(1.25rem);
}

.field--toggle input[type='checkbox']:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

/* ── Skill 管理（B2 独立设置页；视觉基准原型 docs/prototypes/skill-management/option-b2-standalone-tab.html 未入库且本地已不存在，基线形态以本节类名/注释描述为准）── */

/* 快照状态条：页面级，v-if 链（探测中=neutral / degraded+error=warn 附 B-1 重试 / ready=不渲染；
   C-8：stale 臂已删，写入者不产 stale）。 */
.snap-status {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  border: 1px solid color-mix(in srgb, var(--color-warn) 55%, transparent);
  background: color-mix(in srgb, var(--color-warn) 12%, transparent);
  color: var(--color-warn-strong);
  border-radius: var(--radius-sm);
  padding: 0.4375rem 0.75rem;
  font-size: 0.75rem;
  margin: 1rem 0 0;
}

.snap-status svg {
  width: 0.875rem;
  height: 0.875rem;
  flex-shrink: 0;
}

.snap-status--neutral {
  border-color: var(--color-border);
  background: var(--color-panel-soft);
  color: var(--color-text-muted);
}

/* B-1：degraded/error 臂的显式重试按钮（Skill 页无「重开菜单」旁路，自愈通道可视化）。 */
.snap-status__retry {
  margin-left: auto;
  flex-shrink: 0;
  border: 1px solid color-mix(in srgb, var(--color-warn-strong) 50%, transparent);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--color-warn-strong);
  padding: 0.1875rem 0.625rem;
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
  font-family: inherit;
  transition: background var(--duration-fast) var(--ease-out);
}

.snap-status__retry:hover {
  background: color-mix(in srgb, var(--color-warn) 16%, transparent);
}

/* P6（2026-11-29 ui-v2）：统计三卡 / 工具行 chips / 卡片网格（skill-grid + skill-card 全家族）/
   skill-empty 随总览卡一并移除（ZCode 单栏统一）；fm≠dir 键名提示类名保留（契约钉），
   行内提示改挂 z-row-item 标题行。 */

/* R-1：fm≠dir 条目的「键名=目录名」小字提示（开关键口径在行上可见，避免键名歧义）；
   类名沿用 skill-card__keyhint（tdd-skill-user-dirnames ⑤ 契约钉），视觉按 neutral tag 轻量化。 */
.skill-card__keyhint {
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  background: color-mix(in srgb, var(--color-text) 7%, transparent);
  padding: 1px 7px;
  border-radius: var(--radius-pill);
  word-break: break-all;
}

.skill-note {
  margin: 1rem 0 0;
  padding-top: 0.75rem;
  border-top: 1px solid var(--color-border);
  color: var(--color-text-muted);
  font-size: 0.75rem;
  line-height: 1.55;
}

/* D-1：死键清理入口行（skill-note 之下，疑似键存在时才渲染）。 */
.skill-stale-row {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  margin-top: 0.75rem;
  padding: 0.5rem 0.75rem;
  border: 1px dashed color-mix(in srgb, var(--color-warn-strong) 45%, transparent);
  border-radius: var(--radius-md);
  font-size: 0.75rem;
  color: var(--color-warn-strong);
}

.skill-stale-row__text {
  flex: 1;
  min-width: 0;
}

.skill-stale-row__btn {
  flex-shrink: 0;
  border: 1px solid color-mix(in srgb, var(--color-warn-strong) 50%, transparent);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--color-warn-strong);
  padding: 0.1875rem 0.625rem;
  font-size: 0.6875rem;
  font-weight: 600;
  cursor: pointer;
  font-family: inherit;
  transition: background var(--duration-fast) var(--ease-out);
}

.skill-stale-row__btn:hover {
  background: color-mix(in srgb, var(--color-warn) 16%, transparent);
}

/* Skill 卡开关：独立 .switch（与 .field--toggle 同款 pill 形态，on=启用；P6 起行内开关沿用）。 */
.switch {
  appearance: none;
  -webkit-appearance: none;
  position: relative;
  width: 2.75rem;
  height: 1.5rem;
  margin: 0;
  border-radius: var(--radius-pill);
  background: var(--color-border);
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--duration-base) var(--ease-out);
}

.switch::before {
  content: '';
  position: absolute;
  top: 50%;
  left: 0.1875rem;
  width: 1.125rem;
  height: 1.125rem;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.25);
  transform: translateY(-50%);
  transition: transform var(--duration-base) var(--ease-spring);
}

.switch:checked {
  background: var(--color-accent);
}

.switch:checked::before {
  transform: translateY(-50%) translateX(1.25rem);
}

.switch:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

/* Y-3（2026-09-19 X-123 批评审 §2，OPT）：X-2 禁用态视觉形态——映射装载期间开关灰显 +
   not-allowed 光标，不再「看似可点实则不可点」（原仅 title 兜底）。 */
.switch:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

/* ── P6（2026-11-29 ui-v2）：Skill ZCode 单栏统一（视觉基准
   docs/prototypes/ui-five-points-2026-11-29/option-a-zcode-native-v2.html renderSkillTab：
   z-toolbar / z-scope-* / z-search / z-group-head / z-seg / z-resource-list / z-row-item /
   z-item-* / z-empty）。旧双栏（skill-md-body/rail/main）与总览卡（skill-overview-* /
   skill-scope-select / skill-ratio-* / skill-sync-source / skill-sync-bar）全部移除；
   skill-md-rail__status（目录装载状态行，C-5/Y-1 契约类名）保留改版为全宽状态条；
   skill-md-probe（加载占位）与 dup-badge（同名联动徽章）保留。全部配色语义变量，零硬编码 #hex。 */

.skill-zcode {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 1.25rem 1.5rem;
}

.skill-zcode::-webkit-scrollbar {
  width: 8px;
}

.skill-zcode::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--color-text-muted) 28%, transparent);
  border-radius: var(--radius-pill);
}

/* 分组头当前作用域计数 meta（P6：旧 rail 行 meta 类名保留，语义改挂 z-group-head 左侧；
   C-6：探测中且磁盘兜底无数据时显「共 …」占位不误显 共0·0 启用）。 */
.skill-md-item__meta {
  display: inline-flex;
  gap: 0.375rem;
  align-items: center;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
  flex-wrap: wrap;
  min-width: 0;
}

/* C-5：项目目录装载状态行（pending 占位 / error 显错+重试）。P6 改版：全宽状态条
   （原 rail 行内小字），置于工具栏与分组头之间；类名保留（契约钉）。 */
.skill-md-rail__status {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  margin: 0 0 0.75rem;
  padding: 0.4375rem 0.75rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-panel-soft);
  font-size: 0.75rem;
  color: var(--color-text-muted);
}

/* Y-1：超时第三态与错误行同色系（warn 系），语义由文字区分（超时=可自愈的降态，非硬错误）。 */
.skill-md-rail__status--error,
.skill-md-rail__status--warn {
  border-color: color-mix(in srgb, var(--color-warn) 45%, transparent);
  background: color-mix(in srgb, var(--color-warn) 10%, transparent);
  color: var(--color-warn-strong);
  flex-wrap: wrap;
}

.skill-md-rail__status-text {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.skill-md-rail__status-retry {
  flex-shrink: 0;
  border: 1px solid color-mix(in srgb, var(--color-warn-strong) 50%, transparent);
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--color-warn-strong);
  padding: 0.125rem 0.5rem;
  font-size: 0.625rem;
  font-weight: 600;
  cursor: pointer;
  font-family: inherit;
  transition: background var(--duration-fast) var(--ease-out);
}

.skill-md-rail__status-retry:hover {
  background: color-mix(in srgb, var(--color-warn) 16%, transparent);
}

/* ── 工具栏（z-toolbar：作用域下拉 + 搜索；原型 .z-toolbar/.z-scope-wrap/.z-scope-trigger/
   .z-scope-menu/.z-scope-opt/.z-search-wrap/.z-search 1:1，px→rem 换算）── */
.z-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.625rem;
  margin-bottom: 1.125rem;
}

.z-scope-wrap {
  position: relative;
}

.z-scope-trigger {
  height: 2.125rem;
  padding: 0 0.75rem;
  border: 1px solid var(--color-border-strong);
  border-radius: var(--radius-pill);
  background: var(--color-panel-soft);
  color: var(--color-text);
  display: inline-flex;
  align-items: center;
  gap: 0.4375rem;
  font-size: 0.8125rem;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  min-width: 0;
}

.z-scope-trigger:hover {
  background: var(--color-panel);
}

.z-scope-trigger:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

.z-scope-trigger svg {
  width: 0.9375rem;
  height: 0.9375rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  flex: none;
}

.z-scope-trigger .sep {
  color: var(--color-text-muted);
  opacity: 0.45;
}

.z-scope-current {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 14rem;
}

.z-scope-trigger .z-scope-caret {
  width: 0.8125rem;
  height: 0.8125rem;
  opacity: 0.6;
}

.z-scope-menu {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 95;
  width: 18.5rem;
  max-width: min(92vw, 26rem);
  background: var(--color-panel-soft);
  border: 1px solid var(--color-border);
  border-radius: 12px;
  box-shadow: var(--elevation-3);
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.pop-head {
  padding: 5px 10px 3px;
  font-size: 0.6563rem;
  font-weight: 600;
  color: var(--color-text-muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.z-scope-pop-gap {
  margin-top: 4px;
}

.z-scope-opt {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
  text-align: left;
  font-family: inherit;
}

.z-scope-opt:hover {
  background: var(--color-panel);
}

.z-scope-opt--active {
  background: color-mix(in srgb, var(--color-accent) 10%, transparent);
}

.z-scope-opt:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

.z-scope-opt svg {
  width: 1rem;
  height: 1rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
  flex: none;
}

.z-scope-opt__info {
  flex: 1;
  min-width: 0;
}

.z-scope-opt__name {
  font-size: 0.8125rem;
  font-weight: 600;
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.z-scope-opt__default {
  flex-shrink: 0;
  margin-left: 0.375rem;
  font-size: 0.625rem;
  font-weight: 700;
  padding: 0.0625rem 0.375rem;
  border-radius: var(--radius-xs);
  background: color-mix(in srgb, var(--color-accent) 14%, transparent);
  color: var(--color-accent-strong);
}

.z-scope-opt__path {
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  font-family: var(--font-mono);
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.z-scope-opt__cnt {
  font-size: 0.7188rem;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
  flex: none;
  white-space: nowrap;
}

.z-scope-menu__foot {
  margin-top: 4px;
  padding: 0.4375rem 0.625rem 0.25rem;
  border-top: 1px dashed var(--color-border);
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  line-height: 1.55;
}

.z-search-wrap {
  position: relative;
  margin-left: auto;
  width: 16rem;
  max-width: 100%;
}

.z-search-wrap svg {
  position: absolute;
  left: 10px;
  top: 50%;
  transform: translateY(-50%);
  width: 0.875rem;
  height: 0.875rem;
  fill: none;
  stroke: var(--color-text-muted);
  stroke-width: 2;
  pointer-events: none;
}

.z-search {
  width: 100%;
  height: 2.125rem;
  padding: 0 0.75rem 0 2rem;
  border: 1px solid var(--color-border);
  border-radius: 10px;
  background: var(--color-panel);
  color: var(--color-text);
  font-size: 0.8125rem;
  font-family: inherit;
  outline: none;
}

.z-search:focus {
  border-color: var(--color-accent);
  background: var(--color-panel-soft);
}

.z-search:focus-visible {
  outline: none;
}

/* ── 分组头（z-group-head：作用域名 + 数量 + 三态筛选 + 唯一单作用域手动「刷新」钮；
   原型 .z-group-head/.z-group-title/.z-seg/.btn--sm 1:1）── */
.z-group-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.625rem;
  margin-bottom: 0.625rem;
  flex-wrap: wrap;
}

.z-group-head__left {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  flex-wrap: wrap;
  min-width: 0;
}

.z-group-title {
  font-size: 0.875rem;
  font-weight: 600;
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
}

.z-group-title .num {
  font-size: 0.7813rem;
  font-weight: 500;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

/* 当前作用域色点（全局=accent 蓝 / 项目=info，语义变量承载作用域类型区分）。 */
.z-scope-dot {
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 50%;
  background: var(--color-accent);
  flex: none;
}

.z-scope-dot--project {
  background: var(--color-info-strong);
}

/* 轻量 delta 徽标（仅全局手动刷新有新增时示 +N，重进 tab 清零防陈旧常驻）。 */
.z-tag {
  font-size: 0.6563rem;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: var(--radius-pill);
  white-space: nowrap;
  flex: none;
}

.z-delta-tag {
  background: color-mix(in srgb, var(--color-warn) 18%, transparent);
  color: var(--color-warn-strong);
  font-variant-numeric: tabular-nums;
}

.z-seg {
  display: inline-flex;
  background: var(--color-panel);
  padding: 2px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--color-border);
}

.z-seg button {
  height: 1.5rem;
  padding: 0 10px;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--color-text-muted);
  font-size: 0.7188rem;
  font-weight: 600;
  cursor: pointer;
  font-family: inherit;
}

.z-seg button.active {
  background: var(--color-panel-soft);
  color: var(--color-text);
  box-shadow: var(--elevation-1);
}

.z-seg button:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

/* 唯一单作用域手动「刷新」钮（全局态=引擎重探+映射重拉；项目态=定向 bypassCache 单目录枚举）。 */
.btn-z {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  height: 1.75rem;
  padding: 0 10px;
  border: 1px solid var(--color-border-strong);
  border-radius: 8px;
  background: var(--color-panel-soft);
  color: var(--color-text);
  font-size: 0.75rem;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  flex: none;
}

.btn-z:hover:not(:disabled) {
  background: var(--color-panel);
  border-color: var(--color-text-muted);
}

.btn-z:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.btn-z:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

.btn-z svg {
  width: 0.875rem;
  height: 0.875rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.9;
  stroke-linecap: round;
  stroke-linejoin: round;
  flex: none;
}

.btn-z svg.z-spin {
  animation: z-refresh-spin 0.7s linear infinite;
}

@keyframes z-refresh-spin {
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  .btn-z svg.z-spin {
    animation: none;
  }
}

/* ── 资源列表（z-resource-list 单列紧凑行；原型 .z-resource-list/.z-row-item/.z-item-ico/
   .z-item-body/.z-item-title-line/.z-item-name/.z-item-desc/.z-item-actions 1:1）── */
.z-resource-list {
  border-radius: 12px;
  background: var(--color-panel);
  border: 1px solid var(--color-border);
  overflow: hidden;
  margin-bottom: 1rem;
}

.z-row-item {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 0.8125rem;
  padding: 0.75rem 1rem;
  border-top: 1px solid color-mix(in srgb, var(--color-border) 75%, transparent);
  transition: background var(--duration-fast) var(--ease-out);
}

.z-row-item:first-child {
  border-top: 0;
}

.z-row-item:hover {
  background: color-mix(in srgb, var(--color-panel-soft) 75%, transparent);
}

.z-row-item.is-off {
  opacity: 0.6;
}

.z-item-ico {
  width: 2.25rem;
  height: 2.25rem;
  border-radius: 10px;
  background: var(--color-panel-soft);
  border: 1px solid var(--color-border);
  color: var(--color-text-muted);
  display: grid;
  place-items: center;
  flex: none;
}

.z-item-ico svg {
  width: 1rem;
  height: 1rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.z-item-body {
  min-width: 0;
  cursor: pointer;
}

.z-item-body:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

.z-item-title-line {
  display: flex;
  align-items: center;
  gap: 0.4375rem;
  flex-wrap: wrap;
  min-width: 0;
}

.z-item-name {
  font-family: var(--font-mono);
  font-size: 0.8438rem;
  font-weight: 600;
  color: var(--color-text);
  word-break: break-all;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.z-item-desc {
  margin-top: 2px;
  font-size: 0.7813rem;
  color: var(--color-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.z-item-desc code {
  font-family: var(--font-mono);
  font-size: 0.7188rem;
  color: var(--color-accent-strong);
}

.z-item-actions {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  flex-shrink: 0;
}

/* ── 空态（z-empty：真零放置引导 / 筛选零，原型 .z-empty 1:1）── */
.z-empty {
  border-radius: 12px;
  border: 1px dashed var(--color-border-strong);
  background: var(--color-panel);
  padding: 2.5rem 1.5rem;
  text-align: center;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.5rem;
}

.z-empty__title {
  font-size: 0.875rem;
  font-weight: 600;
}

.z-empty__desc {
  font-size: 0.7813rem;
  color: var(--color-text-muted);
  max-width: 27.5rem;
  line-height: 1.6;
}

.z-empty__desc code {
  font-family: var(--font-mono);
  font-size: 0.7188rem;
  color: var(--color-accent-strong);
}

.z-empty__path {
  margin-top: 4px;
  font-family: var(--font-mono);
  font-size: 0.7188rem;
  color: var(--color-accent-strong);
  background: color-mix(in srgb, var(--color-accent) 8%, var(--color-panel-soft));
  padding: 4px 10px;
  border-radius: 7px;
}

/* ── Skill 详情弹窗（P6：行点击打开；Teleport to body；遮罩/关闭钮两路关闭）── */
.skill-detail-mask {
  position: fixed;
  inset: 0;
  z-index: 900;
  display: grid;
  place-items: center;
  padding: 2rem;
  background: color-mix(in srgb, var(--color-text) 32%, transparent);
}

.skill-detail {
  width: min(34rem, 100%);
  max-height: min(70vh, 36rem);
  display: flex;
  flex-direction: column;
  background: var(--color-panel);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-lg);
  box-shadow: var(--elevation-3);
  overflow: hidden;
}

.skill-detail__head {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  padding: 0.875rem 1.125rem;
  border-bottom: 1px solid var(--color-border);
}

.skill-detail__title {
  margin: 0;
  font-size: 0.9375rem;
  font-weight: 700;
  font-family: var(--font-mono);
  word-break: break-all;
}

.skill-detail__close {
  flex: none;
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--color-text-muted);
  font-size: 1rem;
  line-height: 1;
  cursor: pointer;
}

.skill-detail__close:hover {
  background: var(--color-panel-soft);
  color: var(--color-text);
}

.skill-detail__close:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

.skill-detail__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 1rem 1.125rem;
  display: flex;
  flex-direction: column;
  gap: 0.875rem;
}

.skill-detail__desc {
  font-size: 0.8125rem;
  color: var(--color-text);
  line-height: 1.6;
}

.skill-detail__grid {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.skill-detail__row {
  display: flex;
  align-items: baseline;
  gap: 0.75rem;
}

.skill-detail__label {
  flex: none;
  width: 10.5rem;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
}

.skill-detail__val {
  flex: 1;
  min-width: 0;
  font-size: 0.7813rem;
  color: var(--color-text);
  overflow-wrap: anywhere;
}

.skill-detail__mono {
  font-family: var(--font-mono);
  font-size: 0.7188rem;
}

/* 探测占位行（isActiveScopePending 时双作用域同门，替代列表与空态渲染；加载中不闪空态）。 */
.skill-md-probe {
  padding: 1.75rem;
  margin-bottom: 1rem;
  text-align: center;
  color: var(--color-text-muted);
  font-size: 0.8125rem;
  border: 1px dashed var(--color-border);
  border-radius: 12px;
  background: var(--color-panel);
}

/* 「同名 · 联动」虚线徽章（开关键空间按名全局生效的提示；P6 单栏行内沿用）。 */
.dup-badge {
  flex-shrink: 0;
  padding: 0.0625rem 0.4375rem;
  border-radius: var(--radius-pill);
  font-size: 0.625rem;
  font-weight: 700;
  border: 1px dashed color-mix(in srgb, var(--color-warn-strong) 50%, transparent);
  color: var(--color-warn-strong);
}

/* ════════ 关于 tab 扉页式（2026-09-29 A 案；P8 ui-v2 对齐原型 renderAboutTab：
   about-wrap 纵排容器 = 品牌扉页 + 更新舞台卡 + 3 外链卡 grid + 版权）════════ */
.about-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 1rem;
  padding: 2rem 1.5rem 1.75rem;
}

.about-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  width: min(32.5rem, 100%);
}

.about-hero__icon {
  width: 5.5rem;
  height: 5.5rem;
  border-radius: 1.25rem;
  box-shadow: var(--ring-light-accent), var(--elevation-2);
  display: block;
}

.about-hero__name {
  margin: 1.25rem 0 0;
  font-size: 1.625rem;
  font-weight: 700;
  letter-spacing: 0.01em;
}

.about-hero__tagline {
  margin: 0.5rem 0 0;
  font-size: 0.875rem;
  color: var(--color-text-muted);
  line-height: 1.6;
  max-width: 42ch;
}

.about-hero__pills {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 0.5rem;
  margin-top: 1.125rem;
}

.about-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.25rem 0.75rem;
  border-radius: var(--radius-pill);
  font-size: 0.75rem;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  border: 1px solid var(--color-border);
  background: var(--color-panel-soft);
  color: var(--color-text);
}

.about-pill svg {
  width: 13px;
  height: 13px;
}

.about-pill--current {
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
  border-color: color-mix(in srgb, var(--color-accent) 32%, transparent);
  color: var(--color-accent-strong);
}

.about-hero__divider {
  width: min(28.75rem, 100%);
  border: 0;
  border-top: 1px solid var(--color-border);
  margin: 1.75rem 0 0;
}

/* 更新舞台容器（P8 ui-v2 原型 .about-update-stage 1:1）：八态舞台 + 更新说明折叠统一装卡。 */
.about-update-stage {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  width: min(32.5rem, 100%);
  padding: 1.125rem 1.25rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel);
}

/* 更新舞台：八态共用容器，min-height 预留防态切换布局跳动（CLS）。 */
.about-stage {
  width: 100%;
  min-height: 11rem;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.875rem;
}

.about-stage__icon {
  width: 2.5rem;
  height: 2.5rem;
  border-radius: var(--radius-pill);
  display: grid;
  place-items: center;
  flex: none;
}

.about-stage__icon svg {
  width: 20px;
  height: 20px;
}

.about-stage__icon--idle {
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
  color: var(--color-accent-strong);
}

.about-stage__icon--busy {
  background: color-mix(in srgb, var(--color-info) 12%, transparent);
  color: var(--color-info-strong);
}

.about-stage__icon--ok {
  background: color-mix(in srgb, var(--color-success) 14%, transparent);
  color: var(--color-success-strong);
}

.about-stage__icon--new {
  background: color-mix(in srgb, var(--color-accent) 14%, transparent);
  color: var(--color-accent-strong);
}

.about-stage__icon--warn {
  background: color-mix(in srgb, var(--color-warn) 16%, transparent);
  color: var(--color-warn-strong);
}

.about-stage__icon--fail {
  background: color-mix(in srgb, var(--color-fail) 14%, transparent);
  color: var(--color-fail-strong);
}

.about-stage__text {
  font-size: 0.9375rem;
  line-height: 1.55;
  color: var(--color-text);
  max-width: 38ch;
}

.about-stage__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.625rem;
}

/* 更新区专用按钮：幽灵=旧 test-btn 形态（border+panel-soft 底），主钮=accent 底白字。 */
.btn-update {
  display: inline-flex;
  align-items: center;
  gap: 0.4375rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-panel-soft);
  color: var(--color-text);
  padding: 0.5rem 1.125rem;
  font-size: 0.8125rem;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background var(--duration-fast) var(--ease-out), transform var(--duration-fast) var(--ease-out);
}

.btn-update:hover {
  background: color-mix(in srgb, var(--color-accent) 8%, var(--color-panel-soft));
}

.btn-update:active {
  transform: scale(0.97);
}

.btn-update:disabled {
  opacity: 0.45;
  cursor: not-allowed;
  transform: none;
}

.btn-update--primary {
  border-color: var(--color-accent-strong);
  background: var(--color-accent);
  color: var(--color-on-accent);
  font-weight: 650;
  box-shadow: var(--ring-light-accent);
}

.btn-update--primary:hover {
  background: var(--color-accent-strong);
}

.about-spin {
  /* 检查中/安装中的图标章旋转；@keyframes spin 复用本文件既有声明（注释置行尾——回归钉的
     动画选择器正则不剥注释，选择器上方黏注释会被整段计入选择器串而误报未覆盖）。 */
  animation: spin 0.8s linear infinite;
}

/* 下载进度条（数据源 updateStore.state.progress，仅 downloading 且有进度时渲染）。 */
.about-progress {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 0.4375rem;
}

.about-progress__track {
  height: 0.5rem;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--color-text-muted) 14%, transparent);
  overflow: hidden;
}

.about-progress__fill {
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--color-accent);
  transition: width var(--duration-base) var(--ease-out);
}

.about-progress__meta {
  display: flex;
  justify-content: space-between;
  font-size: 0.75rem;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
  font-family: var(--font-mono);
}

/* 更新说明折叠（有 releaseNotes 才渲染，默认折叠；P8 起装在 about-update-stage 卡内）。 */
.about-notes {
  width: 100%;
  margin: 0;
  text-align: left;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-panel-soft);
  padding: 0.625rem 0.875rem;
  font-size: 0.75rem;
  color: var(--color-text-muted);
}

.about-notes summary {
  cursor: pointer;
  user-select: none;
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  font-weight: 600;
}

.about-notes summary svg {
  width: 13px;
  height: 13px;
  transition: transform var(--duration-fast) var(--ease-out);
}

.about-notes[open] summary svg {
  transform: rotate(90deg);
}

/* 关于 tab 更新说明：ReleaseNotesView 渲染预览（主进程归一为 markdown 可读文本，消毒后注入）；
   限高滚动沿用父级，字体/排版归组件。 */
.about-notes :deep(.release-notes) {
  margin: 0.5rem 0 0;
  max-height: 13.75rem;
  overflow: auto;
  opacity: 0.85;
}

/* 底部 3 外链卡（P8 ui-v2 原型 .about-links/.about-link-card 1:1：grid 三列 + 版权行）。 */
.about-hero__links {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.625rem;
  width: min(32.5rem, 100%);
}

@media (max-width: 640px) {
  .about-hero__links {
    grid-template-columns: 1fr;
  }
}

.about-link-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.75rem 0.875rem;
  border: 1px solid var(--color-border);
  border-radius: 11px;
  background: var(--color-panel);
  color: var(--color-text);
  font-size: 0.8125rem;
  font-weight: 550;
  text-decoration: none;
  transition: background var(--duration-fast) var(--ease-out), border-color var(--duration-fast) var(--ease-out), color var(--duration-fast) var(--ease-out);
}

.about-link-card:hover {
  background: var(--color-panel-soft);
  border-color: var(--color-accent);
  color: var(--color-accent-strong);
}

.about-link-card__label {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
}

.about-link-card__label svg {
  width: 14px;
  height: 14px;
  flex: none;
}

.about-link-card__arrow {
  color: var(--color-text-muted);
  flex: none;
}

.about-hero__copyright {
  margin: 0;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  opacity: 0.8;
}

.about-hero__build {
  font-size: 0.72rem;
  opacity: 0.5;
}

/* 检查中/安装中的图标章旋转停转（P4：旧保存徽标已随横向 Tab 栏移除；
   回归钉要求每个 infinite 动画选择器都有 prefers-reduced-motion 覆盖）。 */
@media (prefers-reduced-motion: reduce) {
  .about-spin {
    animation: none;
  }
}

/* ── 网页访问（局域网）节（P5）：仅状态卡/二维码/令牌行/折叠行小件；
   开关行/端口行/Host 白名单行复用既有 .field/.field--toggle/.section 体系。 ── */
/* P8：原 webacc-note 两行警示并入 .web-warn-strip（文案逐字迁移），旧规则删除。 */
.webacc-status {
  display: grid;
  gap: 0.625rem;
  padding: 0.875rem;
  border: 0;
  border-radius: 0;
  background: transparent;
  margin: 0;
}

.webacc-status__line {
  color: var(--color-text-muted);
  font-size: 0.8125rem;
  line-height: 1.5;
}

.webacc-status__line--ok {
  color: var(--color-text);
  font-weight: 600;
}

.webacc-status__line--error {
  color: var(--color-danger);
}

.webacc-status__line--warn {
  color: var(--color-warn-strong);
  background: color-mix(in srgb, var(--color-warn) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--color-warn) 30%, transparent);
  border-radius: var(--radius-sm);
  padding: 0.375rem 0.625rem;
}

.webacc-qr {
  width: 9rem;
  height: 9rem;
  padding: 0.375rem;
  border-radius: var(--radius-md);
  background: #fff;
  justify-self: start;
}

.webacc-urls {
  margin: 0;
  padding-left: 1.25rem;
  display: grid;
  gap: 0.25rem;
}

.webacc-urls code {
  font-family: var(--font-mono);
  font-size: 0.75rem;
  word-break: break-all;
}

/* P8：令牌行改独立 z-card 内竖排（desc 上、操作行下；z-row 网格被覆盖为 column）。 */
.webacc-token {
  display: flex;
  flex-direction: column;
  align-items: stretch;
}

.webacc-token__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.webacc-token__value {
  font-family: var(--font-mono);
  font-size: 0.8125rem;
  word-break: break-all;
}

.webacc-btn {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel-soft);
  color: var(--color-text);
  padding: 0.375rem 0.75rem;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.webacc-btn:hover {
  border-color: var(--color-accent);
}

.webacc-btn:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.webacc-btn--danger {
  color: var(--color-danger);
}

.webacc-advanced summary {
  cursor: pointer;
  color: var(--color-text-muted);
  font-size: 0.8125rem;
  font-weight: 600;
  padding: 0.5rem 0;
}

.webacc-advanced summary:hover {
  color: var(--color-text);
}

/* ── 翻译引擎节（2026-11-20 第三轮 R6 p5b）：引擎列表行/探测结果表小件；
   开关行/输入行复用既有 .field/.field--toggle/.section 体系，尺寸全 rem（随 fontScale 缩放）。 ── */
.tr-eng-section {
  border-top: 1px solid var(--color-border);
}

.tr-eng-note {
  color: var(--color-text-muted);
  font-size: 0.75rem;
  line-height: 1.5;
  margin: 0.25rem 0 0.75rem;
}

.tr-eng-list {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

/* 2026-12-05 七项修复 A6（D7）：静态说明 <p> 删除后补齐卡片内留白（.z-card 无内边距，
   防列表贴 .z-card__head 底边线）——仅限定本卡片子项，不影响其他 .z-card。 */
.z-card.tr-eng-section > .tr-eng-list {
  padding: 0.75rem 1rem 0;
}

.z-card.tr-eng-section > .tr-probe-row {
  padding: 0 1rem 0.875rem;
}

.z-card.tr-eng-section > .tr-probe-result {
  margin: 0 1rem 0.875rem;
}

.tr-eng-row {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel-soft);
  flex-wrap: wrap;
}

.tr-eng-switch {
  display: inline-flex;
  align-items: center;
  gap: 0.3125rem;
  font-size: 0.75rem;
  font-weight: 600;
  color: var(--color-text-muted);
  white-space: nowrap;
  cursor: pointer;
}

.tr-eng-switch input[type='checkbox'] {
  accent-color: var(--color-accent);
}

.tr-eng-name {
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--color-text);
  white-space: nowrap;
}

.tr-eng-first {
  font-size: 0.6875rem;
  font-weight: 700;
  color: var(--color-accent-strong);
  border: 1px solid color-mix(in srgb, var(--color-accent) 40%, transparent);
  border-radius: var(--radius-pill, 999px);
  padding: 0.0625rem 0.5rem;
  white-space: nowrap;
}

.tr-eng-actions {
  display: inline-flex;
  gap: 0.25rem;
  margin-left: auto;
}

.tr-eng-btn {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text-muted);
  min-width: 1.625rem;
  min-height: 1.625rem;
  padding: 0 0.3125rem;
  font-size: 0.75rem;
  cursor: pointer;
  white-space: nowrap;
}

.tr-eng-btn:hover:not(:disabled) {
  border-color: var(--color-accent);
  color: var(--color-text);
}

.tr-eng-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

/* 一键探测行 + 结果表（照 PROVIDER_TEST_MODEL 行内测试形态：发起 spinner、结果行内呈现）。 */
.tr-probe-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin-top: 0.875rem;
}

.tr-probe-row .tr-eng-note {
  margin: 0;
}

.tr-probe-spinner {
  display: inline-block;
  width: 0.625rem;
  height: 0.625rem;
  border: 2px solid color-mix(in srgb, var(--color-accent) 35%, transparent);
  border-top-color: var(--color-accent);
  border-radius: 50%;
  animation: tr-probe-spin 0.9s linear infinite;
  vertical-align: -0.1em;
}

@keyframes tr-probe-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .tr-probe-spinner {
    animation: none;
  }
}

.tr-probe-result {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  padding: 0.625rem 0.75rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel-soft);
  margin-top: 0.5rem;
}

.tr-probe-line {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.75rem;
  min-width: 0;
}

.tr-probe-dot {
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 50%;
  flex: none;
}

.tr-probe-dot.ok {
  background: var(--color-success);
}

.tr-probe-dot.fail {
  background: var(--color-danger);
}

.tr-probe-name {
  font-weight: 600;
  color: var(--color-text);
  white-space: nowrap;
}

.tr-probe-latency {
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.tr-probe-error {
  color: var(--color-danger);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.tr-probe-applied {
  margin: 0.25rem 0 0;
  font-size: 0.75rem;
  color: var(--color-success-strong);
}

/* ── P4：CLI 诊断弹窗（Teleport 到 body；旧页面顶横幅/存储 details/诊断 details 迁入位）── */
.cli-diag-mask {
  position: fixed;
  inset: 0;
  z-index: 900;
  display: grid;
  place-items: center;
  padding: 2rem;
  background: color-mix(in srgb, var(--color-text) 32%, transparent);
}

.cli-diag {
  width: min(640px, 100%);
  max-height: min(72vh, 560px);
  display: flex;
  flex-direction: column;
  background: var(--color-panel);
  border: 1px solid var(--color-border);
  border-radius: 14px;
  box-shadow: var(--elevation-3, var(--elevation-1));
  overflow: hidden;
}

.cli-diag__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex: none;
  padding: 0.875rem 1.125rem;
  border-bottom: 1px solid var(--color-border);
}

.cli-diag__title {
  margin: 0;
  font-size: 1rem;
  font-weight: 700;
}

.cli-diag__close {
  display: grid;
  place-items: center;
  width: 1.75rem;
  height: 1.75rem;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  font-size: 1.125rem;
  line-height: 1;
  cursor: pointer;
}

.cli-diag__close:hover {
  background: var(--color-panel-soft);
  color: var(--color-text);
}

.cli-diag__body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 0.875rem 1.125rem 1.125rem;
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.cli-diag__section {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
}

.cli-diag__label {
  font-size: 0.75rem;
  font-weight: 650;
  color: var(--color-text-muted);
}

.cli-diag__val {
  font-size: 0.8125rem;
  word-break: break-all;
}

.cli-diag__val--ok {
  color: var(--color-success-strong);
  font-weight: 600;
}

.cli-diag__val--warn {
  color: var(--color-warn-strong);
}

.cli-diag__val--muted {
  color: var(--color-text-muted);
}

.cli-diag__row {
  display: flex;
  gap: 0.625rem;
  align-items: baseline;
  font-size: 0.75rem;
}

.cli-diag__row span {
  color: var(--color-text-muted);
  min-width: 6rem;
  flex-shrink: 0;
}

.cli-diag__mono {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 0.75rem;
  color: var(--color-text);
  word-break: break-all;
}

.cli-diag__redetect {
  align-self: flex-start;
  margin-top: 0.25rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel-soft);
  color: var(--color-text);
  padding: 0.375rem 0.75rem;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
}

.cli-diag__redetect:hover:not(:disabled) {
  border-color: var(--color-accent);
}

.cli-diag__redetect:disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.cli-diag__redetect:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--color-accent) 55%, transparent);
  outline-offset: 1px;
}

</style>

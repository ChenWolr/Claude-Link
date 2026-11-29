<script setup lang="ts">
// ConfigPage.vue — 设置页。
// 结构：标题/标签/工作区同宽一列（宽 = min(100%, --chat-bottom-max-width)，与聊天/会话页同一 800px 契约），
// 列在页面水平居中；工作区 flex:1 填满剩余高度，连接页=供应商列表+详情复合面板，行为/外观共用同一 solo 卡片；
// 关于 tab 为扉页式重设计（2026-09-29 A 案：about-hero 扉页+8 态更新舞台，不走 .section/.field 表单形态）。
// 行为/外观页内部排版严格保留原字段顺序/文案/控件（r9：仅装入统一面板，禁止重排）。
// 所有滚动发生在面板内部；尺寸除 Skill/MCP 双栏区（.skill-md-rail/.mcp-rail 264px 定宽、滚动条 8px）与个别固定装饰件（保存徽标 spinner 圆点 8px、sr-only 1px 裁剪、tab/列表项 2px 指示边框）外全部 rem（随 fontScale 等比缩放）。
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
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
import type { WebAccessConfig } from '../../shared/types/config';
// 翻译引擎设置块（2026-11-20 第三轮 R6 p5b；2026-11-22 扩容批次 p6/W5 起付费引擎凭据表单与
// 模板编辑区已随引擎整链移除）：类型与出厂种子单一真相源在 shared（与主进程
// 共用；种子常量供 endpoint 输入框 placeholder=出厂种子全文）。
import type {
  TranslationConfig,
  TranslationEngineConfig,
  TranslationEngineKind,
} from '../../shared/types/config';
import {
  DEFAULT_TRANSLATION_ENGINES,
  DEFAULT_BING_WEB_DOMAIN,
  type TranslationProbeResult,
} from '../../shared/translation-core';
import type { WebAccessInfoView } from '../../shared/types/ipc';
import { useInteractionStore } from '../stores/interaction-store';
import type { ProjectDirEntry, ProjectDirSkill } from '../../shared/types/command';
import { useFsPickerStore } from '../stores/fs-picker-store';
import type { AppUpdateState } from '@shared/types/update';
import { BUILD_REV, BUILD_TIME } from '@shared/build-info';
import { aboutCheckButtonLabel, latestVersionText } from '../../shared/update-presentation';
import { useUpdateStore } from '../stores/update-store';
import { copyTextToClipboard } from '../utils/clipboard';
import iconUrl from '../assets/icon.png';

// D3-1（2026-11-15 eight-issues）：web 运行时判定（与 App.vue 同式——__claudeLinkWebBridge 标记门控；
// 桌面端恒 false，copyWebAccessLink 据此分流剪贴板链路）。
const isWebRuntime = typeof window !== 'undefined' && (window as any).__claudeLinkWebBridge === true;

const store = useConfigStore();
const commandStore = useCommandStore();
const interactionStore = useInteractionStore();
const router = useRouter();
const toast = ref<string | null>(null);
const toastType = ref<'success' | 'error'>('success');
// 批次5.1-5：IM tab 切回时经 BridgeSettings.refresh 重拉 config/bindings（owner 首捕获后可见）。
const bridgeSettingsRef = ref<{ refresh: () => Promise<void> } | null>(null);
// MCP tab 切回时经 McpSettings.refresh 重拉快照（v-show 常挂，onMounted 只跑一次）。
const mcpSettingsRef = ref<{ refresh: () => Promise<void> } | null>(null);

// 分类标签页：连接（供应商/模型可选项库）/ 行为 / 外观 / Skill（Skill 管理独立设置页）/ MCP（MCP 服务器管理）/ IM（飞书/微信机器人）/ 网页访问（局域网直连服务）/ 关于（扉页：身份+版本+应用内更新）。
type TabId = 'connection' | 'behavior' | 'appearance' | 'skill' | 'mcp' | 'im' | 'web' | 'about';
const activeTab = ref<TabId>('connection');

// 侧栏「可更新」徽标等外部入口直达指定 tab：/config?tab=about（非法值忽略保持默认）。
const TAB_IDS = ['connection', 'behavior', 'appearance', 'skill', 'mcp', 'im', 'web', 'about'] as const;
const route = useRoute();
onMounted(() => {
  const q = route.query.tab;
  if (typeof q === 'string' && (TAB_IDS as readonly string[]).includes(q)) activeTab.value = q as TabId;
});
// watch 整个 query 对象（每次导航都是新引用）：徽标对象式 push 携带每次变化的 v 参数，
// 同 query 重复导航也能触发回跳（P3-2 死点击修复）；非法 tab 值忽略逻辑不变。
watch(() => route.query, (q) => {
  const t = q.tab;
  if (typeof t === 'string' && (TAB_IDS as readonly string[]).includes(t)) activeTab.value = t as TabId;
});

// 自动保存：监听所有用户可编辑的持久化字段，700ms 防抖落盘，确保所有配置都永久保存。
// 用快照字符串比对建立基线，避免 saveConfig 回写 config 时触发死循环；
// cliPath/cliVersion/workingDirectory 由系统维护（自动检测/未开放编辑），不纳入快照。
const PERSISTED_FIELDS = [
  'provider', 'providerName', 'providerNote', 'apiKey', 'apiBaseUrl',
  'defaultModel', 'advancedJson', 'permissionMode', 'maxTurns', 'queueEnabled', 'taskDelayMinutes', 'themePaletteId', 'fontScale', 'defaultThinkingLevel', 'disableAutoMemory', 'disableBackgroundTasks', 'disableCron', 'disableFeedbackSurvey', 'disableTelemetry', 'disableNonessentialTraffic',
  'notifyOnLeave', 'minimizeToTray', 'autoRetryReasoningReplay', 'skillOverrides', 'skillAutoSync',
  // 网页访问（局域网）P5：开关/端口/allowedHosts 写 store.config.webAccess（纯 JSON 形状，
  // 结构化克隆兼容），经同一快照比对走既有 700ms 防抖自动保存链；主进程 CONFIG_SAVE 落地前
  // syncWebAccessServer 即时启停（P3 接线），保存完成信号驱动本页状态卡刷新（见下方 watch）。
  'webAccess',
  // 翻译引擎组（2026-11-20 第三轮 R6 p5b）：引擎列表（启停/端点/order）经同一 700ms
  // 防抖链落盘。
  'translation',
] as const;

// hb10-CFG-04：'projection-failed' = 保存本身成功但 settings.local.json 投影失败（可见性）。
const saveStatus = ref<'idle' | 'saving' | 'saved' | 'error' | 'projection-failed'>('idle');
let initialized = false;
let lastSavedSnapshot = '';
let saveTimer: ReturnType<typeof setTimeout> | null = null;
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
      // hb10-CFG-04：投影失败可见——「已保存（投影失败）」徽标。
      saveStatus.value = store.config.projectionOk === false ? 'projection-failed' : 'saved';
      if (savedIndicatorTimer) clearTimeout(savedIndicatorTimer);
      savedIndicatorTimer = setTimeout(() => { saveStatus.value = 'idle'; }, 2000);
    } catch {
      saveStatus.value = 'error';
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
  await store.loadConfig();
  await store.detectCli();
  await store.loadStorageInfo();
  await refreshNativeSettingsDiagnostic(store.config.workingDirectory);
  // 建立基线：此后任何字段变化才视为"用户改动"触发自动保存。
  lastSavedSnapshot = configSnapshot();
  initialized = true;
}

onMounted(performInit);

// ── 布局：内容列宽统一为 min(100%, --chat-bottom-max-width)（与聊天页/会话页同一 800px 契约）。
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

async function handleSave() {
  // 立即落盘（不等防抖）。URL 尾斜杠修正为多供应商化前的残留：仅当库为空（无投影源覆盖）时
  // 才会留存，库非空时会被 projectLegacyFields 用档案权威值覆盖。
  const baseUrl = store.config.apiBaseUrl?.trim();
  if (baseUrl && baseUrl.endsWith('/') && !baseUrl.endsWith('/v1/')) {
    store.config.apiBaseUrl = baseUrl.slice(0, -1);
  }
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  try {
    // P2-1：撞在途保存时有界重试至真实落定，再报「保存成功」并前移基线。
    const saved = await saveUntilSettled();
    if (!saved) {
      saveStatus.value = 'error';
      showToast('保存仍在进行中，未确认落盘，请稍后重试', 'error');
      return;
    }
    lastSavedSnapshot = configSnapshot();
    saveStatus.value = 'saved';
    if (savedIndicatorTimer) clearTimeout(savedIndicatorTimer);
    savedIndicatorTimer = setTimeout(() => { saveStatus.value = 'idle'; }, 2000);
  } catch {
    saveStatus.value = 'error';
    showToast(store.error ?? '保存失败', 'error');
  }
}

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

function handleFontScaleChange(e: Event) {
  const scale = (e.target as HTMLSelectElement).value;
  store.config.fontScale = scale as typeof store.config.fontScale;
  applyFontScale(scale);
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

// p7/W4 终态五 kind（google-gtx/baidu-web 死引擎剔除——名称/端点映射两键同步删除）。
const TRANSLATION_KIND_NAMES: Record<TranslationEngineKind, string> = {
  'bing-web': 'Bing（免费）',
  'alibaba-web': '阿里翻译',
  'qq-transmart': '腾讯交互翻译',
  'sogou-web': '搜狗翻译',
  'youdao-web': '有道（免费）',
};

/** endpoint 输入框 placeholder = 出厂种子全文（空 = 用种子；仅 bing-web 消费 endpoint——域名口径，
 *  其余四 kind 固定多主机协议不消费，评审 P1-5）。 */
const TRANSLATION_ENDPOINT_SEEDS: Record<TranslationEngineKind, string> = {
  'bing-web': DEFAULT_BING_WEB_DOMAIN,
  'alibaba-web': '', // 固定多主机协议无单端点语义（评审 P1-5），endpoint 不消费
  'qq-transmart': '', // 固定多主机协议无单端点语义（评审 P1-5），endpoint 不消费
  'sogou-web': '', // 固定域协议无单端点语义（评审 P1-5），endpoint 不消费
  'youdao-web': '', // V2 webtranslate 协议固定多主机无单端点语义（评审 P1-5；W2d V1 端点种子成脏值置空）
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
// mergeGlobalUserSkills 的 engineReady 入参与状态条「已与引擎同步」徽标共用此判定。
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
  // 批次5.1-5：IM tab 激活重拉（组件 v-show 常挂，onMounted 只跑一次，切 tab 需手动刷新）。
  if (tab === 'im') void bridgeSettingsRef.value?.refresh?.();
  // MCP tab 激活重拉快照（同上：v-show 常挂，磁盘 ~/.claude.json/.mcp.json 可能已被终端改动）。
  // E1：进 tab 复位快照失效标记（非活跃期收到的信号只标 stale，此处兜底重拉）。
  if (tab === 'mcp') { mcpStalePending.value = false; void mcpSettingsRef.value?.refresh?.(); }
  // P5 网页访问 tab 激活重拉状态卡（运行状态/URL/令牌是主进程侧易变数据；保存完成后的
  // 刷新另由 watch(saveStatus) 承担）。
  if (tab === 'web') void refreshWebAccessInfo();
});

// ── 项目级 Skill 管理（方案 B 双栏 master-detail，2026-09-17）─────────────────
// 作用域状态：'global' = 用户级（~/.claude/skills，快照 user-skill 子集）；
// 'project' = 某历史目录（主进程直读 <dir>\.claude\skills 的磁盘全集，不经引擎探测）。
type SkillScope = { kind: 'global' } | { kind: 'project'; path: string };
const skillScope = ref<SkillScope>({ kind: 'global' });
const projectDirs = ref<ProjectDirEntry[]>([]);

// C-4（review 2026-09-18 §3-6）：请求代际守卫（先例 config-store.nativeSettingsDiagnosticRequestId
// 同款）——慢旧响应乱序返回时不得覆盖新请求结果（坏目录场景旧响应可拖秒级）；与 P2-4 的
// in-flight 共享叠加（共享消并发、代卫消串行乱序）。
let projectDirsRequestId = 0;

// C-5（review 2026-09-18 §3-7）：装载状态——首拍 rail 不再误显「0 个目录」；reject 不再静默
// 永久退化（错误可见 + rail 重试入口）。失败仍保留旧值不抛页面（B9 语义不变）。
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
// 内容不可信时不覆盖槽/不置就绪旗标（X-1/X-2 门控自然兜住），rail 以独立轻提示呈现（不写
// projectDirsError：项目目录与用户根两源独立）；每次装载前复位，不跨拍残留。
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
    // 则保留旧映射，消费旧值为已申报残面）；不写 projectDirsError（两源独立），rail 独立超时提示。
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
async function handleGlobalSkillRefresh(): Promise<void> {
  await Promise.allSettled([commandStore.refreshGlobal(), ensureProjectDirs({ bypassCache: true })]);
}

// P2a（2026-11-27 计划 §2.4）：「添加项目目录」入口——应用内跨端目录选择器（严禁原生
// dialog.showOpenDialog，Electron 与网页版行为一致）→ 写入最近工作区 → bypassCache 重拉 →
// 新目录入列自动切作用域；未命中清单轻提示（collectSkillProjectDirs 收录无 skill 目录的项目，
// 仅「目录不可访问」才不命中——「超展示上限」对刚添加目录不可达：addRecentWorkspace 置顶保留、
// 满员顶出的是最早条目，P3-5/R3-F2）；ensureProjectDirs 代际守卫丢弃过期载荷时
// 中性文案并跳过切换（A-M1）。
async function onAddSkillProjectDir(): Promise<void> {
  const r = await useFsPickerStore().openFilePicker({ mode: 'directory', title: '添加项目目录以扫描 Skill' });
  if (!r || r.kind !== 'directory' || !r.dir?.trim()) return;
  // P3-5（fix-r1 round-001）：addRecentWorkspace / 重拉失败兜底 toast（不再静默吞错）。
  let landed = true;
  try {
    await window.claudeLink.addRecentWorkspace(r.dir);
    landed = await ensureProjectDirs({ bypassCache: true });
  } catch (e) {
    showToast(`添加项目目录失败：${e instanceof Error && e.message ? e.message : '请重试'}`);
    return;
  }
  // A-M1（fix-r2 round-002）：载荷被代际守卫丢弃 → 中性文案，不归因「不可访问/超上限」，跳过切换。
  if (!landed) {
    showToast('已加入工作区列表，清单刷新中，请稍后查看');
    return;
  }
  const matched = projectDirs.value.find((d) => normalizeDirKey(d.path) === normalizeDirKey(r.dir));
  if (matched) {
    skillScope.value = { kind: 'project', path: matched.path };
  } else {
    // P3-5：文案对齐收录语义——collectSkillProjectDirs 收录无 skill 目录的项目（列表可见），
    // 未命中 = 目录不可访问（R3-F2/M-A-3：「超展示上限」对刚添加目录不可达，满 12 条顶出的是最早条目）。
    showToast('已加入工作区列表，但未在当前项目清单中加载（可能目录不可访问）');
  }
}

// P2b（方案 C 总览卡）：作用域切换下拉（原生 select，键盘可达）。
function onScopeSelectChange(e: Event): void {
  const v = (e.target as HTMLSelectElement).value;
  if (v === '__global__') {
    skillScope.value = { kind: 'global' };
    return;
  }
  const matched = projectDirs.value.find((d) => d.path === v);
  if (matched) skillScope.value = { kind: 'project', path: matched.path };
}

// R-3 幽灵作用域回退：现查刷新后选中目录已不在清单（被删/淘汰）→ 自动回全局作用域。
// A-2/D-10（review 2026-09-18）：比较改 normalizeDirKey 相等——原 path 原串全等在同键不同写法
//（recent 淘汰换幸存串：大小写/斜杠/尾分隔符）时误判「不在清单」→ 误回退全局；用户停在全局
// 时不触发。已知限制（登记不实施）：realpath 级等价类（映射盘↔UNC/8.3/\\?\）不在归一范围。
watch(projectDirs, (dirs) => {
  const scope = skillScope.value;
  if (scope.kind === 'project' && !dirs.some((d) => normalizeDirKey(d.path) === normalizeDirKey(scope.path))) skillScope.value = { kind: 'global' };
});

// UI13-P8（契约 #4 后半）：项目 Skill 目录清单变化信号（skills:projectDirsChanged）——Skill tab
// 活跃时收到即重拉项目清单（主进程 watcher 指纹变化 → 广播，含会话自建目录；非活跃 tab 忽略，
// 进 tab 时既有现查兜底）。订阅生命周期随页面（ConfigPage 路由级挂载）；stop 句柄卸载反注册。
let stopSkillDirsChanged: (() => void) | null = null;
onMounted(() => {
  stopSkillDirsChanged = window.claudeLink.onSkillsProjectDirsChanged(() => {
    if (activeTab.value === 'skill') void ensureProjectDirs();
  });
});

// E1（2026-11-15 eight-issues）：MCP 快照失效信号订阅（mcp:snapshotChanged，E2 广播面）——与
// stopSkillDirsChanged 并列同形态：MCP tab 活跃即重拉快照；非活跃仅标 stale（mcpStalePending，
// 消费面=MCP tab `tab--stale` 提示点，P3-5 接线 2026-11-19；进 tab 时 activeTab watch mcp 分支
// 复位 false+既有 refresh 兜底重拉，点随之消失）。订阅生命周期随页面；
// 卸载时 stop 句柄 + 通道级 removeMcpSnapshotListener 双重反注册。
let stopMcpSnapshotChanged: (() => void) | null = null;
const mcpStalePending = ref(false);
onMounted(() => {
  stopMcpSnapshotChanged = window.claudeLink.onMcpSnapshotChanged(() => {
    if (activeTab.value === 'mcp') void mcpSettingsRef.value?.refresh?.();
    else mcpStalePending.value = true;
  });
});
onBeforeUnmount(() => {
  stopSkillDirsChanged?.();
  stopSkillDirsChanged = null;
  stopMcpSnapshotChanged?.();
  stopMcpSnapshotChanged = null;
  window.claudeLink.removeMcpSnapshotListener();
});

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

// P2b（方案 C 总览卡）：启用率进度微条——当前作用域 已启用 X / Y + 百分比宽度（Y=0 时空条）。
const scopeEnabledRatio = computed(() => {
  const total = scopeItems.value.length;
  const enabled = skillEnabledCount.value;
  return {
    enabled,
    total,
    percent: total > 0 ? `${Math.round((enabled / total) * 100)}%` : '0%',
  };
});

// P2a（2026-11-27 计划 §2.4）状态提示条分层徽标（诚实反馈数据来源，消除假死感）：
// 引擎 ready/empty →「已与引擎同步 · HH:mm:ss」；探测中已有磁盘数据 →「本地磁盘直读（引擎后台
// 同步中…）」；探测中无磁盘数据 →「正在从 Claude Code 引擎探测全局 Skill…」；error/degraded →
// 错误文案 + 醒目「重试引擎探测」（状态条既有通道），磁盘直读卡片仍可见可开关。
const syncSourceBadge = computed<{ text: string; tone: 'ok' | 'disk' | 'pending' | 'error' | 'proj' }>(() => {
  if (skillScope.value.kind === 'project') {
    return projectDirsPending.value
      ? { text: '正在重新枚举项目目录…', tone: 'pending' }
      : { text: '已从磁盘枚举当前清单', tone: 'proj' };
  }
  const st = commandStore.globalSnapshot?.status;
  if (st === 'ready' || st === 'empty') {
    const at = commandStore.globalSnapshot?.updatedAt;
    const hhmmss = at && !Number.isNaN(new Date(at).getTime()) ? new Date(at).toTimeString().slice(0, 8) : '';
    return { text: hhmmss ? `已与引擎同步 · ${hhmmss}` : '已与引擎同步', tone: 'ok' };
  }
  if (st === 'degraded' || st === 'error') return { text: '引擎探测异常，可重试', tone: 'error' };
  if (userSkillsDisk.value.length > 0) return { text: '本地磁盘直读（引擎后台同步中…）', tone: 'disk' };
  return { text: '正在从 Claude Code 引擎探测全局 Skill…', tone: 'pending' };
});

// P2b（方案 C）：卡片首字母软底图标章文本——kebab/snake 名取前两段首字母，其余取前两字符。
function monogramOf(name: string): string {
  const parts = name.split(/[-_.]/).filter(Boolean);
  if (parts.length >= 2 && parts[0][0] && parts[1][0]) return (parts[0][0] + parts[1][0]).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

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

// 左栏每行 meta 的已启用计数（零后端，按 skillOverrides 现值派生）。
// R-1：全局行改按 skillKey（目录名口径）与开关/统计卡同键——旧 s.name 口径对 fm≠dir 条目
// 读无效键，计数与卡片开关态相悖。
const globalEnabledCount = computed(() => userSkills.value.filter((s) => isSkillEnabled(skillKey(s))).length);
function projectEnabledCount(dir: ProjectDirEntry): number {
  return dir.skills.filter((s) => isSkillEnabled(skillKey(s))).length;
}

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

// 双栏后项目条目非 SdkCommand，按结构最小宽度取 { name, dirName? }（开关只消费开关键 skillKey，
// 按目录名全局生效——键名口径见 skillKey 注释）。
function handleSkillToggle(skill: { name: string; dirName?: string }, e: Event): void {
  setSkillEnabled(skillKey(skill), (e.target as HTMLInputElement).checked);
}

// 统计随开关实时重算（当前作用域全集：全局 user-skill / 项目磁盘全集）；无障碍播报见模板 sr-only。
const skillEnabledCount = computed(() => scopeItems.value.filter((s) => isSkillEnabled(skillKey(s))).length);
const skillDisabledCount = computed(() => scopeItems.value.length - skillEnabledCount.value);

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
</script>

<template>
  <section class="settings">
    <div class="settings-inner" :style="{ '--col-w': 'min(100%, var(--chat-bottom-max-width))' }">
    <header class="page-head">
      <button class="back-button" type="button" @click="router.push('/')">← 返回会话</button>
    </header>

    <!-- CLI Status Banner -->
    <div v-if="store.detectingCli" class="banner banner--info">正在检测 Claude Code CLI...</div>
    <div v-else-if="store.cliStatus?.installed" class="banner banner--ok">
      ✅ Claude Code CLI 已安装 — {{ store.cliStatus.version }} ({{ store.cliStatus.path }})
    </div>
    <div v-else class="banner banner--warn">
      ⚠️ 未检测到 Claude Code CLI。请先安装：npm install -g @anthropic-ai/claude-code
    </div>

    <div v-if="toast" :class="['toast', `toast--${toastType}`]">{{ toast }}</div>
    <div v-if="store.error && !toast" class="toast toast--error">{{ store.error }}</div>

    <!-- 配置/数据存储目录（点 4：让用户知道配置信息存在哪）-->
    <details v-if="store.storageInfo" class="storage-info">
      <summary>配置与数据存储目录</summary>
      <div class="storage-info__body">
        <div><span>根目录</span><code>{{ store.storageInfo.userData }}</code></div>
        <div><span>配置文件</span><code>{{ store.storageInfo.config }}</code></div>
        <div><span>工作空间历史</span><code>{{ store.storageInfo.workspaces }}</code></div>
        <div><span>会话数据库</span><code>{{ store.storageInfo.db }}</code></div>
      </div>
    </details>

    <details v-if="store.nativeSettingsDiagnostic" class="storage-info native-settings-diagnostic">
      <summary>Claude Code 原生 settings 诊断</summary>
      <div class="storage-info__body">
        <div><span>工作目录</span><code>{{ store.nativeSettingsDiagnostic.cwd }}</code></div>
        <div><span>生效键名</span><code>{{ store.nativeSettingsDiagnostic.effectiveKeys.join(', ') || '（无）' }}</code></div>
        <!-- G2 警示：原生层敏感 env 键名（只显键名，值零泄露）；三层全空整块不渲染。 -->
        <template v-if="store.nativeSettingsDiagnostic.envKeysBySource.length > 0">
          <div>
            <span>env 警示</span>
            <code>原生 settings env 影响连接的键（值不显示）：原生层优先级 managed &lt; user &lt; project &lt; local &lt; Claude Link 显式注入，下列键会参与会话连接</code>
          </div>
          <div v-for="entry in store.nativeSettingsDiagnostic.envKeysBySource" :key="entry.source + entry.path">
            <span>{{ entry.source }} 层</span>
            <code>{{ entry.path }}：{{ entry.envKeys.join('、') }}</code>
          </div>
        </template>
        <div><span>CLAUDE.md 候选</span><code>{{ store.nativeSettingsDiagnostic.claudeMdCandidates.join(', ') || '（无）' }}</code></div>
        <div>
          <span>settings 来源</span>
          <code>{{ store.nativeSettingsDiagnostic.sources.map((source) => source.source + (source.path ? ` (${source.path})` : '')).join(' → ') || '（无）' }}</code>
        </div>
      </div>
    </details>

    <!-- 高级 JSON 编辑器已随多供应商化移除（连接配置由供应商库维护；
         config.advancedJson 仍承载全局 permissions/hooks/env，暂无 UI 维护入口）-->

    <!-- 分类标签页与保存状态同行，保存反馈靠右对齐 -->
    <div class="tabs-row">
      <nav class="tabs" aria-label="设置分类">
        <button type="button" :class="['tab', { 'tab--active': activeTab === 'connection' }]" @click="activeTab = 'connection'">连接</button>
        <button type="button" :class="['tab', { 'tab--active': activeTab === 'behavior' }]" @click="activeTab = 'behavior'">行为</button>
        <button type="button" :class="['tab', { 'tab--active': activeTab === 'appearance' }]" @click="activeTab = 'appearance'">外观</button>
        <button type="button" :class="['tab', { 'tab--active': activeTab === 'skill' }]" @click="activeTab = 'skill'">Skill</button>
        <button type="button" :class="['tab', { 'tab--active': activeTab === 'mcp', 'tab--stale': mcpStalePending && activeTab !== 'mcp' }]" @click="activeTab = 'mcp'">MCP</button>
        <button type="button" :class="['tab', { 'tab--active': activeTab === 'im' }]" @click="activeTab = 'im'">IM</button>
        <button type="button" :class="['tab', { 'tab--active': activeTab === 'web' }]" @click="activeTab = 'web'">网页访问</button>
        <button type="button" :class="['tab', { 'tab--active': activeTab === 'about' }]" @click="activeTab = 'about'">关于</button>
      </nav>
      <div class="save-actions">
        <span v-if="saveStatus !== 'idle'" :class="['save-badge', `save-badge--${saveStatus === 'projection-failed' ? 'saved' : saveStatus}`]">
          <span v-if="saveStatus === 'saving'" class="save-badge__dot" />
          {{ saveStatus === 'saving' ? '保存中…' : saveStatus === 'saved' ? '保存成功' : saveStatus === 'projection-failed' ? '已保存（投影失败）' : '保存失败' }}
        </span>
        <button type="button" class="test-btn" @click="handleSave">立即保存</button>
      </div>
    </div>

    <!-- 舞台：剩余全部空间；工作区填满高度并水平居中（与标题/标签同宽一列） -->
    <div class="stage">
      <div class="workbench" :class="{ 'workbench--solo': activeTab !== 'connection' }">
        <!-- 连接：供应商/模型可选项库（列表 + 详情复合面板，内部滚动；测试在模型行内） -->
        <div v-show="activeTab === 'connection'" class="wb-connection">
          <ProviderManager />
        </div>

        <!-- 行为：轮次 / 队列间隔 / 默认思考强度（内部排版沿用原字段，仅装入统一面板） -->
        <div v-show="activeTab === 'behavior'" class="solo-card">
          <div class="mscroll">
            <div class="section">
              <h3 class="section-title">行为</h3>
              <label class="field">
                <span class="field-label">最大轮次</span>
                <span class="field-desc">单次会话最大工具调用轮数（<code>--max-turns</code>）。</span>
                <input v-model.number="store.config.maxTurns" type="number" min="1" @blur="clampMaxTurns" />
              </label>
              <label class="field field--toggle">
                <span class="field-label">开启队列任务</span>
                <span class="field-desc">开启后：回复生成中可在会话框继续输入并发送，消息与附件自动加入队列，当前回复结束后按下方间隔自动逐个执行。关闭后：回复生成中禁止发送，队列不自动执行；重新开启后点「恢复」/「立即执行」或完成一次会话可重新调度。</span>
                <input v-model="store.config.queueEnabled" type="checkbox" />
              </label>
              <label class="field">
                <span class="field-label">队列任务间隔（分钟）</span>
                <span class="field-desc">回复结束 / 上一队列任务完成后，等待多少分钟执行下一个队列任务。手填 1-60，最低 1 分钟。</span>
                <input
                  v-model.number="store.config.taskDelayMinutes"
                  type="number"
                  min="1"
                  max="60"
                  @blur="clampTaskDelayMinutes"
                />
              </label>
              <label class="field">
                <span class="field-label">默认思考强度</span>
                <span class="field-desc">新会话默认档；「工作流」档成本最高（Beta）。会话内可单独调整。</span>
                <select :value="store.config.defaultThinkingLevel" @change="handleThinkingLevelChange">
                  <option value="low">低（快速响应）</option>
                  <option value="medium">中（平衡，默认）</option>
                  <option value="high">高（深入分析）</option>
                  <option value="xhigh">超高（复杂推理）</option>
                  <option value="max">极限（最高强度，成本最高）</option>
                  <option value="ultracode">工作流（xhigh + 动态工作流，Beta）</option>
                </select>
              </label>
              <label class="field">
                <span class="field-label">默认权限</span>
                <span class="field-desc">新会话默认档；会话内可单独调整。</span>
                <select :value="store.config.permissionMode" @change="handlePermissionModeChange">
                  <option value="default">默认模式（需手动确认危险操作）</option>
                  <option value="plan">规划模式（只规划，审批后执行）</option>
                  <option value="acceptEdits">代理模式（自动提交文件编辑）</option>
                  <option value="bypassPermissions">自动模式（越过所有权限检查，谨慎使用）</option>
                </select>
              </label>
              <label class="field field--toggle">
                <span class="field-label">离开会话后通知</span>
                <span class="field-desc">窗口失焦时，任务完成/网络中断弹系统通知并闪烁任务栏。若不弹横幅，请检查 Windows 设置 → 系统 → 通知 → Claude Link 的『显示通知横幅』与专注助手。</span>
                <input v-model="store.config.notifyOnLeave" type="checkbox" />
              </label>
              <label class="field field--toggle">
                <span class="field-label">后台运行</span>
                <span class="field-desc">开启后托盘图标常驻右下角；关闭窗口最小化到托盘，右键托盘「退出」才结束程序。</span>
                <input v-model="store.config.minimizeToTray" type="checkbox" />
              </label>
              <!-- B10（D11-F1）：README「可关闭」承诺的 UI 入口——开关直写既有配置字段
                   autoRetryReasoningReplay（默认开），经 PERSISTED_FIELDS 自动保存链落盘；
                   主进程韧性层每次回合终态点读 getConfig()，保存后对后续错误即时生效。 -->
              <label class="field field--toggle">
                <span class="field-label">上游错误自动重试</span>
                <span class="field-desc">命中 reasoning_replay 等上游错误时自动原样重试一次；关闭后不再自动重发，仅提示错误。</span>
                <input v-model="store.config.autoRetryReasoningReplay" type="checkbox" />
              </label>
            </div>

            <!-- 翻译引擎（2026-11-20 第三轮 R6 p5b，01 §5.6.1）：引擎列表编辑 + 一键探测；
                 编辑走 700ms 防抖自动保存链。 -->
            <div class="section tr-eng-section">
              <h3 class="section-title">翻译引擎</h3>
              <p class="tr-eng-note">
                AI 回复翻译默认走免费网页翻译引擎组（按优先级依次尝试，失败自动降级下一引擎）；代码块不送翻。
                2026-11-22 起：仅内置五个免费网页翻译引擎，其余翻译通道已移除。
              </p>

              <!-- 引擎列表：每行 = 启用开关 + 中文名 + endpoint 覆盖（空=用种子；仅 bing-web 消费，
                   输入随评审 P1-5/P2-8 收窄到 bing-web 一行——不消费 endpoint 的引擎隐藏输入）
                   + 上移/下移。2026-11-22 扩容批次 p6/W5：添加入口整块与删除按钮随注册/付费层
                   （付费官方引擎）与模板引擎整链移除——出厂种子条目可禁不可删（保零配置回退线）。
                   p7/W4：useProxy 勾选随 google-gtx 剔除删除（kind 收窄后是对已删成员的比较；
                   useProxy 字段与 sanitize 透传保留——机械休眠面评审 P3-7）。
                   p8：出站代理输入随 P1-B 代理面回撤整链拆除（出站代理仅剩 env > 系统代理链）。 -->
              <div class="tr-eng-list">
                <div v-for="(engine, index) in trEnginesSorted" :key="engine.id" class="tr-eng-row">
                  <label class="tr-eng-switch" :title="engine.enabled ? '已启用（点击禁用）' : '已禁用（点击启用）'">
                    <input v-model="engine.enabled" type="checkbox" />
                    <span>{{ engine.enabled ? '启用' : '禁用' }}</span>
                  </label>
                  <span class="tr-eng-name">{{ translationKindName(engine.kind) }}</span>
                  <span v-if="engine.order === 0" class="tr-eng-first">优先</span>
                  <input
                    v-if="engine.kind === 'bing-web'"
                    v-model="engine.endpoint"
                    class="tr-eng-endpoint"
                    type="text"
                    :placeholder="TRANSLATION_ENDPOINT_SEEDS[engine.kind]"
                    title="端点覆盖：留空使用出厂种子"
                  />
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

        <!-- 外观：主题（ThemeSelector 9 卡网格）+ 字号（r9：原有内容原样保留） -->
        <div v-show="activeTab === 'appearance'" class="solo-card">
          <div class="mscroll">
            <div class="section">
              <h3 class="section-title">外观</h3>
              <ThemeSelector :selected-id="store.config.themePaletteId" @select="handleThemeSelect" />
              <label class="field">
                <span class="field-label">字号</span>
                <span class="field-desc">小/中/大三档，全局缩放所有文字与间距</span>
                <select :value="store.config.fontScale" @change="handleFontScaleChange">
                  <option value="small">小</option>
                  <option value="medium">中</option>
                  <option value="large">大</option>
                </select>
              </label>
            </div>
          </div>
        </div>

        <!-- IM：平台导航双栏（BridgeSettings 自管加载与状态订阅，v-show 保持常挂不重置扫码链） -->
        <div v-show="activeTab === 'im'" class="solo-card">
          <BridgeSettings ref="bridgeSettingsRef" />
        </div>

        <!-- Skill：方案 B 双栏 master-detail（左=作用域清单 rail，右=作用域详情 main）。
             全局作用域数据源 = commandStore.globalSnapshot（引擎全局探测快照）的 user-skill 子集；
             项目作用域 = 主进程直读 <dir>\.claude\skills 的磁盘全集（SKILL_PROJECT_DIRS_GET 每次进 tab 现查）。
             开关 checked = 启用，写 config.skillOverrides（键='off' 即禁用，按 Skill 名全局生效），走自动保存。 -->
        <div v-show="activeTab === 'skill'" class="solo-card">
          <div class="skill-md-body" data-testid="skill-manage-section">
            <!-- 左栏：作用域清单（全局 + 项目目录；目录 = 最近工作区 ∪ 默认工作区，已删除的不显示） -->
            <nav class="skill-md-rail" aria-label="Skill 作用域">
              <div class="skill-md-rail__head"><span>作用域</span><span>{{ projectDirs.length }} 个目录</span></div>
              <button
                type="button"
                :class="['skill-md-item', { 'skill-md-item--active': skillScope.kind === 'global' }]"
                :aria-current="skillScope.kind === 'global' ? 'true' : 'false'"
                @click="skillScope = { kind: 'global' }"
              >
                <span class="skill-md-item__top">
                  <span class="skill-md-item__dot"></span>
                  <span class="skill-md-item__name">全局 Skill</span>
                </span>
                <span class="skill-md-item__path">~/.claude/skills</span>
                <span class="skill-md-item__meta">
                  <!-- C-6 + P2a：探测中且磁盘兜底尚无数据时显「…」占位；磁盘直读已有数据立即显真实计数 -->
                  <template v-if="skillProbePending && userSkillsDisk.length === 0">共 … · … 启用</template>
                  <template v-else>共 {{ userSkills.length }} · {{ globalEnabledCount }} 启用</template>
                </span>
                <!-- S5：本次刷新新增数徽标（重进 tab 清零防陈旧常驻） -->
                <span v-if="commandStore.globalSkillDelta > 0" class="skill-md-item__delta">+{{ commandStore.globalSkillDelta }}</span>
              </button>
              <!-- C-5：项目目录装载状态行（pending 占位 / error 显错+重试，重调 ensureProjectDirs） -->
              <div v-if="projectDirsPending" class="skill-md-rail__status">项目目录读取中…</div>
              <div v-else-if="projectDirsError" class="skill-md-rail__status skill-md-rail__status--error">
                <span class="skill-md-rail__status-text">{{ projectDirsError }}</span>
                <button type="button" class="skill-md-rail__status-retry" @click="ensureProjectDirs()">重试</button>
              </div>
              <!-- Y-1（2026-09-19 X-123 批评审 §2）：用户根枚举超时第三态——独立轻提示（不写
                   projectDirsError，项目目录与用户根两源独立）；重试同走 ensureProjectDirs。
                   Z-1（2026-09-19 Y-1 批独立评审 §2）：文案按 userSkillDirNamesReady 分化——
                   「曾装载成功后超时」（ready=true）态开关 :disabled 只看 !ready、实际可拨，
                   改述「正在使用上次成功读取的映射」；首访（ready=false）开关真禁用（X-2 门控），
                   维持「暂不可用」 -->
              <div v-else-if="userDirNamesTimedOut" class="skill-md-rail__status skill-md-rail__status--warn">
                <span class="skill-md-rail__status-text">{{ userSkillDirNamesReady ? '用户级 Skill 键名映射读取超时，正在使用上次成功读取的映射' : '用户级 Skill 键名映射读取超时，全局开关暂不可用' }}</span>
                <button type="button" class="skill-md-rail__status-retry" @click="ensureProjectDirs()">重试</button>
              </div>
              <div class="skill-md-rail__head">
                <span>项目目录 · 来自最近工作区与会话工作目录</span><span>{{ projectDirs.length }} 个</span>
              </div>
              <button
                v-for="dir in projectDirs"
                :key="dir.path"
                type="button"
                :class="['skill-md-item', 'skill-md-item--project', { 'skill-md-item--active': skillScope.kind === 'project' && skillScope.path === dir.path }]"
                :aria-current="skillScope.kind === 'project' && skillScope.path === dir.path ? 'true' : 'false'"
                :title="dir.path"
                @click="skillScope = { kind: 'project', path: dir.path }"
              >
                <span class="skill-md-item__top">
                  <span class="skill-md-item__dot skill-md-item__dot--project"></span>
                  <span class="skill-md-item__name">{{ dir.name }}</span>
                  <span v-if="dir.isDefault" class="skill-md-tag">默认</span>
                </span>
                <span class="skill-md-item__path">{{ dir.path }}</span>
                <span class="skill-md-item__meta">共 {{ dir.skills.length }} · {{ projectEnabledCount(dir) }} 启用 · {{ dir.sessionCount }} 会话</span>
              </button>
              <!-- P2a（§2.4）：「添加项目目录」入口——应用内跨端选择器（与总览卡「＋ 添加目录」同链）。 -->
              <button type="button" class="skill-md-rail__add" data-testid="skill-add-project-dir" @click="onAddSkillProjectDir">＋ 添加项目目录</button>
              <div class="skill-md-rail__foot">目录自动来自最近工作区、会话工作目录与默认工作区；已删除的目录不再显示。开关按 Skill 名全局生效。</div>
            </nav>

            <!-- 右栏：所选作用域详情 -->
            <div class="skill-md-main">
              <div class="skill-md-main__head">
                <!-- P2b（方案 C · 柔和画布）顶部总览卡：左=作用域切换下拉（全局 + 各项目目录 + 数量）
                     + 启用率进度微条（已启用 X / Y + 同步来源徽标，P2a 四层状态）；右=自动同步开关
                     + ＋添加目录 + 立即刷新/重新枚举 主按钮。视觉基准 style-c-soft-studio.html。 -->
                <div class="skill-overview-card" data-testid="skill-overview-card">
                  <div class="skill-overview-left">
                    <!-- P2-2（fix-r1 round-001）：受控 :value 绑定（含幽灵回退/未入列态归一 __global__），
                         移除 option 多余 :selected——原非受控形态下拉选择一次后控件回显与左栏 rail、
                         添加目录、幽灵回退脱节。 -->
                    <select
                      class="skill-scope-select"
                      aria-label="切换 Skill 作用域"
                      :value="skillScope.kind === 'global' ? '__global__' : (activeProjectDir?.path ?? '__global__')"
                      @change="onScopeSelectChange($event)"
                    >
                      <option value="__global__">🌐 全局 Skill（~/.claude/skills · {{ userSkills.length }}）</option>
                      <option
                        v-for="dir in projectDirs"
                        :key="dir.path"
                        :value="dir.path"
                      >📁 {{ dir.name }}（{{ dir.skills.length }}）</option>
                    </select>
                    <div class="skill-ratio-box">
                      <div class="skill-ratio-txt">
                        <span>已启用 {{ scopeEnabledRatio.enabled }} / {{ scopeEnabledRatio.total }}</span>
                        <span :class="['skill-sync-source', `skill-sync-source--${syncSourceBadge.tone}`]" role="status">{{ syncSourceBadge.text }}</span>
                      </div>
                      <div class="skill-ratio-bar"><div class="skill-ratio-fill" :style="{ width: scopeEnabledRatio.percent }"></div></div>
                    </div>
                  </div>
                  <div class="skill-overview-right">
                    <!-- S5 同步条（仅全局作用域；P2b 起嵌入总览卡右侧，语义与契约字面不变）：自动同步开关
                         （写 config.skillAutoSync 走 PERSISTED_FIELDS 既有自动保存链）+ 本次刷新 delta +
                         手动「立即刷新」——P2a 解锁：仅随 globalRefreshing 忙态禁用（探测卡住时随时可点，
                         refreshGlobalCommands 会中止卡死探针并重启），并发 bypassCache 重拉磁盘目录。 -->
                    <div v-if="skillScope.kind === 'global'" class="skill-sync-bar" data-testid="skill-sync-bar">
                      <span class="skill-sync-bar__label">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="M21 12a9 9 0 1 1-2.64-6.36"></path><path d="M21 3v6h-6"></path>
                        </svg>
                        自动同步
                      </span>
                      <input type="checkbox" class="switch" v-model="store.config.skillAutoSync" aria-label="自动同步 Skill 变更" />
                      <span class="skill-sync-bar__hint">{{ store.config.skillAutoSync ? '目录变化自动重新探测' : '已暂停自动同步，目录变化需手动刷新' }}</span>
                      <span class="skill-sync-bar__spacer"></span>
                      <span class="skill-sync-bar__delta" v-if="commandStore.globalSkillDelta > 0">本次刷新 +{{ commandStore.globalSkillDelta }}</span>
                      <button
                        type="button"
                        :class="['skill-sync-bar__now', { 'skill-sync-bar__now--busy': commandStore.globalRefreshing }]"
                        data-testid="skill-refresh-button"
                        :disabled="commandStore.globalRefreshing"
                        @click="handleGlobalSkillRefresh"
                      >
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <path d="M21 12a9 9 0 1 1-2.64-6.36"></path><path d="M21 3v6h-6"></path>
                        </svg>
                        {{ commandStore.globalRefreshing ? '刷新中…' : '立即刷新' }}
                      </button>
                    </div>
                    <!-- 项目作用域主按钮：「重新枚举」穿透坏目录负缓存（bypassCache + dir 定向）+ 忙碌态旋转反馈 -->
                    <button
                      v-if="skillScope.kind === 'project'"
                      type="button"
                      :class="['skill-sync-bar__now', { 'skill-sync-bar__now--busy': projectDirsPending }]"
                      data-testid="skill-project-refresh"
                      :disabled="projectDirsPending"
                      title="重新枚举项目 Skill 清单"
                      @click="ensureProjectDirs({ bypassCache: true, dir: activeProjectDir?.path })"
                    >
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                        <path d="M21 12a9 9 0 1 1-2.64-6.36"></path><path d="M21 3v6h-6"></path>
                      </svg>
                      {{ projectDirsPending ? '枚举中…' : '重新枚举' }}
                    </button>
                    <button type="button" class="skill-overview-add" data-testid="skill-add-project-dir-bar" @click="onAddSkillProjectDir">＋ 添加目录</button>
                  </div>
                </div>

                <div class="skill-md-title">
                  <span class="skill-md-title__name">
                    <span :class="['skill-md-title__dot', { 'skill-md-title__dot--project': skillScope.kind === 'project' }]"></span>
                    {{ skillScope.kind === 'global' ? '全局 Skill' : activeProjectDir?.name }}
                  </span>
                  <span class="skill-md-title__path">{{ scopePathText }}</span>
                </div>
                <div class="skill-md-title__meta">
                  <template v-if="skillScope.kind === 'global'">对所有项目的会话可用</template>
                  <template v-else-if="activeProjectDir">{{ activeProjectDir.sessionCount }} 个会话在使用 · {{ activeProjectDir.isDefault ? '默认工作区' : '最近目录' }}</template>
                </div>

                <!-- 快照状态条（页面级 v-if 链，P2a 分层）：探测中且磁盘兜底无数据 → 引擎探测占位；
                     探测中已有磁盘直读 → 本地磁盘直读提示（列表立即可见，不再整页等待）；degraded+error
                     （B-1 附显式重试引擎探测，磁盘卡片仍可见可开关）。仅全局作用域渲染；ready 整条隐藏。 -->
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

                <!-- 统计三卡（随开关实时重算，作用于当前作用域）+ 无障碍播报；P2a 起由
                     !isActiveScopePending 门控——项目级作用域永不被全局探针遮挡（S2-P2-2 误导空态语义保留） -->
                <div v-if="!isActiveScopePending" class="stat-grid">
                  <div class="stat-card">
                    <span class="stat-card__num">{{ scopeItems.length }}</span>
                    <span class="stat-card__label">{{ skillScope.kind === 'global' ? '用户 Skill 总数' : '项目 Skill' }}</span>
                  </div>
                  <div class="stat-card stat-card--on">
                    <span class="stat-card__num">{{ skillEnabledCount }}</span>
                    <span class="stat-card__label">已启用</span>
                  </div>
                  <div class="stat-card stat-card--off">
                    <span class="stat-card__num">{{ skillDisabledCount }}</span>
                    <span class="stat-card__label">已禁用</span>
                  </div>
                </div>
                <span v-if="!isActiveScopePending" class="sr-only" aria-live="polite">已禁用 {{ skillDisabledCount }} 个，共 {{ scopeItems.length }} 个{{ skillScope.kind === 'global' ? '用户' : '项目' }} Skill</span>

                <!-- 工具行：搜索 + 状态过滤 chips -->
                <div class="skill-toolbar">
                  <input
                    v-model="skillSearch"
                    class="skill-search"
                    type="text"
                    placeholder="搜索 Skill 名称或描述…"
                    aria-label="搜索 Skill"
                  />
                  <div class="chips" role="group" aria-label="过滤">
                    <button type="button" :class="['chip', { 'chip--active': skillFilter === 'all' }]" @click="skillFilter = 'all'">全部</button>
                    <button type="button" :class="['chip', { 'chip--active': skillFilter === 'on' }]" @click="skillFilter = 'on'">已启用</button>
                    <button type="button" :class="['chip', { 'chip--active': skillFilter === 'off' }]" @click="skillFilter = 'off'">已禁用</button>
                  </div>
                </div>
              </div>
              <div class="skill-md-main__scroll">
                <!-- 作用域等待占位（P2a 起 isActiveScopePending 门控：项目级只看目录装载；全局级仅在
                     引擎探测中且磁盘兜底无数据时占位——磁盘直读秒开后立即出列表，不再整页等待） -->
                <div v-if="isActiveScopePending" class="skill-md-probe">
                  {{ skillScope.kind === 'global' ? '正在从 Claude Code 引擎探测已加载的 Skill…' : '正在读取项目 Skill 清单…' }}
                </div>
                <template v-else>
                  <!-- P2b 卡片网格：宽视口 3 列（中屏 2 列、窄屏 1 列，见样式区断点）；徽章用 v-if 控制（避免类 display 盖过 [hidden] 的 UA 样式坑） -->
                  <div class="skill-grid">
                    <div
                      v-for="skill in visibleSkills"
                      :key="`${skillKey(skill)}::${skill.name}`"
                      :class="['skill-card', { 'skill-card--off': !isSkillEnabled(skillKey(skill)), 'skill-card--fresh': skillScope.kind === 'global' && commandStore.lastAddedSkillNames.includes(skill.name) }]"
                    >
                      <div class="skill-card__head">
                        <!-- P2b：34×34 首字母软底图标章（方案 C monogram；项目作用域走 info 色系） -->
                        <span :class="['skill-card__monogram', { 'skill-card__monogram--project': skillScope.kind === 'project' }]" aria-hidden="true">{{ monogramOf(skill.name) }}</span>
                        <div class="skill-card__title">
                          <span class="skill-card__name">{{ skill.name }}</span>
                          <span class="skill-card__sub">
                            <!-- R-1：fm≠dir 条目「键名=目录名」小字提示（开关键口径=目录名；fm==dir 不显示） -->
                            <span
                              v-if="skill.dirName !== undefined && skill.dirName !== skill.name"
                              class="skill-card__keyhint"
                              title="该 Skill 的 frontmatter 名与目录名不一致；开关键（skillOverrides 键）使用目录名"
                            >键名 {{ skill.dirName }}</span>
                            <span v-if="dupSkillNames.has(skill.name)" class="dup-badge" title="该名称同时存在于多个作用域，开关按名全局生效">同名 · 联动</span>
                            <span v-if="!isSkillEnabled(skillKey(skill))" class="skill-card__badge">已禁用</span>
                          </span>
                        </div>
                        <!-- S5：本次刷新新增徽标（仅全局作用域消费；项目作用域卡片不受影响——磁盘现查语义） -->
                        <span
                          v-if="skillScope.kind === 'global' && commandStore.lastAddedSkillNames.includes(skill.name)"
                          class="skill-card__fresh-badge"
                          title="本次刷新新发现的 Skill"
                        >新增</span>
                        <!-- X-2/W-2（2026-09-19）：映射未就绪时全局开关键集不可信——禁用 + title 提示
                             （超时拍按 userDirNamesTimedOut 分化「键名映射读取超时/读取中」）；
                             项目条目 dirName 恒来自磁盘枚举，不受门控。 -->
                        <input
                          type="checkbox"
                          class="switch"
                          :checked="isSkillEnabled(skillKey(skill))"
                          :disabled="skillScope.kind === 'global' && !userSkillDirNamesReady"
                          :title="skillScope.kind === 'global' && !userSkillDirNamesReady ? (userDirNamesTimedOut ? '键名映射读取超时' : '键名映射读取中') : undefined"
                          :aria-label="`启用 skill ${skill.name}`"
                          @change="handleSkillToggle(skill, $event)"
                        />
                      </div>
                      <div class="skill-card__desc" :title="skill.description">{{ skill.description }}</div>
                      <div class="skill-card__foot">
                        <span :class="['skill-card__state', { 'skill-card__state--on': isSkillEnabled(skillKey(skill)) }]">
                          {{ isSkillEnabled(skillKey(skill)) ? '新会话可用' : '新会话不加载' }}
                        </span>
                        <span :class="['scope-badge', { 'scope-badge--project': skillScope.kind === 'project' }]">{{ skillScope.kind === 'project' ? '项目' : '全局' }}</span>
                      </div>
                    </div>
                    <!-- 「探测中」不显示空态（loading 且 commands 为空 ≠ 无匹配，S2-P2-2）；真零 Skill（ready 且 0 个）仍显示 -->
                    <div v-if="!isActiveScopePending && visibleSkills.length === 0" class="skill-empty">
                      <!-- C-7：全局分支三态区分——真零（引导放置）/筛选零（原文案）；探测中由外层门控承担 -->
                      <template v-if="skillScope.kind === 'global'">
                        <template v-if="userSkills.length === 0">还没有全局 Skill<br /><code>~/.claude/skills/&lt;名称&gt;\SKILL.md</code> 放置后自动出现在这里</template>
                        <template v-else>当前筛选下无匹配的全局 Skill</template>
                      </template>
                      <template v-else-if="scopeItems.length === 0">该项目还没有项目级 Skill<br /><code>{{ activeProjectDir?.path }}\.claude\skills\&lt;名称&gt;\SKILL.md</code> 放置后自动出现在这里</template>
                      <template v-else>当前筛选下无匹配的项目 Skill</template>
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
                </template>
              </div>
            </div>
          </div>
        </div>

        <!-- MCP：作用域 rail + 卡片列表双栏（McpSettings 自管加载与启停，v-show 常挂；视觉基准
             docs/prototypes/mcp-tab/round3-g13-hybrid.html。启停写 AppConfig.mcpOverrides（键带
             作用域前缀）经主进程 setMcpOverride 落盘，不经渲染层 config 整包保存链） -->
        <div v-show="activeTab === 'mcp'" class="solo-card">
          <McpSettings ref="mcpSettingsRef" />
        </div>

        <!-- 网页访问（局域网）：开关/端口/状态卡（URL+二维码）/令牌管理/Host 白名单
             （P5，docs/plans/2026-10-20-web-access-plan.md §3-P5。字段写 store.config.webAccess
             走 PERSISTED_FIELDS 自动保存链；主进程 CONFIG_SAVE 落地前 sync 即时启停，保存完成
             信号驱动状态卡刷新；web tab 激活时重拉 getInfo） -->
        <div v-show="activeTab === 'web'" class="solo-card">
          <div class="mscroll">
            <div class="section" data-testid="web-access-section">
              <h3 class="section-title">网页访问（局域网）</h3>
              <p class="webacc-note webacc-note--warn">开启后局域网内持有令牌的设备可完全操控本机 Claude Link（含文件浏览与发送），请仅在可信网络使用。</p>
              <p class="webacc-note">仅限可信局域网使用（明文 HTTP）。</p>

              <label class="field field--toggle">
                <span class="field-label">启用网页访问</span>
                <span class="field-desc">开启后本机在下方端口提供网页版界面，局域网设备扫码或复制链接（令牌在链接中）即可完整使用 Claude Link；关闭后立即停止监听并断开全部网页连接。</span>
                <input v-model="waEnabled" type="checkbox" />
              </label>

              <label class="field">
                <span class="field-label">端口</span>
                <span class="field-desc">1024–65535，保存后按新端口重启监听。网页端自行改端口会断开自身连接，建议在本机修改网页访问设置。</span>
                <input v-model.number="waPort" type="number" min="1024" max="65535" @blur="clampWaPort" />
              </label>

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
                <div v-else class="webacc-status__line">网页访问已关闭 · 局域网设备无法连接；已连接设备将被断开</div>
              </div>

              <!-- 令牌区：掩码/显示切换/复制链接/重新生成（requestConfirm 本地二次确认） -->
              <div class="field webacc-token">
                <span class="field-label">访问令牌</span>
                <span class="field-desc">令牌是网页端登录本机的唯一凭据；疑似泄漏请立即重新生成，所有网页端将被断开。</span>
                <div class="webacc-token__row">
                  <code class="webacc-token__value">{{ webAccessInfo?.token ? (showWebAccessToken ? webAccessInfo.token : maskWebAccessToken(webAccessInfo.token)) : '（未生成，开启网页访问后自动生成）' }}</code>
                  <button v-if="webAccessInfo?.token" type="button" class="webacc-btn" @click="showWebAccessToken = !showWebAccessToken">{{ showWebAccessToken ? '隐藏' : '显示' }}</button>
                  <button type="button" class="webacc-btn" :disabled="!(webAccessInfo?.urls?.length)" @click="copyWebAccessLink()">复制链接</button>
                  <button type="button" class="webacc-btn webacc-btn--danger" @click="regenerateWebAccessToken()">重新生成令牌</button>
                </div>
              </div>

              <!-- 高级：allowedHosts（隧道/反代域名）折叠行 -->
              <details class="webacc-advanced">
                <summary>高级</summary>
                <label class="field">
                  <span class="field-label">Host 白名单（allowedHosts）</span>
                  <span class="field-desc">除 localhost 与局域网 IP 外额外放行的 Host，逗号分隔（用于隧道/反向代理域名）；最多 8 条，失焦自动小写化并去重。</span>
                  <input v-model="waAllowedHostsText" type="text" placeholder="隧道/反代域名，如 link.example.top" @blur="normalizeWaAllowedHosts" />
                </label>
              </details>
            </div>
          </div>
        </div>

        <!-- 关于：扉页式（A 案 2026-09-29 重设计）——身份区+8 态更新舞台+链接行；
             更新链消费 update-store（订阅单主化），链接经 link-guard openExternal 打开（零新 IPC） -->
        <div v-show="activeTab === 'about'" class="solo-card">
          <div class="mscroll">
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
                    v-if="updateStatus === 'downloaded'"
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
              <div class="about-hero__links">
                <a class="about-link" :href="ABOUT_LINKS.repo" target="_blank" rel="noreferrer">
                  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" transform="scale(1.5)"/></svg>GitHub 仓库<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7 17 17 7"/><path d="M8 7h9v9"/></svg>
                </a>
                <a class="about-link" :href="ABOUT_LINKS.releases" target="_blank" rel="noreferrer">Releases 更新日志</a>
                <a class="about-link" :href="ABOUT_LINKS.license" target="_blank" rel="noreferrer">开源许可</a>
              </div>
              <p class="about-hero__copyright">© {{ new Date().getFullYear() }} Claude Link · MIT License</p>
            </div>
          </div>
        </div>
      </div>
    </div>
    </div>
  </section>
</template>

<style scoped>
/* r6-r9：设置页不再整页滚动——页头/标签常驻，滚动全部发生在工作区面板内部。 */
.settings {
  flex: 1 1 0;
  min-height: 0;
  width: 100%;
  display: flex;
  overflow: hidden;
}

.settings-inner {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  width: 100%;
  padding: 1.5rem 2rem 1.75rem;
}

/* 标题/标签/工作区同宽一列（宽=var(--col-w)），列在页面水平居中；列内左缘同一条竖线。 */
.page-head {
  display: flex;
  align-items: baseline;
  gap: 0.75rem;
  margin-bottom: 1rem;
  flex: none;
  width: var(--col-w);
  margin-inline: auto;
}

.back-button {
  margin-left: auto;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text);
  padding: 0.5rem 1rem;
  font-size: 0.8125rem;
  cursor: pointer;
  transition: background 0.15s, transform var(--duration-fast) var(--ease-out);
}

.back-button:hover {
  background: var(--color-panel-soft);
}

/* 家具块（横幅/toast/存储信息/操作条）与标题/标签/工作区同宽一列（用户反馈：
   这几块此前通栏偏长，须与整体列宽对齐并水平居中）。 */
.banner,
.toast,
.storage-info {
  width: var(--col-w);
  max-width: 100%;
  margin-inline: auto;
  flex: none;
}

.banner {
  border-radius: var(--radius-md);
  padding: 0.75rem 1rem;
  margin-bottom: 1.25rem;
  font-size: 0.8125rem;
}

.banner--ok {
  border: 1px solid var(--color-accent);
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
  color: var(--color-accent-strong);
}

.banner--warn {
  border: 1px solid var(--color-warn-strong);
  background: color-mix(in srgb, var(--color-warn) 12%, transparent);
  color: var(--color-warn-strong);
}

.banner--info {
  border: 1px solid var(--color-border);
  background: var(--color-panel-soft);
  color: var(--color-text-muted);
}

.toast {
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

.tabs-row {
  width: var(--col-w);
  max-width: 100%;
  margin-inline: auto;
  margin-bottom: 1.25rem;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  border-bottom: 1px solid var(--color-border);
}

.tabs-row .tabs {
  width: auto;
  margin: 0;
  border-bottom: 0;
}

.save-actions {
  display: inline-flex;
  align-items: center;
  gap: 0.625rem;
  margin-left: auto;
  padding-bottom: 0.25rem;
}

@media (max-width: 42rem) {
  .tabs-row {
    align-items: flex-end;
  }

  .save-actions {
    flex-wrap: wrap;
    justify-content: flex-end;
  }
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

.tabs {
  display: flex;
  gap: 0.25rem;
  margin-bottom: 1.25rem;
  border-bottom: 1px solid var(--color-border);
  flex: none;
  width: var(--col-w);
  margin-inline: auto;
}

.tab {
  border: 0;
  background: transparent;
  color: var(--color-text-muted);
  padding: 0.625rem 1rem;
  font-size: 0.8125rem;
  font-weight: 600;
  cursor: pointer;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  transition: color 0.15s, border-color 0.15s, transform var(--duration-fast) var(--ease-out);
}

.tab:hover {
  color: var(--color-text);
}

.tab--active {
  color: var(--color-accent-strong);
  border-bottom-color: var(--color-accent);
}

/* E1（P3-5 接线 2026-11-19）：mcpStalePending 消费面——非活跃期收到快照失效信号时 MCP tab
   显 stale 提示点（warn token 双板可用）；进 tab 即重拉+复位，点随之消失。 */
.tab--stale::after {
  content: '';
  display: inline-block;
  width: 0.375rem;
  height: 0.375rem;
  margin-inline-start: 0.375rem;
  border-radius: 50%;
  background: var(--color-warn-strong);
  vertical-align: 0.125em;
}

.save-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.25rem 0.625rem;
  border-radius: var(--radius-md);
  font-size: 0.75rem;
}

.save-badge--saving {
  background: var(--color-panel-soft);
  color: var(--color-text-muted);
}

.save-badge--saved {
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
  color: var(--color-accent-strong);
}

.save-badge--error {
  background: color-mix(in srgb, var(--color-fail) 12%, transparent);
  color: var(--color-fail-strong);
}

.save-badge__dot {
  width: 8px;
  height: 8px;
  border: 2px solid currentColor;
  border-top-color: transparent;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
  opacity: 0.7;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}

.storage-info {
  margin-bottom: 1.25rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel);
  padding: 0.625rem 0.875rem;
  font-size: 0.75rem;
  box-shadow: var(--ring-light), var(--elevation-1);
}

.storage-info summary {
  cursor: pointer;
  color: var(--color-text-muted);
}

.storage-info__body {
  display: grid;
  gap: 0.25rem;
  margin-top: 0.625rem;
}

.storage-info__body div {
  display: flex;
  gap: 0.625rem;
  align-items: baseline;
}

.storage-info__body span {
  color: var(--color-text-muted);
  min-width: 6rem;
  flex-shrink: 0;
}

.storage-info__body code {
  font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  font-size: 0.75rem;
  color: var(--color-text);
  word-break: break-all;
}

/* ── 舞台与工作区（内容列统一 800px 上限，高度自然填满）── */
.stage {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.workbench {
  flex: 1;
  display: flex;
  align-items: stretch;
  width: var(--col-w);
  margin-inline: auto;
  /* flex:1 填满 .stage（flex column）剩余高度；min-height:0 解除 flex item 的自动最小尺寸钳制，
     内容超高出面板内部滚动兜底（不再锁 3:2 比例）。 */
  min-height: 0;
}

.wb-connection {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  /* 容器查询锚点：ProviderManager 的 @container(max-width:460px) 以它为参考，
     按 workbench 实际宽度（而非视口）决定「列表+详情」双栏/堆叠。 */
  container-type: inline-size;
}

/* 行为/外观：整卡表单（solo 卡，内部滚动，全圆角）。
   必须保持 flex 布局：display:block 会让 flex:1 在 height 撑满的子元素下失效，
   工作区被内容撑破、溢出被 .settings 裁掉（字号「大」时内容超高，底部看不到）。 */
.workbench--solo {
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

/* 统计三卡（总数 / 已启用 / 已禁用），数字随开关实时重算。 */
.stat-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 0.625rem;
  margin: 1.125rem 0 1rem;
}

.stat-card {
  background: var(--color-panel-soft);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  padding: 0.75rem 0.875rem;
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
}

.stat-card__num {
  font-size: 1.375rem;
  font-weight: 700;
  line-height: 1.2;
  font-variant-numeric: tabular-nums;
  color: var(--color-text);
}

.stat-card--on .stat-card__num {
  color: var(--color-accent-strong);
}

.stat-card--off .stat-card__num {
  color: var(--color-fail-strong);
}

.stat-card__label {
  font-size: 0.75rem;
  color: var(--color-text-muted);
}

/* 工具行：搜索框 + 状态过滤 chips。 */
.skill-toolbar {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  margin-bottom: 1rem;
  flex-wrap: wrap;
}

/* input.skill-search：双类选择器压过上方 input[type='text'] 通用规则（特异性 0,1,1 同级靠后生效）。 */
input.skill-search {
  flex: 1;
  min-width: 12rem;
  width: auto;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-panel-soft);
  color: var(--color-text);
  padding: 0.5rem 0.75rem;
  font-size: 0.8125rem;
  transition: border-color var(--duration-fast) var(--ease-out), box-shadow var(--duration-fast) var(--ease-out);
}

input.skill-search:focus {
  outline: none;
  border-color: var(--color-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-accent) 18%, transparent);
}

.chips {
  display: inline-flex;
  gap: 0.375rem;
}

.chip {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-pill);
  background: var(--color-panel-soft);
  color: var(--color-text-muted);
  padding: 0.3125rem 0.75rem;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
  font-family: inherit;
  transition: color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out), border-color var(--duration-fast) var(--ease-out);
}

.chip:hover {
  color: var(--color-text);
  border-color: var(--color-border-strong);
}

.chip--active {
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
  border-color: var(--color-accent);
  color: var(--color-accent-strong);
}

/* P2b（方案 C）：卡片网格 3 列自适应——宽 3 列 / ≤64rem 中屏 2 列 / ≤46rem 窄屏 1 列（防横向溢出）。 */
.skill-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.75rem;
  margin: 0 -0.25rem;
}

@media (max-width: 64rem) {
  .skill-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 46rem) {
  .skill-grid {
    grid-template-columns: 1fr;
  }
}

/* P2b（方案 C）：柔和圆角卡（radius 14px）+ 悬停轻抬升（prefers-reduced-motion 下停用，见下方媒体查询）。
   T-F3（round-002 fix）：底色对齐方案 C 基准 --color-panel（原 --color-panel-soft 与效果图偏差）。 */
.skill-card {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  background: var(--color-panel);
  border: 1px solid var(--color-border);
  border-radius: 14px;
  padding: 0.75rem 0.875rem;
  min-width: 0;
  transition: box-shadow var(--duration-base) var(--ease-out), border-color var(--duration-base) var(--ease-out), transform var(--duration-base) var(--ease-out), opacity var(--duration-base) var(--ease-out);
}

.skill-card:hover {
  box-shadow: var(--elevation-2);
  border-color: var(--color-border-strong);
  transform: translateY(-2px);
}

@media (prefers-reduced-motion: reduce) {
  .skill-card:hover {
    transform: none;
  }
}

/* P2b：卡头 34×34 首字母软底图标章（方案 C monogram；项目作用域 info 色系语义变量）。 */
.skill-card__monogram {
  width: 34px;
  height: 34px;
  flex: none;
  display: grid;
  place-items: center;
  border-radius: 10px;
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
  color: var(--color-accent-strong);
  font-weight: 800;
  font-size: 0.8125rem;
  overflow: hidden;
}

.skill-card__monogram--project {
  background: color-mix(in srgb, var(--color-info-strong) 13%, transparent);
  color: var(--color-info-strong);
}

/* P2b：名称 + 来源子标签列（min-width: 0 防长名把开关挤出视口——P2b-E1）。 */
.skill-card__title {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
}

.skill-card__sub {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  flex-wrap: wrap;
  min-width: 0;
}

/* 禁用卡整体降不透明度 + 背景透明化，hover 恢复（启用态不动）。 */
.skill-card--off {
  opacity: 0.66;
  background: transparent;
}

.skill-card--off:hover {
  opacity: 0.85;
}

.skill-card__head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.skill-card__name {
  font-family: var(--font-mono);
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--color-text);
  word-break: break-all;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

/* R-1：fm≠dir 条目的「键名=目录名」小字提示（开关键口径在卡片上可见，避免键名歧义）。 */
.skill-card__keyhint {
  flex-shrink: 0;
  font-family: var(--font-mono);
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  word-break: break-all;
}

.skill-card__badge {
  flex-shrink: 0;
  margin-left: auto;
  padding: 0.0625rem 0.4375rem;
  border-radius: var(--radius-xs);
  font-size: 0.6875rem;
  font-weight: 600;
  border: 1px solid color-mix(in srgb, var(--color-fail) 45%, transparent);
  background: color-mix(in srgb, var(--color-fail) 12%, transparent);
  color: var(--color-fail-strong);
}

/* P2b（方案 C）：中部描述 2–3 行省略（-webkit-line-clamp: 3），长描述不出卡不溢出。 */
.skill-card__desc {
  color: var(--color-text-muted);
  font-size: 0.75rem;
  line-height: 1.45;
  min-height: 2.175rem;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.skill-card__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  margin-top: 0.25rem;
}

.skill-card__state {
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.skill-card__state--on {
  color: var(--color-accent-strong);
  font-weight: 600;
}

.skill-empty {
  grid-column: 1 / -1;
  padding: 1.75rem;
  text-align: center;
  color: var(--color-text-muted);
  font-size: 0.8125rem;
  border: 1px dashed var(--color-border);
  border-radius: var(--radius-md);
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

/* 无障碍播报（统计 aria-live）：视觉隐藏。 */
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

/* Skill 卡开关：独立 .switch（与 .field--toggle 同款 pill 形态，on=启用；卡片场景非表单行）。 */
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

/* ── Skill 管理双栏 master-detail（方案 B 骨架 + 方案 C 柔和画布视觉，2026-11-27 P2b 重构；
   视觉基准 style-c-soft-studio.html（2026-11-27 原型效果图，docs/plans 批次留档））──
   既有类名（snap-status/stat-grid/skill-toolbar/skill-search/chips/chip/skill-grid/skill-card 全家族/
   skill-empty/skill-note/switch）一律不改不删；新增 skill-md-* / skill-overview-* / skill-ratio-* /
   skill-sync-source / skill-scope-select / skill-card__monogram 等前缀类与效果图一一对应。
   P2b：全部配色统一语义 CSS 变量（项目作用域色系 = var(--color-info-strong)，零硬编码 #hex）。 */

.skill-md-body {
  flex: 1;
  display: flex;
  min-height: 0;
}

/* 左栏：作用域清单（全局 + 项目目录），自有滚动。 */
.skill-md-rail {
  width: 264px;
  flex: none;
  border-right: 1px solid var(--color-border);
  background: var(--color-panel);
  display: flex;
  flex-direction: column;
  overflow-y: auto;
}

.skill-md-rail::-webkit-scrollbar {
  width: 8px;
}

.skill-md-rail::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--color-text-muted) 28%, transparent);
  border-radius: var(--radius-pill);
}

.skill-md-rail__head {
  padding: 0.875rem 1rem 0.4375rem;
  font-size: 0.625rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  color: var(--color-text-muted);
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.skill-md-item {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 0.125rem;
  width: 100%;
  text-align: left;
  border: 0;
  background: transparent;
  padding: 0.5625rem 0.875rem 0.5625rem 1rem;
  cursor: pointer;
  font-family: inherit;
  border-left: 2px solid transparent;
  transition: background var(--duration-fast) var(--ease-out);
}

.skill-md-item:hover {
  background: var(--color-panel-soft);
}

.skill-md-item--active {
  background: var(--color-panel-soft);
  border-left-color: var(--color-accent);
}

/* active 左侧 2px 竖条：全局=accent 蓝、项目=紫。 */
.skill-md-item--project.skill-md-item--active {
  border-left-color: var(--color-info-strong);
}

.skill-md-item__top {
  display: flex;
  align-items: center;
  gap: 0.4375rem;
  min-width: 0;
}

.skill-md-item__dot {
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 50%;
  background: var(--color-accent);
  flex-shrink: 0;
}

.skill-md-item__dot--project {
  background: var(--color-info-strong);
}

.skill-md-item__name {
  font-weight: 600;
  font-size: 0.8125rem;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.skill-md-item__path {
  font-family: var(--font-mono);
  font-size: 0.6563rem;
  color: var(--color-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding-left: 0.9375rem;
}

.skill-md-item__meta {
  display: flex;
  gap: 0.375rem;
  align-items: center;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
  padding-left: 0.9375rem;
  flex-wrap: wrap;
}

/* rail 行内小 tag（「默认」）。 */
.skill-md-tag {
  flex-shrink: 0;
  font-size: 0.625rem;
  font-weight: 700;
  padding: 0.0625rem 0.375rem;
  border-radius: var(--radius-xs);
  background: color-mix(in srgb, var(--color-accent) 14%, transparent);
  color: var(--color-accent-strong);
}

/* C-5：项目目录装载状态行（pending 占位 / error 显错+重试），置于全局行与项目分组之间。 */
.skill-md-rail__status {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.4375rem 0.875rem;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
}

/* Y-1：超时第三态与错误行同色系（warn 系），语义由文字区分（超时=可自愈的降态，非硬错误）。 */
.skill-md-rail__status--error,
.skill-md-rail__status--warn {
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

.skill-md-rail__foot {
  margin-top: auto;
  padding: 0.75rem 1rem 0.875rem;
  border-top: 1px dashed var(--color-border);
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  line-height: 1.55;
}

/* 右栏：所选作用域详情（头部固定不滚 + 滚动区）。 */
.skill-md-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.skill-md-main__head {
  flex: none;
  padding: 1rem 1.25rem 0.875rem;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-panel);
}

.skill-md-title {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.skill-md-title__name {
  font-size: 0.9375rem;
  font-weight: 700;
  color: var(--color-text);
  display: inline-flex;
  align-items: center;
  gap: 0.4375rem;
}

.skill-md-title__dot {
  width: 0.5rem;
  height: 0.5rem;
  border-radius: 50%;
  background: var(--color-accent);
}

.skill-md-title__dot--project {
  background: var(--color-info-strong);
}

.skill-md-title__path {
  font-family: var(--font-mono);
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  overflow-wrap: anywhere;
}

.skill-md-title__meta {
  display: flex;
  align-items: baseline;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin: 0.25rem 0 0;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
}

/* ── P2b（方案 C · 柔和画布）顶部总览卡（视觉基准 style-c-soft-studio.html sk-hero-card）：
   panel 底 + border 描边 + radius 16px；左=作用域下拉 + 启用率微条，右=同步开关/添加目录/主按钮。 ── */
.skill-overview-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
  flex-wrap: wrap;
  background: var(--color-panel);
  border: 1px solid var(--color-border);
  border-radius: 16px;
  padding: 0.875rem 1rem;
}

.skill-overview-left {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  flex-wrap: wrap;
  min-width: 0;
}

.skill-scope-select {
  height: 2.25rem;
  max-width: 100%;
  min-width: 0;
  border: 1px solid var(--color-border-strong);
  border-radius: 10px;
  background: var(--color-panel-soft);
  color: var(--color-text);
  padding: 0 0.75rem;
  font-weight: 700;
  font-size: 0.8438rem;
  font-family: inherit;
  cursor: pointer;
}

.skill-scope-select:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

/* 启用率进度微条（已启用 X / Y + 同步来源徽标，P2a 四层状态诚实反馈）。 */
.skill-ratio-box {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  min-width: 150px;
}

.skill-ratio-txt {
  display: flex;
  justify-content: space-between;
  gap: 0.5rem;
  font-size: 0.75rem;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.skill-ratio-bar {
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--color-panel-soft);
  border: 1px solid var(--color-border);
  overflow: hidden;
}

.skill-ratio-fill {
  height: 100%;
  background: linear-gradient(90deg, var(--color-accent), var(--color-success));
  border-radius: var(--radius-pill);
  transition: width var(--duration-slow) var(--ease-out);
}

@media (prefers-reduced-motion: reduce) {
  .skill-ratio-fill {
    transition: none;
  }
}

/* 同步来源徽标（P2a 分层）：ok=已与引擎同步 / disk=本地磁盘直读 / pending=引擎探测中 /
   error=探测异常 / proj=项目磁盘现查。全部语义变量配色（零 #hex）。 */
.skill-sync-source {
  font-size: 0.6875rem;
  font-weight: 600;
  padding: 0.0625rem 0.5rem;
  border-radius: var(--radius-pill);
  white-space: nowrap;
}

.skill-sync-source--ok {
  background: color-mix(in srgb, var(--color-success) 12%, transparent);
  color: var(--color-success-strong);
}

.skill-sync-source--disk {
  background: color-mix(in srgb, var(--color-info) 12%, transparent);
  color: var(--color-info-strong);
}

.skill-sync-source--pending {
  background: color-mix(in srgb, var(--color-text-muted) 12%, transparent);
  color: var(--color-text-muted);
}

.skill-sync-source--error {
  background: color-mix(in srgb, var(--color-fail) 12%, transparent);
  color: var(--color-fail-strong);
}

.skill-sync-source--proj {
  background: color-mix(in srgb, var(--color-info-strong) 12%, transparent);
  color: var(--color-info-strong);
}

.skill-overview-right {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  flex-wrap: wrap;
  min-width: 0;
}

/* 「＋ 添加目录」轻按钮（总览卡右侧；与 rail 添加入口同链 onAddSkillProjectDir）。 */
.skill-overview-add {
  height: 2.125rem;
  border: 1px solid var(--color-border-strong);
  border-radius: 10px;
  background: var(--color-panel);
  color: var(--color-text);
  padding: 0 0.8125rem;
  font-size: 0.7813rem;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--duration-fast) var(--ease-out), border-color var(--duration-fast) var(--ease-out);
}

.skill-overview-add:hover {
  background: var(--color-panel-soft);
  border-color: var(--color-accent);
}

.skill-overview-add:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

/* rail「＋ 添加项目目录」入口（P2a §2.4：项目分组底部；原生 button 键盘可达）。 */
.skill-md-rail__add {
  margin: 0.375rem 0.75rem 0.25rem;
  padding: 0.4375rem 0.625rem;
  border: 1px dashed var(--color-border-strong);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  font-size: 0.75rem;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  text-align: center;
  transition: color var(--duration-fast) var(--ease-out), border-color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out);
}

.skill-md-rail__add:hover {
  color: var(--color-accent-strong);
  border-color: var(--color-accent);
  background: var(--color-panel-soft);
}

.skill-md-rail__add:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

/* 同步条嵌入总览卡内时的去框化（P2b：卡已提供容器感，条内控件裸排）。
   P3-4（fix-r1 round-001）：改 flex-wrap: wrap——1050–1200px 窗口关闭自动同步的长 hint 撑破右栏。 */
.skill-overview-card .skill-sync-bar {
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
  flex-wrap: wrap;
}

/* ── S5（方案 C：同步条，2026-10-22 six-issues §7.1）：自动同步开关 + 本次刷新 delta + 手动
   「立即刷新」。warn 系染色对齐效果图 docs/prototypes/pin-time-skill-2026-10-22/plan-c-timeline-sync.html
   的 CSS 变量用法（--color-warn / --color-warn-strong / color-mix 徽底）。 ── */
.skill-sync-bar {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  flex-wrap: wrap;
  margin: 0.625rem 0 0;
  padding: 0.5rem 0.875rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel);
}

.skill-sync-bar__label {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--color-text);
}

.skill-sync-bar__label svg {
  width: 0.8125rem;
  height: 0.8125rem;
  stroke: var(--color-accent-strong);
}

.skill-sync-bar__hint {
  font-size: 0.6875rem;
  color: var(--color-text-muted);
}

.skill-sync-bar__spacer {
  flex: 1;
}

.skill-sync-bar__delta {
  font-size: 0.75rem;
  font-weight: 700;
  color: var(--color-warn-strong);
  background: color-mix(in srgb, var(--color-warn) 18%, transparent);
  border-radius: var(--radius-pill);
  padding: 0.0625rem 0.5rem;
  font-variant-numeric: tabular-nums;
}

.skill-sync-bar__now {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.3125rem 0.75rem;
  border: 1px solid color-mix(in srgb, var(--color-accent) 45%, transparent);
  border-radius: var(--radius-md);
  background: color-mix(in srgb, var(--color-accent) 10%, transparent);
  color: var(--color-accent-strong);
  font-size: 0.75rem;
  font-weight: 600;
  font-family: inherit;
  cursor: pointer;
  transition: background var(--duration-fast) var(--ease-out);
}

.skill-sync-bar__now:hover:not(:disabled) {
  background: color-mix(in srgb, var(--color-accent) 18%, transparent);
}

.skill-sync-bar__now:disabled {
  opacity: 0.55;
  cursor: default;
}

.skill-sync-bar__now svg {
  width: 0.8125rem;
  height: 0.8125rem;
}

.skill-sync-bar__now--busy svg {
  animation: skill-sync-spin 0.9s linear infinite;
}

/* busy 态 svg 旋转；prefers-reduced-motion 下停用（对齐 variables.css :68-75 无障碍约定）。
   注意：本注释不得紧贴 .skill-sync-bar__now--busy svg 规则之前——regression-tests 的
   reduced-motion 覆盖扫描会把「注释+选择器」整体记为待覆盖 selector，导致误报漏覆盖。 */
@keyframes skill-sync-spin {
  to { transform: rotate(360deg); }
}

@media (prefers-reduced-motion: reduce) {
  .skill-sync-bar__now--busy svg {
    animation: none;
  }
}

/* rail「全局 Skill」条目右上角 delta 徽标（.skill-md-item 已 position: relative）。 */
.skill-md-item__delta {
  position: absolute;
  top: 0.5rem;
  right: 0.5rem;
  font-size: 0.625rem;
  font-weight: 700;
  color: var(--color-warn-strong);
  background: color-mix(in srgb, var(--color-warn) 18%, transparent);
  border-radius: var(--radius-pill);
  padding: 0 0.375rem;
  font-variant-numeric: tabular-nums;
}

/* 本次刷新新增卡片：warn 描边 + 「新增」徽标（仅全局作用域消费；项目作用域卡片不受影响）。 */
.skill-card--fresh {
  border-color: color-mix(in srgb, var(--color-warn) 45%, var(--color-border));
}

.skill-card__fresh-badge {
  flex-shrink: 0;
  font-size: 0.625rem;
  padding: 0.0625rem 0.4375rem;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--color-warn) 18%, transparent);
  color: var(--color-warn-strong);
  font-weight: 600;
}

.skill-md-main__scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 1rem 1.25rem 1.25rem;
}

.skill-md-main__scroll::-webkit-scrollbar {
  width: 8px;
}

.skill-md-main__scroll::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--color-text-muted) 28%, transparent);
  border-radius: var(--radius-pill);
}

/* 探测占位行（pending 时双作用域同门，替代网格与统计渲染）。 */
.skill-md-probe {
  padding: 1.75rem;
  text-align: center;
  color: var(--color-text-muted);
  font-size: 0.8125rem;
}

/* 作用域徽章（全局=蓝/项目=紫）与「同名 · 联动」虚线徽章（开关键空间按名全局生效的提示）。 */
.scope-badge {
  flex-shrink: 0;
  padding: 0.0625rem 0.4375rem;
  border-radius: var(--radius-pill);
  font-size: 0.625rem;
  font-weight: 700;
  border: 1px solid color-mix(in srgb, var(--color-accent) 45%, transparent);
  background: color-mix(in srgb, var(--color-accent) 10%, transparent);
  color: var(--color-accent-strong);
}

.scope-badge--project {
  border-color: color-mix(in srgb, var(--color-info-strong) 45%, transparent);
  background: color-mix(in srgb, var(--color-info-strong) 10%, transparent);
  color: var(--color-info-strong);
}

.dup-badge {
  flex-shrink: 0;
  padding: 0.0625rem 0.4375rem;
  border-radius: var(--radius-pill);
  font-size: 0.625rem;
  font-weight: 700;
  border: 1px dashed color-mix(in srgb, var(--color-warn-strong) 50%, transparent);
  color: var(--color-warn-strong);
}

/* 空态引导里的路径 code（项目零 Skill 时提示放置位置）。 */
.skill-empty code {
  font-family: var(--font-mono);
  font-size: 0.72rem;
  color: var(--color-accent-strong);
  overflow-wrap: anywhere;
}

/* ════════ 关于 tab 扉页式（2026-09-29 A 案，自 docs/prototypes/about-tab/a-identity-hero.html 移植，
   px→rem 换算、类名统一 about- 前缀；颜色全部现有 token）════════ */
.about-hero {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 3rem 2rem 1.75rem;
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

/* 更新舞台：八态共用容器，min-height 预留防态切换布局跳动（CLS）。 */
.about-stage {
  width: min(28.75rem, 100%);
  min-height: 13rem;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.875rem;
  padding: 1.5rem 0 0.25rem;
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

/* 更新说明折叠（有 releaseNotes 才渲染，默认折叠）。 */
.about-notes {
  width: min(28.75rem, 100%);
  margin: 1rem 0 0;
  text-align: left;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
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

/* 底部链接行 + 版权。 */
.about-hero__links {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  align-items: center;
  gap: 0.25rem 1rem;
  margin-top: 1.75rem;
  padding-top: 1rem;
  border-top: 1px solid var(--color-border);
  width: min(28.75rem, 100%);
}

.about-link {
  display: inline-flex;
  align-items: center;
  gap: 0.3125rem;
  color: var(--color-text-muted);
  font-size: 0.78125rem;
  text-decoration: none;
  padding: 0.25rem 0.125rem;
  border-radius: var(--radius-xs);
  transition: color var(--duration-fast) var(--ease-out);
}

.about-link svg {
  width: 13px;
  height: 13px;
}

.about-link:hover {
  color: var(--color-accent-strong);
}

.about-hero__copyright {
  margin: 0.875rem 0 0;
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  opacity: 0.8;
}

.about-hero__build {
  font-size: 0.72rem;
  opacity: 0.5;
}

/* 检查中/安装中的图标章旋转停转（与 .save-badge__dot 的 main.css 全局覆盖同款语义；
   回归钉要求每个 infinite 动画选择器都有 prefers-reduced-motion 覆盖）。 */
@media (prefers-reduced-motion: reduce) {
  .about-spin {
    animation: none;
  }
}

/* ── 网页访问（局域网）节（P5）：仅状态卡/二维码/令牌行/折叠行小件；
   开关行/端口行/Host 白名单行复用既有 .field/.field--toggle/.section 体系。 ── */
.webacc-note {
  color: var(--color-text-muted);
  font-size: 0.75rem;
  line-height: 1.5;
  margin: 0.25rem 0 0;
}

.webacc-note--warn {
  color: var(--color-danger);
}

.webacc-status {
  display: grid;
  gap: 0.625rem;
  padding: 0.875rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel-soft);
  margin: 0.875rem 0;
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

.webacc-token {
  border-top: 1px solid var(--color-border);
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

.tr-eng-endpoint {
  flex: 1;
  min-width: 12rem;
  font-family: var(--font-mono);
  font-size: 0.6875rem;
  padding: 0.3125rem 0.5rem;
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

</style>

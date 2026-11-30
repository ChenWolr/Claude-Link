<script setup lang="ts">
// BridgeSettings.vue — 设置页 IM tab 内容（P8 ui-v2：顶部 3 平台卡片切换 im-tabs，
// 视觉基准 docs/prototypes/ui-five-points-2026-11-29/option-a-zcode-native-v2.html IM 机器人区域；
// 方案 D 嵌套左栏双栏版式已随本点移除）。
// 保存语义：字段 blur / 开关 change 即 bridgeSaveConfig（掩码规则由主进程处理，密钥不回显）。
// 状态：挂载时 bridgeGetStatus 拉快照 + onBridgeStatusChanged 订阅增量；
// v-show 常挂（ConfigPage IM tab 门控），切 tab 不卸载、扫码轮询链不中断。
// P4 桥（ui-v2）：本组件是 IM 平台状态数据的在手方——watchEffect 实时回写桥接层
// settingsNavMeta.imActive（侧栏导航绿点单源，ConfigPage refreshImNavMeta 仅作切 tab 兜底）。
import { computed, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue';
import { useFsPickerStore } from '../../stores/fs-picker-store';
import { useInteractionStore } from '../../stores/interaction-store';
import { settingsNavMeta } from '../../composables/use-settings-nav-bridge';
import type { BridgeConfigGetResult, BridgeConfigSaveInput, BridgeBindingView, BridgePlatformStatus, BridgePlatformStatusEntry, BridgeFeishuTestResult } from '../../../shared/types/bridge';

const claude = window.claudeLink;
// 自绘文件选择器（T3）：选目录不再走主进程原生弹窗，改渲染层 FilePickerDialog 单例。
const fsPickerStore = useFsPickerStore();
// H5：统一确认体系（requestConfirm 渲染进程内 confirm，不经主进程）——微信退出登录 danger 二次确认载体。
const interactionStore = useInteractionStore();

const config = ref<BridgeConfigGetResult | null>(null);
const statuses = ref<BridgePlatformStatusEntry[]>([]);
const bindings = ref<BridgeBindingView[]>([]);
const saveError = ref('');
// 飞书 appId 即时校验（批次1.3）：blur 时格式非法 → 红字且不触发保存。
const appidError = ref('');

// 飞书表单
const feishuAppSecret = ref('');
const feishuTesting = ref(false);
const feishuTestResult = ref<BridgeFeishuTestResult | null>(null);
// B4：测试结果自动消失（仅 ok=true 60s 后清；失败保留供查看）。
let feishuTestResultTimer: number | undefined;
function clearFeishuTestResultTimer(): void {
  if (feishuTestResultTimer !== undefined) {
    window.clearTimeout(feishuTestResultTimer);
    feishuTestResultTimer = undefined;
  }
}

// 微信扫码
const qrDataUrl = ref('');
const qrQrcodeId = ref('');
const qrLoginBusy = ref(false);
const qrExpired = ref(false);
const qrError = ref('');
const QR_POLL_INTERVAL_MS = 4000;
let qrTimer: number | undefined;
let qrPollDisposed = false; // 卸载后不再链式排下一轮（防在途 poll 回来后泄漏定时器）
let qrErrorStreak = 0; // 批次5.1-3：连续 error 计数（<3 不断链；任意非 error 态清零）
let qrAutoRefetch = 0; // B1：自动换码已用额度（用户点击重置）
let stopStatusChanged: (() => void) | null = null;

function statusOf(platform: 'feishu' | 'wechat'): BridgePlatformStatusEntry | undefined {
  return statuses.value.find((s) => s.platform === platform);
}

// 批次3.3：loadAll/save 快照与状态推送的竞态代际守卫——推送回调推进代际，
// 在途拉取回来时若代际已变（推送更新过）则丢弃旧快照，防旧状态覆盖新推送。
let pushGen = 0;

// 批次3.1：平台面板内联错误（不再仅 hover title）；超 140 字截断。
function paneError(platform: 'feishu' | 'wechat'): string {
  return statusOf(platform)?.error ?? '';
}
function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

// 批次3.4：重连按钮 busy 锁（全局单飞；未启用平台禁用由模板 :disabled 承担）。
const restarting = ref<'' | 'feishu' | 'wechat'>('');

function wechatSessionExpired(): boolean {
  return statusOf('wechat')?.status === 'error' && (statusOf('wechat')?.error ?? '').includes('session expired');
}

// C2：已连接超 2 分钟且无新入站 → 自查引导（最常见故障=事件订阅未开/未发布版本）。
function staleInbound(platform: 'feishu' | 'wechat'): boolean {
  void nowTick.value; // 响应式依赖：60s tick 驱动重算
  const s = statusOf(platform);
  if (!s || s.status !== 'connected' || !s.connectedAt) return false;
  if (s.lastInboundAt && s.lastInboundAt >= s.connectedAt) return false;
  return Date.now() - s.connectedAt > 120_000;
}

async function loadAll(): Promise<void> {
  try {
    config.value = await claude.bridgeGetConfig();
    const gen = pushGen;
    const st = await claude.bridgeGetStatus();
    if (gen === pushGen) statuses.value = st; // 在途期间推送已更新 → 丢弃旧快照
    bindings.value = await claude.bridgeListBindings();
    saveError.value = ''; // 批次5.1-1：成功加载即清（transient 错误不跨加载滞留）
  } catch (e) {
    saveError.value = `加载 IM 机器人配置失败：${e instanceof Error ? e.message : String(e)}`;
  }
}

async function save(patch: BridgeConfigSaveInput): Promise<void> {
  saveError.value = '';
  try {
    config.value = await claude.bridgeSaveConfig(patch);
    const gen = pushGen;
    const st = await claude.bridgeGetStatus();
    if (gen === pushGen) statuses.value = st;
  } catch (e) {
    saveError.value = `保存失败：${e instanceof Error ? e.message : String(e)}`;
  }
}

// ── 飞书 ──

// 批次5.1-6：appId 输入框本地 ref（v-model）——testFeishu 先用当前输入框值保存再测（E5-2 混测修正）。
const feishuAppIdInput = ref('');
watch(config, (c) => { feishuAppIdInput.value = c?.feishu.appId ?? ''; });

// appId blur 保存（批次1.3 即时校验 + 批次5.1-6 本地 ref）：非空且格式非法 → 红字 early return，
// 不触发 save；空值放行（交由主进程既有「凭据未配置完整」路径）；主进程保存路径另有同款正则兜底。
function saveFeishuAppId(): void {
  const value = feishuAppIdInput.value.trim();
  if (value && !/^cli_[0-9a-fA-F]{16}$/.test(value)) {
    appidError.value = 'App ID 格式应为 cli_ 开头的 20 位字符';
    return;
  }
  appidError.value = '';
  void save({ feishu: { appId: value } });
}

async function saveFeishuSecret(): Promise<void> {
  // 掩码语义在主进程：空串=清除，'********'=保留。输入框不回显已存密钥。
  const incoming = feishuAppSecret.value;
  if (!incoming) return; // blur 时无输入不触发保存
  await save({ feishu: { appSecret: incoming } });
  feishuAppSecret.value = '';
}

async function testFeishu(): Promise<void> {
  feishuTesting.value = true;
  clearFeishuTestResultTimer(); // B4：新测试清旧定时器
  feishuTestResult.value = null;
  try {
    // 批次5.1-6（E5-2 混测修正）：先用当前输入框值保存，再以「已保存凭据」做连通测试。
    await save({ feishu: { appId: feishuAppIdInput.value.trim() } });
    // 输入框有新密钥用新值，否则主进程用已存密文（掩码语义）。
    feishuTestResult.value = await claude.bridgeTestFeishu({
      appId: config.value?.feishu.appId,
      appSecret: feishuAppSecret.value || undefined,
    });
    // B4：成功结果 60s 自动清（失败保留——错误要留着看）。
    if (feishuTestResult.value?.ok) {
      clearFeishuTestResultTimer();
      feishuTestResultTimer = window.setTimeout(() => {
        feishuTestResultTimer = undefined;
        feishuTestResult.value = null;
      }, 60_000);
    }
  } catch (e) {
    feishuTestResult.value = { ok: false, detail: e instanceof Error ? e.message : String(e) };
  } finally {
    feishuTesting.value = false;
  }
}

// ── 微信 ──

async function startQrcodeLogin(opts?: { auto?: boolean }): Promise<void> {
  // B1：用户点击（非 auto）重置自动换码额度；auto 不重置。
  if (!opts?.auto) qrAutoRefetch = 0;
  // R2 观察：扫码在途再点会产生双轮询链——先终止旧链（清 id 使旧链回来后不再续排）再开新链。
  if (qrQrcodeId.value) {
    stopQrcodePoll();
    qrQrcodeId.value = '';
  }
  qrLoginBusy.value = true;
  qrExpired.value = false;
  qrError.value = '';
  qrErrorStreak = 0;
  try {
    const qr = await claude.bridgeWechatQrcode();
    qrDataUrl.value = qr.qrcodeDataUrl;
    qrQrcodeId.value = qr.qrcodeId;
    stopQrcodePoll();
    // 首查；后续由 pollQrcodeStatus 完成后链式自排（review P3e，防长轮询在途请求堆积）。
    await pollQrcodeStatus();
  } catch (e) {
    // 批次5.1-1/2：扫码失败走独立 qrError 槽位（不再占用 saveError），并清残留二维码。
    qrDataUrl.value = '';
    qrQrcodeId.value = '';
    qrError.value = `获取微信登录二维码失败：${e instanceof Error ? e.message : String(e)}`;
  } finally {
    qrLoginBusy.value = false;
  }
}

async function pollQrcodeStatus(): Promise<void> {
  // R2 观察：快照本轮链的 qrcodeId——长轮询在途时旧链与新链（再点登录）可能并存，
  // 全程以局部 id 收发，尾部重排前校验仍是本链，防旧链回来续排产生双链。
  const id = qrQrcodeId.value;
  if (!id) return;
  let settled = false; // 终态（confirmed/expired/error）→ 停止轮询
  try {
    const r = await claude.bridgeWechatQrcodeStatus(id);
    if (r.status === 'confirmed') {
      qrErrorStreak = 0;
      qrAutoRefetch = 0;
      settled = true;
      stopQrcodePoll();
      qrDataUrl.value = '';
      qrQrcodeId.value = '';
      await loadAll();
    } else if (r.status === 'expired') {
      qrErrorStreak = 0;
      settled = true;
      stopQrcodePoll();
      qrDataUrl.value = '';
      qrQrcodeId.value = '';
      // B1：自动换码限 2 次（防无人值守无限刷）；第 3 个 expired 停手转手动。
      if (qrAutoRefetch < 2 && !qrPollDisposed) {
        qrAutoRefetch += 1;
        // R2 竞态收口：错开外层扫码调用的 await 栈——首轮 expired 时其 finally 会释放
        // 内层刚置的 qrLoginBusy，窗口期手动点击可双取码；0ms 后外层已收口、锁语义恢复。
        window.setTimeout(() => {
          if (!qrPollDisposed) void startQrcodeLogin({ auto: true });
        }, 0);
      } else {
        qrExpired.value = true;
      }
    } else if (r.status === 'error') {
      // review P3b：错误文案透传；批次5.1-3：轮询容错——1-2 次链路抖动不断链（继续重排），
      // 连续 3 次 error 才 settled 断链展示（修「一次网络抖动作废整条扫码链」）。
      qrErrorStreak += 1;
      if (qrErrorStreak >= 3) {
        settled = true;
        stopQrcodePoll();
        qrDataUrl.value = '';
        qrQrcodeId.value = '';
        qrError.value = r.error;
      }
    } else {
      qrErrorStreak = 0; // wait/scaned：链路健康，清容错计数
    }
  } catch {
    // 单次轮询失败静默（下轮再试）
  }
  // 链式轮询：本次完成（含失败）后才排下一次，防 35s 长轮询在途时请求堆积（review P3e）；
  // 重排前校验 qrQrcodeId 仍是本链快照 id——旧链在途回来（已被新链替换/终止）不再排程（R2 观察）。
  if (!settled && !qrPollDisposed && qrQrcodeId.value === id) {
    qrTimer = window.setTimeout(() => {
      qrTimer = undefined;
      void pollQrcodeStatus();
    }, QR_POLL_INTERVAL_MS);
  }
}

function stopQrcodePoll(): void {
  if (qrTimer !== undefined) {
    window.clearTimeout(qrTimer);
    qrTimer = undefined;
  }
}

async function wechatLogout(): Promise<void> {
  // H5：退出前 danger 二次确认（统一确认体系 requestConfirm，渲染层本地、不经主进程；
  // 两选项 confirm 非 alert 形态 → InteractionPrompt Esc 分支判定 cancel，Esc=取消零新增代码）。
  const ok = await interactionStore.requestConfirm({
    title: '退出微信登录',
    message: '退出后微信私聊不再同步；重新扫码登录即可恢复。',
    confirmText: '退出登录',
    cancelText: '取消',
    danger: true,
  });
  if (!ok) return;
  // 清 token=存空串（主进程 resolveSecretPatch 空串→null）。
  qrDataUrl.value = '';
  await save({ wechat: { botToken: '' } });
}

// A14（D12-F2）：清除飞书授权用户——owner 失配（他人抢注/换账号/应用重建）后机器人对所有人
// 静默且无任何 UI 线索，此前只能手改 profiles.json。传空串走 bridgeSaveConfig 既有清除语义
//（init.ts ''→null，纯数据落盘不动平台——进行中桥接回合不中断）；manager 每条消息现读
// profiles，下一个私聊用户自动重新捕获。两段式按钮承载二次确认（渲染层无 window.confirm
// 先例）：首击进入 armed 态 + 3s 自动退出，二击才执行；保存成功后 Owner 行随
// config.feishu.ownerOpenId 置 null 消失，回到「等待首个私聊用户」态，重复点击天然幂等。
const feishuClearArmed = ref(false);
let feishuClearArmTimer: ReturnType<typeof setTimeout> | null = null;
async function clearFeishuOwner(): Promise<void> {
  if (!feishuClearArmed.value) {
    feishuClearArmed.value = true;
    if (feishuClearArmTimer) clearTimeout(feishuClearArmTimer);
    feishuClearArmTimer = setTimeout(() => { feishuClearArmed.value = false; }, 3000);
    return;
  }
  if (feishuClearArmTimer) {
    clearTimeout(feishuClearArmTimer);
    feishuClearArmTimer = null;
  }
  feishuClearArmed.value = false;
  await save({ feishu: { ownerOpenId: '' } });
}

// 批次5.2-5：微信授权用户展示（bindings 匹配 displayName；无匹配回退 userId 前 8 位 + …）。
const wechatOwnerUserId = computed(() => config.value?.wechat.ownerUserId ?? null);
const wechatOwnerName = computed(() => {
  const uid = wechatOwnerUserId.value;
  if (!uid) return '';
  const b = bindings.value.find((x) => x.platform === 'wechat' && x.userId === uid);
  return b?.displayName || `${uid.slice(0, 8)}…`;
});

// C3：飞书 owner 从绑定行解析昵称（对齐 wechatOwnerName 模式）；
// 无绑定/无昵称回退裸 openId 原样显示（不显示 undefined/空）。
const feishuOwnerName = computed(() => {
  const oid = config.value?.feishu.ownerOpenId;
  if (!oid) return '';
  return bindings.value.find((x) => x.platform === 'feishu' && x.userId === oid)?.displayName ?? '';
});

async function pickWorkingDir(): Promise<void> {
  const r = await fsPickerStore.openFilePicker({ mode: 'directory', title: '选择 Claude Code 运行目录（工作空间）' });
  if (r && r.kind === 'directory') await save({ global: { workingDir: r.dir } });
}

// 批次3.4：平台重连（bridgePlatformRestart 后端；未启用/凭据缺失由主进程明确抛错）。
async function restartPlatform(p: 'feishu' | 'wechat'): Promise<void> {
  if (restarting.value !== '') return;
  restarting.value = p;
  try {
    await claude.bridgePlatformRestart(p);
    await loadAll();
  } catch (e) {
    saveError.value = String(e instanceof Error ? e.message : e);
  } finally {
    restarting.value = '';
  }
}

onMounted(() => {
  void loadAll();
  stopStatusChanged = claude.onBridgeStatusChanged((s) => {
    pushGen += 1;
    statuses.value = s;
  });
});

onBeforeUnmount(() => {
  qrPollDisposed = true;
  stopQrcodePoll();
  // A14：清除 armed 态计时器（两段式确认的自动退出定时器）。
  if (feishuClearArmTimer) {
    clearTimeout(feishuClearArmTimer);
    feishuClearArmTimer = null;
  }
  if (nowTimer !== undefined) {
    window.clearTimeout(nowTimer);
    nowTimer = undefined;
  }
  // B4：卸载时清理测试结果自动消失定时器。
  if (feishuTestResultTimer !== undefined) {
    window.clearTimeout(feishuTestResultTimer);
    feishuTestResultTimer = undefined;
  }
  if (stopStatusChanged) stopStatusChanged();
});

// ── P8 ui-v2 版式（渲染层）：顶部 3 平台卡片切换（im-tabs）+ 各详情卡 ──
type ImPane = 'feishu' | 'wechat' | 'global';
const activePane = ref<ImPane>('feishu');

// P4 桥接（P8 迁移）：任一平台 connected → 侧栏 IM 导航绿点。statuses 推送/快照每次变化
// 即时回写（watchEffect 响应式追踪 statuses；组件 v-show 常挂，订阅生命周期与页面等长）。
watchEffect(() => {
  settingsNavMeta.imActive = statuses.value.some((s) => s.status === 'connected');
});

// 状态五态中文映射（BridgePlatformStatus：off/connecting/connected/error/disconnected）。
// tone: ok=绿 / busy=蓝 / err=红 / dim=灰；undefined（快照未回）与 off 同形，不闪错。
const STATUS_LABELS: Record<BridgePlatformStatus, string> = {
  off: '未启用', connecting: '连接中', connected: '已连接', error: '异常', disconnected: '已断开',
};
function statusInfo(platform: 'feishu' | 'wechat'): { label: string; tone: 'ok' | 'busy' | 'err' | 'dim' } {
  const s = statusOf(platform)?.status;
  if (s === 'connected') return { label: STATUS_LABELS.connected, tone: 'ok' };
  if (s === 'connecting') return { label: STATUS_LABELS.connecting, tone: 'busy' };
  if (s === 'error') return { label: STATUS_LABELS.error, tone: 'err' };
  return { label: s === 'disconnected' ? STATUS_LABELS.disconnected : STATUS_LABELS.off, tone: 'dim' };
}

// nowTick：60 秒链式 setTimeout 自排（scheduleNowTick 风格：本轮完成后再排下一轮；不用 interval 型
// 轮询 API——契约钉 D④ 断言本文件源码不含其字样，注释同样回避），驱动 staleInbound 等模板内
// 时间判定随 tick 重算；卸载时在 onBeforeUnmount 里 clearTimeout 清理。
const nowTick = ref(Date.now());
let nowTimer: number | undefined;
function scheduleNowTick(): void {
  nowTimer = window.setTimeout(() => {
    nowTimer = undefined;
    nowTick.value = Date.now();
    scheduleNowTick();
  }, 60_000);
}
scheduleNowTick();

// 批次5.1-5：供 ConfigPage 切回 IM tab 时重拉（owner 被捕获后切 tab 能看到最新数据）。
defineExpose({ refresh: loadAll });
</script>

<template>
  <div class="im-page">
    <!-- 顶部 3 平台卡片切换（原型 .im-tabs 1:1：图标章 + 名称 + 状态副行 + 状态点；
         方案 D 嵌套左栏已移除——启用开关移至各详情卡头部，卡内零内嵌开关） -->
    <div class="im-tabs" role="tablist" aria-label="IM 平台">
      <button
        type="button"
        :class="['im-tab-card', { 'im-tab-card--active': activePane === 'feishu' }]"
        data-pane="feishu"
        :aria-current="activePane === 'feishu' ? 'true' : 'false'"
        @click="activePane = 'feishu'"
      >
        <span class="im-tab__icon im-tab__icon--feishu" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="currentColor"><path d="M6.2 2.8c2 .1 3.9.5 5.6 1.2.3.1.4.4.3.7L10 9.9c-.1.3.1.5.4.4l4.1-1.2c.3-.1.5.1.5.4l-.7 4.6c0 .3.2.5.5.4l3.5-.9c.3-.1.5.1.4.4-1 3.4-3.7 6.1-7.2 6.9-4.9 1.1-9.6-1.6-11-6.2-.1-.3.1-.6.4-.6l3.9.1c.3 0 .5-.2.4-.5L4.4 3.4c-.1-.3.2-.6.5-.6z"/></svg>
        </span>
        <span class="im-tab__meta">
          <span class="im-tab__name">飞书</span>
          <span class="im-tab__sub">{{ statusInfo('feishu').label }}</span>
        </span>
        <span :class="['status-dot', `status-dot--${statusInfo('feishu').tone}`]" :title="statusOf('feishu')?.error || ''"></span>
      </button>
      <button
        type="button"
        :class="['im-tab-card', { 'im-tab-card--active': activePane === 'wechat' }]"
        data-pane="wechat"
        :aria-current="activePane === 'wechat' ? 'true' : 'false'"
        @click="activePane = 'wechat'"
      >
        <span class="im-tab__icon im-tab__icon--wechat" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="currentColor"><path d="M9.3 3C5.3 3 2 5.7 2 9.1c0 1.9 1 3.5 2.6 4.6l-.7 2.1 2.4-1.2c.6.2 1.3.3 2 .4.3-2.6 2.7-4.7 5.8-4.7h.3C13.8 5 11.8 3 9.3 3zM6.9 6.4c.4 0 .8.3.8.8s-.3.8-.8.8-.8-.4-.8-.8.4-.8.8-.8zm4.9 0c.4 0 .8.3.8.8s-.4.8-.8.8-.8-.4-.8-.8.3-.8.8-.8zM22 14.5c0-2.9-2.8-5.2-6.2-5.2s-6.2 2.3-6.2 5.2 2.8 5.2 6.2 5.2c.7 0 1.4-.1 2-.3l2.1 1.1-.6-1.9c1.6-.9 2.7-2.4 2.7-4.1zm-8.3-1.3c-.4 0-.7-.3-.7-.7s.3-.7.7-.7.7.3.7.7-.3.7-.7.7zm4.2 0c-.4 0-.7-.3-.7-.7s.3-.7.7-.7.7.3.7.7-.3.7-.7.7z"/></svg>
        </span>
        <span class="im-tab__meta">
          <span class="im-tab__name">微信</span>
          <span class="im-tab__sub">{{ statusInfo('wechat').label }}</span>
        </span>
        <span :class="['status-dot', `status-dot--${statusInfo('wechat').tone}`]" :title="statusOf('wechat')?.error || ''"></span>
      </button>
      <button
        type="button"
        :class="['im-tab-card', { 'im-tab-card--active': activePane === 'global' }]"
        data-pane="global"
        :aria-current="activePane === 'global' ? 'true' : 'false'"
        @click="activePane = 'global'"
      >
        <span class="im-tab__icon im-tab__icon--global" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        </span>
        <span class="im-tab__meta">
          <span class="im-tab__name">全局设置</span>
          <span class="im-tab__sub">目录与回执</span>
        </span>
      </button>
    </div>

    <!-- 所选平台详情 -->
    <div class="im-detail">
      <p v-if="saveError" class="im-error" role="alert">{{ saveError }}</p>

      <!-- 飞书面板 -->
      <template v-if="activePane === 'feishu'">
        <div class="im-card__head">
          <h3 class="im-head__title">飞书机器人</h3>
          <span :class="['im-status-pill', `im-status-pill--${statusInfo('feishu').tone}`]">{{ statusInfo('feishu').label }}</span>
          <span class="im-head__spacer"></span>
          <button type="button" class="im-act-btn" :disabled="restarting !== '' || !config?.feishu.enabled" :title="!config?.feishu.enabled ? '请先打开飞书开关' : ''" @click="restartPlatform('feishu')">
            {{ restarting === 'feishu' ? '重连中…' : '重连' }}
          </button>
          <button type="button" class="im-act-btn" :disabled="feishuTesting" @click="testFeishu">
            {{ feishuTesting ? '测试中…' : '测试连接' }}
          </button>
          <input
            type="checkbox"
            class="mini-switch"
            :checked="config?.feishu.enabled ?? false"
            aria-label="启用飞书机器人"
            title="启用飞书机器人"
            @change="save({ feishu: { enabled: ($event.target as HTMLInputElement).checked } })"
          />
        </div>
        <div v-if="paneError('feishu')" class="im-status-error" :title="paneError('feishu')">{{ truncate(paneError('feishu'), 140) }}</div>
        <p v-if="staleInbound('feishu')" class="im-field-hint">
          已连接超过 2 分钟但未收到消息：请确认已按使用说明订阅 im.message.receive_v1 事件并发布应用版本，然后给机器人发一条私聊消息试试。
        </p>
        <p v-if="config?.secretBroken.feishu" class="im-error">密钥解密失败（换机/重装后常见），请重新录入 App Secret。</p>
        <label class="im-field">
          <span class="im-field-label">区域</span>
          <select
            :value="config?.feishu.region ?? 'feishu_cn'"
            @change="save({ feishu: { region: ($event.target as HTMLSelectElement).value as 'feishu_cn' | 'lark_global' } })"
          >
            <option value="feishu_cn">飞书（feishu.cn）</option>
            <option value="lark_global">Lark（larksuite.com）</option>
          </select>
        </label>
        <label class="im-field">
          <span class="im-field-label">App ID</span>
          <input
            v-model="feishuAppIdInput"
            type="text"
            placeholder="cli_xxxx"
            @blur="saveFeishuAppId()"
          />
          <span v-if="appidError" class="im-error">{{ appidError }}</span>
        </label>
        <label class="im-field">
          <span class="im-field-label">App Secret</span>
          <input
            v-model="feishuAppSecret"
            type="password"
            autocomplete="new-password"
            :placeholder="config?.feishu.hasAppSecret ? '已保存' : '未设置'"
            @blur="saveFeishuSecret"
          />
        </label>
        <div v-if="config?.feishu.ownerOpenId" class="im-inline-row">
          <span>Owner：{{ feishuOwnerName || config.feishu.ownerOpenId }}{{ feishuOwnerName ? `（${config.feishu.ownerOpenId}）` : '' }}</span>
          <button type="button" class="im-act-btn im-act-btn--danger" @click="clearFeishuOwner">
            {{ feishuClearArmed ? '确认清除？' : '清除授权用户' }}
          </button>
          <span v-if="feishuClearArmed" class="im-field-hint">清除后下一个发私聊的用户将自动成为授权用户</span>
        </div>
        <div v-if="feishuTestResult" class="im-inline-row">
          <span v-if="feishuTestResult.ok" class="im-status-pill im-status-pill--ok">连接成功{{ feishuTestResult.botName ? `（机器人：${feishuTestResult.botName}）` : '' }}</span>
          <span v-else class="im-error">失败：{{ feishuTestResult.detail ?? '' }}</span>
          <span v-if="feishuTestResult.ok && !config?.feishu.enabled" class="im-field-hint">凭据可用；打开上方开关即可启用机器人</span>
        </div>
        <details class="im-guide">
          <summary>使用说明</summary>
          <ol>
            <li>在飞书开放平台创建「企业自建应用」。</li>
            <li>为应用添加「机器人」能力。</li>
            <li>开通 im:message 相关权限。</li>
            <li>事件订阅方式改为「使用长连接接收事件」（无需公网回调地址）。</li>
            <li>添加事件 im.message.receive_v1（接收消息）。</li>
            <li>发布应用版本（长连接配置须已发布才生效）。</li>
            <li>把 App ID / App Secret 填入本页并保存。</li>
            <li>打开「启用」开关，等待状态变绿。</li>
            <li>在飞书里给机器人发私聊消息即可对话。</li>
            <li>仅支持私聊；群消息不会响应。</li>
            <li>命令：/new 开启新会话并重新绑定；/stop 中断当前回合。</li>
            <li>短时间连发的多条消息会合并为一次回复（约 2 秒窗口）。</li>
            <li>关闭通信期间收到的消息不会在重新打开后处理。</li>
            <li>IM 对话内容会在桌面端会话列表中可见与留存（隐私提示）。</li>
            <li>仅授权用户（owner）可触发对话；首个私聊用户将自动成为授权用户。</li>
          </ol>
        </details>
      </template>

      <!-- 微书面板 -->
      <template v-else-if="activePane === 'wechat'">
        <div class="im-card__head">
          <h3 class="im-head__title">微信机器人</h3>
          <span :class="['im-status-pill', `im-status-pill--${statusInfo('wechat').tone}`]">{{ statusInfo('wechat').label }}</span>
          <span class="im-head__spacer"></span>
          <button type="button" class="im-act-btn" :disabled="restarting !== '' || !config?.wechat.enabled" :title="!config?.wechat.enabled ? '请先打开微信开关' : ''" @click="restartPlatform('wechat')">
            {{ restarting === 'wechat' ? '重连中…' : '重连' }}
          </button>
          <button v-if="config?.wechat.loggedIn" type="button" class="im-act-btn" @click="wechatLogout">退出登录</button>
          <input
            type="checkbox"
            class="mini-switch"
            :checked="config?.wechat.enabled ?? false"
            aria-label="启用微信机器人"
            title="启用微信机器人"
            @change="save({ wechat: { enabled: ($event.target as HTMLInputElement).checked } })"
          />
        </div>
        <div v-if="paneError('wechat')" class="im-status-error" :title="paneError('wechat')">{{ truncate(paneError('wechat'), 140) }}</div>
        <p v-if="staleInbound('wechat')" class="im-field-hint">
          已连接超过 2 分钟但未收到消息：请用授权微信给机器人发一条私聊消息试试。
        </p>
        <p v-if="config?.secretBroken.wechat" class="im-error">登录态解密失败，请重新扫码登录。</p>
        <p v-if="wechatSessionExpired()" class="im-error">登录态已过期（session expired），请重新扫码登录。</p>
        <div v-if="config?.wechat.loggedIn" class="im-inline-row">
          <span>已登录{{ config?.wechat.botUserId ? `：${config.wechat.botUserId}` : '' }}</span>
        </div>
        <!-- 批次5.2-5：授权用户行（owner 收窄 UI）。 -->
        <div v-if="wechatOwnerUserId" class="im-inline-row">
          <span>当前授权用户：{{ wechatOwnerName }}（{{ wechatOwnerUserId }}）</span>
        </div>
        <span class="im-field-hint">仅授权用户可触发对话；退出登录并重新扫码后，下一个发私聊的用户将自动成为授权用户</span>
        <!-- 扫码入口独立条件（生命周期修复批次1.5）：expired 态与「退出登录」并存，
             扫码确认即完成重登，免除「先退出再扫码」两步。 -->
        <template v-if="!config?.wechat.loggedIn || wechatSessionExpired()">
          <div class="im-inline-row">
            <button type="button" class="im-act-btn" :disabled="qrLoginBusy" @click="startQrcodeLogin()">
              {{ qrLoginBusy ? '获取中…' : '扫码登录' }}
            </button>
            <span v-if="qrExpired" class="im-error">二维码已过期（自动换码已达上限），请点击刷新重新获取</span>
            <span v-if="qrError" class="im-error">扫码登录失败：{{ qrError }}</span>
          </div>
          <div v-if="qrDataUrl" class="im-qr">
            <img :src="qrDataUrl" alt="微信扫码登录二维码" width="200" height="200" />
            <div class="im-inline-row">
              <span class="im-field-hint">请用微信扫码确认登录（每 4 秒自动查询状态）</span>
              <button type="button" class="im-act-btn" :disabled="qrLoginBusy" @click="startQrcodeLogin()">刷新二维码</button>
            </div>
          </div>
        </template>
        <details class="im-guide">
          <summary>使用说明</summary>
          <ol>
            <li>点击「扫码登录」，用微信扫二维码并在手机上确认。</li>
            <li>登录成功后显示已登录状态，打开上方「微信」开关启用机器人。</li>
            <li>用微信给机器人发私聊消息即可对话；仅支持私聊，群消息不会响应。</li>
            <li>仅授权用户可触发对话；首个私聊用户将自动成为授权用户。</li>
            <li>命令：/new 开启新会话并重新绑定；/stop 中断当前回合；/help 查看帮助。</li>
            <li>短时间连发的多条消息会合并为一次回复（约 2 秒窗口）。</li>
            <li>机器人只能在你最近 24 小时内发过消息后回复你（微信平台限制）。</li>
            <li>图片/文件/视频消息暂不支持查看，会收到占位提示；语音会自动转为文字。</li>
            <li>关闭「微信」开关期间收到的消息不会在重新打开后处理；应用退出期间收到的消息会在下次启动后补处理。</li>
            <li>IM 对话内容会在桌面端会话列表中可见与留存（隐私提示）。</li>
          </ol>
        </details>
      </template>

      <!-- 全局面板 -->
      <template v-else>
        <div class="im-card__head">
          <h3 class="im-head__title">全局设置</h3>
        </div>
        <label class="im-field">
          <span class="im-field-label">bridge 会话工作目录</span>
          <div class="im-inline-row">
            <input
              type="text"
              :value="config?.global.workingDir ?? ''"
              placeholder="留空 = 不设置工作目录"
              @blur="save({ global: { workingDir: ($event.target as HTMLInputElement).value } })"
            />
            <button type="button" class="im-act-btn" @click="pickWorkingDir">浏览</button>
          </div>
          <span class="im-field-hint">新 bridge 会话（[飞书]/[微信] 前缀）将使用此目录</span>
        </label>
        <label class="im-field">
          <span class="im-field-label">处理中提示</span>
          <input
            type="checkbox"
            :checked="config?.global.receiptEnabled ?? true"
            @change="save({ global: { receiptEnabled: ($event.target as HTMLInputElement).checked } })"
          />
          <span class="im-field-hint">开启后，每批消息开始处理时先回一条「（正在处理…）」（连发合并为一批时也只回一条），长任务等待时不至于无反馈</span>
        </label>
      </template>
    </div>
  </div>
</template>

<style scoped>
/* ── P8 ui-v2 单列版式（视觉基准 docs/prototypes/ui-five-points-2026-11-29/option-a-zcode-native-v2.html
   IM 机器人区域：顶部 3 平台卡片切换 + 所选详情卡）──
   间距/圆角/配色同原型，颜色以现有 CSS 变量为主，平台色字面量仅飞书 #3370FF / 微信 #07C160
   两种色值（先例：skill 项目紫 #7C5CFC）；例外：连接中恒蓝字面量（撞色修正），
   见 .status-dot--busy / .im-status-pill--busy 行注释。
   外框（边框/圆角/阴影）由 ConfigPage 的 .solo-card 承载，此处不新增。 */
.im-page {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 1rem;
  padding: 1rem;
  overflow-y: auto;
}

.im-page::-webkit-scrollbar {
  width: 8px;
}

.im-page::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--color-text-muted) 28%, transparent);
  border-radius: var(--radius-pill);
}

/* 顶部 3 卡网格（原型 .im-tabs 1:1：repeat(3, minmax(0,1fr)) 防挤压 + gap 10px）。 */
.im-tabs {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  flex-shrink: 0;
}

/* 窄窗防挤压：单列纵排（卡片全宽，切换仍可用）。 */
@media (max-width: 640px) {
  .im-tabs {
    grid-template-columns: 1fr;
  }
}

.im-tab-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel);
  cursor: pointer;
  text-align: left;
  font-family: inherit;
  transition: border-color var(--duration-fast) var(--ease-out), background var(--duration-fast) var(--ease-out), box-shadow var(--duration-fast) var(--ease-out);
}

.im-tab-card:hover {
  background: var(--color-panel-soft);
}

/* 选中卡：主色描边 + 浅主色底 + 外圈（原型 .im-tab-card.active 同款观感）。 */
.im-tab-card--active {
  background: var(--color-panel-soft);
  border-color: var(--color-accent);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--color-accent) 14%, transparent);
}

.im-tab-card:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

/* 图标章（原型 .im-logo 32px 圆角 9 同款）。 */
.im-tab__icon {
  width: 32px;
  height: 32px;
  border-radius: 9px;
  display: grid;
  place-items: center;
  flex: none;
}

.im-tab__icon svg {
  width: 18px;
  height: 18px;
}

/* 平台色字面量：飞书品牌蓝。 */
.im-tab__icon--feishu {
  background: color-mix(in srgb, #3370FF 12%, transparent);
  color: #3370FF;
}

/* 平台色字面量：微信品牌绿。 */
.im-tab__icon--wechat {
  background: color-mix(in srgb, #07C160 12%, transparent);
  color: #07C160;
}

.im-tab__icon--global {
  background: color-mix(in srgb, var(--color-accent) 12%, transparent);
  color: var(--color-accent-strong);
}

.im-tab__meta {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.im-tab__name {
  font-size: 0.845rem;
  font-weight: 600;
  color: var(--color-text);
}

.im-tab__sub {
  font-size: 0.72rem;
  color: var(--color-text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 状态点五态：ok=绿 / busy=蓝 / err=红 / dim=灰（含快照未回）。 */
.status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--color-border-strong);
}

.status-dot--ok {
  background: var(--color-success);
}

/* 连接中恒蓝：非蓝主题下 accent 会与 success 绿撞色，同平台色 #3370FF/#07C160 字面量先例。 */
.status-dot--busy {
  background: #3B82F6;
}

.status-dot--err {
  background: var(--color-danger);
}

.status-dot--dim {
  background: var(--color-border-strong);
}

/* 行内迷你开关（w-7 h-4 + 12px 滑块，效果图同款）。 */
.mini-switch {
  appearance: none;
  -webkit-appearance: none;
  position: relative;
  width: 28px;
  height: 16px;
  margin: 0 0.125rem;
  border-radius: var(--radius-pill);
  background: var(--color-border-strong);
  cursor: pointer;
  flex-shrink: 0;
  transition: background var(--duration-base) var(--ease-out);
}

.mini-switch::before {
  content: '';
  position: absolute;
  top: 2px;
  left: 2px;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
  transition: transform var(--duration-base) var(--ease-spring);
}

.mini-switch:checked {
  background: var(--color-accent);
}

.mini-switch:checked::before {
  transform: translateX(12px);
}

.mini-switch:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

/* 详情区（P8 起纵向随页滚动：页面整体滚动，不再有独立右栏滚动容器）。 */
.im-detail {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

/* 详情卡头部行：标题 + 状态胶囊 + spacer + 右端动作钮 + 启用开关（P8：开关移卡头，与按钮并排、
   无按钮内嵌套形态）。 */
.im-card__head {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  border-bottom: 1px solid var(--color-border);
  padding-bottom: 0.875rem;
}

.im-head__title {
  margin: 0;
  font-size: 0.875rem;
  font-weight: 500;
  color: var(--color-text);
}

.im-head__spacer {
  flex: 1;
}

.im-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  border-radius: var(--radius-pill);
  padding: 0.125rem 0.5rem;
  font-size: 0.75rem;
  font-weight: 500;
}

.im-status-pill::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
  background: var(--color-border-strong);
}

.im-status-pill--ok {
  background: color-mix(in srgb, var(--color-success) 15%, transparent);
  color: var(--color-success-strong);
}

.im-status-pill--ok::before {
  background: var(--color-success);
}

/* 连接中恒蓝：非蓝主题下 accent 会与 success 绿撞色，同平台色 #3370FF/#07C160 字面量先例。 */
.im-status-pill--busy {
  background: color-mix(in srgb, #3B82F6 12%, transparent);
  border: 1px solid color-mix(in srgb, #3B82F6 45%, transparent);
  color: #2563EB;
}

.im-status-pill--busy::before {
  background: #3B82F6;
}

.im-status-pill--err {
  background: color-mix(in srgb, var(--color-fail) 12%, transparent);
  color: var(--color-fail-strong);
}

.im-status-pill--err::before {
  background: var(--color-fail);
}

.im-status-pill--dim {
  background: var(--color-panel-soft);
  color: var(--color-text-muted);
}

.im-status-pill--dim::before {
  background: var(--color-border-strong);
}

.im-act-btn {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  padding: 0.375rem 0.75rem;
  font-size: 0.75rem;
  font-weight: 500;
  cursor: pointer;
  font-family: inherit;
  white-space: nowrap;
  transition: background var(--duration-fast) var(--ease-out);
}

.im-act-btn:hover {
  background: var(--color-panel-soft);
}

.im-act-btn:disabled {
  cursor: wait;
  opacity: 0.6;
}

.im-act-btn--danger {
  border-color: color-mix(in srgb, var(--color-fail) 45%, transparent);
  color: var(--color-fail-strong);
}

.im-act-btn--danger:hover {
  background: color-mix(in srgb, var(--color-fail) 10%, transparent);
}

/* 字段：label 文字 + 控件竖排（字段间距由 .im-detail gap 1rem 承担）。 */
.im-field {
  display: block;
}

.im-field-label {
  display: block;
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--color-text-muted);
  margin-bottom: 0.375rem;
}

.im-field input,
.im-field select {
  display: block;
  width: 100%;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-panel-soft);
  color: var(--color-text);
  padding: 0.5rem 0.75rem;
  font-size: 0.875rem;
  font-family: inherit;
  transition: border-color var(--duration-fast) var(--ease-out), box-shadow var(--duration-fast) var(--ease-out);
}

.im-field input:hover,
.im-field select:hover {
  border-color: var(--color-border-strong);
}

.im-field input:focus,
.im-field select:focus {
  outline: none;
  border-color: var(--color-accent);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--color-accent) 30%, transparent);
}

.im-field-hint {
  display: block;
  margin: 0.375rem 0 0;
  font-size: 0.75rem;
  color: var(--color-text-muted);
}

.im-inline-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
  margin: 0;
  font-size: 0.75rem;
  color: var(--color-text-muted);
}

.im-inline-row input[type='text'] {
  flex: 1;
}

.im-error {
  margin: 0;
  color: var(--color-danger);
  font-size: 0.75rem;
}

/* 批次3.1：平台面板内联错误行（红字 12px；完整文案 hover title）。 */
.im-status-error {
  margin: -0.5rem 0 0;
  color: var(--color-danger);
  font-size: 0.75rem;
  overflow-wrap: anywhere;
}

/* 虚线说明卡（LobsterAI PlatformGuide 形态）。 */
.im-guide {
  border: 1px dashed var(--color-border-strong);
  border-radius: var(--radius-sm);
  padding: 0.75rem;
}

.im-guide summary {
  cursor: pointer;
  font-size: 0.75rem;
  font-weight: 500;
  color: var(--color-text);
}

.im-guide ol {
  margin: 0.5rem 0 0;
  padding-left: 1.1rem;
  font-size: 0.75rem;
  color: var(--color-text-muted);
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  list-style-position: inside;
}

/* 扫码区：二维码白底（扫码可识别性要求，不随主题）。 */
.im-qr {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.5rem;
}

.im-qr img {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: #fff;
}
</style>

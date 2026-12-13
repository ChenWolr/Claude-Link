// tdd-ui-v2-p8-other-tabs-verify.ts
// P8（ui-v2 round-001）「设置页其余子页视觉统一（IM 机器人 / 网页访问 / 关于 / 行为与外观）」契约脚本。
// 用例正本：本轮 P8 派发指令「测试用例清单」P8-T1~T16（逐条转写）；视觉基准 =
// docs/prototypes/ui-five-points-2026-11-29/option-a-zcode-native-v2.html 的 IM/网页访问/关于/行为/外观区域。
// 形态沿 tdd-ui-v2-p7-mcp-zcode-verify：纯 node 读文件 + 字面/正则断言（SFC 不可行为实例化——
// 仓库无 @vue/test-utils，读源码静态钉先例），另加两个 shared/renderer 纯函数行为级测
//（T10 sanitizeWebAccessConfig 端口边界 / T12 copyTextToClipboard 降级不抛），不 import
// Electron、不跑 DB、无 fs 写副作用。
//
// 覆盖映射（用例 → 断言）：
//   T1  IM 页移除嵌套双侧栏 → 顶部 3 卡片切换（im-tabs + im-tab-card×3），启用开关移各详情卡头
//   T2  网页访问保留安全警告/关态警示/开态 URL+二维码/allowedHosts 折叠/令牌显隐/保存后状态自动刷新
//   T3  关于品牌头 + 版本/最新/构建标识 + 八态更新文案 + 更新说明与 3 外链卡
//   T4  行为页 8 项配置全可交互（绑定/钳制/落盘链不退化）
//   T5  行为页 5 引擎免费翻译排序/启停/测速/应用链保留
//   T6  外观主题切换 applyTheme 14 变量 + colorScheme 完整同步
//   T7  外观三档分段字号（.font-seg radiogroup，小14/中16/大18，--font-size-base 即时更新并落盘）
//   T8  飞书 App ID 非 20 位 cli+hex 前置拦截（行为级：正则提取后 19/20/21 位与含 g 实测）
//   T9  飞书 App Secret 留空保存保留原密钥（空串不触发 save）
//   T10 网页访问端口边界（行为级：1024/65535 通过，1023/65536 钳回默认）
//   T11 网页版环境关于页隐藏安装钮（about-install-btn v-if 含 !isWebRuntime）
//   T12 网页版非安全上下文复制令牌走剪贴板降级不抛异常（行为级：node 无 navigator 调用返回 false 不抛）
//   T13 微信二维码过期自动换码达上限（qrAutoRefetch<2）后停止轮询并展示终态
//   T14 微信退出登录 / 网页访问重置令牌先弹 requestConfirm 二次确认
//   T15 飞书 Owner 两步清空 3 秒未二次确认自动退回（3000ms 字面钉）
//   T16 关于页零直订阅（ConfigPage 无 onUpdateStateChanged/removeUpdateStateListener；update-store 唯一订阅）
//   NAV P8 同步钉：BridgeSettings watchEffect 回写桥接 settingsNavMeta.imActive
// 运行：npx tsx scripts/tdd-ui-v2-p8-other-tabs-verify.ts（P9 统一登记 selftest-static-list /
//   tsconfig.tdd.json，本点严禁自登记）。
// RED 预期（未实现树）：T1/T2-strip/T3-links/T7/T11/NAV 的新结构钉 FAIL；T4/T5/T6/T8/T9/T10/
//   T12/T13/T14/T15/T16 的功能保全钉现状绿（100% 功能保留的回归面）。
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sanitizeWebAccessConfig } from '../src/shared/web-access-protocol';
import { copyTextToClipboard } from '../src/renderer/utils/clipboard';

const repoRoot = join(__dirname, '..');
const read = (rel: string): string => readFileSync(join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');

const bridgeFile = read('src/renderer/components/config/BridgeSettings.vue');
const pageFile = read('src/renderer/pages/ConfigPage.vue');
const updateStoreFile = read('src/renderer/stores/update-store.ts');
const constantsFile = read('src/shared/constants.ts');

const bridgeScript = bridgeFile.slice(bridgeFile.indexOf('<script setup'), bridgeFile.indexOf('</script>'));
const bridgeTpl = bridgeFile.slice(bridgeFile.indexOf('<template>'), bridgeFile.lastIndexOf('</template>'));

// ConfigPage 行为面板切片（v-show behavior → v-show appearance；tdd-reasoning-replay 同款切法）。
const behaviorStart = pageFile.indexOf(`v-show="activeTab === 'behavior'"`);
const appearanceStart = pageFile.indexOf(`v-show="activeTab === 'appearance'"`);
const behaviorPanel = behaviorStart > -1 && appearanceStart > behaviorStart
  ? pageFile.slice(behaviorStart, appearanceStart)
  : '';

// 网页访问 / 关于面板切片。
const webStart = pageFile.indexOf(`v-show="activeTab === 'web'"`);
const aboutStart = pageFile.indexOf(`v-show="activeTab === 'about'"`);
const webPanel = webStart > -1 && aboutStart > webStart ? pageFile.slice(webStart, aboutStart) : '';
const aboutPanel = aboutStart > -1 ? pageFile.slice(aboutStart, pageFile.indexOf('<!-- P6：Skill 详情弹窗', aboutStart)) : '';

// 外观面板切片（appearance → im）。
const imStart = pageFile.indexOf(`v-show="activeTab === 'im'"`);
const appearancePanel = appearanceStart > -1 && imStart > appearanceStart ? pageFile.slice(appearanceStart, imStart) : '';

/** 按钮开标签切片（<button 起 → '>' 止；web-parity buttonTag 同款）。 */
function buttonTag(src: string, testid: string): string {
  const idx = src.indexOf(`data-testid="${testid}"`);
  if (idx < 0) return '';
  const tagStart = src.lastIndexOf('<button', idx);
  const tagEnd = src.indexOf('>', idx);
  if (tagStart < 0 || tagEnd < 0 || tagEnd < idx) return '';
  return src.slice(tagStart, tagEnd + 1);
}

/** 函数体切片：自 `function <name>(`（含 async 前缀）起，参数表圆括号配平后花括号深度归零（p7 jsFnBody 同款）。 */
function jsFnBody(src: string, name: string): string {
  const fnAt = src.indexOf(`function ${name}(`);
  if (fnAt === -1) return '';
  const parenAt = fnAt + `function ${name}(`.length - 1;
  let pDepth = 0;
  let parenEnd = -1;
  for (let i = parenAt; i < src.length; i += 1) {
    if (src[i] === '(') pDepth += 1;
    else if (src[i] === ')') {
      pDepth -= 1;
      if (pDepth === 0) { parenEnd = i; break; }
    }
  }
  if (parenEnd === -1) return '';
  const lineEnd = src.indexOf('\n', parenEnd);
  const lineOpen = lineEnd === -1 ? -1 : src.lastIndexOf('{', lineEnd);
  const open = lineOpen > parenEnd ? lineOpen : src.indexOf('{', parenEnd);
  if (open === -1) return '';
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(fnAt, i + 1);
    }
  }
  return '';
}

/** 以 `const <name>` 锚点起点的花括号平衡块切片（computed 等非 function 形态用；p7 blockFrom 同款）。 */
function constBlock(src: string, name: string): string {
  const at = src.indexOf(`const ${name}`);
  if (at === -1) return '';
  const open = src.indexOf('{', at);
  if (open === -1) return '';
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(at, i + 1);
    }
  }
  return '';
}

/** 函数/computed 体双形态兜底切片。 */
function fnBody(src: string, name: string): string {
  return jsFnBody(src, name) || constBlock(src, name);
}

let pass = 0;
let fail = 0;
async function check(no: string, name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    pass += 1;
    console.log(`  ✅ [${no}] ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`  ❌ [${no}] ${name} — ${(e as Error).message.slice(0, 260)}`);
  }
}

async function main(): Promise<void> {
console.log('\n=== P8-T1 IM 机器人：移除嵌套双侧栏 → 顶部 3 卡片切换，启用开关移详情卡头（正常路径） ===');
await check('T1-a', '嵌套左栏 .im-rail 整体移除（class/样式/CSS 全域零命中）', () => {
  assert.ok(!bridgeFile.includes('im-rail'), '仍残留 im-rail（class 或样式）');
  assert.ok(!bridgeFile.includes('im-flex'), '仍残留 im-flex 双栏外框');
});
await check('T1-b', '顶部 3 卡网格 .im-tabs（grid repeat(3, minmax(0, 1fr)) 防挤压）+ 窄窗响应式', () => {
  assert.ok(/\.im-tabs\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/.test(bridgeFile),
    '缺 .im-tabs 或列模板未用 minmax(0,1fr) 防挤压');
  assert.ok(/@media[^{]*\{[\s\S]*?\.im-tabs/.test(bridgeFile), '缺窄窗响应式断点');
});
await check('T1-c', '3 张平台卡（飞书/微信/全局设置）+ 内联 SVG 图标 im-tab__icon ≥3', () => {
  assert.ok(bridgeTpl.includes("data-pane=\"feishu\"") && bridgeTpl.includes("data-pane=\"wechat\"") && bridgeTpl.includes("data-pane=\"global\""),
    '缺三平台切换卡 data-pane');
  assert.ok(bridgeTpl.includes('飞书') && bridgeTpl.includes('微信') && bridgeTpl.includes('全局设置'), '缺中文卡名');
  const icons = (bridgeTpl.match(/im-tab__icon/g) ?? []).length;
  const svgs = (bridgeTpl.match(/<svg/g) ?? []).length;
  assert.ok(icons >= 3 && svgs >= 3, `im-tab__icon=${icons} <svg=${svgs}（须各 ≥3）`);
});
await check('T1-d', '卡片带状态点与中文状态（status-dot + statusInfo 中文态消费）', () => {
  assert.ok(bridgeTpl.includes('status-dot'), '缺状态点');
  assert.ok(bridgeTpl.includes("statusInfo('feishu').label") && bridgeTpl.includes("statusInfo('wechat').label"), '缺卡片中文状态消费');
  assert.ok(bridgeScript.includes('已连接') && bridgeScript.includes('未启用'), '缺五态中文映射');
});
await check('T1-e', '启用开关移各详情卡头（feishu/wechat enabled save 链保留）且 tab 卡内零内嵌开关', () => {
  assert.ok(bridgeFile.includes('save({ feishu: { enabled') && bridgeFile.includes('save({ wechat: { enabled'),
    '平台启用开关未接既有 save({ platform: { enabled } }) 链');
  assert.ok(bridgeTpl.includes('im-card__head'), '缺详情卡头容器 im-card__head');
  // tab 卡内不再内嵌 checkbox（开关在卡头，不在切换按钮里）。
  const tabCardTags = bridgeTpl.match(/<button[^>]*data-pane=[^>]*>[\s\S]*?<\/button>/g) ?? [];
  assert.ok(tabCardTags.length >= 3, `切换卡 <3（${tabCardTags.length}）`);
  for (const tag of tabCardTags) assert.ok(!tag.includes('<input'), '切换卡内仍内嵌 input 开关');
});
await check('T1-f', '全局卡保留：工作目录（pickWorkingDir + 留空 = 不设置工作目录）与处理中回执开关', () => {
  assert.ok(bridgeFile.includes('pickWorkingDir') && bridgeFile.includes('留空 = 不设置工作目录'), '缺全局工作目录链');
  assert.ok(/save\(\{ global: \{ receiptEnabled/.test(bridgeFile) && bridgeFile.includes('（正在处理…）'), '缺回执开关链');
});
await check('T1-g', '飞书/微信面板分块注释锚保留（<!-- 飞书面板 -->/<!-- 微书面板 -->/<!-- 全局面板 -->）', () => {
  assert.ok(bridgeTpl.includes('<!-- 飞书面板 -->') && bridgeTpl.includes('<!-- 微书面板 -->') && bridgeTpl.includes('<!-- 全局面板 -->'),
    '面板分块注释锚丢失（L③④⑥ 分块锚定依赖）');
});

console.log('\n=== P8-T2 网页访问：安全警告/状态/令牌显隐/allowedHosts 折叠/自动保存刷新（正常路径） ===');
await check('T2-a', '统一安全警告条 .web-warn-strip（模板 + 明文 HTTP 警示文案）', () => {
  assert.ok(/class="web-warn-strip"/.test(pageFile), '缺 .web-warn-strip 警告条');
  assert.ok(webPanel.includes('仅限可信局域网使用（明文 HTTP）'), '缺明文 HTTP 警示文案');
});
await check('T2-b', '状态卡 data-testid="web-access-status" 保留：关态警示行 / 开态 URL+二维码', () => {
  assert.ok(webPanel.includes('data-testid="web-access-status"'), '缺状态卡 testid');
  assert.ok(webPanel.includes('webacc-status__line--warn') && webPanel.includes('网页访问已关闭 · 局域网设备无法连接；已连接设备将被断开'), '缺关态警示行');
  assert.ok(/v-for="url in webAccessInfo\?\.urls \?\? \[\]"/.test(webPanel), '缺开态 URL 列表');
  assert.ok(/<img v-if="webAccessInfo\?\.qrDataUrl"[^>]*:src="webAccessInfo\.qrDataUrl"/.test(webPanel), '缺运行态二维码');
});
await check('T2-c', 'allowedHosts 折叠配置区（<details class="webacc-advanced">）保留', () => {
  assert.ok(/<details class="webacc-advanced">/.test(webPanel), '缺 webacc-advanced 折叠区');
  assert.ok(webPanel.includes('placeholder="隧道/反代域名，如 link.example.top"'), '缺 allowedHosts 输入');
});
await check('T2-d', '令牌掩码显隐（showWebAccessToken + slice 掩码）保留', () => {
  assert.ok(pageFile.includes('showWebAccessToken') && /slice\(0,\s*4\)[\s\S]{0,12}\*{4}[\s\S]{0,12}slice\(-4\)/.test(pageFile), '缺令牌显隐/掩码');
});
await check('T2-e', '自动保存落盘后状态自动刷新（watch(saveStatus) → refreshWebAccessInfo）', () => {
  assert.ok(/watch\(saveStatus,[\s\S]{0,220}refreshWebAccessInfo\(\)/.test(pageFile), '缺 watch(saveStatus) 刷新');
});

console.log('\n=== P8-T3 关于：品牌头/版本标识/八态更新/更新说明与 3 外链卡（正常路径） ===');
await check('T3-a', '品牌扉页 .about-hero（图标 + Claude Link + tagline）保留', () => {
  assert.ok(aboutPanel.includes('about-hero') && aboutPanel.includes('Claude Link') && aboutPanel.includes('ABOUT_TAGLINE'), '缺品牌扉页');
});
await check('T3-b', '版本/最新/构建三标识 testid（about-version/about-latest-version/about-build-rev）', () => {
  assert.ok(aboutPanel.includes('data-testid="about-version"') && aboutPanel.includes('data-testid="about-latest-version"')
    && aboutPanel.includes('data-testid="about-build-rev"'), '缺版本/最新/构建 testid');
});
await check('T3-c', '八态更新文案映射齐全（updateStatusText 覆盖 unavailable/checking/available/downloading/downloaded/installing/error/latest）', () => {
  const body = fnBody(pageFile, 'updateStatusText');
  assert.ok(body !== '', '缺 updateStatusText');
  for (const st of ['unavailable', 'checking', 'available', 'downloading', 'downloaded', 'installing', 'error', 'latest']) {
    assert.ok(body.includes(`'${st}'`), `八态缺 ${st}`);
  }
});
await check('T3-d', '更新舞台容器 .about-update-stage + 进度条 + 图标章色调', () => {
  assert.ok(aboutPanel.includes('about-update-stage'), '缺 about-update-stage 舞台容器');
  assert.ok(aboutPanel.includes('about-progress') && aboutPanel.includes('updateStageTone'), '缺进度条或图标章');
});
await check('T3-e', '更新说明（ReleaseNotesView + about-notes details）保留', () => {
  assert.ok(aboutPanel.includes('<ReleaseNotesView :notes="updateStore.state.releaseNotes" />'), '缺 ReleaseNotesView');
  assert.ok(aboutPanel.includes('about-notes'), '缺更新说明折叠区');
});
await check('T3-f', '3 外链卡（repo/releases/license 三卡 grid）保留', () => {
  const links = (aboutPanel.match(/about-link-card/g) ?? []).length;
  assert.ok(links >= 3, `about-link-card=${links}（须 ≥3）`);
  assert.ok(pageFile.includes("repo: 'https://github.com/ChenWolr/Claude-Link'")
    && pageFile.includes("releases: 'https://github.com/ChenWolr/Claude-Link/releases'")
    && pageFile.includes("license: 'https://github.com/ChenWolr/Claude-Link#license'"), '缺三外链 URL');
});

console.log('\n=== P8-T4 行为页 8 项配置即时生效且校验不退化（正常路径） ===');
await check('T4-a', '8 项配置控件齐备（maxTurns/queueEnabled/taskDelay/thinking/permission/notify/tray/autoRetry）', () => {
  assert.ok(/v-model\.number="store\.config\.maxTurns"[^>]*@blur="clampMaxTurns"/.test(behaviorPanel), '缺 maxTurns 绑定+夹取');
  assert.ok(behaviorPanel.includes('v-model="store.config.queueEnabled"'), '缺队列开关');
  assert.ok(/v-model\.number="store\.config\.taskDelayMinutes"[^>]*@blur="clampTaskDelayMinutes"/.test(behaviorPanel), '缺间隔绑定+夹取');
  assert.ok(behaviorPanel.includes('@change="handleThinkingLevelChange"'), '缺思考强度');
  assert.ok(behaviorPanel.includes('@change="handlePermissionModeChange"'), '缺默认权限');
  assert.ok(behaviorPanel.includes('v-model="store.config.notifyOnLeave"'), '缺离会通知');
  assert.ok(behaviorPanel.includes('v-model="store.config.minimizeToTray"'), '缺后台运行');
  assert.ok(behaviorPanel.includes('v-model="store.config.autoRetryReasoningReplay"'), '缺自动重试');
});
await check('T4-b', '8 字段文案与顺序保持（标题逐字）', () => {
  const titles = ['最大轮次', '开启队列任务', '队列任务间隔（分钟）', '默认思考强度', '默认权限', '离开会话后通知', '后台运行', '上游错误自动重试'];
  let last = -1;
  for (const t of titles) {
    const at = behaviorPanel.indexOf(t);
    assert.ok(at > last, `行为面板缺文案「${t}」或顺序漂移`);
    last = at;
  }
});
await check('T4-c', '钳制不退化（sanitizeMaxTurns / sanitizeTaskDelayMinutes 同源）', () => {
  const clampTurns = jsFnBody(pageFile, 'clampMaxTurns');
  const clampDelay = jsFnBody(pageFile, 'clampTaskDelayMinutes');
  assert.ok(clampTurns.includes('sanitizeMaxTurns(store.config.maxTurns)'), 'maxTurns 钳制退化');
  assert.ok(clampDelay.includes('sanitizeTaskDelayMinutes(store.config.taskDelayMinutes)'), 'taskDelay 钳制退化');
  assert.ok(behaviorPanel.includes('min="1"') && behaviorPanel.includes('max="60"'), '间隔 1–60 范围缺失');
});
await check('T4-d', '修改即时落盘（PERSISTED_FIELDS 纳入全部 8 字段）', () => {
  // round-004 G1 单源上移（J4 最小同步）：页面挂单源——pf 改读 shared 清单。
  const pf = pageFile.includes('const PERSISTED_FIELDS = CONFIG_PERSISTED_FIELDS;')
    ? ((read('src/shared/config-editable-fields.ts').match(/export const CONFIG_PERSISTED_FIELDS = \[[\s\S]*?\] as const;/)?.[0] ?? '')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, ''))
    : (/const PERSISTED_FIELDS = \[[\s\S]*?\] as const;/.exec(pageFile)?.[0] ?? '');
  for (const f of ['maxTurns', 'queueEnabled', 'taskDelayMinutes', 'defaultThinkingLevel', 'permissionMode', 'notifyOnLeave', 'minimizeToTray', 'autoRetryReasoningReplay']) {
    assert.ok(pf.includes(`'${f}'`), `PERSISTED_FIELDS 缺 ${f}`);
  }
});

console.log('\n=== P8-T5 行为页 5 引擎免费翻译排序/启停/测速/应用（正常路径） ===');
await check('T5-a', '5 引擎列表（trEnginesSorted v-for + 启停开关 + 优先标）', () => {
  assert.ok(/v-for="\(engine, index\) in trEnginesSorted"/.test(behaviorPanel), '缺引擎列表 v-for');
  assert.ok(behaviorPanel.includes('v-model="engine.enabled"'), '缺启停开关');
  assert.ok(behaviorPanel.includes('tr-eng-first') && behaviorPanel.includes('优先'), '缺优先标');
});
await check('T5-b', '调序（moveTranslationEngine ↑↓）保留 + 端点覆盖输入不存在钉（2026-12-01 P2：endpoint 输入随「5 引擎固定官方域 + sanitize 统一剥离」整节点拆除）', () => {
  assert.ok(behaviorPanel.includes('moveTranslationEngine(index, -1)') && behaviorPanel.includes('moveTranslationEngine(index, 1)'), '缺上下移');
  // P2 翻转：原「仅 bing-web 端点覆盖输入」钉 → 不存在钉（行内零 tr-eng-endpoint / TRANSLATION_ENDPOINT_SEEDS / bing-web v-if 输入节点残留）。
  assert.ok(!behaviorPanel.includes('tr-eng-endpoint'), '行区端点输入残留（P2 应整节点拆除）');
  assert.ok(!behaviorPanel.includes('TRANSLATION_ENDPOINT_SEEDS'), 'TRANSLATION_ENDPOINT_SEEDS 残留（P2 死常量应删）');
  assert.ok(!behaviorPanel.includes("v-if=\"engine.kind === 'bing-web'\""), 'bing-web 条件渲染残留（端点输入节点本体应删）');
});
await check('T5-c', '测速与应用（runTranslationProbe false/true + translate-probe-result + 耗时回显）', () => {
  assert.ok(behaviorPanel.includes('runTranslationProbe(false)') && behaviorPanel.includes('runTranslationProbe(true)'), '缺测速/应用按钮');
  assert.ok(behaviorPanel.includes('data-testid="translate-probe-result"'), '缺探测结果 testid');
  assert.ok(behaviorPanel.includes('row.latencyMs'), '缺耗时回显');
});
await check('T5-d', '恰五免费引擎（TRANSLATION_KIND_NAMES 五键，零旧引擎残留）', () => {
  const block = /const TRANSLATION_KIND_NAMES[\s\S]*?=\s*\{([\s\S]*?)\};/.exec(pageFile)?.[1] ?? '';
  const keys = [...block.matchAll(/'([a-z-]+)'\s*:/g)].map((m) => m[1]);
  assert.deepEqual(keys, ['bing-web', 'alibaba-web', 'volcengine-web', 'sogou-web', 'youdao-web'], `引擎键集漂移：${keys.join(',')}`);
});

console.log('\n=== P8-T6 外观：主题切换同步根元素完整主题变量（正常路径） ===');
await check('T6-a', 'applyTheme 14 变量完整同步（bg/panel/panel-soft/border/border-strong/text-sub/text/text-muted/accent/accent-strong/on-accent/btn-ink/on-btn-ink/danger）', () => {
  const body = jsFnBody(pageFile, 'applyTheme');
  assert.ok(body !== '', '缺 applyTheme');
  const vars = ['--color-bg', '--color-panel', '--color-panel-soft', '--color-border-strong', '--color-border', '--color-text-sub', '--color-text', '--color-text-muted', '--color-accent-strong', '--color-accent', '--color-on-accent', '--color-btn-ink', '--color-on-btn-ink', '--color-danger'];
  for (const v of vars) assert.ok(body.includes(v), `缺变量 ${v}`);
  assert.ok((body.match(/root\.style\.setProperty/g) ?? []).length >= 14, `setProperty 少于 14 处`);
});
await check('T6-b', 'colorScheme 随暗色板同步（isDark → dark/light）', () => {
  const body = jsFnBody(pageFile, 'applyTheme');
  assert.ok(body.includes("palette.isDark ? 'dark' : 'light'") && body.includes('root.style.colorScheme'), '缺 colorScheme 同步');
});
await check('T6-c', '选择即切换（handleThemeSelect → applyTheme）+ 暗色板存在（THEME_PALETTES isDark）', () => {
  const sel = jsFnBody(pageFile, 'handleThemeSelect');
  assert.ok(sel.includes('applyTheme(paletteId)'), '缺 applyTheme 接线');
  assert.ok(/isDark:\s*true/.test(constantsFile), '常量缺暗色板');
});

console.log('\n=== P8-T7 外观：三档分段字号即时同步 --font-size-base（正常路径） ===');
await check('T7-a', '分段控件 .font-seg（radiogroup + aria-labelledby + keydown）+ 三档 v-for', () => {
  assert.ok(appearancePanel.includes('<div class="font-seg" role="radiogroup" aria-labelledby="cfg-font-scale-label" @keydown="onFontScaleKeydown">'),
    'seg 容器形态漂移（role/aria-labelledby/@keydown）');
  assert.ok(appearancePanel.includes('v-for="opt in FONT_SCALE_OPTIONS"') && appearancePanel.includes('role="radio"'), '缺三档 radio 渲染');
  const cpScript = pageFile.slice(pageFile.indexOf('<script setup'), pageFile.indexOf('</script>'));
  for (const label of ['小', '中', '大']) assert.ok(cpScript.includes(`'${label}'`), `缺档位 ${label}`);
});
await check('T7-b', '三档字号派生自 FONT_SCALE_SIZES（14px/16px/18px 单源，「小 14」文案形态）', () => {
  const cpScript = pageFile.slice(pageFile.indexOf('<script setup'), pageFile.indexOf('</script>'));
  assert.ok(cpScript.includes("(['small', 'medium', 'large'] as const).map((value) => ({"), 'FONT_SCALE_OPTIONS 未从固定档序派生');
  assert.ok(cpScript.includes("parseInt(FONT_SCALE_SIZES[value] ?? '', 10)"), '档位数值未由 parseInt(FONT_SCALE_SIZES…) 派生');
  assert.ok(cpScript.includes("${FONT_SCALE_LABELS[value]} ${parseInt(FONT_SCALE_SIZES[value] ?? '', 10)}"), '按钮文案未按「小 14」形态派生');
  const block = /export const FONT_SCALE_SIZES[\s\S]*?\};/.exec(constantsFile)?.[0] ?? '';
  assert.ok(block.includes("small: '14px'") && block.includes("medium: '16px'") && block.includes("large: '18px'"), '常量三档漂移');
});
await check('T7-c', '切换即时更新 --font-size-base 并落盘（selectFontScale：写 store + applyFontScale）', () => {
  const apply = jsFnBody(pageFile, 'applyFontScale');
  assert.ok(apply.includes('--font-size-base'), '缺根元素字号变量');
  const sel = jsFnBody(pageFile, 'selectFontScale');
  assert.ok(sel.includes('store.config.fontScale = scale;') && sel.includes('applyFontScale(scale);'), '缺落盘或即时生效链');
});

console.log('\n=== P8-T8 飞书 App ID 非 20 位 cli+hex 前置拦截（边界值） ===');
await check('T8-a', '渲染层正则字面保留（/^cli_[0-9a-fA-F]{16}$/ + 校验失败红字不保存）', () => {
  const body = jsFnBody(bridgeFile, 'saveFeishuAppId');
  assert.ok(body.includes('/^cli_[0-9a-fA-F]{16}$/.test(value)'), '校验正则被放宽或移除');
  assert.ok(body.includes('appidError') && body.includes('return'), '缺红字反馈或 early return');
});
await check('T8-b', '行为级：提取正则实测 19/21 位、缺 cli_、含 g 拦截；20 位 hex 放行', () => {
  const literal = /\/\^cli_\[0-9a-fA-F\]\{16\}\$\//.exec(bridgeFile)?.[0];
  assert.ok(literal, '源码未找到该正则字面');
  const re: RegExp = eval(literal);
  assert.ok(!re.test('cli_abc'), '19 位应拦截');
  assert.ok(!re.test('cli_0123456789abcdef0'), '21 位应拦截');
  assert.ok(!re.test('0123456789abcdef012345'), '缺 cli_ 前缀应拦截');
  assert.ok(!re.test('cli_0123456789abcdefg'), '含 g（非 hex）应拦截');
  assert.ok(re.test('cli_0123456789abcdef'), '合法 20 位应放行');
});

console.log('\n=== P8-T9 飞书 App Secret 留空保存保留原密钥（边界值） ===');
await check('T9', '留空不触发保存（saveFeishuSecret 空串 early return，不覆写主进程密钥）', () => {
  const body = jsFnBody(bridgeFile, 'saveFeishuSecret');
  assert.ok(/if \(!incoming\) return;/.test(body), '缺空串守卫（留空会以空串覆写原密钥）');
  assert.ok(body.includes("appSecret: incoming") && body.indexOf("if (!incoming) return;") < body.indexOf('appSecret: incoming'),
    '守卫须先于保存调用');
});

console.log('\n=== P8-T10 网页访问端口边界值（边界值，行为级） ===');
await check('T10-a', '1024 / 65535 通过（端口保持原值）', () => {
  assert.equal(sanitizeWebAccessConfig({ enabled: true, port: 1024, allowedHosts: [] }).port, 1024);
  assert.equal(sanitizeWebAccessConfig({ enabled: true, port: 65535, allowedHosts: [] }).port, 65535);
});
await check('T10-b', '1023 / 65536 / 非整数钳制回默认 8790（合法区间外不放行）', () => {
  assert.equal(sanitizeWebAccessConfig({ enabled: true, port: 1023, allowedHosts: [] }).port, 8790);
  assert.equal(sanitizeWebAccessConfig({ enabled: true, port: 65536, allowedHosts: [] }).port, 8790);
  assert.equal(sanitizeWebAccessConfig({ enabled: true, port: 80.5, allowedHosts: [] }).port, 8790);
});
await check('T10-c', '页面失焦夹取接线（clampWaPort → sanitizeWebAccessConfig；输入 min/max 1024–65535）', () => {
  const body = jsFnBody(pageFile, 'clampWaPort');
  assert.ok(body.includes('sanitizeWebAccessConfig(waRaw())'), '缺夹取接线');
  assert.ok(/v-model\.number="waPort"[^>]*min="1024"[^>]*max="65535"/.test(webPanel), '缺端口输入范围');
});

console.log('\n=== P8-T11 网页版关于页隐藏安装钮（边界值） ===');
await check('T11', '重启更新钮 v-if 含 downloaded 与 !isWebRuntime（桌面端显示/网页端隐藏）', () => {
  const tag = buttonTag(pageFile, 'about-install-btn');
  assert.ok(tag !== '', '缺 about-install-btn');
  assert.ok(tag.includes('updateStatus'), '缺更新态门控');
  assert.ok(tag.includes('downloaded'), '缺 downloaded 门控');
  assert.ok(tag.includes('!isWebRuntime'), '缺网页版隐藏（!isWebRuntime）');
});

console.log('\n=== P8-T12 网页版非安全上下文复制令牌走降级不抛异常（异常路径，行为级） ===');
await check('T12-a', 'copyWebAccessLink：isWebRuntime 分支先走 copyTextToClipboard(url)（早退隔离），桌面链保留', () => {
  const body = jsFnBody(pageFile, 'copyWebAccessLink');
  assert.ok(body.includes('if (isWebRuntime)'), '缺 web 分支');
  assert.ok(body.includes('copyTextToClipboard(url)'), '缺降级工具调用（裸调 navigator.clipboard 即违约）');
  assert.ok(body.indexOf('copyTextToClipboard') < body.indexOf('webAccessCopyLink'), 'web 分支须早退先于桌面 invoke');
  assert.ok(body.includes('请手动选择地址栏复制'), '缺失败指引');
});
await check('T12-b', '行为级：node 环境调用降级链返回 false 且零未捕获异常', async () => {
  let r: boolean | 'thrown' = 'thrown';
  try {
    r = await copyTextToClipboard('http://192.0.2.10:8790/?token=x');
  } catch {
    r = 'thrown';
  }
  assert.ok(r === false, `降级链应安全返回 false，实际 ${String(r)}`);
});

console.log('\n=== P8-T13 微信二维码过期自动换码达上限停止轮询（异常路径） ===');
await check('T13', '换码上限 qrAutoRefetch < 2 + 超限置 qrExpired 终态 + 停轮询 + 超限提示', () => {
  const body = jsFnBody(bridgeFile, 'pollQrcodeStatus');
  assert.ok(body.includes('qrAutoRefetch < 2'), '换码上限守卫丢失（将陷入无限轮询）');
  assert.ok(body.includes('qrExpired.value = true'), '超限终态缺失');
  assert.ok(body.includes('stopQrcodePoll()'), '超限路径未停轮询');
  assert.ok(body.includes('qrPollDisposed'), '缺 disposed 守卫');
  assert.ok(bridgeFile.includes('自动换码已达上限'), '缺超限提示文案');
  assert.ok(/startQrcodeLogin\(\{ auto: true \}\)/.test(bridgeFile) && bridgeFile.includes('刷新二维码'), '缺自动换码或手动重触发');
});

console.log('\n=== P8-T14 微信退出登录 / 网页访问重置令牌二次确认（异常路径） ===');
await check('T14-a', 'wechatLogout：requestConfirm 先于 save（取消不变/确认才执行）', () => {
  const body = jsFnBody(bridgeFile, 'wechatLogout');
  assert.ok(body.includes('requestConfirm'), '缺二次确认');
  assert.ok(body.includes('if (!ok) return;'), '缺取消短路');
  assert.ok(body.indexOf('requestConfirm') < body.indexOf('save({ wechat: { botToken'), '确认须先于执行');
});
await check('T14-b', 'regenerateWebAccessToken：requestConfirm 先于 webAccessRegenerateToken', () => {
  const body = jsFnBody(pageFile, 'regenerateWebAccessToken');
  assert.ok(body.includes('requestConfirm') && body.includes('if (!ok) return;'), '缺二次确认/取消短路');
  assert.ok(body.indexOf('requestConfirm') < body.indexOf('webAccessRegenerateToken()'), '确认须先于重生成');
});

console.log('\n=== P8-T15 飞书 Owner 两步清空 3 秒未确认自动退回（并发与状态） ===');
await check('T15', 'armed 门 + 3000ms 自动退回（字面钉）+ 窗口内二次点击才执行', () => {
  const body = jsFnBody(bridgeFile, 'clearFeishuOwner');
  assert.ok(body.includes('if (!feishuClearArmed.value)'), '缺首击 armed 门');
  assert.ok(/setTimeout\(\(\) => \{ feishuClearArmed\.value = false; \}, 3000\)/.test(body), '3 秒退回定时器缺失或被改值');
  const armedAt = body.indexOf('if (!feishuClearArmed.value)');
  const saveAt = body.indexOf("save({ feishu: { ownerOpenId: '' } })");
  assert.ok(saveAt > armedAt, '清空执行须在 armed 门之后（二击路径）');
});

console.log('\n=== P8-T16 关于页反复切换更新事件仅渲染层单一订阅者（并发与状态） ===');
await check('T16-a', 'ConfigPage 零直订阅（无 onUpdateStateChanged / removeUpdateStateListener）', () => {
  assert.ok(!pageFile.includes('onUpdateStateChanged'), 'ConfigPage 私自注册更新监听');
  assert.ok(!pageFile.includes('removeUpdateStateListener'), 'ConfigPage 私自反注册更新监听');
});
await check('T16-b', 'update-store 唯一订阅者（init 幂等守卫 offUpdateState）', () => {
  assert.ok(updateStoreFile.includes('onUpdateStateChanged'), 'update-store 缺订阅');
  assert.ok(/if \(offUpdateState\) return;/.test(updateStoreFile), 'update-store 订阅不幂等（重复 init 会叠加监听）');
});

console.log('\n=== NAV：BridgeSettings watchEffect 同步 settingsNavMeta.imActive（P4 桥接单源） ===');
await check('NAV', 'BridgeSettings 导入桥接层 watchEffect 回写 imActive；ConfigPage 保留切 tab 兜底刷新', () => {
  assert.ok(bridgeScript.includes("from '../../composables/use-settings-nav-bridge'"), 'BridgeSettings 未导入桥接层');
  assert.ok(/watchEffect[\s\S]{0,200}settingsNavMeta\.imActive/.test(bridgeScript), '缺 watchEffect 同步 imActive');
  assert.ok(pageFile.includes('settingsNavMeta'), 'ConfigPage 桥接引用丢失');
});

console.log(`\n结果：${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
}

void main();

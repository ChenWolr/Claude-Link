// tdd-ui-v2-p4-settings-nav-shell-verify.ts
// UI-V2 round-001 点 P4「设置页 ZCode 左侧分组导航 + 隐藏顶栏 + 去横向 Tab/自动保存/立即保存
// + CLI 诊断弹窗」契约脚本（用例正本 = 点指令测试用例清单 P4-T1~T12；视觉基准 =
// docs/prototypes/ui-five-points-2026-11-29/option-a-zcode-native-v2.html 设置态左侧导航 +
// 设置主舞台两区）。
//
// 覆盖：
//   · A 组 resolveSettingsTab 纯函数（8 合法 id 全过；非法/空/对象/数组/数字回落 'connection'）
//   · P4-T1 进入设置页左侧栏切换为分组导航且零聊天会话残留
//   · P4-T2 导航实时计数徽标 / IM·网页访问状态点 / 关于可更新点 / 底部 CLI 胶囊入口
//   · P4-T3 主区域隐藏顶栏 + settings-frame 舞台；横向 Tab 栏/页内返回钮/保存徽标/立即保存归零
//   · P4-T4 CLI 状态 + 存储目录 + 原生 settings 诊断完整迁入弹窗（遮罩/关闭/Esc/重检）
//   · P4-T5/T6 深链 ?tab= 白名单解析（侧栏高亮同源 + ConfigPage 双向同步 + 非法回落）
//   · P4-T7 保存失败/投影失败可见错误 Toast + lastSaveFailed 重入重试链保留
//   · P4-T8/T9/T10 折叠派生态 effectiveCollapsed（进设置自动展开/返回恢复折叠偏好不覆写）
//   · P4-T11/T12 防抖聚合保存与离页 flush 保留
// 运行：npx tsx scripts/tdd-ui-v2-p4-settings-nav-shell-verify.ts
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// A 组纯函数直测（桥接层为纯 vue 响应式模块，node 可加载）。
import { SETTINGS_TAB_IDS, resolveSettingsTab, type SettingsTabId } from '../src/renderer/composables/use-settings-nav-bridge';

const repoRoot = join(__dirname, '..');
const read = (rel: string): string => readFileSync(join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');

const sidebar = read('src/renderer/components/layout/AppSidebar.vue');
const layout = read('src/renderer/components/layout/AppLayout.vue');
const configPage = read('src/renderer/pages/ConfigPage.vue');
const bridgeSrc = read('src/renderer/composables/use-settings-nav-bridge.ts');

const sbTplStart = sidebar.indexOf('<template>');
const sidebarTpl = sidebar.slice(sbTplStart, sidebar.lastIndexOf('</template>'));
// 导航项数据总数（AppSidebar SETTINGS_NAV_GROUPS 组数据 label 字面统计，8 项）。
const SETTINGS_NAV_ITEMS_TOTAL = (sidebar.match(/label: '(连接|行为|外观|Skill|MCP|IM 机器人|网页访问|关于)'/g) ?? []).length;
const sidebarStyle = sidebar.slice(sidebar.indexOf('<style'));
const cpTplStart = configPage.indexOf('<template>');
const cpTemplate = configPage.slice(cpTplStart, configPage.lastIndexOf('</template>'));
const cpScript = configPage.slice(0, cpTplStart);

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${e instanceof Error ? e.message : String(e)}`); }
}

console.log('\n=== A · resolveSettingsTab 纯函数（白名单校验） ===');
check('A1 SETTINGS_TAB_IDS 恰为 8 个合法 id 且有序', () => {
  assert.deepEqual(
    [...SETTINGS_TAB_IDS],
    ['connection', 'behavior', 'appearance', 'skill', 'mcp', 'im', 'web', 'about'],
  );
});
check('A2 8 个合法 id 全部原样通过', () => {
  for (const id of SETTINGS_TAB_IDS) assert.equal(resolveSettingsTab(id), id, `合法 id ${id} 被改写`);
});
check('A3 非法/空/对象/数组/数字/布尔回落 connection', () => {
  assert.equal(resolveSettingsTab(undefined), 'connection');
  assert.equal(resolveSettingsTab(null), 'connection');
  assert.equal(resolveSettingsTab(''), 'connection');
  assert.equal(resolveSettingsTab('__invalid__'), 'connection');
  assert.equal(resolveSettingsTab('CONNECTION'), 'connection');
  assert.equal(resolveSettingsTab(123), 'connection');
  assert.equal(resolveSettingsTab(true), 'connection');
  assert.equal(resolveSettingsTab({ tab: 'about' }), 'connection');
  assert.equal(resolveSettingsTab(['about']), 'connection');
});
check('A4 返回类型为 SettingsTabId 联合（编译期形状）', () => {
  const t: SettingsTabId = resolveSettingsTab('about');
  assert.equal(t, 'about');
});

console.log('\n=== P4-T1 · 设置态左侧栏切换（零聊天会话残留） ===');
const settingsBranchStart = sidebarTpl.indexOf('<template v-if="isConfigRoute">');
check('T1-1 侧栏设置分支存在且先于聊天分支（三分流首臂）', () => {
  assert.ok(settingsBranchStart > -1, '缺 <template v-if="isConfigRoute"> 设置分支');
  const chatBranch = sidebarTpl.indexOf('<template v-else-if="!effectiveCollapsed">');
  assert.ok(chatBranch > settingsBranchStart, '聊天分支未改为 v-else-if 第二臂');
  const railBranch = sidebarTpl.indexOf('<nav v-else class="sidebar__rail"');
  assert.ok(railBranch > chatBranch, '折叠窄轨未保持 v-else 第三臂');
});
check('T1-2 设置分支顶部「← 返回会话」返回钮（点击回 / ）', () => {
  const branch = sidebarTpl.slice(settingsBranchStart, sidebarTpl.indexOf('<template v-else-if="!effectiveCollapsed">'));
  assert.ok(branch.includes('返回会话'), '设置分支缺「返回会话」文案');
  assert.ok(branch.includes("router.push('/')"), '返回钮未接 router.push(\'/\')');
});
check('T1-3 三组 8 项导航：基础设置/Agent 能力/接入与系统 + 8 个导航按钮（组数据单源 v-for）', () => {
  for (const label of ['基础设置', 'Agent 能力', '接入与系统']) {
    assert.ok(sidebar.includes(`label: '${label}'`), `缺分组标签「${label}」（SETTINGS_NAV_GROUPS 数据）`);
  }
  const branch = sidebarTpl.slice(settingsBranchStart, sidebarTpl.indexOf('<template v-else-if="!effectiveCollapsed">'));
  assert.ok(branch.includes('snav__item'), '缺 snav__item 导航项');
  for (const label of ['连接', '行为', '外观', 'Skill', 'MCP', 'IM 机器人', '网页访问', '关于']) {
    assert.ok(sidebar.includes(`label: '${label}'`), `导航项「${label}」缺失（组数据 label 字面）`);
  }
});
check('T1-4 设置分支 DOM 零聊天会话残留（session-card/sidebar__sessions/新会话钮/搜索框不在设置分支）', () => {
  const branch = sidebarTpl.slice(settingsBranchStart, sidebarTpl.indexOf('<template v-else-if="!effectiveCollapsed">'));
  for (const anchor of ['session-card', 'sidebar__sessions', 'sidebar__search', '新会话', 'sidebar__tabs', 'sidebar__batchbar']) {
    assert.ok(!branch.includes(anchor), `设置分支残留聊天态锚点「${anchor}」`);
  }
});

console.log('\n=== P4-T2 · 实时计数/状态点/更新点/CLI 入口 ===');
check('T2-1 计数徽标接线：connection←providerStore.providers.length；skill/mcp←settingsNavMeta', () => {
  assert.ok(sidebar.includes('providerStore.providers.length'), 'connection 徽标未读 providerStore.providers.length');
  assert.ok(sidebar.includes('settingsNavMeta.skillCount'), 'skill 徽标未读 settingsNavMeta.skillCount');
  assert.ok(sidebar.includes('settingsNavMeta.mcpCount'), 'mcp 徽标未读 settingsNavMeta.mcpCount');
});
check('T2-2 状态点接线：im←settingsNavMeta.imActive；web←settingsNavMeta.webAccessRunning；about←updateStore.badgeVisible', () => {
  assert.ok(sidebar.includes("settingsNavMeta.imActive"), 'im 状态点未读 settingsNavMeta.imActive');
  assert.ok(sidebar.includes('settingsNavMeta.webAccessRunning'), 'web 状态点未读 settingsNavMeta.webAccessRunning');
  assert.ok(sidebar.includes('badgeVisible'), 'about 更新点未读 updateStore.badgeVisible');
});
check('T2-3 MCP 待扫提示点：snav__item--stale 绑定（mcpStalePending && 非活跃）+ 样式 ::after', () => {
  assert.ok(sidebar.includes("'snav__item--stale': item.id === 'mcp' && mcpStalePending && activeSettingsTab !== 'mcp'"), 'MCP 项缺 stale 提示点条件绑定');
  assert.ok(sidebarStyle.includes('.snav__item--stale::after {'), '缺 .snav__item--stale::after 提示点样式');
});
check('T2-4 底部 CLI 胶囊在设置分支 snav__foot，点击置 cliDiagModalOpen = true', () => {
  const branch = sidebarTpl.slice(settingsBranchStart, sidebarTpl.indexOf('<template v-else-if="!effectiveCollapsed">'));
  const footAt = branch.indexOf('class="snav__foot"');
  assert.ok(footAt > -1, '缺底部 snav__foot');
  const pillAt = branch.indexOf('class="cli-pill"');
  assert.ok(pillAt > footAt, 'CLI 胶囊不在 snav__foot 内');
  assert.ok(branch.includes('@click="cliDiagModalOpen = true"'), 'CLI 胶囊未接 cliDiagModalOpen = true');
  assert.ok(sidebar.includes('存' + '储诊断'), 'CLI 胶囊缺「存储诊断」文案（cliPillText 计算属性）');
});
check('T2-5 冷深链 /config?tab=mcp 挂载即单次刷新（onMounted 块补刷新；watch immediate 签名不动）', () => {
  // 冷深链 gap：watch(activeTab, { immediate: true }) 首拍在 setup 期同步执行，此刻 v-show 常挂的
  // McpSettings 尚未挂载（mcpSettingsRef=null），refresh 静默 no-op——onMounted 完成后须补单次
  // 刷新；非 mcp tab 挂载不得触发多余探测（该调用点应恰 2 处=快照订阅回调+挂载块）。
  const refreshCall = "if (activeTab.value === 'mcp') void mcpSettingsRef.value?.refresh?.();";
  const total = cpScript.split(refreshCall).length - 1;
  assert.equal(total, 2, `冷深链挂载刷新缺失或多设（调用点应恰 2 处，现 ${total} 处）`);
  const mountAt = cpScript.indexOf('onMounted(() => {\n  stopSkillDirsChanged');
  assert.ok(mountAt > -1, '未找到信号订阅 onMounted 挂载块');
  const mountBlk = cpScript.slice(mountAt, cpScript.indexOf('\n});', mountAt));
  assert.ok(mountBlk.includes(refreshCall), '信号订阅挂载块内缺冷深链 MCP 单次刷新');
  assert.ok(/watch\(activeTab, \(tab\) => \{[\s\S]*?\n\}, \{ immediate: true \}\);/.test(cpScript), 'watch(activeTab, ..., { immediate: true }) 既有契约签名被改动');
});
check('T2-6 导航 MCP 计数并入托管域 mcpServers + performInit 装载后刷新', () => {
  const at = cpScript.indexOf('async function refreshSettingsNavMcpCount');
  assert.ok(at > -1, '缺 refreshSettingsNavMcpCount');
  const body = cpScript.slice(at, cpScript.indexOf('\n}', at));
  assert.ok(body.includes('const managed = Array.isArray(store.config.mcpServers) ? store.config.mcpServers.length : 0;'), '计数缺托管域 Array.isArray 守卫的 managed 口径');
  assert.ok(body.includes('managed + snap.userServers.length + snap.projectDirs.reduce((n, d) => n + d.servers.length, 0)'), '合计式未并入 managed（用户级+项目目录口径漂移）');
  const initAt = cpScript.indexOf('async function performInit');
  assert.ok(initAt > -1, '缺 performInit');
  const initBlk = cpScript.slice(initAt, cpScript.indexOf('\n}', initAt));
  const loadAt = initBlk.indexOf('await store.loadConfig();');
  assert.ok(loadAt > -1, 'performInit 缺 loadConfig');
  assert.ok(initBlk.slice(loadAt).includes('void refreshSettingsNavMcpCount();'), 'loadConfig 完成后缺导航 MCP 计数刷新（onMounted 首拍可早于 loadConfig 读到空 mcpServers）');
});
check('T2-7 导航 MCP 计数刷新代际守卫（并发拍乱序回包不得覆盖新拍结果）', () => {
  // F-R2-2（round-002）：refreshSettingsNavMcpCount 四调用点（performInit/onMounted/
  // snapshotChanged 订阅/切 mcp tab）多拍并发，MCP_SNAPSHOT_GET 每次独立 async 收集无在途
  // 去重，旧拍回包（旧 userServers/projectDirs 快照）与实时 managed 拼合后可覆盖新拍结果——
  // 形态同 McpSettings.refreshGen 先例：入口自增代际，回包后代际失守即早退不写。
  const at = cpScript.indexOf('async function refreshSettingsNavMcpCount');
  assert.ok(at > -1, '缺 refreshSettingsNavMcpCount');
  const body = cpScript.slice(at, cpScript.indexOf('\n}', at));
  assert.ok(cpScript.includes('let navMcpCountGen = 0;'), '缺 navMcpCountGen 代际计数声明');
  const genAt = body.indexOf('const gen = ++navMcpCountGen;');
  assert.ok(genAt > -1, '刷新入口缺代际自增（const gen = ++navMcpCountGen；删守卫应 RED）');
  const tryAt = body.indexOf('try {');
  assert.ok(tryAt > -1 && tryAt > genAt, '代际自增须在 try 之前（函数首行）');
  const guard = 'if (gen !== navMcpCountGen) return;';
  const guardAt = body.indexOf(guard);
  assert.ok(guardAt > -1, '回包后缺代际失守早退守卫（if (gen !== navMcpCountGen) return;）');
  const awaitAt = body.indexOf('await window.claudeLink.getMcpSnapshot()');
  const writeAt = body.indexOf('settingsNavMeta.mcpCount =');
  assert.ok(awaitAt > -1 && writeAt > -1, '计数刷新主体形态漂移（缺 getMcpSnapshot 或 mcpCount 写点）');
  assert.ok(guardAt > awaitAt && guardAt < writeAt, '守卫须位于 getMcpSnapshot 回包之后、写 mcpCount 之前');
  // TDZ 时序钉（round-002 复修实证）：函数声明提升而 let 不提升——watch(activeTab,{immediate:true})
  // 在 setup 期同步首拍（深链 ?tab=mcp 时 activeTab 初值即 'mcp'，同步走 L472 分支调本函数），
  // 声明若置于该 watch 之后（如函数旁），守卫自增行触达未初始化变量 → ReferenceError。声明必须
  // 位于 watch(activeTab) 之前（顶部 let 状态区）。
  const declAt = cpScript.indexOf('let navMcpCountGen = 0;');
  const watchAt = cpScript.indexOf('watch(activeTab, (tab) => {');
  assert.ok(watchAt > -1, '缺 watch(activeTab) 锚（immediate 首拍载体被改动）');
  assert.ok(declAt > -1 && declAt < watchAt, 'navMcpCountGen 声明须先于 watch(activeTab,{immediate:true}) 执行点（let 不提升，深链 ?tab=mcp 同步首拍先于声明即 TDZ）');
});

console.log('\n=== P4-T3 · 隐藏顶栏 + settings-frame 舞台 + 旧 UI 归零 ===');
check('T3-1 /config 隐藏 AppHeader（v-if="!isConfigRoute"）', () => {
  assert.ok(layout.includes('<AppHeader v-if="!isConfigRoute" />'), 'AppHeader 未按 isConfigRoute 隐藏');
});
check('T3-2 workspace-main--config 形态（panel 底 + 8px 8px 8px 0 内嵌）', () => {
  assert.ok(layout.includes("'workspace-main--config': isConfigRoute"), 'workspace-main 缺 config 修饰类绑定');
  const at = layout.indexOf('.workspace-main--config {');
  assert.ok(at > -1, '缺 .workspace-main--config 样式');
  const blk = layout.slice(at, layout.indexOf('}', at));
  assert.ok(blk.includes('background: var(--color-panel);'), 'config 主区底色非 --color-panel');
  assert.ok(blk.includes('padding: 8px 8px 8px 0;'), 'config 主区 padding 非 8px 8px 8px 0');
});
check('T3-3 settings-frame 圆角内嵌舞台（panel-soft 底 + border + 14px 圆角）', () => {
  const at = configPage.indexOf('.settings-frame {');
  assert.ok(at > -1, '缺 .settings-frame 舞台样式');
  const blk = configPage.slice(at, configPage.indexOf('}', at));
  assert.ok(blk.includes('background: var(--color-panel-soft);'), '舞台底色非 panel-soft');
  assert.ok(blk.includes('border-radius: 14px;'), '舞台圆角非 14px');
  assert.ok(blk.includes('flex: 1;'), '舞台未 flex:1 填满主区');
});
check('T3-4 旧 UI 归零（负断言）：page-head/back-button/tabs-row/save-actions/立即保存/save-badge/页面级 banner', () => {
  assert.ok(!cpTemplate.includes('class="page-head"'), 'page-head 残留');
  assert.ok(!cpTemplate.includes('back-button'), '页内返回钮残留');
  assert.ok(!cpTemplate.includes('tabs-row'), 'tabs-row 残留');
  assert.ok(!cpTemplate.includes('save-actions'), 'save-actions 残留');
  assert.ok(!cpTemplate.includes('立即保存'), '「立即保存」按钮残留');
  assert.ok(!cpTemplate.includes('save-badge'), '「已自动保存」徽标残留');
  assert.ok(!cpTemplate.includes('class="banner'), '页面级横幅残留');
});
check('T3-5 handleSave 与 @click="handleSave" 接线同步移除', () => {
  assert.ok(!cpScript.includes('async function handleSave()'), 'handleSave 函数残留');
  assert.ok(!cpTemplate.includes('@click="handleSave"'), '立即保存接线残留');
});

console.log('\n=== P4-T4 · CLI 诊断弹窗（状态 + 存储目录 + 原生 settings 诊断） ===');
check('T4-1 弹窗 Teleport 到 body、v-if=cliDiagModalOpen、遮罩点击可关', () => {
  assert.ok(cpTemplate.includes('<Teleport to="body">'), '弹窗未 Teleport 到 body');
  const tp = cpTemplate.indexOf('<Teleport to="body">');
  const slice = cpTemplate.slice(tp);
  assert.ok(slice.includes('v-if="cliDiagModalOpen"'), '弹窗缺 v-if="cliDiagModalOpen"');
  assert.ok(slice.includes('@click.self="closeCliDiag"'), '遮罩缺点击关闭');
});
check('T4-2 弹窗含 CLI 检测状态 + 存储目录四路径 + 原生 settings 诊断', () => {
  const tp = cpTemplate.indexOf('<Teleport to="body">');
  const slice = cpTemplate.slice(tp);
  assert.ok(slice.includes('CLI 与数据存储目录'), '弹窗缺标题「CLI 与数据存储目录」');
  for (const label of ['根目录', '配置文件', '工作空间历史', '会话数据库']) {
    assert.ok(slice.includes(label), `弹窗缺存储目录项「${label}」`);
  }
  assert.ok(slice.includes('Claude Code 原生 settings 诊断'), '弹窗缺原生 settings 诊断块');
  assert.ok(slice.includes('envKeysBySource'), '弹窗诊断缺 envKeysBySource 逐层渲染');
});
check('T4-3 重新检测：store.detectCli() 接线 + 检测后刷新原生诊断 + detectingCli 防重入', () => {
  const fnAt = cpScript.indexOf('async function reDetectCli()');
  assert.ok(fnAt > -1, '缺 reDetectCli 重检函数');
  const fn = cpScript.slice(fnAt, cpScript.indexOf('}', cpScript.indexOf('await store.detectCli()', fnAt)));
  assert.ok(fn.includes('await store.detectCli()'), '重检未调 store.detectCli()');
  assert.ok(fn.includes('refreshNativeSettingsDiagnostic'), '重检后未刷新原生诊断');
  assert.ok(cpTemplate.includes('@click="reDetectCli"'), '弹窗缺重新检测按钮接线');
  const btnAt = cpTemplate.indexOf('@click="reDetectCli"');
  const btnTag = cpTemplate.slice(cpTemplate.lastIndexOf('<button', btnAt), btnAt);
  assert.ok(btnTag.includes(':disabled="store.detectingCli"'), '重检钮缺 detectingCli 防重入');
});
check('T4-4 Esc 关闭：keydown 监听随开关联动 + 卸载清理', () => {
  assert.ok(cpScript.includes('function onCliDiagKeydown'), '缺 Esc 处理器');
  const at = cpScript.indexOf('watch(cliDiagModalOpen');
  assert.ok(at > -1, '缺 cliDiagModalOpen watch（监听随开关联动）');
  const unmountAt = cpScript.lastIndexOf('onUnmounted(');
  const unmountBlk = cpScript.slice(unmountAt, cpScript.indexOf('});', unmountAt));
  assert.ok(unmountBlk.includes('onCliDiagKeydown'), '卸载缺 Esc 监听清理');
});
check('T4-5 sidebar CLI 胶囊与 ConfigPage 弹窗共享同一 cliDiagModalOpen（桥接导出）', () => {
  assert.ok(bridgeSrc.includes('export const cliDiagModalOpen = ref(false);'), '桥接缺 cliDiagModalOpen 导出');
  assert.ok(sidebar.includes('cliDiagModalOpen'), '侧栏未消费 cliDiagModalOpen');
  assert.ok(configPage.includes('cliDiagModalOpen'), 'ConfigPage 未消费 cliDiagModalOpen');
});

console.log('\n=== P4-T5/T6 · 深链解析与双向同步 ===');
check('T5-1 侧栏 activeSettingsTab ← resolveSettingsTab(route.query.tab)（高亮同源）', () => {
  assert.ok(sidebar.includes('resolveSettingsTab(route.query.tab)'), '侧栏高亮未走 resolveSettingsTab');
});
check('T5-2 侧栏 selectSettingsTab → router.replace({ path: /config, query: { tab } })', () => {
  assert.ok(sidebar.includes("router.replace({ path: '/config', query: { tab } })"), 'selectSettingsTab 接线漂移');
});
check('T5-3 ConfigPage activeTab 经 route.query 双向同步（resolveSettingsTab 白名单 + replace）', () => {
  assert.ok(cpScript.includes('resolveSettingsTab(route.query.tab)'), 'ConfigPage 深链解析未走 resolveSettingsTab');
  assert.ok(/watch\(\s*\(\)\s*=>\s*route\.query/.test(cpScript), 'ConfigPage 缺 route.query watch 同步');
  assert.ok(cpScript.includes('resolveSettingsTab'), 'ConfigPage 未复用桥接白名单');
});

console.log('\n=== P4-T7 · 保存失败/投影失败可见错误 + 重入重试 ===');
check('T7-1 自动保存成功但 projectionOk===false 弹错误 Toast；catch 失败弹错误 Toast', () => {
  const at = cpScript.indexOf('function scheduleAutoSave(');
  const fn = cpScript.slice(at, cpScript.indexOf('async function saveUntilSettled', at));
  assert.ok(fn.includes('showToast(\'设置保存失败（原生配置投影失败），请检查 settings.local.json 权限'), '投影失败缺错误 Toast');
  assert.ok(/catch\s*\{[\s\S]*showToast\([\s\S]*'error'\)/.test(fn), 'catch 失败缺错误 Toast');
});
check('T7-2 projectionOk 三元与 saveStatus 状态机保留（hb13-v/save-race 同源钉）', () => {
  assert.ok(cpScript.includes("store.config.projectionOk === false ? 'projection-failed' : 'saved'"), 'projectionOk 三元漂移');
  assert.ok(cpScript.includes("const saveStatus = ref<'idle' | 'saving' | 'saved' | 'error' | 'projection-failed'>('idle');"), 'saveStatus 状态机漂移');
});
check('T7-3 lastSaveFailed 重入重试链保留（performInit 抢救重存）', () => {
  assert.ok(cpScript.includes('if (lastSaveFailed.value)'), 'performInit 缺 lastSaveFailed 检测');
  assert.ok(/await store\.saveConfig\(\);\s*\} catch \{[\s\S]*?lastSaveFailed\.value = false;/.test(configPage), '重存 catch 清标志形态漂移');
});
check('T7-4 watch(saveStatus) 刷新网页访问信息保留', () => {
  assert.ok(/watch\(saveStatus,\s*\(status\) => \{\s*if \(status === 'saved' \|\| status === 'projection-failed'\) void refreshWebAccessInfo\(\);/.test(configPage), 'watch(saveStatus) 刷新链漂移');
});

console.log('\n=== P4-T8/T9/T10 · 折叠派生态（进设置自动展开/返回恢复且不覆写偏好） ===');
check('T8-1 AppLayout 派生态：effectiveCollapsed = !isConfigRoute && sidebarCollapsed', () => {
  assert.ok(layout.includes('const isConfigRoute = computed(() => route.name === \'config\');'), '缺 isConfigRoute 派生');
  assert.ok(/const effectiveCollapsed = computed\(\(\) => !isConfigRoute\.value && sessionStore\.sidebarCollapsed\);/.test(layout), 'effectiveCollapsed 派生形态漂移');
});
check('T8-2 侧栏拖宽手柄 v-if 折叠门控改走 effectiveCollapsed', () => {
  const at = layout.indexOf('class="resize-handle resize-handle--sidebar"');
  const line = layout.slice(layout.lastIndexOf('\n', at) + 1, layout.indexOf('\n', at));
  assert.ok(line.includes('v-if="!effectiveCollapsed"'), '侧栏手柄未改 effectiveCollapsed 门控');
});
check('T8-3 侧栏根类绑定：sidebar--collapsed ← effectiveCollapsed + sidebar--settings ← isConfigRoute', () => {
  assert.ok(sidebar.includes(":class=\"['sidebar', { 'sidebar--collapsed': effectiveCollapsed, 'sidebar--settings': isConfigRoute }]\""), '侧栏根类绑定漂移');
});
check('T8-4 设置态去右边框（.sidebar--settings border-right: none）且基础 .sidebar 分隔线保留', () => {
  const at = sidebarStyle.indexOf('.sidebar--settings {');
  assert.ok(at > -1, '缺 .sidebar--settings 样式');
  const blk = sidebarStyle.slice(at, sidebarStyle.indexOf('}', at));
  assert.ok(blk.includes('border-right: none;'), '设置态未去右边框');
  const baseAt = sidebarStyle.indexOf('.sidebar {');
  const baseBlk = sidebarStyle.slice(baseAt, sidebarStyle.indexOf('}', baseAt));
  assert.ok(baseBlk.includes('border-right: 1px solid var(--color-border-strong);'), '.sidebar 基础分隔线被改（theme-separator 钉）');
});
check('T9-1 折叠偏好零覆写：AppLayout/AppSidebar 布局层无 cl.sidebarCollapsed 写入（写点唯 session-store toggle）', () => {
  assert.ok(!layout.includes('cl.sidebarCollapsed'), 'AppLayout 出现折叠偏好键写点');
  assert.ok(!sidebar.includes('cl.sidebarCollapsed'), 'AppSidebar 出现折叠偏好键写点');
});
check('T9-2 设置分支独立于折叠态（isConfigRoute 首臂，折叠窄轨 v-else 不在设置态渲染）', () => {
  const settingsBranch = sidebarTpl.slice(settingsBranchStart, sidebarTpl.indexOf('<template v-else-if="!effectiveCollapsed">'));
  assert.ok(settingsBranch.includes('snav__scroll'), '设置分支缺导航主体');
  assert.ok(!sidebarTpl.slice(settingsBranchStart).startsWith('<template v-if="!store.sidebarCollapsed">'), '聊天态折叠门控未让位于设置分支');
});

console.log('\n=== P4-T11/T12 · 防抖聚合保存与离页 flush 保留 ===');
check('T11-1 700ms 防抖聚合（scheduleAutoSave setTimeout 700）+ 快照比对 watch 保留', () => {
  assert.ok(cpScript.includes('}, 700);'), '防抖窗漂移（须 700ms）');
  assert.ok(/watch\(configSnapshot, \(snap\) => \{/.test(cpScript), '快照比对 watch 漂移');
});
check('T12-1 离页 flush：onBeforeUnmount 清 saveTimer + saveUntilSettled 强制落盘', () => {
  const at = cpScript.indexOf('onBeforeUnmount(() => {');
  assert.ok(at > -1, '缺离页 flush 块');
  const blk = cpScript.slice(at, cpScript.indexOf('});', at));
  assert.ok(blk.includes('if (saveTimer)'), 'flush 缺防抖定时器守卫');
  assert.ok(blk.includes('clearTimeout(saveTimer)'), 'flush 未清防抖定时器');
  assert.ok(blk.includes('saveUntilSettled()'), 'flush 未走 saveUntilSettled');
});
check('T12-2 PERSISTED_FIELDS 全字段保留（webAccess/translation/skillOverrides 等）', () => {
  // round-004 G1 单源上移（J4 最小同步）：页面挂单源——m 改读 shared 清单全文。
  const m = cpScript.includes('const PERSISTED_FIELDS = CONFIG_PERSISTED_FIELDS;')
    ? ((read('src/shared/config-editable-fields.ts').match(/export const CONFIG_PERSISTED_FIELDS = \[[\s\S]*?\] as const;/)?.[0] ?? '')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, ''))
    : (cpScript.match(/const PERSISTED_FIELDS = \[[\s\S]*?\] as const;/)?.[0] ?? null);
  assert.ok(m, 'PERSISTED_FIELDS 形态漂移');
  for (const f of ['webAccess', 'translation', 'skillOverrides', 'fontScale', 'themePaletteId', 'queueEnabled']) {
    assert.ok(m.includes(`'${f}'`), `PERSISTED_FIELDS 缺 '${f}'`);
  }
});

console.log('\n=== 裁决 D5 · tab 语义配对（侧栏 tablist/tab + ConfigPage tabpanel） ===');
check('D5-1 侧栏 nav.snav__scroll 带 role="tablist" aria-label="设置分类"，8 项经 v-for 带动态 id/role/:aria-selected', () => {
  assert.ok(sidebarTpl.includes('<nav class="snav__scroll" role="tablist" aria-label="设置分类">'), '侧栏导航缺 role=tablist');
  const navAt = sidebarTpl.indexOf('<nav class="snav__scroll"');
  const navSlice = sidebarTpl.slice(navAt, sidebarTpl.indexOf('</nav>', navAt));
  assert.equal((navSlice.match(/role="tab"/g) ?? []).length, 1, 'role="tab" 模板点应恰 1 处（v-for 展开 8 项）');
  assert.equal((navSlice.match(/:aria-selected="activeSettingsTab === item.id"/g) ?? []).length, 1, '缺 :aria-selected 动态绑定（v-for 单点）');
  assert.ok(navSlice.includes(':id="`cfg-tab-${item.id}`"'), '缺动态 id="cfg-tab-*"');
  assert.equal(SETTINGS_NAV_ITEMS_TOTAL, 8, '导航项数据总数 ≠ 8');
});
check('D5-2 ConfigPage 8 个 v-show 面板均 role="tabpanel" + aria-labelledby 配对（v-show 常挂不变）', () => {
  assert.equal((cpTemplate.match(/role="tabpanel" aria-labelledby="cfg-tab-/g) ?? []).length, 8, 'tabpanel 配对计数 ≠ 8');
  assert.equal((cpTemplate.match(/v-show="activeTab === '/g) ?? []).length, 8, 'v-show 面板计数 ≠ 8');
  assert.equal((cpTemplate.match(/v-if="activeTab === '/g) ?? []).length, 0, '面板被改 v-if（常挂态被重置）');
});

console.log('\n=== 边界 · 桥接层形状 ===');
check('B1 桥接层导出齐全（SETTINGS_TAB_IDS/SettingsTabId/resolveSettingsTab/cliDiagModalOpen/mcpStalePending/settingsNavMeta）', () => {
  assert.ok(bridgeSrc.includes('export const SETTINGS_TAB_IDS'), '缺 SETTINGS_TAB_IDS 导出');
  assert.ok(bridgeSrc.includes('export type SettingsTabId'), '缺 SettingsTabId 导出');
  assert.ok(bridgeSrc.includes('export function resolveSettingsTab'), '缺 resolveSettingsTab 导出');
  assert.ok(bridgeSrc.includes('export const mcpStalePending = ref(false);'), '缺 mcpStalePending 导出');
  assert.ok(bridgeSrc.includes('skillCount: null as number | null'), 'settingsNavMeta 缺 skillCount');
  assert.ok(bridgeSrc.includes('mcpCount: null as number | null'), 'settingsNavMeta 缺 mcpCount');
  assert.ok(bridgeSrc.includes('imActive: false'), 'settingsNavMeta 缺 imActive');
  assert.ok(bridgeSrc.includes('webAccessRunning: false'), 'settingsNavMeta 缺 webAccessRunning');
});
check('B2 ConfigPage 消费桥接 mcpStalePending（订阅回调写桥接态，本地重复声明归零）', () => {
  assert.ok(cpScript.includes('mcpStalePending.value = true;'), '订阅回调缺 stale 置位');
  assert.ok(cpScript.includes('mcpStalePending.value = false;'), '进 tab 缺 stale 复位');
  assert.ok(!cpScript.includes('const mcpStalePending = ref(false);'), '本地重复声明残留（应由桥接单源）');
});

console.log(`\n=== 结果：${pass} 通过 / ${fail} 失败 ===`);
if (fail > 0) process.exit(1);

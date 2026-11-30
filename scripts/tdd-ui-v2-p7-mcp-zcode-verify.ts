// tdd-ui-v2-p7-mcp-zcode-verify.ts
// P7（ui-v2 round-001）「MCP 页与 Skill 风格统一重构（去嵌套左栏，100% 功能保留）」契约脚本。
// 用例正本：本轮 P7 派发指令「测试用例清单」P7-T1~T15（逐条转写）；视觉基准 =
// docs/prototypes/ui-five-points-2026-11-29/option-a-zcode-native-v2.html MCP 设置页区域。
// 全部为纯 node 读文件 + 字面/正则断言（SFC 不可行为实例化——仓库无 @vue/test-utils，
// 沿 selftest-mcp-settings / tdd-mcp-manual-scan-verify 读源码静态钉先例），不 import
// Electron、不跑 DB、无 fs 写副作用。
//
// 覆盖映射（用例 → 断言）：
//   T1  去嵌套双栏 → 单栏统一工具栏（.mcp-single + .z-toolbar：作用域下拉/搜索/三态筛选/单域按钮）
//   T2  传输协议分组 STDIO / HTTP·SSE（cardGroups 双组标签）
//   T3  页内编辑器 表单⇄JSON 双模式双向切换与保存生效
//   T4  编辑态 Esc 返回列表且不误关设置页
//   T5  托管域启停开关/删除动作/strictMcpConfig 说明气泡
//   T6  env/headers 掩码哨兵（回显/照传/还原/新增态拦截）
//   T7  禁用态禁测（单条测试按钮 disabled 门 + handler 早退）
//   T8  四态状态点（未测/测试中/成功/失败 → row__st--off/--busy/--ok/--fail）
//   T9  同域重选不清空搜索/筛选（switchScope changed 同作用域短路）
//   T10 导入 JSON 三形态 + 跳过项可见反馈
//   T11 整域/单条导出明文不出主进程 + 网页端一次性票据降级
//   T12 跨作用域切换清空搜索/筛选并退出编辑/导入子视图
//   T13 托管域零磁盘扫描（入口排除 + manualScan 早退）
//   T14 用户级/项目级仅扫描当前选中作用域（dir 白名单接线）
//   T15 批量测试入口（仅探测当前作用域已启用条目 + 行状态点联动）
//   NAV P7 同步钉：watchEffect 回写桥接 settingsNavMeta.mcpCount（P4 建立的桥，侧栏徽标单源）
// 运行：npx tsx scripts/tdd-ui-v2-p7-mcp-zcode-verify.ts（P9 统一登记 selftest-static-list /
//   tsconfig.tdd.json，本点严禁自登记）。
// RED 预期（未实现树）：T1/T9/T12/T15-batch/NAV 的新结构钉 FAIL；T2~T8/T10/T11/T13/T14
//   的功能保全钉现状绿（100% 功能保留的回归面）。
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const repoRoot = join(__dirname, '..');
const read = (rel: string): string => readFileSync(join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');

const msFile = read('src/renderer/components/config/McpSettings.vue');

// 组件三切片：script / template / style（tdd-config-h1-h7-verify 同款切法）。
const scriptStart = msFile.indexOf('<script setup lang="ts">');
const scriptEnd = msFile.indexOf('</script>', scriptStart);
const script = scriptStart !== -1 && scriptEnd > scriptStart ? msFile.slice(scriptStart, scriptEnd) : msFile.slice(0, msFile.indexOf('<template>'));
const tplStart = msFile.indexOf('<template>');
const template = msFile.slice(tplStart, msFile.lastIndexOf('</template>'));
const style = msFile.slice(msFile.indexOf('<style'));

function countOccurrences(haystack: string, needle: string): number {
  let n = 0;
  let i = haystack.indexOf(needle);
  while (i > -1) { n += 1; i = haystack.indexOf(needle, i + needle.length); }
  return n;
}

/** 函数体切片：自 `function <name>(`（含 async 前缀形态）起，先配平参数表圆括号（参数默认值/
 *  内联类型标注 `Array<{ … }>` 中的花括号不误当函数体起点），再深度计数花括号归零。 */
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
  // 函数体开括号：签名行（参数表闭括号 → 行尾）上的最后一个 '{'——返回类型注解内联
  // `Promise<{ … } | { … }>` 的花括号不误当函数体起点（analyzeImportText 形态）；跨行签名
  // 回退为参数表后的首个 '{'。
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

/** 以锚串起点的花括号平衡块切片（computed/watch 等非 function 形态用）。 */
function blockFrom(src: string, anchor: string): string {
  const at = src.indexOf(anchor);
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

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try {
    fn();
    pass += 1;
    console.log(`  ✅ ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`  ❌ ${name} — ${e instanceof Error ? e.message : String(e)}`);
  }
}

// ── 常用切片 ────────────────────────────────────────────────────────────────
const switchScopeBody = jsFnBody(script, 'switchScope');
const manualScanBody = jsFnBody(script, 'manualScan');
const probeAllBody = jsFnBody(script, 'probeAllInView');
const manualBody = jsFnBody(script, 'manualProbeAll');
const exportScopeBody = jsFnBody(script, 'exportScopeJson');
const exportSingleBody = jsFnBody(script, 'exportSingleServer');
const zToolbarAt = template.indexOf('class="z-toolbar"');
const zToolbarSlice = zToolbarAt === -1 ? '' : template.slice(zToolbarAt, template.indexOf('</div>', template.indexOf('class="z-search', zToolbarAt)) + '</div>'.length);

console.log('\n=== P7 ui-v2 MCP 页 ZCode 单栏统一重构契约（T1~T15 + NAV） ===\n');

console.log('── T1 去嵌套双栏 → 与 Skill 统一的单栏工具栏 ──');
check('T1-a 旧嵌套左栏整体移除：mcp-rail 全文件零出现（模板 nav + CSS 类族）', () => {
  assert.strictEqual(countOccurrences(msFile, 'mcp-rail'), 0, `mcp-rail 残留 ${countOccurrences(msFile, 'mcp-rail')} 处（嵌套左栏未移除）`);
});
check('T1-b 单栏容器 .mcp-single：模板恰 1 处 + CSS 规则在场', () => {
  assert.strictEqual(template.split('class="mcp-single"').length - 1, 1, '模板 class="mcp-single" 非 1 处');
  assert.ok(style.includes('.mcp-single {'), 'CSS 缺 .mcp-single 规则');
});
check('T1-c 工具栏 .z-toolbar：作用域下拉 .z-scope-dd 在前、搜索框 .z-search 在后', () => {
  assert.ok(zToolbarAt > -1, '模板缺 class="z-toolbar"');
  assert.ok(zToolbarSlice.includes('class="z-scope-dd"'), '工具栏缺作用域下拉 .z-scope-dd');
  const ddAt = zToolbarSlice.indexOf('class="z-scope-dd"');
  const searchAt = zToolbarSlice.indexOf('class="z-search"');
  assert.ok(searchAt > -1, '工具栏缺搜索框 .z-search');
  assert.ok(ddAt < searchAt, '工具栏序漂移：作用域下拉应在搜索框之前（原型同序）');
});
check('T1-d 作用域下拉恰 3 处 @click="switchScope("（managed/user/项目目录 v-for）', () => {
  const ddAt = template.indexOf('class="z-scope-dd"');
  assert.ok(ddAt > -1, '缺 .z-scope-dd');
  const menuEnd = template.indexOf('class="z-search"', ddAt);
  const ddSlice = template.slice(ddAt, menuEnd > ddAt ? menuAt(template, menuEnd) : template.length);
  assert.strictEqual(ddSlice.split('@click="switchScope(').length - 1, 3, '作用域下拉 switchScope 接线非 3 处（managed/user/project）');
  assert.ok(ddSlice.includes(`switchScope({ kind: 'managed' })`), '缺 managed 项接线');
  assert.ok(ddSlice.includes(`switchScope({ kind: 'user' })`), '缺 user 项接线');
  assert.ok(ddSlice.includes(`switchScope({ kind: 'project', path: dir.path })`), '缺项目目录项接线（v-for dir）');
  assert.ok(ddSlice.includes('v-for="dir in projectDirs"'), '项目目录项缺 projectDirs 循环');
});
check('T1-e 搜索框绑定 search v-model + aria-label（键盘可达）', () => {
  const searchAt = template.indexOf('class="z-search"');
  assert.ok(searchAt > -1, '缺 .z-search');
  const tagStart = template.lastIndexOf('<input', searchAt);
  const tag = template.slice(tagStart, template.indexOf('>', searchAt) + 1);
  assert.ok(tag.includes('v-model="search"'), '搜索框未绑定 v-model="search"（过滤链旁路）');
  assert.ok(tag.includes('aria-label='), '搜索框缺 aria-label');
  assert.ok(tag.includes('type="search"'), '搜索框缺 type="search"');
});
check('T1-f 分组头 .z-group-head 三态筛选 .z-seg：全部/已启用/已禁用 三钮接 filter', () => {
  const segAt = template.indexOf('class="z-seg"');
  assert.ok(segAt > -1, '模板缺 .z-seg 三态筛选');
  const segEnd = template.indexOf('</div>', segAt);
  const seg = template.slice(segAt, segEnd > segAt ? segEnd : template.length);
  assert.ok(seg.includes(`filter = 'all'`) && seg.includes('全部'), '缺「全部」钮');
  assert.ok(seg.includes(`filter = 'on'`) && seg.includes('已启用'), '缺「已启用」钮');
  assert.ok(seg.includes(`filter = 'off'`) && seg.includes('已禁用'), '缺「已禁用」钮');
});
check('T1-g 分组头右侧：三态筛选之后为单域扫描钮（data-testid="mcp-scan-button"）', () => {
  const gheadAt = template.indexOf('class="z-group-head"');
  assert.ok(gheadAt > -1, '模板缺 .z-group-head');
  const segAt = template.indexOf('class="z-seg"', gheadAt);
  const scanAt = template.indexOf('data-testid="mcp-scan-button"', gheadAt);
  const grpAt = template.indexOf('class="grp"', gheadAt);
  assert.ok(segAt > gheadAt, '三态筛选不在分组头内');
  assert.ok(scanAt > segAt, '扫描钮应在三态筛选之后（分组头右区）');
  assert.ok(grpAt > scanAt, '列表分组应在分组头之后（结构序漂移）');
});
check('T1-h 顶栏 .mcp-head：标题「MCP 服务器」+ 简述 + strictMcpConfig ⓘ 气泡；右 .mcp-title-row__acts 依次 批量测试/导入 JSON/导出 JSON/＋ 添加 MCP', () => {
  const headAt = template.indexOf('class="mcp-head"');
  assert.ok(headAt > -1, '模板缺 .mcp-head 顶栏');
  const headEnd = template.indexOf('class="z-toolbar"');
  const head = template.slice(headAt, headEnd > headAt ? headEnd : template.length);
  assert.ok(head.includes('MCP 服务器'), '顶栏缺标题「MCP 服务器」');
  assert.ok(/mcp-head__sub/.test(head), '顶栏缺简述（mcp-head__sub）');
  assert.ok(/tip tip--head/.test(head) && head.includes('role="tooltip"') && head.includes('mcp-info-btn'), '顶栏缺可聚焦 ⓘ 气泡（tip--head + mcp-info-btn + role=tooltip）');
  assert.ok(head.includes('严格模式接管'), '气泡缺 strictMcpConfig 严格模式接管说明');
  const actsAt = head.indexOf('<span class="mcp-title-row__acts">');
  assert.ok(actsAt > -1, '顶栏缺 .mcp-title-row__acts 按钮组');
  const actsEnd = head.indexOf('</span>', actsAt);
  const acts = head.slice(actsAt, actsEnd > actsAt ? actsEnd : head.length);
  const batchAt = acts.indexOf('批量测试');
  const impAt = acts.indexOf('导入 JSON');
  const expAt = acts.indexOf('导出 JSON');
  const addAt = acts.indexOf('＋ 添加 MCP');
  assert.ok(batchAt > -1 && impAt > -1 && expAt > -1 && addAt > -1, `按钮组缺项 batch=${batchAt} imp=${impAt} exp=${expAt} add=${addAt}`);
  assert.ok(batchAt < impAt && impAt < expAt && expAt < addAt, `按钮序漂移 batch=${batchAt} imp=${impAt} exp=${expAt} add=${addAt}（期望 批量测试→导入→导出→添加）`);
});

console.log('── T2 传输协议分组 STDIO / HTTP·SSE ──');
check('T2-a cardGroups 双组标签：本地进程 STDIO / 远程服务 HTTP / SSE（空组不渲染）', () => {
  const blk = blockFrom(script, 'const cardGroups = computed');
  assert.ok(blk !== '', 'cardGroups computed 缺失');
  assert.ok(blk.includes('本地进程 STDIO'), '缺 STDIO 组标签');
  assert.ok(blk.includes('远程服务 HTTP / SSE'), '缺 HTTP·SSE 组标签');
  assert.ok(blk.includes("c.transport === 'stdio'") && blk.includes("c.transport !== 'stdio'"), '分组判定非传输协议维度');
  assert.ok(blk.includes('.length > 0'), '空组未按长度门控（空组应不渲染）');
});
check('T2-b 列表按组渲染：<section class="grp"> v-for cardGroups + 组头标签计数', () => {
  assert.ok(template.includes('<section v-for="grp in cardGroups"'), '列表缺 cardGroups 分组循环');
  const grpHeadAt = template.indexOf('class="grp__head"');
  assert.ok(grpHeadAt > -1, '缺组头 grp__head');
  const headLine = template.slice(grpHeadAt, template.indexOf('</div>', grpHeadAt));
  assert.ok(headLine.includes('grp.label') && headLine.includes('grp.cards.length'), '组头缺标签+计数插值');
});

console.log('── T3 页内编辑器 表单⇄JSON 双模式 ──');
check('T3-a 双模式状态与切换函数：editMode ref + switchEditMode 双向（切 JSON 序列化/切表单解析回填）', () => {
  assert.ok(script.includes("const editMode = ref<'form' | 'json'>('form')"), '缺 editMode ref');
  const sw = jsFnBody(script, 'switchEditMode');
  assert.ok(sw !== '', '缺 switchEditMode');
  assert.ok(sw.includes("mode === 'json'") && sw.includes('buildSingleServerExportJson(formDraftToExportInput())'), '切 JSON 缺表单序列化');
  assert.ok(sw.includes('parseJsonDraft()') && sw.includes("editMode.value = 'form'"), '切表单缺解析回填');
});
check('T3-b 模板分段胶囊两钮绑定 switchEditMode（form/json 双向可达）', () => {
  assert.ok(template.includes(`@click="switchEditMode('form')"`), '缺「表单」钮绑定');
  assert.ok(template.includes(`@click="switchEditMode('json')"`), '缺「JSON」钮绑定');
});
check('T3-c JSON 模式保存生效：saveForm 先 parseJsonDraft 回填再走既有落盘链', () => {
  const sf = jsFnBody(script, 'saveForm');
  assert.ok(sf.includes("editMode.value === 'json'"), 'saveForm 缺 JSON 模式分支');
  const jAt = sf.indexOf("editMode.value === 'json'");
  const pAt = sf.indexOf('parseJsonDraft()');
  assert.ok(pAt > jAt, 'JSON 分支未先解析回填');
});

console.log('── T4 编辑态 Esc 返回列表 ──');
check('T4-a 组件根 @keydown.escape 接 onEditorEsc；handler 仅编辑态回列表（list 态 Esc 无副作用）', () => {
  assert.ok(template.includes('@keydown.escape="onEditorEsc"'), '组件根缺 @keydown.escape 绑定');
  const fn = jsFnBody(script, 'onEditorEsc');
  assert.ok(fn.includes(`if (editorView.value === 'edit') editorView.value = 'list';`), 'onEditorEsc 缺编辑态守卫回列表');
});
check('T4-b 编辑器容器 tabindex="-1" + 进入落焦 focusEditor（Esc 冒泡可达根）', () => {
  assert.ok(template.includes('ref="editorRef"'), '编辑器缺 editorRef');
  const edTagAt = template.indexOf('class="mcp-editor"');
  const tagStart = template.lastIndexOf('<div', edTagAt);
  const tag = template.slice(tagStart, template.indexOf('>', edTagAt) + 1);
  assert.ok(tag.includes('tabindex="-1"'), '编辑器容器缺 tabindex="-1"');
  const fn = jsFnBody(script, 'focusEditor');
  assert.ok(fn.includes('editorRef.value?.focus()'), '缺 focusEditor 落焦');
});

console.log('── T5 托管域启停开关/删除/strictMcpConfig 气泡 ──');
check('T5-a 启停开关：mcp-switch :checked=isEnabled + @change handleToggle（乐观更新+回滚链在 script）', () => {
  assert.ok(template.includes('class="mcp-switch"'), '模板缺 mcp-switch 开关');
  const swAt = template.indexOf('class="mcp-switch"');
  const tag = template.slice(template.lastIndexOf('<input', swAt), template.indexOf('>', swAt) + 1);
  assert.ok(tag.includes(':checked="isEnabled(card)"'), '开关未绑 isEnabled');
  assert.ok(tag.includes('@change="handleToggle(card, $event)"'), '开关未接 handleToggle');
  const fn = jsFnBody(script, 'handleToggle');
  assert.ok(fn.includes('setMcpOverride'), 'handleToggle 缺 setMcpOverride 落盘');
});
check('T5-b 删除动作（三作用域共用区）+ managed 分支 persistManaged 链与 override 拨回', () => {
  assert.ok(template.includes('@click.stop="handleDelete(card)"'), '模板缺行删除动作');
  const fn = jsFnBody(script, 'handleDelete');
  assert.ok(fn.includes('requestConfirm'), '删除缺确认框');
  assert.ok(fn.includes('persistManaged'), 'managed 分支缺 persistManaged 链');
  assert.ok(fn.includes('setMcpOverride'), '删除后缺 override 拨回启用');
});
check('T5-c strictMcpConfig 说明气泡：严格模式接管条件与副作用文案 + 可聚焦 ⓘ', () => {
  assert.ok(template.includes('以严格模式接管会话 MCP 集合'), '缺严格模式接管说明句');
  assert.ok(template.includes('两侧全空时按 Claude Code 原生行为加载全部 MCP 来源'), '缺全空回退说明句');
  const tipAt = template.indexOf('class="tip tip--head"');
  assert.ok(tipAt > -1, '缺 tip--head 气泡');
  const btnAt = template.indexOf('<button', tipAt);
  const tag = template.slice(btnAt, template.indexOf('>', btnAt) + 1);
  assert.ok(tag.includes('type="button"'), 'ⓘ 非可聚焦 button');
  assert.ok(tag.includes('aria-label='), 'ⓘ 缺 aria-label');
});

console.log('── T6 掩码哨兵（env/headers 不暴露明文）──');
check('T6-a 编辑回显哨兵：openEdit 双分支值=MCP_VALUE_MASK + sentinelfor 键映射', () => {
  const fn = jsFnBody(script, 'openEdit');
  assert.ok(fn.includes('MCP_VALUE_MASK'), 'openEdit 缺哨兵回显');
  assert.ok(fn.split('sentinelfor: k').length - 1 >= 2, 'openEdit 缺 sentinelfor 键映射（env/headers 两路）');
});
check('T6-b 提交照传主进程还原：kvRowsToRecord 哨兵值直传 + renameFrom hint；未改直接保存原明文不变', () => {
  const fn = jsFnBody(script, 'kvRowsToRecord');
  assert.ok(fn.includes('row.value === MCP_VALUE_MASK'), '缺哨兵行判定');
  assert.ok(fn.includes('out[key] = row.value;'), '哨兵值未照传（主进程无从还原）');
  assert.ok(fn.includes('renameFrom'), '缺键改名 hint');
});
check('T6-c 新增态哨兵残留拦截（明文哨兵不得入库）+ JSON 往返哨兵保持', () => {
  assert.ok(script.includes('SENTINEL_BLOCK_MSG'), '缺哨兵拦截提示常量');
  const sf = jsFnBody(script, 'saveForm');
  assert.ok(sf.includes('!isEditMode.value') && sf.includes('r.value === MCP_VALUE_MASK'), 'saveForm 缺新增态哨兵行拦截');
  assert.ok(script.includes('kvRowsFromParsed'), '缺解析回填（JSON 往返哨兵保持）');
});

console.log('── T7 禁用态禁测 ──');
check('T7-a 单条测试按钮：:disabled="isProbing(card) || !isEnabled(card)" + 三态 title', () => {
  const anchor = ':disabled="isProbing(card) || !isEnabled(card)"';
  const at = template.indexOf(anchor);
  assert.ok(at > -1, '单条测试按钮缺禁用门控');
  const tag = template.slice(template.lastIndexOf('<button', at), template.indexOf('>', at) + 1);
  assert.ok(tag.includes("'已禁用 · 启用后可测试连接'") && tag.includes("'探测中…'"), '测试按钮 title 三态分支漂移');
  assert.ok(tag.includes('@click.stop="handleProbe(card)"'), '测试按钮未接 handleProbe');
});
check('T7-b handleProbe 早退守卫：探测中重复点击不重复发起', () => {
  const fn = jsFnBody(script, 'handleProbe');
  assert.ok(fn.includes('if (isProbing(card)) return;'), 'handleProbe 缺在飞早退');
});

console.log('── T8 四态状态点 ──');
check('T8-a 状态点四色修饰类齐备：row__st--ok/--fail/--busy/--off', () => {
  for (const cls of ['row__st--ok', 'row__st--fail', 'row__st--busy', 'row__st--off']) {
    assert.ok(msFile.includes(cls), `缺状态点修饰类 ${cls}`);
  }
});
check('T8-b 四态映射：connStateOf none/ok/fail/busy（busy 含批量在飞前缀圈定）+ 禁用中性态', () => {
  const fn = jsFnBody(script, 'connStateOf');
  assert.ok(fn.includes("return 'none'") || fn.includes("= 'none'"), '缺未测 none 态');
  assert.ok(fn.includes("=== 'ok' ? 'ok' : 'fail'"), '缺 ok/fail 报告映射');
  assert.ok(fn.includes('probingAll') || fn.includes('isProbing'), '缺测试中 busy 判定');
  const mode = jsFnBody(script, 'connModeOf');
  assert.ok(mode.includes("if (!isEnabled(card)) return 'disabled';"), '禁用态未收敛 connModeOf');
});
check('T8-c 测试中 spinner 停转降级：row__spin + prefers-reduced-motion animation:none', () => {
  assert.ok(msFile.includes('row__spin'), '缺 row__spin');
  assert.ok(/prefers-reduced-motion[\s\S]{0,200}\.row__spin\s*\{[^}]*animation:\s*none/.test(msFile), 'row__spin 缺 reduced-motion 停转');
});

console.log('── T9 同域重选不清空搜索/筛选 ──');
check('T9-a switchScope changed 守卫：kind 维 + 项目路径归一等价维（同域重选短路）', () => {
  assert.ok(switchScopeBody.includes('const changed ='), '缺 changed 判定');
  assert.ok(switchScopeBody.includes('prev.kind !== scope.kind'), 'changed 缺 kind 维');
  assert.ok(/normalizeDirKey\(prev\.path\) !== normalizeDirKey\(scope\.path\)/.test(switchScopeBody), '项目路径比较未走归一键（同目录重选会被误判切换）');
  const changedBlk = blockFrom(switchScopeBody, 'if (changed)');
  assert.ok(changedBlk !== '', '重置未受 if (changed) 包裹（同域重选会误清空）');
  assert.ok(changedBlk.includes("search.value = ''") && changedBlk.includes("filter.value = 'all'"), '两条重置赋值未都落在 changed 块内');
});

console.log('── T10 导入 JSON 三形态 + 跳过项可见反馈 ──');
check('T10-a 三形态解析收口主进程：analyzeImportText 走 parseMcpJson + 形态标签', () => {
  const fn = jsFnBody(script, 'analyzeImportText');
  assert.ok(fn.includes('parseMcpJson'), '导入解析未收口主进程桥');
  assert.ok(script.includes('detectImportShapeLabel'), '缺形态标签函数');
  const shape = jsFnBody(script, 'detectImportShapeLabel');
  assert.ok(shape.includes('{"mcpServers":{…}}') && shape.includes('{"servers":{…}}') && shape.includes('裸 {名称:配置}'), '三形态标签不全');
});
check('T10-b 跳过项可见：skip 徽章 skipReason + 解析级 skippedRows 行 + 全跳过首要原因', () => {
  assert.ok(template.includes('class="mcp-off-badge">{{ e.skipReason }}'), '缺条目级跳过徽章');
  assert.ok(template.includes('v-for="s in importPreview.skippedRows"'), '缺解析级跳过行');
  assert.ok(template.includes('首要原因：{{ firstSkipReason }}'), '缺全跳过首要原因行');
});

console.log('── T11 导出明文不出主进程 + 网页端降级 ──');
check('T11-a 整域/单条导出走 MCP_EXPORT_SCOPED 通道（渲染层零明文组装）', () => {
  assert.ok(exportScopeBody.includes('claude.exportMcpScoped(payload)'), 'exportScopeJson 缺通道调用');
  assert.ok(exportSingleBody.includes('claude.exportMcpScoped(payload)'), 'exportSingleServer 缺通道调用');
  assert.ok(!script.includes('clipboard.writeText'), '渲染层出现 clipboard.writeText（明文出渲染层）');
});
check('T11-b 网页端一次性票据降级：downloadUrl 分支 a[download]+click，桌面分支复制 toast', () => {
  for (const [n, body] of [['exportScopeJson', exportScopeBody], ['exportSingleServer', exportSingleBody]] as const) {
    const dlAt = body.indexOf('r.downloadUrl');
    assert.ok(dlAt > -1, `${n} 缺 downloadUrl 分支`);
    const seg = body.slice(dlAt);
    assert.ok(seg.includes("document.createElement('a')") && seg.includes('a.click()'), `${n} 票据分支缺 a[download] 下载`);
    assert.ok(seg.includes('已复制') || body.includes('已复制'), `${n} 桌面分支缺复制反馈`);
  }
  assert.ok(script.includes('copyTextToClipboard'), '缺 copyTextToClipboard 统一回退（非安全上下文降级）');
});
check('T11-c 渲染层零 navigator.clipboard 直调（tdd-web-secure-context 红线同源钉）', () => {
  assert.strictEqual(countOccurrences(msFile, 'navigator.clipboard'), 0, 'McpSettings.vue 出现 navigator.clipboard');
});

console.log('── T12 跨作用域切换清理 ──');
check('T12-a 切换即清：search/filter 重置受 changed 门（跨域清、同域保）+ 无条件回列表视图', () => {
  assert.ok(switchScopeBody.includes(`editorView.value = 'list'`), '切作用域未回列表视图');
  const changedBlk = blockFrom(switchScopeBody, 'if (changed)');
  assert.ok(changedBlk.includes("search.value = ''") && changedBlk.includes("filter.value = 'all'"), '跨域未清搜索/筛选');
});
check('T12-b 导入子视图不跨域残留：switchScope 关闭导入弹窗（导入目标跟随栏位，防写错域）', () => {
  assert.ok(switchScopeBody.includes('closeImportDialog()'), 'switchScope 未关闭导入弹窗（旧域导入文本残留跨域误导）');
});

console.log('── T13 托管域零磁盘扫描 ──');
check('T13-a 扫描入口排除托管域：v-if="activeScope.kind !== ' + "'managed'" + '" + manualScan 早退双保险', () => {
  const btnAt = template.indexOf('data-testid="mcp-scan-button"');
  assert.ok(btnAt > -1, '缺扫描钮');
  const tag = template.slice(template.lastIndexOf('<button', btnAt), template.indexOf('>', btnAt) + 1);
  assert.ok(tag.includes(`v-if="activeScope.kind !== 'managed'"`), '扫描钮缺 managed 排除守卫');
  assert.ok(manualScanBody.includes(`if (scope.kind === 'managed') return;`), 'manualScan 缺托管域早退（防御直调）');
});
check('T13-b 托管域说明补句：link 配置实时生效，无需扫描', () => {
  const blk = blockFrom(script, 'const scopeNoteHead = computed');
  const managedAt = blk.indexOf(`activeScope.value.kind === 'managed'`);
  assert.ok(managedAt > -1, 'scopeNoteHead 缺 managed 分支');
  const seg = blk.slice(managedAt, blk.indexOf('}', managedAt));
  assert.ok(seg.includes('link 配置实时生效，无需扫描。'), 'managed 分支缺免扫说明补句');
});

console.log('── T14 用户级/项目级仅扫描当前选中作用域 ──');
check('T14-a manualScan dir 恒取 activeScope 捕获态（scope.path 唯一实参形态）', () => {
  assert.ok(manualScanBody.includes(`dir: scope.kind === 'project' ? scope.path : undefined`), 'dir 实参非当前作用域白名单接线');
  assert.strictEqual(manualScanBody.split('scope.path').length - 1, 1, 'manualScan 内 scope.path 应恰 1 处（dir 实参）');
  assert.strictEqual(script.split('refresh({ bypassCache').length - 1, 1, '带参 bypass refresh 应恰 manualScan 1 处');
});
check('T14-b 作用域清单来自快照白名单：projectDirs computed = snapshot 投影 + 探活批量按当前栏分流', () => {
  assert.ok(script.includes('const projectDirs = computed<McpProjectDirView[]>(() => snapshot.value?.projectDirs ?? []);'), 'projectDirs 非快照目录集投影');
  assert.ok(probeAllBody.includes("{ target: 'all' }"), 'managed 批量分流漂移');
  assert.ok(probeAllBody.includes("{ target: 'scoped', scope: 'user' }"), 'user 批量分流漂移');
  assert.ok(probeAllBody.includes("{ target: 'scoped', scope: 'project'") && probeAllBody.includes('dir: scope.path'), 'project 批量分流缺当前目录 dir');
});

console.log('── T15 批量测试入口（仅探测当前作用域已启用条目） ──');
check('T15-a 「批量测试」钮在 .mcp-title-row__acts：manualProbeAll 接线 + probingAll/空作用域禁用（全部已禁用仍可点）', () => {
  const actsAt = template.indexOf('<span class="mcp-title-row__acts">');
  assert.ok(actsAt > -1, '缺 .mcp-title-row__acts 按钮组');
  const acts = template.slice(actsAt, template.indexOf('</span>', actsAt)).replace(/<!--[\s\S]*?-->/g, '');
  const bAt = acts.indexOf('批量测试');
  assert.ok(bAt > -1, '按钮组缺「批量测试」');
  const tag = acts.slice(Math.max(0, acts.lastIndexOf('<button', bAt)), bAt + '批量测试'.length);
  assert.ok(tag.includes('@click="manualProbeAll"'), '批量测试钮未接 manualProbeAll');
  assert.ok(tag.includes(':disabled="probingAll || scopeCards.length === 0"'), 'disabled 应恰为 probingAll || scopeCards.length === 0（禁用条目不设门——全部已禁用仍可点出 0/N）');
});
check('T15-b manualProbeAll 复用既有批量链路：防重入早退 + probeAllInView（零旁路实现）', () => {
  assert.ok(manualBody !== '', '缺 manualProbeAll');
  assert.ok(manualBody.includes('if (probingAll.value) return;'), '缺防重入早退');
  assert.ok(/void\s+probeAllInView\(\)/.test(manualBody), '未复用 probeAllInView（旁路既有分流/代际守卫）');
  const stripped = manualBody.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
  assert.ok(!stripped.includes('probeMcpServers'), 'manualProbeAll 直调 probeMcpServers（旁路批量链路）');
});
check('T15-c 禁用条目不参与批量：主进程批量滤除由既有分流承担 + UI 行状态点按报告联动（busy/ok/fail）', () => {
  assert.ok(probeAllBody.includes('probingAll.value = true'), '批量在飞态缺失');
  assert.ok(probeAllBody.includes('probingBatchPrefix'), '批量在飞前缀圈定缺失（行状态点联动断裂）');
  assert.ok(script.includes('function probeBatchToastText') && script.includes('PROBE_BATCH_DONE_PREFIX'), '批量完成计数文案链缺失');
  const toastFn = jsFnBody(script, 'probeBatchToastText');
  assert.ok(/filter\(\(c\) => isEnabled\(c\)\)/.test(toastFn), '完成计数未按 isEnabled 过滤（禁用条目混入分母）');
});
check('T15-d 手动完成 toast 走 armed 守卫的 watch 边沿消费（自动路径零 toast）', () => {
  const wb = blockFrom(script, 'watch(probingAll');
  assert.ok(wb !== '', '缺 watch(probingAll) 边沿消费块');
  assert.ok(wb.includes('pushToast(probeBatchToastText())'), 'watch 消费块未弹计数 toast');
  assert.ok(wb.includes('manualProbeArmed'), 'watch 消费块缺 armed 守卫');
});

console.log('── NAV 桥接同步（P4 桥：侧栏 MCP 徽标单源） ──');
check('NAV-a McpSettings 导入 settingsNavMeta 并以 watchEffect 回写 mcpCount（口径：managed + user + 项目目录合计；快照 null 早退不覆写）', () => {
  assert.ok(/import\s*\{[^}]*settingsNavMeta[^}]*\}\s*from\s*'\.\.\/\.\.\/composables\/use-settings-nav-bridge'/.test(script), '缺桥接 settingsNavMeta 导入');
  const blk = blockFrom(script, 'watchEffect(() =>');
  assert.ok(blk !== '', '缺 watchEffect 同步块');
  assert.ok(blk.includes('settingsNavMeta.mcpCount'), 'watchEffect 未回写 mcpCount');
  assert.ok(blk.includes('managedServers.value.length'), 'mcpCount 口径缺托管域 managedServers（与 ConfigPage 写侧口径漂移，P2-2）');
  assert.ok(blk.includes('userServers.length') && blk.includes('projectDirs'), 'mcpCount 口径非 managed+user+项目目录合计（与 ConfigPage 写侧口径漂移）');
  const nullAt = blk.indexOf('snap === null');
  assert.ok(nullAt > -1, '缺 snap === null 早退守卫（快照未就绪时会以 null 覆盖 ConfigPage 首拍已算出的计数，P2-2）');
  assert.ok(/if\s*\(snap === null\)\s*return\b/.test(blk), 'snap === null 守卫非早退 return 形态');
  const writeAt = blk.indexOf('settingsNavMeta.mcpCount');
  assert.ok(nullAt < writeAt, '早退守卫应先于回写（null 路径不得触达 mcpCount 赋值）');
});

console.log(`\n===== tdd-ui-v2-p7-mcp-zcode-verify: ${pass} pass / ${fail} fail =====`);
if (fail > 0) process.exit(1);

/** 工具：给定某锚起点，返回模板中该位置之后第一个完备 div 闭标签之后的位置（简单层级防误切）。 */
function menuAt(src: string, from: number): number {
  const close = src.indexOf('</div>', from);
  return close === -1 ? src.length : close + '</div>'.length;
}

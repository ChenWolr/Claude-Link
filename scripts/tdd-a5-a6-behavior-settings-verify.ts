// tdd-a5-a6-behavior-settings-verify.ts
// 七项修复回路（2026-12-05）点 A5+A6 行为设置契约脚本（用例正本 =
//   docs/plans/2026-12-05-seven-items-fix-and-bg-subagent/02-test-cases.md A5/A6 节；
//   行为规范 = 同目录 00-behavior-spec.md §A5/§A6；实现 = 01-impl-design.md §2 点 A5/A6）。
//
// 分工声明（A5-03/04/05/07 几何像素断言）：本脚本只钉几何断言的**结构对偶前提**
//   （.z-select,.z-input-num 与 .webacc-advanced .z-input-num 均含 justify-self: end;
//   max-width: 100% 与定宽）——真实像素级右缘齐平（≤1px）/窄视口零溢出/同页行零回归/
//   快速切换后右对齐稳定，由收尾点 A8-INTEGRATE 的隔离 CDP 套件（独立 --user-data-dir，
//   用后删除）承担，本脚本不重复也不替代。
//
// 覆盖（脚本映射 02-test-cases.md §3.1）：
//   A5-01 思考强度 6 项去括号 + 底层 value 零改动（low/medium/high/xhigh/max/ultracode）。
//   A5-02 权限 4 项去括号 + 底层 value 零改动（default/plan/acceptEdits/bypassPermissions）。
//   A5-06 切换落盘规范英文枚举 + 持久化链与聊天底栏快捷键零改动（handler 形态钉）。
//         （真窗落盘/重载回显半边 = A8-INTEGRATE 隔离 CDP，本脚本钉静态契约。）
//   A5-07 快速切换回显与右对齐的结构面：:value 单源绑定、切换 handler 直写形态、
//         切出切回零 store 重置（watch 分支零 config 写点）——真窗半边（切出切回/刷新
//         重进后回显与右缘齐平 ≤1px）= cdp-seven-items-ui-e2e.mjs A5-07（桌面+web）。
//   A5-07 初始化窗口内编辑不丢失（round-003 F2，R2-P2-02）：performInit 装载基线取在
//         loadConfig 之后（此后快照漂移只可能是初始化窗口内的编辑）+ 收口补存——
//         initialized 置位前 watch(configSnapshot) 与 700ms 防抖回调双 !initialized 早退
//         错过窗口内编辑，收口时按 loadedSnapshot 对账补存。真窗半边 = cdp 套件 A5-07(web)。
//   A6-01 目标翻译静态说明整段文案从模板与全文件消失（含负钉 <p class="tr-eng-note"> 归零）。
//   A6-02 无空占位 <p> 残留 + .z-card.tr-eng-section 三条间距补齐样式在场。
//   A6-03 翻译标题 / 5 免费引擎 / 开关 / 优先标 / 上下移排序完整保留。
//   A6-04 探针双钮 + 探针结果区 + L1284 探针说明 span 与 .tr-eng-note 样式完整保留。
//
// 突变自检映射（M 必红对应）：M-A5-1 漏删括号→A5-01/A5-02；M-A5-2 改 value→A5-01/A5-02；
//   M-A5-3 删 justify-self/max-width→A5-GEO-DUAL；M-A6-1 文案残留→A6-01；
//   M-A6-2 空壳 <p>→A6-02；M-A6-3 误删探针行/结果区→A6-03/A6-04。
//
// 既有契约钉同步：tdd-config-core-g1-g5-verify.ts G3-04e（02-test-cases 01-impl-design §3.1 #8）。
// 登记：selftest-static-list.txt / tsconfig.tdd.json 由收尾点 A8-INTEGRATE 统一登记（本点不动）。
// 全部为纯 node 读文件 + 字面/正则断言，不 import Electron、不启动窗口、不触碰用户数据目录。
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// IR1-P3-06（Round 1 P3）：可编辑字段清单断言改为运行态 import——源码文本 includes 对注释掉的
// 字段行照样命中，必须直接读数组成员才能防注释欺骗。
import { CONFIG_PERSISTED_FIELDS } from '../src/shared/config-editable-fields';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string): string => readFileSync(join(repoRoot, rel), 'utf8').replace(/\r\n/g, '\n');

const cp = read('src/renderer/pages/ConfigPage.vue');
const tplStart = cp.indexOf('<template>');
const template = cp.slice(tplStart, cp.lastIndexOf('</template>'));
const style = cp.slice(cp.indexOf('<style'));
const scriptSection = cp.slice(cp.indexOf('<script setup'), cp.indexOf('</script>'));

// 行为 Tab 切片（与 tdd-config-core-g1-g5-verify.ts 同锚形态）。
const behaviorStart = template.indexOf("v-show=\"activeTab === 'behavior'\"");
const appearanceStart = template.indexOf("v-show=\"activeTab === 'appearance'\"");
assert.ok(behaviorStart !== -1 && appearanceStart > behaviorStart, '行为/外观切片边界失效（结构漂移）');
const behaviorSlice = template.slice(behaviorStart, appearanceStart);

// 翻译引擎卡片切片（z-card tr-eng-section 起到切片尾）：A6 断言面。
const trSectionStart = template.indexOf('<div class="z-card tr-eng-section">');
assert.ok(trSectionStart !== -1, '翻译引擎卡片（z-card tr-eng-section）缺失');
const trSection = template.slice(trSectionStart, appearanceStart);

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try {
    fn();
    pass++;
    console.log(`  ✅ ${name}`);
  } catch (e) {
    fail++;
    console.log(`  ❌ ${name} — ${(e as Error).message}`);
  }
}
function extractSelectBlock(anchor: string): string {
  const at = template.indexOf(anchor);
  assert.ok(at !== -1, `select 锚缺失：${anchor}`);
  const end = template.indexOf('</select>', at);
  assert.ok(end !== -1, 'select 闭合缺失');
  return template.slice(at, end + '</select>'.length);
}
/** 解析 select 块内全部 <option value="x">文本</option>（文本零嵌套标签形态）。 */
function parseOptions(block: string): Array<{ value: string; text: string }> {
  return [...block.matchAll(/<option value="([^"]*)">([^<]*)<\/option>/g)].map((m) => ({
    value: m[1],
    text: m[2],
  }));
}
const NO_BRACKETS = ['(', ')', '（', '）'];

// round-004 G1（R3-P2-02）：行注释与块注释剥离——「存在性」断言一律先剥注释再匹配，保证
// 把收口分支代码注释掉时 check 必红（round-003 F2 突变自证失效教训：includes 对注释内容照样命中）。
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      const end = src.indexOf('\n', i);
      i = end === -1 ? n : end;
    } else if (ch === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      out += ch;
      i++;
      while (i < n && src[i] !== ch) {
        if (src[i] === '\\' && i + 1 < n) { out += src[i] + src[i + 1]; i += 2; continue; }
        out += src[i];
        i++;
      }
      if (i < n) { out += src[i]; i++; }
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

console.log('── A5 设置→行为 两下拉去括号（value 零改动）+ 右对齐样式契约 ──');
check('A5-01 思考强度六项：文案严格低/中/高/超高/极限/工作流（全无括号）且 value 严格不变', () => {
  const block = extractSelectBlock('<select class="z-select" :value="store.config.defaultThinkingLevel"');
  const opts = parseOptions(block);
  assert.strictEqual(opts.length, 6, `思考强度 option 数 ${opts.length} ≠ 6`);
  assert.deepEqual(
    opts.map((o) => o.value),
    ['low', 'medium', 'high', 'xhigh', 'max', 'ultracode'],
    '思考强度 value 枚举漂移（严禁改真实 option value）',
  );
  assert.deepEqual(opts.map((o) => o.text), ['低', '中', '高', '超高', '极限', '工作流'], '思考强度文案漂移');
  for (const o of opts) {
    for (const ch of NO_BRACKETS) {
      assert.ok(!o.text.includes(ch), `思考强度选项「${o.text}」残留括号「${ch}」`);
    }
  }
  // 行为切片 option 总量不变（6+4，与 G3-04e 同源计数）。
  const count = behaviorSlice.split('<option').length - 1;
  assert.strictEqual(count, 10, `行为切片 <option 计数 ${count} ≠ 10`);
});
check('A5-02 权限四项：文案严格默认/规划/代理/自动模式（全无括号）且 value 严格不变', () => {
  const block = extractSelectBlock('<select class="z-select" :value="store.config.permissionMode"');
  const opts = parseOptions(block);
  assert.strictEqual(opts.length, 4, `权限 option 数 ${opts.length} ≠ 4`);
  assert.deepEqual(
    opts.map((o) => o.value),
    ['default', 'plan', 'acceptEdits', 'bypassPermissions'],
    '权限 value 枚举漂移（严禁改真实 option value）',
  );
  assert.deepEqual(opts.map((o) => o.text), ['默认模式', '规划模式', '代理模式', '自动模式'], '权限文案漂移');
  for (const o of opts) {
    for (const ch of NO_BRACKETS) {
      assert.ok(!o.text.includes(ch), `权限选项「${o.text}」残留括号「${ch}」`);
    }
  }
});
check('A5-06 持久化链与快捷键零改动：handler 纯 value 直写形态钉 + PERSISTED_FIELDS 双字段 + 档位接线', () => {
  // handler 逐字形态（A5 不改持久化语义——展示文案与配置值解耦的根基）。
  assert.ok(
    scriptSection.includes(
      'function handleThinkingLevelChange(e: Event) {\n  const level = (e.target as HTMLSelectElement).value;\n  store.config.defaultThinkingLevel = level as typeof store.config.defaultThinkingLevel;\n}',
    ),
    'handleThinkingLevelChange 纯直写形态漂移',
  );
  assert.ok(
    scriptSection.includes(
      'function handlePermissionModeChange(e: Event) {\n  const mode = (e.target as HTMLSelectElement).value;\n  store.config.permissionMode = mode as typeof store.config.permissionMode;\n}',
    ),
    'handlePermissionModeChange 纯直写形态漂移',
  );
  // 突变钉：两 handler 函数块内不得出现 if/映射逻辑（档位→文案回流嫌疑=把展示文案当配置值）。
  for (const fnName of ['handleThinkingLevelChange', 'handlePermissionModeChange']) {
    const fnAt = scriptSection.indexOf(`function ${fnName}`);
    assert.ok(fnAt !== -1, `缺 ${fnName}`);
    const fnBody = scriptSection.slice(fnAt, scriptSection.indexOf('\n}', fnAt));
    assert.ok(!fnBody.includes('if ('), `${fnName} 内出现 if 分支（档位→文案映射回流嫌疑）`);
    assert.ok(!fnBody.includes('低（快速响应）') && !fnBody.includes('（平衡，默认）'), '展示文案泄漏进 handler');
  }
  // round-004 G1（J4 最小同步）：PERSISTED_FIELDS 改挂 shared 单源 CONFIG_PERSISTED_FIELDS，
  // 字段面在 shared 清单钉（本 check 保两字段在清单内——等强度同步）。
  assert.ok(scriptSection.includes('const PERSISTED_FIELDS = CONFIG_PERSISTED_FIELDS;'), 'PERSISTED_FIELDS 未改挂 shared 单源');
  // IR1-P3-06（Round 1 P3）：直接 import 运行态清单逐成员断言（源码文本匹配对注释掉的字段行
  // 照样命中——注释欺骗型假绿；原两字段断言保留，另加数组长度/无重复一致性钉，强度只增不减）。
  assert.ok(CONFIG_PERSISTED_FIELDS.includes('defaultThinkingLevel'), 'shared PERSISTED_FIELDS 清单缺 defaultThinkingLevel');
  assert.ok(CONFIG_PERSISTED_FIELDS.includes('permissionMode'), 'shared PERSISTED_FIELDS 清单缺 permissionMode');
  // 数组长度逐字钉（原样上移 28 字段，2026-12-08 实测）——任何字段增删（含注释掉字段行）
  // 必红；比 >= 阈值更严（阈值只挡大批量缩水，挡不住删单个真实字段）。
  assert.strictEqual(CONFIG_PERSISTED_FIELDS.length, 28, `CONFIG_PERSISTED_FIELDS 元素数 ${CONFIG_PERSISTED_FIELDS.length} ≠ 28（原数组字段增删/注释掉字段行）`);
  assert.strictEqual(new Set(CONFIG_PERSISTED_FIELDS).size, CONFIG_PERSISTED_FIELDS.length, 'CONFIG_PERSISTED_FIELDS 存在重复字段');
  // 两 select 仍走 :value + @change 既有接线（非 v-model 中文值）。
  assert.ok(behaviorSlice.includes(':value="store.config.defaultThinkingLevel" @change="handleThinkingLevelChange"'), '思考强度接线漂移');
  assert.ok(behaviorSlice.includes(':value="store.config.permissionMode" @change="handlePermissionModeChange"'), '权限接线漂移');
});
check('A5-GEO-DUAL 右对齐结构对偶（几何像素断言由 A8-INTEGRATE 隔离 CDP 承担）：两规则均定宽 + justify-self:end + max-width:100%，旧 min() 宽度形制归零', () => {
  const selAt = style.indexOf('.z-select,\n.z-input-num {');
  assert.ok(selAt !== -1, '.z-select,.z-input-num 规则缺失');
  const selBlock = style.slice(selAt, style.indexOf('}', selAt));
  assert.ok(selBlock.includes('width: 10.5rem;'), 'z-select 缺定宽 width:10.5rem');
  assert.ok(selBlock.includes('max-width: 100%;'), 'z-select 缺 max-width:100%（窄屏自动收窄前提）');
  assert.ok(selBlock.includes('justify-self: end;'), 'z-select 缺 justify-self:end（贴右前提）');
  const numAt = style.indexOf('.webacc-advanced .z-input-num {');
  assert.ok(numAt !== -1, '.webacc-advanced .z-input-num 规则缺失');
  const numBlock = style.slice(numAt, style.indexOf('}', numAt));
  assert.ok(numBlock.includes('width: 20rem;'), 'webacc-advanced 缺定宽 width:20rem');
  assert.ok(numBlock.includes('max-width: 100%;'), 'webacc-advanced 缺 max-width:100%');
  assert.ok(numBlock.includes('justify-self: end;'), 'webacc-advanced 缺 justify-self:end（同页数值行右缘齐平前提）');
  // 旧 min() 宽度形制归零（负钉防回潮）。
  assert.ok(!style.includes('width: min(10.5rem, 100%)'), '旧 width:min(10.5rem,100%) 形制残留');
  assert.ok(!style.includes('width: min(20rem, 100%)'), '旧 width:min(20rem,100%) 形制残留');
});
check('A5-07 快速切换回显与右对齐的结构面（几何像素半边由 CDP 套件 A5-07 承担）：:value 单源绑定、切换 handler 直写形态、无 tab 切换 store 重置逻辑', () => {
  // ① :value 单源——两 select 的显示值唯一来源是 store.config 两字段（模板恰 1 处绑定/字段，
  //    不得出现 v-model 或第二个赋值点）：模板段恰 1 处绑定/字段；全文件 store.config. 前缀恰 2 处
  //    （模板 :value 1 + handler 直写 1；PERSISTED_FIELDS 字面与注释不含 store.config. 前缀）。
  assert.ok(behaviorSlice.includes('<select class="z-select" :value="store.config.defaultThinkingLevel" @change="handleThinkingLevelChange">'), '思考强度 :value 单源绑定漂移');
  assert.ok(behaviorSlice.includes('<select class="z-select" :value="store.config.permissionMode" @change="handlePermissionModeChange">'), '权限 :value 单源绑定漂移');
  assert.strictEqual((template.match(/store\.config\.defaultThinkingLevel/g) ?? []).length, 1, `defaultThinkingLevel 模板引用数 ${(template.match(/store\.config\.defaultThinkingLevel/g) ?? []).length} ≠ 1（模板内出现第二绑定源/v-model）`);
  assert.strictEqual((template.match(/store\.config\.permissionMode/g) ?? []).length, 1, 'permissionMode 模板引用数 ≠ 1（模板内出现第二绑定源）');
  assert.strictEqual([...scriptSection.matchAll(/store\.config\.defaultThinkingLevel\s*=/g)].length, 1, 'defaultThinkingLevel 赋值写点 ≠ 1（handler 外出现第二写点——重挂载覆写风险）');
  assert.strictEqual([...scriptSection.matchAll(/store\.config\.permissionMode\s*=/g)].length, 1, 'permissionMode 赋值写点 ≠ 1');
  for (const sel of ['<select', '</select>']) {
    const n = template.split(sel).length - 1;
    assert.strictEqual(n, 2, `模板 <select 总数 ${n} ≠ 2（行为切片外出现同形态 select——回显源漂移风险）`);
  }
  // ② 切换处理函数直写形态（handler 唯一写点；tab 重挂载零值覆写）。
  const levelWrites = [...template.matchAll(/store\.config\.defaultThinkingLevel\s*=/g)].length;
  const modeWrites = [...template.matchAll(/store\.config\.permissionMode\s*=/g)].length;
  assert.strictEqual(levelWrites + modeWrites, 0, '模板内出现 store 直写（切 tab 重挂载覆写嫌疑——写点只允许在 handler）');
  const levelFnAt = scriptSection.indexOf('function handleThinkingLevelChange');
  const modeFnAt = scriptSection.indexOf('function handlePermissionModeChange');
  assert.ok(levelFnAt !== -1 && modeFnAt !== -1, '切换处理函数缺失');
  const levelFn = scriptSection.slice(levelFnAt, scriptSection.indexOf('\n}', levelFnAt));
  const modeFn = scriptSection.slice(modeFnAt, scriptSection.indexOf('\n}', modeFnAt));
  assert.ok(/store\.config\.defaultThinkingLevel = level as /.test(levelFn), 'handleThinkingLevelChange 非直写形态（切回后回显断链）');
  assert.ok(/store\.config\.permissionMode = mode as /.test(modeFn), 'handlePermissionModeChange 非直写形态');
  // ③ 切出/切回设置页不重置 store：activeTab 两个 watch 分支内零 config 写点（重挂载回显
  //    唯一来源 = store 既有值 + CONFIG_GET 持久层）。
  for (const at of [...scriptSection.matchAll(/watch\(activeTab,? ?\(?/g)].map((m) => m.index ?? -1)) {
    if (at === -1) continue;
    const body = scriptSection.slice(at, scriptSection.indexOf('});', at));
    assert.ok(!/store\.config\s*\.\w+\s*=/.test(body), 'activeTab watch 分支内出现 store.config 直写（切 tab 重置回显嫌疑）');
  }
  assert.ok(!scriptSection.includes("activeTab.value = '"), 'scriptSection 内出现 activeTab 直改（切换唯一入口=侧栏 router.replace，直改伴随重置风险）');
});
check('A5-07 初始化窗口内编辑不丢失（装载基线 + 收口补存的结构面；round-003 F2，R2-P2-02；round-004 G1 补强：全部存在性断言先剥注释再匹配——注释掉收口分支必红）', () => {
  // performInit 函数体切片（h1 契约卷同锚形态：起于 async function performInit()，止于 onMounted(performInit)）。
  // 补强（round-004 G1，R3-P2-02）：切片先剥行注释与块注释——「存在性」断言对被注释掉的代码
  // 零命中（round-003 F2 突变自证失效教训：includes('scheduleAutoSave()') 对注释内容照样命中）。
  const initAt = scriptSection.indexOf('async function performInit()');
  assert.ok(initAt !== -1, 'performInit 缺失');
  const initFn = stripComments(scriptSection.slice(initAt, scriptSection.indexOf('onMounted(performInit)', initAt)));
  // ① 装载基线取值：await store.loadConfig(); 之后、await store.detectCli(); 之前存在
  //    const loadedSnapshot = configSnapshot();（取在 loadConfig 之后——此后快照一旦漂移，
  //    只可能是初始化窗口内的编辑；取在 detectCli 之前避免把检测链 IO 拉长的窗口误并入基线）。
  const loadAt = initFn.indexOf('await store.loadConfig();');
  const detectAt = initFn.indexOf('await store.detectCli();');
  assert.ok(loadAt !== -1 && detectAt !== -1 && loadAt < detectAt, 'performInit 缺 loadConfig→detectCli 调用链（G1-08b 前提失守）');
  const between = initFn.slice(loadAt + 'await store.loadConfig();'.length, detectAt);
  assert.ok(
    /const loadedSnapshot = configSnapshot\(\);/.test(between),
    'performInit 缺装载基线：loadConfig 与 detectCli 之间无 const loadedSnapshot = configSnapshot();（初始化窗口内编辑与装载值无从对账）',
  );
  // ①'（round-004 G1，R3-P2-01）：loadConfig 结果接收进 preservedDuringLoad（装载期被保留的
  //    编辑字段集——慢回包保护半边；纯「await store.loadConfig();」丢弃返回值的形态判负）。
  assert.ok(
    /const preservedDuringLoad = await store\.loadConfig\(\);/.test(initFn),
    'performInit 缺 const preservedDuringLoad = await store.loadConfig();（装载期编辑保护结果未接收，慢回包覆盖子窗无补存通道）',
  );
  // ② 收口补存：initialized = true 之后存在「preservedDuringLoad 非空或当前快照 vs 装载基线
  //    漂移」判定，且为真分支体内调用 scheduleAutoSave()（initialized 置位后调度——防抖回调
  //    与 watch 均以 initialized 为门，先置 true 再调度才可能真正落盘）。（§3 修复代码形态：
  //    configSnapshot() 物化为 currentSnapshot 后比较，与「configSnapshot() !== loadedSnapshot」
  //    判定等价——物化源与比较同时钉，强度不减。）
  const initTrueAt = initFn.indexOf('initialized = true;');
  assert.ok(initTrueAt !== -1, 'performInit 缺 initialized = true; 收口');
  const tail = initFn.slice(initTrueAt + 'initialized = true;'.length);
  const snapSrcAt = tail.indexOf('const currentSnapshot = configSnapshot();');
  assert.ok(snapSrcAt !== -1, 'performInit 收口缺 const currentSnapshot = configSnapshot();（当前快照物化源漂移）');
  const branchAt = tail.indexOf('preservedDuringLoad.length > 0 || currentSnapshot !== loadedSnapshot');
  assert.ok(branchAt !== -1 && branchAt > snapSrcAt, 'performInit 收口缺「preservedDuringLoad.length > 0 || currentSnapshot !== loadedSnapshot」判定（装载期/收口前两子窗补存对账缺失）');
  // 为真分支体提取（括号平衡，跨 if{…}else{…} 整块——首个 '}' 会截在 lastSavedSnapshot 行后，
  // 漏掉 scheduleAutoSave() 造成假红）。
  const ifBrace = tail.indexOf('{', branchAt);
  let depth = 0;
  let branchBody = '';
  for (let i = ifBrace; i < tail.length; i++) {
    const ch = tail[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) { branchBody = tail.slice(ifBrace, i + 1); break; }
    }
  }
  assert.ok(branchBody !== '', '收口判定为真分支体提取失败（结构漂移）');
  assert.ok(branchBody.includes('scheduleAutoSave()'), '收口补存判定的为真分支未调用 scheduleAutoSave()（窗口内编辑无落盘通道）');
  // IR1-P3-01（Round 1 P3）：preservedDuringLoad 非空时 loadedSnapshot 已含未保存编辑，若直接
  // 把 lastSavedSnapshot = loadedSnapshot 会把未保存编辑提前污染成「已保存基线」——之后保存失败
  // 或用户改 B 再改回 A 时 watch 命中 snap === lastSavedSnapshot 静默漏存。必须走空串基线强制
  // 触发补存；无保留编辑时维持原 loadedSnapshot 行为（形态逐字钉，防注释欺骗）。
  assert.ok(
    branchBody.includes('lastSavedSnapshot = preservedDuringLoad.length > 0 ? \'\' : loadedSnapshot;'),
    '收口基线未做 IR1-P3-01 污染修复：需 lastSavedSnapshot = preservedDuringLoad.length > 0 ? \'\' : loadedSnapshot;（装载期编辑保留时空串基线强制补存）',
  );
  assert.ok(!branchBody.includes('lastSavedSnapshot = loadedSnapshot;'), '收口仍存在无条件 lastSavedSnapshot = loadedSnapshot;（装载期未保存编辑污染已保存基线）');
  assert.ok(!branchBody.includes('initialized = true;'), '收口判定分支内不得再置 initialized（须先置 true 再调度，防抖回调才可越门）');
  // ③ 负断言：不再存在「lastSavedSnapshot = configSnapshot(); 紧接 initialized = true;」的
  //    无条件两行（旧形态把初始化窗口内的编辑并入基线——永不落盘、零提示的根因）。
  assert.ok(
    !/lastSavedSnapshot = configSnapshot\(\);\s*\n\s*initialized = true;/.test(initFn),
    'performInit 仍存在「lastSavedSnapshot = configSnapshot(); 紧接 initialized = true;」无条件基线并入两行（窗口内编辑被吞回旧静默丢失形态）',
  );
});

console.log('── A6 翻译引擎静态说明段移除 + 卡片内间距补齐 ──');
check('A6-01 目标静态说明五子串从模板与全文件彻底消失 + <p class="tr-eng-note"> 归零', () => {
  const forbidden = [
    'AI 回复翻译默认走免费网页翻译引擎组',
    '按优先级依次尝试，失败自动降级下一引擎',
    '代码块不送翻',
    '2026-11-22 起',
    '仅内置五个免费网页翻译引擎，其余翻译通道已移除',
  ];
  for (const s of forbidden) {
    assert.ok(!template.includes(s), `模板残留目标子串：「${s}」`);
    assert.ok(!cp.includes(s), `全文件残留目标子串：「${s}」`);
  }
  const pNote = (template.match(/<p class="tr-eng-note">/g) ?? []).length;
  assert.strictEqual(pNote, 0, `模板仍有 <p class="tr-eng-note"> × ${pNote}（应整节点删除，非 CSS 隐藏）`);
});
check('A6-02 无空占位 <p> 残留 + tr-eng-section 三条间距补齐样式逐字在场', () => {
  const emptyP = [...template.matchAll(/<p\b[^>]*>\s*<\/p>/g)].length;
  assert.strictEqual(emptyP, 0, `模板存在空占位 <p> × ${emptyP}`);
  const pCount = (trSection.match(/<p\b/g) ?? []).length;
  assert.strictEqual(pCount, 1, `tr-eng-section 切片 <p> 计数 ${pCount} ≠ 1（仅剩 tr-probe-applied）`);
  assert.ok(
    style.includes('.z-card.tr-eng-section > .tr-eng-list {\n  padding: 0.75rem 1rem 0;\n}'),
    'tr-eng-list 间距补齐样式漂移',
  );
  assert.ok(
    style.includes('.z-card.tr-eng-section > .tr-probe-row {\n  padding: 0 1rem 0.875rem;\n}'),
    'tr-probe-row 间距补齐样式漂移',
  );
  assert.ok(
    style.includes('.z-card.tr-eng-section > .tr-probe-result {\n  margin: 0 1rem 0.875rem;\n}'),
    'tr-probe-result 间距补齐样式漂移',
  );
});
check('A6-03 翻译分组标题 + 五免费引擎 + 开关 + 优先标 + 上下移排序完整保留', () => {
  assert.ok(trSection.includes('<span>翻译引擎</span>'), '翻译引擎分组标题漂移');
  assert.ok(trSection.includes('免费网页翻译 · 失败自动降级'), '卡片头副注漂移');
  const block = /const TRANSLATION_KIND_NAMES[\s\S]*?=\s*\{([\s\S]*?)\};/.exec(scriptSection)?.[1] ?? '';
  const keys = [...block.matchAll(/'([a-z-]+)'\s*:/g)].map((m) => m[1]);
  assert.deepEqual(keys, ['bing-web', 'alibaba-web', 'volcengine-web', 'sogou-web', 'youdao-web'], `引擎键集漂移：${keys.join(',')}`);
  assert.ok(trSection.includes('v-for="(engine, index) in trEnginesSorted"'), '引擎列表 v-for 漂移');
  assert.ok(trSection.includes('v-model="engine.enabled"'), '启停开关漂移');
  assert.ok(trSection.includes('tr-eng-first') && trSection.includes('优先'), '首位优先标漂移');
  assert.ok(trSection.includes('moveTranslationEngine(index, -1)') && trSection.includes('moveTranslationEngine(index, 1)'), '上下移排序漂移');
});
check('A6-04 探针双钮 + 结果区 + L1284 探针说明 span 与 .tr-eng-note 样式完整保留', () => {
  const probeRowAt = trSection.indexOf('<div class="tr-probe-row">');
  assert.ok(probeRowAt !== -1, '探针行缺失');
  const probeRow = trSection.slice(probeRowAt, trSection.indexOf('</div>', probeRowAt));
  assert.strictEqual((probeRow.match(/<button/g) ?? []).length, 2, '探针行按钮数 ≠ 2');
  assert.strictEqual((probeRow.match(/tr-probe-spinner/g) ?? []).length, 2, '探针 spinner 数 ≠ 2');
  assert.ok(probeRow.includes('runTranslationProbe(false)'), '缺「检查连通性」接线');
  assert.ok(probeRow.includes('runTranslationProbe(true)'), '缺「按结果应用」接线');
  // L1284 探针说明 span 逐字保留（A6 明确不许连带删除）。
  assert.ok(
    trSection.includes('<span class="tr-eng-note">检测失败可能是暂时网络问题；应用只重排顺序，不会自动禁用任何引擎。</span>'),
    'L1284 探针说明 span 丢失（删 <p> 时连带删除）',
  );
  assert.ok(trSection.includes('data-testid="translate-probe-result"'), '探针结果区丢失');
  assert.ok(trSection.includes('trProbeResult.engines'), '探针结果区数据绑定丢失');
  const noteAt = style.indexOf('.tr-eng-note {');
  assert.ok(noteAt !== -1, '.tr-eng-note 样式规则丢失');
  const noteBlock = style.slice(noteAt, style.indexOf('}', noteAt));
  assert.ok(noteBlock.includes('color: var(--color-text-muted);'), '.tr-eng-note 颜色声明漂移');
  assert.ok(style.includes('.tr-probe-row .tr-eng-note {'), '.tr-probe-row .tr-eng-note 行内余白规则丢失');
});

console.log(`\n[A5+A6 行为设置契约 · 下拉去括号/右对齐 + 翻译说明段移除] 通过 ${pass} / 失败 ${fail}`);
process.exit(fail === 0 ? 0 : 1);

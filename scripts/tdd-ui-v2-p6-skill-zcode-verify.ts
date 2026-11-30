// tdd-ui-v2-p6-skill-zcode-verify.ts
// ui-v2 P6「Skill 页 ZCode 单栏统一重构 + 彻底停用自动同步 + 单作用域手动刷新」契约脚本
//（2026-11-29 实施计划 round-001 点 p6；测试用例清单 P6-T1~T13 逐条转写）。
// 视觉与交互唯一基准：docs/prototypes/ui-five-points-2026-11-29/option-a-zcode-native-v2.html
//（renderSkillTab：z-toolbar/z-scope-*/z-search/z-group-head/z-seg/z-resource-list/z-row-item/z-empty）。
//
// 用例→断言映射：
//   T1  Skill 页移除旧版嵌套双栏/统计卡/自动同步控件/重新枚举文案（负向钉：双侧栏容器、双作用域
//       select、添加目录钮×2、3 统计卡、「已启用 X/Y」启用率微条、「已与引擎同步」徽标、「自动同步」
//       开关与两态提示、「重新枚举」文案、syncSourceBadge 全部零命中）｜回归：旧冗余控件残留。
//   T2  全局与项目作用域共用一致单栏工具栏与列表结构（z-toolbar 作用域下拉=全局 Skill + 自动发现
//       项目目录 v-for、z-search、z-group-head、z-seg 三态、唯一刷新钮、z-resource-list/z-row-item
//       单列；工具栏与列表容器不挂作用域 v-if 分叉）｜回归：全局/项目分叉两套布局。
//   T3  全局作用域点击刷新仅刷新全局（handleActiveSkillScopeRefresh 全局分支 → handleGlobalSkillRefresh
//       并发双刷；映射槽 commandStore.userSkillDirNames 随 ensureProjectDirs ok 分支回写=目录名映射同步
//       更新；COMMANDS_REFRESH_GLOBAL 手动通道五处落点不动）｜回归：全局态未更新映射。
//   T4  项目作用域点击刷新仅刷新选定项目目录（handleActiveSkillScopeRefresh 项目分支 →
//       ensureProjectDirs({ bypassCache: true, dir: activeProjectDir.value?.path })；分支零
//       refreshGlobal/handleGlobalSkillRefresh 引用；handler 侧白名单单键清负缓存机制在位——
//       非法 dir 不升格整表清、传入 dir 仅单键清）｜回归：退化全量枚举或误拉全局重探。
//   T5  点击 Skill 列表行非开关区域打开详情弹窗（行 .z-item-body @click=openSkillDetail +
//       @keydown.space.prevent 键盘可达 + enter 保留 + Teleport to="body" 详情弹窗含
//       描述/作用域/状态/目录键名(skillOverrides)/跨作用域联动/文件路径 + Esc 关闭监听随开关联动
//       挂卸与 onUnmounted 兜底清理（仿 cliDiag 形态）+ 切 tab/切作用域复位 skillDetail）
//       ｜回归：详情弹窗入口断链 / 键盘不可达 / Esc 失灵 / 弹窗跨域残留。
//   T6  点击行内启停开关仅切换状态不误弹详情（开关带 @click.stop + @change=handleSkillToggle +
//       开关位于 .z-item-actions（.z-item-body 之外））｜回归：开关漏 stopPropagation。
//   T7  目录名口径（skillKey = dirName ?? name 单键定案；fm≠dir 行内「键名=目录名」提示
//       v-if=dirName !== name；开关写链 setSkillEnabled(skillKey(skill))；null 原型写路径）
//       ｜回归：误用 skill.name 读写违背引擎目录名红线。
//   T8  加载/刷新进行中展示加载态且不闪空态（isActiveScopePending 占位臂在空态臂之前 + 空态臂
//       v-else-if 链互斥）｜回归：加载态与空态互斥门控缺失。
//   T9  搜索词与状态筛选组合过滤（visibleSkills = matchQuery && matchFilter 交集；z-seg 三态按钮；
//       watch(skillScope) 切域清搜索与筛选）｜回归：未形成交集过滤。
//   T10 超时/异常降级不卡死（用户根超时第三态 v-else-if=userDirNamesTimedOut + Z-1 文案分化 +
//       重试接线 ensureProjectDirs()；全局 degraded「重试引擎探测」在位；刷新钮 busy 态 finally
//       复位可再点）｜回归：删超时分支或未复位 loading。
//   T11 失效覆盖键清理入口（staleSkillKeys + isStaleKeyScanReady 四要素门 + cleanupStaleSkillKeys
//       requestConfirm 写路径 + skill-stale-row 条件渲染）｜回归：删维护入口。
//   T12 目录磁盘变更不自动触发后台 CLI 引擎重探（index.ts triggerGlobalProbe 无条件 return true
//       跳过 + 注释「已取消 Skill 自动同步，仅通过设置页手动单作用域刷新或会话开启时探测」；
//       skillAutoSync 默认值 false（config-manager defaults + 读路径 ?? false + config-store），
//       旧 config.json 残留 true 亦不触发（回调不再读该开关）；手动/按需通道不动：COMMANDS_REFRESH_GLOBAL
//       + SKILL_PROJECT_DIRS_GET + 启动初始探测 runGlobalCommandProbe 直调；项目清单广播
//       SKILL_PROJECT_DIRS_CHANGED 保留（fs 重拉 ≠ 引擎重探））｜回归：watcher 自动同步未彻底拆除。
//   T13 跨作用域同名联动（dupSkillNames 按 'global'/`project:<path>` 作用域键计数 size≥2 + 行内
//       「同名 · 联动」徽标 + 开关 toast 联动字面 + 全局单键空间 skillOverrides 写链）
//       ｜回归：丢失跨作用域同名联动。
//
// 口径申报：SFC 不可行为实例化（仓库无 jsdom/@vue/test-utils）——沿用既有「shared 行为测 + 组件
// 形态钉」静态契约口径；T12 的真窗零自动同步（真实 watcher 事件 → 无 CLI 子进程拉起）由 P9 真窗
// 验收收口，本脚本钉源码机制面（无条件跳过 + 手动通道在位）。
// RED 预期（未实施树）：T1/T2/T3-T4 处理器/T5/T6/T8 链/T9 watch/T10 钮/T12 全红；
// T7/T11/T13 部分子断言对旧树即绿（核心链保留面，防回踩基线）。
// 运行：npx tsx scripts/tdd-ui-v2-p6-skill-zcode-verify.ts（P9 统一登记 selftest-static-list.txt）。

import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';

const readSrc = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');

const configPage = readSrc('src/renderer/pages/ConfigPage.vue');
const mainIndex = readSrc('src/main/index.ts');
const configManager = readSrc('src/main/modules/config-manager.ts');
const configStore = readSrc('src/renderer/stores/config-store.ts');
const ipcHandlers = readSrc('src/main/ipc-handlers.ts');
const preloadApi = readSrc('src/preload/api.ts');
const webBridge = readSrc('src/renderer/web/web-bridge.ts');
const commandStore = readSrc('src/renderer/stores/command-store.ts');

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message}`); }
}

console.log('\n=== T1 旧版冗余控件零残留（负向钉；模板+脚本+样式代码面，剥注释——移除说明性注释提及不算残留） ===');
// 剥注释 + 剥 <style>：钉「代码面」零残留（skill-note 等保留文案不受影响；删改说明注释允许提及旧类名）。
function stripComments(src: string): string {
  return src.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
}
const configPageCode = stripComments(configPage.slice(0, configPage.indexOf('<style')));
check('T1a 嵌套双栏容器零残留（skill-md-body / skill-md-rail 容器 / skill-md-item / skill-md-main__scroll）', () => {
  for (const gone of ['class="skill-md-body"', 'class="skill-md-rail"', 'skill-md-item--active', 'skill-md-main__scroll', 'skill-md-rail__add', 'skill-md-rail__foot', 'skill-md-tag']) {
    assert.ok(!configPageCode.includes(gone), `旧双栏字面残留：${gone}`);
  }
});
check('T1b 旧双作用域下拉与统计卡/启用率微条零残留（skill-scope-select / stat-grid / skill-ratio / syncSourceBadge）', () => {
  for (const gone of ['skill-scope-select', 'stat-grid', 'stat-card', 'skill-ratio', 'syncSourceBadge', 'skill-sync-source', 'skill-overview-card', 'skill-overview-add', 'skill-toolbar', "class=\"chips\""]) {
    assert.ok(!configPageCode.includes(gone), `旧总览卡/统计字面残留：${gone}`);
  }
});
check('T1c 自动同步控件与文案零残留（sync-bar / v-model skillAutoSync / aria-label / 两态 hint /「已与引擎同步」）', () => {
  for (const gone of ['skill-sync-bar', 'v-model="store.config.skillAutoSync"', 'aria-label="自动同步 Skill 变更"', '目录变化自动重新探测', '已暂停自动同步', '已与引擎同步', 'skill-md-item__delta', 'skill-card__fresh-badge', 'skill-card--fresh']) {
    assert.ok(!configPageCode.includes(gone), `自动同步面字面残留：${gone}`);
  }
});
check('T1d 「重新枚举」文案与添加目录入口零残留（重新枚举 / ＋ 添加目录 / ＋ 添加项目目录 / onAddSkillProjectDir）', () => {
  for (const gone of ['重新枚举', '＋ 添加目录', '＋ 添加项目目录', 'onAddSkillProjectDir', '添加项目目录以扫描 Skill', 'fs-picker-store']) {
    assert.ok(!configPageCode.includes(gone), `已删入口字面残留：${gone}`);
  }
});
check('T1e 「立即刷新」旧双钮文案零残留（统一为单作用域「刷新」）', () => {
  assert.ok(!configPageCode.includes("'刷新中…' : '立即刷新'"), '旧「立即刷新」三元文案残留');
  assert.ok(!configPageCode.includes("'枚举中…'"), '旧「枚举中…」文案残留');
});

console.log('\n=== T2 全局/项目共用一致单栏结构（正向钉） ===');
check('T2a 单栏骨架：z-toolbar + z-search + z-group-head + z-resource-list 单列容器在位', () => {
  assert.ok(configPage.includes('class="z-toolbar"'), '缺 z-toolbar 工具栏');
  assert.ok(configPage.includes('class="z-search"'), '缺 z-search 搜索框');
  assert.ok(configPage.includes('class="z-group-head"'), '缺 z-group-head 分组头');
  assert.ok(configPage.includes('class="z-resource-list"'), '缺 z-resource-list 统一列表');
  assert.ok(configPage.includes("v-for=\"skill in visibleSkills\""), '缺统一行 v-for');
  assert.ok(configPage.includes("class=\"z-row-item\"") || /:class="\['z-row-item'/.test(configPage), '缺 z-row-item 行结构');
});
check('T2b 工具栏/列表容器不挂作用域 v-if 分叉（两种作用域同一套 DOM 结构）', () => {
  for (const [nm, frag] of [['z-toolbar', 'class="z-toolbar"'], ['z-resource-list', 'class="z-resource-list"'], ['z-group-head', 'class="z-group-head"']] as const) {
    const at = configPage.indexOf(frag);
    assert.ok(at > -1, `${nm} 定位失败`);
    const open = configPage.lastIndexOf('<div', at);
    const tag = configPage.slice(open, at + frag.length + 60);
    assert.ok(!/v-if="[^"]*skillScope\.kind/.test(tag) && !/v-else-if="[^"]*skillScope\.kind/.test(tag), `${nm} 容器挂了作用域 v-if 分叉（全局/项目布局分裂）`);
  }
});
check('T2c 作用域下拉：全局 Skill + 自动发现项目目录 v-for 双来源 + 触发器 aria-label', () => {
  assert.ok(/data-testid="skill-scope-trigger"/.test(configPage), '缺作用域下拉触发器（skill-scope-trigger）');
  assert.ok(configPage.includes('aria-label="切换 Skill 作用域"'), '下拉触发器缺 aria-label');
  const menuAt = configPage.indexOf('class="z-scope-menu"');
  assert.ok(menuAt > -1, '缺 z-scope-menu 下拉菜单');
  const menu = configPage.slice(menuAt, menuAt + 2600);
  assert.ok(menu.includes('全局 Skill'), '下拉缺「全局 Skill」选项');
  assert.ok(menu.includes('项目工作区（自动发现）'), '下拉缺「项目工作区（自动发现）」分组头');
  assert.ok(/v-for="dir in projectDirs"/.test(menu), '下拉缺项目目录 v-for 选项');
  assert.ok(/@click="skillScope = \{ kind: 'global' \}"/.test(configPage), '全局选项缺内联赋值接线');
  assert.ok(/@click="skillScope = \{ kind: 'project', path: dir\.path \}"/.test(configPage), '项目选项缺内联赋值接线');
});
check('T2d 分组头：z-seg 三态筛选（全部/已启用/已禁用）+ 唯一刷新钮（data-testid="skill-scope-refresh"）', () => {
  const segAt = configPage.indexOf('class="z-seg"');
  assert.ok(segAt > -1, '缺 z-seg 三态筛选');
  const seg = configPage.slice(segAt, segAt + 700);
  assert.ok(seg.includes('全部') && seg.includes('已启用') && seg.includes('已禁用'), '三态筛选文案缺失');
  assert.ok((configPage.match(/data-testid="skill-scope-refresh"/g) ?? []).length === 1, '刷新钮应恰 1 处（单作用域唯一手动入口）');
});

console.log('\n=== T3 全局作用域刷新单域 ===');
check('T3a handleActiveSkillScopeRefresh 全局分支 → handleGlobalSkillRefresh()（并发双刷包装层不动）', () => {
  const at = configPage.indexOf('async function handleActiveSkillScopeRefresh');
  assert.ok(at > -1, '缺 handleActiveSkillScopeRefresh 处理器');
  const body = configPage.slice(at, configPage.indexOf('\n}', at));
  assert.ok(body.includes("skillScope.value.kind === 'global'"), '处理器缺作用域分支判定');
  assert.ok(body.includes('handleGlobalSkillRefresh()'), '全局分支未接 handleGlobalSkillRefresh');
  const wAt = configPage.indexOf('async function handleGlobalSkillRefresh');
  const wBody = configPage.slice(wAt, configPage.indexOf('\n}', wAt));
  assert.ok(wBody.includes('Promise.allSettled([commandStore.refreshGlobal(), ensureProjectDirs({ bypassCache: true })])'), '全局刷新包装层缺并发双刷形态（refreshGlobal + bypassCache 重拉）');
});
check('T3b 全局刷新同步更新目录名映射：ensureProjectDirs ok 分支回写 commandStore.userSkillDirNames + 就绪旗标', () => {
  const at = configPage.indexOf('async function ensureProjectDirs');
  const body = configPage.slice(at, at + 1400);
  assert.ok(body.includes('commandStore.userSkillDirNames = r.userSkillDirNames'), 'ok 分支缺映射槽回写（全局刷新未同步目录名映射）');
  assert.ok(/userSkillDirNamesReady\.value\s*=\s*true/.test(body), 'ok 分支缺就绪旗标写入');
});
check('T3c 手动通道 COMMANDS_REFRESH_GLOBAL 五处落点不动（ipc 常量/preload 接口+实现/handler/web 桥）', () => {
  assert.ok(readSrc('src/shared/types/ipc.ts').includes("COMMANDS_REFRESH_GLOBAL: 'commands:refreshGlobal'"), 'ipc 常量缺失');
  assert.ok(/refreshGlobalCommands:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(IPC_CHANNELS\.COMMANDS_REFRESH_GLOBAL\)/.test(preloadApi), 'preload 实现缺失');
  assert.ok(ipcHandlers.includes('regInvokeHandler(IPC_CHANNELS.COMMANDS_REFRESH_GLOBAL'), 'handler 缺失');
  assert.ok(ipcHandlers.includes('return refreshGlobalCommands(mainWindow)'), 'handler 未转发 refreshGlobalCommands');
  assert.ok(webBridge.includes('refreshGlobalCommands: IPC_CHANNELS.COMMANDS_REFRESH_GLOBAL'), 'web 桥表缺失');
  assert.ok(commandStore.includes('async refreshGlobal(): Promise<void>'), 'command-store refreshGlobal action 缺失');
});

console.log('\n=== T4 项目作用域刷新单域 ===');
check('T4a 项目分支 → ensureProjectDirs({ bypassCache: true, dir: activeProjectDir.value?.path })（定向单目录）', () => {
  const at = configPage.indexOf('async function handleActiveSkillScopeRefresh');
  const body = configPage.slice(at, configPage.indexOf('\n}', at));
  assert.ok(body.includes("kind === 'project'") || body.includes("skillScope.value.kind !== 'global'"), '项目分支判定缺失');
  assert.ok(body.includes('ensureProjectDirs({ bypassCache: true, dir: activeProjectDir.value?.path })'), '项目分支未按 bypassCache + dir 定向单目录重枚举');
});
check('T4b 负向钉：项目分支不触发全局重探（项目分支切片内零 refreshGlobal/handleGlobalSkillRefresh 引用）', () => {
  const at = configPage.indexOf('async function handleActiveSkillScopeRefresh');
  const body = configPage.slice(at, configPage.indexOf('\n}', at));
  const pAt = body.indexOf("kind === 'project'");
  assert.ok(pAt > -1, '项目分支定位失败');
  const pBranch = body.slice(pAt, body.indexOf('\n  }', pAt) > -1 ? body.indexOf('\n  }', pAt) : undefined);
  assert.ok(pBranch.includes('ensureProjectDirs({ bypassCache: true, dir: activeProjectDir.value?.path })'), '项目分支切片异常');
  assert.ok(!pBranch.includes('refreshGlobal('), '项目分支出现 refreshGlobal（误拉全局引擎重探）');
  assert.ok(!pBranch.includes('handleGlobalSkillRefresh'), '项目分支出现 handleGlobalSkillRefresh（误拉全局双刷）');
});
check('T4c 主进程单目录白名单机制在位：非法 dir 不升格整表清缓存 + 传入 dir 仅单键清（P2-1）', () => {
  const at = ipcHandlers.indexOf('regInvokeHandler(IPC_CHANNELS.SKILL_PROJECT_DIRS_GET');
  const region = ipcHandlers.slice(at, at + 2600);
  assert.ok(region.includes("knownSet.has(normalizeDirKey(requestedDir))"), '缺白名单归一过滤');
  assert.ok(region.includes('if (opts?.dir === undefined) badDirCacheClear();'), '缺「未传 dir」整表清路');
  assert.ok(region.includes('else if (safeDir !== undefined) badDirCacheClear(safeDir);'), '非法 dir 未被挡在整表清空外');
  assert.ok(region.includes('bypassInFlight: bypass'), '缺 bypassInFlight 透传（bypass 必须真实重扫）');
});

console.log('\n=== T5 行点击详情弹窗 ===');
check('T5a 行主体 @click=openSkillDetail + Teleport 详情弹窗（描述/作用域/状态/目录键名/联动/文件路径）', () => {
  assert.ok(/@click="openSkillDetail\(skill\)"/.test(configPage), '行主体缺 openSkillDetail 接线');
  assert.ok(/<Teleport to="body">[\s\S]{0,200}?class="skill-detail-mask"/.test(configPage) || /skill-detail-mask/.test(configPage), '缺详情弹窗遮罩（Teleport to body）');
  const mAt = configPage.indexOf('class="skill-detail"');
  assert.ok(mAt > -1, '缺详情弹窗容器');
  const modal = configPage.slice(mAt, mAt + 2400);
  assert.ok(modal.includes('skillDetail.description') || modal.includes('skill-detail__desc'), '弹窗缺描述');
  assert.ok(modal.includes('目录键名'), '弹窗缺目录键名 (skillOverrides) 字段');
  assert.ok(modal.includes('跨作用域联动'), '弹窗缺跨作用域联动字段');
  assert.ok(modal.includes('文件路径'), '弹窗缺文件路径字段');
  assert.ok(/SKILL\.md/.test(modal), '弹窗缺 SKILL.md 路径形态');
  assert.ok(/isSkillEnabled\(skillKey\(skillDetail\)\)/.test(modal), '弹窗状态未按目录名键判定');
});
check('T5b 弹窗关闭双通道：遮罩 @click.self + 关闭钮（skillDetail 状态清空）', () => {
  assert.ok(/@click\.self="closeSkillDetail"/.test(configPage), '遮罩缺 @click.self 关闭');
  assert.ok(/aria-label="关闭" @click="closeSkillDetail"/.test(configPage), '缺关闭钮接线');
  assert.ok(/function closeSkillDetail\(\): void \{\s*skillDetail\.value = null;/.test(configPage), '缺 closeSkillDetail 置空实现');
});
check('T5c 行主体键盘可达：@keydown.space.prevent=openSkillDetail（空格触发且防滚动）+ enter 保留', () => {
  const rowAt = configPage.indexOf('<div class="z-item-body"');
  assert.ok(rowAt > -1, '缺 .z-item-body 行主体');
  const rowTag = configPage.slice(rowAt, configPage.indexOf('>', rowAt) + 1);
  assert.ok(rowTag.includes('@keydown.space.prevent="openSkillDetail(skill)"'), '行主体缺 @keydown.space.prevent 打开详情（键盘可达）');
  assert.ok(rowTag.includes('@keydown.enter="openSkillDetail(skill)"'), '既有 @keydown.enter 打开详情被移除');
});
check('T5d 弹窗 Esc 关闭：keydown 监听随开关联动挂卸 + onUnmounted 兜底清理（仿 cliDiag 形态）', () => {
  assert.ok(/function onSkillDetailKeydown\(e: KeyboardEvent\): void \{\s*if \(e\.key === 'Escape'\) closeSkillDetail\(\);/.test(configPage), '缺 onSkillDetailKeydown Escape 处理器');
  const wAt = configPage.indexOf('watch(skillDetail, (open)');
  assert.ok(wAt > -1, '缺 watch(skillDetail) 监听挂卸');
  const wBlk = configPage.slice(wAt, configPage.indexOf('\n});', wAt));
  assert.ok(wBlk.includes("window.addEventListener('keydown', onSkillDetailKeydown)"), 'open 分支缺监听挂载');
  assert.ok(wBlk.includes("window.removeEventListener('keydown', onSkillDetailKeydown)"), 'close 分支缺监听摘除');
  assert.ok(/onUnmounted\(\(\) => \{\s*window\.removeEventListener\('keydown', onSkillDetailKeydown\);/.test(configPage), '缺 onUnmounted 兜底清理');
});
check('T5e 切 tab / 切作用域复位详情态（skillDetail 置空，防 Teleport 弹窗跨域残留）', () => {
  // 切 tab 复位必须为独立 watch(activeTab, () => {...}) 且置于 skillDetail 声明之后——主块
  // watch(activeTab, { immediate: true }) 首拍在 setup 期同步执行，届时 const skillDetail 尚在 TDZ。
  const resetAt = configPage.indexOf('watch(activeTab, () => {');
  assert.ok(resetAt > -1, '缺切 tab 复位 watch(activeTab, () => {...})');
  const resetBlk = configPage.slice(resetAt, configPage.indexOf('\n});', resetAt));
  assert.ok(resetBlk.includes('skillDetail.value = null;'), '切 tab 未复位 skillDetail');
  const scopeAt = configPage.indexOf('watch(skillScope');
  assert.ok(scopeAt > -1, '缺 watch(skillScope) 收敛块');
  const scopeBlk = configPage.slice(scopeAt, configPage.indexOf('\n});', scopeAt));
  assert.ok(scopeBlk.includes('skillDetail.value = null;'), '切作用域未复位 skillDetail');
});

console.log('\n=== T6 行内开关不误弹详情 ===');
check('T6a 开关 @click.stop + @change=handleSkillToggle；开关位于 z-item-actions（行主体之外）', () => {
  assert.ok(/@click\.stop\s*\n\s*@change="handleSkillToggle\(skill, \$event\)"/.test(configPage) || /@click\.stop[\s\S]{0,120}@change="handleSkillToggle\(skill, \$event\)"/.test(configPage), '开关缺 @click.stop（误弹详情）或 @change 接线');
  const bodyAt = configPage.indexOf('class="z-item-body"');
  const actionsAt = configPage.indexOf('class="z-item-actions"');
  assert.ok(bodyAt > -1 && actionsAt > bodyAt, '行结构顺序异常（z-item-actions 应在 z-item-body 之后）');
  const actions = configPage.slice(actionsAt, actionsAt + 900);
  assert.ok(actions.includes('handleSkillToggle'), '开关不在 z-item-actions 内');
  assert.ok(!actions.includes('openSkillDetail'), '开关区域不得接 openSkillDetail');
});

console.log('\n=== T7 目录名口径（引擎红线） ===');
check('T7a skillKey = dirName ?? name 单键定案；开关写链 setSkillEnabled(skillKey(skill)) + null 原型', () => {
  assert.ok(/function skillKey\(s: \{ name: string; dirName\?: string \}\): string \{\s*return s\.dirName \?\? s\.name;/.test(configPage), 'skillKey 口径漂移');
  assert.ok(/setSkillEnabled\(skillKey\(skill\),/.test(configPage), '开关写链未按 skillKey（目录名键）');
  assert.ok(/Object\.assign\(Object\.create\(null\), store\.config\.skillOverrides/.test(configPage), 'skillOverrides 写链缺 null 原型（__proto__ 键防护）');
  assert.ok(configPage.includes("!== 'off'"), '启用语义 !== \'off\' 丢失');
});
check('T7b fm≠dir 行内「键名=目录名」提示（v-if dirName !== name + 键名 {{ skill.dirName }}）', () => {
  assert.ok(/v-if="[^"]*skill\.dirName !== skill\.name[^"]*"/.test(configPage), '键名提示条件漂移（应仅 fm≠dir 显示）');
  assert.ok(configPage.includes('键名 {{ skill.dirName }}'), '缺「键名 = 目录名」小字文案');
});

console.log('\n=== T8 加载态不闪空态 ===');
check('T8a isActiveScopePending 占位臂先于空态臂（v-if / v-else-if 互斥链序）', () => {
  const loadAt = configPage.indexOf('v-if="isActiveScopePending"');
  const emptyAt = configPage.indexOf('v-else-if="visibleSkills.length === 0"');
  const listAt = configPage.indexOf('class="z-resource-list"');
  assert.ok(loadAt > -1, '缺加载占位臂（v-if="isActiveScopePending"）');
  assert.ok(emptyAt > loadAt, '空态臂未以 v-else-if 挂在加载臂之后（加载中会闪空态）');
  assert.ok(listAt > emptyAt || configPage.indexOf('v-else', emptyAt) < listAt, '列表臂与空态臂互斥关系断裂');
  const loadArm = configPage.slice(loadAt, emptyAt);
  assert.ok(!loadArm.includes('visibleSkills'), '加载占位臂内出现列表内容（互斥失效）');
});
check('T8b isActiveScopePending 双分支解耦保持（项目级不被全局探针遮挡；全局首装窗口三分量门控）', () => {
  const at = configPage.indexOf('const isActiveScopePending = computed');
  const body = configPage.slice(at, at + 700);
  assert.ok(body.includes("skillScope.value.kind === 'project'"), '缺项目分支');
  assert.ok(body.includes('projectDirsPending.value && projectDirs.value.length === 0'), '项目分支形态漂移');
  assert.ok(body.includes('skillProbePending.value && userSkillsDisk.value.length === 0 && projectDirsPending.value'), '全局分支形态漂移');
});

console.log('\n=== T9 搜索×筛选交集 ===');
check('T9a visibleSkills = 名称/描述搜索 × 状态筛选交集（matchQuery && matchFilter）', () => {
  const at = configPage.indexOf('const visibleSkills = computed');
  const body = configPage.slice(at, configPage.indexOf('\n});', at));
  assert.ok(body.includes('matchQuery && matchFilter'), '过滤未形成交集（应为 && 组合）');
  assert.ok(body.includes('skillFilter.value'), '未消费筛选态');
  assert.ok(body.includes('skillSearch.value'), '未消费搜索词');
});
check('T9b watch(skillScope) 切域清筛选 + same-scope 守卫 + 幽灵回退不重置', () => {
  const wAt = configPage.indexOf('watch(skillScope');
  assert.ok(wAt > -1, '缺 watch(skillScope) 收敛块');
  const blk = configPage.slice(wAt, configPage.indexOf('\n});', wAt));
  assert.ok(blk.includes("skillSearch.value = ''"), '缺搜索清空赋值');
  assert.ok(blk.includes("skillFilter.value = 'all'"), '缺筛选复位赋值');
  assert.ok(blk.includes('next.kind === prev.kind'), '缺同 kind 守卫');
  assert.ok(/normalizeDirKey\(next\.path\) === normalizeDirKey\(prev\.path\)/.test(blk), '项目路径同作用域判定未走归一键');
  assert.ok(blk.includes("prev.kind === 'project'") && blk.includes("next.kind === 'global'"), '缺幽灵回退签名守卫');
  assert.ok(blk.includes('!projectDirs.value.some('), '回退守卫缺清单缺失判定');
  const ghostAt = configPage.indexOf('watch(projectDirs');
  const ghostBlk = configPage.slice(ghostAt, configPage.indexOf('\n});', ghostAt));
  assert.ok(!ghostBlk.includes("skillSearch.value = ''") && !ghostBlk.includes("skillFilter.value = 'all'"), '幽灵回退块内出现重置赋值（回退不应清搜索上下文）');
});

console.log('\n=== T10 超时/异常降级不卡死 ===');
check('T10a 用户根超时第三态（v-else-if userDirNamesTimedOut + Z-1 ready 分化文案 + 重试接线）', () => {
  const railAt = configPage.indexOf('v-else-if="userDirNamesTimedOut"');
  assert.ok(railAt > -1, '缺超时第三态');
  const railBody = configPage.slice(railAt, railAt + 600);
  assert.ok(/userSkillDirNamesReady\s*\?\s*'[^']*正在使用上次成功读取的映射'\s*:\s*'[^']*全局开关暂不可用'/.test(railBody), '超时文案未按 userSkillDirNamesReady 方向分化（W-1）');
  assert.ok(configPage.includes('用户级 Skill 键名映射读取超时'), '缺超时提示文案');
  assert.ok(/@click="ensureProjectDirs\(\)"/.test(configPage), '缺重试接线（ensureProjectDirs()）');
});
check('T10b 全局 degraded/error「重试引擎探测」在位（retryGlobalSnapshot → handleGlobalSkillRefresh + 忙态禁用）', () => {
  assert.ok(configPage.includes('重试引擎探测'), '缺 degraded 重试入口');
  const fnAt = configPage.indexOf('function retryGlobalSnapshot');
  const fnBody = configPage.slice(fnAt, fnAt + 300);
  assert.ok(fnBody.includes('void handleGlobalSkillRefresh()'), 'retryGlobalSnapshot 未接 handleGlobalSkillRefresh');
  const btnAt = configPage.indexOf('class="snap-status__retry"');
  const btnRegion = configPage.slice(Math.max(0, btnAt - 500), btnAt + 300);
  assert.ok(btnRegion.includes('@click="retryGlobalSnapshot"') && btnRegion.includes(':disabled="commandStore.globalRefreshing"'), '重试钮接线/忙态禁用漂移');
});
check('T10c 刷新钮 busy 态 finally 复位（刷新中可再点，不卡 loading）', () => {
  const at = configPage.indexOf('async function handleActiveSkillScopeRefresh');
  const body = configPage.slice(at, configPage.indexOf('\n}', at));
  assert.ok(body.includes('activeSkillScopeRefreshing.value = true'), '缺 busy 置位');
  assert.ok(/finally\s*\{[\s\S]*?activeSkillScopeRefreshing\.value = false;/.test(body), 'busy 未在 finally 复位（异常/代际丢弃路径卡死）');
  const btnAt = configPage.indexOf('data-testid="skill-scope-refresh"');
  const btn = configPage.slice(configPage.lastIndexOf('<button', btnAt), btnAt + 700);
  assert.ok(btn.includes(':disabled="activeSkillScopeRefreshing"'), '刷新钮未随 busy 禁用');
  assert.ok(btn.includes("'刷新中…' : '刷新'"), '刷新钮文案未随态切换');
});

console.log('\n=== T11 失效键清理入口 ===');
check('T11a staleSkillKeys 四要素门控 + cleanupStaleSkillKeys requestConfirm 写路径 + 模板行', () => {
  assert.ok(configPage.includes('isStaleKeyScanReady'), '缺 isStaleKeyScanReady 消费');
  const cAt = configPage.indexOf('const staleSkillKeys');
  const cBody = configPage.slice(cAt, cAt + 800);
  assert.ok(/if \(!isStaleKeyScanReady\(\{/.test(cBody), '缺就绪门控早退');
  assert.ok(configPage.includes('v-if="staleSkillKeys.length > 0"'), '缺 skill-stale-row 条件渲染门');
  assert.ok(configPage.includes('清理失效键'), '缺「清理失效键」入口文案');
  assert.ok(/ @click="cleanupStaleSkillKeys\(\)"/.test(configPage), '缺清理按钮接线');
  const fAt = configPage.indexOf('function cleanupStaleSkillKeys');
  const fBody = configPage.slice(fAt, fAt + 1100);
  assert.ok(fBody.includes('requestConfirm'), '清理未走 requestConfirm');
  assert.ok(/delete next\[\w+\]/.test(fBody), '缺逐键 delete');
  assert.ok(fBody.includes('store.config.skillOverrides = next'), '缺整体替换触发自动保存');
});

console.log('\n=== T12 彻底停用自动同步（watcher 无条件跳过） ===');
check('T12a index.ts triggerGlobalProbe 无条件跳过：() => true + 不再读 skillAutoSync + 注释标明取消与两条手动/按需通道', () => {
  const at = mainIndex.indexOf('triggerGlobalProbe');
  assert.ok(at > -1, '缺 triggerGlobalProbe 注入');
  const region = mainIndex.slice(Math.max(0, at - 900), at + 300);
  assert.ok(/triggerGlobalProbe:\s*\(\)\s*=>\s*true,/.test(mainIndex), 'triggerGlobalProbe 未改为无条件跳过（() => true）');
  assert.ok(!/getConfig\(\)\.skillAutoSync/.test(mainIndex.slice(Math.max(0, at - 200), at + 200)), 'watcher 回调仍在读 skillAutoSync（旧配置残留 true 会复活自动重探）');
  assert.ok(region.includes('已取消 Skill 自动同步'), '缺「已取消 Skill 自动同步」注释标记');
  assert.ok(region.includes('手动单作用域刷新') || region.includes('手动单作用域「刷新」'), '注释缺手动单作用域刷新通道说明');
  assert.ok(region.includes('会话开启时探测'), '注释缺会话开启时探测通道说明');
});
check('T12b skillAutoSync 默认值 false 三处落点（config-manager defaults + 读路径 ?? false + config-store）', () => {
  assert.ok(configManager.includes('skillAutoSync: false'), 'config-manager defaults 未改 false');
  assert.ok(/skillAutoSync:\s*config\.skillAutoSync\s*\?\?\s*false/.test(configManager), 'config-manager 读路径未改 ?? false（旧配置残留 true 会以「开」读出）');
  assert.ok(configStore.includes('skillAutoSync: false'), 'config-store 渲染层默认未改 false');
  assert.ok(/残留 true/.test(configManager) || /残留\s*true/.test(mainIndex), '缺「旧配置残留 true 亦不触发」兼容性说明');
});
check('T12c 手动/按需通道保留：启动初始探测 runGlobalCommandProbe 直调在守卫回调之外 + watcher 本体零改动', () => {
  assert.ok(/runGlobalCommandProbe\(mainWindow\);/.test(mainIndex), '启动初始探测直调缺失');
  const watcherSrc = readSrc('src/main/modules/command-source-watcher.ts');
  assert.ok(watcherSrc.includes('deps.triggerGlobalProbe(') || watcherSrc.includes('triggerGlobalProbe?.('), 'watcher 触发接线缺失（手动通道外的调度面被误删）');
  assert.ok(/swallowedRetryTimer/.test(watcherSrc), '缺幂等锁吞掉后的延迟重试（触发面机制回归）');
});
check('T12d 项目清单广播保留（fs 重拉 ≠ 引擎重探）：SKILL_PROJECT_DIRS_CHANGED 广播不受影响 + 渲染层订阅在位', () => {
  const pipeAt = mainIndex.indexOf('function startGlobalCommandPipeline');
  const pipe = mainIndex.slice(pipeAt, mainIndex.indexOf('app.whenReady()', pipeAt));
  const bcAt = pipe.indexOf('onProjectSkillsChanged: () => {');
  assert.ok(bcAt > -1, '缺 onProjectSkillsChanged 注入');
  const bcRegion = pipe.slice(bcAt, bcAt + 300);
  assert.ok(bcRegion.includes('IPC_CHANNELS.SKILL_PROJECT_DIRS_CHANGED'), '广播通道漂移');
  assert.ok(!bcRegion.includes('skillAutoSync'), '广播被 skillAutoSync 门控（R7 裁决回退）');
  assert.ok(configPage.includes('onSkillsProjectDirsChanged'), '渲染层订阅缺失（项目清单变更不再重拉）');
});

console.log('\n=== T13 跨作用域同名联动 ===');
check('T13a dupSkillNames 按作用域键计数（global / project:<path>，size >= 2）+ 行内「同名 · 联动」徽标', () => {
  assert.ok(configPage.includes('`project:${dir.path}`'), 'dupSkillNames 未按作用域键计数');
  assert.ok(/set\.size\s*>=\s*2/.test(configPage), '徽章条件应为作用域 Set 计数 size >= 2');
  assert.ok(configPage.includes('同名 · 联动'), '缺同名联动徽标文案');
  assert.ok(configPage.includes('dup-badge'), '缺 dup-badge 类');
});
check('T13b 开关 toast 联动字面 + 全局单键空间写链（跨作用域同名一方切换全局生效）', () => {
  const at = configPage.indexOf('function handleSkillToggle(');
  const body = configPage.slice(at, configPage.indexOf('\n}', at));
  assert.ok(body.includes('showToast('), '开关切换缺 toast 反馈');
  assert.ok(configPage.includes('同名 Skill 跨作用域联动，新会话生效'), '缺联动提示字面');
  assert.ok((configPage.match(/同名 Skill 跨作用域联动，新会话生效/g) ?? []).length === 1, '联动字面应恰 1 次（仅 change handler 内）');
  assert.ok(/store\.config\.skillOverrides = next;/.test(configPage), '写链未整体替换 skillOverrides（跨作用域单键空间回退）');
});

console.log(`\n===== tdd-ui-v2-p6-skill-zcode-verify: ${pass} pass / ${fail} fail =====`);
if (fail > 0) console.log('（RED 阶段：FAIL 项为尚未实施的 P6 改动，实施后应全 PASS）');
process.exit(fail > 0 ? 1 : 0);

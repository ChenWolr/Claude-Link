// tdd-a1-last-edit-inline-verify.ts
// 七项修复回路 点 A1「用户消息编辑钮迁至复制钮左侧同行」（裁决 R6，总计划 §2 L60 / §3 点 A1 L69–85）。
// 行为正本：docs/plans/2026-12-05-seven-items-fix-and-bg-subagent/00-behavior-spec.md §A1；
// 用例正本：02-test-cases.md §A1（A1-01～A1-09，9 条）+ §2 突变 M-A1-1～3。
//
// 用例 ID → check 名对照（每条用例一个具名 check，名称以用例 ID 开头）：
//   A1-01  带时间元信息栏（meta--sent 分支）编辑钮紧邻复制钮左侧同行（DOM 序 + 行内 + 防折行）
//   A1-02  无时间元信息栏（meta--bare 分支）编辑钮紧邻复制钮左侧同行
//   A1-03  编辑钮视觉家族尺寸与复制钮对齐（padding 4px / border / radius-sm / panel-soft / 13px 图标 / hover 同族）
//   A1-04  点击编辑钮 emit('edit') 切编辑态；isBeingEdited 显「正在下方编辑」占位并可 emit('focusComposer')
//   A1-05  相邻复制按钮功能与无障碍标签零回归（:title=copyTitle + @click=copyMessage 门控逐字保留）
//   A1-06  仅末条真实用户消息显编辑钮：v-if 四门控（!exportMode && canEdit && !isBeingEdited && role==='user'）
//          + 上游 canEdit=lastEditableUserMessageId 单槽（MessageList 反向扫描排除 steer/export/bridge）
//   A1-07  极短消息窄气泡不折行：.bubble__meta--sent/--bare 显式 flex-wrap: nowrap + 按钮 flex-shrink:0
//          + meta 行 nowrap + 文本项 ellipsis 收缩（几何像素断言归收尾点 A8-INTEGRATE 隔离 CDP 套件）
//   A1-08  导出/只读/编辑态严格隐藏：编辑钮门控含 !exportMode && canEdit && !isBeingEdited；无 edit-row 残留
//   A1-09  编辑态复原：编辑钮 v-if 含 !isBeingEdited（取消后按钮复位）；占位 v-if 含 isBeingEdited && !exportMode
//
// 分工声明（点指令铁律）：A1-01/02/03/07/09 的真窗像素几何断言（垂直中心差 <=2px、editRect.right <=
// copyRect.left、窄视口不折行）由收尾点 A8-INTEGRATE 的隔离 CDP 套件（--user-data-dir 隔离 profile）
// 承担；本卷按点指令只落「结构/分支/门控/状态」源码级契约（readFileSync 钉形态 + CSS 规则钉）。
//
// 突变对照（02-test-cases.md §2）：
//   M-A1-1 仅改 sent 分支漏 bare 分支 → A1-02 红；
//   M-A1-2 丢失导出/只读隐藏门控 → A1-06/A1-08 红；
//   M-A1-3 meta 行允许 wrap 折行或编辑钮放复制钮右侧 → A1-01/A1-07 红。
// 运行：npx tsx scripts/tdd-a1-last-edit-inline-verify.ts（登记由收尾点 A8-INTEGRATE 统一完成）
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

let pass = 0;
let fail = 0;
function check(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`  ✅ ${name}`); }
  catch (e) { fail++; console.log(`  ❌ ${name} — ${(e as Error).message}`); }
}

const bubbleSrc = readFileSync(join(__dirname, '../src/renderer/components/chat/MessageBubble.vue'), 'utf8');
const listSrc = readFileSync(join(__dirname, '../src/renderer/components/chat/MessageList.vue'), 'utf8');
const tplStart = bubbleSrc.indexOf('<template>');
const tplEnd = bubbleSrc.lastIndexOf('</template>');
const bubbleTpl = bubbleSrc.slice(tplStart, tplEnd);
const styleSrc = bubbleSrc.slice(bubbleSrc.indexOf('<style'));

/** 取 meta--sent 分支整块（首个 </div> 即闭合：行内无嵌套 div）。 */
function sentBlock(): string {
  const start = bubbleTpl.indexOf('class="bubble__meta bubble__meta--sent"');
  assert.ok(start >= 0, '未找到 meta--sent 分支');
  const end = bubbleTpl.indexOf('</div>', start);
  return bubbleTpl.slice(start, end);
}
/** 取 meta--bare 分支整块。 */
function bareBlock(): string {
  const start = bubbleTpl.indexOf('class="bubble__meta bubble__meta--bare"');
  assert.ok(start >= 0, '未找到 meta--bare 分支');
  const end = bubbleTpl.indexOf('</div>', start);
  return bubbleTpl.slice(start, end);
}
/** 剥除 HTML 注释后的模板（注释是文档不是渲染面）。 */
function tplNoComments(): string {
  return bubbleTpl.replace(/<!--[\s\S]*?-->/g, '');
}
/** 剥除 CSS 注释后的样式段。 */
function styleNoComments(): string {
  return styleSrc.replace(/\/\*[\s\S]*?\*\//g, '');
}

console.log('\n=== A1 · 编辑钮同行内联（裁决 R6） ===');

check('A1-01 带时间元信息栏（meta--sent 分支）编辑钮紧邻复制钮左侧同行：分支内 spacer 之后、copy 之前存在 data-testid=message-edit-btn 编辑钮（DOM 序同行，不另起一行）', () => {
  const sent = sentBlock();
  const spacerIdx = sent.indexOf('class="bubble__meta-spacer"');
  const editIdx = sent.indexOf('data-testid="message-edit-btn"');
  const copyIdx = sent.indexOf('class="bubble__copy"');
  assert.ok(spacerIdx >= 0, 'meta--sent 分支缺 bubble__meta-spacer');
  assert.ok(editIdx >= 0, 'meta--sent 分支缺 message-edit-btn 编辑钮（A1-01：带时间分支必须内联）');
  assert.ok(copyIdx >= 0, 'meta--sent 分支缺复制钮');
  assert.ok(
    spacerIdx < editIdx && editIdx < copyIdx,
    `编辑钮必须位于 spacer 之后、copy 之前（spacer=${spacerIdx}, edit=${editIdx}, copy=${copyIdx}）——放右侧或另起一行即红（M-A1-3）`,
  );
  // 编辑钮自身形态：type=button + class bubble__edit + 点击上抛 edit 事件
  // （锚从「按钮开标签」起取，避免 svg 图标段混入段内造成断言歧义。）
  const sentBtnOpen = sent.lastIndexOf('<button', editIdx);
  const btnSeg = sent.slice(sentBtnOpen, copyIdx);
  assert.ok(btnSeg.includes('class="bubble__edit"'), '编辑钮 class 非 bubble__edit');
  assert.ok(btnSeg.includes('type="button"'), '编辑钮缺 type="button"');
  assert.ok(/@click="emit\('edit', message\)"/.test(btnSeg), '编辑钮未绑 @click="emit(\'edit\', message)"（A1-04 点击进编辑态断链）');
  assert.ok(btnSeg.includes('title="编辑并重新发送"'), '编辑钮缺 title="编辑并重新发送"');
  assert.ok(btnSeg.includes('aria-label="编辑并重新发送"'), '编辑钮缺 aria-label="编辑并重新发送"');
  // 编辑钮在 meta--sent 行内 = 与复制钮同一水平行容器（无独立兄弟行包裹）
  assert.ok(!btnSeg.includes('bubble__edit-row'), 'meta--sent 分支内残留 bubble__edit-row 独立行容器');
});

check('A1-02 无时间元信息栏（meta--bare 分支）编辑钮紧邻复制钮左侧同行：bare 分支对称内联（M-A1-1 漏 bare 分支即红）', () => {
  const bare = bareBlock();
  const spacerIdx = bare.indexOf('class="bubble__meta-spacer"');
  const editIdx = bare.indexOf('data-testid="message-edit-btn"');
  const copyIdx = bare.indexOf('class="bubble__copy"');
  assert.ok(spacerIdx >= 0, 'meta--bare 分支缺 bubble__meta-spacer');
  assert.ok(editIdx >= 0, 'meta--bare 分支缺 message-edit-btn 编辑钮（A1-02：createdAt 缺失退化路径不丢按钮）');
  assert.ok(copyIdx >= 0, 'meta--bare 分支缺复制钮');
  assert.ok(
    spacerIdx < editIdx && editIdx < copyIdx,
    `bare 分支编辑钮必须位于 spacer 之后、copy 之前（spacer=${spacerIdx}, edit=${editIdx}, copy=${copyIdx}）`,
  );
  const bareBtnOpen = bare.lastIndexOf('<button', editIdx);
  const btnSeg = bare.slice(bareBtnOpen, copyIdx);
  assert.ok(btnSeg.includes('class="bubble__edit"'), 'bare 分支编辑钮 class 非 bubble__edit');
  assert.ok(/@click="emit\('edit', message\)"/.test(btnSeg), 'bare 分支编辑钮未绑 edit emit');
  // 两分支编辑钮门控一致（同一 v-if 字面——防两分支漂移成不同可见条件）
  const gate = 'v-if="!exportMode && canEdit && !isBeingEdited && message.role === \'user\'"';
  const sentEditIdx = sentBlock().indexOf('data-testid="message-edit-btn"');
  const bareEditIdx = bare.indexOf('data-testid="message-edit-btn"');
  const sentOpen = sentBlock().lastIndexOf('<button', sentEditIdx);
  const bareOpen = bare.lastIndexOf('<button', bareEditIdx);
  const sentTag = sentBlock().slice(sentOpen, sentEditIdx);
  const bareTag = bare.slice(bareOpen, bareEditIdx);
  assert.ok(sentTag.includes(gate), 'sent 分支编辑钮 v-if 门控字面漂移（应四门控严格）');
  assert.ok(bareTag.includes(gate), 'bare 分支编辑钮 v-if 门控字面漂移（应与 sent 分支一致）');
});

check('A1-03 编辑钮视觉家族尺寸与复制钮对齐：.bubble__edit 与 .bubble__copy 同家族（padding 4px / border 1px var(--color-border) / radius var(--radius-sm) / panel-soft 底 / 13px 图标 / hover accent 同族）；仅权威 token', () => {
  const style = styleNoComments();
  const editRule = /(\.bubble__edit\s*\{)([^}]*)\}/.exec(style);
  assert.ok(editRule, '样式缺 .bubble__edit 规则块');
  const edit = editRule![2] ?? '';
  const copyRule = /(\.bubble__copy\s*\{)([^}]*)\}/.exec(style);
  assert.ok(copyRule, '样式缺 .bubble__copy 规则块');
  const copy = copyRule![2] ?? '';
  // 同家族逐项（A1-03：高度差 <=2px 的几何面由 CDP 套件承担；此处钉家族形态同源）
  assert.ok(copy.includes('padding: 4px'), 'copy 基线 padding 4px 漂移（家族锚丢失）');
  assert.ok(edit.includes('padding: 4px'), 'edit 缺 padding: 4px（与 copy 家族不齐）');
  assert.ok(edit.includes('border: 1px solid var(--color-border)'), 'edit 缺 border: 1px solid var(--color-border)');
  assert.ok(edit.includes('border-radius: var(--radius-sm)'), 'edit 缺 border-radius: var(--radius-sm)');
  assert.ok(edit.includes('background: var(--color-panel-soft)'), 'edit 缺 background: var(--color-panel-soft)');
  assert.ok(edit.includes('color: var(--color-text-muted)'), 'edit 缺 color: var(--color-text-muted)');
  assert.ok(edit.includes('flex-shrink: 0'), 'edit 缺 flex-shrink: 0（R6 防挤压）');
  assert.ok(edit.includes('cursor: pointer'), 'edit 缺 cursor: pointer');
  // 图标 13px（copy svg 同族尺寸）
  const editSvg = /\.bubble__edit svg\s*\{([^}]*)\}/.exec(style);
  assert.ok(editSvg, '样式缺 .bubble__edit svg 规则');
  assert.ok(editSvg![1]?.includes('width: 13px') && editSvg![1]?.includes('height: 13px'), 'edit svg 非 13px（copy 图标同族尺寸）');
  // hover 同族（accent 色 + panel-soft 派生底 + border accent 派生）
  const editHover = /\.bubble__edit:hover\s*\{([^}]*)\}/.exec(style);
  assert.ok(editHover, '样式缺 .bubble__edit:hover（悬停反馈同族）');
  assert.ok(editHover![1]?.includes('var(--color-accent-strong)'), 'edit hover 缺 accent-strong 色（copy hover 同族）');
  // 焦点可见态（A1-03 无障碍家族）
  assert.ok(/\.bubble__edit:focus-visible\s*\{[^}]*\}/.test(style), '样式缺 .bubble__edit:focus-visible');
  // token 纪律：整文件零未定义/非权威 token（撞 tdd-last-message-edit-recall P7-E⑨ 三钉 token 同口径）
  assert.ok(!bubbleSrc.includes('--color-surface'), '残留非权威 token --color-surface');
  assert.ok(!bubbleSrc.includes('--color-text-secondary'), '残留非权威 token --color-text-secondary');
  assert.ok(!bubbleSrc.includes('--color-text-primary'), '残留非权威 token --color-text-primary');
  // 硬编码色值禁令：.bubble__edit 规则块零 hex
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(edit), '.bubble__edit 规则块残留 hex 硬编码色值');
  // 带兜底回退值的 var() 不算家族形态（copy 无兜底写法）：edit 底色必须纯 token 引用
  assert.ok(!/var\(--color-panel-soft,/.test(editRule![2] ?? ''), 'edit 底色带兜底字面（应纯 var(--color-panel-soft) 与 copy 同源）');
});

check('A1-04 点击编辑钮切编辑态 + isBeingEdited 显「正在下方编辑」占位可回焦输入框：edit emit 在位、editing-below-hint 保留且 @click 绑 focusComposer', () => {
  const tpl = tplNoComments();
  assert.ok(bubbleSrc.includes("edit: [message: RenderableMessage]"), 'emits 缺 edit 事件声明（点击编辑钮断链）');
  assert.ok(bubbleSrc.includes("focusComposer: []"), 'emits 缺 focusComposer 事件声明');
  assert.ok(tpl.includes('data-testid="editing-below-hint"'), '编辑态占位 editing-below-hint 丢失（A1-04②）');
  assert.ok(tpl.includes('正在下方编辑'), '占位文案「正在下方编辑」丢失');
  assert.ok(/@click="emit\('focusComposer'\)"/.test(tpl), '占位未绑 @click="emit(\'focusComposer\')"（点击回焦输入框断链）');
  const hintIdx = tpl.indexOf('data-testid="editing-below-hint"');
  const hintOpen = tpl.lastIndexOf('<button', hintIdx);
  const hintTag = tpl.slice(hintOpen, hintIdx);
  assert.ok(hintTag.includes('v-if="isBeingEdited && !exportMode"'), '占位 v-if 门控漂移（应 isBeingEdited && !exportMode）');
});

check('A1-05 相邻复制按钮功能与无障碍标签零回归：各分支复制钮 :title="copyTitle" + @click="copyMessage" + 门控逐字保留（重排不误删标签/不误触编辑）', () => {
  const tpl = tplNoComments();
  const copyGate = "v-if=\"!exportMode && (message.role === 'user' || message.role === 'assistant')\"";
  // sent / 中断 / 耗时三分支复制钮带门控 + title + click（bare 分支 v-else-if 承载门控，按钮自身无 v-if）
  const sent = sentBlock();
  const bare = bareBlock();
  const interruptedStart = tpl.indexOf('data-testid="bubble-meta-interrupted"');
  const interruptedEnd = tpl.indexOf('</div>', interruptedStart);
  const interrupted = tpl.slice(interruptedStart, interruptedEnd);
  const normalStart = tpl.indexOf('v-else-if="message.durationMs || message.endedAt" class="bubble__meta"');
  const normalEnd = tpl.indexOf('</div>', normalStart);
  const normal = tpl.slice(normalStart, normalEnd);
  for (const [name, block] of [['sent', sent], ['bare', bare], ['interrupted', interrupted], ['normal', normal]] as const) {
    assert.ok(block.includes(':title="copyTitle"'), `${name} 分支复制钮 :title="copyTitle" 丢失（无障碍标签回归）`);
    assert.ok(block.includes('@click="copyMessage"'), `${name} 分支复制钮 @click="copyMessage" 丢失`);
    assert.ok(block.includes('class="bubble__copy"'), `${name} 分支复制钮 class 丢失`);
  }
  assert.ok(sent.includes(copyGate), 'sent 分支复制钮门控漂移');
  assert.ok(interrupted.includes(copyGate), '中断分支复制钮门控漂移');
  assert.ok(normal.includes(copyGate), '正常分支复制钮门控漂移');
  const tplNorm = tplNoComments().replace(/\r\n/g, '\n');
  assert.ok(
    tplNorm.includes('v-else-if="!exportMode && (message.role === \'user\' || message.role === \'assistant\')" class="bubble__meta bubble__meta--bare"'),
    'bare 分支行级门控漂移（复制钮可见性由此承载）',
  );
  // 编辑钮不得混入复制钮交互面：copyMessage 单点、编辑钮 emit('edit') 分离（点击复制不误触编辑）
  assert.ok(/function copyMessage\(\)/.test(bubbleSrc) || /async function copyMessage\(\)/.test(bubbleSrc), 'copyMessage 函数丢失');
});

check('A1-06 仅末条真实用户消息显编辑钮且零空白占位：编辑钮四门控字面（!exportMode && canEdit && !isBeingEdited && role===\'user\'）+ 上游 canEdit=lastEditableUserMessageId 单槽（排除 steer/export/bridge）', () => {
  const tpl = tplNoComments();
  // 恰两处内联编辑钮（sent + bare），编辑钮 v-if 全量收集仅此两处（历史早期消息气泡 canEdit=false 不渲染）
  const editBtnCount = [...tpl.matchAll(/data-testid="message-edit-btn"/g)].length;
  assert.equal(editBtnCount, 2, `编辑钮应恰在 sent+bare 两分支共 2 处（实际 ${editBtnCount}——四处漂移或丢失）`);
  const gates = [...tpl.matchAll(/v-if="([^"]*)"[\s\S]{0,120}?data-testid="message-edit-btn"/g)].map((m) => m[1] ?? '');
  assert.equal(gates.length, 2, `编辑钮 v-if 收集数 ${gates.length} ≠ 2`);
  for (const g of gates) {
    assert.equal(
      g,
      "!exportMode && canEdit && !isBeingEdited && message.role === 'user'",
      `编辑钮门控漂移「${g}」（M-A1-2：丢门控即红）`,
    );
  }
  // 上游单槽判定（MessageList）：canEdit 绑定 lastEditableUserMessageId，排除 steer / exportMode / bridgeLocked
  assert.match(listSrc, /:can-edit="item\.message\.id === lastEditableUserMessageId"/, 'MessageList 未把 canEdit 绑到 lastEditableUserMessageId 单槽');
  const scanIdx = listSrc.indexOf('lastEditableUserMessageId');
  const scanSeg = listSrc.slice(scanIdx, scanIdx + 900);
  assert.match(scanSeg, /user:steer/, 'canEdit 上游未排除 user:steer（steer 消息显编辑钮回归）');
  assert.match(scanSeg, /exportMode/, 'canEdit 上游未排除 exportMode');
  assert.match(scanSeg, /bridgeLocked/, 'canEdit 上游未排除 bridgeLocked（IM 桥接只读回归）');
});

check('A1-07 极短消息窄气泡不折行（裁决 R6）：.bubble__meta--sent 与 .bubble__meta--bare 显式 flex-wrap: nowrap + 编辑钮 flex-shrink:0 + meta 行 white-space: nowrap + 文本项 ellipsis 收缩承载（真窗像素几何归 A8-INTEGRATE CDP 套件）', () => {
  const style = styleNoComments();
  // 两条分支行显式 nowrap（M-A1-3：允许 wrap 折行即红）
  const sentRule = /\.bubble__meta--sent\s*\{([^}]*)\}/.exec(style);
  assert.ok(sentRule, '样式缺 .bubble__meta--sent 规则块（防折行约束落点）');
  assert.ok(sentRule![1]?.includes('flex-wrap: nowrap'), '.bubble__meta--sent 缺显式 flex-wrap: nowrap（R6：短气泡折行即红）');
  const bareRule = /\.bubble__meta--bare\s*\{([^}]*)\}/.exec(style);
  assert.ok(bareRule, '样式缺 .bubble__meta--bare 规则块');
  assert.ok(bareRule![1]?.includes('flex-wrap: nowrap'), '.bubble__meta--bare 缺显式 flex-wrap: nowrap（R6）');
  // 基线行 nowrap + 收缩省略（时间文本 min-width:0 + ellipsis，给按钮让位）
  const metaRule = /\.bubble__meta\s*\{([^}]*)\}/.exec(style);
  assert.ok(metaRule, '样式缺 .bubble__meta 基线规则');
  assert.ok(metaRule![1]?.includes('white-space: nowrap'), '.bubble__meta 缺 white-space: nowrap');
  assert.ok(metaRule![1]?.includes('gap: 5px'), '.bubble__meta gap 漂移（间距由 gap 承载）');
  const shrinkRule = /\.bubble__meta-duration,\s*\n\.bubble__meta-end,\s*\n\.bubble__meta-interrupted,\s*\n\.bubble__meta-stamp\s*\{([^}]*)\}/.exec(style);
  assert.ok(shrinkRule, '文本项收缩省略组规则漂移');
  assert.ok(shrinkRule![1]?.includes('min-width: 0') && shrinkRule![1]?.includes('text-overflow: ellipsis'), '文本项缺 min-width:0 + ellipsis（短气泡时按钮被挤出）');
  // 编辑钮防挤压（A1-03 已钉 flex-shrink，此处按 R6 口径再钉一次整链）
  const editRule = /\.bubble__edit\s*\{([^}]*)\}/.exec(style);
  assert.ok(editRule![1]?.includes('flex-shrink: 0'), '.bubble__edit 缺 flex-shrink: 0（R6 防挤压链）');
  const copyRule = /\.bubble__copy\s*\{([^}]*)\}/.exec(style);
  assert.ok(copyRule![1]?.includes('flex: none'), '.bubble__copy 缺 flex: none（R6 防挤压链）');
});

check('A1-08 导出/只读/IM 桥接严格隐藏编辑钮且无空占位：门控含 !exportMode（M-A1-2）；独立行容器 .bubble__edit-row DOM+CSS 彻底移除', () => {
  const tpl = tplNoComments();
  assert.ok(!tpl.includes('bubble__edit-row'), '模板残留 .bubble__edit-row 独立行容器（A1-08：零空白占位）');
  const style = styleNoComments();
  assert.ok(!style.includes('.bubble__edit-row'), '样式残留 .bubble__edit-row 规则块');
  assert.ok(!bubbleSrc.includes('bubble__edit-row'), '全文件残留 bubble__edit-row 字面');
  // 门控在位（A1-06 已验字面，此处钉 exportMode 隐藏语义 + 无条件渲染兜底）
  assert.ok(tpl.includes('data-testid="message-edit-btn"'), '编辑钮丢失无从验门控');
  // 导出形态：两分支编辑钮门控均含 !exportMode 前缀（A1-06 已比字面，此处负向钉恒真写法）
  const gates = [...tpl.matchAll(/v-if="([^"]*)"[\s\S]{0,120}?data-testid="message-edit-btn"/g)].map((m) => m[1] ?? '');
  for (const g of gates) assert.ok(g.includes('!exportMode'), `编辑钮门控「${g}」缺 !exportMode（导出长图漏钮）`);
  // IM 桥接只读经 canEdit=false 上游隐藏（MessageList bridgeLocked 排除，A1-06 已钉）；此处钉 MessageBubble 无桥接旁路渲染面
  assert.ok(!/data-testid="message-edit-btn"[\s\S]{0,200}v-else/.test(tpl), '编辑钮出现无条件/else 兜底渲染形态（只读漏钮面）');
});

check('A1-09 编辑态复原与同行布局：编辑钮 v-if 含 !isBeingEdited（取消后复位）；编辑态中占位替代按钮、不破 meta 行；无双按钮残留形态', () => {
  const tpl = tplNoComments();
  const gates = [...tpl.matchAll(/v-if="([^"]*)"[\s\S]{0,120}?data-testid="message-edit-btn"/g)].map((m) => m[1] ?? '');
  for (const g of gates) assert.ok(g.includes('!isBeingEdited'), `编辑钮门控「${g}」缺 !isBeingEdited（编辑态中双钮/残钮）`);
  // 编辑态中按钮隐藏 = 占位唯一渲染（isBeingEdited 时 edit 钮不渲染，hint 渲染——互斥状态机）
  const hintIdx = tpl.indexOf('data-testid="editing-below-hint"');
  const hintOpen = tpl.lastIndexOf('<button', hintIdx);
  const hintTag = tpl.slice(hintOpen, hintIdx);
  assert.ok(hintTag.includes('v-if="isBeingEdited && !exportMode"'), '占位门控漂移（编辑态应显占位）');
  // 占位位于气泡内（meta 行兄弟），不挤进 meta 行 flex（编辑态不破同行布局）
  const sentStart = tpl.indexOf('class="bubble__meta bubble__meta--sent"');
  assert.ok(hintIdx > sentStart, '占位应在 meta 行之后（气泡内兄弟块，不挤进 meta flex 行）');
});

console.log('\n=== A1 · 既有契约钉零回归（本点护栏） ===');

check('A1-G1 单根 .bubble-wrap 根元素 + user-bubble-wrap testid 保留（user-message-time / user-timestamp-below-bubble 护栏：保持单根）', () => {
  const tplBody = bubbleTpl
    .slice(bubbleTpl.indexOf('<template>') + '<template>'.length)
    .replace(/<!--[\s\S]*?-->/g, '');
  assert.match(
    tplBody,
    /^\s*<div :class="\['bubble-wrap', `bubble-wrap--\$\{message\.role\}`\]"/,
    '模板根元素应为单根 bubble-wrap（多根 fragment 丢 fallthrough）',
  );
  assert.ok(bubbleTpl.includes("'user-bubble-wrap'"), 'user-bubble-wrap testid 丢失');
});

check('A1-G2 meta--sent 行时钟 SVG + 「你 · 发送于」+ stamp 两段 + 行门控逐字保留（user-message-time P3-T5 / user-timestamp T5-B2/T5-F 护栏：时钟 SVG 与门控不动）', () => {
  const sent = sentBlock();
  const svgIdx = sent.indexOf('<svg');
  const textIdx = sent.indexOf('你 · 发送于');
  assert.ok(svgIdx >= 0 && textIdx > svgIdx, '时钟 svg 或「你 · 发送于」形态漂移');
  assert.ok(sent.includes('class="bubble__meta-clock"'), '时钟类丢失');
  assert.ok(sent.includes('M12 7v5l3.5 2'), '时钟 path 同形丢失');
  assert.ok(sent.includes('class="bubble__meta-stamp"'), 'stamp 时间段丢失');
  assert.match(
    bubbleTpl,
    /<div v-else-if="message\.role === 'user' && sentAtText" class="bubble__meta bubble__meta--sent">/,
    'meta--sent 行 v-else-if 门控漂移（不得附加条件）',
  );
});

check('A1-G3 meta 链分支序与门控字面零回归（c-chat-stream C2-4 同源）：中断 v-if 唯一 + meta--sent 居中 + 耗时行 + bare 行收尾', () => {
  const tpl = tplNoComments();
  const metaVifs = [...tpl.matchAll(/v-else-if="([^"]*)" class="bubble__meta"/g)].map((m) => m[1] ?? '');
  assert.deepStrictEqual(metaVifs, ['message.durationMs || message.endedAt'], 'meta 链 v-else-if 门控漂移');
  const metaInterrupt = [...tpl.matchAll(/(?<!-)v-if="([^"]*)" class="bubble__meta"/g)].map((m) => m[1] ?? '');
  assert.deepStrictEqual(metaInterrupt, ['interruptedVisible'], '中断分支门控漂移');
  const interruptIdx = tpl.indexOf('v-if="interruptedVisible" class="bubble__meta"');
  const sentIdx = tpl.indexOf('class="bubble__meta bubble__meta--sent"');
  const normalIdx = tpl.indexOf('v-else-if="message.durationMs || message.endedAt" class="bubble__meta"');
  const bareIdx = tpl.indexOf('class="bubble__meta bubble__meta--bare"');
  assert.ok(interruptIdx > 0 && sentIdx > interruptIdx && normalIdx > sentIdx && bareIdx > normalIdx, 'meta 链分支序漂移');
});

check('A1-G4 last-message-edit-recall P7-D② 面零回归：message-edit-btn / editing-below-hint / canEdit / isBeingEdited / focusComposer emit 全在位', () => {
  assert.ok(bubbleSrc.includes('data-testid="message-edit-btn"'), '缺 message-edit-btn');
  assert.ok(bubbleSrc.includes('data-testid="editing-below-hint"'), '缺 editing-below-hint');
  assert.ok(bubbleSrc.includes('正在下方编辑'), '缺占位文案');
  assert.ok(/emit\(['"]focusComposer['"]\)/.test(bubbleSrc), '缺 focusComposer emit');
  assert.ok(bubbleSrc.includes('canEdit'), '缺 canEdit prop');
  assert.ok(bubbleSrc.includes('isBeingEdited'), '缺 isBeingEdited prop');
  // token 纪律（P7-E⑨ 同口径）：本文件零非权威 token
  assert.ok(!bubbleSrc.includes('--color-surface'), '残留 --color-surface');
  assert.ok(!bubbleSrc.includes('--color-text-secondary'), '残留 --color-text-secondary');
  assert.ok(!bubbleSrc.includes('--color-text-primary'), '残留 --color-text-primary');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);

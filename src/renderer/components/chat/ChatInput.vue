<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue';
import { parseSlashInvocation, filterRenderableCommands } from '../../../shared/command-routing';
import { filterMenuCommandsBySkillOverrides } from '../../../shared/command-filter';
import type { SdkCommand, CommandSnapshotStatus } from '../../../shared/types/command';
import { useCommandStore } from '../../stores/command-store';
import { useConfigStore } from '../../stores/config-store';
import { useSessionStore } from '../../stores/session-store';

// 受控输入：modelValue 由父组件（草稿 store）持有；附件-only 也允许发送。
// 拖放/粘贴由 ChatPage 在 .chat-page 容器统一处理（不依赖 textarea 焦点、落点更大）。
const props = defineProps<{
  disabled?: boolean;
  modelValue: string;
  hasAttachments?: boolean;
  // 原生 Slash Commands：由父组件从 command-store 传入当前会话的 SDK 动态命令列表与状态。
  commands?: SdkCommand[];
  commandStatus?: CommandSnapshotStatus;
  commandError?: string;
  // P4b（方案 C 内卡底栏）：sending 槽位信号为真时隐藏发送钮——由父组件经 #footer-right
  // 插槽挂入的中断钮（U2 起 = AbortHoldButton）原地接管同一 34×34 槽位；两钮严格互斥。
  // U2：hideSend 改由 ChatPage 的 showAbortControl（primaryAction === 'abort'）驱动。
  hideSend?: boolean;
  // U2（2026-11-30）：队列运行中草稿非空（primaryAction === 'enqueue'）时为 true——
  // 发送钮 title 切「加入队列（Enter）」提示（点击/Enter 提交入队，语义随主进程路由）。
  enqueueMode?: boolean;
  // P4（2026-12-01 五项增强）：队列未亮且前台运行中（路由 steer）时为 true——发送钮 title
  // 切「中途引导（Enter）」提示（P5 CHAT_STEER 通道语义；enqueueMode 优先）。
  steerMode?: boolean;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: string];
  send: [];
}>();

const showSlashMenu = ref(false);
const selectedSlashIndex = ref(0);
const wrapperRef = ref<HTMLElement | null>(null);
const textareaRef = ref<HTMLTextAreaElement | null>(null);
const slashMenuRef = ref<HTMLElement | null>(null);

// 动态命令菜单：数据源来自父组件传入的当前会话 SDK 命令（command-store active snapshot），
// 不再依赖静态 SLASH_COMMANDS。仅 / 开头且无参数时联想命令名；alias 与 canonical 都参与匹配。
const COMMANDS_PAGE_SIZE = 5;
const loadedCommandCount = ref(COMMANDS_PAGE_SIZE);

// B-5（review 2026-09-18 §3-2）：'/' 菜单对 user-skill 类命令按 skill 禁用配置过滤（展示面收口：
// 引擎 supportedCommands 不经 skillOverrides 过滤，Phase 0-1 实证键入有引擎本地拦截，菜单展示
// 是最后残面）。过滤取值与注入链同源：暂态会话（含无会话的未探测态）读全局现值
//（config.skillOverrides，与 command-store load/applyGlobalFallback 一致）；已物化会话读该会话
// 创建时钉住值（Session.skillOverrides，与 buildClaudeLinkSettingsBlock 引擎注入同源）。
const menuSkillOverrides = computed<Record<string, 'off'> | null>(() => {
  const session = useSessionStore().activeSession;
  if (!session || session.transient) return useConfigStore().config.skillOverrides ?? null;
  return session.skillOverrides ?? null;
});

// R-1（review 2026-09-18 验收 §3）：fm≠dir 的用户级 skill 开关键=目录名（引擎口径）——菜单过滤
// 需 fm 名→目录名解析。映射与 ConfigPage 现查同源（commandStore.userSkillDirNames，进过 Skill
// 页才有值）；空映射（未进过 Skill 页/无用户级 skill）归一 null → 过滤回退 slash 名口径
//（fm==dir 公共形态同键；fm≠dir 且映射不可得的残面由引擎键入本地拦截兜底，登记已知限制）。
const menuSkillNameToDir = computed<Record<string, string> | null>(() => {
  const m = useCommandStore().userSkillDirNames;
  return m && Object.keys(m).length > 0 ? m : null;
});

const matchingCommands = computed<SdkCommand[]>(() => {
  const parsed = parseSlashInvocation(props.modelValue);
  if (parsed.kind !== 'slash' || parsed.argumentsText.length > 0) return [];
  const q = parsed.commandName.toLowerCase();
  const cmds = filterMenuCommandsBySkillOverrides(filterRenderableCommands(props.commands ?? []), menuSkillOverrides.value, menuSkillNameToDir.value);
  return q
    ? cmds.filter(
        (c) =>
          c.name.toLowerCase().startsWith(q) ||
          c.aliases.some((alias) => alias.toLowerCase().startsWith(q)),
      )
    : cmds;
});

// Task 8：命令来源徽章文案——区分 builtin / 用户 Skill / 项目 / 插件，不让「source=sdk」被误读为官方 builtin。
// unknown 不出现在菜单（availability=unknown 被 filterRenderableCommands 过滤），其计数由 unknownCount 单独展示。
const ORIGIN_LABELS: Record<string, string> = {
  builtin: 'Claude Code 内置',
  'user-skill': '用户 Skill',
  project: '项目命令',
  plugin: '插件命令',
};
function originLabel(origin: string): string {
  return ORIGIN_LABELS[origin] ?? '';
}
// 来源未知/隐藏命令计数（从完整 props.commands 派生，不经菜单过滤）——让 unknown 作为可见差异状态
// （计划：unknown 不得当 builtin 完成）。hidden 是 removed/internal，菜单不展示但计数可见。
const unknownCount = computed(() => (props.commands ?? []).filter((c) => c.origin === 'unknown').length);
const hiddenCount = computed(() => (props.commands ?? []).filter((c) => c.availability === 'hidden').length);

const visibleCommands = computed(() => matchingCommands.value.slice(0, loadedCommandCount.value));
const hasMoreCommands = computed(() => loadedCommandCount.value < matchingCommands.value.length);

// 分页重置：输入变化或菜单重新打开时回到第一页，并复位选中索引。
function resetCommandPagination(): void {
  loadedCommandCount.value = COMMANDS_PAGE_SIZE;
  selectedSlashIndex.value = 0;
}

// 触底/跨页时追加下一页（每页 5 项），并以完整匹配结果长度封顶，不发起 IPC、不改命令 store。
function loadNextCommandPage(): void {
  if (!hasMoreCommands.value) return;
  loadedCommandCount.value = Math.min(
    loadedCommandCount.value + COMMANDS_PAGE_SIZE,
    matchingCommands.value.length,
  );
}

// 键盘跨页后把新选中项滚入菜单可视区域（block:'nearest' 不强制整体滚动）。
function ensureSelectedCommandVisible(): void {
  nextTick(() => {
    const menu = slashMenuRef.value;
    const item = menu?.querySelector<HTMLElement>('.slash-menu__item.active');
    item?.scrollIntoView({ block: 'nearest' });
  });
}

// 菜单滚动触底（容差 8px）时追加下一页；不一次性把完整结果复制到模板。
function handleSlashMenuScroll(e: Event): void {
  const menu = e.currentTarget as HTMLElement;
  if (menu.scrollTop + menu.clientHeight >= menu.scrollHeight - 8) {
    loadNextCommandPage();
  }
}

// 鼠标悬停与键盘选中保持同步，避免悬停高亮和回车选中不一致。
function hoverCommand(i: number) {
  selectedSlashIndex.value = i;
}

function handleKeydown(e: KeyboardEvent): void {
  if (showSlashMenu.value && visibleCommands.value.length > 0) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const lastVisibleIndex = visibleCommands.value.length - 1;
      if (selectedSlashIndex.value < lastVisibleIndex) {
        selectedSlashIndex.value += 1;
      } else if (hasMoreCommands.value) {
        const previousCount = loadedCommandCount.value;
        loadNextCommandPage();
        selectedSlashIndex.value = previousCount;
      }
      ensureSelectedCommandVisible();
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      // 已到首项则保持不动（与 ↓ 到末项不循环对称）；从后续页首项返回上一页末项
      // 由 selectedSlashIndex > 0 的简单 -1 自然完成（如索引 5 → 4 即上一页末项）。
      if (selectedSlashIndex.value > 0) {
        selectedSlashIndex.value -= 1;
      }
      ensureSelectedCommandVisible();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      // N3：IME 组词确认回车（isComposing）不是选中命令的意图，忽略。
      if (e.isComposing) return;
      e.preventDefault();
      selectSlashCommand(visibleCommands.value[selectedSlashIndex.value]);
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      showSlashMenu.value = false;
      resetCommandPagination();
      return;
    }
  }

  if (e.key === 'Enter' && !e.shiftKey) {
    // N3：IME 组词确认回车（isComposing）不是发送意图——否则会把半成品草稿误发出去。
    if (e.isComposing) return;
    e.preventDefault();
    submit();
  }
}

// 菜单选择：插入 canonical 命令 /name（SDK name 不带斜杠，需补 /）。用户手写 alias 不经此路径，原样保留。
// hb10-CMD-08：含空格命令名点击时不自动补全完整名（空格会被解析为命令名+参数，误导），
// 仅插入按空白切分的首段、其余需手动输入；菜单项标注「（含空格，需手动输入）」。parseSlashInvocation 不动。
// hb13-v A2：空格判别必须用正则字面量 /\s/——旧实现经字符串构造空白正则时转义丢失
//（'\s' 即字母 s），实为 /s/：含字母 s 的命令名被误判「含空格」，split(/s+/) 按字母 s
// 切分致选择后插入截断（status → "/ "）。
function selectSlashCommand(cmd: SdkCommand): void {
  if (/\s/.test(cmd.name)) {
    emit('update:modelValue', `/${cmd.name.split(/\s+/)[0]} `);
  } else {
    emit('update:modelValue', `/${cmd.name} `);
  }
  showSlashMenu.value = false;
  resetCommandPagination();
  // E4③：键盘/点击选中插入命令后焦点回 textarea（原型 input.focus() 收编，03-doc D3-22⑥）。
  // nextTick 等 :value 绑定写入 DOM 后再把光标钉在末尾（含尾随空格）；键盘路径焦点本在
  // textarea，nextTick focus 为幂等无害。函数头与上方逻辑零触碰（n3-ime 以本函数头为切片边界）。
  // typeof 守卫：hb10-CMD-08 ⑥b 行为级 harness 把本函数体切进 vm 实调（deps 只供
  // emit/showSlashMenu/resetCommandPagination），typeof 对未声明标识符安全返回 'undefined'
  // 不抛 ReferenceError；组件内 nextTick 为静态 import 恒为 function，守卫恒真语义不变。
  if (typeof nextTick === 'function') {
    void nextTick(() => {
      const ta = textareaRef.value;
      if (!ta) return;
      const pos = ta.value.length;
      ta.focus();
      ta.setSelectionRange(pos, pos);
    });
  }
}

function handleInput(e: Event): void {
  const value = (e.target as HTMLTextAreaElement).value;
  emit('update:modelValue', value);
  // 菜单：仅 / 开头且无参数（参数输入阶段关闭联想）。loading/empty 仍显示状态提示。
  const parsed = parseSlashInvocation(value);
  showSlashMenu.value = parsed.kind === 'slash' && parsed.argumentsText.length === 0;
  // N11：菜单打开路径触发命令快照重拉——P2-14 stale 比对 / P3-4 degraded 重试都在主进程
  // COMMANDS_GET 处理器内，用户「留在会话内重开 `/` 菜单」是它们的唯一用户层入口。
  // 经 1.5s 去抖（与 command-source-watcher 同款节流时长）；菜单关闭即取消，既有
  // 会话生命周期三处 load 调用点行为不变。
  if (showSlashMenu.value) {
    scheduleMenuCommandsRefresh();
  } else {
    cancelMenuCommandsRefresh();
  }
  resetCommandPagination();
}

// N11：菜单打开期间的命令快照去抖刷新（1.5s 内连续输入只拉一次，停止输入 1.5s 后触发）。
const MENU_COMMANDS_REFRESH_DEBOUNCE_MS = 1500;
let menuRefreshTimer: number | null = null;

function scheduleMenuCommandsRefresh(): void {
  if (menuRefreshTimer !== null) clearTimeout(menuRefreshTimer);
  menuRefreshTimer = window.setTimeout(() => {
    menuRefreshTimer = null;
    const session = useSessionStore().activeSession;
    if (!session) return;
    void useCommandStore().load(session.id);
  }, MENU_COMMANDS_REFRESH_DEBOUNCE_MS);
}

function cancelMenuCommandsRefresh(): void {
  if (menuRefreshTimer !== null) {
    clearTimeout(menuRefreshTimer);
    menuRefreshTimer = null;
  }
}

// 输入框自适应高度：随内容增高，最多约 4 行（CSS max-height 封顶），超出则内部滚动。
// 模式参考 openhanako FloatingInput——先置 auto 再读 scrollHeight，由 max-height + overflow-y 兜底。
// 覆盖键盘输入、斜杠命令注入、发送后清空、窗口缩放（换行重排）等所有高度变化路径。
function autoResize(): void {
  const el = textareaRef.value;
  if (!el) return;
  el.style.height = 'auto';
  // border-box 全局生效（main.css `* { box-sizing: border-box }`）而 scrollHeight 不含上下
  // 边框（各 1px）：直接回填 scrollHeight 会让 clientHeight = scrollHeight − 2，恒差 2px
  // → 1~2 行即出竖向滚动条。补偿 = 加回两边框 + 1px（+1 覆盖 small/large 字号档小数行高
  // 18.375/23.625px 的 scrollHeight 取整下偏，保证整行容纳时不亏）。
  const cs = window.getComputedStyle(el);
  const vertBorder = parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
  el.style.height = `${el.scrollHeight + vertBorder + 1}px`;
}

// flush:'post' 确保 DOM 已反映最新 modelValue，scrollHeight 读数准确。
watch(() => props.modelValue, () => autoResize(), { flush: 'post' });

// 命令数据源变化（commands_changed 全量替换 / re-probe）时回到第一页：
// 否则旧 selectedSlashIndex 可能越过变短后的 visibleCommands 末端，
// Enter 选中 undefined → `/${cmd.name}` 崩溃。输入变化由 handleInput 单独 reset。
watch(() => props.commands, () => {
  resetCommandPagination();
});

// 发送：文字或附件至少一项即可（附件-only）。不清 modelValue——由父组件在主进程接受后清空草稿。
function submit(): void {
  if (props.disabled) return;
  if (!props.modelValue.trim() && !props.hasAttachments) return;
  emit('send');
}

// 父组件（ChatPage）粘贴混合剪贴板时调用：图片进附件后，把同一次 paste 的文字插入当前选区。
// 不能让图片处理器 preventDefault() 后吞掉文字。插入后恢复光标到插入末尾并重算高度。
function insertTextAtSelection(text: string): void {
  if (!text) return;
  const el = textareaRef.value;
  const value = props.modelValue;
  const start = el?.selectionStart ?? value.length;
  const end = el?.selectionEnd ?? value.length;
  const next = value.slice(0, start) + text + value.slice(end);
  emit('update:modelValue', next);
  const pos = start + text.length;
  nextTick(() => {
    const ta = textareaRef.value;
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(pos, pos);
    autoResize();
  });
}

// P7 复用面（P4 defineExpose 扩展）：把焦点交回 textarea（如编辑条「取消编辑」后回焦）。
// 聚焦后把光标钉在文末（与 selectSlashCommand/insertTextAtSelection 同一收尾形态）。
function focus(): void {
  const ta = textareaRef.value;
  if (!ta) return;
  ta.focus();
  const pos = ta.value.length;
  ta.setSelectionRange(pos, pos);
}

defineExpose({ insertTextAtSelection, focus });

function handleClickOutside(event: MouseEvent) {
  if (showSlashMenu.value && wrapperRef.value && !wrapperRef.value.contains(event.target as Node)) {
    showSlashMenu.value = false;
    resetCommandPagination();
  }
}

onMounted(() => {
  document.addEventListener('click', handleClickOutside);
  window.addEventListener('resize', autoResize);
  // 首次挂载若已恢复非空多行草稿（watch 非 immediate 不会触发），主动撑高一次。
  autoResize();
});

onUnmounted(() => {
  document.removeEventListener('click', handleClickOutside);
  window.removeEventListener('resize', autoResize);
  cancelMenuCommandsRefresh();
});
</script>

<template>
  <div ref="wrapperRef" class="chat-input-wrapper">
    <!-- E4（slate-ui-completion-1108-1428）：斜杠菜单 desc 渲染 + listbox 三件套 + 选中回焦。
         裁决 E-C3：role="listbox" 挂内层容器 .slash-menu__list——status/hint/provenance 不是
         option，放容器外侧才满足 ARIA；外层 .slash-menu 保持滚动容器（max-height 预算 +
         @scroll 触底 + ChatPage escConsumerOpen '.slash-menu' 探测类名均零触碰）。
         项 id="slash-opt-{i}" 与容器 :aria-activedescendant 同源 selectedSlashIndex
         （hoverCommand 写同一 ref → aria 跟随悬停）。testid/data-command/origin 徽章/含空格
         注记逐字保留（cdp-commands-e2e 与 regression-tests 依赖）。 -->
    <div
      v-if="showSlashMenu"
      ref="slashMenuRef"
      class="slash-menu"
      data-testid="slash-menu"
      @scroll="handleSlashMenuScroll"
    >
      <div
        class="slash-menu__list"
        role="listbox"
        :aria-activedescendant="`slash-opt-${selectedSlashIndex}`"
        aria-label="斜杠命令联想"
      >
        <div
          v-for="(cmd, i) in visibleCommands"
          :key="cmd.name"
          :id="`slash-opt-${i}`"
          role="option"
          :aria-selected="i === selectedSlashIndex"
          :class="['slash-menu__item', { active: i === selectedSlashIndex }]"
          data-testid="slash-menu-item"
          :data-command="cmd.name"
          @click="selectSlashCommand(cmd)"
          @mouseenter="hoverCommand(i)"
        >
          <span class="slash-menu__row">
            <span class="slash-menu__name">/{{ cmd.name }}</span>
            <span v-if="/\s/.test(cmd.name)" class="slash-menu__name" title="命令名含空格，点击仅插入首段，需手动输入完整名">（含空格，需手动输入）</span>
            <span
              v-if="originLabel(cmd.origin)"
              class="slash-menu__origin"
              data-testid="slash-menu-origin"
              :data-origin="cmd.origin"
            >{{ originLabel(cmd.origin) }}</span>
          </span>
          <span v-if="cmd.description" class="slash-menu__desc">{{ cmd.description }}</span>
        </div>
      </div>
      <div v-if="matchingCommands.length === 0" class="slash-menu__status">
        <span v-if="commandStatus === 'loading'">正在读取 Claude Code 命令…</span>
        <span v-else-if="commandStatus === 'error' || commandStatus === 'degraded'">{{ commandError || '命令读取异常，可继续输入或发送' }}</span>
        <span v-else>当前会话没有可用 Slash Command（仍可直接输入发送）</span>
      </div>
      <div v-else-if="commandStatus === 'stale'" class="slash-menu__hint">可能不是最新</div>
      <div v-if="unknownCount > 0 || hiddenCount > 0" class="slash-menu__provenance">
        <span v-if="unknownCount > 0">{{ unknownCount }} 个命令来源未知（待分类，未作为内置命令验证）</span>
        <span v-if="unknownCount > 0 && hiddenCount > 0">·</span>
        <span v-if="hiddenCount > 0">{{ hiddenCount }} 个隐藏命令（已移除/内部）</span>
      </div>
    </div>
    <div class="chat-input">
      <textarea
        ref="textareaRef"
        :value="modelValue"
        :disabled="disabled"
        data-testid="chat-input-textarea"
        placeholder="输入消息；输入 / 调用命令或技能（Shift+Enter 换行）"
        rows="1"
        @keydown="handleKeydown"
        @input="handleInput"
      />
    </div>
    <!-- P4b（方案 C 内卡底栏 c-bar 1:1）：footer 双插槽——footer-left 由 ChatPage 注入
         SessionToolbar（左组 附件/权限/上下文 + 右组 模型思考联合胶囊），footer-right 由
         ChatPage 注入 AbortHoldButton（U2 起 sending 中断钮），发送钮居底栏最右。
         U2（2026-11-30）：footer-right 锁定为恒定 34×34px 单一动作槽——hideSend
         （= showAbortControl）时发送钮隐藏、中断钮原地接管同一槽位（严格互斥，零并排、
         零水平跳动）；队列开且草稿非空（enqueueMode）时槽位切回可点入队发送钮。 -->
    <div class="chat-input__footer">
      <div class="chat-input__footer-left"><slot name="footer-left" /></div>
      <div class="chat-input__footer-right"><slot name="footer-right" />
        <!-- E1（slate-ui-completion）：发送钮——P4b 方案 C 改 34×34px 圆形向上箭头（原型
             c-send 1:1）；「发送」语义由 aria-label/title 承载（圆形钮不放文本节点）；
             testid/:disabled 表达式/@click 逐字保留（CDP 8 处依赖 testid；regression-tests.ts
             disabled 正则钉同源）。v-show 隐藏不卸载（保 DOM 结构稳定，中断钮同位接管）。
             U2：title 按 enqueueMode 切「加入队列/发送」（Enter 提交语义提示）。
             P4：title 三态分流——enqueueMode → 入队、steerMode → 中途引导、默认 → 发送。 -->
        <button
          type="button"
          data-testid="chat-send-button"
          class="chat-input__send"
          v-show="!hideSend"
          :disabled="disabled || (!modelValue.trim() && !hasAttachments)"
          aria-label="发送"
          :title="enqueueMode ? '加入队列（Enter）；Shift+Enter 换行' : steerMode ? '中途引导（Enter）；Shift+Enter 换行' : '发送（Enter）；Shift+Enter 换行'"
          @click="submit"
        >
          <svg class="send-icon" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 19V5 M5 12l7-7 7 7" />
          </svg>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.chat-input-wrapper {
  position: relative;
}

.slash-menu {
  position: absolute;
  bottom: 100%;
  left: 0;
  right: 0;
  /* 最多容纳 4 项（每项约 2.5rem + 4 个 2px gap + 上下 0.5rem padding）；stale/provenance
     提示行计入同一预算（尾部 2.5rem，两行提示时不挤出命令项）——hb12-CMD-03。预算内仍走
     内部滚动，触底由 handleSlashMenuScroll 追加下一页。 */
  max-height: calc((0.5rem * 2) + (2px * 4) + (2.5rem * 4) + 2.5rem);
  overflow-y: auto;
  z-index: 50;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel);
  box-shadow: var(--elevation-2), var(--ring-light);
  padding: 0.5rem 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

/* E4：listbox 内层容器——承载 role="listbox"（裁决 E-C3）；status/hint/provenance 在其外侧，
   由外层 .slash-menu 的 flex column + 2px gap 排布（外层 gap 保留供两容器间间距）。 */
.slash-menu__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

/* E4：item 改列布局（名行 + desc 行）；padding 0.5rem→0.3125rem——desc 入列后单项仍 ≤2.5rem，
   保住既有 max-height 预算（算式见上方 .slash-menu 注释；预算字面零改动）。 */
.slash-menu__item {
  display: flex;
  flex-direction: column;
  gap: 0.125rem;
  padding: 0.3125rem 0.875rem;
  cursor: pointer;
}

.slash-menu__item:hover,
.slash-menu__item.active {
  background: var(--color-panel-soft);
}

/* E4：名行（命令名 + 含空格注记 + 来源徽章）横向排布；origin 的 margin-left:auto 在行内右靠。 */
.slash-menu__row {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  min-width: 0;
}

/* E4：命令 desc muted 小字渲染在命令名下；超长 nowrap + ellipsis 截断（不撑破菜单宽度/爆高）。 */
.slash-menu__desc {
  color: var(--color-text-muted);
  font-size: 0.6875rem;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.slash-menu__name {
  color: var(--color-accent-strong);
  font-size: 0.8125rem;
  font-weight: 600;
}

/* Task 8：来源徽章——区分 builtin / 用户 Skill / 项目 / 插件，不让 source=sdk 被误读为官方 builtin。 */
.slash-menu__origin {
  margin-left: auto;
  padding-left: 0.5rem;
  color: var(--color-text-muted);
  font-size: 0.6875rem;
  font-weight: 400;
  white-space: nowrap;
}
.slash-menu__origin[data-origin='builtin'] {
  color: var(--color-accent-strong);
}
.slash-menu__origin[data-origin='user-skill'] {
  color: var(--color-text-muted);
}

.slash-menu__status {
  padding: 0.5rem 0.875rem;
  color: var(--color-text-muted);
  font-size: 0.75rem;
}

.slash-menu__hint {
  padding: 0.25rem 0.875rem;
  color: var(--color-text-muted);
  font-size: 0.6875rem;
  border-top: 1px solid var(--color-border);
}

/* Task 8：来源未知/隐藏命令计数（unknown 作为可见差异状态，不被当 builtin 完成）。 */
.slash-menu__provenance {
  padding: 0.25rem 0.875rem;
  color: var(--color-text-muted);
  font-size: 0.6875rem;
  border-top: 1px solid var(--color-border);
  display: flex;
  gap: 0.25rem;
}

.chat-input {
  display: flex;
  gap: 10px;
  /* 浮岛内部输入行：宽度与 padding 由外层 .chat-composer 统一约束（两行天然同宽，
     规避历史上 max-width≠width 导致的错位）。去掉自带背景与 border-top，融入卡片。 */
  width: 100%;
  /* 底部 padding 收窄到 8px，缩短与下方底栏（footer）的间距。 */
  padding: 16px var(--chat-bottom-pad-x) 8px;
}

/* P4b（方案 C 内卡底栏 c-bar 1:1）：footer 左右两栏——左栏注入 SessionToolbar（flex:1
   吃满，右组胶囊 margin-left:auto 推到最右），右栏为 34×34 单一动作槽（U2：发送钮/
   AbortHoldButton 中断钮原地互斥接管）；栏间 6px 联合间隙（c-grp gap）。 */
.chat-input__footer {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 var(--chat-bottom-pad-x) 6px;
}

.chat-input__footer-left {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
}

/* U2（2026-11-30）：footer-right 锁定为恒定 34×34px 单一动作槽——发送钮（v-show）与
   中断钮（AbortHoldButton，v-if）原地互斥接管同一槽位；定宽定高 + flex-shrink:0 +
   去 gap，任何状态切换槽宽恒 34px，左侧模型/思考胶囊零水平跳动（U2-TC5 几何前提）。 */
.chat-input__footer-right {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  flex-shrink: 0;
}

textarea {
  min-width: 0;
  flex: 1;
  border: 1px solid transparent;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--color-text);
  padding: 10px 14px;
  resize: none;
  outline: none;
  font-size: 0.875rem;
  line-height: 1.5;
  min-height: 42px;
  /* 8 整行封顶（border-box 下 max-height 含边框）：8 行 line-height 1.5 × 0.875rem + 上下
     padding 20px + 上下边框 2px = 22px 收尾 → calc(0.875rem * 1.5 * 8 + 22px)；medium 190px /
     small 169px / large 211px 三档恰容 8 整行。超出由 overflow-y 滚动查看。高度自增由
     autoResize() 驱动，max-height 在此兜底封顶。 */
  max-height: calc(0.875rem * 1.5 * 8 + 22px);
  overflow-y: auto;
}

/* U11（对齐 ZCode / Antigravity）：整张输入浮岛的聚焦反馈由外层 .chat-composer:focus-within
   唯一承载，内层 textarea 显式覆写全局 main.css 的 textarea:focus-visible，杜绝双套彩色聚焦框；
   不改全局 main.css，设置页与弹窗普通表单的键盘焦点环不受影响。 */
textarea:focus,
textarea:focus-visible {
  outline: none;
  border-color: transparent;
  box-shadow: none;
}

/* E1：发送钮 ink 化——底/字走 A2 ink 语义对（墨石近黑/白，11 套旧板经 variables.css
   回退 accent/on-accent，观感与改版前一致）；UI-v2 点 P3 方角化（原型 .send-btn 1:1）：
   34×34px、border-radius: 9px 小圆角方块向上箭头（P4b 圆形形态退场）。不再挂
   box-shadow: var(--ring-light-accent)，该 inset 暗边语义属「强调色表面」（variables.css），
   ink 近黑表面无高光需求且原型 .send 亦无。聚焦环不在此声明（main.css 全局
   button:focus-visible 2px accent outline 承担），本块不得加 outline:none。 */
button {
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: 9px;
  background: var(--color-btn-ink);
  color: var(--color-on-btn-ink);
  cursor: pointer;
  transition: filter var(--duration-fast) var(--ease-out);
}

/* hover 加深（实现稿 §1.2 裁决 brightness 手法：对 var 底色不做 color-mix 猜测，
   12 板统一成立）；reduced-motion 下 --duration-fast 全局降为 1ms。 */
button:hover:not(:disabled) {
  filter: brightness(0.92);
}

button:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

/* P4b：向上箭头发送图标——stroke 随 currentColor 走钮字色（ink 对），1rem 与原型 c-send
   16px 同档；aria-hidden 装饰性（发送语义由按钮 aria-label「发送」承载）。 */
.send-icon {
  width: 1rem;
  height: 1rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.9;
}
</style>

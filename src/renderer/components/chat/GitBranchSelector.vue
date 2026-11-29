<script setup lang="ts">
// GitBranchSelector.vue（P4b，01-实现细节.md §4.2.1）
// Git 分支切换器：非 Git 目录静默隐藏（无报错弹窗、无占位灰按钮）；弹出层 .git-branch-menu
// 由 ChatPage escConsumerOpen 统一接管 Esc（点击外部关闭）；切换/新建失败在弹窗内红色错误条
// 显式展示（不崩溃、不丢原分支）。竞态：reqSeq 单调递增丢弃过期响应（P4-C1 仓库 A 迟到查询
// 不覆盖仓库 B）。分支名前端实时校验复用 shared/git-branch validateGitBranchName（三端单源）。
// 本组件与 ComposerWorkspaceBar 全文件符合 P4-N1 禁令（禁用字面零命中，契约钉 tdd-composer-git-branch-verify §P4-N1）。
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue';
import { validateGitBranchName, type GitBranchItem, type GitBranchListResult } from '../../../shared/git-branch';

const props = withDefaults(defineProps<{
  workingDir: string | null;
  disabled?: boolean;
}>(), { disabled: false });

const emit = defineEmits<{
  switched: [branch: string];
}>();

// 查询状态：null=尚未回包（首次渲染短暂隐藏）；回包后按 ok/isRepo 决定显隐。
const state = ref<GitBranchListResult | null>(null);
// P4-C1：请求代际——watch workingDir 每次自增，回包时 mySeq !== reqSeq 即过期丢弃（仓库 A
// 的迟到响应绝不覆盖仓库 B 的展示）。
const reqSeq = ref(0);
const loading = ref(false);
const showMenu = ref(false);
const branchFilter = ref('');
const switchError = ref<string | null>(null);
const switching = ref(false);
const creating = ref(false);
const newBranchName = ref('');
const rootRef = ref<HTMLElement | null>(null);
const searchRef = ref<HTMLInputElement | null>(null);

async function refreshBranches(): Promise<void> {
  const mySeq = ++reqSeq.value;
  loading.value = true;
  try {
    const res = await window.claudeLink.listGitBranches(props.workingDir);
    if (mySeq === reqSeq.value) state.value = res; // 过期响应丢弃（不覆盖新目录状态）
  } catch {
    // 查询失败按非仓库降级（静默隐藏，不报错弹窗——P4-B1）
    if (mySeq === reqSeq.value) state.value = { ok: true, isRepo: false, reason: 'not-a-repo' };
  } finally {
    if (mySeq === reqSeq.value) loading.value = false;
  }
}

// P2-15：目录切换全量重置弹层状态——注册序在本文件 watch 组最前（Vue 同触发源按注册序回调），
// 每次 workingDir 变更先重置再由下方既有 watch 刷新，杜绝上一仓库的弹层开态/错误条/过滤词/
// 新建输入/查询结果串扰到新仓库（跨目录误切防线之一）。
function resetMenuState(): void {
  showMenu.value = false;
  switchError.value = null;
  branchFilter.value = '';
  newBranchName.value = '';
  state.value = null;
}
watch(() => props.workingDir, resetMenuState);
// P4-C1 契约钉（tdd-composer-git-branch-verify 锁定回调形态，勿改签名）：workingDir 变更刷新分支列表
watch(() => props.workingDir, () => void refreshBranches(), { immediate: true });

const listResult = computed(() =>
  (state.value && state.value.ok && state.value.isRepo ? state.value : null));
const currentBranch = computed(() => listResult.value?.currentBranch ?? null);
const detached = computed(() => listResult.value?.detached ?? false);
const headShortSha = computed(() => listResult.value?.headShortSha ?? null);

// 触发器文案：detached HEAD 显示「HEAD · <shortSha>」，否则当前分支名。
const triggerLabel = computed(() => {
  if (detached.value) return `HEAD · ${headShortSha.value ?? '—'}`;
  return currentBranch.value ?? '—';
});

// 搜索过滤（本地分支名 contains，大小写不敏感）；当前分支恒置顶不参与过滤重排。
const filteredBranches = computed<GitBranchItem[]>(() => {
  const branches = listResult.value?.branches ?? [];
  const q = branchFilter.value.trim().toLowerCase();
  if (!q) return branches;
  return branches.filter((b) => b.name.toLowerCase().includes(q));
});

function toggleMenu(): void {
  if (props.disabled) return;
  showMenu.value = !showMenu.value;
  if (showMenu.value) {
    branchFilter.value = '';
    switchError.value = null;
    void refreshBranches();
    void nextTick(() => searchRef.value?.focus());
  }
}

async function chooseBranch(name: string): Promise<void> {
  // P2-15：互斥守卫（禁用/切换中/新建中一律拒发，切/建互斥防并发写锁排队互踩）。
  if (props.disabled || switching.value || creating.value || !props.workingDir) return;
  if (name === currentBranch.value) {
    showMenu.value = false;
    return;
  }
  const targetDir = props.workingDir;
  switching.value = true;
  switchError.value = null;
  try {
    const res = await window.claudeLink.switchGitBranch(targetDir, name);
    // P2-15：await 期间用户可能已切走目录——过期请求静默丢弃，不关新目录弹层、不误报错误
    if (props.workingDir !== targetDir) return;
    if (res.ok) {
      showMenu.value = false;
      await refreshBranches();
      // R2-P3-4：refreshBranches 是又一次 await——期间用户可能已切走目录，过期目录的分支
      // 不得误报给已切走的工作区（emit 前补 targetDir 校验，与上方 switch 过期守卫同口径）。
      if (props.workingDir === targetDir) emit('switched', res.branch);
    } else {
      // 失败（如脏工作区冲突）：弹窗内红色错误条显式展示，不崩溃、不丢原分支
      switchError.value = res.error;
    }
  } catch (e) {
    if (props.workingDir === targetDir) switchError.value = e instanceof Error ? e.message : '切换分支失败';
  } finally {
    switching.value = false;
  }
}

// 底部「新建分支」内联表单：validateGitBranchName 实时前端校验，通过才允许提交。
const newBranchValidation = computed(() =>
  (newBranchName.value.trim() ? validateGitBranchName(newBranchName.value) : null));
const newBranchError = computed(() =>
  (newBranchValidation.value && !newBranchValidation.value.valid ? newBranchValidation.value.error : null));

async function createBranch(): Promise<void> {
  // P2-15：互斥守卫（禁用/切换中/新建中一律拒发）+ 校验通过才允许提交。
  if (props.disabled || switching.value || creating.value || !props.workingDir) return;
  if (!newBranchValidation.value || !newBranchValidation.value.valid) return;
  const targetDir = props.workingDir;
  creating.value = true;
  switchError.value = null;
  try {
    const res = await window.claudeLink.createGitBranch(targetDir, newBranchValidation.value.normalized);
    // P2-15：await 期间已切走目录 → 过期请求静默丢弃（同 chooseBranch）
    if (props.workingDir !== targetDir) return;
    if (res.ok) {
      newBranchName.value = '';
      showMenu.value = false;
      await refreshBranches();
      // R2-P3-4：emit 前补 targetDir 校验（同 chooseBranch，防慢返回误报给已切走的工作区）。
      if (props.workingDir === targetDir) emit('switched', res.branch);
    } else {
      switchError.value = res.error;
    }
  } catch (e) {
    if (props.workingDir === targetDir) switchError.value = e instanceof Error ? e.message : '新建分支失败';
  } finally {
    creating.value = false;
  }
}

// P2-15：新建分支输入框回车提交加 IME 守卫——中文组词进行中（isComposing / keyCode 229）
// 的回车是确认候选词，不得触发提交（ChatInput N3 同款平台行为守卫）。
function onCreateInputKeydown(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  void createBranch();
}

function handleClickOutside(event: MouseEvent): void {
  const target = event.target as Node;
  if (showMenu.value && rootRef.value && !rootRef.value.contains(target)) {
    showMenu.value = false;
  }
}

// Esc 关闭弹层（02 §4 边界自查项）：document 级监听先于 ChatPage 的 window 级急停处理派发，
// 关层后 ChatPage escConsumerOpen 在同一按键派发期间仍探测到弹层 DOM（v-if 移除在下一渲染
// tick）→ 急停被压制，Esc 归菜单。isComposing 守卫：搜索框/新建名输入中中文组词取消用的
// Esc 不误关弹层（ChatInput N3 同款平台行为守卫）。
function handleKeydown(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Escape' && showMenu.value) {
    showMenu.value = false;
  }
}

onMounted(() => {
  document.addEventListener('click', handleClickOutside);
  document.addEventListener('keydown', handleKeydown);
});
onUnmounted(() => {
  document.removeEventListener('click', handleClickOutside);
  document.removeEventListener('keydown', handleKeydown);
});
</script>


<template>
  <!-- 非 Git 目录静默隐藏：无报错弹窗、无占位灰按钮（P4-B1） -->
  <div v-if="state && state.ok && state.isRepo" ref="rootRef" class="git-branch-selector">
    <button
      type="button"
      data-testid="git-branch-trigger"
      class="git-branch-trigger"
      :disabled="disabled || switching || creating"
      :title="`当前 Git 分支：${triggerLabel}（点击切换）`"
      @click="toggleMenu"
    >
      <svg class="git-branch-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 3v12 M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M18 9v1a5 5 0 0 1-5 5h-2" />
      </svg>
      <span class="git-branch-label">{{ triggerLabel }}</span>
      <span class="git-branch-caret" aria-hidden="true">⌄</span>
    </button>
    <!-- 弹出层：class 含 .git-branch-menu（ChatPage escConsumerOpen 统一接管 Esc；点击外部关闭；R4 G-M④：无消费者的 menuRef 死引用已删） -->
    <div v-if="showMenu" class="menu git-branch-menu">
      <input
        ref="searchRef"
        v-model="branchFilter"
        type="text"
        class="git-branch-menu__search"
        placeholder="搜索本地分支…"
        @keydown.enter.stop
      />
      <!-- 切换失败红色错误条：显式展示（脏工作区冲突等），不崩溃、不丢原分支 -->
      <div v-if="switchError" class="git-branch-menu__error" role="alert">{{ switchError }}</div>
      <div class="git-branch-menu__list">
        <button
          v-for="b in filteredBranches"
          :key="b.name"
          type="button"
          :class="['git-branch-menu__item', { 'git-branch-menu__item--active': b.current }]"
          :disabled="disabled || switching || creating"
          :title="b.current ? '当前分支' : `切换到 ${b.name}`"
          @click="chooseBranch(b.name)"
        >
          <span class="git-branch-menu__check" aria-hidden="true">{{ b.current ? '✓' : '' }}</span>
          <span class="git-branch-menu__name">{{ b.name }}</span>
          <span v-if="b.upstream" class="git-branch-menu__upstream">{{ b.upstream }}</span>
        </button>
        <div v-if="filteredBranches.length === 0" class="git-branch-menu__empty">没有匹配的本地分支</div>
      </div>
      <!-- 底部「新建分支」内联表单：validateGitBranchName 实时前端校验 -->
      <div class="git-branch-menu__create">
        <div class="git-branch-menu__create-row">
          <input
            v-model="newBranchName"
            type="text"
            class="git-branch-menu__create-input"
            placeholder="新建分支名…"
            :disabled="disabled || switching || creating"
            @keydown.enter="onCreateInputKeydown"
          />
          <button
            type="button"
            class="git-branch-menu__create-btn"
            :disabled="disabled || switching || creating || !newBranchValidation || !newBranchValidation.valid"
            @click="createBranch"
          >
            {{ creating ? '创建中…' : '创建并切换' }}
          </button>
        </div>
        <div v-if="newBranchError" class="git-branch-menu__create-error">{{ newBranchError }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.git-branch-selector {
  position: relative;
  display: flex;
  align-items: center;
  /* P2-15：flex 子项可收缩到内容宽以下，防长分支名把顶栏撑破（配合 .composer-workspace-bar
     flex-wrap 与 .bar-ctl min-width: 0 同形规则） */
  min-width: 0;
}

/* 顶栏胶囊轻按钮（方案 C：border-radius:99px，方案 C 基准 c-pill 同形） */
.git-branch-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 180px;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--color-text);
  padding: 4px 9px;
  font-size: 0.75rem;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.git-branch-trigger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--color-text) 6%, transparent);
}

.git-branch-trigger:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.git-branch-icon {
  flex-shrink: 0;
  width: 0.875rem;
  height: 0.875rem;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.85;
}

.git-branch-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.git-branch-caret {
  flex-shrink: 0;
  color: var(--color-text-muted);
  font-size: 0.75rem;
  line-height: 1;
}

/* 弹出层：向上弹出，样式对齐 SessionToolbar .menu 先例（语义变量，浅深双板自动生效） */
.menu.git-branch-menu {
  position: absolute;
  left: 0;
  bottom: calc(100% + 0.25rem);
  z-index: 100;
  min-width: 14rem;
  max-width: 20rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel);
  padding: 0.375rem;
  display: flex;
  flex-direction: column;
  gap: 1px;
  box-shadow: var(--elevation-3), var(--ring-light);
}

.git-branch-menu__search {
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-panel-soft);
  color: var(--color-text);
  padding: 5px 9px;
  font-size: 0.75rem;
  outline: none;
  margin-bottom: 0.25rem;
}

.git-branch-menu__search:focus {
  border-color: var(--color-accent);
}

.git-branch-menu__error {
  border: 1px solid color-mix(in srgb, var(--color-fail) 50%, transparent);
  border-radius: var(--radius-sm);
  background: color-mix(in srgb, var(--color-fail) 12%, transparent);
  color: var(--color-fail-strong);
  padding: 6px 9px;
  font-size: 0.6875rem;
  margin-bottom: 0.25rem;
}

.git-branch-menu__list {
  max-height: 11rem;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.git-branch-menu__item {
  display: flex;
  align-items: center;
  gap: 6px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text);
  padding: 0.4375rem 0.625rem;
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.git-branch-menu__item:hover:not(:disabled) {
  background: var(--color-panel-soft);
}

.git-branch-menu__item:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.git-branch-menu__item--active {
  color: var(--color-accent-strong);
  font-weight: 600;
}

.git-branch-menu__check {
  flex-shrink: 0;
  width: 1rem;
  color: var(--color-accent);
  font-weight: 700;
}

.git-branch-menu__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.git-branch-menu__upstream {
  margin-left: auto;
  padding-left: 0.5rem;
  color: var(--color-text-muted);
  font-size: 0.625rem;
  flex-shrink: 0;
}

.git-branch-menu__empty {
  padding: 0.5rem 0.625rem;
  color: var(--color-text-muted);
  font-size: 0.75rem;
}

.git-branch-menu__create {
  border-top: 1px solid var(--color-border);
  margin-top: 0.25rem;
  padding: 0.375rem 0.25rem 0.125rem;
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.git-branch-menu__create-row {
  display: flex;
  gap: 0.375rem;
}

.git-branch-menu__create-input {
  flex: 1;
  min-width: 0;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-sm);
  background: var(--color-panel-soft);
  color: var(--color-text);
  padding: 5px 9px;
  font-size: 0.75rem;
  outline: none;
}

.git-branch-menu__create-input:focus {
  border-color: var(--color-accent);
}

.git-branch-menu__create-btn {
  flex-shrink: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: var(--color-btn-ink);
  color: var(--color-on-btn-ink);
  padding: 5px 10px;
  font-size: 0.6875rem;
  font-weight: 700;
  cursor: pointer;
}

.git-branch-menu__create-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.git-branch-menu__create-error {
  color: var(--color-fail-strong);
  font-size: 0.6875rem;
}

/* R2-P2-6 窄屏（≤600px）：双侧零裁切——.git-branch-selector static 化退出绝对定位链，
   .git-branch-menu 转以最近定位祖先（.composer-workspace-bar 的 position:relative）为基准，
   left:0 + right:0 锚定整条顶栏左右边界全宽展开，彻底消除窄屏左右两侧裁切。
   旧 P2-15 右锚定旧断点方案整体移除零残留。零硬编码色值。 */
@media (max-width: 600px) {
  .git-branch-selector {
    position: static;
  }

  .menu.git-branch-menu {
    left: 0;
    right: 0;
    min-width: 0;
    max-width: 100%;
  }
}
</style>

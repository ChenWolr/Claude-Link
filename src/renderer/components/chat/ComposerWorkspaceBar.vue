<script setup lang="ts">
// ComposerWorkspaceBar.vue（P4b，01-实现细节.md §4.2.2）
// ZCode 双层外托盘顶栏（左对齐紧密编排）：① 工作目录选择器（自 SessionToolbar.vue 上移至此，
// 逐项对照迁移不丢能力：workspace-trigger / .menu 弹出层 / 最近工作区列表 / 逐条
// 删除 / 浏览选择目录 / 清除工作目录——HEAD 原菜单本无搜索过滤，R3-G-M① 订正）② Git 分支切换器（仅有效 Git 仓库显现）③ 快捷添加
// 目录 + 按钮（自绘 FilePickerDialog，严禁原生 dialog.show-Open-Dialog——网页版 B 链同能力）。
// 全文件（含注释）符合 P4-N1 禁令：搬 ZCode 参考源码时不带入该选项（禁用字面零命中）。
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useSessionStore } from '../../stores/session-store';
import { useFsPickerStore } from '../../stores/fs-picker-store';
import GitBranchSelector from './GitBranchSelector.vue';

// R3-2：无脚本侧 props 消费者（模板按名直用 sending），defineProps 不赋值直用。
withDefaults(defineProps<{
  sending?: boolean;
}>(), { sending: false });

const emit = defineEmits<{
  branchSwitched: [branch: string];
}>();

const sessionStore = useSessionStore();
// 自绘文件选择器（T3）：选目录不走主进程原生弹窗，改渲染层 FilePickerDialog 单例。
const fsPickerStore = useFsPickerStore();
const activeSession = computed(() => sessionStore.activeSession);
const workingDir = computed(() => activeSession.value?.workingDir ?? null);

// 工作目录下拉（自 SessionToolbar 上移：开合函数 + 打开时现拉最近目录推送兜底）
const showWorkspaceMenu = ref(false);
const workspaceRef = ref<HTMLElement | null>(null);

function toggleWorkspaceMenu(): void {
  showWorkspaceMenu.value = !showWorkspaceMenu.value;
  // P2 目录历史跨端同步：打开时现拉一次（订阅链兜底；断线期间错过的推送由此补齐）。
  if (showWorkspaceMenu.value) void sessionStore.loadRecentWorkspaces();
}

const workspaceLabel = computed(() => {
  const dir = activeSession.value?.workingDir;
  if (!dir) return '未选择';
  const parts = dir.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] || dir;
});

async function pickDirectory() {
  // 先关下拉再弹自绘选择器（时序与旧原生弹窗一致）。
  showWorkspaceMenu.value = false;
  const r = await fsPickerStore.openFilePicker({ mode: 'directory', title: '选择 Claude Code 运行目录（工作空间）' });
  if (r && r.kind === 'directory') {
    // R2-P3-3：留痕统一收口进 store（setActiveSessionWorkingDir 内前置 addRecentWorkspace，
    // 带 try/catch 不阻断切换）——此处不再直调，每次选目录仅发 1 次 WORKSPACE_ADD_RECENT，
    // 且留痕先于 updateSession 落盘（白名单先有据可查）。
    await sessionStore.setActiveSessionWorkingDir(r.dir);
  }
}

async function chooseRecent(dir: string) {
  showWorkspaceMenu.value = false;
  try {
    await sessionStore.setActiveSessionWorkingDir(dir);
  } catch {
    // 切换失败不致命：静默吞掉，避免未处理 promise rejection（与 pickDirectory catch 同形）
  }
}

// 从最近目录历史永久删除一条（只移除历史记录，不影响磁盘目录）。菜单保持展开，便于连续删除多条。
async function removeRecent(dir: string) {
  try {
    await sessionStore.removeRecentWorkspace(dir);
  } catch {
    // 删除历史失败不致命：静默吞掉，避免未处理 promise rejection（与 pickDirectory catch 同形）
  }
}

async function clearWorkspace() {
  showWorkspaceMenu.value = false;
  try {
    await sessionStore.setActiveSessionWorkingDir(null);
  } catch {
    // 清除失败不致命：静默吞掉，避免未处理 promise rejection（与 pickDirectory catch 同形）
  }
}

// 快捷添加目录 + 按钮：直接唤起自绘目录选择器（严禁原生 dialog.show-Open-Dialog——网页版
// 点击无响应），选中后切 setActiveSessionWorkingDir（留痕统一前置在 store 内，R2-P3-3 同
// pickDirectory：此处零直调，每次选目录仅发 1 次 WORKSPACE_ADD_RECENT）。
async function quickAddWorkspace() {
  const r = await fsPickerStore.openFilePicker({ mode: 'directory', title: '选择工作目录' });
  if (r && r.kind === 'directory') {
    await sessionStore.setActiveSessionWorkingDir(r.dir);
  }
}

// Git 分支切换联动：分支变化 → 通知父级（ChatPage 在右栏改动面板在场时刷新 changesStore）。
function onBranchSwitched(branch: string): void {
  emit('branchSwitched', branch);
}

function handleClickOutside(event: MouseEvent) {
  const target = event.target as Node;
  if (showWorkspaceMenu.value && workspaceRef.value && !workspaceRef.value.contains(target)) {
    showWorkspaceMenu.value = false;
  }
}

onMounted(() => {
  sessionStore.loadRecentWorkspaces();
  document.addEventListener('click', handleClickOutside);
});

onUnmounted(() => {
  document.removeEventListener('click', handleClickOutside);
});
</script>


<template>
  <div class="composer-workspace-bar">
    <!-- ① 工作目录：图标+值一体 pill（自 SessionToolbar 上移，warn 态/testid/title 逐项保留） -->
    <div ref="workspaceRef" class="bar-ctl">
      <button
        type="button"
        data-testid="workspace-trigger"
        :class="['bar-pill', { 'bar-pill--warn': !activeSession?.workingDir }]"
        :disabled="sending"
        :title="activeSession?.workingDir ?? '未选择工作空间（运行前必须选择）'"
        @click="toggleWorkspaceMenu()"
      >
        <svg class="bar-pill-icon" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M3 6l2-2h5l2 2h9v12H3z" />
        </svg>
        {{ workspaceLabel }}
        <span class="bar-pill-caret" aria-hidden="true">⌄</span>
      </button>
      <div v-if="showWorkspaceMenu" class="menu">
        <button type="button" class="menu__item menu__item--accent" @click="pickDirectory">📁 选择目录…</button>
        <template v-if="sessionStore.recentWorkspaces.length">
          <div class="menu__section">最近使用</div>
          <div class="menu__recent-list">
            <div
              v-for="dir in sessionStore.recentWorkspaces"
              :key="dir"
              class="menu__row"
              :class="{ 'menu__row--active': dir === activeSession?.workingDir }"
            >
              <button
                type="button"
                class="menu__item menu__item--dir"
                :title="dir"
                @click="chooseRecent(dir)"
              >
                {{ dir.replace(/\\/g, '/').split('/').filter(Boolean).slice(-2).join('/') || dir }}
              </button>
              <button
                type="button"
                class="menu__row-delete"
                :title="`从历史删除：${dir}`"
                aria-label="删除目录"
                @click.stop="removeRecent(dir)"
              >
                ✕
              </button>
            </div>
          </div>
        </template>
        <button v-if="activeSession?.workingDir" type="button" class="menu__item menu__item--muted" @click="clearWorkspace">
          清除工作空间
        </button>
      </div>
    </div>

    <!-- ② Git 分支切换器：仅有效 Git 仓库显现（非 Git 静默隐藏在组件内部） -->
    <GitBranchSelector
      :working-dir="workingDir"
      :disabled="sending"
      @switched="onBranchSwitched"
    />

    <!-- ③ 快捷添加目录 +：自绘选择器（严禁原生 dialog.show-Open-Dialog） -->
    <button
      type="button"
      data-testid="workspace-add-quick"
      class="bar-pill bar-pill--icon"
      title="选择或添加工作目录"
      :disabled="sending"
      @click="quickAddWorkspace"
    >
      <svg class="bar-pill-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 5v14 M5 12h14" />
      </svg>
    </button>
  </div>
</template>

<style scoped>
/* 顶栏：左对齐紧密编排（方案 C c-top 同形：gap 4px、padding 4px 10px 7px）；
   P2-15：窄屏允许换行（分支切换器折到第二行，防单行挤压溢出）；
   R2-P2-6：position:relative 作为窄屏下 .git-branch-menu（static 化后的分支菜单）的
   定位基准——菜单 left:0/right:0 锚定本顶栏左右边界，防逃逸到视口 */
.composer-workspace-bar {
  position: relative;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  padding: 4px 10px 7px;
}

.bar-ctl {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
}

/* 顶栏胶囊轻按钮（方案 C：border-radius:99px） */
.bar-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 200px;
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

.bar-pill:hover:not(:disabled) {
  background: color-mix(in srgb, var(--color-text) 6%, transparent);
}

.bar-pill:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.bar-pill--icon {
  padding: 4px 7px;
  color: var(--color-text-muted);
}

.bar-pill--warn {
  /* E2-04 裁决形态随工作空间钮迁入顶栏（自 SessionToolbar .ctl__btn--warn 迁锚）：
     未选工作目录 = 50% warn 描边 + warn-strong 文字（半透明描边 alpha=0.5<1 可辨）；
     hover 走全值 warn 描边（排在 .bar-pill:hover 之后同优先级后写胜出，E2-09 同款叠加可辨）。 */
  border: 1px solid color-mix(in srgb, var(--color-warn) 50%, transparent);
  color: var(--color-warn-strong);
}

.bar-pill--warn:hover {
  border-color: var(--color-warn);
}

.bar-pill-icon {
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

.bar-pill-caret {
  flex-shrink: 0;
  color: var(--color-text-muted);
  font-size: 0.75rem;
  line-height: 1;
}

/* 弹出层：样式对齐 SessionToolbar .menu 先例（向上弹出；menu__recent-list 4 条封顶滚动） */
.menu {
  position: absolute;
  left: 0;
  bottom: calc(100% + 0.25rem);
  z-index: 100;
  min-width: 15rem;
  max-width: 22.5rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel);
  padding: 0.375rem;
  display: flex;
  flex-direction: column;
  gap: 1px;
  box-shadow: var(--elevation-3), var(--ring-light);
}

.menu__item {
  border: 0;
  background: transparent;
  color: var(--color-text);
  padding: 0.4375rem 0.625rem;
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
  border-radius: var(--radius-sm);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.menu__item:hover {
  background: var(--color-panel-soft);
}

.menu__item--accent {
  color: var(--color-accent-strong);
  font-weight: 600;
}

.menu__item--muted {
  color: var(--color-text-muted);
}

.menu__section {
  padding: 6px 10px 2px;
  color: var(--color-text-muted);
  font-size: 0.625rem;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

/* 最近目录列表：最多展示 4 条，超出滚动（regression-tests 契约：7rem 封顶 + overflow-y） */
.menu__recent-list {
  max-height: 7rem; /* 4 × 1.75rem 固定行高 */
  overflow-y: auto;
  display: flex;
  flex-direction: column;
}

.menu__row {
  display: flex;
  align-items: center;
  min-height: 1.75rem;
  border-radius: var(--radius-sm);
}

.menu__row:hover {
  background: var(--color-panel-soft);
}

.menu__row--active .menu__item--dir {
  color: var(--color-accent-strong);
}

.menu__item--dir {
  flex: 1;
  min-width: 0;
  height: 1.75rem;
  display: flex;
  align-items: center;
  padding-top: 0;
  padding-bottom: 0;
}

.menu__item--dir,
.menu__item--dir:hover {
  background: transparent;
}

.menu__row-delete {
  flex-shrink: 0;
  width: 1.5rem;
  height: 1.5rem;
  margin-right: 0.25rem;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--color-text-muted);
  font-size: 0.6875rem;
  line-height: 1;
  cursor: pointer;
}

.menu__row-delete:hover {
  color: var(--color-danger);
  background: color-mix(in srgb, var(--color-danger) 12%, transparent);
}
</style>

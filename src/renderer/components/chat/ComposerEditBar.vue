<!-- ComposerEditBar.vue
     P7（五项增强 2026-12-01）：最后一条用户消息编辑态状态条——置于 .chat-composer 内、
     <TurnTimer /> 之前（严格保持 composer < ComposerEditBar < TurnTimer < AttachmentDraftList
     < ChatInput 四索引链，regression-tests.ts:104&748 零碰撞）。
     对齐 ZCode docs/ui/composer-edit-mode.md：左「✎ 正在编辑上一条消息」，右
     [对话 + 文件重置] + [取消]；失效态切失效文案并隐藏文件重置。
     【裁决 D-06】「对话 + 文件重置」三态：
       ① 无受追踪文件改动 → disabled + tooltip「本轮无受追踪的文件改动（不含 Bash 命令改动）」
       ② 有改动但目标缺 sdkMessageUuid → disabled + tooltip「该历史消息无文件检查点，仅支持对话重置」
       ③ 有改动且有锚点 → 可用 + tooltip「回滚本轮 Write/Edit/NotebookEdit 文件改动、重置对话并重发（不含 Bash 命令改动）」
       草稿为空时按钮同步禁用。 -->
<script setup lang="ts">
import { computed } from 'vue';
import { useSessionStore } from '../../stores/session-store';
import { useTurnDiffStore } from '../../stores/turn-diff-store';
import { useComposerEditStore } from '../../stores/composer-edit-store';
import { useChatDraftStore } from '../../stores/chat-draft-store';

const emit = defineEmits<{
  /** 「对话 + 文件重置」提交（workspaceMode='rewind'）。 */
  submitRewind: [];
  /** 取消编辑（恢复原草稿，仅清理新上传临时附件）。 */
  cancel: [];
}>();

const sessionStore = useSessionStore();
const turnDiffStore = useTurnDiffStore();
const composerEditStore = useComposerEditStore();
const draftStore = useChatDraftStore();

const sid = computed(() => sessionStore.activeSession?.id ?? '');
const edit = computed(() => (sid.value ? composerEditStore.activeEdit(sid.value) : undefined));

// D-06 派生：turn-diff 摘要中命中 turnStartMessageId === targetMessageId 且 items.length > 0
//（计划 §4-P7.1-C2 字面 `files.length > 0` 的既有 store 字段名映射——TurnFileDiffTurnSummary.items）。
const hasTrackedFileChanges = computed<boolean>(() => {
  if (!sid.value || !edit.value) return false;
  const list = turnDiffStore.summariesBySession[sid.value];
  if (!list) return false;
  return list.some(
    (s) => s.turnStartMessageId === edit.value!.targetMessageId && s.items.length > 0,
  );
});

// 草稿为空（文本空白且无附件）时文件重置同步禁用（与发送禁用同口径）。
const hasDraftContent = computed<boolean>(() => {
  if (!edit.value) return false;
  return draftStore.getCanSend(edit.value.editScopeKey);
});

const rewindDisabled = computed<boolean>(() => {
  if (!edit.value || edit.value.invalid) return true;
  if (!hasDraftContent.value) return true;
  if (!hasTrackedFileChanges.value) return true; // D-06①：无受追踪文件改动
  if (!edit.value.targetSdkMessageUuid) return true; // D-06②：有改动但无检查点锚点
  return false;
});

const rewindTooltip = computed<string>(() => {
  // R1-NOTE-02（round-001 B5 批）：草稿为空是最直接禁因——优先提示，与「发送」钮禁态口径一致。
  if (edit.value && !hasDraftContent.value) return '请输入消息内容后再提交';
  if (!hasTrackedFileChanges.value) return '本轮无受追踪的文件改动（不含 Bash 命令改动）';
  if (edit.value && !edit.value.targetSdkMessageUuid) return '该历史消息无文件检查点，仅支持对话重置';
  return '回滚本轮 Write/Edit/NotebookEdit 文件改动、重置对话并重发（不含 Bash 命令改动）';
});

// A4（2026-12-05 七项修复，A4-15）：编辑重发诚实警告——仍有运行中后台子任务时重发将一并
// 中止它们（底层编辑重发走中止旧回合链路，实测连带中止后台子任务）。实时响应式绑定
// sessionStore.activeBackgroundTaskCount（任务数变化即时更新，绝不缓存进入编辑态瞬间的静态值）。
const bgWarnCount = computed(() => sessionStore.activeBackgroundTaskCount);
const bgWarnVisible = computed(() => !!edit.value && !edit.value.invalid && bgWarnCount.value > 0);
</script>

<template>
  <div v-if="edit" :class="['composer-edit-bar', { 'composer-edit-bar--invalid': edit.invalid }]" data-testid="composer-edit-bar">
    <span v-if="edit.invalid" class="composer-edit-bar__label composer-edit-bar__label--invalid">⚠ 这条消息已不是最后一条，发送将作为新消息</span>
    <span v-else class="composer-edit-bar__label">✎ 正在编辑上一条消息</span>
    <!-- A4-15：诚实连带中止警告（实时响应式；归零自动消失）。 -->
    <span v-if="bgWarnVisible" class="composer-edit-bar__bg-warn" data-testid="composer-edit-bg-warn">重新发送将一并中止当前运行中的 {{ bgWarnCount }} 个后台子任务</span>
    <span class="composer-edit-bar__spacer"></span>
    <template v-if="!edit.invalid">
      <button
        type="button"
        class="composer-edit-bar__rewind"
        data-testid="edit-rewind-submit-btn"
        :disabled="rewindDisabled"
        :title="rewindTooltip"
        @click="!rewindDisabled && emit('submitRewind')"
      >对话 + 文件重置</button>
    </template>
    <button
      type="button"
      class="composer-edit-bar__cancel"
      data-testid="edit-cancel-btn"
      title="取消编辑并恢复原草稿"
      @click="emit('cancel')"
    >取消</button>
  </div>
</template>

<style scoped>
/* 状态条：内卡第一行（TurnTimer 之前）；轻 surface 背景，深浅主题语义色一致（ZCode bg-surface）。 */
.composer-edit-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px;
  border-radius: 8px;
  /* R1-P2-13（round-001 B5 批）：原 surface/secondary 两 token 非本仓定义（12 套主题下退化
     透明/失真），替换为权威 token --color-panel-soft / --color-text-muted。 */
  background: var(--color-panel-soft);
  font-size: 12px;
  color: var(--color-text-muted);
}

.composer-edit-bar--invalid {
  color: var(--color-warn, #b45309);
}

.composer-edit-bar__label {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.composer-edit-bar__label--invalid {
  color: inherit;
}

/* A4-15：连带中止警告——warn 语义 token（权威 --color-warn/--color-warn-strong，零硬编码）。 */
.composer-edit-bar__bg-warn {
  flex-shrink: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-warn-strong);
  background: color-mix(in srgb, var(--color-warn) 12%, transparent);
  border-radius: 6px;
  padding: 1px 8px;
  font-weight: 600;
}

.composer-edit-bar__spacer {
  flex: 1;
}

.composer-edit-bar__rewind,
.composer-edit-bar__cancel {
  flex-shrink: 0;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  padding: 2px 10px;
  font-size: 12px;
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
}

.composer-edit-bar__rewind:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.composer-edit-bar__rewind:not(:disabled):hover,
.composer-edit-bar__cancel:hover {
  background: var(--color-panel-soft, rgba(127, 127, 127, 0.08));
}
</style>

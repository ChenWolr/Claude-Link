<script setup lang="ts">
// 输入框上方的附件草稿列表：图片缩略图按钮 + 文件卡片 + 移除。
// 放在 .chat-composer 浮岛内部上方（E6，TurnTimer 之后）；自身不设满宽背景/边框/阴影，每个附件卡片只有自身边框。
// 不持有文件系统路径/bytes；预览经 preload 受控 IPC 取缩略图/原图 bytes（读侧无显式 maxBytes 预检，
// 上界间接来自图片暂存 10MiB 上限），生成 Blob URL 进现有灯箱。
import { onBeforeUnmount, reactive, watch } from 'vue';
import { useSessionStore } from '../../stores/session-store';
import { useChatDraftStore } from '../../stores/chat-draft-store';
import { closeImageLightbox, openImageLightbox, useImageLightbox } from '../../composables/useImageLightbox';
import { attachmentBadge } from '../../utils/attachment';
import type { AttachmentSummary } from '../../../shared/types/attachment';

const props = defineProps<{
  attachments: AttachmentSummary[];
}>();

const sessionStore = useSessionStore();
const draftStore = useChatDraftStore();
const { state: lightboxState } = useImageLightbox();

// 原图 Blob URL（attachmentId -> url）：点击缩略图时按需取原图进灯箱。非响应式（不参与模板渲染）。
const fullUrls = new Map<string, string>();
// 缩略图 Blob URL（响应式，模板 <img> 直接绑定）。挂载/附件出现时取 thumbnail=true。
const thumbUrls = reactive<Record<string, string>>({});
const loading = reactive<Record<string, boolean>>({});   // 原图灯箱读取态
const errors = reactive<Record<string, string>>({});     // 移除/原图预览失败
const thumbLoading = reactive<Record<string, boolean>>({}); // 缩略图读取态（静默，失败退化 badge）
// 组件存活标志：IPC 在飞期间组件可能卸载（如发送清空草稿致 v-if=false），
// 卸载后回到的 promise 不应再开灯箱/建 URL（否则跨组件幽灵灯箱 + URL 泄漏）。
let alive = true;

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// IPC 跨 realm 传来的 bytes 类型为 Uint8Array<ArrayBufferLike>，不能直接当 BlobPart（可能 SharedArrayBuffer）。
// 复制成当前 realm 的 ArrayBuffer 再交给 Blob，规避 TS/DOM 类型与跨 realm 风险。
function toBlobPart(bytes: Uint8Array): ArrayBuffer {
  return Uint8Array.from(bytes).buffer;
}

function revokeAll(): void {
  for (const url of fullUrls.values()) URL.revokeObjectURL(url);
  for (const id of Object.keys(thumbUrls)) {
    URL.revokeObjectURL(thumbUrls[id]);
    delete thumbUrls[id];
  }
  fullUrls.clear();
}

// revoke 单个原图 URL，但跳过灯箱正在显示的那张（否则灯箱变 broken image）。
// 被跳过的 URL 由切会话（session-watch 先关灯箱再 revokeAll）/ 组件卸载兜底回收。
function safeRevokeFull(id: string, url: string): void {
  if (lightboxState.value?.src === url) return;
  URL.revokeObjectURL(url);
  fullUrls.delete(id);
}

// 缩略图：挂载/附件出现时取 thumbnail=true 渲染 <img>。失败静默退化（卡片仍显示 badge+name）。
async function loadThumb(att: AttachmentSummary): Promise<void> {
  if (thumbUrls[att.id] || thumbLoading[att.id]) return;
  const sid = sessionStore.activeSession?.id;
  if (!sid) return;
  thumbLoading[att.id] = true;
  try {
    const res = await window.claudeLink.getAttachmentPreview({ sessionId: sid, attachmentId: att.id, thumbnail: true });
    if (!alive || sessionStore.activeSession?.id !== sid) return;
    thumbUrls[att.id] = URL.createObjectURL(new Blob([toBlobPart(res.bytes)], { type: res.mimeType }));
  } catch {
    // 静默：卡片退化为 badge+name，不打扰用户
  } finally {
    thumbLoading[att.id] = false;
  }
}

// 图片缩略图点击：经 IPC 取原图 → Blob URL → 复用现有灯箱（含焦点陷阱/Esc/遮罩关闭/缩放）。
// 取原图而非 512 缩略图：灯箱支持放大查看，缩略图放大后会模糊。
async function previewImage(att: AttachmentSummary, trigger: HTMLElement): Promise<void> {
  const sid = sessionStore.activeSession?.id;
  if (!sid) return;
  if (loading[att.id]) return; // 防双击：避免 IPC 在飞时重复请求 + 首个 Blob URL 泄漏
  let url = fullUrls.get(att.id);
  if (!url) {
    loading[att.id] = true;
    delete errors[att.id]; // 清旧错误，允许失败后再次点击重试
    try {
      const res = await window.claudeLink.getAttachmentPreview({ sessionId: sid, attachmentId: att.id, thumbnail: false });
      // await 期间可能已切会话或组件已卸载（发送清空草稿致 v-if=false）：丢弃过期结果，
      // 避免跨会话幽灵灯箱与卸载后 URL 泄漏。
      if (!alive || sessionStore.activeSession?.id !== sid) return;
      url = URL.createObjectURL(new Blob([toBlobPart(res.bytes)], { type: res.mimeType }));
      fullUrls.set(att.id, url);
    } catch {
      errors[att.id] = '预览不可用';
      return;
    } finally {
      loading[att.id] = false;
    }
  }
  openImageLightbox(url, att.filename, trigger);
}

async function removeAttachment(att: AttachmentSummary): Promise<void> {
  const sid = sessionStore.activeSession?.id;
  if (!sid) return;
  try {
    await draftStore.removeAttachment(sid, att.id);
    delete errors[att.id];
    // fullUrls 的回收交给 list-watch（safeRevokeFull，跳过灯箱占用）。
  } catch (err) {
    errors[att.id] = err instanceof Error ? err.message : '移除失败';
  }
}

// 切换会话：关闭灯箱（旧会话图不再相关）+ 撤销全部 URL + 清错误/读取态。
watch(
  () => sessionStore.activeSession?.id,
  () => {
    closeImageLightbox();
    revokeAll();
    for (const k of Object.keys(errors)) delete errors[k];
    for (const k of Object.keys(loading)) delete loading[k];
    for (const k of Object.keys(thumbLoading)) delete thumbLoading[k];
  },
);

// 附件列表变化（immediate：挂载即加载当前会话草稿缩略图）：
// 撤销已不在列表的 URL（原图 safeRevokeFull 跳过灯箱占用、缩略图直接 revoke），并为新出现的图片加载缩略图。
watch(
  () => props.attachments.map((a) => `${a.id}:${a.kind}`).join('\n'),
  () => {
    const ids = new Set(props.attachments.map((a) => a.id));
    for (const [id, url] of [...fullUrls]) {
      if (!ids.has(id)) safeRevokeFull(id, url);
    }
    for (const id of Object.keys(thumbUrls)) {
      if (!ids.has(id)) {
        URL.revokeObjectURL(thumbUrls[id]);
        delete thumbUrls[id];
      }
    }
    for (const att of props.attachments) {
      if (att.kind === 'image' && !thumbUrls[att.id]) void loadThumb(att);
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  alive = false;
  closeImageLightbox();
  revokeAll();
});
</script>

<template>
  <div v-if="attachments.length" class="attachment-draft-list">
    <div
      v-for="att in attachments"
      :key="att.id"
      :class="['att-card', `att-card--${att.kind}`]"
    >
      <button
        v-if="att.kind === 'image'"
        type="button"
        class="att-card__thumb"
        :title="`预览 ${att.filename}`"
        :aria-label="`预览图片 ${att.filename}`"
        @click="previewImage(att, $event.currentTarget as HTMLElement)"
      >
        <img
          v-if="thumbUrls[att.id]"
          class="att-card__thumb-img"
          :src="thumbUrls[att.id]"
          :alt="att.filename"
        />
        <span v-else class="att-card__file-badge" aria-hidden="true">{{ attachmentBadge(att.filename, att.mimeType) }}</span>
        <span class="att-card__name">{{ att.filename }}</span>
        <span v-if="loading[att.id]" class="att-card__hint">读取中…</span>
      </button>
      <div v-else class="att-card__file">
        <span class="att-card__file-badge" aria-hidden="true">{{ attachmentBadge(att.filename, att.mimeType) }}</span>
        <span class="att-card__file-meta">
          <span class="att-card__name" :title="att.filename">{{ att.filename }}</span>
          <span class="att-card__size">{{ formatSize(att.sizeBytes) }}</span>
        </span>
      </div>
      <button
        type="button"
        class="att-card__remove"
        :title="`移除 ${att.filename}`"
        :aria-label="`移除附件 ${att.filename}`"
        @click.stop="removeAttachment(att)"
      >×</button>
      <span v-if="errors[att.id]" class="att-card__err">{{ errors[att.id] }}</span>
    </div>
    <div class="attachment-draft-list__divider" aria-hidden="true"></div>
  </div>
</template>

<style scoped>
/* 列表：横向排列、可换行；位于浮岛卡片内部上方——宽度/左右内边距由外层 .chat-composer
   统一约束，本容器只做行内间距；不设满宽背景/边框/阴影，不包住全部附件的大卡片。 */
.attachment-draft-list {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  width: auto;
  max-width: 100%;
  padding: 0.5rem var(--chat-bottom-pad-x) 0;
  box-sizing: border-box;
}

/* U11：附件区与下方输入区之间的若隐若现浅色细分隔线（仅随 v-if="attachments.length" 渲染，
   无附件零占位；不使用容器 border:，守住 regression-tests 契约）。 */
.attachment-draft-list__divider {
  flex: 0 0 100%;
  height: 1px;
  margin-top: 0.25rem;
  background: linear-gradient(
    90deg,
    transparent 0%,
    color-mix(in srgb, var(--color-border-strong) 58%, transparent) 10%,
    color-mix(in srgb, var(--color-border-strong) 58%, transparent) 90%,
    transparent 100%
  );
}

.att-card {
  position: relative;
  display: flex;
  align-items: center;
  gap: 0.375rem;
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
  background: var(--color-panel);
  padding: 0.3125rem 0.5rem;
  box-shadow: var(--ring-light);
  max-width: 13rem;
}

.att-card__thumb {
  display: flex;
  align-items: center;
  gap: 0.375rem;
  border: 0;
  background: transparent;
  color: var(--color-text);
  padding: 0;
  cursor: pointer;
  min-width: 0;
}

.att-card__thumb:hover {
  color: var(--color-accent-strong);
}

.att-card__thumb-img {
  width: 2.5rem;
  height: 2.5rem;
  object-fit: cover;
  border-radius: var(--radius-sm);
  flex-shrink: 0;
  background: var(--color-panel-soft);
}

.att-card__file {
  display: flex;
  align-items: center;
  gap: 0.4375rem;
  min-width: 0;
}

.att-card__file-badge {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 2rem;
  height: 1.5rem;
  padding: 0 0.375rem;
  border-radius: var(--radius-sm);
  background: color-mix(in srgb, var(--color-accent) 16%, var(--color-panel-soft));
  color: var(--color-accent-strong);
  font-size: 0.625rem;
  font-weight: 700;
  letter-spacing: 0.04em;
}

.att-card__file-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.att-card__name {
  font-size: 0.75rem;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 8rem;
}

.att-card__size {
  font-size: 0.625rem;
  color: var(--color-text-muted);
}

.att-card__hint {
  font-size: 0.625rem;
  color: var(--color-text-muted);
}

.att-card__remove {
  flex-shrink: 0;
  border: 0;
  border-radius: 50%;
  width: 1.125rem;
  height: 1.125rem;
  line-height: 1;
  background: color-mix(in srgb, var(--color-text) 14%, transparent);
  color: var(--color-text-muted);
  cursor: pointer;
}

.att-card__remove:hover {
  background: var(--color-danger);
  /* M6（round-002 G3）：悬停白字由硬编码字面改语义 token（danger 系实底白字，variables.css 单源）。 */
  color: var(--color-on-danger);
}

.att-card__err {
  position: absolute;
  left: 0.5rem;
  bottom: -1.0625rem;
  font-size: 0.625rem;
  color: var(--color-fail-strong);
  white-space: nowrap;
}
</style>

// composer-edit-store.ts
// P7（五项增强 2026-12-01，docs/plans/2026-12-01-five-items-enhancements-plan.md §4-P7.1-C1）：
// 最后一条用户消息「编辑重发」的渲染层内存态 store——对齐 ZCode v4 Composer 编辑态
//（docs/ui/composer-edit-mode.md：edit scope 复用底部主输入框 + 原草稿无损暂存）。
//
// 状态机（ZCode 同构）：
//   normal ──enterEdit(target)──▶ editing(target, stash)      [draftBusy → 拒绝并提示等待]
//   editing ──cancelEdit()──────▶ normal（恢复 stash；仅清理编辑态新上传临时附件）
//   editing ──finishEditSuccess▶ normal（恢复 stash；不删已提交附件；工具栏自然保留新配置）
//   editing ──目标失效─────────▶ invalid（状态条切失效文案；发送降级为普通新消息）
//
// 「暂存原草稿」用独立 edit scope 实现，不复制原草稿：进入编辑态新建
// editScopeKey = `${sessionId}::composer-edit:${nonce}`，把目标内容预置进去（原 sessionId
// 草稿完全不动 = stash）。编辑态下切模型/思考/权限仅写 editConfig 内存态（绝不提前写 DB），
// 取消即零痕迹还原；提交成功后由 CHAT_EDIT_LAST_USER_MESSAGE 后端单事务落库。
//
// 按会话分桶（editBySession）：切换 task 再切回，编辑态保持（ZCode 同语义）；页面刷新即丢失，
// composer 回到原 task scope（原草稿无损）。
import { defineStore } from 'pinia';
import type { Message, Session } from '../../shared/types/session';
import { useChatDraftStore } from './chat-draft-store';
import { useTurnDiffStore } from './turn-diff-store';
import type { ThinkingLevel } from '../../shared/types/thinking';

/** 编辑态实时工具栏配置（初始回填自 targetMsg 提交快照，缺失字段回退当前会话配置）。 */
export interface EditToolbarConfig {
  providerOverride: string | null;
  modelOverride: string | null;
  thinkingLevel: ThinkingLevel | null;
  permissionMode: Session['permissionMode'];
}

export interface ComposerEditSession {
  sessionId: string;
  targetMessageId: string;
  /** 独立草稿作用域键：`${sessionId}::composer-edit:${nonce}`（原 sessionId 草稿丝毫不动 = stash）。 */
  editScopeKey: string;
  /** 原消息固有附件 ID 集合（取消编辑时绝不调用 removeDraftAttachment 误删！）。 */
  originalAttachmentIds: string[];
  /** 进入编辑态时的初始文本（脏判断/回显用）。 */
  initialText: string;
  /** 编辑态实时工具栏配置（仅内存，不提前写 DB）。 */
  editConfig: EditToolbarConfig;
  /** 目标消息是否已因外部产生新真实用户消息而失效（发送降级为普通新消息）。 */
  invalid: boolean;
  /** 目标消息的 SDK uuid（T5 rewindFiles 锚点存在性——D-06 三态面）。 */
  targetSdkMessageUuid: string | null;
}

export type EnterEditResult = { ok: true } | { ok: false; reason: string };

let editScopeNonce = 0;

/**
 * 回收一个既有编辑态的工作面（R1-P2-11 / cancelEdit 共用）：
 *  - 仅对 editScopeKey 中「编辑态新上传临时附件」（非 originalAttachmentIds）调 removeDraftAttachment
 *    清理（原消息固有附件绝不误删——后端 status='message' 会拒收且语义错误）；
 *  - discardDraft(edit.editScopeKey)（绝不动 sessionId stash 桶——原草稿无损）；
 *  - 删除编辑态。
 */
function reclaimEditScope(
  store: { editBySession: Record<string, ComposerEditSession> },
  sessionId: string,
  edit: ComposerEditSession,
): void {
  const draftStore = useChatDraftStore();
  const originals = new Set(edit.originalAttachmentIds);
  const scopeAtts = draftStore.getAttachments(edit.editScopeKey);
  for (const a of scopeAtts) {
    if (!originals.has(a.id)) {
      // 仅清理编辑态新上传的临时附件（主进程删 draft 行 + 物理文件）；失败不阻塞退出。
      void window.claudeLink.removeDraftAttachment(sessionId, a.id).catch(() => { /* 尽力而为 */ });
    }
  }
  draftStore.discardDraft(edit.editScopeKey);
  delete store.editBySession[sessionId];
}

export const useComposerEditStore = defineStore('composerEdit', {
  state: () => ({
    /** per-session 编辑态分桶。 */
    editBySession: {} as Record<string, ComposerEditSession>,
  }),
  getters: {
    /** 当前会话是否存在有效编辑态（ChatPage/工具栏/选择器委托读）。 */
    activeEdit(state) {
      return (sessionId: string): ComposerEditSession | undefined => state.editBySession[sessionId];
    },
  },
  actions: {
    /**
     * 进入编辑态（TC02/TC03/TC04/TC13/TC18）：
     *  - draftBusy（附件上传中或发送未结算）→ 拒绝并提示等待（不覆盖草稿不破坏在途事务）；
     *  - 同一同步 tick 内向 chatDraftStore 写 editScopeKey 的文本（targetMsg.content）与
     *    原附件摘要副本——原 sessionId 草稿键完全不动（无损暂存）；
     *  - 回填 editConfig：有提交快照（submittedProviderId/submittedModelId 非空）则回填，
     *    否则回退当前会话配置（老消息全 NULL = 无快照，保持当前工具栏不置空——TC13）；
     *  - 非阻塞 void turnDiffStore.loadSummaries(session.id, true) 刷新本轮受追踪文件改动摘要
     *    （D-06 hasTrackedFileChanges 数据面）。
     */
    enterEdit(
      session: Pick<Session, 'id' | 'providerOverride' | 'modelOverride' | 'thinkingLevel' | 'permissionMode'>,
      targetMsg: Pick<Message, 'id' | 'content' | 'attachments' | 'submittedProviderId' | 'submittedModelId' | 'submittedThinkingLevel' | 'submittedPermissionMode' | 'sdkMessageUuid'>,
      opts: { draftBusy?: boolean } = {},
    ): EnterEditResult {
      const sessionId = session.id;
      if (!sessionId) return { ok: false, reason: '无活动会话' };
      if (opts.draftBusy) {
        // TC18：附件上传中或发送未结算 → 拒绝进入并提示等待（不覆盖草稿、不破坏在途发送事务）。
        return { ok: false, reason: '请等待当前附件上传或发送完成后再编辑' };
      }
      const draftStore = useChatDraftStore();
      // 已在编辑态（同会话重复点击）：仅当目标一致且未失效时幂等早退（R1-P2-11）——
      // 旧实现无条件早退，invalid 态点编辑新末条消息无响应；否则回收旧编辑态工作面
      //（仅清旧 scope 新增临时附件 + discardDraft 旧 editScopeKey，绝不动 sessionId stash）后
      // 切换到新目标。
      const existing = this.editBySession[sessionId];
      if (existing && existing.targetMessageId === targetMsg.id && !existing.invalid) {
        return { ok: true };
      }
      if (existing) reclaimEditScope(this, sessionId, existing);
      const nonce = `${Date.now()}-${++editScopeNonce}`;
      const editScopeKey = `${sessionId}::composer-edit:${nonce}`;
      const originalAttachmentIds = (targetMsg.attachments ?? []).map((a) => a.id);
      // 同一同步 tick：写 editScopeKey 文本与原附件摘要副本（原 sessionId 草稿完全不动 = stash）。
      draftStore.setText(editScopeKey, targetMsg.content ?? '');
      const originals = (targetMsg.attachments ?? []).map((a) => ({ ...a }));
      if (originals.length > 0) draftStore.addAttachments(editScopeKey, originals as never);
      // 回填 editConfig（提交快照优先，缺快照回退当前会话工具栏——TC13 不置空）。
      const hasSnapshot = targetMsg.submittedProviderId != null && targetMsg.submittedModelId != null;
      this.editBySession[sessionId] = {
        sessionId,
        targetMessageId: targetMsg.id,
        editScopeKey,
        originalAttachmentIds,
        initialText: targetMsg.content ?? '',
        editConfig: {
          providerOverride: hasSnapshot ? (targetMsg.submittedProviderId ?? null) : (session.providerOverride ?? null),
          modelOverride: hasSnapshot ? (targetMsg.submittedModelId ?? null) : (session.modelOverride ?? null),
          thinkingLevel: (targetMsg.submittedThinkingLevel ?? (hasSnapshot ? null : (session.thinkingLevel ?? null))) as ThinkingLevel | null,
          permissionMode: (targetMsg.submittedPermissionMode ?? (hasSnapshot ? null : (session.permissionMode ?? null))) as Session['permissionMode'],
        },
        invalid: false,
        targetSdkMessageUuid: targetMsg.sdkMessageUuid ?? null,
      };
      // 非阻塞刷新本轮受追踪文件改动摘要（D-06「对话 + 文件重置」禁钮数据面）。
      try {
        const turnDiffStore = useTurnDiffStore();
        void turnDiffStore.loadSummaries(sessionId, true);
      } catch { /* turn-diff store 未就绪时静默（禁钮兜底为 disabled 侧） */ }
      return { ok: true };
    },
    /**
     * 取消编辑（TC11）：仅对 editScopeKey 中「编辑态新上传临时附件」（非 originalAttachmentIds）
     * 调 removeDraftAttachment 清理；丢弃 editScopeKey 草稿并删除编辑态——原草稿、原附件、
     * 原工具栏瞬间无损恢复（原消息持有的附件绝不误删）。
     */
    cancelEdit(sessionId: string): void {
      const edit = this.editBySession[sessionId];
      if (!edit) return;
      reclaimEditScope(this, sessionId, edit);
    },
    /**
     * R1-P3-07（round-001 B5 批）：会话删除终态清口——删除该会话的编辑态与 editScopeKey 草稿桶
     *（discardDraft，不调 removeDraftAttachment——附件行已随会话级联删除，无需逐个删文件）；
     * 其他会话编辑态零触碰。
     */
    clearSession(sessionId: string): void {
      const edit = this.editBySession[sessionId];
      if (!edit) return;
      useChatDraftStore().discardDraft(edit.editScopeKey);
      delete this.editBySession[sessionId];
    },
    /**
     * 编辑提交成功（TC10）：丢弃 editScopeKey（绝不删已提交附件）并删除编辑态——
     * 原 sessionId 暂存的文字与附件草稿自动恢复；工具栏自然保留提交后的新配置
     *（SESSIONS_CHANGED / session_rewound 已把会话存档更新为本次提交的新配置）。
     */
    finishEditSuccess(sessionId: string): void {
      const edit = this.editBySession[sessionId];
      if (!edit) return;
      const draftStore = useChatDraftStore();
      draftStore.discardDraft(edit.editScopeKey);
      delete this.editBySession[sessionId];
    },
    /** 目标失效（TC20）：编辑期间产生新的真实用户消息 → 状态条切失效文案，发送降级普通新消息。 */
    markInvalid(sessionId: string): void {
      const edit = this.editBySession[sessionId];
      if (edit) edit.invalid = true;
    },
    /** 编辑态下工具栏选择器写入口（仅内存 editConfig，绝不提前写 DB / 不发 CHAT_SET_PERMISSION_MODE）。 */
    patchEditConfig(
      sessionId: string,
      patch: Partial<Pick<EditToolbarConfig, 'providerOverride' | 'modelOverride' | 'thinkingLevel' | 'permissionMode'>>,
    ): void {
      const edit = this.editBySession[sessionId];
      if (!edit) return;
      edit.editConfig = { ...edit.editConfig, ...patch };
    },
  },
});

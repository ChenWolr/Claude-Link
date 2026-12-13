// 会话附件共享类型：主进程 ↔ 渲染进程 ↔ 导出快照共用。
// 本文件只放类型，无运行时逻辑、无 Electron/Node/Vue 副作用，regression 脚本可直接导入。
// 设计依据：chat-attachments 设计 spec（原文档
// docs/superpowers/specs/2026-07-23-chat-attachments-design.md 已不在仓库内）。

/** 附件大类：图片直传模型；文档/源码交给 Claude Code Read；其余为普通文件（同样走 Read）。 */
export type AttachmentKind = 'image' | 'document' | 'file';

/**
 * 附件生命周期状态：
 * - draft：已暂存未发送（草稿），可被移除/清理；
 * - message：已绑定到一条用户消息；
 * - task：已绑定到一个排队任务；
 * - failed：预留状态（DB CHECK 允许），当前代码路径不会写入——暂存失败不建行并删除文件，
 *   发送失败回滚为 draft；保留枚举值供未来扩展。
 */
export type AttachmentStatus = 'draft' | 'message' | 'task' | 'failed';

/**
 * 附件摘要：renderer 与导出快照唯一持有的附件视图。
 * 不含绝对路径、SHA-256、storageKey 等内部字段，避免泄露文件系统信息。
 */
export interface AttachmentSummary {
  id: string;
  sessionId: string;
  kind: AttachmentKind;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  previewAvailable: boolean;
  status: AttachmentStatus;
}

/**
 * 统一发送载荷：普通聊天 / 等待续接 / 排队任务三条路径共用。
 * - text：用户输入文字（trim 后写入 messages.content，附件-only 时为 ''）；
 * - attachmentIds：按显示顺序的草稿附件 ID；
 * - clientMessageId：renderer 乐观消息与主进程数据库消息共用的稳定消息 ID，
 *   不是文件路径，也不改变产品层「text + attachmentIds」语义。
 */
export interface ChatSendPayload {
  text: string;
  attachmentIds: string[];
  clientMessageId: string;
  /**
   * P5（五项增强 2026-12-01）：后台驻留复用重启确认——后台驻留期跨供应商/换思考强度/换工作目录
   * 发消息时，主进程先返 BACKGROUND_RESTART_REQUIRED 前缀错误；前端 requestConfirm 确认后带
   * forceRestartBackground: true 重调（主进程先 killProcessAndWait 停稳旧进程与后台任务再按新
   * 配置 spawn）。取消则保留驻留原状。缺省 false。
   */
  forceRestartBackground?: boolean;
}

/** 主进程受控预览响应：只返回缩略图/原图 bytes（原图大小受图片暂存 10MiB 上限约束），绝不返回绝对路径。 */
export interface AttachmentPreviewResponse {
  attachmentId: string;
  mimeType: string;
  bytes: Uint8Array;
  width?: number;
  height?: number;
  isThumbnail: boolean;
  // hb13-v B10.5：原「未缩略」布尔标记字段已删除——渲染层零消费者（死字段）；
  // ATT-02 语义（解码失败返回原图 + CSS object-fit 缩放）由 isThumbnail=false 承载。
}

/** 主进程内部记录：在摘要之上增加存储定位与去重哈希，不暴露给 renderer。 */
export interface AttachmentRecord extends AttachmentSummary {
  sha256: string;
  storageKey: string;
}

/** storage 层写入后的物理文件定位（绝对路径仅在主进程内部流转）。 */
export interface StoredAttachmentFile {
  storageKey: string;
  absolutePath: string;
  sizeBytes: number;
  sha256: string;
}

/** 统一发送 IPC 的返回：数据库消息 ID 与最终附件摘要（CHAT_SEND 成功后状态已升格为 message）。 */
export interface SendMessageResult {
  messageId: string;
  attachments: AttachmentSummary[];
}

/**
 * A11（D08-F1）：克隆消息附件为草稿的返回——余量内逐个克隆成功的草稿 + 超量被拒名单
 * （rejected 只含 filename 与 reason，不进任何落盘链路；调用方据此 notice 提示）。
 */
export interface CloneMessageAttachmentsResult {
  created: AttachmentSummary[];
  rejected: Array<{ filename: string; reason: string }>;
}

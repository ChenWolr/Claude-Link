// 导出捕获/拼接/编码循环（隐藏 export renderer 内执行）。
// v4.1：按 job.format 分支。
//   JPEG：沿用 v3 —— captureSelf 拿 PNG bytes → placeSegment → OffscreenCanvas → convertToBlob → writePageChunk。
//   PNG ：probeSelf → beginPage → scrollTo → captureSelf（主进程直接送 worker，只回几何）→ finishPage。
//         不创建 OffscreenCanvas、不收 PNG bytes、不 drawImage、不 convertToBlob、不分块写。
// 复用 shared/export-image.ts 的 placeSegment（JPEG 尾段裁剪）与常量。
// 依据：导出图片 v4.1 PNG worker 计划 §6 Task 10（原文档
// docs/superpowers/plans/2026-07-21-export-image-v41-png-worker.md 已不在仓库内）。

import { reactive } from 'vue';
import { JPEG_CHUNK_BYTES, JPEG_QUALITY, placeSegment, checkPixelBudget, deriveMaxPageHeightByMemory, deriveMaxPageHeightCss, DEFAULT_EXPORT_BUDGET, estimateExportPercent } from '@shared/export-image';
import type {
  ExportImagePhase,
  ExportImageProgressPayload,
  PngCaptureSelfResponse,
  RenderableMessage,
} from '@shared/types/export-image';
import type { ThemePalette } from '@shared/constants';
import { groupMessagesForRender, type RenderItem } from '../utils/group-messages';
import { applyThemePalette } from '../utils/apply-theme';
import { FONT_SCALE_SIZES } from '@shared/constants';

// JPEG 单页 CSS 高度上限（保守取 1500，配合每页像素预算检查；每段捕获后用实测比例复核段间一致性）。
// PNG 不用此值：先 probeSelf 实测比例，按内存预算经 deriveMaxPageHeightByMemory 动态反推。
const PAGE_HEIGHT_CSS = 1500;
const MAX_PAGES = DEFAULT_EXPORT_BUDGET.maxPageCount; // 100

export const runnerState = reactive({
  phase: 'preparing' as ExportImagePhase,
  items: [] as RenderItem[],
  // B4（2026-12-10 主对话流去噪，F-P3-01）：全量 job.messages 透传——system:task_notification
  // 移出 items 后，长图导出仍须从全量消息推导 taskOutcomesByToolUseId 与 interruptedFinalTextIds
  // （分页切片不含通知/中止行时工具行终态与中断脚注仍准确）。
  messages: [] as RenderableMessage[],
  sessionName: '',
  exportedAt: '',
  // hb10 P2-11：splitPages 预检命中的超长单条（条目序号定位），runExport 据此快速失败。
  oversizeItem: null as { index: number; heightPx: number } | null,
});

function applyTheme(palette: ThemePalette, fontScale: string): void {
  applyThemePalette(palette);
  const root = document.documentElement;
  root.style.setProperty('--font-size-base', FONT_SCALE_SIZES[fontScale] ?? '16px');
}

function twoFrames(): Promise<void> {
  return new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => res())));
}

async function waitStable(): Promise<void> {
  await Promise.resolve();
  if (document.fonts && document.fonts.ready) {
    try { await document.fonts.ready; } catch { /* ignore */ }
  }
  const images = [...document.images];
  await Promise.all(images.map(async (image) => {
    try {
      if (!image.complete) await new Promise<void>((resolve) => {
        image.addEventListener('load', () => resolve(), { once: true });
        image.addEventListener('error', () => resolve(), { once: true });
      });
      if (image.decode) await image.decode();
    } catch { /* keep capture alive; renderer shows its fallback state */ }
  }));
  let prev = -1;
  for (let i = 0; i < 8; i++) {
    await twoFrames();
    const h = document.documentElement.scrollHeight;
    // X8（R05-F2）：mermaid 异步两段式（动态 import chunk + 串行 render）不属 fonts/images；
    // 未完成的块悬挂为「源码回退态」（新占位无 data-mermaid-state，渲染中为 loading），稳定
    // 判定必须等它到终态（rendered/error），否则截到源码、或测量按渲染前高度切页裁断内容。
    // pending 存在时视为未稳定继续迭代；沿用 8 次迭代上限防死等（渲染失败落 error 后放行）。
    const pendingMermaid = document.querySelectorAll(
      '.mermaid-block:not([data-mermaid-state="rendered"]):not([data-mermaid-state="error"])'
    ).length;
    if (h === prev && pendingMermaid === 0) return;
    prev = h;
  }
}

/** 测量 MessageList scroller 内每个渲染项的高度（item = 分页原子单元）。
 *  OPT-6（09-08 回底按钮修复）在 scroller 与消息项之间加了 .message-list__inner 包裹层，
 *  迭代必须下沉到 inner.children（inner 取不到时兜底回 scroller 自身）。
 *  测量项数与期望项数不一致（DOM 漂移/隐藏项）时返回 null，由调用方走
 *  measurement-mismatch 快速失败，不再产出失真分页。 */
function measureItemHeights(expectedCount: number): number[] | null {
  const scroller = document.querySelector('.message-list__scroller');
  if (!scroller) return null;
  const container = scroller.querySelector('.message-list__inner') ?? scroller;
  const scrollerRect = scroller.getBoundingClientRect();
  const heights: number[] = [];
  for (let i = 0; i < container.children.length; i++) {
    const child = container.children[i] as HTMLElement;
    const r = child.getBoundingClientRect();
    if (r.height <= 0) continue;
    heights.push(Math.round(r.bottom - scrollerRect.top));
  }
  const itemHeights: number[] = [];
  for (let i = 0; i < heights.length; i++) {
    const top = i === 0 ? 0 : heights[i - 1];
    itemHeights.push(heights[i] - top);
  }
  if (itemHeights.length !== expectedCount) return null;
  return itemHeights;
}

/** 按 item 累积高度切页（item 为原子单元）。A15（D13-F1）：maxHeight=常规页高（JPEG 1500），
 *  hardCap=像素预算反推的单页硬上限——超常规页高但未超 hardCap 的长消息自成「变高页」
 *  （JPEG 各页独立成图无跨页拼接，天然兼容；捕获期 checkPixelBudget 仍逐页兜底），不再
 *  整单失败；变高页实际渲染高含页固定 overhead（export-header 等），故硬上限预检按
 *  overhead+h>hardCap 判定（压线变高页不再漏到捕获期才报 page-over-budget）；仅此才置
 *  runnerState.oversizeItem 提前收口，由 runExport 以 item-over-budget 快速失败（hb10-P2-11
 *  机制保留）。X6（R13-F1）：预检收窄为仅变高页候选（h > maxHeight 才比对 hardCap）——
 *  JPEG tallest≤1500 的会话不 probe、hardCap 停默认 1500，全员预检会误杀 h∈(1310,1500]
 *  的常规消息（v0.4.2 前可导出的回归）；h≤maxHeight 恢复旧行为永不预检失败，变高页
 *  候选仍受反推后真实像素预算保护。 */
function splitPages(itemCount: number, itemHeights: number[], overhead: number, maxHeight: number, hardCap: number): { start: number; end: number }[] {
  runnerState.oversizeItem = null;
  const pages: { start: number; end: number }[] = [];
  let start = 0;
  let acc = 0;
  for (let i = 0; i < itemCount; i++) {
    const h = itemHeights[i] ?? 0;
    if (h > maxHeight && overhead + h > hardCap) {
      runnerState.oversizeItem = { index: i, heightPx: h };
      return pages;
    }
    if (h > maxHeight) {
      // 变高页：前置内容先成页，超限项独占一页，后续内容重开累积。
      if (i > start) {
        pages.push({ start, end: i });
      }
      pages.push({ start: i, end: i + 1 });
      start = i + 1;
      acc = 0;
      continue;
    }
    if (i > start && overhead + acc + h > maxHeight) {
      pages.push({ start, end: i });
      start = i;
      acc = 0;
    }
    acc += h;
  }
  if (start < itemCount) pages.push({ start, end: itemCount });
  return pages;
}

function report(
  api: NonNullable<Window['exportLink']>,
  jobId: string,
  partial: { phase: ExportImagePhase; page: number; totalPages: number; segment: number; segmentsInPage: number; message: string; percent?: number },
): void {
  runnerState.phase = partial.phase;
  // B4（D13-F2）：进度按已完成段数/总段数推进（payload 数据齐全），不再恒 0 到 done 才跳 100。
  // X7（R13-F2）：percent 钳制放在 {...base, ...partial} 合并之后——planning/preparing 的
  // estimateExportPercent 回落为 -1（不确定态），若钳制写在展开之前会被 partial 的显式
  // percent 覆盖（manager makeProgress 即此死代码形态），-1 直通 store 后 AppHeader 悬停
  // 显示「正在导出长图… -1%」。先合并出 merged 再钳 [0,100]，可见层永不出现负值进度；
  // 遮罩不确定分支由 phase 驱动（store indeterminate getter），不受影响。
  const merged: ExportImageProgressPayload = {
    jobId,
    sessionId: '',
    sessionName: runnerState.sessionName,
    percent: partial.percent ?? estimateExportPercent(partial.phase, partial.page, partial.totalPages, partial.segment, partial.segmentsInPage),
    ...partial,
  };
  merged.percent = Math.max(0, Math.min(100, merged.percent));
  api.reportProgress(merged);
}

export async function runExport(): Promise<void> {
  const api = window.exportLink;
  if (!api) return;
  // P3-12：顶层兜底 catch——IPC 瞬时失败/未处理异常此前直接冒泡成 unhandled rejection，
  // job 空转到 90s 看门狗且错误信息失真。兜底路径显式 finish failed（真实错误码与文案）。
  let jobId = '';
  try {
    const job = await api.getJob();
    if (!job) {
      await api.finish({ kind: 'failed', jobId: '', code: 'no-job', message: '无 job 绑定' });
      return;
    }
    jobId = job.jobId;
    runnerState.sessionName = job.sessionName;
    runnerState.exportedAt = job.exportedAt;
    applyTheme(job.themePalette, job.fontScale);

    const items = groupMessagesForRender(job.messages as never);
    if (items.length === 0) {
      await api.finish({ kind: 'failed', jobId: job.jobId, code: 'empty', message: '无可导出内容' });
      return;
    }

    // B4（F-P3-01）：先写全量 messages（终态/中断脚注推导源），再写分页切片 items。
    // 快照 messages 的附件为 ExportAttachmentSnapshot 窄投影（导出渲染专用），与主对话
    // AttachmentSummary 形状不同；终态/脚注推导只读 processKind/toolUseId/durationMs/role 等
    // 公共字段，故此处按申报的 RenderableMessage[] 承载（附件完备性由下方 .msg-att 计数钉自证）。
    runnerState.messages = job.messages as unknown as RenderableMessage[];
    runnerState.items = items;
    report(api, job.jobId, { phase: 'planning', page: 0, totalPages: 0, segment: 0, segmentsInPage: 0, message: '正在排版长图…' });
    await waitStable();
    if (Object.prototype.hasOwnProperty.call(window, 'claudeLink')) {
      await api.finish({ kind: 'failed', jobId: job.jobId, code: 'surface-leak', message: '隐藏导出窗口错误暴露了完整 preload API' });
      return;
    }
    const expectedAttachments = job.messages.flatMap((message) => message.attachments ?? []);
    if (expectedAttachments.length > 0) {
      const renderedAttachmentCount = document.querySelectorAll('.msg-att').length;
      const expectsImage = expectedAttachments.some((attachment) => attachment.kind === 'image' && attachment.preview);
      const expectsFile = expectedAttachments.some((attachment) => attachment.kind !== 'image');
      const expectsUnavailable = expectedAttachments.some((attachment) => attachment.previewUnavailable);
      if (
        renderedAttachmentCount !== expectedAttachments.length ||
        (expectsImage && !document.querySelector('.msg-att__thumb-img')) ||
        (expectsFile && !document.querySelector('.msg-att--file')) ||
        (expectsUnavailable && !document.querySelector('.msg-att--unavailable'))
      ) {
        await api.finish({ kind: 'failed', jobId: job.jobId, code: 'attachment-render-mismatch', message: '导出附件未完整进入隐藏渲染页面' });
        return;
      }
    }
    const itemHeights = measureItemHeights(items.length);
    if (!itemHeights) {
      await api.finish({ kind: 'failed', jobId: job.jobId, code: 'measurement-mismatch', message: '导出测量失败：消息项数量与测量结果不一致' });
      return;
    }
    const docHeightAll = document.documentElement.scrollHeight;
    const itemsContentHeight = itemHeights.reduce((s, h) => s + h, 0);
    const overhead = Math.max(0, docHeightAll - itemsContentHeight);

    // PNG 规划：先 probe 实测比例，用内存预算反推单页 CSS 高度上限（远大于 JPEG 的 1500）。
    // A15（D13-F1）：hardCap=单页硬上限——JPEG 仅在存在超常规页高（>1500）的消息时才 probe
    // 反推（常规导出零新增 IPC 往返），超限消息在预算内自成变高页；PNG 的内存反推值即硬上限。
    let maxPageHeight = PAGE_HEIGHT_CSS;
    let hardCap = PAGE_HEIGHT_CSS;
    if (job.format === 'png') {
      const probe = await api.probeSelf({ jobId: job.jobId });
      if (!probe.ok) {
        await api.finish({ kind: 'failed', jobId: job.jobId, code: probe.code, message: probe.message });
        return;
      }
      maxPageHeight = deriveMaxPageHeightByMemory(probe.scaleY, probe.viewportWidthCss);
      hardCap = maxPageHeight;
    } else {
      const tallest = itemHeights.reduce((m, h) => Math.max(m, h), 0);
      if (tallest > PAGE_HEIGHT_CSS) {
        const probe = await api.probeSelf({ jobId: job.jobId });
        if (!probe.ok) {
          await api.finish({ kind: 'failed', jobId: job.jobId, code: probe.code, message: probe.message });
          return;
        }
        hardCap = deriveMaxPageHeightCss(probe.scaleY, probe.viewportWidthCss);
      }
    }
    const pages = splitPages(items.length, itemHeights, overhead, maxPageHeight, hardCap);
    // hb10 P2-11：超像素预算硬上限的单条预检快速失败——文案含条目序号，不再走到捕获期报 page-over-budget。
    // A15：JPEG 分支文案补「改用 PNG」自救指引（PNG 单页上限更高）；PNG 已是兜底格式维持原文案。
    if (runnerState.oversizeItem) {
      const message = job.format === 'jpeg'
        ? `第 ${runnerState.oversizeItem.index + 1} 条消息过高（约 ${runnerState.oversizeItem.heightPx}px），超过 JPEG 单页像素预算，无法导出；请改用 PNG 导出（单页上限更高）或精简会话后重试`
        : `第 ${runnerState.oversizeItem.index + 1} 条消息高度超过单页上限，无法导出`;
      await api.finish({ kind: 'failed', jobId: job.jobId, code: 'item-over-budget', message });
      return;
    }
    if (pages.length > MAX_PAGES) {
      await api.finish({ kind: 'failed', jobId: job.jobId, code: 'too-many-pages', message: `预计需要 ${pages.length} 张图片，超过上限 ${MAX_PAGES} 张` });
      return;
    }

    const viewportW = window.innerWidth;
    const viewportH = window.innerHeight;

    for (let pi = 0; pi < pages.length; pi++) {
      const page = pages[pi];
      runnerState.items = items.slice(page.start, page.end);
      await waitStable();

      const ok = job.format === 'png'
        ? await capturePngPage(api, job.jobId, pi, pages.length)
        : await captureJpegPage(api, job.jobId, pi, pages.length, viewportW, viewportH);
      if (!ok) return;
    }

    await api.finish({ kind: 'done', jobId: job.jobId, pageImages: pages.length });
  } catch (e) {
    const message = `导出过程异常：${e instanceof Error ? e.message : String(e)}`;
    try {
      await api.finish({ kind: 'failed', jobId, code: 'unhandled', message });
    } catch {
      // finish 也失败（IPC 通道已死）：无更多兜底，主进程看门狗按无进展收口。
    }
  } finally {
    // B4（F-P3-01）：导出收口后清空全量 messages（防跨 job 残留到下一次导出的终态推导）。
    runnerState.messages = [];
    // R3-M-02（2026-12-10 独立评审 round3）：items 与 messages 对称清空（renderItems 快照
    // 残留同理防跨导出污染；生产每次导出独立建/毁窗，纯防御性收口）。
    runnerState.items = [];
  }
}

/** JPEG 单页：captureSelf(png bytes) → placeSegment → OffscreenCanvas → JPEG 分块写。返回 true=成功。 */
async function captureJpegPage(
  api: NonNullable<Window['exportLink']>,
  jobId: string,
  pi: number,
  pagesCount: number,
  viewportW: number,
  viewportH: number,
): Promise<boolean> {
  const pageHeight = document.documentElement.scrollHeight;
  report(api, jobId, {
    phase: 'capturing', page: pi + 1, totalPages: pagesCount, segment: 0,
    segmentsInPage: Math.max(1, Math.ceil(pageHeight / Math.max(1, viewportH))),
    message: `正在导出第 ${pi + 1} / ${pagesCount} 张…`,
  });

  let canvas: OffscreenCanvas | null = null;
  let cursor = 0;
  let segIdx = 0;
  let drawnScaleX = 0;
  let drawnWidth = 0;

  while (cursor < pageHeight) {
    window.scrollTo(0, cursor);
    await twoFrames();
    const cap = await api.captureSelf({ jobId, page: pi + 1, segment: segIdx + 1 });
    if (!cap.ok) {
      await api.finish({ kind: 'failed', jobId, code: cap.code, message: cap.message });
      return false;
    }
    if (!('png' in cap)) {
      await api.finish({ kind: 'failed', jobId, code: 'wrong-format', message: 'JPEG 页收到非 JPEG 响应' });
      return false;
    }
    const placement = placeSegment({
      cursorCss: cursor,
      actualScrollYCss: window.scrollY,
      viewportWidthCss: viewportW,
      viewportHeightCss: viewportH,
      totalHeightCss: pageHeight,
      bitmapWidthPx: cap.bitmapWidth,
      bitmapHeightPx: cap.bitmapHeight,
    });
    if (!placement.ok) {
      await api.finish({ kind: 'failed', jobId, code: 'placement', message: placement.reason || 'placement 失败' });
      return false;
    }
    if (!canvas) {
      drawnScaleX = placement.scaleX;
      drawnWidth = Math.round(viewportW * placement.scaleX);
      const pagePhysHeight = Math.round(pageHeight * placement.scaleY);
      const segRgba = drawnWidth * cap.bitmapHeight * 4;
      const budget = checkPixelBudget({ physicalWidth: drawnWidth, physicalHeight: pagePhysHeight, segmentCount: Math.ceil(pageHeight / viewportH), maxSegmentRgbaBytes: segRgba });
      if (!budget.ok) {
        await api.finish({ kind: 'failed', jobId, code: 'page-over-budget', message: `第 ${pi + 1} 页超像素预算：${budget.reason}` });
        return false;
      }
      canvas = new OffscreenCanvas(drawnWidth, pagePhysHeight);
    }
    if (Math.abs(placement.scaleX - drawnScaleX) > 1e-3 || cap.bitmapWidth !== drawnWidth) {
      await api.finish({ kind: 'failed', jobId, code: 'scale-changed', message: '段间比例不一致' });
      return false;
    }
    const ctx = canvas.getContext('2d')!;
    // hb13-v review 补修（B10.5 renderer 半边）：原逐元素遍历拷贝（Uint8Array.from）——
    // 改 buffer.slice 单次内存拷贝（byteOffset 安全；as ArrayBuffer 收窄
    // ArrayBufferLike 联合，保持 Blob 入参类型安全）。
    const pngAb = cap.png.buffer.slice(cap.png.byteOffset, cap.png.byteOffset + cap.png.byteLength) as ArrayBuffer;
    const bmp = await createImageBitmap(new Blob([pngAb], { type: 'image/png' }));
    ctx.drawImage(bmp, 0, placement.sourceStartPx, cap.bitmapWidth, placement.drawHeightPx, 0, placement.destStartPx, cap.bitmapWidth, placement.drawHeightPx);
    cursor = placement.nextCursorCss;
    segIdx += 1;
    report(api, jobId, {
      phase: 'capturing', page: pi + 1, totalPages: pagesCount, segment: segIdx,
      segmentsInPage: Math.max(1, Math.ceil(pageHeight / Math.max(1, viewportH))),
      message: `正在导出第 ${pi + 1} / ${pagesCount} 张 · 第 ${segIdx} 段`,
    });
  }

  report(api, jobId, { phase: 'encoding', page: pi + 1, totalPages: pagesCount, segment: segIdx, segmentsInPage: Math.max(1, Math.ceil(pageHeight / Math.max(1, viewportH))), message: `正在生成第 ${pi + 1} / ${pagesCount} 张 JPEG…` });
  const blob = await (canvas as OffscreenCanvas).convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
  if (blob.type !== 'image/jpeg') {
    await api.finish({ kind: 'failed', jobId, code: 'jpeg-mime', message: `convertToBlob 返回 ${blob.type}` });
    return false;
  }
  const buf = new Uint8Array(await blob.arrayBuffer());
  let offset = 0;
  let seq = 0;
  while (offset < buf.length) {
    const end = Math.min(offset + JPEG_CHUNK_BYTES, buf.length);
    const chunk = new Uint8Array(buf.subarray(offset, end));
    await api.writePageChunk({ jobId, page: pi + 1, sequence: seq, offset, totalBytes: buf.length, bytes: chunk });
    offset = end;
    seq += 1;
  }
  canvas = null;
  return true;
}

/** PNG 单页：beginPage → scrollTo → captureSelf(几何) → finishPage。不创建 Canvas。返回 true=成功。 */
async function capturePngPage(
  api: NonNullable<Window['exportLink']>,
  jobId: string,
  pi: number,
  pagesCount: number,
): Promise<boolean> {
  const begin = await api.beginPage({ jobId, page: pi + 1, totalPages: pagesCount, format: 'png' });
  if (!begin.ok) {
    await api.finish({ kind: 'failed', jobId, code: begin.code, message: begin.message });
    return false;
  }
  const pageHeight = begin.pageHeightCss;
  const viewportH = begin.viewportHeightCss;
  const segmentsInPage = Math.max(1, Math.ceil(pageHeight / Math.max(1, viewportH)));

  report(api, jobId, {
    phase: 'capturing', page: pi + 1, totalPages: pagesCount, segment: 0, segmentsInPage,
    message: `正在导出第 ${pi + 1} / ${pagesCount} 张（PNG）…`,
  });

  let cursor = 0;
  let segIdx = 0;
  while (cursor < pageHeight - 0.5) {
    window.scrollTo(0, cursor);
    await twoFrames();
    const cap = await api.captureSelf({ jobId, page: pi + 1, segment: segIdx + 1, cursorCss: cursor }) as PngCaptureSelfResponse;
    if (!cap.ok) {
      await api.finish({ kind: 'failed', jobId, code: cap.code, message: cap.message });
      return false;
    }
    if (cap.nextCursorCss <= cursor) {
      await api.finish({ kind: 'failed', jobId, code: 'no-progress', message: `段未推进 cursor：${cursor} → ${cap.nextCursorCss}` });
      return false;
    }
    cursor = cap.nextCursorCss;
    segIdx += 1;
    report(api, jobId, {
      phase: 'capturing', page: pi + 1, totalPages: pagesCount, segment: segIdx, segmentsInPage,
      message: `正在导出第 ${pi + 1} / ${pagesCount} 张（PNG）· 第 ${segIdx} 段`,
    });
  }

  report(api, jobId, {
    phase: 'encoding', page: pi + 1, totalPages: pagesCount, segment: segIdx, segmentsInPage,
    message: `正在编码第 ${pi + 1} / ${pagesCount} 张 PNG…`,
  });
  const fin = await api.finishPage({ jobId, page: pi + 1 });
  if (!fin.ok) {
    await api.finish({ kind: 'failed', jobId, code: fin.code, message: fin.message });
    return false;
  }
  return true;
}

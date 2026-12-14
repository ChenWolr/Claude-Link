// use-translation-display.ts
// 翻译译文的渲染层独立节流（P5 渲染层，2026-11-19 UI 五点批次）。01 §5.4②：
// **独立节流 ref，不共用 displayContent**——节流表为 composable 实例私有
// Map<translationId, throttle>（2026-11-28 N1 私有化，见函数体内注记），工厂 =
// use-stream 的 makeThrottle（50ms 同口径）；entry.segments 经连续前缀选择按 index 排序
// join('\n\n') 经节流写入 displayTranslation: Ref<string>。正文与思考各自实例化本 composable
//（同一工厂、各自 ref——互不串流）；节流频率与主进程 80ms 合帧叠加为双层（01 §5.5）。
//
// 2026-11-27 P3（01 §3.1.2）：blocks 与 displayTranslation 改从 selectContiguousPrefixSegments
// 的 released 计算——并发切段乱序返回 / 免译段 T=0 即译完时，translating 态严格只交付 0..k
// 连续前缀，杜绝「空洞拼接 / 中文原段压底」错位感；done/error/stopped 全量释放（error 不吞已译段）。
// 同批新增只读暴露 translatedCount（真实后台完成数）/ releasedCount（连续前缀长度）/
// totalSegments / shimmerVisible（修正公式：totalSegments===0 || releasedCount < totalSegments，
// shimmer 天然紧贴第 k 段下方）——进度计数直连 entry（不经节流），等待第 0 段时也能看到推进。
//
// 除节流后的拼接全文（displayTranslation）外，同时给出段级快照 blocks（同一次节流内派生）：
// 「本次新增的已译段」为渐显单位需要按段渲染（TranslationViewport / ThinkingBlock 的
// .fade-seg 以段为 key 挂载即动画），拼接串无法承载段身份。blocks 与 displayTranslation
// 出自同一节流写入，二者恒一致。
import { computed, onScopeDispose, ref, watch, type Ref } from 'vue';
import { makeThrottle } from './use-stream';
import { useTranslationStore } from '../stores/translation-store';
import {
  EMPTY_CONTIGUOUS_SELECTION,
  selectContiguousPrefixSegments,
  type ContiguousSelectionResult,
} from '../../shared/translation-core';

/** 段级渲染快照：key = `${translationId}:${index}`（段身份——新段挂载即 fadeIn，已译段就地
 *  更新文本不重放动画）；text = 段译文（未译段缺席）。 */
export interface TranslationDisplayBlock {
  key: string;
  index: number;
  text: string;
}

interface TranslationSnapshot {
  text: string;
  blocks: TranslationDisplayBlock[];
}

const EMPTY_SNAPSHOT: TranslationSnapshot = { text: '', blocks: [] };

/**
 * 取某 translationId 的节流显示态。入参为 translationId 的响应式源（Ref/computed，可为
 * undefined——视口未绑定条目时清空显示）。
 */
export function useTranslationDisplay(translationId: Ref<string | undefined>): {
  displayTranslation: Ref<string>;
  blocks: Ref<TranslationDisplayBlock[]>;
  /** 真实后台完成段数（含尚未释放的后方缓冲段；直连 entry 不经节流）。 */
  translatedCount: Ref<number>;
  /** 严格连续前缀长度（当前可见段数 0..k）。 */
  releasedCount: Ref<number>;
  /** 当前切段总数（无 entry 时 0）。 */
  totalSegments: Ref<number>;
  /** shimmer 占位可见性：仅 translating 且（未切段 或 前缀未到尾部）。 */
  shimmerVisible: Ref<boolean>;
} {
  const store = useTranslationStore();
  const displayTranslation = ref('');
  const blocks = ref<TranslationDisplayBlock[]>([]);

  // 本实例私有节流表（tid → throttle 引用）。2026-11-28 N1 私有化（复审 round-003 §3）：模块级
  // 共享表的条目闭包绑定「创建者实例」的 refs，同 tid 第二实例（MessageBubble 气泡 ×
  // TranslationViewport 视口双实例路径）会复用别人的节流器、自身 refs 恒不被回填（重进会话 /
  // 切回译文视口空白、新建流程气泡复制所见即所得退回原文）——表移入实例作用域后同实例内按 tid
  // 复用、跨实例零共享，双实例各持一份各写各的 refs；「视口重挂载复用死实例闭包」的 P5-T21/T9
  // 根因随之消除。表寿命 = 实例寿命：onScopeDispose 清空（tid 数量有界——每会话至多 4 个
  // target，无泄漏）；挂起尾拍帧在卸载后的落点由下方迟到帧守卫裁定（语义不变）。
  const throttles = new Map<string, (v: string) => void>();

  function throttleFor(tid: string): (v: string) => void {
    const existing = throttles.get(tid);
    if (existing) return existing;
    const throttle = makeThrottle((v: string) => {
      // translationId 已切换/卸载后的迟到帧：丢弃，不串写新目标（互不串流守卫，语义不变）。
      if (translationId.value !== tid) return;
      let snap: TranslationSnapshot;
      try {
        snap = JSON.parse(v) as TranslationSnapshot;
      } catch {
        return;
      }
      displayTranslation.value = snap.text;
      blocks.value = snap.blocks;
    });
    throttles.set(tid, throttle);
    return throttle;
  }

  onScopeDispose(() => {
    throttles.clear();
  });

  const entry = computed(() => (translationId.value ? store.byId[translationId.value] : undefined));

  // 连续前缀选择（01 §3.1.1）：released = translating 严格 0..k 前缀 / 终态全量有效段。
  const selection = computed<ContiguousSelectionResult>(() => {
    const e = entry.value;
    if (!e) return EMPTY_CONTIGUOUS_SELECTION;
    return selectContiguousPrefixSegments(e.segments, e.status, e.totalSegments);
  });
  const translatedCount = computed(() => selection.value.completedCount);
  const releasedCount = computed(() => selection.value.contiguousCount);
  const totalSegments = computed(() => entry.value?.totalSegments ?? 0);
  // shimmer 修正（01 §3.1.2）：blocks 严格停在前沿 k，紧随其后的 .tr-shimmer 天然紧贴第 k 段
  // 下方，指示第 k+1 段正在翻译；totalSegments===0（流未切段）时保持占位防跳变。
  const shimmerVisible = computed(() => {
    const e = entry.value;
    if (!e || e.status !== 'translating') return false;
    return e.totalSegments === 0 || releasedCount.value < e.totalSegments;
  });

  // 段快照（未节流——节流写入发生在 watch 侧）：连续前缀 released 按 index 升序（选择函数
  // 保证），translated null/'' 滤除（选择函数已滤空串，此处 null 兜底防御）。
  const snapshot = computed<TranslationSnapshot>(() => {
    const e = entry.value;
    if (!e) return EMPTY_SNAPSHOT;
    const out: TranslationDisplayBlock[] = [];
    const texts: string[] = [];
    for (const seg of selection.value.released) {
      const text = seg.translated;
      if (text === null || text === '') continue;
      texts.push(text);
      out.push({ key: `${e.translationId}:${seg.index}`, index: seg.index, text });
    }
    return { text: texts.join('\n\n'), blocks: out };
  });

  // 快照 → JSON 串作为节流载荷（同一节流帧内 text/blocks 恒一致；JSON 开销：段≤1200 字符、
  // 50ms 一帧，量级与 use-stream 上屏同档）。
  watch(
    () => JSON.stringify(snapshot.value),
    (json) => {
      const tid = translationId.value;
      if (!tid) {
        displayTranslation.value = '';
        blocks.value = [];
        return;
      }
      throttleFor(tid)(json);
    },
    { immediate: true },
  );

  return { displayTranslation, blocks, translatedCount, releasedCount, totalSegments, shimmerVisible };
}

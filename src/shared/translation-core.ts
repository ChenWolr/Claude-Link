// translation-core.ts
// AI 回复翻译（2026-11-19 UI 五点批次 P5；2026-11-20 第三轮 R6 免费网页 MT 引擎组终稿）的纯逻辑层：
// 载荷类型 + 既有 9 常量与第三轮引擎组 4 常量 + 出厂端点/引擎种子（单一真相源）+ 切段（含
// 代码块判定）/哈希/translation 节 sanitize 纯函数。
// 先例 shared/topic-analyzer-core.ts 纯函数三端共用——主进程（translation-service /
// translation-engines 消费）、契约脚本（tdd-translation-core-verify / tdd-message-translate-verify
// 直跑单测）、渲染层（preload/web-bridge 类型引用）三方同一份实现，零运行时依赖。
//
// R6 置换（01 §5.2.6）：删 LLM/SSE 四件套（Anthropic 请求体构造 / SSE text_delta 解析 /
// message_stop 流结束判定 / system 翻译提示词），增出厂种子、引擎常量；hashSegment 与既有
// TRANSLATION_* 常量数值不动。
// 2026-11-22 扩容批次 p6/W5：注册/付费层（官方 API 付费引擎）与模板引擎整链移除——kind 白名单
// 收窄、付费引擎节流常量与官方端点常量删除、模板 DSL 的 body 渲染/responsePath 取值/模板校验
// 纯函数与凭据读路径视图随消费面整链移除（全链删净、删后零死引用）。
// 2026-11-22 扩容批次 p7/W4：baidu-web 死引擎清理 + google-gtx 用户裁决剔除（「谷歌先剔除掉」）
// ——kind 白名单收窄至五 kind 终态、出厂种子重排五元终序（bing→alibaba→qq→sogou→youdao，P3-4
// 直书）、两死端点常量删除、sanitize 增 W4 配置迁移三规则（死种子剔除/规范种子补齐/endpoint
// 剥离）。p8：P1-B 代理面回撤——translation 节出站代理地址字段删除、存量键 sanitize 剥离
// （T-迁-7）；useProxy 透传保留（机械休眠面，评审 P3-7：无出厂/UI 入口消费者，机械保留原样）。
// 2026-12-01 五项增强批次 P2：endpoint 配置面全量回撤——5 引擎固定官方域，全部 kind（含
// bing-web）endpoint 一律剥离（存量兼容只读废键），原按 kind 分流的剥离常量随之删除。
//
// 目标语言固定简体中文（03-实施计划.md 假设标注 #1：不引设置项，最小影响面；各内置引擎
// 适配器各自映射本引擎的简中字面）。
// 2026-11-23 批次 C1：isNoTranslateSegment——已是中文的段零送翻（译文=原文），见函数注释。
// 翻译对象 target 四元判别联合（kind 唯一判别——不用「同 kind 可选 messageId」形态，
// 可选字段的判别不唯一，幂等索引键会歧义，01 §5.1 修订说明）。

import type {
  TranslationConfig,
  TranslationEngineConfig,
  TranslationEngineKind,
} from './types/config';

// ── 载荷类型（ipc.ts 只放通道字面量，类型真相源在本文件） ──

/** 翻译对象：流式中正文=stream、流式中思考=thinking-stream；回合落库后由渲染层以
 *  message/thinking + messageId 重建（迁移）——同文段命中缓存零重译零重复请求。 */
export type TranslationTarget =
  | { kind: 'message'; messageId: string }
  | { kind: 'thinking'; messageId: string }
  | { kind: 'stream' }
  | { kind: 'thinking-stream' };

export type TranslationStatus = 'translating' | 'done' | 'error' | 'stopped';

/** GET_STATE 视图（刷新/重连后重挂载；状态源在主进程）。 */
export interface TranslationStateView {
  translationId: string;
  sessionId: string;
  target: TranslationTarget;
  status: TranslationStatus;
  /** 已译段（未译段缺席；段内全量替换语义）。 */
  segments: Array<{ index: number; translated: string | null }>;
  /** 当前切段总数（流式时随原文增长）。 */
  totalSegments: number;
  error?: string;
}

export type TranslationStartResult = { ok: true; translationId: string } | { ok: false; error: string };

/** 主→渲染推送载荷（TRANSLATION_EVENT，携 sessionId 供渲染层过滤）。 */
export interface TranslationEventPayload {
  translationId: string;
  sessionId: string;
  target: TranslationTarget;
  kind: 'started' | 'delta' | 'done' | 'error' | 'stopped';
  /** delta 所属段。 */
  segmentIndex?: number;
  /** delta：该段累计译文（段内全量替换，幂等）。第三轮起网页 MT 无流式：段完成即一帧
   *  delta=整段译文，payload 形态与消费端不变（01 §5.2.5）。 */
  text?: string;
  /** 进度（done/error/stopped 亦携带终值）。 */
  translatedSegments?: number;
  totalSegments?: number;
  error?: string;
}

// ── 一键探测（2026-11-20 第三轮 R6；TRANSLATE_PROBE 返回，通道本体属 p5b wiring 点） ──

/** 探测结果行：engines 按探测时配置序返回；latencyMs 非负毫秒；error=中文摘要供结果表直显。 */
export interface TranslationProbeEngineResult {
  id: string;
  kind: string; // TranslationEngineKind（类型定义在 shared/types/config.ts）
  ok: boolean;
  latencyMs: number;
  error?: string;
}

export interface TranslationProbeResult {
  ok: true;
  engines: TranslationProbeEngineResult[];
  /** 仅 apply=true 时携带：重排后的引擎 id 序列（UI 直接展示新序）。 */
  appliedOrder?: string[];
}

// ── 常量（单一真相源，主进程消费；渲染层只读 TRANSLATION_PUSH_THROTTLE_MS 作注释对照） ──

/** 源文本上限（≈12.5 万字极限拒绝线）。 */
export const TRANSLATION_MAX_SOURCE_CHARS = 100_000;
/** 单段上限（超长段硬切；仅对非代码块段生效——代码块段零送翻无引擎长度风险，§5.2 规则 5）。 */
export const TRANSLATION_SEGMENT_MAX_CHARS = 1_200;
/** 尾部碎段并入前段阈值。 */
export const TRANSLATION_MIN_TAIL_CHARS = 40;
/** 段数上限（防御性，先于 100k 字触发即拒）。 */
export const TRANSLATION_MAX_SEGMENTS = 400;
/** 每会话段缓存上限（LRU 淘汰）。 */
export const TRANSLATION_CACHE_MAX_SEGMENTS = 2_000;
/** 每会话在飞段请求数（引擎组礼貌限频第一层）。 */
export const TRANSLATION_CONCURRENCY = 2;
/** 段级总 deadline（跨引擎串联尝试封顶；5 引擎 × 10s = 50s < 60s，正常组不触顶）。 */
export const TRANSLATION_SEGMENT_TIMEOUT_MS = 60_000;
/** 单段响应累积上限。 */
export const TRANSLATION_RESPONSE_MAX_BYTES = 4 * 1024 * 1024;
/** 主进程 delta 推送节流（trailing 合帧）。 */
export const TRANSLATION_PUSH_THROTTLE_MS = 80;

// ── 第三轮（R6）引擎组常量（01 §5.1 常量块） ──

/** 单引擎单段尝试超时（网页接口快；5 引擎串联 50s < 段总 deadline 60s）。 */
export const TRANSLATION_ENGINE_TRY_TIMEOUT_MS = 10_000;
/** 单引擎探测超时（比段尝试略紧）。 */
export const TRANSLATION_PROBE_TIMEOUT_MS = 8_000;
/** 引擎 429 冷却（IP 级限频短期不恢复，冷却期内直接跳过该引擎；翻译与探测共享同表）。 */
export const TRANSLATION_ENGINE_429_COOLDOWN_MS = 60_000;
/** 探测固定短文本（en→zh，不写段缓存）。 */
export const TRANSLATION_PROBE_TEXT = 'Hello, world. This is a connectivity check.';

// ── bing-web 出厂域（§5.2.3 域名口径；P2 2026-12-01 起 endpoint 配置面全量回撤，此常量仅供
//  makeBingWeb 装配层消费——5 引擎固定官方域，配置条目 endpoint 剥离后不再有配置态覆盖面）。 ──

/** bing-web：出厂域（cn.bing.com；页面/接口 URL 由适配器按域名拼装，恒定不受配置影响）。 */
export const DEFAULT_BING_WEB_DOMAIN = 'cn.bing.com';

/** 出厂引擎种子（零配置开箱即译的组定义；p7/W4 终态五元序——bing 直连 LLM 形态打头，五个
 *  免费网页引擎全直连零代理依赖）。出卷清单 P3-4 直书五元序。
 *  id 用稳定可读字面（非随机 uuid）：种子需确定性，契约脚本与渲染层 defaultConfig 共用同份。 */
export const DEFAULT_TRANSLATION_ENGINES: TranslationEngineConfig[] = [
  { id: 'seed-bing-web', kind: 'bing-web', enabled: true, order: 0 },
  { id: 'seed-alibaba-web', kind: 'alibaba-web', enabled: true, order: 1 },
  { id: 'seed-volcengine-web', kind: 'volcengine-web', enabled: true, order: 2 },
  { id: 'seed-sogou-web', kind: 'sogou-web', enabled: true, order: 3 },
  { id: 'seed-youdao-web', kind: 'youdao-web', enabled: true, order: 4 },
];

// ── 纯函数：切段（第三轮返回形态 Array<{text, codeBlock}>，01 §5.2 规则 1~5） ──

const SENTENCE_SPLIT_RE = /(?<=[.!?。！？；;])/;

/** 规则 5：段落（行）以 ``` 开头即视为围栏开线；围栏闭线 = 以 ``` 开头的下一行；
 *  至文末未闭合防御性同判为代码（01 §5.2 规则 5）。 */
function isFenceOpen(trimmed: string): boolean {
  return trimmed.startsWith('```');
}

/**
 * 切段（第三轮引擎形态；段数/总长超限返回 null 由 service 映射「消息过长」拒绝）：
 * 1. 先按段落切——`\n\n` 与单个 `\n` 均作段落界（聊天消息少见严格空行），空白行滤除；
 * 2. 规则 5：``` 开头行开启围栏，吸收后续行直到 ``` 闭线（或文末防御性闭合）——整段标记
 *    codeBlock:true：不硬切、不发引擎请求（译文=原文）、照常入缓存与进度；行内代码
 *    （`foo` span）不做特殊处理；表格段送翻（codeBlock:false）；
 * 3. 非代码块段长 > SEGMENT_MAX(1200) 的，按句末标点二次切；仍超长的硬切 1200；
 * 4. 尾部 < MIN_TAIL(40) 的碎段并入前段——任何一侧为代码块段时不并入（围栏边界不因合并破坏）；
 * 5. 段数 > MAX_SEGMENTS(400) 或总长 > MAX_SOURCE_CHARS(100k) → null。
 * 空/纯空白 → []（service 侧空白拒绝的前置防御层）。
 */
export function segmentSourceText(source: string): Array<{ text: string; codeBlock: boolean }> | null {
  if (source.length > TRANSLATION_MAX_SOURCE_CHARS) return null;
  // 行级分组：围栏块吸收多行；普通行即段落（trim 滤空行）。
  const lines = source.split(/\r?\n/);
  interface RawBlock {
    text: string;
    codeBlock: boolean;
  }
  const blocks: RawBlock[] = [];
  let fenceBuf: string[] | null = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (fenceBuf !== null) {
      fenceBuf.push(line);
      if (isFenceOpen(trimmed)) {
        // 闭线（防御口径：任何 ``` 开头行都视为闭线）——围栏块定稿，内部行原样保全。
        blocks.push({ text: fenceBuf.join('\n').trim(), codeBlock: true });
        fenceBuf = null;
      }
      continue;
    }
    if (isFenceOpen(trimmed)) {
      fenceBuf = [trimmed];
      continue;
    }
    if (trimmed.length > 0) blocks.push({ text: trimmed, codeBlock: false });
  }
  if (fenceBuf !== null) {
    // 未闭合围栏防御性同判为代码（零送翻）。
    blocks.push({ text: fenceBuf.join('\n').trim(), codeBlock: true });
  }
  if (blocks.length === 0) return [];
  // 尾部碎段并入前段（阈值严格小于：恰 40 不并入；围栏块两侧均不并入）。
  if (blocks.length >= 2) {
    const last = blocks[blocks.length - 1];
    const prev = blocks[blocks.length - 2];
    if (
      last !== undefined &&
      prev !== undefined &&
      !last.codeBlock &&
      !prev.codeBlock &&
      last.text.length < TRANSLATION_MIN_TAIL_CHARS
    ) {
      blocks[blocks.length - 2] = { text: `${prev.text}\n\n${last.text}`, codeBlock: false };
      blocks.pop();
    }
  }
  const segments: Array<{ text: string; codeBlock: boolean }> = [];
  for (const block of blocks) {
    if (block.codeBlock) {
      // 规则 5：代码块段不硬切不二次切（零送翻无引擎长度风险）。
      segments.push({ text: block.text, codeBlock: true });
      continue;
    }
    if (block.text.length <= TRANSLATION_SEGMENT_MAX_CHARS) {
      segments.push({ text: block.text, codeBlock: false });
      continue;
    }
    // 句末标点二次切；切后仍超长的硬切 1200。
    for (const piece of block.text.split(SENTENCE_SPLIT_RE)) {
      if (piece.length === 0) continue;
      if (piece.length <= TRANSLATION_SEGMENT_MAX_CHARS) {
        segments.push({ text: piece, codeBlock: false });
        continue;
      }
      for (let i = 0; i < piece.length; i += TRANSLATION_SEGMENT_MAX_CHARS) {
        segments.push({ text: piece.slice(i, i + TRANSLATION_SEGMENT_MAX_CHARS), codeBlock: false });
      }
    }
  }
  if (segments.length > TRANSLATION_MAX_SEGMENTS) return null;
  return segments;
}

/** 缓存键：段原文的 FNV-1a 32 位 hex（确定性、无依赖、纯函数可单测；第三轮不动）。 */
export function hashSegment(source: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) {
    h ^= source.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

// ── 纯函数：无需翻译段判定（2026-11-23 批次 C1；主进程 fillSegments 消费，契约卷直跑单测）──
// 规则：去掉行内代码、链接地址/网址/邮箱、HTML 标签与实体后，剩余文本不含任何「非汉字的
// 字母或文字」（\p{L} 字母 + \p{M} 组合标记；拉丁/假名/谚文/西里尔/阿拉伯/天城体…均算）→ 无需
// 翻译。汉字 = \p{Script=Han}。Markdown 标记符号（* _ # > | - 等）全是标点/符号类，不在
// \p{L}\p{M} 内，对判定无影响，故不单独剥除。正则均为模块级常量，只配合 String.replace 使用
// （replace 对 g 正则自动复位 lastIndex，无共享状态风险）。
// 实施期补丁（C1-B12）：emoji 变体选择符 U+FE00–U+FE0F 属 \p{Mn}，01 计划代码形态的
// [\p{L}\p{M}] 会把它当「文字」误触发送翻（计划离线核对的盲区）——它是指示字形的格式记号、
// 不是字母或文字（契约 C1-2 口径），单独跳过；零宽连接符/零宽空格属 \p{Cf} 本就不命中。
const NO_TRANSLATE_INLINE_CODE_RE = /(`+)[\s\S]*?\1/g;          // 行内代码 `…` / ``…``
const NO_TRANSLATE_LINK_RE = /!?\[([^\]]*)\]\([^)]*\)/g;         // [text](url) / ![alt](url)：去 url 留可显示文本
const NO_TRANSLATE_LINK_DEF_RE = /^ {0,3}\[[^\]]+\]:.*$/gm;      // 引用式链接定义行 [id]: url
const NO_TRANSLATE_URL_RE = /https?:\/\/[^\s<>()\[\]"']+/gi;
const NO_TRANSLATE_WWW_RE = /www\.[^\s<>()\[\]"']+/gi;
const NO_TRANSLATE_EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const NO_TRANSLATE_HTML_TAG_RE = /<[^<>\n]+>/g;                  // HTML 标签 / Markdown 自动链接 <…>（不跨行）
const NO_TRANSLATE_ENTITY_RE = /&(?:#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g;
const HAN_CHAR_RE = /\p{Script=Han}/u;
const LETTER_OR_MARK_RE = /[\p{L}\p{M}]/u;
const VARIATION_SELECTOR_RE = /[\uFE00-\uFE0F]/u;

/** 段是否无需翻译（契约 C1-2）。入参 = 切段后的非代码块段原文；恒不抛错，空串返回 true。 */
export function isNoTranslateSegment(text: string): boolean {
  const rest = text
    .replace(NO_TRANSLATE_INLINE_CODE_RE, ' ')
    .replace(NO_TRANSLATE_LINK_RE, '$1')
    .replace(NO_TRANSLATE_LINK_DEF_RE, ' ')
    .replace(NO_TRANSLATE_URL_RE, ' ')
    .replace(NO_TRANSLATE_WWW_RE, ' ')
    .replace(NO_TRANSLATE_EMAIL_RE, ' ')
    .replace(NO_TRANSLATE_HTML_TAG_RE, ' ')
    .replace(NO_TRANSLATE_ENTITY_RE, ' ');
  for (const ch of rest) {
    if (HAN_CHAR_RE.test(ch)) continue;
    if (VARIATION_SELECTOR_RE.test(ch)) continue;
    if (LETTER_OR_MARK_RE.test(ch)) return false;
  }
  return true;
}

/** 汉字计数（\p{Script=Han} 码点数；for…of 按码点迭代，扩展区汉字算 1 个）。
 *  C2 源语言提示分类与 C3 中文保全校验共用。 */
export function countHanChars(text: string): number {
  let n = 0;
  for (const ch of text) {
    if (HAN_CHAR_RE.test(ch)) n += 1;
  }
  return n;
}

/** 段内是否含汉字。C2：有汉字 → 沿用「按英语处理」的提示；无汉字 → 引擎自动识别。
 *  按字面判定（段内出现汉字即算），不做 C1 那套剔除（契约 C2-1）。 */
export function hasHanChars(text: string): boolean {
  return countHanChars(text) > 0;
}

// ── 纯函数：中文保全校验（2026-11-23 批次 C3；主进程引擎组降级循环消费，契约卷直跑单测）──

/** C3 中文保全校验阈值：原文汉字数达到该值才校验（不足 3 的短混排段不校验——契约 C3-4）。 */
export const TRANSLATION_HAN_GUARD_MIN_SOURCE_HAN = 3;

// countHanChars 由 C2 引入，此处直接复用，不重复定义。

/** 引擎译文是否「把中文翻走了」（契约 C3-1 / C3-4）：原文汉字数 ≥ 3 且 译文汉字数 × 2 < 原文汉字数
 *  （「不足一半」取严格小于：原文 3 字 → 译文 ≤ 1 字判弃用、2 字保留；原文 5 字 → 2 弃用、3 保留）。 */
export function losesHanCharacters(source: string, translated: string): boolean {
  const srcHan = countHanChars(source);
  if (srcHan < TRANSLATION_HAN_GUARD_MIN_SOURCE_HAN) return false;
  return countHanChars(translated) * 2 < srcHan;
}

// ── 纯函数：端点模板占位渲染（{text}/{source}/{target} 三占位） ──
// 2026-11-22 扩容批次 p7/W4 后零消费面（唯一消费者 google-gtx 适配器已整链剔除）：机械保留
// 休眠——与 P1-B「代理传输机械保留」同口径（先剔除语义下将来引擎加回即恢复消费；通用纯
// 函数零副作用，无运行时开销面）。模板引擎的 body 渲染/responsePath 取值/模板合法性校验
// 已随 W5 p6 整链移除（零死引用）。

export interface TemplateRenderValues {
  /** {text} 实参：URL 侧强制 encodeURIComponent。 */
  text: string;
  /** {source} 实参：缺省 'en'。 */
  source?: string;
  /** {target} 实参：缺省 'zh-CN'。 */
  target?: string;
}

const PLACEHOLDER_RE = /\{(text|source|target)\}/g;

/**
 * URL 模板渲染：{text}/{source}/{target} 三占位单遍替换（{text} 走 encodeURIComponent，
 * 保留字不泄漏进 URL；占位外字符一律字面，未知花括号 token 原样保留）。
 */
export function renderTemplateUrl(template: string, values: TemplateRenderValues): string {
  return template.replace(PLACEHOLDER_RE, (_m, name: string) => {
    if (name === 'text') return encodeURIComponent(values.text);
    if (name === 'source') return values.source ?? 'en';
    return values.target ?? 'zh-CN';
  });
}

// ── 纯函数：translation 节读路径 sanitize（§5.2.2 纪律；config-manager 消费，契约可单测） ──

// 2026-11-22 扩容批次 p7/W4 终态五 kind（google-gtx/baidu-web 已随死引擎清理移出联合类型）；
// 2026-12-01 P1：2026-11-24 停服下线的原第三位免费引擎移出、volcengine-web（火山翻译）接入。
const ENGINE_KIND_WHITELIST: readonly TranslationEngineKind[] = [
  'bing-web',
  'alibaba-web',
  'volcengine-web',
  'sogou-web',
  'youdao-web',
];

/** W4 配置迁移规则①（契约钉死，评审 P1-5/P1-6）：已删除引擎的出厂种子 id——存量配置含这三
 *  id 的条目整条剔除（kind 白名单外已覆盖其正常形态；此规则兜「同 seed id 配越集/漂移 kind」
 *  的存量残留）；seed-youdao-web 保留（kind 存活、走 V2 重写后协议）。用户自定义 id 不受影响。
 *  2026-12-01 P1 追加 2026-11-24 停服下线引擎的出厂种子 id（字面见数组内新增项，整链移除）。 */
const DEAD_SEED_IDS: readonly string[] = ['seed-google-gtx', 'seed-baidu-web', 'seed-qq-transmart'];

/** 2026-12-01 五项增强批次 P2：endpoint 配置面全量回撤——5 引擎固定官方域，endpoint 无任何
 *  配置语义（存量兼容只读废键：类型字段保留供旧配置反序列化，读路径一律剥离）。原 W4 规则③
 *  「四 kind 剥离 + bing-web 域名口径保留」随 bing 前端输入框拆除升级为全 kind 剥离，
 *  按 kind 分流的剥离常量随之删除。 */

/**
 * translation 节 sanitize（读路径恒产出该键；写路径不清洗；旧配置缺键读出种子不报错、
 * 不迁移不升版）：
 * 1. kind 白名单外丢弃（越集 kind 条目静默剔除——p7/W4 起白名单五 kind 终态，存量付费通道/
 *    模板引擎/google/baidu 条目随此剔除）；enabled 非 boolean → true；order 非有限整数 →
 *    按数组序重排赋值；
 * 2. W4 规则①：id ∈ DEAD_SEED_IDS 的条目整条剔除；
 * 3. W4 规则②规范种子补齐：五规范种子凡 config 中缺席者（按 id 判定，缺 id 才补）自动追加，
 *    order =（在场条目最大 order + 1）起递增殿后（评审 P1-6 读法 B 钉：存量 bing(1)/youdao(2)
 *    的存量配置补齐终序 [bing,youdao,alibaba,volcengine,sogou] 且 order 单调无撞号）；在场条目的
 *    启停/排序不覆盖（用户显式 enabled:false 的种子仅缺 id 时补）；
 * 4. P2（2026-12-01）：endpoint 存量兼容只读废键——全部 kind（含 bing-web）一律剥离
 *    （空白/域名/带协议脏值均剥离，不报错不误禁引擎；5 引擎固定官方域由适配器装配层消费）；
 * 5. useProxy 透传保留（机械休眠面，评审 P3-7 口径：无出厂/UI 入口消费者，机械保留原样，
 *    将来引擎加回即恢复消费）；
 * 6. P1-B 代理面回撤（p8/W4）：存量出站代理地址键一律剥离（任意值型——字段已删，它存在的
 *    唯一理由是 google，google 已剔除；出站代理仅剩 env > 系统代理链）。
 * 7. D-07 order 归一（2026-12-01 P1）：规则②补齐（缺失种子按 maxOrder+1 递增殿后）后，再按
 *    order 升序稳定排序并原地重赋连续 order = 0, 1, ..., n-1——100% 保持用户相对优先级不变，
 *    满足「连续无跳号」契约；重复读取幂等（输入已连续时重赋为同值）。
 */
export function sanitizeTranslationConfig(raw: unknown): TranslationConfig {
  const rawEngines =
    typeof raw === 'object' && raw !== null && Array.isArray((raw as { engines?: unknown }).engines)
      ? ((raw as { engines: unknown[] }).engines)
      : null;
  const engines: TranslationEngineConfig[] = [];
  if (rawEngines) {
    for (const item of rawEngines) {
      if (typeof item !== 'object' || item === null) continue;
      const e = item as Partial<TranslationEngineConfig>;
      if (typeof e.kind !== 'string' || !ENGINE_KIND_WHITELIST.includes(e.kind as TranslationEngineKind)) continue;
      const kind = e.kind as TranslationEngineKind;
      const id = typeof e.id === 'string' && e.id.trim() !== '' ? e.id : `${kind}-${engines.length}`;
      // W4 规则①：已删除引擎的种子 id 整条剔除（seed-youdao-web 不在列，保留走 V2 协议）。
      if (DEAD_SEED_IDS.includes(id)) continue;
      const enabled = typeof e.enabled === 'boolean' ? e.enabled : true;
      const order = typeof e.order === 'number' && Number.isFinite(e.order) && Number.isInteger(e.order)
        ? e.order
        : engines.length;
      // P2（2026-12-01）：endpoint 存量兼容只读废键——全部 kind 一律剥离（含 bing-web），
      // 产出条目不含 'endpoint' 键（空白/域名/带协议脏值均剥离且不报错不误禁引擎）。
      const useProxy = typeof e.useProxy === 'boolean' ? e.useProxy : undefined;
      engines.push({
        id,
        kind,
        enabled,
        order,
        ...(useProxy !== undefined ? { useProxy } : {}),
      });
    }
  } else {
    // 缺键 → 出厂种子（深拷贝防调用方就地改写污染单一真相源）。
    for (const seed of DEFAULT_TRANSLATION_ENGINES) engines.push({ ...seed });
  }
  // W4 规则②规范种子补齐：按 id 判定缺席者自动追加（缺 id 才补、不覆盖在场条目；全在册时
  // 本步零操作）——order = 在场条目最大 order + 1 起递增殿后（零在场条目时从 0 起，等价种子
  // 缺省形态）。
  const presentIds = new Set(engines.map((e) => e.id));
  let nextOrder = engines.reduce((max, e) => (e.order > max ? e.order : max), -1) + 1;
  for (const seed of DEFAULT_TRANSLATION_ENGINES) {
    if (presentIds.has(seed.id)) continue;
    engines.push({ ...seed, order: nextOrder++ });
  }
  // D-07 order 归一（2026-12-01 P1）：按 order 升序稳定排序（Array.prototype.sort 稳定——同
  // order 保持追加序）后原地重赋连续 0..n-1。在场条目启停与相对优先级 100% 不变；重复读取幂等。
  engines.sort((a, b) => a.order - b.order);
  for (let i = 0; i < engines.length; i += 1) engines[i]!.order = i;
  // P1-B 代理面回撤（p8/W4）：translation 节的出站代理地址字段整链删除——它存在的唯一理由是
  // google（已剔除）。存量键不透传（任意值型一律剥，重构造产物天然剥离）；评审 P3-7 口径：
  // 无出厂/UI 入口消费者，机械保留原样。useProxy 透传保留（上方字段面注释）。
  return { engines };
}

/** target 形状判别（kind 唯一判别 + 消息类 target 的 messageId 非空串）——IPC 入口与 service 双保险。 */
export function isValidTranslationTarget(value: unknown): value is TranslationTarget {
  if (typeof value !== 'object' || value === null) return false;
  const t = value as { kind?: unknown; messageId?: unknown };
  if (t.kind === 'message' || t.kind === 'thinking') {
    return typeof t.messageId === 'string' && t.messageId.trim() !== '';
  }
  return t.kind === 'stream' || t.kind === 'thinking-stream';
}

// ── 纯函数：严格连续前缀释放（2026-11-27 P3；渲染层 use-translation-display 消费，契约卷直跑单测）──
// 解决并发切段乱序返回（concurrency=2 下段 1 先于段 0 完成）与免译段（中文/代码块 T=0 即译完）
// 在译文底部「空洞拼接 / 中文原段压底」的错位感：translating 态严格只交付 0..k 连续前缀，
// 第 k+1 段到达时与后方缓冲段按序一次释放；done/error/stopped 全量释放（error 不吞已译段）。

/** 段级译文条目（TranslationStateView.segments 元素同形；独立导出供选择函数签名引用）。 */
export interface TranslatedSegment {
  index: number;
  translated: string | null;
}

export interface ContiguousSelectionResult {
  /** 允许交付渲染的有序段落列表。 */
  released: TranslatedSegment[];
  /** 严格从 0 开始连续就绪的段数（0..k 共 k+1 段）。 */
  contiguousCount: number;
  /** 已完成翻译的总段数（含尚未释放的后方缓冲段，用于进度显示 X/Y）。 */
  completedCount: number;
  /** 是否存在因为前方段未就绪而被暂缓显示的后方已译段。 */
  hasBufferedTail: boolean;
}

/** 空选择结果（无 entry / 空段快照共用，零分配常量）。 */
export const EMPTY_CONTIGUOUS_SELECTION: ContiguousSelectionResult = {
  released: [],
  contiguousCount: 0,
  completedCount: 0,
  hasBufferedTail: false,
};

/**
 * 严格连续前缀选择（01 §3.1.1 精确算法）：
 * 1. byIndex 仅收录 translated.length > 0 的段；completedCount = byIndex.size；
 * 2. 从 i=0 递增收集严格连续前缀直到第一个缺口（上限 totalSegments>0 ? totalSegments : Infinity）；
 * 3. released 按 status 分支——translating：released = prefix（绝不跳号提前展示后方段）；
 *    done / error / stopped：按 index 升序释放全部有效段（error/stopped 不静默吞掉已译段落）；
 * 4. hasBufferedTail = completedCount > contiguousCount。
 * 纯函数零副作用（零 Vue/Node 依赖，tsx 直跑单测）；输入段数组顺序无关（内部按 index 归位）。
 */
export function selectContiguousPrefixSegments(
  segments: readonly TranslatedSegment[],
  status: TranslationStatus,
  totalSegments: number,
): ContiguousSelectionResult {
  const byIndex = new Map<number, TranslatedSegment>();
  for (const seg of segments) {
    if (typeof seg?.translated === 'string' && seg.translated.length > 0) byIndex.set(seg.index, seg);
  }
  const completedCount = byIndex.size;
  const limit = totalSegments > 0 ? totalSegments : Infinity;
  const prefix: TranslatedSegment[] = [];
  for (let i = 0; i < limit; i++) {
    const seg = byIndex.get(i);
    if (!seg) break;
    prefix.push(seg);
  }
  const contiguousCount = prefix.length;
  const released =
    status === 'translating'
      ? prefix
      : [...byIndex.values()].sort((a, b) => a.index - b.index);
  return { released, contiguousCount, completedCount, hasBufferedTail: completedCount > contiguousCount };
}

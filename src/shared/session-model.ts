// 会话当前实际模型的统一解析（doc：session-model-selector-design §4.3/§5.1/§5.3）。
// 单一真相源：渲染层触发器显示与主进程 spawn 注入共用同一函数，避免两端不一致。
//
// 唯一实际模型原则：会话只有一个当前实际模型（如 glm-4.6）；主流程与全部普通
// subagent 都用它。haiku/opus/sonnet/fable 只作为 Claude Code 内部兼容层存在——
// 每次 query 把 ANTHROPIC_DEFAULT_<ALIAS>_MODEL 全部映射到当前实际模型。

// 解析输入：主进程持解密 key；渲染层持 ProviderProfileView（无 key）。apiKey 为空串即无 key。
// models 结构上带可选 contextWindow（供应商库内完整 p.models 直接传入，仅类型窄化；
// 供消费方查 per-model 手动窗口覆盖）。
export interface ProviderModelSource {
  id: string;
  name: string;
  apiBaseUrl: string;
  apiKey: string;
  models: Array<{ id: string; contextWindow?: number | null }>;
}

export interface SessionModelSelection {
  providerOverride: string | null;
  modelOverride: string | null;
}

export interface LastUsedModel {
  providerId: string | null;
  modelId: string | null;
}

export interface ResolvedSessionModel {
  provider: {
    id: string;
    name: string;
    apiBaseUrl: string;
    apiKey: string;
    models: Array<{ id: string; contextWindow?: number | null }>;
  } | null;
  modelId: string | null;
  /** 会话 override 指向的供应商/模型已不在库中（发生了回退）——渲染层一次性 toast 用。 */
  invalidOverride: boolean;
}

// 解析顺序（文档 §4.3）：
//   provider = session.providerOverride（库中存在才有效）
//              ?? config.lastUsedProviderId（库中存在才有效）
//              ?? 库内第一个供应商
//   model    = session.modelOverride（必须 ∈ 该 provider.models，否则作废）
//              ?? lastUsedModelId（∈ 该 provider.models 才有效）
//              ?? 该 provider.models[0]
export function resolveSessionModel(
  session: SessionModelSelection,
  lastUsed: LastUsedModel | null,
  providers: ProviderModelSource[],
): ResolvedSessionModel {
  let invalidOverride = false;

  let provider =
    (session.providerOverride ? providers.find((p) => p.id === session.providerOverride) : undefined) ?? null;
  if (session.providerOverride && !provider) invalidOverride = true;
  if (!provider) provider = (lastUsed?.providerId ? providers.find((p) => p.id === lastUsed.providerId) : undefined) ?? null;
  if (!provider) provider = providers[0] ?? null;

  let modelId: string | null = null;
  if (provider) {
    if (session.modelOverride) {
      if (provider.models.some((m) => m.id === session.modelOverride)) {
        modelId = session.modelOverride;
      } else {
        invalidOverride = true;
      }
    }
    // P3（五项增强 2026-12-01）：lastUsed.modelId 借用前严格校验归属——lastUsed.providerId
    // 必须与当前解析出的 provider.id 同源，且模型确在该 provider 库内。缺 providerId 校验时，
    // 跨供应商同名模型（如 A、B 库各有 'shared-m'，lastUsed 属 B）会被串用进 A 会话，
    // 产出非法的 (A, B's-model) 混搭；不同源时一律回落 provider.models[0]。
    if (
      !modelId &&
      lastUsed?.modelId &&
      lastUsed.providerId === provider.id &&
      provider.models.some((m) => m.id === lastUsed.modelId)
    ) {
      modelId = lastUsed.modelId;
    }
    modelId ??= provider.models[0]?.id ?? null;
  }

  return {
    provider: provider
      ? {
          id: provider.id,
          name: provider.name,
          apiBaseUrl: provider.apiBaseUrl,
          apiKey: provider.apiKey,
          models: provider.models,
        }
      : null,
    modelId,
    invalidOverride,
  };
}

// 四别名统一映射 env（双保险第一层）：每次 query 把全部 ANTHROPIC_DEFAULT_*_MODEL
// 与 ANTHROPIC_MODEL 都钉到当前实际模型。别名仅作 Claude Code 内部兼容，用户侧不可见。
export function buildUnifiedModelEnv(modelId: string): Record<string, string> {
  return {
    ANTHROPIC_MODEL: modelId,
    ANTHROPIC_DEFAULT_SONNET_MODEL: modelId,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: modelId,
    ANTHROPIC_DEFAULT_OPUS_MODEL: modelId,
    ANTHROPIC_DEFAULT_FABLE_MODEL: modelId,
  };
}

// 连接三元组完整性（多供应商连接加固 Task 2）：把「会话当前实际连接」应用到 env 的规则
// 收口为纯函数，供 buildSpawnEnv（Options.env 通道）与 buildClaudeLinkSettingsBlock
// （Options.settings.env 通道）共用，两条通道规则永不分叉。规则：
//  1. BASE_URL 归一：非空 → 本供应商；空 → 删除（回落官方默认端点），严禁沿用
//     lastUsed 投影/advancedJson 里其它供应商的端点。
//  2. key 非空 → ANTHROPIC_API_KEY = 本供应商 key；key 为空（档案未配 key，认证走端点
//     侧白名单/外部登录态）→ 显式删除 ANTHROPIC_API_KEY。new-api 类网关按 key 分组判定
//     模型可用性，把 A 供应商的请求配上 B 的 key 会直接报
//     "Model X is not supported by any configured account in this group"。
//  3. ANTHROPIC_AUTH_TOKEN 一律清除：token 与 key 是互斥的两套凭据，override 生效时
//     不得让 advancedJson/env 残留的 token 伴随本供应商端点发送。
export interface SessionModelOverrideEnvInput {
  apiBaseUrl: string;
  apiKey: string;
  modelId: string;
}

export function applySessionOverrideEnv(
  env: Record<string, string>,
  override: SessionModelOverrideEnvInput,
): void {
  const overrideBaseUrl = override.apiBaseUrl.trim();
  if (overrideBaseUrl) {
    env.ANTHROPIC_BASE_URL = overrideBaseUrl;
  } else {
    delete env.ANTHROPIC_BASE_URL;
  }
  if (override.apiKey) {
    env.ANTHROPIC_API_KEY = override.apiKey;
  } else {
    delete env.ANTHROPIC_API_KEY;
  }
  delete env.ANTHROPIC_AUTH_TOKEN;
  if (override.modelId) {
    Object.assign(env, buildUnifiedModelEnv(override.modelId));
    // SMALL_FAST/SUBAGENT 也钉会话模型（context-circle-v2 D1.1）：全局 settings.json 的这两个
    // env 键此前在 env 通道无人覆盖→文件值泄漏生效，subagent/后台小模型会漂离会话当前模型。
    env.ANTHROPIC_SMALL_FAST_MODEL = override.modelId;
    env.CLAUDE_CODE_SUBAGENT_MODEL = override.modelId;
  }
}

// Agent/Task 工具调用级 model 改写判定（双保险第二层，纯函数供 canUseTool 与 selftest 共用）。
// 依据：调用级 model 优先于 agent 定义 frontmatter（sdk-tools.d.ts AgentInput.model），
// fork 天然继承 parent 不改。返回需要改写成的模型 ID；null = 无需改写。
const AGENT_MODEL_TOOL_NAMES = new Set(['Task', 'Agent']);

export function decideAgentModelOverride(
  toolName: string,
  input: Record<string, unknown>,
  currentModel: string | null,
): string | null {
  if (!currentModel || !AGENT_MODEL_TOOL_NAMES.has(toolName)) return null;
  if (input.subagent_type === 'fork') return null;
  return input.model === currentModel ? null : currentModel;
}

// 会话连接基线追踪与漂移提示（UI 打磨批 U3，计划 2026-11-30-ui-polish-8items）：
// 「会话上一回合实际生效连接」三元组基线收口为主进程内存状态机（不落 SQLite，
// 重启后老会话首发言视为重建基线不误报）。语义：
//  1. 首回合（该会话无既有基线，含应用重启后首次发言）→ 仅静默写入基线，零提示；
//  2. 三元组全等（providerId/providerName/modelId）→ 零输出；
//  3. 任一字段不同 → 基线刷新为本回合连接，并产出精简文案
//     `已由<旧供应商> / <旧模型> 改变为 <新供应商> / <新模型>`；
//  4. 会话删除 → clearSession 清基线；应用重启 → clearAll 全清。
export interface ConnectionEndpointSnapshot {
  providerId: string | null;
  providerName: string | null;
  modelId: string | null;
}

/**
 * 格式化会话中途连接切换系统消息（U3）：严格输出「已由<旧供应商> / <旧模型> 改变为
 * <新供应商> / <新模型>」；任一侧为库外/缺省链（null/undefined/纯空白）时给明确可读
 * 占位，绝不出现 null/undefined 字面量。
 */
export function formatConnectionDriftMessage(
  prev: Pick<ConnectionEndpointSnapshot, 'providerName' | 'modelId'>,
  current: Pick<ConnectionEndpointSnapshot, 'providerName' | 'modelId'>,
): string {
  const fmt = (v: Pick<ConnectionEndpointSnapshot, 'providerName' | 'modelId'>): string => {
    const provider = (v.providerName ?? '').trim() || '默认配置';
    const model = (v.modelId ?? '').trim() || '默认模型';
    return `${provider} / ${model}`;
  };
  return `已由${fmt(prev)} 改变为 ${fmt(current)}`;
}

export interface ConnectionDriftTracker {
  /** 记录本回合连接并与该会话基线比对：null=零漂移；非 null=精简切换文案（基线已同步刷新）。 */
  recordAndCheck(sessionId: string, current: ConnectionEndpointSnapshot): string | null;
  clearSession(sessionId: string): void;
  clearAll(): void;
}

export function createConnectionDriftTracker(): ConnectionDriftTracker {
  const lastBySession = new Map<string, ConnectionEndpointSnapshot>();
  return {
    recordAndCheck(sessionId: string, current: ConnectionEndpointSnapshot): string | null {
      const prev = lastBySession.get(sessionId);
      // 基线随本次调用先记后比（hb10-PRV-03 同值重试不双发；A→B→C 逐轮递进）。
      lastBySession.set(sessionId, current);
      // U3：首回合（含应用重启后对既有会话的首次发言）仅静默建基线，不产出提示。
      if (!prev) return null;
      // 三元组判等（hb12-PRV-03：providerId 区分同名供应商）。
      if (prev.providerName === current.providerName && prev.modelId === current.modelId && prev.providerId === current.providerId) return null;
      return formatConnectionDriftMessage(prev, current);
    },
    clearSession(sessionId: string): void {
      lastBySession.delete(sessionId);
    },
    clearAll(): void {
      lastBySession.clear();
    },
  };
}

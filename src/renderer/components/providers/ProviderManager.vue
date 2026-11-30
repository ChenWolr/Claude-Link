<script lang="ts">
// hb10-PRV-05（hb13-v A10 补实施）：persistModels 串行链的模块级承载——跨组件实例共用一条
// promise 链，连点/并发编辑依次落库不丢更新。A5（D02-F1）补齐承诺的「后写基于最新列表重算」：
// 链上只传 mutator（收最新 models 返回新数组的纯函数），落库经 provider-store 的
// updateProviderModels 写时重算，点击时快照不再进入链内。
let providerPersistChain: Promise<void> = Promise.resolve();

export default { name: 'ProviderManagerPage' };
</script>
<script setup lang="ts">
// ProviderManager.vue — 连接页容器（r9 定版布局）。
// 左：供应商列表栏（新建按钮 + 条目：名称/域名/模型数）；右：详情框（查看 / 新建表单切换）。
// 设置页 = 可选项库：无「使用中/默认模型」选用语义（选用在会话内）。
// 滚动全部发生在面板内部（左栏条目 / 右侧模型区），卡头（查询模型）与表尾（职责说明）常驻。
import { computed, nextTick, ref, watch, onMounted, onUnmounted } from 'vue';
import { useProviderStore } from '../../stores/provider-store';
import { useInteractionStore } from '../../stores/interaction-store';
import ProviderEditor from './ProviderEditor.vue';
import ProviderModelList from './ProviderModelList.vue';
import ProviderModelPicker from './ProviderModelPicker.vue';
import type { ModelInfo, ProviderModel, ProviderProfileView } from '../../../shared/types/config';
import { providerModelWindowInputError } from '../../../shared/model-context-windows';

const store = useProviderStore();
const interactionStore = useInteractionStore();

const selectedId = ref<string | null>(null);
const creating = ref(false);
const editing = ref(false);

// P5（ui-v2 round-001）：双卡等高占位的两个内部滚动体——左列表（新建成功滚底、切换保位）
// 与右模型区（同供应商新增模型滚底、删除/测试保位）。
const plistItemsRef = ref<HTMLElement | null>(null);
const mscrollRef = ref<HTMLElement | null>(null);

const providers = computed(() => store.providers);
const current = computed<ProviderProfileView | null>(
  () => providers.value.find((p) => p.id === selectedId.value) ?? null,
);

let unbindProviders: (() => void) | null = null;
onMounted(() => {
  unbindProviders = store.ensureLoaded();
});
onUnmounted(() => {
  unbindProviders?.();
});

// 库刷新后（删除/撤销/别处变更）兜底选中态。
watch(providers, (list) => {
  if (creating.value || editing.value) return;
  if (!list.some((p) => p.id === selectedId.value)) {
    selectedId.value = list[0]?.id ?? null;
  }
}, { immediate: true });

// P5-T15/T16：同供应商内模型数增长（新增模型）→ nextTick 滚底呈现新行；删除（len 减）、
// 窗口改写（len 不变）、切换供应商（id 变）均不触达 .mscroll scrollTop（保位不误滚）。
// 首次装载（prev 为空）不滚，避免进页即跳底。
watch(() => {
  const p = current.value;
  return p ? { id: p.id, len: p.models.length } : null;
}, async (cur, prev) => {
  // 双守卫：同供应商（切换不滚）+ 长度增长（删除/窗口改写不滚）。
  const grew = cur !== null && prev !== null && cur.id === prev.id && cur.len > prev.len;
  if (!grew) return;
  await nextTick();
  const el = mscrollRef.value;
  if (el) el.scrollTop = el.scrollHeight;
});

// ── 轻量 toast（含撤销动作）─────────────────────────────────────────
interface ToastItem {
  key: number;
  message: string;
  action?: { label: string; fn: () => void };
}
const toasts = ref<ToastItem[]>([]);
let toastSeq = 0;

function pushToast(message: string, action?: { label: string; fn: () => void }): void {
  const key = ++toastSeq;
  toasts.value.push({ key, message, action });
  const kill = () => {
    toasts.value = toasts.value.filter((t) => t.key !== key);
  };
  window.setTimeout(kill, action ? 5000 : 2600);
}

function host(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

// ── 选择 / 新建 ──────────────────────────────────────────────────────
function selectProvider(id: string): void {
  selectedId.value = id;
  creating.value = false;
  editing.value = false;
}

function toggleCreating(): void {
  creating.value = !creating.value;
  editing.value = false;
}

function startEditing(): void {
  if (!current.value) return;
  editing.value = true;
  creating.value = false;
}

async function handleEditorSave(payload: { id?: string; name: string; note: string; apiBaseUrl: string; apiKey?: string; clearApiKey?: boolean }): Promise<void> {
  const name = payload.name.trim();
  const note = payload.note.trim();
  const apiBaseUrl = payload.apiBaseUrl.trim();
  const apiKey = payload.apiKey?.trim();
  if (!name || !apiBaseUrl) {
    pushToast('名称和请求地址为必填');
    return;
  }
  try {
    // A5（D02-F1）：编辑保存入串行链——更新路径在链位执行时现取 store 最新 models（不再携带
    // 点击时快照），与在飞模型增删不再互相整表覆盖；档案字段（name/note/apiBaseUrl）仍以表单
    // 为准。新建路径无 models 语义，不入链直接保存。
    const persist = async (): Promise<ProviderProfileView> => {
      if (payload.id) {
        const latestProvider = store.providers.find((p) => p.id === payload.id);
        return store.save({
          id: payload.id,
          name,
          note,
          apiBaseUrl,
          ...(apiKey ? { apiKey } : {}),
          // B7（D02-F4）：密钥清除请求透传（表单已确保输入新 key 时不出此标记）。
          ...(payload.clearApiKey ? { clearApiKey: true } : {}),
          models: latestProvider?.models,
        });
      }
      return store.save({ name, note, apiBaseUrl, ...(apiKey ? { apiKey } : {}) });
    };
    // A5 复核补丁：更新路径除入链外还须延伸链头（镜像 persistModels 的续链写法）——否则
    // 编辑保存在飞窗口内入链的模型操作（如撤销 toast 回添）会挂到已结算旧链头上并发执行，
    // 整表替换语义下后到者把刚保存的档案字段/模型整条覆盖。结算后归一为 void 续链（编辑
    // 保存失败同样不断链，错误仍由下方 catch 就地 toast）。
    let view: ProviderProfileView;
    if (payload.id) {
      const chained = providerPersistChain.then(persist);
      providerPersistChain = chained.then(() => undefined, () => undefined);
      view = await chained;
    } else {
      view = await persist();
    }
    selectedId.value = view.id;
    creating.value = false;
    editing.value = false;
    // P5-T14：新建供应商成功 → 左列表滚底呈现新项（新项追加在列表末尾）；编辑保存不滚（保位）。
    if (!payload.id) {
      await nextTick();
      const listEl = plistItemsRef.value;
      if (listEl) listEl.scrollTop = listEl.scrollHeight;
    }
    pushToast(payload.id ? `供应商「${view.name}」已更新` : `已创建供应商「${view.name}」，点「查询模型」开始添加模型`);
  } catch (error) {
    pushToast(error instanceof Error ? error.message : payload.id ? '更新供应商失败' : '创建供应商失败');
  }
}

function handleEditorCancel(): void {
  creating.value = false;
  editing.value = false;
}

// ── 删除供应商（破坏性 → 确认弹窗 + 撤销）────────────────────────────
async function handleDeleteProvider(): Promise<void> {
  const p = current.value;
  if (!p) return;
  const ok = await interactionStore.requestConfirm({
    title: `删除供应商「${p.name}」？`,
    message: `将同时删除其 ${p.models.length} 个模型配置。正在使用它的会话将回退到当前默认供应商（下一条消息起生效），新建会话不能再选它。删除后可撤销。`,
    confirmText: '删除',
    cancelText: '取消',
    danger: true,
  });
  if (!ok) return;
  try {
    await store.remove(p.id);
    pushToast(`已删除供应商「${p.name}」`, {
      label: '撤销',
      fn: () => {
        void store
          .restoreDeleted()
          .then((view) => {
            selectedId.value = view.id;
            pushToast('已恢复到列表末尾'); // hb12 附录 C/PRV-V04：告知恢复结果与位置
          })
          .catch(() => pushToast('撤销失败'));
      },
    });
  } catch (error) {
    pushToast(error instanceof Error ? error.message : '删除供应商失败');
  }
}

// ── 模型增删（models 数组整体替换，撤销可回放）────────────────────────
// hb10-PRV-05（hb13-v A10 补实施）：操作入模块级串行链依次落库——旧实现并发保存互相覆盖
// （连点/添加+撤销交错丢更新）；调用方 await 本函数返回的链位，toast 提示时已真正落库。
// 单次失败不断链（chained.catch 续链），失败 toast 仍由调用方在自身链位上提示。
// A5（D02-F1）：链内只传 mutator（写时重算）——doPersist 执行时才基于 store 最新 models
// 应用变更，连续快速添加的后写不再用点击时旧快照整表覆盖先写。
async function persistModels(providerId: string, mutate: (latest: ProviderModel[]) => ProviderModel[]): Promise<void> {
  const doPersist = async (): Promise<void> => {
    await store.updateProviderModels(providerId, mutate);
  };
  const chained = providerPersistChain.then(doPersist);
  providerPersistChain = chained.catch(() => undefined);
  await chained;
}

async function handleModelAdd(info: Pick<ModelInfo, 'id' | 'name' | 'maxTokens'>, source: ProviderModel['source']): Promise<void> {
  const p = current.value;
  if (!p) return;
  // hb10-PRV-06（hb13-v A10 补实施）：不合规 ID 前置拦截（查询列表可含脏条目，入库时会被
  // sanitizeProviderModels 静默丢弃）——如实计数提示，toast 不再谎报已添加。
  if (!/^[\w.\-:/]+$/.test(info.id)) {
    pushToast(`1 个模型 ID 不合规被忽略：「${info.id}」（仅允许字母/数字/下划线/点/连字符/冒号/斜杠）`);
    return;
  }
  if (p.models.some((m) => m.id === info.id)) {
    pushToast(`「${info.id}」已在列表中，不可重复添加`);
    return;
  }
  // A5：链内写时重算——执行时刻基于最新列表再查重（连点同 id 时第二次在链内被拦为 no-op），
  // 并以最新列表为基底追加，不携带点击时快照。
  try {
    await persistModels(p.id, (latest) => {
      if (latest.some((m) => m.id === info.id)) return latest;
      return [
        ...latest,
        { id: info.id, name: info.name || info.id, maxTokens: info.maxTokens ?? 0, source, addedAt: Date.now() },
      ];
    });
    pushToast(`已添加模型 ${info.id} 到「${p.name}」`);
  } catch (error) {
    pushToast(error instanceof Error ? error.message : '添加模型失败');
  }
}

function handleQueriedAdd(info: ModelInfo): void {
  void handleModelAdd(info, 'queried');
}

function handleManualAdd(id: string): void {
  void handleModelAdd({ id, name: id, maxTokens: 0 }, 'manual');
}

async function handleModelRemove(model: ProviderModel, index: number): Promise<void> {
  const p = current.value;
  if (!p) return;
  // A5：链内按模型 id 过滤（点击时 index 在交错窗口内不稳定，不作删除依据）。
  try {
    await persistModels(p.id, (latest) => latest.filter((m) => m.id !== model.id));
    pushToast(`已删除模型 ${model.id}`, {
      label: '撤销',
      fn: () => {
        const fresh = store.providers.find((x) => x.id === p.id);
        if (!fresh) {
          pushToast('撤销失败：供应商已不存在');
          return;
        }
        void persistModels(p.id, (latest) => {
          // A5：链内写时重算回添——已在（并发回添）为 no-op；否则按撤销时 index 插回最新列表。
          if (latest.some((m) => m.id === model.id)) return latest;
          const next = [...latest];
          next.splice(Math.min(index, next.length), 0, model);
          return next;
        }).catch(() => pushToast('撤销失败'));
      },
    });
  } catch (error) {
    pushToast(error instanceof Error ? error.message : '删除模型失败');
  }
}

// ── 窗口覆盖提交（方案 E2）────────────────────────────────────────────
// raw 为子组件 trim 后输入（空串 = 清除覆盖）。行内浮层已实时拦截非法值，此处再校验一次
// 兜底；写入走 persistModels 串行链——链内按 id 对最新列表重查改写（A5 同款纪律，链外
// 点击时快照不进入），清除写 null 保持键存在（与 sanitize 的未设置语义兼容）。
async function handleModelWindowSet(model: ProviderModel, raw: string): Promise<void> {
  const p = current.value;
  if (!p) return;
  const error = providerModelWindowInputError(raw);
  if (error !== null) {
    pushToast(error);
    return;
  }
  try {
    await persistModels(p.id, (latest) => latest.map((m) => (
      m.id === model.id
        ? { ...m, ...(raw === '' ? { contextWindow: null } : { contextWindow: Number(raw) }) }
        : m
    )));
    pushToast(raw === ''
      ? `已清除 ${model.id} 上下文窗口覆盖`
      : `已更新 ${model.id} 上下文窗口 ${Number(raw).toLocaleString()} token`);
  } catch (saveError) {
    pushToast(saveError instanceof Error ? saveError.message : '更新上下文窗口失败');
  }
}
</script>

<template>
  <div class="pm">
    <!-- 左：供应商列表卡（P5 ui-v2：独立双卡左卡，grid clamp 列定宽；头部固定、仅列表体内滚）-->
    <aside class="plist" aria-label="供应商列表">
      <div class="plist-head">
        <div class="plist-meta">
          <h2>选择供应商</h2>
          <span class="count">{{ providers.length }} 个</span>
        </div>
        <button type="button" :class="['plist-add', { active: creating }]" @click="toggleCreating">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>新建供应商
        </button>
      </div>
      <div ref="plistItemsRef" class="plist-items">
        <button
          v-for="p in providers"
          :key="p.id"
          type="button"
          :class="['pitem', { sel: p.id === selectedId && !creating }]"
          :aria-current="p.id === selectedId && !creating"
          @click="selectProvider(p.id)"
        >
          <span class="meta">
            <span class="name" :title="p.name">{{ p.name }}</span>
            <span class="host" :title="p.apiBaseUrl">{{ host(p.apiBaseUrl) }}</span>
            <!-- hb10 P2-4：safeStorage 解密失败=密钥损坏，行内徽标替代「未设置」误导 -->
            <span v-if="p.apiKeyBroken" class="key-broken">密钥损坏，请重新输入</span>
          </span>
          <span class="mcount">{{ p.models.length }} 模型</span>
        </button>
      </div>
      <!-- X15（R02-F2）：空态区分——load 失败（store.error 非空）不再误显「还没有供应商」引导
           重复建档；文案-only（组件内无既有重载按钮/刷新链，重试 = 重进设置页重挂载 ensureLoaded）。 -->
      <div v-if="providers.length === 0" :class="['plist-empty', { 'plist-empty--error': store.error }]">{{ store.error ? '供应商加载失败，请重试' : '还没有供应商，点上方「新建供应商」创建。' }}</div>
    </aside>

    <!-- 右：详情框（查看 / 新建表单，紧挨左栏共享圆角）-->
    <section class="pdetail">
      <!-- 新建/编辑供应商：表单渲染在与详情同一个框里（新建再点新建按钮收起，编辑经详情框「编辑」进入）-->
      <ProviderEditor
        v-if="creating || editing"
        :key="editing ? 'edit-' + (current?.id ?? '') : 'create'"
        :id="editing ? current?.id : undefined"
        :initial-name="editing ? current?.name : undefined"
        :initial-note="editing ? current?.note : undefined"
        :initial-api-base-url="editing ? current?.apiBaseUrl : undefined"
        :has-api-key="editing ? current?.hasApiKey : undefined"
        @save="handleEditorSave"
        @cancel="handleEditorCancel"
      />

      <div v-else-if="current" class="card">
        <div class="d-head">
          <div class="d-ava" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="8" rx="2"/><rect x="2" y="14" width="20" height="8" rx="2"/><line x1="6" y1="6" x2="6.01" y2="6"/><line x1="6" y1="18" x2="6.01" y2="18"/></svg>
          </div>
          <div class="d-title">
            <div class="row1"><h2>{{ current.name }}</h2></div>
            <div class="sub">
              <span>地址 <code>{{ current.apiBaseUrl }}</code></span>
              <span v-if="current.note">备注 {{ current.note }}</span>
            </div>
          </div>
          <div class="d-actions">
            <button class="btn" type="button" aria-label="编辑供应商" @click="startEditing">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L8 18l-4 1 1-4Z"/></svg>编辑
            </button>
            <button class="btn ghost-danger" type="button" aria-label="删除供应商" @click="handleDeleteProvider">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>删除
            </button>
          </div>
        </div>
        <div class="card-head">
          <h3>我的模型</h3>
          <span class="card-head__count">{{ current.models.length }} 个</span>
          <div class="spacer" />
          <ProviderModelPicker
            :key="current.id"
            :provider="current"
            @add="handleQueriedAdd"
            @manual-add="handleManualAdd"
            @toast="(msg: string) => pushToast(msg)"
          />
        </div>
        <div ref="mscrollRef" class="mscroll">
          <ProviderModelList
            :key="current.id"
            :provider-id="current.id"
            :models="current.models"
            @remove="handleModelRemove"
            @toast="(msg: string) => pushToast(msg)"
            @set-window="handleModelWindowSet"
          />
        </div>
        <div class="pm-foot">设置页只维护可选的供应商与模型；会话中可自由选用任意供应商 / 模型。</div>
      </div>

      <div v-else class="card pempty">
        <!-- X15（R02-F2）：同左栏——失败态与真空库区分，不再误导「数据为空」。 -->
        <div v-if="store.error" class="empty empty--error">供应商加载失败，请重试</div>
        <div v-else class="empty">还没有供应商。点左侧<b>「新建供应商」</b>开始。</div>
      </div>
    </section>

    <!-- toast 栈（固定底部居中，支持撤销）-->
    <Teleport to="body">
      <div class="toast-wrap" aria-live="polite">
        <div v-for="t in toasts" :key="t.key" class="toast">
          <span>{{ t.message }}</span>
          <button v-if="t.action" type="button" @click="t.action.fn(); toasts = toasts.filter((x) => x.key !== t.key)">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>{{ t.action.label }}
          </button>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
/* P5（ui-v2）：左右独立双卡 grid（原型 conn-grid）——左卡 clamp 列、右卡 minmax(0,1fr)；
   flex:1 + height:100% + min-height:0 接住 .wb-connection 的全高弹性链，align-items:stretch
   让 0~N 个供应商时双卡始终上下等高齐平；全程零写死 px/vh 高度（缩放不溢出）。 */
.pm {
  display: grid;
  grid-template-columns: clamp(188px, 26%, 248px) minmax(0, 1fr);
  gap: clamp(12px, 1.6vw, 16px);
  align-items: stretch;
  flex: 1;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}

/* 窄容器（workbench < 460px）：供应商列表卡 + 详情卡折为上下堆叠单列，且整体垂直滚动，
   避免左卡把详情列压到不可达、也避免堆叠后详情区 mscroll 被 flex:1 压到 0 高度导致
   「看不到下面内容」。断点 460 保证双栏态下详情区 ≥ 230px（460×0.74−gap≈330）。
   容器查询锚点是父级 .wb-connection（声明 container-type:inline-size，见 ConfigPage），
   不是 .pm 自身——容器查询不能作用于容器自己。 */
@container (max-width: 460px) {
  .pm {
    grid-template-columns: minmax(0, 1fr);
    overflow-y: auto;
  }
  /* .pm .plist / .pm .pdetail / .pm .card 提高特异性（0,2,0 > 0,1,0），压过源码后文
     同属性的普通规则，不依赖声明顺序。堆叠态退回 auto 高度（.pm 内滚接管），卡片恢复
     独立圆角（上卡圆顶、下卡圆底）。 */
  .pm .plist {
    width: 100%;
    height: auto;
    flex: none;
    border-radius: var(--radius-md) var(--radius-md) 0 0;
  }
  .pm .plist-items {
    flex: none;
    max-height: 12rem;
    overflow-y: auto;
  }
  .pm .pdetail {
    height: auto;
    flex: none;
  }
  .pm .card {
    height: auto;
    flex: none;
    border-radius: 0 0 var(--radius-md) var(--radius-md);
  }
  .pm .mscroll {
    flex: none;
    overflow-y: visible;
  }
}

/* ── 左侧供应商列表卡（P5：独立双卡左卡，原型 conn-list-card 形态）──
   height:100% + min-height:0 与 grid stretch 配合：0~3 个供应商不塌缩、超长不撑破视口，
   头部固定、仅 .plist-items 内部滚动。 */
.plist {
  height: 100%;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  /* 原型 conn-list-card 1:1：圆角 12px（--radius-md 卡片档）、底色 --color-panel */
  border-radius: var(--radius-md);
  border: 1px solid var(--color-border);
  background: var(--color-panel);
  overflow: hidden;
}

.plist-head {
  padding: 0.625rem 0.625rem 0.5625rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  border-bottom: 1px solid color-mix(in srgb, var(--color-border) 75%, transparent);
  flex: none;
}

.plist-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 0.125rem;
}

.plist-meta h2 {
  margin: 0;
  font-size: 0.71875rem;
  font-weight: 600;
  color: var(--color-text-muted);
}

.plist-meta .count {
  font-size: 0.71875rem;
  color: var(--color-text-muted);
  font-variant-numeric: tabular-nums;
}

.plist-add {
  width: 100%;
  height: 2.125rem;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.375rem;
  padding: 0 0.5rem;
  font-size: 0.8125rem;
  font-weight: 600;
  color: var(--color-accent-strong);
  background: color-mix(in srgb, var(--color-accent) 8%, var(--color-panel-soft));
  border: 1px dashed color-mix(in srgb, var(--color-accent) 45%, transparent);
  border-radius: var(--radius-sm);
  transition: background var(--duration-fast) var(--ease-out);
  flex: none;
  cursor: pointer;
}

.plist-add:hover {
  background: color-mix(in srgb, var(--color-accent) 16%, transparent);
}

.plist-add.active {
  border-style: solid;
  background: color-mix(in srgb, var(--color-accent) 16%, transparent);
}

/* 列表滚动体（P5-T2/T13/T14）：仅此区域内部滚动；ref=plistItemsRef 供新建滚底/切换保位。 */
.plist-items {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  padding: 0.5rem 0.5rem 0.625rem;
  gap: 0.25rem;
}

/* 设置页滚动容器：供应商列表溢出时常驻低对比度滚动条（同 ConfigPage 行为/外观卡，避免
   全局 overlay 滚动条在表单溢出时无提示）。 */
.plist-items::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--color-text-muted) 28%, transparent);
}

.plist-items::-webkit-scrollbar-thumb:hover {
  background: var(--color-text-muted);
}

.pitem {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: center;
  gap: 0.5rem;
  width: 100%;
  flex-shrink: 0;
  text-align: left;
  border: 0;
  background: transparent;
  padding: 0.625rem;
  border-radius: var(--radius-sm);
  transition: background var(--duration-fast) var(--ease-out);
  cursor: pointer;
}

.pitem:hover {
  background: color-mix(in srgb, var(--color-text) 4%, transparent);
}

.pitem.sel {
  background: color-mix(in srgb, var(--color-accent) 13%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--color-accent) 38%, transparent);
}

.pitem:focus-visible,
.btn:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

.pitem .meta {
  min-width: 0;
}

.pitem .meta .name {
  display: block;
  font-size: 0.875rem;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pitem .meta .host {
  display: block;
  font-size: 0.71875rem;
  color: var(--color-text-muted);
  font-family: var(--font-mono, ui-monospace, monospace);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* hb10 P2-4：密钥损坏徽标 */
.pitem .meta .key-broken {
  display: block;
  font-size: 0.6875rem;
  color: var(--color-danger);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pitem .mcount {
  font-size: 0.6875rem;
  color: var(--color-text-muted);
  background: color-mix(in srgb, var(--color-text) 7%, transparent);
  padding: 0.125rem 0.4375rem;
  border-radius: var(--radius-pill);
  font-variant-numeric: tabular-nums;
}

.plist-empty {
  padding: 0.375rem 1rem 1rem;
  font-size: 0.78125rem;
  color: var(--color-text-muted);
  flex: none;
}

/* X15（R02-F2）：加载失败态文案——danger 色与真空库 muted 引导区分（同 key-broken 徽标引用形态）。 */
.plist-empty--error {
  color: var(--color-danger);
}

/* ── 右侧详情卡（P5：独立双卡右卡）── */
.pdetail {
  height: 100%;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

/* overflow: visible（原型 conn-detail 同款）：ProviderModelPicker 下拉可溢出卡片不被裁切；
   顶/底块（.d-head / .pm-foot）显式圆角补齐视觉。 */
.card {
  height: 100%;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: visible;
  background: var(--color-panel-soft);
  border: 1px solid var(--color-border);
  border-radius: var(--radius-md);
}

/* 模型列表滚动体（P5-T3/T15/T16）：仅此区域内部滚动；ref=mscrollRef 供新增滚底。 */
.mscroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
}

/* 设置页滚动容器：模型列表溢出时常驻低对比度滚动条（同左栏 plist-items）。 */
.mscroll::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--color-text-muted) 28%, transparent);
}

.mscroll::-webkit-scrollbar-thumb:hover {
  background: var(--color-text-muted);
}

.card-head {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  padding: 1rem 1.25rem 0;
  flex-wrap: wrap;
  flex: none;
}

.card-head h3 {
  margin: 0;
  font-size: 1rem;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.card-head__count {
  font-size: 0.75rem;
  color: var(--color-text-muted);
}

.card-head .spacer {
  flex: 1;
}

.d-head {
  padding: 1.125rem 1.25rem;
  display: flex;
  align-items: flex-start;
  gap: 0.875rem;
  flex: none;
  /* .card overflow:visible 后顶角显式补圆（原型 conn-dhead 11px 同位）。 */
  border-radius: var(--radius-md) var(--radius-md) 0 0;
}

.d-ava {
  width: 2.5rem;
  height: 2.5rem;
  flex: none;
  border-radius: var(--radius-sm);
  display: grid;
  place-items: center;
  background: color-mix(in srgb, var(--color-accent) 15%, var(--color-panel));
  color: var(--color-accent-strong);
}

.d-title {
  flex: 1;
  min-width: 0;
}

.d-title .row1 {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.d-title h2 {
  margin: 0;
  font-size: 1.0625rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.d-title .sub {
  margin-top: 0.1875rem;
  font-size: 0.8125rem;
  color: var(--color-text-muted);
  display: flex;
  gap: 0.875rem;
  flex-wrap: nowrap;
  overflow: hidden;
}

/* 地址/备注超长时省略号截断（不再换行堆叠挤高标题区）；地址列优先收缩、备注列不收缩。 */
.d-title .sub span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.d-title .sub span:first-child {
  flex: 1;
}

.d-title .sub span:not(:first-child) {
  flex-shrink: 0;
}

.d-title .sub code {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 0.75rem;
  word-break: break-all;
}

.d-actions {
  display: flex;
  gap: 0.5rem;
  flex-wrap: wrap;
}

.empty {
  padding: 1.625rem 1.25rem 1.875rem;
  text-align: center;
  color: var(--color-text-muted);
  font-size: 0.8125rem;
}

.empty b {
  color: var(--color-text);
}

/* X15（R02-F2）：详情空卡失败态（同左栏 plist-empty--error）。 */
.empty--error {
  color: var(--color-danger);
}

/* 详情卡底注（P5：pool-note 更名 pm-foot，卡头/表头/底注三段 flex:none 固定）；
   .card overflow:visible 后底角显式补圆（原型 conn-dfoot 同位）。 */
.pm-foot {
  padding: 0.625rem 1.25rem 0.875rem;
  border-top: 1px dashed var(--color-border);
  font-size: 0.71875rem;
  color: var(--color-text-muted);
  flex: none;
  border-radius: 0 0 var(--radius-md) var(--radius-md);
}

/* 空态卡（P5-T6）：与双卡等高占位不塌缩、内容垂直居中（原型 conn-empty 同位）。 */
.pempty {
  height: 100%;
  min-height: 0;
  justify-content: center;
}

/* ── 按钮 ── */
.btn {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  padding: 0.4375rem 0.8125rem;
  font-size: 0.8125rem;
  font-weight: 600;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border);
  background: var(--color-panel-soft);
  color: var(--color-text);
  transition: background var(--duration-fast) var(--ease-out), border-color var(--duration-fast);
  cursor: pointer;
}

.btn:hover {
  border-color: var(--color-border-strong);
  background: color-mix(in srgb, var(--color-text) 4%, var(--color-panel-soft));
}

.btn.ghost-danger {
  color: var(--color-danger);
  border-color: color-mix(in srgb, var(--color-danger) 35%, transparent);
  background: transparent;
}

.btn.ghost-danger:hover {
  background: color-mix(in srgb, var(--color-danger) 8%, transparent);
}

/* ── toast 栈（r9 同款：底部居中，深底反白）── */
.toast-wrap {
  position: fixed;
  bottom: 1.5rem;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  z-index: 1000;
  align-items: center;
}

.toast {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  background: var(--color-text);
  color: var(--color-panel-soft);
  font-size: 0.8125rem;
  padding: 0.5625rem 0.75rem 0.5625rem 1rem;
  border-radius: var(--radius-md);
  box-shadow: var(--elevation-3);
}

.toast button {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  border: 0;
  background: color-mix(in srgb, var(--color-panel-soft) 14%, transparent);
  color: var(--color-panel-soft);
  font-size: 0.75rem;
  font-weight: 700;
  padding: 0.25rem 0.625rem;
  border-radius: var(--radius-xs);
  cursor: pointer;
}

@media (prefers-reduced-motion: reduce) {
  .plist-add,
  .pitem,
  .btn {
    transition: none;
  }
}
</style>

<template>
  <div v-if="graph" class="gm-editor">
    <div class="gm-bar">
      <input
        class="gm-name"
        :ref="(el) => setFieldRef('name', el)"
        :value="isEditing('name') ? draft : graph.name"
        :readonly="!isEditing('name')"
        :class="{ 'gm-editing': isEditing('name') }"
        spellcheck="false"
        @input="draft = ($event.target as HTMLInputElement).value"
        @keydown="handleFieldKeydown($event, 'name')"
        @focus="focusedKey = 'name'"
      />
      <button class="gm-danger" @click="handleDelete">删除图谱</button>
    </div>

    <div class="gm-scroll">
      <!-- 节点类型 -->
      <section class="gm-section">
        <div class="gm-sec-title">节点类型（粒子种类，节点可多标签）</div>
        <div v-for="t in graph.nodeTypes" :key="t.id" class="gm-row">
          <input
            type="color"
            :ref="(el) => setFieldRef(`nt-color:${t.id}`, el)"
            :value="t.color"
            @input="store.setNodeTypeColor(graph.id, t.id, ($event.target as HTMLInputElement).value)"
            @keydown="handleFieldKeydown($event, `nt-color:${t.id}`)"
            @focus="focusedKey = `nt-color:${t.id}`"
          />
          <input
            class="gm-grow"
            :ref="(el) => setFieldRef(`nt-name:${t.id}`, el)"
            :value="isEditing(`nt-name:${t.id}`) ? draft : t.name"
            :readonly="!isEditing(`nt-name:${t.id}`)"
            :class="{ 'gm-editing': isEditing(`nt-name:${t.id}`) }"
            spellcheck="false"
            @input="draft = ($event.target as HTMLInputElement).value"
            @keydown="handleFieldKeydown($event, `nt-name:${t.id}`)"
            @focus="focusedKey = `nt-name:${t.id}`"
          />
          <button class="gm-x" title="删除类型" @click="store.removeNodeType(graph.id, t.id)">✕</button>
        </div>
        <button class="gm-add" @click="store.addNodeType(graph.id)">＋ 类型</button>
      </section>

      <!-- 背景力矩阵：M[行][列] = 行类型 受 列类型 的力（-1..1，正=吸引，允许非对称） -->
      <section class="gm-section">
        <div class="gm-sec-title">背景力矩阵（行受列：正吸引 / 负排斥，0 = 无作用）</div>
        <div v-if="graph.nodeTypes.length > 16" class="gm-hint">
          类型超过 16 个，矩阵编辑器暂只支持 ≤16（数据仍生效，可用导入精修）
        </div>
        <div v-else-if="graph.nodeTypes.length" class="gm-matrix-wrap">
          <table class="gm-matrix">
            <thead>
              <tr>
                <th class="gm-mx-corner">受＼施</th>
                <th v-for="b in graph.nodeTypes" :key="b.id" :title="b.name">
                  <span class="gv-dot" :style="{ background: b.color }"></span>{{ b.name }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="a in graph.nodeTypes" :key="a.id">
                <th><span class="gv-dot" :style="{ background: a.color }"></span>{{ a.name }}</th>
                <td v-for="b in graph.nodeTypes" :key="b.id">
                  <input
                    type="number" step="0.05" min="-1" max="1"
                    :ref="(el) => setFieldRef(`bg:${a.id}:${b.id}`, el)"
                    :value="isEditing(`bg:${a.id}:${b.id}`) ? draft : (graph.bgMatrix[a.id]?.[b.id] ?? 0)"
                    :readonly="!isEditing(`bg:${a.id}:${b.id}`)"
                    :class="{ 'gm-editing': isEditing(`bg:${a.id}:${b.id}`) }"
                    @input="draft = ($event.target as HTMLInputElement).value"
                    @keydown="handleFieldKeydown($event, `bg:${a.id}:${b.id}`)"
                    @focus="focusedKey = `bg:${a.id}:${b.id}`"
                  />
                </td>
              </tr>
            </tbody>
          </table>
          <div class="gm-row gm-bg-radius">
            <label>背景力程
              <input type="number" step="10" min="30" max="600"
                :ref="(el) => setFieldRef('bg-radius', el)"
                :value="isEditing('bg-radius') ? draft : graph.bgRadius"
                :readonly="!isEditing('bg-radius')"
                :class="{ 'gm-editing': isEditing('bg-radius') }"
                @input="draft = ($event.target as HTMLInputElement).value"
                @keydown="handleFieldKeydown($event, 'bg-radius')"
                @focus="focusedKey = 'bg-radius'" /></label>
          </div>
        </div>
        <div v-else class="gm-hint">先建节点类型，矩阵才有维度</div>
      </section>

      <!-- 边类型 = 沿边力学定律 -->
      <section class="gm-section">
        <div class="gm-sec-title">边类型（沿边力学定律）</div>
        <div v-for="et in graph.edgeTypes" :key="et.id" class="gm-law">
          <div class="gm-row">
            <input
              class="gm-grow"
              :ref="(el) => setFieldRef(`et-name:${et.id}`, el)"
              :value="isEditing(`et-name:${et.id}`) ? draft : et.name"
              :readonly="!isEditing(`et-name:${et.id}`)"
              :class="{ 'gm-editing': isEditing(`et-name:${et.id}`) }"
              spellcheck="false"
              @input="draft = ($event.target as HTMLInputElement).value"
              @keydown="handleFieldKeydown($event, `et-name:${et.id}`)"
              @focus="focusedKey = `et-name:${et.id}`"
            />
            <label class="gm-dir" title="有向边：from 端受 F·份额，to 端受 F·(1-份额)">
              <input
                type="checkbox"
                :ref="(el) => setFieldRef(`et-dir:${et.id}`, el)"
                :checked="et.directed"
                @change="store.updateEdgeType(graph.id, et.id, { directed: ($event.target as HTMLInputElement).checked })"
                @keydown="handleFieldKeydown($event, `et-dir:${et.id}`)"
                @focus="focusedKey = `et-dir:${et.id}`"
              />有向
            </label>
            <label class="gm-split" title="from 端加速度份额 0..1（to 端 = 1-份额）">
              份额
              <input type="number" step="0.05" min="0" max="1"
                :ref="(el) => setFieldRef(`et-split:${et.id}`, el)"
                :value="isEditing(`et-split:${et.id}`) ? draft : et.accelSplit"
                :readonly="!isEditing(`et-split:${et.id}`)"
                :class="{ 'gm-editing': isEditing(`et-split:${et.id}`) }"
                @input="draft = ($event.target as HTMLInputElement).value"
                @keydown="handleFieldKeydown($event, `et-split:${et.id}`)"
                @focus="focusedKey = `et-split:${et.id}`" /></label>
            <button class="gm-x" @click="store.removeEdgeType(graph.id, et.id)">✕</button>
          </div>
          <div class="gm-row gm-params">
            <label>沿边力
              <input type="number" step="0.05" min="-1" max="1"
                :ref="(el) => setFieldRef(`et-ls:${et.id}`, el)"
                :value="isEditing(`et-ls:${et.id}`) ? draft : et.params.linkStrength"
                :readonly="!isEditing(`et-ls:${et.id}`)"
                :class="{ 'gm-editing': isEditing(`et-ls:${et.id}`) }"
                @input="draft = ($event.target as HTMLInputElement).value"
                @keydown="handleFieldKeydown($event, `et-ls:${et.id}`)"
                @focus="focusedKey = `et-ls:${et.id}`" /></label>
            <label>沿边半径
              <input type="number" step="10" min="20" max="400"
                :ref="(el) => setFieldRef(`et-lr:${et.id}`, el)"
                :value="isEditing(`et-lr:${et.id}`) ? draft : et.params.linkRadius"
                :readonly="!isEditing(`et-lr:${et.id}`)"
                :class="{ 'gm-editing': isEditing(`et-lr:${et.id}`) }"
                @input="draft = ($event.target as HTMLInputElement).value"
                @keydown="handleFieldKeydown($event, `et-lr:${et.id}`)"
                @focus="focusedKey = `et-lr:${et.id}`" /></label>
          </div>
        </div>
        <button class="gm-add" @click="store.addEdgeType(graph.id)">＋ 边类型</button>
      </section>

      <!-- 节点（大图谱只渲染前 200 行，避免卡死对话框） -->
      <section class="gm-section">
        <div class="gm-sec-title">节点（建议主要在视图里建/连/拖；类型列 = 大括号语法）</div>
        <div v-for="n in graph.nodes.slice(0, 200)" :key="n.id" class="gm-row">
          <input
            class="gm-types"
            :ref="(el) => setFieldRef(`n-types:${n.id}`, el)"
            :value="isEditing(`n-types:${n.id}`) ? draft : braceTypeList(n.typeIds)"
            :readonly="!isEditing(`n-types:${n.id}`)"
            :class="{ 'gm-editing': isEditing(`n-types:${n.id}`) }"
            spellcheck="false"
            title="{名字1, 名字2}——不存在的类型名会自动创建"
            @input="draft = ($event.target as HTMLInputElement).value"
            @keydown="handleFieldKeydown($event, `n-types:${n.id}`)"
            @focus="focusedKey = `n-types:${n.id}`"
          />
          <input
            class="gm-grow"
            :ref="(el) => setFieldRef(`n-label:${n.id}`, el)"
            :value="isEditing(`n-label:${n.id}`) ? draft : n.label"
            :readonly="!isEditing(`n-label:${n.id}`)"
            :class="{ 'gm-editing': isEditing(`n-label:${n.id}`) }"
            spellcheck="false"
            @input="draft = ($event.target as HTMLInputElement).value"
            @keydown="handleFieldKeydown($event, `n-label:${n.id}`)"
            @focus="focusedKey = `n-label:${n.id}`"
          />
          <button class="gm-x" @click="store.removeNode(graph.id, n.id)">✕</button>
        </div>
        <button class="gm-add" :disabled="!graph.nodeTypes.length" @click="addNodeRow()">
          ＋ 节点
        </button>
        <div v-if="graph.nodes.length > 200" class="gm-hint">… 共 {{ graph.nodes.length }} 个节点，仅显示前 200 个（性能保护）</div>
      </section>

      <!-- 边 -->
      <section class="gm-section">
        <div class="gm-sec-title">边（数据层有向；无向边物理对称）</div>
        <div v-for="e in graph.edges.slice(0, 200)" :key="e.id" class="gm-row">
          <span class="gm-edge-end">{{ nodeLabel(e.from) }}</span>
          <span class="gm-edge-type">{{ edgeTypeName(e.typeId) }}</span>
          <span class="gm-edge-end">{{ nodeLabel(e.to) }}</span>
          <button class="gm-x" @click="store.removeEdge(graph.id, e.id)">✕</button>
        </div>
        <div v-if="!graph.edges.length" class="gm-hint">在视图编辑态点两个节点即可连线</div>
        <div v-else-if="graph.edges.length > 200" class="gm-hint">… 共 {{ graph.edges.length }} 条边，仅显示前 200 条（性能保护）</div>
      </section>

      <div class="gm-kbd-hint">布局：hjkl/方向键 移动 · Space/F2 编辑 ｜ 编辑：Enter 保存 · Esc 放弃</div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, type ComponentPublicInstance } from 'vue'
import { useGraphStore } from '@/stores/graphStore'

const props = defineProps<{
  graphId: string
}>()

const emit = defineEmits<{
  'request-close': []
  deleted: [id: string]
}>()

const store = useGraphStore()
const graph = computed(() => store.byId(props.graphId) ?? null)

function handleDelete() {
  const current = graph.value
  if (!current) return
  if (!window.confirm(`确定删除图谱「${current.name}」？引用它的图视图将显示空。`)) return
  store.remove(current.id)
  emit('deleted', current.id)
}

function nodeLabel(id: string): string {
  return graph.value?.nodes.find(n => n.id === id)?.label ?? '?'
}

function edgeTypeName(id: string): string {
  return graph.value?.edgeTypes.find(t => t.id === id)?.name ?? '?'
}

// ---------- 大括号类型语法 ----------

function braceTypeList(typeIds: string[]): string {
  const g = graph.value
  if (!g) return '{}'
  return `{${typeIds.map(id => g.nodeTypes.find(t => t.id === id)?.name ?? '?').join(', ')}}`
}

function parseBraceTypeList(s: string): string[] {
  const inner = s.trim().replace(/^\{/, '').replace(/\}$/, '')
  return inner.split(/[,，]/).map(x => x.trim()).filter(Boolean)
}

function addNodeRow() {
  const g = graph.value
  if (!g) return
  store.addNode(g.id, g.nodeTypes[0]?.id ? [g.nodeTypes[0].id] : [])
}

// ---------- 键盘双模式（与 DatasetEditorPanel 同款状态机） ----------

/** 编辑态字段 key；null = 布局态。编辑草稿不落库，保存才写 store，Esc 丢弃 */
const editingKey = ref<string | null>(null)
/** 布局态焦点字段 key：hjkl/方向键移动的基准（@focus 写入） */
const focusedKey = ref<string | null>(null)
const draft = ref('')

const fieldRefs = new Map<string, HTMLElement>()
function setFieldRef(key: string, el: Element | ComponentPublicInstance | null): void {
  const el2 = el instanceof HTMLElement ? el : el && '$el' in el ? (el.$el as HTMLElement) : null
  if (el2) fieldRefs.set(key, el2)
  else fieldRefs.delete(key)
}

function isEditing(key: string): boolean {
  return editingKey.value === key
}

/** 文本/数字输入走双模式；select/颜色/复选框保持原生行为（Space/←→ 直接操作） */
function isDraftField(key: string): boolean {
  return !key.startsWith('nt-color:') && !key.startsWith('et-dir:')
}

/** DOM 行序：j/k 行间移动，h/l 字段间移动 */
const fieldRows = computed<string[][]>(() => {
  const g = graph.value
  if (!g) return []
  const rows: string[][] = [['name']]
  for (const t of g.nodeTypes) rows.push([`nt-color:${t.id}`, `nt-name:${t.id}`])
  if (g.nodeTypes.length && g.nodeTypes.length <= 16) {
    const cells = g.nodeTypes.map(b => b.id)
    for (const a of g.nodeTypes) rows.push(cells.map(b => `bg:${a.id}:${b}`))
    rows.push(['bg-radius'])
  }
  for (const et of g.edgeTypes) {
    rows.push([`et-name:${et.id}`, `et-dir:${et.id}`, `et-split:${et.id}`])
    rows.push([`et-ls:${et.id}`, `et-lr:${et.id}`])
  }
  for (const n of g.nodes.slice(0, 200)) rows.push([`n-types:${n.id}`, `n-label:${n.id}`])
  return rows
})

function findPos(key: string): [number, number] | null {
  const rows = fieldRows.value
  for (let r = 0; r < rows.length; r++) {
    const c = rows[r].indexOf(key)
    if (c >= 0) return [r, c]
  }
  return null
}

function focusField(key: string, select = false): void {
  const el = fieldRefs.get(key)
  if (!el) return
  el.focus()
  if (select && el instanceof HTMLInputElement) el.select()
}

function moveFocus(deltaRow: number, deltaCol: number): void {
  const rows = fieldRows.value
  if (!rows.length) return
  const pos = findPos(focusedKey.value ?? '')
  if (!pos) {
    focusField(rows[0][0])
    return
  }
  const [r, c] = pos
  const nr = Math.max(0, Math.min(rows.length - 1, r + deltaRow))
  const nc = Math.max(0, Math.min(rows[nr].length - 1, c + deltaCol))
  focusField(rows[nr][nc], true)
}

function liveValue(key: string): string {
  const g = graph.value
  if (!g) return ''
  const parts = key.split(':')
  const prefix = parts[0]
  const id = parts[1] ?? ''
  switch (prefix) {
    case 'name':
      return g.name
    case 'nt-name':
      return g.nodeTypes.find(t => t.id === id)?.name ?? ''
    case 'bg': {
      const b = parts[2] ?? ''
      return String(g.bgMatrix[id]?.[b] ?? 0)
    }
    case 'bg-radius':
      return String(g.bgRadius)
    case 'et-name':
      return g.edgeTypes.find(t => t.id === id)?.name ?? ''
    case 'et-split':
      return String(g.edgeTypes.find(t => t.id === id)?.accelSplit ?? '')
    case 'et-ls':
      return String(g.edgeTypes.find(t => t.id === id)?.params.linkStrength ?? '')
    case 'et-lr':
      return String(g.edgeTypes.find(t => t.id === id)?.params.linkRadius ?? '')
    case 'n-types':
      return braceTypeList(g.nodes.find(n => n.id === id)?.typeIds ?? [])
    case 'n-label':
      return g.nodes.find(n => n.id === id)?.label ?? ''
    default:
      return ''
  }
}

function startEdit(key: string): void {
  if (!isDraftField(key)) return
  draft.value = liveValue(key)
  editingKey.value = key
  nextTick(() => focusField(key, true))
}

function commitEdit(key: string): void {
  if (editingKey.value !== key) return
  const g = graph.value
  if (g) {
    const parts = key.split(':')
    const prefix = parts[0]
    const id = parts[1] ?? ''
    const value = draft.value
    switch (prefix) {
      case 'name':
        store.rename(g.id, value)
        break
      case 'nt-name':
        store.renameNodeType(g.id, id, value)
        break
      case 'bg': {
        const b = parts[2] ?? ''
        const num = Number(value)
        if (Number.isFinite(num)) store.setBgMatrix(g.id, id, b, num)
        break
      }
      case 'bg-radius': {
        const num = Number(value)
        if (Number.isFinite(num)) store.setBgRadius(g.id, num)
        break
      }
      case 'et-name':
        store.updateEdgeType(g.id, id, { name: value })
        break
      case 'et-split': {
        const num = Number(value)
        if (Number.isFinite(num)) store.updateEdgeType(g.id, id, { accelSplit: num })
        break
      }
      case 'et-ls':
      case 'et-lr': {
        const num = Number(value)
        if (Number.isFinite(num)) {
          store.setEdgeTypeParam(g.id, id, prefix === 'et-ls' ? 'linkStrength' : 'linkRadius', num)
        }
        break
      }
      case 'n-types': {
        const typeIds = store.resolveOrCreateNodeTypes(g.id, parseBraceTypeList(value))
        store.updateNode(g.id, id, { typeIds })
        break
      }
      case 'n-label':
        store.updateNode(g.id, id, { label: value })
        break
    }
  }
  editingKey.value = null
  nextTick(() => focusField(key))
}

function cancelEdit(refocus = true): void {
  const key = editingKey.value
  editingKey.value = null
  if (refocus && key) nextTick(() => focusField(key))
}

function handleFieldKeydown(event: KeyboardEvent, key: string) {
  if (event.isComposing || event.keyCode === 229) return
  if (!graph.value) return

  // —— 编辑态：Enter 保存退出（Esc 由对话框捕获层放弃草稿） ——
  if (isEditing(key)) {
    if (event.key === 'Enter') {
      event.preventDefault()
      commitEdit(key)
    }
    return
  }

  // —— 布局态 ——
  const moveKeys: Record<string, [number, number]> = {
    h: [0, -1], ArrowLeft: [0, -1],
    j: [1, 0], ArrowDown: [1, 0],
    k: [-1, 0], ArrowUp: [-1, 0],
    l: [0, 1], ArrowRight: [0, 1],
  }
  const move = moveKeys[event.key]
  if (move && !event.ctrlKey && !event.metaKey && !event.altKey) {
    // 原生控件（select/颜色/复选框）上的 ←→ 走原生操作，h/l 仍移动焦点
    if (!isDraftField(key) && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) return
    event.preventDefault()
    moveFocus(move[0], move[1])
    return
  }
  if ((event.key === ' ' && !event.ctrlKey && !event.metaKey) || event.key === 'F2') {
    if (!isDraftField(key)) return // 原生控件：Space 打开下拉/拾色器/勾选
    event.preventDefault()
    startEdit(key)
    return
  }
}

/**
 * Esc 捕获层入口（由 DatasetHubDialog 的 window capture 监听委派）。
 * 返回 true = 已消费（放弃编辑草稿）；false = 未消费（hub 关对话框）。
 */
function handleEsc(event: KeyboardEvent): boolean {
  if (event.key !== 'Escape') return false
  // 编辑态 Esc：放弃草稿回布局态；布局态 Esc：返回 false 由 hub 关对话框
  if (editingKey.value) {
    event.preventDefault()
    event.stopPropagation()
    cancelEdit()
    return true
  }
  return false
}

defineExpose({ handleEsc })
</script>

<style scoped>
.gm-editor {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.gm-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 12px 10px;
  border-bottom: 1px solid var(--color-border);
}

.gm-name {
  font-size: 14px;
  font-weight: 600;
  color: var(--color-text);
  border: 1px solid transparent;
  background: transparent;
  padding: 4px 8px;
  border-radius: 6px;
  width: 200px;
  outline: none;
}

.gm-name:hover, .gm-name:focus { border-color: var(--color-border); background: var(--color-bg-secondary); }

.gm-danger {
  margin-left: auto;
  font-size: 12px;
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.gm-danger:hover { border-color: #cf222e; color: #cf222e; }

.gm-scroll { flex: 1; overflow-y: auto; padding: 10px 14px; }

.gm-section { margin-bottom: 18px; }

.gm-sec-title {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--color-text-secondary);
  margin-bottom: 6px;
}

.gm-row {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
  font-size: 12px;
}

.gm-grow { flex: 1; min-width: 60px; }
.gm-types { width: 170px; font-family: ui-monospace, monospace; }

.gm-row input[type="text"], .gm-row input:not([type]), .gm-row select, .gm-params input, .gm-matrix input, .gm-types {
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  color: var(--color-text);
  border-radius: 5px;
  padding: 4px 7px;
  font-size: 12px;
  outline: none;
}

.gm-row input:focus, .gm-row select:focus { border-color: var(--color-primary); }

/* 双模式：布局态只读（防误改，不落库），编辑态高亮 */
.gm-row input[readonly]:focus, .gm-name[readonly]:focus { border-color: var(--color-border); background: var(--color-bg-secondary); }
.gm-editing { border-color: var(--color-primary) !important; background: var(--color-bg) !important; }

.gm-row input[type="color"] {
  width: 28px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--color-border);
  border-radius: 5px;
  background: transparent;
  cursor: pointer;
}

.gm-x {
  border: none;
  background: transparent;
  cursor: pointer;
  color: var(--color-text-secondary);
  font-size: 12px;
  padding: 2px 6px;
  border-radius: 4px;
}

.gm-x:hover { color: #cf222e; }

.gm-add {
  border: 1px dashed var(--color-border);
  background: transparent;
  color: var(--color-text-secondary);
  padding: 4px 12px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 12px;
  margin-top: 2px;
}

.gm-add:hover:not(:disabled) { border-color: var(--color-primary); color: var(--color-primary); }
.gm-add:disabled { opacity: 0.5; cursor: not-allowed; }

.gm-law {
  border: 1px solid var(--color-border);
  border-radius: 8px;
  padding: 8px;
  margin-bottom: 6px;
}

.gm-params { flex-wrap: wrap; }
.gm-params label, .gm-dir, .gm-split, .gm-bg-radius label { display: flex; align-items: center; gap: 4px; color: var(--color-text-secondary); }
.gm-params input { width: 62px; }
.gm-split input { width: 56px; }
.gm-bg-radius { margin-top: 6px; }
.gm-bg-radius input { width: 70px; }

.gm-matrix-wrap { overflow-x: auto; }
.gm-matrix { border-collapse: collapse; font-size: 11px; }
.gm-matrix th, .gm-matrix td { padding: 2px 3px; text-align: center; }
.gm-matrix th { color: var(--color-text-secondary); font-weight: 600; max-width: 90px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gm-matrix td input { width: 52px; text-align: center; }
.gm-mx-corner { font-size: 10px; }

.gv-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  display: inline-block;
  margin-right: 3px;
}

.gm-arrow { color: var(--color-text-secondary); }

.gm-edge-end {
  min-width: 70px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text);
}

.gm-edge-type {
  font-size: 11px;
  color: var(--color-primary);
  background: rgba(59, 130, 246, 0.08);
  border-radius: 4px;
  padding: 1px 8px;
  white-space: nowrap;
}

.gm-hint { font-size: 11px; color: var(--color-text-secondary); }

.gm-kbd-hint {
  font-size: 11px;
  color: var(--color-text-secondary);
  opacity: 0.8;
  padding: 6px 0 2px;
}
</style>

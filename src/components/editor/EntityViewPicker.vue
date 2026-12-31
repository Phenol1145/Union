<template>
  <Teleport to="body">
    <dialog ref="panel" class="entity-views" aria-labelledby="entity-view-title"
      @cancel.prevent="emit('close')" @keydown.stop @click.stop>
      <header>
        <div>
          <small>{{ schema?.name ?? node.data?.typeId }}</small>
          <h2 id="entity-view-title">显示方式</h2>
        </div>
        <button type="button" aria-label="关闭" @click="emit('close')"><X :size="16"/></button>
      </header>
      <p v-if="issue" role="status">{{ issue }}。当前显示原始内容。</p>
      <div class="choices">
        <button v-for="choice in choices" :key="choice.id" type="button"
          :data-view-id="choice.id" :aria-pressed="choice.id === selected"
          @click="emit('select', choice.id)">
          <component :is="choice.icon" :size="16" aria-hidden="true" />
          <span><strong>{{ choice.label }}</strong><small>{{ choice.detail }}</small></span>
          <Check v-if="choice.id === selected" :size="16" aria-label="当前选择" />
        </button>
      </div>
      <footer>
        <span>只更改这个节点的显示。F2 编辑原始内容。</span>
        <button type="button" @click="emit('manage')">管理类型…</button>
      </footer>
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { Check, Code2, FileText, Layers, Sigma, Table, Type, X } from 'lucide-vue-next'
import { entityChoices, nativeView, renderLabels } from '@/utils/entityViews'
import type { MindMapNode, UnionTypeSchema } from '@/types'
import { beginSession, endSession } from '@/services/editSession'

const props = defineProps<{node: MindMapNode; schema?: UnionTypeSchema; issue?: string}>()
const emit = defineEmits<{close: []; select: [id: string]; manage: []}>()
const panel = ref<HTMLDialogElement>()
const selected = computed(() => props.node.data?.entityView?.id ?? '')
const icons = { math: Sigma, code: Code2, table: Table, markdown: FileText, source: Type }
const choices = computed(() => {
  const options = entityChoices(props.node, props.schema)
  const declared = props.schema?.entityViews?.length ? options : []
  const entries = options.map(view => {
    const field = view.role ? props.schema?.slots.find(s => s.role === view.role)?.label ?? '字段不可用'
      : view.kind === 'table' ? (props.node.data?.table ? '原始表格' : '实体字段') : '正文'
    return { id: view.id, icon: icons[view.kind], label: view.label,
      detail: [renderLabels[view.kind], field].join(' · ') }
  })
  return [
    {id:'', label:'跟随类型默认', icon:Layers, detail:declared?.[0]?.label ?? '保留原始显示'},
    ...entries,
    ...(declared?.length ? [{id:nativeView, label:'原始显示', icon:FileText, detail:'使用节点原有的显示方式'}] : []),
  ]
})
let session: number
onMounted(() => {
  session = beginSession({kind:'modal', targetId:props.node.id, source:'EntityViewPicker'}, {cancel:() => emit('close')})
  panel.value?.showModal()
  panel.value?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()
})
onUnmounted(() => endSession('modal',session))
</script>

<style scoped>
.entity-views {
  width: min(390px, calc(100vw - 28px)); max-height: min(80vh, 620px); box-sizing: border-box;
  margin: auto; padding: 16px; background: var(--vscode-editorWidget-background, var(--color-bg));
  color: var(--vscode-foreground, var(--color-text)); border-radius: 10px;
  border: 1px solid var(--vscode-widget-border, var(--color-border)); box-shadow: 0 10px 30px #0002;
}
.entity-views[open] { display: flex; flex-direction: column; gap: 12px; }
.entity-views::backdrop { background: rgb(15 23 42 / 28%); }
header, footer, button { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
h2 { margin: 2px 0 0; font-size: 16px; }
small, footer { display: block; font-size: 12px; color: var(--vscode-descriptionForeground, var(--color-text-secondary)); }
button { background: none; border: 1px solid transparent; padding: 6px; color: inherit; font: inherit; cursor: pointer; border-radius: 6px; }
button:hover { background: var(--vscode-list-hoverBackground, var(--color-bg-secondary)); }
button:focus-visible, button[aria-pressed=true] { border-color: var(--vscode-focusBorder, var(--color-primary)); }
.choices { display: grid; overflow: auto; gap: 4px; }
.choices button { padding: 8px 12px; text-align: left; font-size: 13px; }
.choices span { flex: 1; overflow-wrap: anywhere; }
.choices small { margin-top: 3px; }
p { color: var(--vscode-editorWarning-foreground, #c47c21); font-size: 12px; margin: 0; }
footer { display: flex; border-top: 1px solid var(--color-border); padding-top: 8px; }
footer button { white-space: nowrap; color: var(--vscode-textLink-foreground, var(--color-primary)); }
</style>

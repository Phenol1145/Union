<template>
  <div class="linked-table" :class="{ 'tn-cell-view': view?.cell }">
    <div v-if="!table" class="tn-missing" role="status">单元格来源不可用</div>
    <table v-else>
      <colgroup>
        <col v-for="(width, c) in geometry?.colWidths" :key="c" :style="{ width: width + 'px' }">
      </colgroup>
      <thead>
        <tr>
          <th v-for="(title, c) in table.header" :key="c" :title="title">
            <span v-if="view?.revision && !c" class="tn-lang">固定 v{{ view.revision }} · </span>
            <span v-else-if="view && !live && !c" class="tn-missing" role="status">来源不可用 · 缓存</span>
            <template v-if="view?.cell">{{ dataset?.name ?? view.datasetId }} · </template>{{ title }}
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="(row, r) in table.rows" :key="r">
          <td v-for="(value, c) in row" :key="c">
            <div class="tn-body" :style="{ height: (geometry!.rowHeights[r + 1] - 1) + 'px' }" @wheel="scrollCell">
              <template v-if="table.cellTypes?.[r]?.[c]?.kind === 'code'">
                <span class="tn-lang">{{ language(r, c) }}</span>
                <pre class="tn-code" v-html="code(value, r, c)"></pre>
              </template>
              <div v-else-if="table.cellTypes?.[r]?.[c]?.kind === 'formula'" class="tn-formula" v-html="renderCellFormula(value)"></div>
              <div v-else-if="hasCellMath(value)" class="tn-inline" v-html="renderCellMathHtml(value)"></div>
              <span v-else class="tn-text">{{ value }}</span>
            </div>
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<script setup lang="ts">
import { computed, onScopeDispose, ref } from 'vue'
import { onFormulaMetricsChange } from '@/utils/formulaMeasurement'
import type { MindMapNode } from '@/types'
import { useDatasetStore } from '@/stores/datasetStore'
import { materializeViewTable } from '@/services/tableViews'
import { getTableGeometry } from '@/utils/specialNodes'
import { hasCellMath, renderCellFormula, renderCellMathHtml } from '@/utils/tableCell'
import { highlightCode, highlightVersion } from '@/utils/highlight'

const props = defineProps<{ node: MindMapNode }>()
const store = useDatasetStore()
const view = computed(() => props.node.data?.tableView)
const dataset = computed(() => view.value ? store.byId(view.value.datasetId) : undefined)
const live = computed(() => view.value && materializeViewTable(dataset.value, view.value))
const table = computed(() => props.node.data?.table)
const fontRevision = ref(0)
onScopeDispose(onFormulaMetricsChange(() => fontRevision.value++))
const geometry = computed(() => {
  void fontRevision.value
  return getTableGeometry(props.node)
})

function language(r: number, c: number) {
  const type = table.value?.cellTypes?.[r]?.[c]
  return type?.kind === 'code' && typeof type.language === 'string' && type.language ? type.language : 'text'
}
function code(value: string, r: number, c: number) {
  void highlightVersion.value
  return highlightCode(value, language(r, c))
}
function scrollCell(event: WheelEvent) {
  const el = event.currentTarget as HTMLElement
  if (!event.ctrlKey && (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)) event.stopPropagation()
}
</script>

<style scoped>
.linked-table { width: 100%; height: 100%; color: var(--color-text); font-size: 13px; }
table { width: 100%; table-layout: fixed; border-collapse: collapse; }
th, td { padding: 0; text-align: left; border: 1px solid var(--color-border); }
th {
  box-sizing: border-box; height: 30px; padding: 0 8px; background: var(--color-bg-secondary);
  font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.tn-cell-view th { font-size: 12px; color: var(--color-text-secondary); }
.tn-body { box-sizing: border-box; overflow: auto; padding: 0 8px; text-align: left; }
.tn-text, .tn-inline { display: block; white-space: pre; line-height: 28px; }
.tn-lang { display: block; line-height: 22px; font-size: 11px; color: var(--color-primary); }
.tn-code {
  margin: 0; padding: 0; white-space: pre; tab-size: 4; line-height: 19px;
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
}
.tn-formula { display: grid; align-items: center; min-height: 100%; min-width: max-content; }
.tn-body :deep(.katex-display) { margin: 4px 0; }
.tn-missing { color: var(--color-error, #c2410c); padding: 6px; font-size: 12px; }
</style>

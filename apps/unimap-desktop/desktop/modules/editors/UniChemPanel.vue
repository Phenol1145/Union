<script setup lang="ts">
import { computed, ref } from 'vue'
import { Box, AlertTriangle, RotateCw, Trash2 } from 'lucide-vue-next'
import {
  UniChemWorkbenchService,
  evaluateUniChemMeasurement,
  type UniChemProjectedAtom,
} from './unichem'

const props = defineProps<{
  service?: UniChemWorkbenchService
}>()

const ownService = props.service ?? new UniChemWorkbenchService()
const snapshot = ref(ownService.getSnapshot())
const atomFilter = ref('')
const projectedAtoms = ref<readonly UniChemProjectedAtom[]>([])
const errorMsg = ref('')

const sceneAtoms = computed(() => [...projectedAtoms.value].sort((a, b) => a.z - b.z))
const bonds = computed(() => {
  const atoms = projectedAtoms.value
  return (ownService.getAnalysis()?.bonds ?? []).filter(b => atoms[b.a] && atoms[b.b])
})
const measurements = computed(() => {
  const indices = snapshot.value.selectedIndices
  const structure = ownService.getStructure()
  const analysis = ownService.getAnalysis()
  if (!structure || !analysis || indices.length < 3) return []
  return [2, 3].filter(n => n < indices.length).map(n =>
    evaluateUniChemMeasurement(analysis.displayAtoms, structure, indices.slice(0, n), true))
})
async function importStructure(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (!file) return
  errorMsg.value = ''
  try {
    snapshot.value = ownService.loadContent({ fileName: file.name, content: await file.text() })
    refreshProjection()
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err)
  }
}
const fallbackAtoms = computed(() => {
  const q = atomFilter.value.trim().toLowerCase()
  if (!q) return projectedAtoms.value
  return projectedAtoms.value.filter(
    a => a.label.toLowerCase().includes(q) || a.element.toLowerCase().includes(q) || String(a.index) === q,
  )
})

function refreshProjection() {
  if (!ownService.isSceneInitialized()) {
    projectedAtoms.value = []
    return
  }
  projectedAtoms.value = ownService.projectAtoms({ width: 420, height: 280 })
}

function loadSample(id: string) {
  errorMsg.value = ''
  try {
    snapshot.value = ownService.loadSample(id)
    refreshProjection()
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err)
  }
}

function rotateSample() {
  if (!ownService.isSceneInitialized()) return
  ownService.rotateView(Math.PI / 12, Math.PI / 18)
  snapshot.value = ownService.getSnapshot()
  refreshProjection()
}

function pickFromFallback(atomIndex: number) {
  errorMsg.value = ''
  try {
    ownService.pickAtom(atomIndex, { toggle: true, usePbc: true })
    snapshot.value = ownService.getSnapshot()
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err)
  }
}

function clearSelection() {
  ownService.clearMeasurement()
  snapshot.value = ownService.getSnapshot()
}
</script>

<template>
  <section class="editors-panel" data-testid="unichem-panel" aria-label="UniChem 晶体与分子视图">
    <header class="panel-head">
      <div class="title-wrap">
        <Box :size="15" />
        <h3>UniChem 晶体结构与增量几何测量</h3>
      </div>
      <div class="actions">
        <input type="file" aria-label="导入晶体文件" accept=".cif,.vasp,.xyz" @change="importStructure" />
        <button type="button" class="mini-btn" data-testid="unichem-sample-srtio3" @click="loadSample('srtio3')">SrTiO₃</button>
        <button type="button" class="mini-btn" data-testid="unichem-sample-nacl" @click="loadSample('nacl')">NaCl</button>
        <button type="button" class="mini-btn" :disabled="!snapshot.sceneInitialized" @click="rotateSample">
          <RotateCw :size="12" /> 旋转视图
        </button>
      </div>
    </header>

    <p v-if="errorMsg" class="err-box" role="alert">{{ errorMsg }}</p>

    <div v-if="snapshot.sceneInitialized" class="chem-body">
      <div class="meta-line" data-testid="unichem-meta">
        <strong>{{ snapshot.formula }}</strong>
        <span>{{ snapshot.spaceGroup }} · {{ snapshot.displayAtomCount }} 原子 · {{ snapshot.bondCount }} 键</span>
      </div>

      <svg viewBox="0 0 420 280" style="width:100%;height:230px" data-testid="unichem-structure" aria-label="晶体投影，可点击选择原子">
        <line v-for="bond in bonds" :key="`${bond.a}-${bond.b}`"
          :x1="projectedAtoms[bond.a].sx" :y1="projectedAtoms[bond.a].sy"
          :x2="projectedAtoms[bond.b].sx" :y2="projectedAtoms[bond.b].sy" stroke="#64748b" stroke-width="2" />
        <circle v-for="atom in sceneAtoms" :key="atom.index" :cx="atom.sx" :cy="atom.sy" :r="atom.rPx"
          :fill="atom.element === 'O' ? '#f87171' : atom.element === 'Ti' || atom.element === 'Na' ? '#60a5fa' : '#4ade80'"
          :stroke="snapshot.selectedIndices.includes(atom.index) ? '#fde047' : '#334155'" stroke-width="2"
          style="cursor:pointer" @click="pickFromFallback(atom.index)">
          <title>{{ atom.label }} #{{ atom.index }}</title>
        </circle>
      </svg>
      <div v-if="snapshot.measurement" class="measure-box" data-testid="unichem-measurement">
        <span v-for="entry in measurements" :key="entry.kind">{{ entry.summary }}</span>
        <div class="measure-head">
          <strong>{{ snapshot.measurement.summary }}</strong>
          <button type="button" class="mini-btn" @click="clearSelection"><Trash2 :size="12" /> 清空</button>
        </div>
        <div v-if="snapshot.measurement.degenerate" class="degen-warn" role="alert" data-testid="unichem-degenerate-prompt">
          <AlertTriangle :size="14" />
          <span>{{ snapshot.measurement.prompt }}</span>
        </div>
        <p v-else class="measure-prompt">{{ snapshot.measurement.prompt }}</p>
      </div>

      <div class="fallback-box">
        <div class="fallback-head">
          <strong>备选原子列表（遮挡安全直选，已选 {{ snapshot.selectedIndices.length }}/4）</strong>
          <input v-model="atomFilter" type="search" placeholder="筛选元素/编号…" class="filter-input" />
        </div>
        <div class="atom-list" data-testid="unichem-fallback-list">
          <button
            v-for="atom in fallbackAtoms.slice(0, 24)"
            :key="atom.index"
            type="button"
            class="atom-chip"
            :class="{ selected: snapshot.selectedIndices.includes(atom.index), occluded: atom.occludedByFront }"
            :data-testid="`unichem-atom-${atom.index}`"
            @click="pickFromFallback(atom.index)"
          >
            <span>#{{ atom.index }} {{ atom.label }}</span>
            <small>z={{ atom.z.toFixed(2) }}{{ atom.occludedByFront ? ' (被遮挡)' : '' }}</small>
          </button>
        </div>
      </div>
    </div>
    <p v-else class="empty-hint" data-testid="unichem-lazy-hint">
      懒加载就绪：打开样本或导入 .cif / .xyz / .vasp 后才初始化 3D 场景。
    </p>
  </section>
</template>

<style scoped>
.editors-panel { display: flex; flex-direction: column; gap: 10px; padding: 12px; border: 1px solid #334155; border-radius: 8px; background: #0f172a; color: #e2e8f0; }
.panel-head { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; }
.title-wrap { display: flex; align-items: center; gap: 6px; }
.actions { display: flex; flex-wrap: wrap; gap: 6px; }
.chem-body { display: flex; flex-direction: column; gap: 8px; }
.meta-line { display: flex; justify-content: space-between; align-items: center; font-size: 12px; }
.measure-box { padding: 8px; border-radius: 6px; background: #1e293b; display: flex; flex-direction: column; gap: 6px; }
.measure-head { display: flex; justify-content: space-between; align-items: center; }
.measure-prompt { margin: 0; font-size: 12px; color: #93c5fd; }
.degen-warn { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-radius: 4px; background: rgba(245, 158, 11, 0.16); color: #fcd34d; font-size: 12px; }
.fallback-box { display: flex; flex-direction: column; gap: 6px; }
.fallback-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 12px; }
.filter-input { padding: 3px 6px; border-radius: 4px; border: 1px solid #475569; background: #1e293b; color: #f8fafc; font-size: 12px; }
.atom-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(135px, 1fr)); gap: 6px; max-height: 160px; overflow-y: auto; }
.atom-chip { display: flex; flex-direction: column; align-items: flex-start; padding: 5px 7px; border-radius: 4px; border: 1px solid #475569; background: #1e293b; color: inherit; cursor: pointer; font-size: 11px; }
.atom-chip.selected { border-color: #facc15; background: rgba(250, 204, 21, 0.14); }
.atom-chip.occluded { border-style: dashed; opacity: 0.85; }
.mini-btn { display: inline-flex; align-items: center; gap: 4px; padding: 4px 8px; border-radius: 4px; border: 1px solid #475569; background: #1e293b; color: #e2e8f0; cursor: pointer; }
.err-box { margin: 0; padding: 6px 8px; border-radius: 4px; background: rgba(239, 68, 68, 0.15); color: #fca5a5; font-size: 12px; }
.empty-hint { margin: 0; font-size: 12px; color: #94a3b8; }
</style>

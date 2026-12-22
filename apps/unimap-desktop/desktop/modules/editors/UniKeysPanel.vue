<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { Keyboard, ShieldCheck, Power } from 'lucide-vue-next'
import {
  UNIKEYS_PROFILES,
  UniKeysWorkbenchService,
  type UniKeysArbitrationResult,
  type UniKeysFocusTarget,
  type UniKeysProfileId,
} from './unikeys'

const props = withDefaults(
  defineProps<{
    service?: UniKeysWorkbenchService
    disabled?: boolean
  }>(),
  {
    disabled: false,
  },
)

const ownService = props.service ?? new UniKeysWorkbenchService()
const snapshot = ref(ownService.getSnapshot())
const focusTarget = ref<UniKeysFocusTarget>('canvas')
const sampleInputText = ref('')
const lastDispatch = ref<UniKeysArbitrationResult | null>(null)

const unsub = ownService.subscribe(next => {
  snapshot.value = next
})

onBeforeUnmount(() => {
  unsub()
  if (!props.service) {
    ownService.dispose()
  }
})

const isActive = computed(() => !props.disabled && snapshot.value.enabled && snapshot.value.profile !== 'off')

function selectProfile(id: UniKeysProfileId) {
  if (props.disabled) return
  snapshot.value = ownService.setProfile(id)
}

function testArbitration(key: string) {
  if (props.disabled) return
  lastDispatch.value = ownService.dispatchKey({ focusTarget: focusTarget.value }, { key })
  snapshot.value = ownService.getSnapshot()
}

function handleProbeKeydown(event: KeyboardEvent) {
  const res = ownService.dispatchKey(
    { focusTarget: 'input', isComposing: event.isComposing },
    {
      key: event.key,
      code: event.code,
      ctrl: event.ctrlKey,
      meta: event.metaKey,
      alt: event.altKey,
      shift: event.shiftKey,
      repeat: event.repeat,
    },
  )
  lastDispatch.value = res
  if (res.handled) {
    event.preventDefault()
  }
}
</script>

<template>
  <section class="editors-panel" data-testid="unikeys-panel" aria-label="UniKeys 键盘序列导航">
    <header class="panel-head">
      <div class="title-wrap">
        <Keyboard :size="15" />
        <h3>UniKeys 键盘方案与焦点仲裁</h3>
      </div>
      <span class="state-pill" :class="{ active: isActive }">
        {{ props.disabled ? '已停用' : isActive ? `已启用 (${snapshot.profile})` : '已放行 (off)' }}
      </span>
    </header>

    <div class="profile-grid" role="radiogroup" aria-label="快捷键方案">
      <button
        v-for="prof in UNIKEYS_PROFILES"
        :key="prof.id"
        type="button"
        class="profile-card"
        :class="{ selected: snapshot.profile === prof.id }"
        :disabled="props.disabled"
        :data-testid="`unikeys-profile-${prof.id}`"
        @click="selectProfile(prof.id)"
      >
        <strong>{{ prof.label }}</strong>
        <small>{{ prof.description }}</small>
      </button>
    </div>

    <div class="arb-box">
      <div class="arb-row">
        <ShieldCheck :size="14" />
        <label>
          当前模拟焦点域：
          <select v-model="focusTarget" data-testid="unikeys-focus-select">
            <option value="canvas">画布 (canvas)</option>
            <option value="table-cell-nav">表格导航态 (table-cell-nav)</option>
            <option value="table-cell-editing">表格单元格编辑 (table-cell-editing)</option>
            <option value="input">文本输入框 (input)</option>
            <option value="terminal">终端 (terminal)</option>
          </select>
        </label>
        <button type="button" class="mini-btn" :disabled="props.disabled" @click="testArbitration('j')">
          试按 j
        </button>
        <button type="button" class="mini-btn" :disabled="props.disabled" @click="testArbitration('ArrowDown')">
          试按 ↓
        </button>
      </div>

      <label class="probe-input-label">
        输入框防劫持验证（聚焦输入 j / k / Enter 应原生输入，不被截获）：
        <input
          v-model="sampleInputText"
          type="text"
          class="probe-input"
          data-testid="unikeys-safe-input"
          placeholder="在此输入 j / k / 汉字测试…"
          @keydown="handleProbeKeydown"
        />
      </label>

      <p v-if="lastDispatch" class="arb-result" data-testid="unikeys-dispatch-result">
        <strong>{{ lastDispatch.handled ? '已命中' : '已放行' }}</strong>
        [{{ lastDispatch.layer }}] — {{ lastDispatch.reason }}
      </p>
    </div>

    <footer class="panel-foot">
      <Power :size="12" />
      <span>工作区: {{ snapshot.workspaceId }} · 自定义模式: {{ snapshot.modeCount }}</span>
    </footer>
  </section>
</template>

<style scoped>
.editors-panel { display: flex; flex-direction: column; gap: 12px; padding: 12px; border: 1px solid #334155; border-radius: 8px; background: #0f172a; color: #e2e8f0; }
.panel-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
.title-wrap { display: flex; align-items: center; gap: 6px; }
.state-pill { font-size: 12px; padding: 2px 8px; border-radius: 999px; background: #334155; }
.state-pill.active { background: #0f766e; color: #ecfeff; }
.profile-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px; }
.profile-card { text-align: left; display: flex; flex-direction: column; gap: 4px; padding: 8px; border-radius: 6px; border: 1px solid #475569; background: #1e293b; color: inherit; cursor: pointer; }
.profile-card.selected { border-color: #38bdf8; background: #0c4a6e; }
.arb-box { display: flex; flex-direction: column; gap: 8px; padding: 10px; border-radius: 6px; background: #1e293b; }
.arb-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.probe-input-label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; }
.probe-input { padding: 6px 8px; border-radius: 4px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; }
.mini-btn { padding: 4px 8px; border-radius: 4px; border: 1px solid #475569; background: #0f172a; color: #e2e8f0; cursor: pointer; }
.arb-result { margin: 0; font-size: 12px; color: #cbd5e1; }
.panel-foot { display: flex; align-items: center; gap: 6px; font-size: 11px; color: #94a3b8; }
</style>

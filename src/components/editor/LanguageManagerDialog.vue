<template>
  <Teleport to="body">
    <div class="langmgr-overlay" @click.self="$emit('close')">
      <div class="langmgr-dialog">
        <div class="langmgr-header">
          <h3>语言包管理</h3>
          <button class="close-btn" @click="$emit('close')">✕</button>
        </div>

        <div class="langmgr-search">
          <Search :size="14" class="langmgr-search-icon" />
          <input
            ref="searchInputRef"
            v-model="query"
            type="text"
            spellcheck="false"
            autocomplete="off"
            placeholder="搜索语言名 / 别名（如 kt、cpp、纯文本）"
          />
          <button v-if="query" class="langmgr-clear" title="清空" @click="query = ''">×</button>
        </div>

        <div class="langmgr-body">
          <template v-if="query.trim()">
            <div
              v-for="pack in searchedPacks"
              :key="pack.value"
              class="langmgr-row"
            >
              <LangRowContent :pack="pack" />
            </div>
            <div v-if="searchedPacks.length === 0" class="langmgr-empty">无匹配语言包</div>
          </template>

          <template v-else>
            <div class="langmgr-section-title">已启用 · {{ enabledRows.length }}</div>
            <div v-for="pack in enabledRows" :key="pack.value" class="langmgr-row">
              <LangRowContent :pack="pack" />
            </div>
            <div class="langmgr-section-title">未安装 · {{ disabledRows.length }}</div>
            <div v-for="pack in disabledRows" :key="pack.value" class="langmgr-row">
              <LangRowContent :pack="pack" />
            </div>
          </template>
        </div>

        <div class="langmgr-footer">
          <span class="langmgr-hint">
            卸载只是从语言搜索列表移除；文档中已使用的节点继续高亮，随时可装回。
          </span>
          <button class="langmgr-reset" @click="resetLanguages">恢复默认</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, h, defineComponent, type PropType } from 'vue'
import { Search } from 'lucide-vue-next'
import {
  allLanguagePacks, enabledLanguages, scoreLanguage,
  isLanguageEnabled, isLanguageInstalled, installingLanguage,
  installLanguage, uninstallLanguage, resetLanguages,
  type LanguageInfo,
} from '@/utils/highlight'
import { useMapStore } from '@/stores/mapStore'
import { beginSession, endSession, isImeComposing } from '@/services/editSession'
import type { MindMapNode } from '@/types'

const mapStore = useMapStore()
const query = ref('')
const searchInputRef = ref<HTMLInputElement | null>(null)

/** 当前文档正在使用的语言值集合（决定「使用中」徽章） */
const docLanguageSet = computed<Set<string>>(() => {
  const set = new Set<string>()
  const walk = (node: MindMapNode) => {
    const lang = node.data?.code?.language
    if (lang) set.add(lang)
    node.children.forEach(walk)
  }
  if (mapStore.document?.root) walk(mapStore.document.root)
  return set
})

const VIRTUAL_ROWS: LanguageInfo[] = [
  { value: 'text', label: '纯文本', aliases: ['plain', 'txt'] },
  { value: 'lean', label: 'Lean', aliases: ['lean4'] },
]

const enabledRows = computed<LanguageInfo[]>(() => {
  const rows = [...enabledLanguages.value]
  rows.sort((a, b) => {
    if (a.value === 'text') return -1
    if (b.value === 'text') return 1
    return a.label.localeCompare(b.label)
  })
  return rows
})

const disabledRows = computed<LanguageInfo[]>(() => {
  const enabled = new Set(enabledLanguages.value.map(l => l.value))
  return allLanguagePacks.value.filter(p => !enabled.has(p.value))
})

const searchedPacks = computed<LanguageInfo[]>(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return []
  const all = [...allLanguagePacks.value, ...VIRTUAL_ROWS]
  return all
    .map(pack => ({ pack, score: scoreLanguage(pack, q) }))
    .filter(item => Number.isFinite(item.score))
    .sort((a, b) => a.score - b.score || a.pack.label.localeCompare(b.pack.label))
    .map(item => item.pack)
})

// ---------- 行内容（函数式组件，避免模板三处重复） ----------
const LangRowContent = defineComponent({
  props: {
    pack: { type: Object as PropType<LanguageInfo>, required: true },
  },
  setup(props) {
    return () => {
      const pack = props.pack
      const virtual = pack.value === 'text' || pack.value === 'lean'
      const enabled = isLanguageEnabled(pack.value)
      const installed = isLanguageInstalled(pack.value)
      const installing = installingLanguage.value === pack.value
      const inUse = docLanguageSet.value.has(pack.value)
      const aliasChips = pack.aliases.slice(0, 3)

      const action = virtual
        ? h('span', { class: 'langmgr-tag' }, '常显')
        : enabled
          ? h('button', {
              class: 'langmgr-btn uninstall',
              onClick: () => uninstallLanguage(pack.value),
            }, '卸载')
          : h('button', {
              class: ['langmgr-btn', 'install', { busy: installing }],
              disabled: installing,
              onClick: () => installLanguage(pack.value),
            }, installing ? '安装中…' : installed ? '启用' : '安装')

      return h('div', { class: 'langmgr-row-main' }, [
        h('div', { class: 'langmgr-row-info' }, [
          h('span', { class: 'langmgr-row-label' }, pack.label),
          h('span', { class: 'langmgr-row-value' }, pack.value),
          aliasChips.length
            ? h('span', { class: 'langmgr-row-aliases' }, aliasChips.join(' · '))
            : null,
        ]),
        h('div', { class: 'langmgr-row-side' }, [
          inUse ? h('span', { class: 'langmgr-badge in-use' }, '使用中') : null,
          !virtual && installed && !enabled ? h('span', { class: 'langmgr-badge' }, '已下载') : null,
          action,
        ]),
      ])
    }
  },
})

let modalToken: number | null = null

onMounted(() => {
  modalToken = beginSession(
    { kind: 'modal', targetId: 'language-manager', source: 'LanguageManagerDialog' },
    { cancel: () => emit('close') },
  )
  window.addEventListener('keydown', onKeydown, { capture: true })
  searchInputRef.value?.focus()
})
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown, { capture: true } as EventListenerOptions)
  if (modalToken !== null) {
    endSession('modal', modalToken)
    modalToken = null
  }
})

const emit = defineEmits<{ close: [] }>()

function onKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  }
}
</script>

<style scoped>
.langmgr-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.5);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
}

.langmgr-dialog {
  background: var(--color-bg);
  border-radius: 12px;
  width: min(560px, 92vw);
  max-height: min(72vh, 640px);
  display: flex;
  flex-direction: column;
  box-shadow: 0 24px 64px rgba(0, 0, 0, 0.3);
  overflow: hidden;
}

.langmgr-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px 10px;
}

.langmgr-header h3 {
  margin: 0;
  font-size: 15px;
  color: var(--color-text);
}

.close-btn {
  border: none;
  background: transparent;
  cursor: pointer;
  font-size: 13px;
  color: var(--color-text-secondary);
  padding: 4px 6px;
  border-radius: 6px;
}

.close-btn:hover {
  background: var(--color-bg-secondary);
  color: var(--color-text);
}

.langmgr-search {
  position: relative;
  display: flex;
  align-items: center;
  margin: 0 16px 10px;
  padding: 0 8px;
  border: 1px solid var(--color-border);
  border-radius: 8px;
  background: var(--color-bg-secondary);
}

.langmgr-search-icon {
  color: var(--color-text-secondary);
  flex: none;
}

.langmgr-search input {
  flex: 1;
  border: none;
  background: transparent;
  padding: 8px 6px;
  font-size: 13px;
  color: var(--color-text);
  outline: none;
}

.langmgr-clear {
  border: none;
  background: transparent;
  cursor: pointer;
  color: var(--color-text-secondary);
  font-size: 14px;
  padding: 2px 6px;
  border-radius: 4px;
}

.langmgr-body {
  flex: 1;
  overflow-y: auto;
  padding: 0 8px;
}

.langmgr-section-title {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--color-text-secondary);
  padding: 8px 10px 4px;
  position: sticky;
  top: 0;
  background: var(--color-bg);
  z-index: 1;
}

.langmgr-row {
  padding: 0 8px;
}

.langmgr-row:hover {
  background: var(--color-bg-secondary);
  border-radius: 6px;
}

.langmgr-row-main {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 2px;
}

.langmgr-row-info {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  flex: 1;
}

.langmgr-row-label {
  font-size: 13px;
  color: var(--color-text);
  font-weight: 500;
  flex: none;
}

.langmgr-row-value {
  font-size: 11px;
  color: var(--color-text-secondary);
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
  flex: none;
}

.langmgr-row-aliases {
  font-size: 11px;
  color: var(--color-text-secondary);
  opacity: 0.75;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.langmgr-row-side {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.langmgr-badge {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--color-bg-secondary);
  color: var(--color-text-secondary);
  border: 1px solid var(--color-border);
}

.langmgr-badge.in-use {
  background: rgba(59, 130, 246, 0.1);
  color: var(--color-primary);
  border-color: transparent;
}

.langmgr-btn {
  font-size: 12px;
  padding: 3px 12px;
  border-radius: 6px;
  cursor: pointer;
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text);
  min-width: 58px;
}

.langmgr-btn.install {
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: #fff;
}

.langmgr-btn.install:hover {
  filter: brightness(1.05);
}

.langmgr-btn.install.busy {
  opacity: 0.6;
  cursor: wait;
}

.langmgr-btn.uninstall:hover {
  border-color: #cf222e;
  color: #cf222e;
}

.langmgr-tag {
  font-size: 11px;
  color: var(--color-text-secondary);
  padding: 3px 6px;
}

.langmgr-empty {
  padding: 20px;
  text-align: center;
  font-size: 13px;
  color: var(--color-text-secondary);
}

.langmgr-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px 14px;
  border-top: 1px solid var(--color-border);
}

.langmgr-hint {
  font-size: 11px;
  color: var(--color-text-secondary);
  line-height: 1.5;
}

.langmgr-reset {
  flex: none;
  font-size: 12px;
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid var(--color-border);
  background: transparent;
  color: var(--color-text);
  cursor: pointer;
}

.langmgr-reset:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}
</style>

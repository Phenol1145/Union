<script setup lang="ts">
import { ref, onUnmounted } from 'vue'
import { Database, Braces, Keyboard, Search, NotebookPen, Copy, Sheet, PenTool, Box, FlaskConical, Clock, ListChecks, Layers } from 'lucide-vue-next'
import ResearchDesk from './ResearchDesk.vue'
import ProfessionalDesk from './ProfessionalDesk.vue'
import { entries, keys, pageKey } from './desk'

const icons = { unidata:Database, unidit:Braces, unikeys:Keyboard, unisearch:Search, unipapers:NotebookPen, unianki:Copy,
  unioffice:Sheet, unidesign:PenTool, unichem:Box, unilab:FlaskConical, unitime:Clock, unimanager:ListChecks }
const groups = [...new Set(keys.map(k => entries[k].group))]
const storage = document.documentElement.dataset.storage || '本机临时库 · 退出服务时清除'
const page = ref(pageKey(location.hash))
function change() { page.value = pageKey(location.hash) }
window.addEventListener('hashchange', change)
onUnmounted(() => window.removeEventListener('hashchange', change))
</script>

<template>
  <aside>
    <div class="brand"><Layers :size="26" />Union <span>工作台</span></div>
    <nav v-for="group in groups" :key="group" :aria-label="group">
      <strong>{{ group }}</strong>
      <a v-for="key in keys.filter(k => entries[k].group === group)" :key="key" :href="'#'+key"
         :aria-current="page === key ? 'page' : undefined">
        <component :is="icons[key]" :size="17" />{{ entries[key].name }}
      </a>
    </nav>
  </aside>
  <main>
    <header>
      <div><small>{{ entries[page].group }}　/　{{ entries[page].name }}</small>
        <h1>{{ entries[page].title }}</h1></div>
      <span class="badge">{{ storage }}</span>
    </header>
    <ResearchDesk v-show="!entries[page].task" :page="page" />
    <ProfessionalDesk v-if="entries[page].task" :key="page" :page="page" />
  </main>
</template>

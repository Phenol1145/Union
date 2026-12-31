<template>
  <div class="query-switcher" role="group" aria-label="查询显示方式" @mousedown.stop @click.stop @dblclick.stop>
    <button v-for="option in modes" :key="option.id" type="button" :aria-pressed="view === option.id"
      :data-query-view="option.id" @click="emit('change',option.id)">{{ option.name }}</button>
  </div>
</template>

<script setup lang="ts">
import type { QueryView } from '@uni/unimap-engine'

defineProps<{view:QueryView}>()
const emit = defineEmits<{change:[view:QueryView]}>()
const modes = [{id:'table',name:'表格'},{id:'list',name:'列表'},{id:'graph',name:'关系图'}] as const
</script>

<style scoped>
.query-switcher { display:inline-flex; flex:none; gap:2px; border:1px solid var(--color-border);
  border-radius:7px; padding:2px; background:var(--color-bg-secondary); }
.query-switcher button { color:var(--color-text); background:transparent; font:inherit; font-size:12px;
  line-height:18px; padding:1px 7px; border:0; border-radius:5px; cursor:pointer; white-space:nowrap; }
.query-switcher button:hover { color:var(--color-primary); background:var(--color-bg); }
.query-switcher button[aria-pressed=true] { background:var(--color-primary); color:white; }
</style>

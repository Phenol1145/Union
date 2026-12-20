<template>
  <section class="forms" aria-label="双向工作流">
    <nav aria-label="工作流方向">
      <button data-testid="forms-ingest-tab" :aria-pressed="ingesting" :disabled="busy || !!state.review || !!state.pending"
        @click="changeDirection('ingest')">
        <Database :size="17" />
        <span>摄入<small>单元格 → .um</small></span>
      </button>
      <button data-testid="forms-produce" :aria-pressed="!ingesting" :disabled="busy || !!state.review || !!state.pending"
        @click="changeDirection('produce')">
        <Workflow :size="17" />
        <span>生产<small>.um → 笔记</small></span>
      </button>
    </nav>

    <section v-if="state.pending && !state.review" data-testid="forms-pending">
      <h3>上次写入尚待核对</h3>
      <p>先恢复上次确认，再查回记录或用原操作号重试。</p>
      <code>操作号 · {{ state.pending }}</code>
      <div class="actions">
        <button class="primary" data-testid="forms-recover" :disabled="busy" @click="flow.recover()">恢复上次确认</button>
        <button v-if="state.manual" data-testid="forms-recovery-end" :disabled="busy" @click="flow.endRecovery()">
          已人工核对，结束恢复
        </button>
      </div>
    </section>

    <template v-else-if="ingesting">
      <section>
        <h3><i>1</i>检索 UniStorage <small>术语表</small></h3>
        <label class="column">示例列
          <select data-testid="forms-column" v-model="column" :disabled="busy">
            <option v-for="(item, key) in sampleColumns" :key="key" :value="key">
              {{ item.title }} · {{ typeNames[item.type] }}（{{ item.type }}）
            </option>
          </select>
        </label>
        <form @submit.prevent="flow.search(state.query)">
          <input type="search" v-model="state.query" aria-label="检索术语"
            :placeholder="column === 'label' ? '试试光合作用，留空查看全部' : '按本列的值检索，留空查看全部'"
            :disabled="busy" maxlength="256" data-testid="forms-search-query" />
          <button class="primary" data-testid="forms-search" :disabled="busy"><Search :size="15" />检索</button>
        </form>
        <small v-if="!state.cells">数据来自本地示例集合。仅交付所选单元格。</small>
        <small v-else-if="!state.cells.length" role="status">没有匹配的单元格。请更换关键词。</small>
      </section>
      <section v-if="state.cells?.length">
        <h3><i>2</i>选择单元格 <small>共 {{ state.cells.length }} 项</small></h3>
        <ApprovedView context="cell" :items="cells" :locked="busy" @select="flow.selectCell">
          <template #before="{ active }">
            <div v-if="!active" class="choices" aria-label="候选单元格">
              <button v-for="item in state.cells" :key="item.id" :aria-pressed="item.id === state.cell?.id"
                data-testid="forms-cell" :disabled="busy" @click="flow.selectCell(item.id)">
                <span>{{ item.text }}</span><code>{{ item.id }}</code>
              </button>
            </div>
          </template>
        </ApprovedView>
      </section>
      <section v-if="state.cell">
        <h3><i>3</i>生成独立导图 <small>{{ state.cell.id }} · {{ sampleColumns[state.column].title }}</small></h3>
        <div class="medium" data-testid="forms-cell-medium">
          <p>{{ describe(state.cell.medium) }}</p>
          <blockquote data-testid="forms-selection">{{ formatBasic(state.cell.medium.value) }}</blockquote>
          <small>来源 · {{ state.cell.medium.source.uri }}</small>
        </div>
        <button v-if="!state.generated" class="primary" data-testid="forms-ingest" :disabled="busy"
          @click="flow.ingest()">生成 .um <ArrowRight :size="15" /></button>
        <template v-else>
          <p class="success" role="status"><CircleCheck :size="16" />导图已生成，可离线打开</p>
          <small>保留值、基本类型和来源。不包含{{ state.generated.losses.join('、') }}。</small>
          <div class="actions">
            <button class="primary" data-testid="forms-download" @click="download(state.generated.raw, 'selection.um')">
              <Download :size="15" />下载 .um
            </button>
            <button data-testid="forms-record" @click="downloadRecord">下载转换记录</button>
            <button data-testid="forms-use" :disabled="busy" @click="flow.openMap(state.generated)">
              在 UniMap 中打开 <ArrowRight :size="15" />
            </button>
          </div>
        </template>
      </section>
    </template>

    <template v-else-if="!state.review">
      <section>
        <h3><i>1</i>在 UniMap 打开导图</h3>
        <div class="actions">
          <label class="file">
            <FolderOpen :size="16" />打开 .um
            <input data-testid="forms-file" type="file" accept=".um" :disabled="busy" @change="pick" />
          </label>
          <button v-if="state.generated" data-testid="forms-use" :disabled="busy"
            @click="flow.openMap(state.generated)">使用刚生成的导图</button>
        </div>
        <small>本地服务将解析完整文件，最大 1 MiB。原件保持不变。</small>
        <p v-if="state.name" class="document"><FileText :size="15" />{{ state.name }}</p>
      </section>
      <section v-if="state.nodes.length">
        <h3><i>2</i>选择并编辑节点 <small>共 {{ state.nodes.length }} 项</small></h3>
        <ApprovedView :key="state.revision" context="node" :items="nodes" :locked="busy"
          @select="flow.selectNode" @edit="flow.edit">
          <template #before="{ active }">
            <template v-if="!active">
              <div class="choices" aria-label="候选节点">
                <button v-for="item in state.nodes" :key="item.id" :aria-pressed="item.id === state.node?.id"
                  data-testid="forms-node" :disabled="busy" @click="flow.selectNode(item.id)">
                  <span>{{ item.text }}</span><code>{{ item.id }}</code>
                </button>
              </div>
              <textarea v-if="state.node" aria-label="节点正文" data-testid="forms-text" rows="3" maxlength="32768"
                :aria-invalid="!draft" :aria-describedby="!draft ? 'draft-error' : undefined"
                :value="state.text" :disabled="busy" @input="updateDraft" />
              <small v-if="state.node && state.nodes.length > 1">切换节点会放弃未保存的编辑。</small>
            </template>
          </template>
          <template #after="{ active }">
            <div v-if="state.node" class="medium" data-testid="forms-node-medium">
              <p>{{ describe(state.node.medium) }}</p>
              <p v-if="!draft" id="draft-error" role="alert" data-testid="forms-draft-error">
                {{ hints[state.node.medium.value.type] }}
              </p>
              <template v-else-if="active || draft.type !== 'text'">
                <small>值预览</small>
                <blockquote data-testid="forms-draft-value"><span :data-testid="active ? 'forms-draft' : undefined">{{ formatBasic(draft) }}</span></blockquote>
              </template>
              <small>来源 · {{ state.node.medium.source.uri }}</small>
            </div>
          </template>
        </ApprovedView>
        <div v-if="state.node" class="actions">
          <button data-testid="forms-copy" :disabled="busy || !draft" @click="downloadCopy">
            <Download :size="15" />下载编辑副本
          </button>
          <small v-if="draft?.type === 'text'">{{ state.text.length }} 字符</small>
        </div>
      </section>
      <section v-if="state.node">
        <h3><i>3</i>指定目标集合</h3>
        <form @submit.prevent="flow.preview()">
          <input v-model="state.target" data-testid="forms-target" aria-label="目标集合" placeholder="输入 notes"
            autocomplete="off" spellcheck="false" :disabled="busy" />
          <button class="primary" data-testid="forms-preview"
            :disabled="busy || state.target !== 'notes' || !draft">预览写入 <ArrowRight :size="15" /></button>
        </form>
        <small>仅支持向 notes 新增一条记录，确认前不会写入。</small>
      </section>
    </template>

    <section v-else data-testid="forms-review">
      <h3 v-if="state.uncertain">核对上次写入</h3>
      <h3 v-else-if="!state.receipt"><i>4</i>核对写入预览</h3>
      <h3 v-else class="success"><CircleCheck :size="18" />{{ state.receipt.replayed ? '已核对原回执' : '已写入目标集合' }}</h3>
      <p><strong>{{ state.review.target }}</strong> · 新增 1 条</p>
      <div class="medium" data-testid="forms-review-medium">
        <p>{{ describe(state.review.medium) }}</p>
        <blockquote>{{ formatBasic(state.review.medium.value) }}</blockquote>
        <small>来源 · {{ state.review.medium.source.uri }}</small>
      </div>
      <small>不写入{{ state.review.losses.join('、') }}。</small>
      <details>
        <summary>版本与操作号</summary>
        <dl>
          <dt>文件摘要</dt><dd>{{ state.review.inputVersion }}</dd>
          <dt>目标版本</dt><dd>{{ state.review.version }}</dd>
          <dt>操作号</dt><dd>{{ state.review.operation }}</dd>
        </dl>
      </details>
      <div v-if="!state.receipt" class="actions">
        <button v-if="state.uncertain" data-testid="forms-lookup" :disabled="busy" @click="flow.lookup()">
          <Search :size="15" />查回目标记录
        </button>
        <button v-else data-testid="forms-cancel" :disabled="busy" @click="flow.cancel()">取消</button>
        <button class="primary" data-testid="forms-confirm" :disabled="busy" @click="flow.confirm()">
          {{ state.uncertain ? '用原操作号重试' : '确认写入' }}
        </button>
      </div>
      <template v-else>
        <p data-testid="forms-receipt">记录编号 · {{ state.receipt.id }}</p>
        <div class="actions">
          <button class="primary" data-testid="forms-lookup" :disabled="busy" @click="flow.lookup()">
            <Search :size="15" />查回目标记录
          </button>
          <button :disabled="busy" @click="flow.finish()">完成</button>
        </div>
        <article v-if="state.found" role="status" data-testid="forms-result">
          <p class="success"><CircleCheck :size="16" />已核对编号、操作号、来源、值和类型</p>
          <div class="medium" data-testid="forms-result-medium">
            <p>{{ describe(state.found.medium) }}</p>
            <blockquote>{{ formatBasic(state.found.medium.value) }}</blockquote>
            <small>来源 · {{ state.found.medium.source.uri }}</small>
          </div>
        </article>
      </template>
    </section>

    <p v-if="busy" class="activity" data-testid="forms-busy" role="status">
      <LoaderCircle :size="15" />{{ state.busy }}，收起面板后仍会继续
    </p>
    <p v-else-if="state.error" role="alert" data-testid="forms-error">{{ state.error }}</p>
    <p v-else-if="state.notice" role="status" data-testid="forms-notice">{{ state.notice }}</p>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { ArrowRight, CircleCheck, Database, Download, FileText, FolderOpen, LoaderCircle, Search, Workflow } from 'lucide-vue-next'
import ApprovedView from './ApprovedView.vue'
import { formsSession as flow, sampleColumns } from '@/services/formsSession'
import { formatBasic, type BasicType, type ValueMedium } from '@uni/unidataset/medium'

const { state, draft } = flow
const column = computed({ get: () => state.column, set: flow.chooseColumn })
const typeNames: Record<BasicType, string> = {
  text: '文本', integer: '整数', number: '实数', boolean: '布尔值', date: '日期', null: '空值',
}
const hints: Record<BasicType, string> = {
  text: '请填写非空白的节点正文。',
  integer: '请输入安全范围内的整数，例如 0 或 -12。请勿加小数点或前导零。',
  number: '请输入有限实数，例如 0.125 或 1.0。',
  boolean: '布尔值只能输入 true 或 false。',
  date: '请按 YYYY-MM-DD 输入有效日期，例如 2024-02-29。',
  null: '显式空值请填写 null，不能留空。',
}

function describe(medium: ValueMedium) {
  const { type } = medium.value
  const domain = medium.typeId ? ' · 领域标记 ' + medium.typeId : ''
  return '基本类型 · ' + typeNames[type] + '（' + type + '）' + domain
}

const busy = computed(() => !!state.busy)
const ingesting = computed(() => state.direction === 'ingest')
const cells = computed(() => (state.cells ?? []).map(({ id, text }) => ({ id, label: text })))
const nodes = computed(() => state.nodes.map(({ id, text }) => ({
  id, label: state.node?.id === id ? state.text : text,
})))

function changeDirection(direction: typeof state.direction) {
  state.error = state.notice = ''
  state.direction = direction
}

function pick(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void flow.openMap(file)
}

function updateDraft(event: Event) {
  if (state.node) flow.edit(state.node.id, (event.target as HTMLTextAreaElement).value)
}

function download(raw: string, name: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([raw], { type: 'application/octet-stream' }))
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}

function downloadRecord() {
  if (flow.record.value) download(JSON.stringify(flow.record.value, null, 2), 'selection.json')
}

async function downloadCopy() {
  const raw = await flow.copy()
  if (raw) download(raw, 'edited.um')
}
</script>

<style scoped>
.forms {
  --accent: var(--color-primary-hover);
  --wash: color-mix(in srgb, var(--color-primary) 9%, var(--color-bg));
  padding: 16px 18px;
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.forms, section, article { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; }
section + section, article { border-top: 1px solid var(--color-border); padding-top: 14px; margin-top: 4px; }
h3, .actions, form, button, .file, .success, .activity, .document, .column {
  display: flex; align-items: center; gap: 8px;
}
h3 { font-size: 14px; font-weight: 600; }
h3 small { margin-left: auto; }
i {
  display: inline-grid; place-items: center; flex-shrink: 0;
  width: 21px; height: 21px; font-size: 12px; font-style: normal;
  color: var(--accent); background: var(--wash); border-radius: 50%;
}
small, code, summary, dl { color: var(--color-text-secondary); font-size: 12px; font-weight: 400; }
button, .file, input, textarea, select {
  font: inherit; color: inherit; background: var(--color-bg); border: 1px solid var(--color-border);
  border-radius: 7px; padding: 7px 11px;
}
button, .file { justify-content: center; font-weight: 500; cursor: pointer; flex-shrink: 0; }
button:disabled, .file:has(:disabled) { opacity: .5; cursor: default; }
button:not(:disabled):hover, .file:hover { border-color: var(--accent); }
button.primary { background: #1d4ed8; color: white; border-color: transparent; }
button.primary:not(:disabled):hover { background: #1e40af; }
input, textarea, select { width: 100%; min-width: 0; }
.column { white-space: nowrap; }
.medium { display: grid; gap: 5px; grid-template-columns: minmax(0, 1fr); }
.medium p:not([role=alert]) { font-weight: 500; }
textarea { resize: vertical; min-height: 64px; }
:focus-visible, .file:focus-within { outline: 2px solid var(--color-primary); outline-offset: 1px; }
nav {
  display: grid; grid-template-columns: 1fr 1fr; padding: 4px; gap: 4px;
  border-radius: 10px; background: var(--color-bg-secondary); margin-bottom: 6px;
}
nav button { background: transparent; border-color: transparent; text-align: left; font-weight: 600; gap: 10px; }
nav button[aria-pressed=true] { color: var(--accent); background: var(--color-bg); border-color: var(--color-border); box-shadow: 0 1px 4px #0001; }
nav button:disabled { opacity: 1; }
nav small { display: block; }
.choices { display: grid; gap: 5px; max-height: 150px; overflow: auto; padding: 3px; margin: -3px; }
.choices button { min-width: 0; justify-content: space-between; text-align: left; }
.choices span, .choices code { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.choices code { flex-shrink: 0; max-width: 34%; font-size: 11px; }
.choices button[aria-pressed=true] { background: var(--wash); border-color: var(--color-primary); }
blockquote {
  background: var(--color-bg-secondary); padding: 10px 12px; border-radius: 6px;
  max-height: 160px; overflow: auto; white-space: pre-wrap;
}
.actions { flex-wrap: wrap; }
.file { position: relative; overflow: hidden; }
.file input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
.success { color: #047857; font-weight: 600; }
[role=alert] { color: #b45309; }
[data-theme="dark"] .forms { --accent: #93c5fd; }
[data-theme="dark"] .success { color: #6ee7b7; }
[data-theme="dark"] [role=alert] { color: #fdba74; }
summary { cursor: pointer; }
dl { display: grid; grid-template-columns: auto 1fr; gap: 6px 12px; margin-top: 10px; }
dd { color: var(--color-text); font-family: monospace; }
.activity { color: var(--accent); }
@media (max-width: 380px) {
  .forms { padding: 12px; }
  nav button { gap: 4px; padding: 6px 4px; }
  form { flex-wrap: wrap; }
}
</style>

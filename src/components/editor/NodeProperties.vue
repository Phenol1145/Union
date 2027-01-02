<template>
  <aside class="side-panel">
    <div class="panel-header">
      <span>节点属性</span>
      <button class="close-btn" @click="$emit('close')">
        <X :size="16" />
      </button>
    </div>
    
    <div class="panel-content" v-if="node">
      <p v-if="pinned" class="unidit-offline-hint">固定快照只读。要编辑内容，请在共享实例中解绑或跟随最新。</p>
      <!-- 基本信息 -->
      <div class="property-group" :inert="pinned">
        <label>节点文本</label>
        <input 
          type="text" 
          :value="textDraft"
          @focus="onFieldFocus('text')"
          @input="onFieldInput('text', $event)"
          @compositionstart="onFieldCompositionStart"
          @compositionend="onFieldCompositionEnd('text', $event)"
          @blur="onFieldBlur('text')"
          @keydown="onFieldKeydown('text', $event)"
          placeholder="输入节点内容..." 
        />
      </div>
      
      <!-- 样式设置 -->
      <div class="property-group" :inert="pinned && !!node.data?.shared?.shareStyle">
        <label>节点样式</label>
        <div class="style-row">
          <div class="style-item">
            <span class="style-label">背景色</span>
            <input 
              type="color" 
              :value="node.style?.background || '#f9fafb'"
              @input="handleStyleChange('background', $event)"
            />
          </div>
          <div class="style-item">
            <span class="style-label">文字色</span>
            <input 
              type="color" 
              :value="node.style?.color || '#1f2937'"
              @input="handleStyleChange('color', $event)"
            />
          </div>
          <div class="style-item">
            <span class="style-label">边框色</span>
            <input 
              type="color" 
              :value="node.style?.borderColor || '#e5e7eb'"
              @input="handleStyleChange('borderColor', $event)"
            />
          </div>
        </div>
        
        <div class="style-row mt-8">
          <div class="style-item flex-1">
            <span class="style-label">字号</span>
            <select 
              :value="node.style?.fontSize || 14"
              @change="handleStyleChange('fontSize', $event)"
            >
              <option :value="12">12px</option>
              <option :value="14">14px</option>
              <option :value="16">16px</option>
              <option :value="18">18px</option>
              <option :value="20">20px</option>
              <option :value="24">24px</option>
              <option :value="28">28px</option>
              <option :value="32">32px</option>
            </select>
          </div>
          <div class="style-item flex-1">
            <span class="style-label">粗细</span>
            <select 
              :value="node.style?.fontWeight || 'normal'"
              @change="handleStyleChange('fontWeight', $event)"
            >
              <option value="normal">常规</option>
              <option value="bold">加粗</option>
            </select>
          </div>
        </div>

        <div class="style-row mt-8">
          <div class="style-item flex-1">
            <span class="style-label">形状</span>
            <select 
              :value="node.style?.shape || 'rect'"
              @change="handleStyleChange('shape', $event)"
            >
              <option value="rect">矩形</option>
              <option value="round">圆角矩形</option>
              <option value="ellipse">椭圆</option>
              <option value="diamond">菱形</option>
            </select>
          </div>
        </div>
        
        <button class="reset-style-btn" @click="resetStyle">
          <RotateCcw :size="12" />
          重置样式
        </button>
      </div>
      
      <!-- 图片 -->
      <div class="property-group" :inert="pinned">
        <label>节点图片</label>
        <div class="image-input">
          <input 
            type="url" 
            :value="imageDraft"
            @focus="onFieldFocus('image')"
            @input="onFieldInput('image', $event)"
            @compositionstart="onFieldCompositionStart"
            @compositionend="onFieldCompositionEnd('image', $event)"
            @blur="onFieldBlur('image')"
            @keydown="onFieldKeydown('image', $event)"
            placeholder="输入图片 URL..." 
          />
          <button 
            v-if="node.data?.image"
            class="clear-btn"
            @click="clearImage"
            title="清除图片"
          >
            <X :size="14" />
          </button>
        </div>
        <div v-if="node.data?.image" class="image-preview">
          <img 
            v-if="!imageLoadError"
            :src="node.data.image"
            :style="imagePreviewStyle"
            @error="handleImageError" 
            @load="handleImageLoad($event)"
          />
          <div v-else class="image-error">图片加载失败</div>
        </div>
        <div v-if="node.data?.image" class="image-size-control">
          <div class="size-header">
            <span class="style-label">Width</span>
            <span class="size-value">{{ nodeImageWidth }}px</span>
          </div>
          <input
            type="range"
            :min="imageWidthMin"
            :max="imageWidthMax"
            step="10"
            :value="nodeImageWidth"
            @input="handleImageWidthChange"
          />
        </div>
      </div>
      
      <!-- 图标选择 -->
      <div class="property-group" :inert="pinned">
        <label>图标</label>
        <div class="icon-grid">
          <button 
            v-for="icon in iconList" 
            :key="icon.value"
            class="icon-btn"
            :class="{ active: node.data?.icon === icon.value }"
            @click="setIcon(icon.value)"
            :title="icon.label"
          >
            {{ icon.emoji }}
          </button>
          <button 
            class="icon-btn clear"
            @click="setIcon(undefined)"
            title="清除图标"
          >
            <X :size="12" />
          </button>
        </div>
      </div>
      
      <!-- 优先级 -->
      <div class="property-group" :inert="pinned">
        <label>优先级</label>
        <div class="priority-selector">
          <button 
            v-for="p in 9" 
            :key="p"
            class="priority-btn"
            :class="{ active: node.data?.priority === p }"
            @click="setPriority(p)"
          >
            {{ p }}
          </button>
          <button 
            class="priority-btn clear"
            @click="setPriority(undefined)"
          >
            <X :size="12" />
          </button>
        </div>
      </div>
      
      <!-- 进度 -->
      <div class="property-group" :inert="pinned">
        <label>进度</label>
        <div class="progress-selector">
          <input 
            type="range" 
            min="0" 
            max="100" 
            step="10"
            :value="node.data?.progress || 0"
            @input="handleProgressChange"
          />
          <span class="progress-value">{{ node.data?.progress || 0 }}%</span>
        </div>
      </div>
      
      <!-- 超链接 -->
      <div class="property-group" :inert="pinned">
        <label>超链接</label>
        <div class="link-input">
          <input 
            type="url" 
            :value="linkDraft"
            @focus="onFieldFocus('link')"
            @input="onFieldInput('link', $event)"
            @compositionstart="onFieldCompositionStart"
            @compositionend="onFieldCompositionEnd('link', $event)"
            @blur="onFieldBlur('link')"
            @keydown="onFieldKeydown('link', $event)"
            placeholder="https://... 或 unimap://doc/..." 
          />
          <button 
            v-if="linkDraft || node.data?.hyperlink"
            class="link-btn"
            @click="openLink"
          >
            <ExternalLink :size="14" />
          </button>
        </div>
      </div>
      
      <!-- 备注 (支持 Markdown) -->
      <div class="property-group" :inert="pinned">
        <div class="label-row">
          <label>备注</label>
          <div class="note-tabs">
            <button 
              class="tab-btn" 
              :class="{ active: !showNotePreview }"
              @click="showNotePreview = false"
            >编辑</button>
            <button 
              class="tab-btn" 
              :class="{ active: showNotePreview }"
              @click="openNotePreview"
            >预览</button>
          </div>
        </div>
        <textarea 
          v-if="!showNotePreview"
          :value="noteDraft"
          @focus="onFieldFocus('note')"
          @input="onFieldInput('note', $event)"
          @compositionstart="onFieldCompositionStart"
          @compositionend="onFieldCompositionEnd('note', $event)"
          @blur="onFieldBlur('note')"
          @keydown="onFieldKeydown('note', $event)"
          placeholder="支持 Markdown 格式..."
        ></textarea>
        <div 
          v-else 
          class="note-preview markdown-body"
          v-html="notePreviewHtml"
        ></div>
      </div>
      
      <!-- 概要 -->
      <div class="property-group" v-if="node.children && node.children.length > 0">
        <label>概要</label>
        <div v-if="node.summary" class="summary-edit">
          <input 
            type="text"
            :value="summaryDraft"
            @focus="onFieldFocus('summary')"
            @input="onFieldInput('summary', $event)"
            @compositionstart="onFieldCompositionStart"
            @compositionend="onFieldCompositionEnd('summary', $event)"
            @blur="onFieldBlur('summary')"
            @keydown="onFieldKeydown('summary', $event)"
            placeholder="概要文本..."
          />
          <button class="remove-summary-btn" @click="removeSummary" title="删除概要">
            <X :size="14" />
          </button>
        </div>
        <button v-else class="add-summary-btn" @click="addSummary">
          + 添加概要
        </button>
      </div>

      <!-- Pointer Ref (Polymorphic Projection) -->
      <div v-if="!node.data?.shared" class="property-group">
        <label>Pointer Ref (Transition State)</label>
        <div v-if="pointerRefSpec" class="ptr-prop-card">
          <div class="ptr-prop-row">
            <span class="ptr-prop-id" :title="pointerRefSpec.pointerId">{{ pointerRefSpec.pointerId }}</span>
            <button class="ptr-prop-btn" type="button" @click="openPointerBindDialog">Edit</button>
            <button class="ptr-prop-btn ptr-prop-danger" type="button" @click="unbindPointerRef">Unbind</button>
          </div>
          <div class="ptr-prop-row">
            <span class="style-label">Projection</span>
            <select
              class="ptr-prop-select"
              :value="pointerRefSpec.projection"
              @change="handlePointerProjectionChange"
            >
              <option v-for="proj in pointerProjectionChoices" :key="proj" :value="proj">{{ proj }}</option>
            </select>
            <button class="ptr-prop-btn" type="button" @click="refreshPointerProjection">Refresh</button>
          </div>
        </div>
        <button v-else class="add-summary-btn" type="button" @click="openPointerBindDialog">
          + Bind Pointer Ref
        </button>
      </div>

      <!-- 绑定集群（无向关系：任意成员编辑都会同步到全簇） -->
      <div class="property-group" v-if="clusterNodes > 0">
        <label>绑定集群（{{ clusterNodes }} 个节点）</label>
        <div class="cluster-info">
          <span class="cluster-dot" :style="{ background: clusterColorValue }"></span>
          <span class="cluster-note">簇内节点双向同步；子节点各自独立</span>
        </div>
      </div>

      <!-- vault 引用 -->
      <div class="property-group" v-if="isVaultRef">
        <label>绑定自</label>
        <div class="vault-ref-info">
          <span>{{ node.data!.ref!.docName || '未知导图' }}</span>
          <button class="vault-ref-jump" @click="jumpToSource" title="跳到源节点">
            <ExternalLink :size="12" />
            跳转
          </button>
        </div>
        <p class="vault-ref-hint">负载与源节点双向同步；子节点各自本地。</p>
      </div>

      <!-- Unidit Sidecar 绑定策略与实时状态 -->
      <div class="property-group" v-if="showUniditBindingSection">
        <label>Unidit Sidecar 绑定</label>
        <div v-if="primaryUniditBinding" class="ptr-prop-card">
          <div class="ptr-prop-row">
            <span class="ptr-prop-id" :title="primaryUniditBinding.id">{{ primaryUniditBinding.id }}</span>
            <span class="unidit-status-badge" :class="`status-${primaryUniditBinding.status}`">
              {{ primaryUniditBinding.status }}
            </span>
          </div>
          <div class="ptr-prop-row">
            <span class="style-label">策略</span>
            <select
              class="ptr-prop-select"
              :value="primaryUniditBinding.policy"
              :disabled="uniditActionBusy"
              @change="handleBindingPolicyChange(primaryUniditBinding.id, $event)"
            >
              <option v-for="pol in uniditBindingPolicies" :key="pol" :value="pol">{{ pol }}</option>
            </select>
          </div>
          <div class="ptr-prop-row">
            <button
              class="ptr-prop-btn unidit-action-btn"
              type="button"
              :disabled="uniditActionBusy || primaryUniditBinding.status === 'detached' || primaryUniditBinding.policy === 'pinned'"
              @click="handleSyncBinding(primaryUniditBinding.id)"
            >
              <RefreshCw :size="12" />
              Sync Now
            </button>
            <button
              class="ptr-prop-btn ptr-prop-danger unidit-action-btn"
              type="button"
              :disabled="uniditActionBusy || primaryUniditBinding.status === 'detached'"
              @click="handleDetachBinding(primaryUniditBinding.id)"
            >
              <Unlink :size="12" />
              Detach Binding
            </button>
          </div>
        </div>

        <template v-if="linkedUniditBindings.length > 0">
          <div
            v-for="binding in linkedUniditBindings"
            :key="binding.id"
            class="ptr-prop-card unidit-linked-card"
          >
            <div class="ptr-prop-row">
              <span class="ptr-prop-id" :title="binding.id">{{ binding.dstRelPath || binding.id }}</span>
              <span class="unidit-status-badge" :class="`status-${binding.status}`">
                {{ binding.status }}
              </span>
            </div>
            <div class="ptr-prop-row">
              <span class="style-label">策略</span>
              <select
                class="ptr-prop-select"
                :value="binding.policy"
                :disabled="uniditActionBusy"
                @change="handleBindingPolicyChange(binding.id, $event)"
              >
                <option v-for="pol in uniditBindingPolicies" :key="pol" :value="pol">{{ pol }}</option>
              </select>
            </div>
            <div class="ptr-prop-row">
              <button
                class="ptr-prop-btn unidit-action-btn"
                type="button"
                :disabled="uniditActionBusy || binding.status === 'detached' || binding.policy === 'pinned'"
                @click="handleSyncBinding(binding.id)"
              >
                <RefreshCw :size="12" />
                Sync Now
              </button>
              <button
                class="ptr-prop-btn ptr-prop-danger unidit-action-btn"
                type="button"
                :disabled="uniditActionBusy || binding.status === 'detached'"
                @click="handleDetachBinding(binding.id)"
              >
                <Unlink :size="12" />
                Detach Binding
              </button>
            </div>
          </div>
        </template>

        <div v-else-if="!primaryUniditBinding" class="unidit-offline-hint">
          <span v-if="uniditBindingsState.loading">正在读取 Unidit 绑定状态...</span>
          <span v-else-if="uniditBindingsState.error">Unidit Sidecar 离线（使用本地集群同步）</span>
          <span v-else>暂无匹配的 Unidit Sidecar 绑定记录</span>
        </div>
        <div v-if="uniditActionError" class="unidit-action-error">{{ uniditActionError }}</div>
      </div>

      <!-- 反向绑定（谁绑定了这个节点） -->
      <div class="property-group" v-if="backlinks.length > 0">
        <label>反向绑定 ({{ backlinks.length }})</label>
        <div
          v-for="link in backlinks"
          :key="link.docId + ':' + link.nodeId"
          class="backlink-item"
          @click="jumpToBacklink(link)"
          :title="`${link.docName} · ${link.nodeText}`"
        >
          <span class="backlink-doc">{{ link.docName }}</span>
          <span class="backlink-text">{{ link.nodeText }}</span>
        </div>
      </div>
    </div>
    
    <!-- 未选中状态 -->
    <div v-else class="empty-state">
      <Type :size="24" />
      <span>选择节点以编辑属性</span>
    </div>

    <PointerBindDialog
      v-if="showPointerBindDialog && node"
      :initial-pointer-id="pointerRefSpec?.pointerId"
      :initial-projection="pointerRefSpec?.projection"
      @close="showPointerBindDialog = false"
      @confirm="handlePointerBindConfirm"
    />
  </aside>
</template>

<script setup lang="ts">
import { ref, computed, watch, onUnmounted } from 'vue'
import { X, ExternalLink, Type, RotateCcw, RefreshCw, Unlink } from 'lucide-vue-next'
import { renderMarkdown } from '@/utils/markdown'
import {
  NODE_IMAGE_WIDTH_MAX,
  NODE_IMAGE_WIDTH_MIN,
  normalizeNodeImageAspectRatio,
  normalizeNodeImageWidth,
} from '@/utils/nodeContentMetrics'
import type { MindMapNode, NodeStyle, PolymorphicProjection } from '@/types'
import { POLYMORPHIC_PROJECTIONS } from '@/types'
import { useMapStore } from '@/stores/mapStore'
import { isInternalReference, openInternalReference, makeInternalReference } from '@/services/references'
import {
  backlinksOf,
  detachRefBinding,
  getNodeBindingInfo,
  refOf,
  refreshUniditBindingsForDoc,
  setRefBindingPolicy,
  syncRefBinding,
  uniditBindingsState,
  type Backlink,
  type UniditBindingPolicy,
} from '@/services/vault'
import { isUniditRpcAvailable, UNIDIT_BINDING_POLICIES } from '@/services/uniditBindings'
import { clusterColor, clusterSize } from '@/services/clusters'
import { beginSession, endSession, isImeComposing } from '@/services/editSession'
import {
  ensureNodeProjection,
  getNodeProjectionState,
  switchNodeProjection,
} from '@/services/polymorphicViews'
import PointerBindDialog from './PointerBindDialog.vue'

const props = defineProps<{
  node: MindMapNode | null
}>()

defineEmits<{
  close: []
}>()

const mapStore = useMapStore()

// 备注预览状态
const showNotePreview = ref(false)
const imageLoadError = ref(false)

// ---------- 本地草稿缓冲 + property-form 会话 + 350ms 防抖 / blur / compositionend 提交 ----------

type PropertyField = 'text' | 'image' | 'link' | 'note' | 'summary'
const DRAFT_DEBOUNCE_MS = 350

const textDraft = ref('')
const pinned = computed(() => props.node?.data?.shared?.mode === 'pinned')
const imageDraft = ref('')
const linkDraft = ref('')
const noteDraft = ref('')
const summaryDraft = ref('')

const activeField = ref<PropertyField | null>(null)
const draftNodeId = ref<string | null>(null)
const isComposing = ref(false)
let propertySessionToken: number | null = null
let draftFlushTimer: ReturnType<typeof setTimeout> | null = null

function clearFlushTimer() {
  if (draftFlushTimer !== null) {
    clearTimeout(draftFlushTimer)
    draftFlushTimer = null
  }
}

function releasePropertySession() {
  if (propertySessionToken !== null) {
    const token = propertySessionToken
    propertySessionToken = null
    endSession('property-form', token)
  }
}

function syncDraftsFromNode(node: MindMapNode | null) {
  textDraft.value = node?.text ?? ''
  imageDraft.value = node?.data?.image ?? ''
  linkDraft.value = node?.data?.hyperlink ?? ''
  noteDraft.value = node?.data?.note ?? ''
  summaryDraft.value = node?.summary?.text ?? ''
}

function commitFieldDraft(field: PropertyField, targetNodeId: string | null = draftNodeId.value ?? props.node?.id ?? null) {
  if (!targetNodeId) return
  const target = mapStore.findNode(targetNodeId)
  if (!target) return

  switch (field) {
    case 'text':
      if (textDraft.value !== target.text) {
        mapStore.updateNodeText(target.id, textDraft.value)
      }
      break
    case 'image': {
      const nextImage = imageDraft.value || undefined
      if (nextImage !== target.data?.image) {
        mapStore.updateNodeData(target.id, {
          image: nextImage,
          imageAspectRatio: undefined,
        })
      }
      break
    }
    case 'link': {
      const nextLink = linkDraft.value || undefined
      if (nextLink !== target.data?.hyperlink) {
        mapStore.updateNodeData(target.id, { hyperlink: nextLink })
      }
      break
    }
    case 'note': {
      const nextNote = noteDraft.value || undefined
      if (nextNote !== target.data?.note) {
        mapStore.updateNodeData(target.id, { note: nextNote })
      }
      break
    }
    case 'summary':
      if (target.summary) {
        const nextSummary = summaryDraft.value || '概要'
        if (nextSummary !== target.summary.text) {
          mapStore.setSummary(target.id, nextSummary, 0, target.children.length - 1)
        }
      }
      break
  }
}

function flushField(field: PropertyField, endActiveSession: boolean) {
  clearFlushTimer()
  commitFieldDraft(field)
  if (endActiveSession) {
    if (activeField.value === field) activeField.value = null
    releasePropertySession()
  }
}

function cancelField(field: PropertyField) {
  clearFlushTimer()
  isComposing.value = false
  const target = props.node
  if (field === 'text') textDraft.value = target?.text ?? ''
  else if (field === 'image') imageDraft.value = target?.data?.image ?? ''
  else if (field === 'link') linkDraft.value = target?.data?.hyperlink ?? ''
  else if (field === 'note') noteDraft.value = target?.data?.note ?? ''
  else if (field === 'summary') summaryDraft.value = target?.summary?.text ?? ''
  if (activeField.value === field) activeField.value = null
  releasePropertySession()
}

function scheduleFieldFlush(field: PropertyField) {
  clearFlushTimer()
  draftFlushTimer = setTimeout(() => {
    draftFlushTimer = null
    if (!isComposing.value) {
      commitFieldDraft(field)
    }
  }, DRAFT_DEBOUNCE_MS)
}

function onFieldFocus(field: PropertyField) {
  const nodeId = props.node?.id ?? ''
  draftNodeId.value = nodeId || null
  activeField.value = field
  propertySessionToken = beginSession(
    { kind: 'property-form', targetId: `${nodeId}:${field}`, source: 'NodeProperties' },
    {
      commit: () => flushField(field, true),
      cancel: () => cancelField(field),
    },
  )
}

function onFieldInput(field: PropertyField, event: Event) {
  const value = (event.target as HTMLInputElement | HTMLTextAreaElement).value
  if (field === 'text') textDraft.value = value
  else if (field === 'image') imageDraft.value = value
  else if (field === 'link') linkDraft.value = value
  else if (field === 'note') noteDraft.value = value
  else if (field === 'summary') summaryDraft.value = value

  if (!isComposing.value) {
    scheduleFieldFlush(field)
  }
}

function onFieldCompositionStart() {
  isComposing.value = true
  clearFlushTimer()
}

function onFieldCompositionEnd(field: PropertyField, event: Event) {
  isComposing.value = false
  const value = (event.target as HTMLInputElement | HTMLTextAreaElement | null)?.value
  if (typeof value === 'string') {
    if (field === 'text') textDraft.value = value
    else if (field === 'image') imageDraft.value = value
    else if (field === 'link') linkDraft.value = value
    else if (field === 'note') noteDraft.value = value
    else if (field === 'summary') summaryDraft.value = value
  }
  flushField(field, false)
}

function onFieldBlur(field: PropertyField) {
  isComposing.value = false
  if (activeField.value !== field) return
  flushField(field, true)
}

function onFieldKeydown(field: PropertyField, event: KeyboardEvent) {
  if (isImeComposing(event)) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    cancelField(field)
    ;(event.target as HTMLElement | null)?.blur()
    return
  }
  if (event.key === 'Enter' && field !== 'note') {
    event.preventDefault()
    event.stopPropagation()
    flushField(field, true)
    ;(event.target as HTMLElement | null)?.blur()
  }
}

function openNotePreview() {
  if (activeField.value === 'note') {
    flushField('note', true)
  } else {
    commitFieldDraft('note')
  }
  showNotePreview.value = true
}

// 切换节点前自动落库旧节点草稿，再拉取新节点初始值
watch(
  () => props.node?.id ?? null,
  (nextId, prevId) => {
    if (prevId && prevId !== nextId) {
      clearFlushTimer()
      if (activeField.value) {
        commitFieldDraft(activeField.value, prevId)
        activeField.value = null
        releasePropertySession()
      }
    }
    draftNodeId.value = nextId
    syncDraftsFromNode(props.node)
  },
  { immediate: true },
)

// 外部（画布/撤销/重做）变更时仅同步非活跃字段，避免打断当前输入
watch(() => props.node?.text, (val) => {
  if (activeField.value !== 'text') textDraft.value = val ?? ''
})
watch(() => props.node?.data?.image, (val) => {
  if (activeField.value !== 'image') imageDraft.value = val ?? ''
})
watch(() => props.node?.data?.hyperlink, (val) => {
  if (activeField.value !== 'link') linkDraft.value = val ?? ''
})
watch(() => props.node?.data?.note, (val) => {
  if (activeField.value !== 'note') noteDraft.value = val ?? ''
})
watch(() => props.node?.summary?.text, (val) => {
  if (activeField.value !== 'summary') summaryDraft.value = val ?? ''
})

onUnmounted(() => {
  clearFlushTimer()
  if (activeField.value) {
    flushField(activeField.value, true)
  } else {
    releasePropertySession()
  }
})

// ---------- Pointer Ref (Polymorphic Transition State) ----------

const showPointerBindDialog = ref(false)
const pointerRefSpec = computed(() => props.node?.data?.pointerRef ?? null)
const pointerProjectionChoices = computed<readonly PolymorphicProjection[]>(() => {
  const state = props.node ? getNodeProjectionState(props.node) : undefined
  const avail = state?.result?.availableProjections
  if (avail && avail.length > 0) return avail
  return POLYMORPHIC_PROJECTIONS
})

function openPointerBindDialog() {
  if (!props.node) return
  showPointerBindDialog.value = true
}

function handlePointerBindConfirm(payload: { pointerId: string; projection: PolymorphicProjection }) {
  showPointerBindDialog.value = false
  if (!props.node) return
  const existing = props.node.data?.pointerRef
  mapStore.updateNodeData(props.node.id, {
    pointerRef: {
      ...(existing ?? {}),
      pointerId: payload.pointerId,
      projection: payload.projection,
    },
  })
  const updated = mapStore.findNode(props.node.id)
  if (updated) {
    void ensureNodeProjection(updated, true)
  }
}

function handlePointerProjectionChange(event: Event) {
  if (!props.node || !pointerRefSpec.value) return
  const nextProjection = (event.target as HTMLSelectElement).value as PolymorphicProjection
  switchNodeProjection(props.node, nextProjection, (id, data) => mapStore.updateNodeData(id, data))
  const updated = mapStore.findNode(props.node.id)
  if (updated) {
    void ensureNodeProjection(updated)
  }
}

function refreshPointerProjection() {
  if (!props.node || !pointerRefSpec.value) return
  void ensureNodeProjection(props.node, true)
}

function unbindPointerRef() {
  if (!props.node || !pointerRefSpec.value) return
  mapStore.updateNodeData(props.node.id, { pointerRef: undefined })
}

// ---------- vault 绑定 / 反向绑定 ----------

const isVaultRef = computed(() => (props.node ? refOf(props.node) !== null : false))
const clusterNodes = computed(() =>
  props.node ? clusterSize(mapStore.document.id, props.node.id) : 0,
)
const clusterColorValue = computed(() =>
  props.node ? clusterColor(mapStore.document.id, props.node.id) : undefined,
)
const backlinks = ref<Backlink[]>([])
const uniditBindingPolicies = UNIDIT_BINDING_POLICIES
const uniditActionBusy = ref(false)
const uniditActionError = ref<string | null>(null)

const nodeBindingInfo = computed(() =>
  props.node ? getNodeBindingInfo(mapStore.document.id, props.node.id) : null,
)
const primaryUniditBinding = computed(() => nodeBindingInfo.value?.directBinding ?? null)
const linkedUniditBindings = computed(() => {
  const info = nodeBindingInfo.value
  if (!info) return []
  if (info.directBinding) {
    return info.bindings.filter(b => b.id !== info.directBinding!.id)
  }
  return info.bindings
})
const showUniditBindingSection = computed(
  () =>
    isVaultRef.value ||
    clusterNodes.value > 0 ||
    primaryUniditBinding.value !== null ||
    linkedUniditBindings.value.length > 0,
)

async function handleBindingPolicyChange(bindingId: string, event: Event) {
  const nextPolicy = (event.target as HTMLSelectElement).value as UniditBindingPolicy
  uniditActionBusy.value = true
  uniditActionError.value = null
  try {
    await setRefBindingPolicy(bindingId, nextPolicy)
    await refreshUniditBindingsForDoc(mapStore.document.id)
  } catch (err) {
    uniditActionError.value = err instanceof Error ? err.message : String(err)
  } finally {
    uniditActionBusy.value = false
  }
}

async function handleSyncBinding(bindingId: string) {
  uniditActionBusy.value = true
  uniditActionError.value = null
  try {
    await syncRefBinding(bindingId)
    await refreshUniditBindingsForDoc(mapStore.document.id)
  } catch (err) {
    uniditActionError.value = err instanceof Error ? err.message : String(err)
  } finally {
    uniditActionBusy.value = false
  }
}

async function handleDetachBinding(bindingId: string) {
  uniditActionBusy.value = true
  uniditActionError.value = null
  try {
    await detachRefBinding(bindingId)
    await refreshUniditBindingsForDoc(mapStore.document.id)
  } catch (err) {
    uniditActionError.value = err instanceof Error ? err.message : String(err)
  } finally {
    uniditActionBusy.value = false
  }
}

watch(
  () => [props.node?.id, mapStore.document.id, mapStore.document.updatedAt],
  async () => {
    uniditActionError.value = null
    if (!props.node) {
      backlinks.value = []
      return
    }
    backlinks.value = await backlinksOf(mapStore.document.id, props.node.id)
    if (isUniditRpcAvailable()) {
      await refreshUniditBindingsForDoc(mapStore.document.id).catch(() => undefined)
    }
  },
  { immediate: true },
)

async function jumpToSource() {
  const ref = props.node ? refOf(props.node) : null
  if (!ref) return
  await openInternalReference(makeInternalReference(ref.docId, ref.nodeId), mapStore)
}

async function jumpToBacklink(link: Backlink) {
  await openInternalReference(makeInternalReference(link.docId, link.nodeId), mapStore)
}

watch(
  () => props.node?.data?.image,
  () => {
    imageLoadError.value = false
  }
)

// Markdown 预览 HTML
const notePreviewHtml = computed(() => {
  const noteText = noteDraft.value || props.node?.data?.note
  if (!noteText) return '<p style="color: var(--color-text-secondary)">暂无备注</p>'
  return renderMarkdown(noteText)
})

// 图标列表
const nodeImageWidth = computed(() => normalizeNodeImageWidth(props.node?.data?.imageWidth))
const imagePreviewStyle = computed(() => ({
  width: `${nodeImageWidth.value}px`,
  maxWidth: '100%',
  objectFit: 'contain' as const,
}))
const imageWidthMin = NODE_IMAGE_WIDTH_MIN
const imageWidthMax = NODE_IMAGE_WIDTH_MAX

const iconList = [
  // 进度/状态
  { value: 'priority-1', emoji: '🔴', label: '最高优先级' },
  { value: 'priority-2', emoji: '🟠', label: '高优先级' },
  { value: 'priority-3', emoji: '🟡', label: '中优先级' },
  { value: 'check', emoji: '✅', label: '已完成' },
  { value: 'cross', emoji: '❌', label: '失败/拒绝' },
  { value: 'warning', emoji: '⚠️', label: '警告/注意' },
  
  // 标记
  { value: 'star', emoji: '⭐', label: '重点' },
  { value: 'flag', emoji: '🚩', label: '里程碑' },
  { value: 'fire', emoji: '🔥', label: '紧急' },
  { value: 'idea', emoji: '💡', label: '想法' },
  { value: 'question', emoji: '❓', label: '疑问' },
  { value: 'heart', emoji: '❤️', label: '喜爱' },

  // 办公/其它
  { value: 'calendar', emoji: '📅', label: '日程' },
  { value: 'time', emoji: '⏰', label: '截止时间' },
  { value: 'person', emoji: '👤', label: '负责人' },
  { value: 'group', emoji: '👥', label: '团队' },
  { value: 'link', emoji: '🔗', label: '链接' },
  { value: 'attach', emoji: '📎', label: '附件' },
  { value: 'chart', emoji: '📊', label: '数据' },
  { value: 'money', emoji: '💰', label: '预算/成本' },
  { value: 'search', emoji: '🔍', label: '调研' },
  { value: 'lock', emoji: '🔒', label: '锁定/隐私' },
  { value: 'tool', emoji: '🛠️', label: '工具/开发' },
  { value: 'bug', emoji: '🐛', label: 'Bug/问题' },
]

function handleStyleChange(key: keyof NodeStyle, event: Event) {
  const target = event.target as HTMLInputElement | HTMLSelectElement
  if (props.node) {
    let value: string | number = target.value
    if (key === 'fontSize') {
      value = parseInt(target.value)
    }
    mapStore.updateNodeStyle(props.node.id, { [key]: value })
  }
}

function resetStyle() {
  if (props.node) {
    mapStore.updateNodeStyle(props.node.id, {
      background: undefined,
      color: undefined,
      fontSize: undefined,
      fontWeight: undefined,
      shape: undefined,
      borderColor: undefined,
    })
  }
}

function clearImage() {
  imageDraft.value = ''
  if (props.node) {
    mapStore.updateNodeData(props.node.id, {
      image: undefined,
      imageWidth: undefined,
      imageAspectRatio: undefined,
    })
  }
}

function handleImageError() {
  imageLoadError.value = true
}

function handleImageLoad(event: Event) {
  imageLoadError.value = false
  if (!props.node) return

  const target = event.target as HTMLImageElement | null
  if (!target || target.naturalWidth <= 0 || target.naturalHeight <= 0) return

  const ratio = Number(
    normalizeNodeImageAspectRatio(target.naturalHeight / target.naturalWidth).toFixed(3)
  )

  if (props.node.data?.imageAspectRatio !== ratio) {
    mapStore.updateNodeData(props.node.id, { imageAspectRatio: ratio })
  }
}

function handleImageWidthChange(event: Event) {
  const target = event.target as HTMLInputElement
  const width = normalizeNodeImageWidth(parseInt(target.value, 10))
  if (props.node) {
    mapStore.updateNodeData(props.node.id, { imageWidth: width })
  }
}

function setIcon(icon: string | undefined) {
  if (props.node) {
    mapStore.updateNodeData(props.node.id, { icon })
  }
}

function setPriority(priority: number | undefined) {
  if (props.node) {
    mapStore.updateNodeData(props.node.id, { priority })
  }
}

function handleProgressChange(event: Event) {
  const target = event.target as HTMLInputElement
  if (props.node) {
    mapStore.updateNodeData(props.node.id, { progress: parseInt(target.value) })
  }
}

async function openLink() {
  if (activeField.value === 'link') flushField('link', true)
  const href = linkDraft.value || props.node?.data?.hyperlink
  if (!href) return

  if (isInternalReference(href)) {
    const result = await openInternalReference(href, mapStore)
    if (result !== 'ok') {
      window.alert(
        result === 'missing-document'
          ? '目标导图尚未导入到当前浏览器。请先导入被绑定的 .um 或 .olook 文件。'
          : '绑定无效或目标节点不存在。',
      )
    }
    return
  }

  window.open(href, '_blank')
}

function addSummary() {
  if (props.node && props.node.children.length > 0) {
    summaryDraft.value = '概要'
    mapStore.setSummary(props.node.id, '概要', 0, props.node.children.length - 1)
  }
}

function removeSummary() {
  summaryDraft.value = ''
  if (props.node) {
    mapStore.removeSummary(props.node.id)
  }
}
</script>

<style scoped>
.side-panel {
  width: 300px;
  background: var(--color-bg);
  border-left: 1px solid var(--color-border);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--color-border);
  font-weight: 500;
  font-size: 14px;
  flex-shrink: 0;
}

.close-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: none;
  background: transparent;
  border-radius: 4px;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.close-btn:hover {
  background: var(--color-bg-secondary);
}

.panel-content {
  flex: 1;
  padding: 16px;
  overflow-y: auto;
}

.property-group {
  margin-bottom: 20px;
}

.property-group label {
  display: block;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  color: var(--color-text-secondary);
  margin-bottom: 8px;
}

.property-group input[type="text"],
.property-group input[type="url"],
.property-group textarea,
.property-group select {
  width: 100%;
  padding: 8px 12px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  font-size: 13px;
  background: var(--color-bg);
  color: var(--color-text);
  outline: none;
  transition: border-color 0.15s ease;
  font-family: inherit;
}

.property-group input:focus,
.property-group textarea:focus,
.property-group select:focus {
  border-color: var(--color-primary);
}

.property-group textarea {
  min-height: 80px;
  resize: vertical;
}

/* 样式编辑器 */
.style-row {
  display: flex;
  gap: 8px;
}

.style-row.mt-8 {
  margin-top: 8px;
}

.style-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.style-item.flex-1 {
  flex: 1;
}

.style-label {
  font-size: 11px;
  color: var(--color-text-secondary);
}

.style-item input[type="color"] {
  width: 40px;
  height: 28px;
  padding: 2px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  cursor: pointer;
  background: var(--color-bg);
}

.style-item select {
  padding: 6px 8px;
  font-size: 12px;
}

.reset-style-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  padding: 6px 10px;
  border: 1px solid var(--color-border);
  background: transparent;
  border-radius: 4px;
  font-size: 11px;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.reset-style-btn:hover {
  background: var(--color-bg-secondary);
}

/* 图片 */
.image-input {
  display: flex;
  gap: 8px;
}

.image-input input {
  flex: 1;
}

.clear-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  border-radius: 6px;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.clear-btn:hover {
  border-color: #ef4444;
  color: #ef4444;
}

.image-preview {
  margin-top: 8px;
  border-radius: 6px;
  overflow: hidden;
  border: 1px solid var(--color-border);
}

.image-preview img {
  display: block;
  max-height: 180px;
  margin: 0 auto;
  object-fit: contain;
}

.image-error {
  padding: 12px;
  text-align: center;
  font-size: 12px;
  color: var(--color-text-secondary);
}

.image-size-control {
  margin-top: 8px;
}

.size-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
}

.size-value {
  font-size: 12px;
  color: var(--color-text-secondary);
}

.image-size-control input[type="range"] {
  width: 100%;
  height: 4px;
  appearance: none;
  background: var(--color-border);
  border-radius: 2px;
  outline: none;
}

.image-size-control input[type="range"]::-webkit-slider-thumb {
  appearance: none;
  width: 14px;
  height: 14px;
  background: var(--color-primary);
  border-radius: 50%;
  cursor: pointer;
}

/* 图标选择器 */
.icon-grid {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 4px;
}

.icon-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  border-radius: 6px;
  font-size: 18px;
  cursor: pointer;
  transition: all 0.15s ease;
}

.icon-btn:hover {
  border-color: var(--color-primary);
  background: rgba(59, 130, 246, 0.05);
}

.icon-btn.active {
  border-color: var(--color-primary);
  background: rgba(59, 130, 246, 0.1);
}

.icon-btn.clear {
  font-size: 12px;
  color: var(--color-text-secondary);
}

/* 优先级选择器 */
.priority-selector {
  display: flex;
  gap: 4px;
}

.priority-btn {
  width: 24px;
  height: 24px;
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  border-radius: 4px;
  font-size: 11px;
  color: var(--color-text-secondary);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all 0.15s ease;
}

.priority-btn:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.priority-btn.active {
  background: var(--color-primary);
  border-color: var(--color-primary);
  color: white;
}

.priority-btn.clear {
  margin-left: 4px;
}

/* 进度选择器 */
.progress-selector {
  display: flex;
  align-items: center;
  gap: 12px;
}

.progress-selector input[type="range"] {
  flex: 1;
  height: 4px;
  appearance: none;
  background: var(--color-border);
  border-radius: 2px;
  outline: none;
}

.progress-selector input[type="range"]::-webkit-slider-thumb {
  appearance: none;
  width: 14px;
  height: 14px;
  background: var(--color-primary);
  border-radius: 50%;
  cursor: pointer;
}

.progress-value {
  font-size: 12px;
  color: var(--color-text-secondary);
  min-width: 36px;
}

/* 链接输入 */
.link-input {
  display: flex;
  gap: 8px;
}

.link-input input {
  flex: 1;
}

.link-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  border-radius: 6px;
  color: var(--color-text-secondary);
  cursor: pointer;
}

.link-btn:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

/* 空状态 */
.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 40px 20px;
  color: var(--color-text-secondary);
  text-align: center;
  font-size: 13px;
}

/* 概要编辑 */
.summary-edit {
  display: flex;
  gap: 8px;
  align-items: center;
}

.summary-edit input {
  flex: 1;
}

.remove-summary-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 1px solid #ef4444;
  background: #fef2f2;
  border-radius: 6px;
  color: #ef4444;
  cursor: pointer;
  transition: all 0.15s;
}

.remove-summary-btn:hover {
  background: #ef4444;
  color: white;
}

.add-summary-btn {
  width: 100%;
  padding: 10px;
  border: 1px dashed var(--color-border);
  background: transparent;
  border-radius: 6px;
  color: var(--color-text-secondary);
  cursor: pointer;
  font-size: 13px;
  transition: all 0.15s;
}

.add-summary-btn:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
  background: rgba(59, 130, 246, 0.05);
}

/* 备注标签切换 */
.label-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.note-tabs {
  display: flex;
  gap: 4px;
}

.tab-btn {
  padding: 4px 10px;
  border: 1px solid var(--color-border);
  background: transparent;
  border-radius: 4px;
  font-size: 11px;
  color: var(--color-text-secondary);
  cursor: pointer;
  transition: all 0.15s;
}

.tab-btn:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.tab-btn.active {
  background: var(--color-primary);
  color: white;
  border-color: var(--color-primary);
}

/* Markdown 预览 */
.note-preview {
  min-height: 100px;
  max-height: 200px;
  overflow-y: auto;
  padding: 12px;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: var(--color-bg-secondary);
  font-size: 13px;
  line-height: 1.6;
}

.note-preview :deep(h1),
.note-preview :deep(h2),
.note-preview :deep(h3) {
  margin-top: 0.5em;
  margin-bottom: 0.3em;
  font-weight: 600;
}

.note-preview :deep(p) {
  margin: 0.5em 0;
}

.note-preview :deep(ul),
.note-preview :deep(ol) {
  padding-left: 1.5em;
  margin: 0.5em 0;
}

.note-preview :deep(code) {
  background: rgba(0,0,0,0.05);
  padding: 2px 6px;
  border-radius: 4px;
  font-family: monospace;
  font-size: 12px;
}

.note-preview :deep(pre) {
  background: rgba(0,0,0,0.05);
  padding: 12px;
  border-radius: 6px;
  overflow-x: auto;
}

.note-preview :deep(blockquote) {
  border-left: 3px solid var(--color-primary);
  padding-left: 12px;
  margin: 0.5em 0;
  color: var(--color-text-secondary);
}

/* ---------- vault 绑定 / 反向绑定 ---------- */

.vault-ref-info {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  background: var(--color-bg-secondary);
  border-radius: 4px;
  font-size: 12px;
}

.vault-ref-jump {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  color: var(--color-primary);
  border-radius: 4px;
  font-size: 11px;
  padding: 2px 6px;
  cursor: pointer;
}

.vault-ref-hint {
  margin: 6px 0 0;
  font-size: 11px;
  color: var(--color-text-secondary);
}

.backlink-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  margin-bottom: 4px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  font-size: 12px;
  cursor: pointer;
  overflow: hidden;
}

.backlink-item:hover {
  border-color: var(--color-primary);
}

.backlink-doc {
  flex: none;
  color: var(--color-primary);
  font-weight: 600;
  max-width: 90px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.backlink-text {
  flex: 1;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cluster-info {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  background: var(--color-bg-secondary);
  border-radius: 4px;
  font-size: 12px;
}

.cluster-dot {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  border: 2px solid currentColor;
}

.cluster-note {
  color: var(--color-text-secondary);
}

.ptr-prop-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px;
  background: var(--color-bg-secondary);
  border: 1px solid var(--color-border);
  border-radius: 6px;
}

.ptr-prop-row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ptr-prop-id {
  flex: 1;
  min-width: 0;
  font-family: 'SF Mono', 'Menlo', 'Consolas', monospace;
  font-size: 11px;
  color: var(--color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ptr-prop-select {
  flex: 1;
  min-width: 0;
  padding: 4px 6px;
  border: 1px solid var(--color-border);
  border-radius: 4px;
  background: var(--color-bg);
  color: var(--color-text);
  font-size: 12px;
}

.ptr-prop-btn {
  flex: none;
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  color: var(--color-text);
  border-radius: 4px;
  padding: 3px 8px;
  font-size: 11px;
  cursor: pointer;
}

.ptr-prop-btn:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.ptr-prop-danger:hover {
  border-color: #ef4444;
  color: #ef4444;
}

.unidit-status-badge {
  flex: none;
  padding: 2px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.02em;
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  color: var(--color-text-secondary);
}

.unidit-status-badge.status-clean {
  border-color: #10b981;
  color: #059669;
}

.unidit-status-badge.status-stale {
  border-color: #f59e0b;
  color: #d97706;
}

.unidit-status-badge.status-conflict {
  border-color: #ef4444;
  color: #dc2626;
}

.unidit-status-badge.status-pinned {
  border-color: #6366f1;
  color: #4f46e5;
}

.unidit-status-badge.status-detached {
  border-color: var(--color-border);
  color: var(--color-text-secondary);
  opacity: 0.75;
}

.unidit-action-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.unidit-action-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.unidit-linked-card {
  margin-top: 6px;
}

.unidit-offline-hint {
  font-size: 11px;
  color: var(--color-text-secondary);
  padding: 6px 8px;
  background: var(--color-bg-secondary);
  border-radius: 4px;
}

.unidit-action-error {
  margin-top: 6px;
  font-size: 11px;
  color: #dc2626;
}
</style>

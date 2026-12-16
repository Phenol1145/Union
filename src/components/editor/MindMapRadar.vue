<template>
  <div class="mindmap-radar" :class="{ collapsed }">
    <button
      class="radar-toggle"
      :title="collapsed ? '展开雷达图' : '收起雷达图'"
      @click.stop="collapsed = !collapsed"
    >
      <MapIcon :size="13" />
    </button>

    <svg
      v-show="!collapsed"
      class="radar-svg"
      width="160"
      height="110"
      viewBox="0 0 160 110"
      aria-label="导图范围与当前窗口的相对位置示意图"
    >
      <defs>
        <clipPath id="radar-view-clip">
          <rect x="1" y="1" width="158" height="108" rx="6" />
        </clipPath>
      </defs>

      <!-- 观察范围外框（虚线） -->
      <rect class="radar-frame" x="1" y="1" width="158" height="108" rx="6" />

      <g clip-path="url(#radar-view-clip)">
        <!-- 最大渲染边界（接近边缘时可见，窗口不允许超出） -->
        <rect
          v-if="renderLimitPx"
          class="radar-limit"
          :x="renderLimitPx.x"
          :y="renderLimitPx.y"
          :width="renderLimitPx.w"
          :height="renderLimitPx.h"
        />

        <!-- 导图内容范围（实线主色） -->
        <rect
          v-if="contentPx"
          class="radar-content"
          :x="contentPx.x"
          :y="contentPx.y"
          :width="contentPx.w"
          :height="contentPx.h"
          rx="1.5"
        >
          <title>导图本体范围</title>
        </rect>

        <!-- 当前窗口（半透明高亮 + 清晰描边，随平移/缩放实时移动） -->
        <rect
          class="radar-viewport"
          :x="viewportPx.x"
          :y="viewportPx.y"
          :width="viewportPx.w"
          :height="viewportPx.h"
          rx="1.5"
        >
          <title>当前窗口范围</title>
        </rect>
      </g>
    </svg>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { Map as MapIcon } from 'lucide-vue-next'
import { fitWorldToPx, radarViewBounds, rectsOverlap, type WorldRect } from './mindMapRadar'

const props = defineProps<{
  /** 导图内容包围盒（世界坐标），空图时为 null */
  content: WorldRect | null
  /** 当前视口（世界坐标） */
  viewport: WorldRect
  /** 最大渲染边界（世界坐标） */
  renderBounds: WorldRect
}>()

const collapsed = ref(false)

const W = 160
const H = 110
const PAD = 8

const view = computed(() => radarViewBounds(props.content, props.viewport))
const fit = computed(() => fitWorldToPx(view.value, W, H, PAD))

function toPx(rect: WorldRect) {
  const f = fit.value
  const v = view.value
  return {
    x: (rect.x0 - v.x0) * f.k + f.tx,
    y: (rect.y0 - v.y0) * f.k + f.ty,
    w: Math.max((rect.x1 - rect.x0) * f.k, 2),
    h: Math.max((rect.y1 - rect.y0) * f.k, 2),
  }
}

const contentPx = computed(() => (props.content ? toPx(props.content) : null))
const viewportPx = computed(() => toPx(props.viewport))
const renderLimitPx = computed(() =>
  rectsOverlap(props.renderBounds, view.value) ? toPx(props.renderBounds) : null,
)
</script>

<style scoped>
.mindmap-radar {
  position: absolute;
  right: 14px;
  bottom: 14px;
  z-index: 950;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
}

.radar-toggle {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--color-border);
  border-radius: 6px;
  background: color-mix(in srgb, var(--color-bg) 72%, transparent);
  backdrop-filter: blur(6px);
  color: var(--color-text-secondary);
  cursor: pointer;
  transition: color 0.15s ease, border-color 0.15s ease;
}

.radar-toggle:hover {
  color: var(--color-primary);
  border-color: var(--color-primary);
}

.radar-svg {
  display: block;
  border-radius: 8px;
  border: 1px solid var(--color-border);
  background: color-mix(in srgb, var(--color-bg) 62%, transparent);
  backdrop-filter: blur(8px);
  box-shadow: var(--shadow-soft);
}

.radar-frame {
  fill: none;
  stroke: var(--color-text-secondary);
  stroke-width: 1;
  stroke-dasharray: 4 3;
  opacity: 0.55;
}

.radar-content {
  fill: color-mix(in srgb, var(--color-primary) 10%, transparent);
  stroke: var(--color-primary);
  stroke-width: 1.2;
}

.radar-viewport {
  fill: color-mix(in srgb, var(--color-primary) 22%, transparent);
  stroke: var(--color-primary);
  stroke-width: 1.4;
}

.radar-limit {
  fill: none;
  stroke: #f59e0b;
  stroke-width: 1;
  stroke-dasharray: 3 3;
  opacity: 0.8;
}
</style>

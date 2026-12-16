/**
 * 图视图布局协调总线。
 * 图数据集是应用级（IndexedDB），不在思维导图文档里；数据集节点数变化导致
 * 图视图节点尺寸（自适应视图盒）变化时，由 GraphViewNode 撞版本号，
 * MindMapCanvas 监听后重跑布局——不污染文档数据、不进历史栈。
 */
import { ref } from 'vue'

export const graphViewLayoutVersion = ref(0)

export function bumpGraphViewLayout(): void {
  graphViewLayoutVersion.value++
}

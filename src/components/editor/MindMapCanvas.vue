<template>
  <div class="canvas-wrapper">
    <svg 
      ref="svgRef"
      class="mindmap-canvas"
      :class="{ 'is-box-selecting': isBoxSelecting, 'is-panning': isDragging }"
      :viewBox="viewBox"
      tabindex="0"
      @mousedown="handleMouseDown"
      @wheel="handleWheel"
      @contextmenu.prevent
    >
      <defs>
        <filter id="node-shadow" x="-20%" y="-20%" width="140%" height="140%">
          <feDropShadow dx="0" dy="2" stdDeviation="3" flood-opacity="0.1"/>
        </filter>
      </defs>
      
      <g :transform="`translate(${panX}, ${panY}) scale(${scale})`">
        
        <g class="connections-layer">
          <path
            v-for="conn in connections"
            :key="conn.id"
            :d="conn.path"
            :stroke="conn.color"
            class="connection"
            :class="{
              dimmed: isConnectionDimmed(conn),
              'focus-highlight': isConnectionHighlight(conn),
              offscreen: conn.offscreen
            }"
          />
        </g>
        
        
        <g class="summaries-layer">
          <g
            v-for="summary in summaries"
            :key="summary.id"
            class="summary"
          >
            <path
              :d="summary.bracketPath"
              class="summary-bracket"
              fill="none"
              stroke="var(--color-primary)"
              stroke-width="2"
            />
            <text
              :x="summary.textX"
              :y="summary.textY"
              class="summary-text"
              dominant-baseline="middle"
              style="cursor: pointer"
              @click.stop="handleSummaryClick(summary)"
            >{{ summary.text }}</text>
          </g>
        </g>
        
        
        <!-- 绑定集群外框：按 cluster 分组（颜色仅用于区分，同色不同 cluster 也不合并） -->
        <g class="cluster-frames-layer">
          <path
            v-for="frame in clusterFramePaths"
            :key="frame.root"
            :d="frame.d"
            fill="none"
            :stroke="frame.color"
            stroke-width="2"
            opacity="0.9"
          />
        </g>

        <g class="nodes-layer">
          <g
            v-for="node in visibleNodes"
            :key="node.id"
            class="node"
            :class="{
              'selected': selectedIds.includes(node.id),
              'root': !node.node.parentId,
              'editing': editingNodeId === node.id,
              'dragging': draggingNodeId === node.id && dragMoved,
              'drop-target': dropTargetId === node.id && dropInsertMode === 'child',
              'dimmed': shouldDimOtherNodes && !activeBranchIds.includes(node.id),
              'focus-highlight': isHighlightMode && highlightBranchIds.includes(node.id),
              'node-edge-type': isEdgeTypeNode(node.node),
              'node-edge-sorry': isSorryEdgeNode(node.node),
              'node-typed-block': isTypedBlockNode(node.node)
            }"
            :transform="`translate(${node.x}, ${node.y})`"
            @click.stop="handleNodeClick(node, $event)"
            @dblclick.stop="handleNodeDblClick(node)"
            @mousedown.stop="handleNodeMouseDown(node, $event)"
            @contextmenu.prevent.stop="handleNodeContextMenu(node, $event)"
          >
            <rect
              v-if="!isTableNode(node.node)"
              :x="-node.width / 2"
              :y="-node.height / 2"
              :width="node.width"
              :height="node.height"
              :rx="getNodeRadius(node)"
              class="node-bg"
              :class="{ 'node-code-bg': isCodeNode(node.node) || isCodeViewNode(node.node), 'node-math-bg': isMathNode(node.node) }"
              :style="getNodeStyle(node)"
              :filter="isEdgeTypeNode(node.node) ? undefined : 'url(#node-shadow)'"
            />

            <text
              v-if="node.node.data?.icon && !hasQueryPanel(node.node) && !isTableNode(node.node) && !isCodeNode(node.node) && !isMathNode(node.node) && !isGraphViewNode(node.node) && !isCodeViewNode(node.node) && !isExcerptViewNode(node.node) && !isPointerRefNode(node.node)"
              :x="-node.width / 2 + 12"
              :y="0"
              class="node-icon"
              dominant-baseline="middle"
            >{{ getIconEmoji(node.node.data.icon) }}</text>


            <foreignObject
              v-if="entityRender(node.node)?.kind === 'source' && editingNodeId !== node.id"
              :x="-node.width / 2" :y="-node.height / 2" :width="node.width" :height="node.height"
            >
              <pre class="entity-source" @wheel="scrollFormula">{{ node.node.text }}</pre>
            </foreignObject>

            <foreignObject
              v-else-if="hasQueryPanel(node.node) && editingNodeId !== node.id"
              :x="-node.width / 2" :y="-node.height / 2" :width="node.width" :height="node.height"
            >
              <QueryPanel :key="JSON.stringify([mapStore.document.id,node.id])" :node="node.node"
                :can-outline="node.node.parentId===mapStore.document.root.id"
                @branch="attachProblem(node.node,$event)" @outline="expandSite(node.node,$event)"
                @change="switchQuery(node.id,$event)" @edit="openNodeEditOrPicker(node.node)" />
            </foreignObject>

            <!-- 表格节点 -->
            <foreignObject
              v-else-if="isTableNode(node.node) && editingNodeId !== node.id"
              :x="-node.width / 2"
              :y="-node.height / 2"
              :width="node.width"
              :height="node.height"
            >
              <div xmlns="http://www.w3.org/1999/xhtml" class="table-node">
                <LinkedTableView v-if="node.node.data?.tableView || entityRender(node.node)?.kind === 'table'" :node="node.node" />
                <table v-else class="tn-table">
                  <thead>
                    <tr>
                      <th
                        v-for="(h, c) in node.node.data!.table!.header"
                        :key="c"
                        title="双击编辑；＋从该列延伸"
                        @dblclick.stop="startCellEdit(node, 0, c)"
                      >
                        <span class="tn-cell-text">{{ h }}</span>
                        <button class="tn-add" title="从该列延伸子节点" @click.stop="handleCellAddChild(node, 0, c)">＋</button>
                        <span v-if="anchorCount(node.node, 0, c)" class="tn-badge">{{ anchorCount(node.node, 0, c) }}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="(row, r) in node.node.data!.table!.rows" :key="r">
                      <td
                        v-for="(_, c) in row"
                        :key="c"
                        title="双击编辑；＋从该格延伸"
                        @dblclick.stop="startCellEdit(node, r + 1, c)"
                      >
                        <span class="tn-cell-text">{{ row[c] }}</span>
                        <button class="tn-add" title="从该格延伸子节点" @click.stop="handleCellAddChild(node, r + 1, c)">＋</button>
                        <span v-if="anchorCount(node.node, r + 1, c)" class="tn-badge">{{ anchorCount(node.node, r + 1, c) }}</span>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </foreignObject>

            <!-- 代码块节点 -->
            <foreignObject
              v-else-if="isCodeNode(node.node) && editingNodeId !== node.id"
              :x="-node.width / 2"
              :y="-node.height / 2"
              :width="node.width"
              :height="node.height"
            >
              <CodeBlockView
                :node="node.node"
                class="code-node"
                :class="{ 'code-node-lang': langNodeId === node.id }"
              >
                <template v-if="langNodeId === node.id" #language>
                    <input
                      :ref="(el) => setLangInputRef(el)"
                      v-model="langQueryInput"
                      class="code-node-lang-input"
                      type="text"
                      spellcheck="false"
                      autocomplete="off"
                      placeholder="输入语言，如 rust / py"
                      @keydown="handleLangInputKeydown"
                      @blur="handleLangBlur"
                    />
                    <span class="code-node-lang-candidate">{{ currentLangCandidate?.label || '' }}</span>
                </template>
              </CodeBlockView>
            </foreignObject>

            <!-- 公式节点 -->
            <foreignObject
              v-else-if="isMathNode(node.node) && editingNodeId !== node.id"
              :x="-node.width / 2"
              :y="-node.height / 2"
              :width="node.width"
              :height="node.height"
            >
              <div
                xmlns="http://www.w3.org/1999/xhtml"
                class="math-node-view"
                @wheel="scrollFormula"
                v-html="renderDisplayMath(node.node.text, { output: nodeLatexOutput })"
              ></div>
            </foreignObject>

            <!-- 图视图节点：canvas 粒子生命模拟 -->
            <foreignObject
              v-else-if="isGraphViewNode(node.node) && editingNodeId !== node.id"
              :x="-node.width / 2"
              :y="-node.height / 2"
              :width="node.width"
              :height="node.height"
            >
              <GraphViewNode
                v-if="node.node.data?.graphView"
                :ref="(el) => setGvApiRef(node.id, el)"
                :node-id="node.id"
                :graph-id="node.node.data.graphView.graphId"
                :definition="node.node.data.graphView.definition"
                :node-ids="node.node.data.graphView.nodeIds"
                :edge-type-ids="node.node.data.graphView.edgeTypeIds"
                :width="node.node.data.graphView.width"
                :height="node.node.data.graphView.height"
                :editing="graphEditNodeId === node.id"
                @exit-edit="exitGraphEdit"
                @restore-graph-session="restoreGraphSession(node.id)"
                @update-definition="(text) => handleGraphDefinition(node.id, text)"
              />
            </foreignObject>

            <!-- 代码仓视图节点：数据集切片的只读物化投影（行号 + Shiki 高亮 + 定位/刷新） -->
            <foreignObject
              v-else-if="isCodeViewNode(node.node) && editingNodeId !== node.id"
              :x="-node.width / 2"
              :y="-node.height / 2"
              :width="node.width"
              :height="node.height"
            >
              <CodeBlockView
                :node="node.node"
                :slice="codeSlices.byId(node.node.data!.codeView!.codeId)"
                :in-vscode="vscodeVol.active"
                @locate="handleCodeLocate(node.node)"
                @refresh="handleCodeRefresh(node.node)"
              />
            </foreignObject>

            <!-- 文摘视图节点：文献摘录的只读物化投影（Zettelkasten 引用卡片） -->
            <foreignObject
              v-else-if="isExcerptViewNode(node.node) && editingNodeId !== node.id"
              :x="-node.width / 2"
              :y="-node.height / 2"
              :width="node.width"
              :height="node.height"
            >
              <ExcerptView
                v-if="node.node.data?.excerpt"
                :excerpt="node.node.data.excerpt"
              />
            </foreignObject>

            <!-- 多态指针视图节点：Transition State 实时投影（只读渲染，不回写载荷） -->
            <foreignObject
              v-else-if="isPointerRefNode(node.node) && editingNodeId !== node.id"
              :x="-node.width / 2"
              :y="-node.height / 2"
              :width="node.width"
              :height="node.height"
            >
              <PolymorphicNodeView
                v-if="node.node.data?.pointerRef"
                :spec="node.node.data.pointerRef"
                :state="getNodeProjectionState(node.node)"
                :fallback-text="node.node.text"
                @retry="handleRefreshPointer(node.node)"
              />
            </foreignObject>

            <!-- 表格选中时的行列控制条 -->
            <foreignObject
              v-if="isTableNode(node.node) && node.node.data?.shared?.mode !== 'pinned' && entityRender(node.node)?.kind !== 'table' && selectedIds.includes(node.id)"
              :x="-Math.max(node.width,410) / 2"
              :y="-node.height / 2 - 35"
              :width="Math.max(node.width,410)"
              :height="32"
            >
              <div xmlns="http://www.w3.org/1999/xhtml" class="tn-controls query-controls" @mousedown.stop @dblclick.stop>
                <QuerySwitcher v-if="!node.node.data?.shared" view="table" @change="switchQuery(node.id,$event)" />
                <template v-if="node.node.data?.tableView">
                  <span class="tn-view-tag">{{ node.node.data.tableView.cell ? '单元格' : '表视图' }}</span>
                  <button title="调整行/列选取" @click.stop="viewPicker = { mode: 'edit', nodeId: node.id }">编辑选取</button>
                  <button title="打开数据库编辑数据" @click.stop="openDatasetManager">数据集</button>
                </template>
                <template v-else>
                  <button title="加行" @click.stop="addTableRow(node)">＋行</button>
                  <button title="加列" @click.stop="addTableCol(node)">＋列</button>
                  <button title="删末行" @click.stop="removeTableRow(node)">－行</button>
                  <button title="删末列" @click.stop="removeTableCol(node)">－列</button>
                </template>
              </div>
            </foreignObject>


            <!-- 图视图选中控制条 -->
            <foreignObject
              v-if="isGraphViewNode(node.node) && selectedIds.includes(node.id) && editingNodeId !== node.id"
              :x="-Math.max(node.width,410) / 2"
              :y="-node.height / 2 - 35"
              :width="Math.max(node.width,410)"
              :height="32"
            >
              <div xmlns="http://www.w3.org/1999/xhtml" class="tn-controls query-controls" @mousedown.stop @dblclick.stop>
                <QuerySwitcher view="graph" @change="switchQuery(node.id,$event)" />
                <span class="tn-view-tag">图视图</span>
                <button @click.stop="toggleGraphEdit(node.id)">
                  {{ graphEditNodeId === node.id ? '退出编辑' : '编辑图谱' }}
                </button>
                <button @click.stop="graphPicker = { mode: 'edit', nodeId: node.id }">切换图谱</button>
                <button title="打开图谱管理器" @click.stop="openGraphManager">管理</button>
              </div>
            </foreignObject>


            <!-- 代码仓视图选中控制条 -->
            <foreignObject
              v-if="isCodeViewNode(node.node) && selectedIds.includes(node.id) && editingNodeId !== node.id"
              :x="-node.width / 2"
              :y="-node.height / 2 - 30"
              :width="node.width"
              :height="26"
            >
              <div xmlns="http://www.w3.org/1999/xhtml" class="tn-controls">
                <span class="tn-view-tag">代码仓视图</span>
                <button
                  v-if="vscodeVol.active"
                  title="在编辑器中定位到源文件行区间"
                  @click.stop="handleCodeLocate(node.node)"
                >定位源文件</button>
                <button title="从源文件只读刷新切片快照" @click.stop="handleCodeRefresh(node.node)">刷新切片</button>
                <button @click.stop="codePicker = { mode: 'edit', nodeId: node.id }">切换切片</button>
              </div>
            </foreignObject>

            <!-- 文摘视图选中控制条 -->
            <foreignObject
              v-if="isExcerptViewNode(node.node) && selectedIds.includes(node.id) && editingNodeId !== node.id"
              :x="-node.width / 2"
              :y="-node.height / 2 - 30"
              :width="node.width"
              :height="26"
            >
              <div xmlns="http://www.w3.org/1999/xhtml" class="tn-controls">
                <span class="tn-view-tag">文摘视图</span>
                <button @click.stop="excerptPicker = { mode: 'edit', nodeId: node.id }">切换摘录</button>
              </div>
            </foreignObject>

            <!-- 多态指针视图选中控制条 -->
            <foreignObject
              v-if="isPointerRefNode(node.node) && selectedIds.includes(node.id) && editingNodeId !== node.id"
              :x="-Math.max(node.width, 520) / 2"
              :y="-node.height / 2 - 32"
              :width="Math.max(node.width, 520)"
              :height="28"
            >
              <div
                xmlns="http://www.w3.org/1999/xhtml"
                class="tn-controls tn-controls-ptr"
                @mousedown.stop
              >
                <span class="tn-view-tag">{{ pointerKindAndIdTag(node.node) }}</span>
                <button
                  v-for="proj in availableProjectionsOf(node.node)"
                  :key="proj"
                  type="button"
                  :class="{ active: node.node.data?.pointerRef?.projection === proj }"
                  :title="`Switch projection to ${proj}`"
                  @mousedown.stop
                  @click.stop="handleSwitchPointerProjection(node.node, proj)"
                >{{ proj }}</button>
                <button
                  type="button"
                  title="Refresh projection cache"
                  @mousedown.stop
                  @click.stop="handleRefreshPointer(node.node)"
                >Refresh</button>
                <button
                  type="button"
                  title="Bake pointer to productRoot"
                  @mousedown.stop
                  @click.stop="handleBakePointer(node.node)"
                >Bake</button>
              </div>
            </foreignObject>


            <foreignObject
              v-else-if="entityRender(node.node)?.kind !== 'source' && !hasQueryPanel(node.node) && !isTableNode(node.node) && !isCodeNode(node.node) && !isMathNode(node.node) && !isGraphViewNode(node.node) && !isCodeViewNode(node.node) && !isExcerptViewNode(node.node) && !isPointerRefNode(node.node) && shouldRenderRichContent(node) && editingNodeId !== node.id"
              :x="-node.width / 2"
              :y="-node.height / 2"
              :width="node.width"
              :height="node.height"
            >
              <div
                xmlns="http://www.w3.org/1999/xhtml"
                class="md-content"
                @wheel="scrollFormula"
                :class="{ 'md-content-image': hasNodePhoto(node) || hasMarkdownImage(node.node.text) }"
                :style="getRichContentStyle(node)"
              >
                <img
                  v-if="hasNodePhoto(node)"
                  :src="node.node.data?.image"
                  :style="getNodeImageStyle(node)"
                  class="node-data-image"
                  alt="node image"
                />
                <div
                  v-if="hasMarkdownFormat(node.node.text)"
                  class="node-rich-text-body node-markdown-body"
                  :class="{ 'with-image': hasNodePhoto(node) }"
                  v-html="getRenderedMarkdown(node.node.text)"
                ></div>
                <div
                  v-else-if="hasNodeText(node)"
                  class="node-rich-text-body"
                  :class="{ 'with-image': hasNodePhoto(node), 'node-photo-text': hasNodePhoto(node) }"
                >
                  {{ node.node.text }}
                </div>
              </div>
            </foreignObject>
            
            
            <text
              v-else-if="entityRender(node.node)?.kind !== 'source' && !hasQueryPanel(node.node) && !isTableNode(node.node) && !isCodeNode(node.node) && !isMathNode(node.node) && !isGraphViewNode(node.node) && !isCodeViewNode(node.node) && !isExcerptViewNode(node.node) && !isPointerRefNode(node.node) && editingNodeId !== node.id"
              class="node-text" 
              :x="node.node.data?.icon ? 8 : 0"
              text-anchor="middle" 
              dominant-baseline="middle"
              :style="getTextStyle(node)"
            >
              {{ node.node.text }}
            </text>
            
            
            <g
              v-if="getNodeTypeBadge(node.node) && editingNodeId !== node.id"
              class="node-type-badge"
              :class="{ 'has-issue': entityRender(node.node)?.issue, selectable: canChooseDisplay(node.node) }"
              @mousedown.stop
              @click.stop="openDisplayPicker(node.id)"
              @dblclick.stop
              :transform="`translate(${-node.width / 2 + 6}, ${-node.height / 2 - 9})`"
            >
              <title>{{ entityRender(node.node)?.issue || entityRender(node.node)?.label || '显示方式' }}</title>
              <rect
                x="0"
                y="0"
                :width="getNodeTypeBadge(node.node)!.width"
                height="16"
                rx="8"
                class="node-type-badge-bg"
                :style="getNodeTypeBadge(node.node)!.color ? { fill: getNodeTypeBadge(node.node)!.color, stroke: getNodeTypeBadge(node.node)!.color } : undefined"
              />
              <text
                :x="getNodeTypeBadge(node.node)!.width / 2"
                y="8"
                text-anchor="middle"
                dominant-baseline="central"
                class="node-type-badge-text"
                :style="getNodeTypeBadge(node.node)!.color ? { fill: '#ffffff' } : undefined"
              >{{ getNodeTypeBadge(node.node)!.label }}</text>
            </g>

            <g v-if="node.node.data?.shared && vscodeVol.active && isVaultScoped() && editingNodeId !== node.id"
              class="node-share-badge" :class="{pinned:node.node.data.shared.mode === 'pinned'}"
              :transform="`translate(${node.width / 2 - 27}, ${node.height / 2 - 9})`"
              @mousedown.stop @click.stop="openSharedInstances(node.id)" @dblclick.stop>
              <title>{{ node.node.data.shared.mode === 'pinned' ? '固定快照，编辑前请解绑或跟随最新' : '双向共享，保存后同步内容' }}</title>
              <rect width="32" height="16" rx="8" />
              <text x="16" y="8" text-anchor="middle" dominant-baseline="central">{{ node.node.data.shared.mode === 'pinned' ? '固定' : '共享' }}</text>
            </g>
            <g 
              v-if="node.node.children.length > 0"
              class="expand-btn"
              :transform="`translate(${getExpandBtnX(node)}, 0)`"
              @click.stop="handleToggleExpand(node)"
            >
              <circle r="10" class="expand-btn-bg"/>
              <text text-anchor="middle" dominant-baseline="middle" class="expand-btn-text">
                {{ node.node.isExpanded ? '-' : '+' }}
              </text>
            </g>

            <g
              v-if="getInternalReference(node)"
              class="ref-btn"
              :transform="`translate(${-node.width / 2 + 2}, ${-node.height / 2 + 2})`"
              @mousedown.stop
              @click.stop="handleOpenReference(node)"
            >
              <circle r="9" class="ref-btn-bg"/>
              <text text-anchor="middle" dominant-baseline="middle" class="ref-btn-text">↗</text>
            </g>

          </g>
        </g>

        <g
          v-if="isDraggingNode && dragMoved && draggingNodeId && dragPreview"
          class="drag-preview-layer"
          pointer-events="none"
        >
          <rect
            v-if="dragPreview.targetOutline"
            :x="dragPreview.targetOutline.x"
            :y="dragPreview.targetOutline.y"
            :width="dragPreview.targetOutline.width"
            :height="dragPreview.targetOutline.height"
            :rx="dragPreview.targetOutline.rx"
            class="drag-target-outline"
            vector-effect="non-scaling-stroke"
          />
          <path
            v-if="dragPreview.childConnectorPath"
            :d="dragPreview.childConnectorPath"
            class="drag-child-connector"
            vector-effect="non-scaling-stroke"
          />
          <g v-if="dragPreview.insertBar" class="drag-insert-bar">
            <line
              :x1="dragPreview.insertBar.x1"
              :y1="dragPreview.insertBar.y"
              :x2="dragPreview.insertBar.x2"
              :y2="dragPreview.insertBar.y"
              class="drag-insert-line"
              vector-effect="non-scaling-stroke"
            />
            <circle
              :cx="dragPreview.insertBar.x1"
              :cy="dragPreview.insertBar.y"
              r="3.5"
              class="drag-insert-dot"
            />
            <circle
              :cx="dragPreview.insertBar.x2"
              :cy="dragPreview.insertBar.y"
              r="3.5"
              class="drag-insert-dot"
            />
          </g>
          <g
            class="drag-ghost-pill"
            :class="{ 'has-target': dragPreview.hasTarget }"
            :transform="`translate(${dragPreview.cursorX + 12}, ${dragPreview.cursorY - 13})`"
          >
            <rect
              x="0"
              y="0"
              :width="dragPreview.pillWidth"
              :height="dragPreview.pillHeight"
              rx="13"
              class="drag-ghost-bg"
              vector-effect="non-scaling-stroke"
            />
            <text
              :x="dragPreview.pillWidth / 2"
              :y="dragPreview.pillHeight / 2"
              text-anchor="middle"
              dominant-baseline="central"
              class="drag-ghost-text"
            >{{ dragPreview.title }}</text>
          </g>
        </g>
        
        
        <rect
          v-if="isBoxSelecting && (Math.abs(boxSelectEnd.x - boxSelectStart.x) > 2 || Math.abs(boxSelectEnd.y - boxSelectStart.y) > 2)"
          :x="Math.min(boxSelectStart.x, boxSelectEnd.x)"
          :y="Math.min(boxSelectStart.y, boxSelectEnd.y)"
          :width="Math.abs(boxSelectEnd.x - boxSelectStart.x)"
          :height="Math.abs(boxSelectEnd.y - boxSelectStart.y)"
          class="box-select-rect"
          fill="rgba(59, 130, 246, 0.12)"
          stroke="var(--color-primary)"
          stroke-width="1.5"
          stroke-dasharray="4"
          vector-effect="non-scaling-stroke"
          pointer-events="none"
        />
      </g>

      <!-- 屏外连接标识：可见节点还有连线伸向画布外 -->
      <g class="offscreen-edge-layer" aria-hidden="true">
        <template v-for="marker in offscreenEdgeMarkers" :key="marker.id">
          <path
            class="offscreen-edge-marker-halo"
            d="M -5 -4 L 2 0 L -5 4"
            :transform="`translate(${marker.x} ${marker.y}) rotate(${marker.angle})`"
          />
          <path
            class="offscreen-edge-marker"
            d="M -5 -4 L 2 0 L -5 4"
            :transform="`translate(${marker.x} ${marker.y}) rotate(${marker.angle})`"
          />
        </template>
      </g>
    </svg>
    
    
    <!-- 编辑预览浮层（NodeEditor Teleport 目标） -->
    <div id="canvas-edit-preview" class="canvas-edit-preview"></div>

    <!-- 雷达图：导图本体范围与当前窗口的相对位置 / 大小示意 -->
    <MindMapRadar
      :content="contentBBox"
      :viewport="viewportWorldRect"
      :render-bounds="renderLimitWorldRect"
    />

    <!-- 空类型化边节点显隐快捷切换（仅当导图含边类型节点或已开启隐藏时展示） -->
    <button
      v-if="showEmptyEdgeToggle"
      type="button"
      class="canvas-empty-edge-toggle"
      :class="{ active: mapStore.hideEmptyEdgeTypes }"
      :title="mapStore.hideEmptyEdgeTypes ? '当前已隐藏无连接的类型化边节点（按 S 显示全部）' : '当前显示全部类型化边节点（按 S 隐藏无连接边节点）'"
      @click="handleToggleEmptyEdgeTypes"
    >
      <span class="toggle-dot" aria-hidden="true"></span>
      <span>{{ mapStore.hideEmptyEdgeTypes ? '空边已隐藏 (S)' : '显示空边 (S)' }}</span>
    </button>

    <!-- 图视图 v3 预览页：[模拟]｜[定义] 双页签（与公式预览共用 #canvas-edit-preview 容器） -->
    <GraphViewPreview
      v-if="gvPreview && selectedGraphViewNode"
      :open="true"
      :node-id="gvPreview.nodeId"
      :initial-tab="gvPreview.tab"
      :graph-name="graphNameOf(selectedGraphViewNode)"
      :definition="previewDefinitionOf(selectedGraphViewNode)"
      :legacy-edge-type-ids="selectedGraphViewNode.data?.graphView?.edgeTypeIds"
      :api="gvApiFor(gvPreview.nodeId)"
      @apply="handleGraphDefinition(gvPreview.nodeId, $event)"
      @tab-change="(t) => { if (gvPreview) gvPreview.tab = t }"
      @close="closeGvPreview"
    />

    <NodeEditor
      :is-editing="editingNodeId !== null"
      :target-id="editingNodeId ?? undefined"
      :text="editingNode?.node.text || ''"
      :x="editingNode?.x || 0"
      :y="editingNode?.y || 0"
      :width="editingNode?.width || 120"
      :height="editingNode?.height || 40"
      :scale="scale"
      :pan-x="panX"
      :pan-y="panY"
      :mode="editingNode && isCodeNode(editingNode.node) && !hasCodeTitle(editingNode.node) ? 'code' : (editingNode && isMathNode(editingNode.node) ? 'math' : 'text')"
      :language="editingNode?.node?.data?.code?.language || 'text'"
      @update:language="handleCodeLanguage"
      @draft="emit('text-draft', $event)"
      @save="handleEditSave"
      @cancel="handleEditCancel"
    />


    <!-- 表格单元格编辑浮层 -->
    <input
      v-if="cellEdit"
      ref="cellEditInputRef"
      v-model="cellEdit.value"
      class="cell-edit-input"
      :style="{
        left: cellEdit.x + 'px',
        top: cellEdit.y + 'px',
        fontSize: `${13 * scale}px`,
      }"
      @keydown="handleCellEditKeydown"
      @blur="commitCellEdit"
    />

    
    <ContextMenu
      ref="contextMenuRef"
      @edit="handleContextEdit"
      @add-child="handleTypedAddChild"
      @add-sibling="handleTypedAddSibling"
      @assign-type="openAssignTypePicker"
      @choose-display="openDisplayPicker"
      @untype="handleUntypeNode"
      @insert-view="openViewPicker('child')"
      @insert-query="(id) => { queryPicker = { target: id } }"
      @shared-instances="openSharedInstances"
      @insert-math="handleInsertMathNode"
      @toggle-math="handleToggleMathNode"
      @edit-view="(id) => { viewPicker = { mode: 'edit', nodeId: id } }"
      @open-datasets="openDatasetManager"
      @bind-pointer="openPointerBindDialog"
      @yank-shallow="yankNodeShallow"
      @yank-deep-typed="yankTypedNodeDeep"
    />
    <EntityViewPicker v-if="displayTarget" :node="displayTarget"
      :schema="typeCatalog.find(s => s.id === displayTarget?.data?.typeId)"
      :issue="entityRender(layoutNodes.find(n => n.id === displayTarget?.id)?.node ?? displayTarget)?.issue"
      @select="applyDisplay" @close="displayTargetId = null"
      @manage="displayTargetId = null; handleManageNodeTypes()" />
    <TypePickerPopover
      :open="typePicker !== null"
      :mode="typePicker?.mode ?? 'assign-type'"
      :x="typePicker?.x ?? 0"
      :y="typePicker?.y ?? 0"
      :schemas="typeCatalog"
      :edge-choices="typePickerEdgeChoices"
      :current-type-id="typePickerCurrentTypeId"
      :node-label="typePickerNodeLabel"
      @close="typePicker = null"
      @select-type="handleSelectNodeType"
      @select-edge="handleSelectEdgeSlot"
      @manage-types="handleManageNodeTypes"
    />
    <!-- 大子树类型化 / 去类型化确认弹窗（VSCode Webview 安全，不依赖 window.confirm） -->
    <div
      v-if="typedConfirm"
      class="typed-confirm-backdrop"
      @click.self="cancelTypedConfirm"
    >
      <div
        ref="typedConfirmRef"
        class="typed-confirm-dialog"
        role="alertdialog"
        aria-modal="true"
        tabindex="-1"
        @keydown.enter.prevent="confirmTypedOperation"
        @keydown.escape.prevent="cancelTypedConfirm"
      >
        <div class="typed-confirm-title">
          {{ typedConfirm.action === 'assign' ? '确认赋予节点类型' : '确认节点去类型化' }}
        </div>
        <p class="typed-confirm-body">
          节点「<strong>{{ typedConfirm.nodeText || '未命名节点' }}</strong>」的子树共包含
          <strong>{{ typedConfirm.affectedCount }}</strong> 个节点（超过确认阈值 {{ typedConfirm.threshold }}）。
          <template v-if="typedConfirm.action === 'assign' && typedConfirm.schema">
            继续将为其赋予类型「<strong>{{ typedConfirm.schema.name }}</strong>」并展开全部声明的边类型节点（已有子节点将无损收纳至 Sorry）。
          </template>
          <template v-else>
            继续将移除其类型并无损拍平所有直接子级边类型枢纽节点。
          </template>
        </p>
        <div class="typed-confirm-actions">
          <button type="button" class="typed-confirm-btn" @click="cancelTypedConfirm">取消 (Esc)</button>
          <button type="button" class="typed-confirm-btn primary" @click="confirmTypedOperation">确认执行 (Enter)</button>
        </div>
      </div>
    </div>
    <PointerBindDialog
      v-if="pointerBindNodeId"
      :initial-pointer-id="mapStore.findNode(pointerBindNodeId)?.data?.pointerRef?.pointerId"
      :initial-projection="mapStore.findNode(pointerBindNodeId)?.data?.pointerRef?.projection"
      @close="pointerBindNodeId = null"
      @confirm="handlePointerBindConfirm"
    />
    <QueryPickerDialog v-if="queryPicker" :initial="queryPicker.initial"
      @close="queryPicker = null" @confirm="confirmQuery" />
    <SharedInstanceDialog v-if="sharedTargetId" :target-id="sharedTargetId"
      @changed="saveSharedChange" @close="closeSharedInstances" />
    <TableViewPickerDialog
      v-if="viewPicker"
      :mode="viewPicker.mode"
      :initial="viewPicker.mode === 'edit'
        ? mapStore.findNode(viewPicker.nodeId)?.data?.tableView
        : undefined"
      @close="viewPicker = null"
      @confirm="handleViewPickerConfirm"
    />
    <GraphViewPickerDialog
      v-if="graphPicker"
      :mode="graphPicker.mode"
      :initial="graphPicker.mode === 'edit'
        ? (mapStore.findNode(graphPicker.nodeId)?.data?.graphView
            ? { graphId: mapStore.findNode(graphPicker.nodeId)!.data!.graphView!.graphId }
            : undefined)
        : undefined"
      @close="graphPicker = null"
      @confirm="handleGraphPickerConfirm"
    />
    <CodeViewPickerDialog
      v-if="codePicker"
      :mode="codePicker.mode"
      :initial="codePicker.mode === 'edit'
        ? (mapStore.findNode(codePicker.nodeId)?.data?.codeView
            ? { codeId: mapStore.findNode(codePicker.nodeId)!.data!.codeView!.codeId }
            : undefined)
        : undefined"
      @close="codePicker = null"
      @confirm="handleCodeViewPickerConfirm"
    />
    <ExcerptViewPickerDialog
      v-if="excerptPicker"
      :mode="excerptPicker.mode"
      :initial="excerptPicker.mode === 'edit'
        ? (mapStore.findNode(excerptPicker.nodeId)?.data?.excerptView
            ? { excerptId: mapStore.findNode(excerptPicker.nodeId)!.data!.excerptView!.excerptId }
            : undefined)
        : undefined"
      @close="excerptPicker = null"
      @confirm="handleExcerptViewPickerConfirm"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue'
import { canvasMathOutput as nodeLatexOutput, onFormulaMetricsChange } from '@/utils/formulaMeasurement'
import { useMapStore } from '@/stores/mapStore'
import type { MindMapNode, PolymorphicProjection } from '@/types'
import { nodeQuery, type NodeQuery, type QueryView } from '@uni/unimap-engine'
import QuerySwitcher from './QuerySwitcher.vue'
import QueryPickerDialog from './QueryPickerDialog.vue'
import SharedInstanceDialog from './SharedInstanceDialog.vue'
import { createFollowSync } from '@/services/sharedInstances'
import QueryPanel from './QueryPanel.vue'
import { isMindMapDocument, type MindMapDocument } from '@/types'
import { generateConnectionPath, type LayoutNode } from '@/core/layout/mindLayout'
import { layoutMindMap } from '@/core/layout/mindmapEngine'
import { documentService } from '@/services/db'
import { isInternalReference, openInternalReference } from '@/services/references'
import { refreshClusters } from '@/services/vault'
import { clusterColor, clusterRootOf, clusterState } from '@/services/clusters'
import {
  isTableNode, isCodeNode, isMathNode, isGraphViewNode, isCodeViewNode, isExcerptViewNode, getCellAnchor, getTableGeometry, clampCellAnchors, hasAutoLayoutOnly, hasQueryPanel,
  defaultTableData, defaultCodeData, defaultCodeText, defaultMathData, defaultMathText,
} from '@/utils/specialNodes'
import { renderDisplayMath } from '@/utils/latex'
import {
  UNIMAP_CLIPBOARD_MIME,
  serializeNodesForClipboard,
  parseNodesFromClipboard,
  shouldBypassCanvasClipboard,
} from '@/utils/nodeClipboard'
import {
  buildMatcher, matchSequence, sequenceHints, keyToken, imeFallbackToken,
  keyboardStatus, setKeymapMessage,
  type KeymapMode,
} from '@/services/keymap'
import {
  editSession,
  beginSession,
  endSession,
  isImeComposing,
  isDomTextInput,
  isExternalActionAllowedDuringTextEdit,
} from '@/services/editSession'
import {
  initUnikeys, unikeysActive, matchUnikeysEntry, startUnikeysMode,
  feedUnikeys, exitUnikeysActive, unikeysState,
} from '@/services/unikeys'
import { registerUnikeysAdapters } from '@/services/unikeys/appHost'
import {
  shelf, addToShelf, activeShelfItem, stepShelf,
  removeFromShelf, clearShelf, dedupeShelfByCluster, type ShelfItem,
  setActive as setShelfActive,
} from '@/services/shelf'
import { createRefNode, createRefTree, isVaultScoped } from '@/services/vault'
import { enabledLanguages, scoreLanguage } from '@/utils/highlight'
import { useDatasetStore } from '@/stores/datasetStore'
import { useGraphStore } from '@/stores/graphStore'
import { bindView, materializeViewTable, parseCellViewUri, syncDocumentViewNodes, type TableViewDef } from '@/services/tableViews'
import LinkedTableView from './LinkedTableView.vue'
import { materializeCodeBlock, syncDocumentCodeViews } from '@/services/codeViews'
import { materializeExcerpt, syncDocumentExcerptViews } from '@/services/literatureViews'
import { documentKey } from '@/services/dirtyTracker'
import { vscodeVol, openSourceFileInEditor, vscodeHostMode, vscodeBootDocument, isVsCodeEnv, initialLoadDone, splitNodeToFolderRpc, getCurrentEditorFilePath, pushUiState } from '@/services/vscodeVol'
import { vscodeHostSettings } from '@/services/vscodeSettings'
import { useCodeStore } from '@/stores/codeStore'
import { useLiteratureStore } from '@/stores/literatureStore'
import CodeBlockView from './CodeBlockView.vue'
import ExcerptView from './ExcerptView.vue'
import PolymorphicNodeView from './PolymorphicNodeView.vue'
import PointerBindDialog from './PointerBindDialog.vue'
import CodeViewPickerDialog from './CodeViewPickerDialog.vue'
import ExcerptViewPickerDialog from './ExcerptViewPickerDialog.vue'
import {
  bakePointerToProduct,
  ensureNodeProjection,
  getNodeProjectionState,
  isPointerRefNode,
  switchNodeProjection,
} from '@/services/polymorphicViews'
import { graphViewLayoutVersion } from '@/services/graphViewBus'
import TableViewPickerDialog from './TableViewPickerDialog.vue'
import GraphViewPickerDialog from './GraphViewPickerDialog.vue'
import GraphViewNode from './GraphViewNode.vue'
import GraphViewPreview from './GraphViewPreview.vue'
import type { GvPreviewApi } from './GraphViewPreview.vue'
import { defaultDefinitionYaml } from '@/services/graphDefinition'

import { renderMarkdown } from '@/utils/markdown'
import { estimateNodeImageHeight, getNodeContentSpacing, hasMarkdownImage, normalizeNodeImageWidth, willTextWrap } from '@/utils/nodeContentMetrics'
import { computeSelectionBox, isNodeIntersectingBox, resolveCanvasDragAction } from '@/utils/canvasSelection'
import {
  resolveDragDropTarget,
  shouldAllowFreePositionDrop,
  type DragDropMode,
} from '@/utils/dragReparent'
import NodeEditor from './NodeEditor.vue'
import ContextMenu from './ContextMenu.vue'
import TypePickerPopover from './TypePickerPopover.vue'
import EntityViewPicker from './EntityViewPicker.vue'
import { canChooseDisplay, entityRender, projectEntityTree } from '@/utils/entityViews'
import MindMapRadar from './MindMapRadar.vue'
import { typeCatalog, refreshTypeCatalog } from '@/services/typeCatalog'
import {
  DEFAULT_TYPED_CONFIRM_NODE_THRESHOLD,
  canDeepBindTypedNode,
  countAffectedSubtreeNodes,
  countTypedDependencySubtree,
  getEdgeSlotChoices,
  getTypeBadgeColor,
  getTypeBadgeLabel,
  hasAnyEdgeTypeNode,
  isEdgeTypeNode,
  isHiddenEmptyEdgeTypeNode,
  isSorryEdgeNode,
  isTypedBlockNode,
  needsTypedOperationConfirm,
  resolveEnterBehavior,
  resolveTabBehavior,
  type EdgeSlotChoice,
  type UnionTypeSchema,
} from '@/utils/typedNodes'
import {
  RENDER_LIMIT_BOUNDS,
  clampPanToRenderBounds,
  nodesBBox,
  type WorldRect,
} from './mindMapRadar'

const mapStore = useMapStore()

const contextMenuRef = ref<InstanceType<typeof ContextMenu> | null>(null)

const svgRef = ref<SVGSVGElement | null>(null)

const panX = ref(400)
const panY = ref(300)
const scale = computed(() => mapStore.zoom / 100)
const viewBox = ref('0 0 800 600')

const isDragging = ref(false)
const dragStartX = ref(0)
const dragStartY = ref(0)
const panStartX = ref(0)
const panStartY = ref(0)

const emit = defineEmits<{ 'text-draft': [input: { id: string; text: string } | null] }>()
const editingNodeId = ref<string | null>(null)
// 编辑器刚关闭的时间戳：IME 上屏可能补发普通 Enter（target=BODY），
// 短窗内忽略 Enter 建节点，避免「关编辑器的同时冒出平级节点」
const lastEditClosedAt = ref(0)

const isDraggingNode = ref(false)
const draggingNodeId = ref<string | null>(null)
const dragNodeStartX = ref(0)
const dragNodeStartY = ref(0)
const dragNodeInitialX = ref(0)
const dragNodeInitialY = ref(0)
const dragMoved = ref(false)
const dragCursorX = ref(0)
const dragCursorY = ref(0)
const dropTargetId = ref<string | null>(null)
const dropInsertIndex = ref<number>(-1)
const dropInsertMode = ref<DragDropMode>('child')

function resetNodeDragState() {
  isDraggingNode.value = false
  draggingNodeId.value = null
  dragMoved.value = false
  dragCursorX.value = 0
  dragCursorY.value = 0
  dropTargetId.value = null
  dropInsertIndex.value = -1
  dropInsertMode.value = 'child'
}

const dragPreview = computed(() => {
  if (!isDraggingNode.value || !dragMoved.value || !draggingNodeId.value) return null
  const draggingNode = mapStore.findNode(draggingNodeId.value)
  const rawTitle = (draggingNode?.text || '未命名节点').replace(/\s+/g, ' ').trim()
  const title = rawTitle.length > 18 ? `${rawTitle.slice(0, 18)}...` : rawTitle
  const pillWidth = Math.max(72, Math.min(180, title.length * 10 + 24))
  const pillHeight = 26

  const target = dropTargetId.value
    ? layoutNodes.value.find(n => n.id === dropTargetId.value) ?? null
    : null
  const mode = dropInsertMode.value

  let insertBar: { x1: number; x2: number; y: number } | null = null
  let childConnectorPath: string | null = null
  let targetOutline: { x: number; y: number; width: number; height: number; rx: number } | null = null

  if (target) {
    if (mode === 'before' || mode === 'after') {
      const y = mode === 'before'
        ? target.y - target.height / 2 - 6
        : target.y + target.height / 2 + 6
      insertBar = {
        x1: target.x - target.width / 2 - 6,
        x2: target.x + target.width / 2 + 6,
        y,
      }
    } else {
      targetOutline = {
        x: target.x - target.width / 2 - 3,
        y: target.y - target.height / 2 - 3,
        width: target.width + 6,
        height: target.height + 6,
        rx: 10,
      }
      const startX = dragCursorX.value >= target.x
        ? target.x + target.width / 2
        : target.x - target.width / 2
      const startY = target.y
      const endX = dragCursorX.value
      const endY = dragCursorY.value
      const midX = (startX + endX) / 2
      childConnectorPath = `M ${startX} ${startY} C ${midX} ${startY}, ${midX} ${endY}, ${endX} ${endY}`
    }
  }

  return {
    title,
    cursorX: dragCursorX.value,
    cursorY: dragCursorY.value,
    pillWidth,
    pillHeight,
    hasTarget: Boolean(target),
    mode,
    insertBar,
    childConnectorPath,
    targetOutline,
  }
})

const isBoxSelecting = ref(false)
const boxSelectAdditive = ref(false)
const boxSelectStart = ref({ x: 0, y: 0 })
const boxSelectEnd = ref({ x: 0, y: 0 })

let suppressFocusPan = false
let focusPanRafId: number | null = null

function cancelFocusPanAnimation() {
  if (focusPanRafId !== null) {
    cancelAnimationFrame(focusPanRafId)
    focusPanRafId = null
  }
}

watch(() => mapStore.focusedId, (nodeId) => {
  if (suppressFocusPan) return
  if (nodeId) {
    const node = layoutNodes.value.find(n => n.id === nodeId)
    if (node) {
      cancelFocusPanAnimation()
      const canvasWidth = svgRef.value?.clientWidth || 800
      const canvasHeight = svgRef.value?.clientHeight || 600
      const targetX = canvasWidth / 2 - node.x * scale.value
      const targetY = canvasHeight / 2 - node.y * scale.value
      
      const startX = panX.value
      const startY = panY.value
      const duration = 300
      const startTime = Date.now()
      
      function animate() {
        const elapsed = Date.now() - startTime
        const progress = Math.min(elapsed / duration, 1)
        const eased = 1 - Math.pow(1 - progress, 3)
        
        panX.value = startX + (targetX - startX) * eased
        panY.value = startY + (targetY - startY) * eased
        
        if (progress < 1) {
          focusPanRafId = requestAnimationFrame(animate)
        } else {
          focusPanRafId = null
        }
      }
      animate()
    }
  }
})

const layoutOptions = { horizontalGap: 80, verticalGap: 24 }



const layoutRoot = ref<LayoutNode | null>(null)
const layoutNodes = ref<LayoutNode[]>([])

// ---------- 视口裁剪（1000+ 节点时只渲染可见范围） ----------

const VIEWPORT_MARGIN = 260

const viewportSize = computed(() => {
  const parts = viewBox.value.split(' ').map(Number)
  return {
    width: parts[2] || 1200,
    height: parts[3] || 800,
  }
})

/** 实际可见区域（world 坐标，不含预渲染余量） */
const actualViewportBounds = computed(() => {
  const { width, height } = viewportSize.value
  return {
    x0: -panX.value / scale.value,
    y0: -panY.value / scale.value,
    x1: (width - panX.value) / scale.value,
    y1: (height - panY.value) / scale.value,
  }
})

/** 渲染区域：多留一圈余量，减少平移时的闪现 */
const viewportBounds = computed(() => {
  const b = actualViewportBounds.value
  const m = VIEWPORT_MARGIN
  return {
    x0: b.x0 - m,
    y0: b.y0 - m,
    x1: b.x1 + m,
    y1: b.y1 + m,
  }
})

// ---------- 雷达图（导图范围 / 视口 / 渲染边界） ----------

/** 最大渲染边界（世界坐标矩形）：视口不允许整体飞出该界外 */
const renderLimitWorldRect: WorldRect = {
  x0: RENDER_LIMIT_BOUNDS.minX,
  y0: RENDER_LIMIT_BOUNDS.minY,
  x1: RENDER_LIMIT_BOUNDS.maxX,
  y1: RENDER_LIMIT_BOUNDS.maxY,
}

/** 当前窗口（世界坐标矩形） */
const viewportWorldRect = computed<WorldRect>(() => {
  const b = actualViewportBounds.value
  return { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 }
})

/** 导图本体包围盒（全部布局节点的外接矩形；空图为 null → 雷达只展示窗口框） */
const contentBBox = computed(() => nodesBBox(layoutNodes.value))

// 渲染边界钳制：平移 / 缩放 / 导航动画后，视口中心必须落在 RENDER_LIMIT_BOUNDS 内，
// 否则视口裁剪区域随平移无限外扩，渲染范围失控
watch([panX, panY, scale, viewportSize], () => {
  const { width, height } = viewportSize.value
  const next = clampPanToRenderBounds(panX.value, panY.value, scale.value, width, height)
  if (next.panX !== panX.value) panX.value = next.panX
  if (next.panY !== panY.value) panY.value = next.panY
})

function intersectsViewport(node: LayoutNode): boolean {
  const b = viewportBounds.value
  return (
    node.x + node.width / 2 >= b.x0 &&
    node.x - node.width / 2 <= b.x1 &&
    node.y + node.height / 2 >= b.y0 &&
    node.y - node.height / 2 <= b.y1
  )
}

/** 是否真正落在当前可见画布内（用于边缘连接标识） */
function isInsideViewport(node: LayoutNode): boolean {
  const b = actualViewportBounds.value
  return (
    node.x + node.width / 2 >= b.x0 &&
    node.x - node.width / 2 <= b.x1 &&
    node.y + node.height / 2 >= b.y0 &&
    node.y - node.height / 2 <= b.y1
  )
}

const visibleNodes = computed(() => layoutNodes.value.filter(intersectsViewport))

/** 绑定集群外框：按 cluster 分组合并成少量 path（每个 cluster 一条） */
const clusterFramePaths = computed(() => {
  const docId = mapStore.document.id
  const groups = new Map<string, { color: string; segs: string[] }>()
  for (const node of visibleNodes.value) {
    const color = clusterColor(docId, node.id)
    const root = clusterRootOf(docId, node.id)
    if (!color || !root) continue
    const x = node.x - node.width / 2 - 5
    const y = node.y - node.height / 2 - 5
    const w = node.width + 10
    const h = node.height + 10
    const seg = `M${x.toFixed(1)} ${y.toFixed(1)}h${w.toFixed(1)}v${h.toFixed(1)}h${(-w).toFixed(1)}Z`
    const group = groups.get(root)
    if (group) group.segs.push(seg)
    else groups.set(root, { color, segs: [seg] })
  }
  return Array.from(groups, ([root, group]) => ({ root, color: group.color, d: group.segs.join('') }))
})

const selectedIds = computed(() => mapStore.selectedIds)

function subtreeContains(node: MindMapNode, nodeId: string): boolean {
  if (node.id === nodeId) return true
  return node.children.some(child => subtreeContains(child, nodeId))
}

function isAncestorOf(ancestorId: string, node: MindMapNode): boolean {
  let current: MindMapNode | null = node
  while (current?.parentId) {
    if (current.parentId === ancestorId) return true
    current = mapStore.findNode(current.parentId)
  }
  return false
}
const isTemporarilyRevealing = ref(false)

const focusedTreeNode = computed(() => {
  if (!mapStore.focusedId) return null
  return mapStore.findNode(mapStore.focusedId)
})

const ancestorPathIds = computed<string[]>(() => {
  const focusedNode = focusedTreeNode.value
  if (!focusedNode) return []

  const ids = new Set<string>()
  let currentNode: typeof focusedNode | null = focusedNode
  while (currentNode) {
    ids.add(currentNode.id)
    if (!currentNode.parentId) break
    currentNode = mapStore.findNode(currentNode.parentId)
  }

  return Array.from(ids)
})

const branchIds = computed<string[]>(() => {
  const focusedNode = focusedTreeNode.value
  if (!focusedNode) return []

  const ids = new Set<string>(ancestorPathIds.value)
  const collectDescendants = (node: typeof focusedNode) => {
    ids.add(node.id)
    for (const child of node.children) {
      collectDescendants(child)
    }
  }

  collectDescendants(focusedNode)
  return Array.from(ids)
})

const isHighlightMode = computed(() => mapStore.zenMode && mapStore.zenFocusMode === 'highlight')
const shouldDimOtherNodes = computed(() =>
  mapStore.zenMode &&
  mapStore.zenFocusMode !== 'highlight' &&
  !isTemporarilyRevealing.value
)

const highlightBranchIds = computed<string[]>(() => {
  if (!mapStore.zenMode) return []
  return branchIds.value
})

const activeBranchIds = computed<string[]>(() => {
  if (!mapStore.zenMode) return []

  if (!mapStore.focusedId || !focusedTreeNode.value) {
    return layoutNodes.value.map(node => node.id)
  }

  if (mapStore.zenFocusMode === 'path') {
    return ancestorPathIds.value
  }

  if (mapStore.zenFocusMode === 'highlight') {
    return layoutNodes.value.map(node => node.id)
  }

  return branchIds.value
})

const editingNode = computed(() => {
  if (!editingNodeId.value) return null
  const layout = layoutNodes.value.find(n => n.id === editingNodeId.value)
  const original = mapStore.findNode(editingNodeId.value)
  return layout && original ? { ...layout, node: original } : null
})

const RAINBOW_COLORS = [
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#8b5cf6',
  '#ec4899',
  '#06b6d4',
]

const nodeBranchColors = ref<Map<string, string>>(new Map())

interface ConnectionData {
  id: string
  fromId: string
  toId: string
  path: string
  color: string
  fromPoint: { x: number; y: number }
  toPoint: { x: number; y: number }
  parentInside: boolean
  childInside: boolean
  /** 一端在屏外：虚线渲染，并在画布边缘留方向标识 */
  offscreen: boolean
}

const connections = computed<ConnectionData[]>(() => {
  const result: ConnectionData[] = []
  const colorMap = new Map<string, string>()
  const connectionStyle = mapStore.document.connectionStyle || 'curve'
  const useRainbow = mapStore.document.rainbowBranch ?? false
  const defaultColor = 'var(--color-border)'

  // 表格锚点子节点：连线从对应单元格右缘中心出发
  const connectionFrom = (parent: LayoutNode, child: LayoutNode) => {
    const geo = getTableGeometry(parent.node)
    const anchor = getCellAnchor(child.node)
    if (!geo || !anchor) {
      return { x: parent.x, y: parent.y, width: parent.width }
    }
    const row = Math.max(0, Math.min(geo.rowCount - 1, anchor.row))
    const col = Math.max(0, Math.min(geo.colCount - 1, anchor.col))
    const rect = geo.cellRect(row, col)
    return {
      x: parent.x,
      y: parent.y + rect.y + rect.height / 2 - geo.height / 2,
      width: parent.width,
    }
  }

  const traverse = (node: LayoutNode, branchColor: string) => {
    for (let i = 0; i < node.children.length; i++) {
      const child = node.children[i]
      const color = useRainbow
        ? (!node.node.parentId ? RAINBOW_COLORS[i % RAINBOW_COLORS.length] : branchColor)
        : defaultColor
      colorMap.set(child.id, color)
      const parentInside = isInsideViewport(node)
      const childInside = isInsideViewport(child)
      // 一端可见就生成路径：SVG 自动裁掉屏外部分，作为“还有连接”的线索
      if (parentInside || childInside) {
        result.push({
          id: `${node.id}-${child.id}`,
          fromId: node.id,
          toId: child.id,
          path: generateConnectionPath(
            connectionFrom(node, child),
            { x: child.x, y: child.y, width: child.width },
            connectionStyle
          ),
          color,
          fromPoint: { x: node.x, y: node.y },
          toPoint: { x: child.x, y: child.y },
          parentInside,
          childInside,
          offscreen: !(parentInside && childInside),
        })
      }
      traverse(child, color)
    }
  }
  
  if (layoutRoot.value) {
    traverse(layoutRoot.value, RAINBOW_COLORS[0])
  }
  
  nodeBranchColors.value = colorMap
  return result
})

interface OffscreenEdgeMarker {
  id: string
  x: number
  y: number
  angle: number
}

/** 从可见端点指向屏外节点的线段与可见区域边界的交点 */
function segmentExitPoint(
  from: { x: number; y: number },
  to: { x: number; y: number },
  b: { x0: number; y0: number; x1: number; y1: number },
): { x: number; y: number } | null {
  const dx = to.x - from.x
  const dy = to.y - from.y
  if (dx === 0 && dy === 0) return null

  let t0 = 0
  let t1 = 1
  const p = [-dx, dx, -dy, dy]
  const q = [from.x - b.x0, b.x1 - from.x, from.y - b.y0, b.y1 - from.y]
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return null
      continue
    }
    const t = q[i] / p[i]
    if (p[i] < 0) {
      if (t > t1) return null
      if (t > t0) t0 = t
    } else {
      if (t < t0) return null
      if (t < t1) t1 = t
    }
  }

  return {
    x: from.x + dx * t1,
    y: from.y + dy * t1,
  }
}

/** 画布边缘的方向标记：可见节点还有连接伸向屏外 */
const offscreenEdgeMarkers = computed<OffscreenEdgeMarker[]>(() => {
  const markers: OffscreenEdgeMarker[] = []
  const b = actualViewportBounds.value
  const { width, height } = viewportSize.value
  const margin = 10

  for (const conn of connections.value) {
    if (conn.parentInside === conn.childInside) continue
    const visible = conn.parentInside ? conn.fromPoint : conn.toPoint
    const hidden = conn.parentInside ? conn.toPoint : conn.fromPoint
    // 部分可见的超宽节点中心可能在屏外：先把起点夹到可见区域内
    const visiblePoint = {
      x: Math.min(Math.max(visible.x, b.x0), b.x1),
      y: Math.min(Math.max(visible.y, b.y0), b.y1),
    }
    const exit = segmentExitPoint(visiblePoint, hidden, b)
    if (!exit) continue

    const screenX = exit.x * scale.value + panX.value
    const screenY = exit.y * scale.value + panY.value
    markers.push({
      id: conn.id,
      x: Math.min(Math.max(screenX, margin), Math.max(margin, width - margin)),
      y: Math.min(Math.max(screenY, margin), Math.max(margin, height - margin)),
      angle: Math.atan2(hidden.y - visiblePoint.y, hidden.x - visiblePoint.x) * 180 / Math.PI,
    })
  }
  return markers
})

function isConnectionDimmed(conn: ConnectionData): boolean {
  if (!shouldDimOtherNodes.value) return false
  if (activeBranchIds.value.length === 0) return false

  return !(
    activeBranchIds.value.includes(conn.fromId) &&
    activeBranchIds.value.includes(conn.toId)
  )
}

function isConnectionHighlight(conn: ConnectionData): boolean {
  if (!isHighlightMode.value) return false
  if (highlightBranchIds.value.length === 0) return false

  return (
    highlightBranchIds.value.includes(conn.fromId) &&
    highlightBranchIds.value.includes(conn.toId)
  )
}

interface SummaryData {
  id: string
  text: string
  bracketPath: string
  textX: number
  textY: number
}

const summaries = computed<SummaryData[]>(() => {
  const result: SummaryData[] = []
  
  for (const node of layoutNodes.value) {
    if (node.node.summary && node.children.length > 0) {
      const summary = node.node.summary
      
      const startChild = node.children[0]
      const endChild = node.children[node.children.length - 1]
        
        const rootNode = layoutNodes.value.find(n => !n.node.parentId)
        const isOnLeft = rootNode && node.x < rootNode.x
        
        const topY = startChild.y - startChild.height / 2
        const bottomY = endChild.y + endChild.height / 2
        const midY = (topY + bottomY) / 2
        
        let bracketX: number
        let textX: number
        
        if (isOnLeft) {
          bracketX = Math.min(startChild.x, endChild.x) - Math.max(startChild.width, endChild.width) / 2 - 20
          textX = bracketX - 10
        } else {
          bracketX = Math.max(startChild.x, endChild.x) + Math.max(startChild.width, endChild.width) / 2 + 20
          textX = bracketX + 10
        }
        
        const curveSize = 10
        const bracketPath = isOnLeft
          ? `M ${bracketX + curveSize} ${topY} 
             Q ${bracketX} ${topY} ${bracketX} ${topY + curveSize}
             L ${bracketX} ${midY - curveSize}
             Q ${bracketX} ${midY} ${bracketX - curveSize} ${midY}
             Q ${bracketX} ${midY} ${bracketX} ${midY + curveSize}
             L ${bracketX} ${bottomY - curveSize}
             Q ${bracketX} ${bottomY} ${bracketX + curveSize} ${bottomY}`
          : `M ${bracketX - curveSize} ${topY} 
             Q ${bracketX} ${topY} ${bracketX} ${topY + curveSize}
             L ${bracketX} ${midY - curveSize}
             Q ${bracketX} ${midY} ${bracketX + curveSize} ${midY}
             Q ${bracketX} ${midY} ${bracketX} ${midY + curveSize}
             L ${bracketX} ${bottomY - curveSize}
             Q ${bracketX} ${bottomY} ${bracketX - curveSize} ${bottomY}`
        
        result.push({
          id: `summary-${node.id}`,
          text: summary.text,
          bracketPath,
          textX,
          textY: midY
        })
    }
  }
  
  return result
})

function updateLayout() {
  const result = layoutMindMap(
    projectEntityTree(mapStore.document.root, typeCatalog.value),
    mapStore.document.layout,
    {
      ...layoutOptions,
      shouldHideNode: mapStore.hideEmptyEdgeTypes
        ? (n) => isHiddenEmptyEdgeTypeNode(n, true)
        : undefined,
    },
    mapStore.document.connectionStyle || 'curve',
  )
  layoutRoot.value = result.tree
  layoutNodes.value = result.flat
}

let saveTimer: number | null = null
// 初次加载（从存储或宿主取回文档）完成前不落盘门锁（已提升至 vscodeVol 供跨组件响应式同步）

function scheduleAutoSave() {
  if (!initialLoadDone.value) return
  // VSCode editor 模式下，若宿主初始文档未完成注入，绝对严禁写入空模板
  if (isVsCodeEnv() && vscodeHostMode.value === 'editor' && !vscodeBootDocument.value) return
  if (saveTimer) {
    clearTimeout(saveTimer)
  }
  saveTimer = window.setTimeout(async () => {
    if (!initialLoadDone.value) return
    if (isVsCodeEnv() && vscodeHostMode.value === 'editor' && !vscodeBootDocument.value) return
    const docToSave = JSON.parse(JSON.stringify(mapStore.document))
    saveTimer = null
    try {
      await documentService.save(docToSave)
    } catch (error) {
      if (!isVsCodeEnv()) setKeymapMessage('自动保存失败，请重试')
    }
  }, 2000)
}

const syncFollowers = createFollowSync()
watch(
  () => mapStore.document,
  () => {
    if (vscodeVol.active && isVaultScoped()) syncFollowers(mapStore.document.root)
    updateLayout()
    scheduleAutoSave()
  },
  { deep: true, immediate: true }
)

watch(
  () => mapStore.hideEmptyEdgeTypes,
  () => {
    updateLayout()
  }
)

// 图数据集节点数变化 → 图视图节点自适应尺寸变化 → 重跑布局（不触碰文档数据）
watch(graphViewLayoutVersion, () => updateLayout())
watch(typeCatalog, updateLayout)
onUnmounted(onFormulaMetricsChange(updateLayout))

// 可见的多态指针节点自动按需解析投影（纯运行时缓存，不污染 .um）
watch(
  visibleNodes,
  (nodes) => {
    for (const ln of nodes) {
      if (isPointerRefNode(ln.node)) {
        void ensureNodeProjection(ln.node)
      }
    }
  },
  { immediate: true },
)

const pointerBindNodeId = ref<string | null>(null)

function notifyCanvasStatus(message: string, type: 'success' | 'error' | 'info' = 'info') {
  setKeymapMessage(message)
  window.dispatchEvent(new CustomEvent('onelook:notify', { detail: { message, type } }))
}

function pointerKindAndIdTag(node: MindMapNode): string {
  const spec = node.data?.pointerRef
  if (!spec) return 'pointer'
  const state = getNodeProjectionState(node)
  const kind = state?.result?.kind || 'ptr'
  const rawId = state?.result?.pointerId || spec.pointerId
  const shortId = rawId.length > 14 ? `${rawId.slice(0, 8)}..${rawId.slice(-4)}` : rawId
  return `${kind} | ${shortId}`
}

function availableProjectionsOf(node: MindMapNode): PolymorphicProjection[] {
  const state = getNodeProjectionState(node)
  const avail = state?.result?.availableProjections
  if (avail && avail.length > 0) return avail
  const current = node.data?.pointerRef?.projection ?? 'card'
  const defaults: PolymorphicProjection[] = ['badge', 'card', 'markdown']
  return defaults.includes(current) ? defaults : [current, ...defaults]
}

function openPointerBindDialog(nodeId: string) {
  if (requiresDetach(nodeId)) return
  pointerBindNodeId.value = nodeId
}

function handlePointerBindConfirm(payload: { pointerId: string; projection: PolymorphicProjection }) {
  const targetId = pointerBindNodeId.value
  pointerBindNodeId.value = null
  if (!targetId) return
  const target = mapStore.findNode(targetId)
  if (!target) return
  const existing = target.data?.pointerRef
  mapStore.updateNodeData(targetId, {
    pointerRef: {
      ...(existing ?? {}),
      pointerId: payload.pointerId,
      projection: payload.projection,
    },
  })
  const updated = mapStore.findNode(targetId)
  if (updated) {
    void ensureNodeProjection(updated, true)
  }
  notifyCanvasStatus(`Bound pointer ${payload.pointerId} (${payload.projection})`, 'success')
}

function handleSwitchPointerProjection(node: MindMapNode, projection: PolymorphicProjection) {
  if (!isPointerRefNode(node)) return
  if (node.data?.pointerRef?.projection === projection) return
  switchNodeProjection(node, projection, (id, data) => mapStore.updateNodeData(id, data))
  updateLayout()
  const updated = mapStore.findNode(node.id)
  if (updated) {
    void ensureNodeProjection(updated)
  }
}

function handleRefreshPointer(node: MindMapNode) {
  if (!isPointerRefNode(node)) return
  void ensureNodeProjection(node, true).then((state) => {
    if (state?.status === 'error') {
      notifyCanvasStatus(`Projection refresh failed: ${state.error || 'unknown error'}`, 'error')
    } else if (state?.status === 'ready') {
      notifyCanvasStatus(`Refreshed ${state.projection} projection`, 'info')
    }
  })
}

async function handleBakePointer(node: MindMapNode) {
  const spec = node.data?.pointerRef
  if (!spec?.pointerId) return
  try {
    const res = await bakePointerToProduct(spec.pointerId, {
      projection: spec.projection,
      params: spec.params,
      writeManifest: true,
    })
    const artifact = res.absPath || res.outRelPath
    notifyCanvasStatus(`Baked to productRoot: ${res.outRelPath} (${artifact})`, 'success')
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    notifyCanvasStatus(`Bake failed: ${msg}`, 'error')
  }
}

function focusCanvasSurface(target?: EventTarget | null) {
  if (editingNodeId.value || cellEdit.value || langNodeId.value) return
  if (editSession.isTextEditing && editSession.kind !== 'property-form') return
  const targetEl = target instanceof Element ? target : null
  if (targetEl?.closest('input, textarea, select, [contenteditable]')) return
  const activeEl = document.activeElement
  if (activeEl instanceof HTMLElement) {
    if (!isDomTextInput(activeEl) || editSession.kind === 'property-form' || !activeEl.closest('.mindmap-canvas')) {
      activeEl.blur?.()
    }
  }
  svgRef.value?.focus?.({ preventScroll: true })
}

function handleNodeClick(node: LayoutNode, event: MouseEvent) {
  if (editingNodeId.value) return
  focusCanvasSurface(event.target)
  mapStore.selectNode(node.id, event.ctrlKey || event.metaKey)
}

// The same selector is reused across presentations. Native modes retain their editors.
const queryPicker = ref<null | {target:string; initial?:Extract<NodeQuery,{source:'algorithms'}>}>(null)
const sharedTargetId = ref<string | null>(null)
function openSharedInstances(id:string) {
  if (!vscodeVol.active || !isVaultScoped() || !mapStore.findNode(id)) return
  editSession.commitSession()
  mapStore.selectNode(id)
  sharedTargetId.value = id
}
function closeSharedInstances() {
  sharedTargetId.value = null
  nextTick(() => svgRef.value?.focus({preventScroll:true}))
}
async function saveSharedChange() {
  // Queue the initial binding before a subsequent edit can turn it into a stale insertion.
  const doc = mapStore.document
  await nextTick()
  if (mapStore.document !== doc || !initialLoadDone.value || !vscodeVol.active || !isVaultScoped()) return
  try {
    await documentService.save(JSON.parse(JSON.stringify(doc)))
  } catch {
    setKeymapMessage('共享操作尚未保存，请检查保存提示后重试')
  }
}
function requiresDetach(id:string) {
  if (!mapStore.findNode(id)?.data?.shared) return false
  setKeymapMessage('请先在共享实例中解绑，再改变节点的逻辑类型或绑定指针')
  return true
}
function isPinned(node:MindMapNode) {
  if (node.data?.shared?.mode !== 'pinned') return false
  setKeymapMessage('固定快照只读，请先解绑或跟随最新版本')
  return true
}
type SourcePicker = {mode:'insert';relation:'sibling'|'child';view?:QueryView;target?:string} | {mode:'edit';nodeId:string}

function attachProblem(parent:MindMapNode,branch:MindMapNode) {
  const detail = nodeQuery(branch.children[0])
  if (detail?.source!=='algorithms' || !detail.filter.problemId) return
  editSession.commitSession()
  const existing = parent.children.find(child=>child.children.some(leaf=>{
    const q = nodeQuery(leaf)
    return q?.source==='algorithms' && q.filter.problemId===detail.filter.problemId
  }))
  if (existing) {
    if (!parent.isExpanded) mapStore.toggleExpand(parent.id)
    mapStore.selectNode(existing.id)
    setKeymapMessage('已定位到已有的题目分支')
  } else {
    mapStore.pasteNodeData(parent.id,branch)
    setKeymapMessage('已添加题目分支，展开可查看原题与分类')
  }
  svgRef.value?.focus({preventScroll:true})
}

function expandSite(source:MindMapNode,branches:MindMapNode[]) {
  const root = mapStore.document.root
  const index = root.children.findIndex(child=>child.id===source.id)
  if (index<0) return
  editSession.commitSession()
  mapStore.recordHistory()
  root.children.splice(index,1,...branches)
  mapStore.document.updatedAt = Date.now()
  mapStore.selectNode(root.id)
  setKeymapMessage('已按标签生成分类，原查询保留在全部题目下')
  svgRef.value?.focus({preventScroll:true})
}

function switchQuery(id:string,view:QueryView) {
  const node = mapStore.findNode(id)
  const query = node && nodeQuery(node)
  if (!query || query.view === view) return
  editSession.commitSession()
  mapStore.selectNode(id)
  mapStore.updateNodeData(id,{query:{...query,view}})
  svgRef.value?.focus({preventScroll:true})
}

function confirmQuery(query:NodeQuery) {
  const picker = queryPicker.value
  queryPicker.value = null
  if (!picker || !mapStore.findNode(picker.target)) return
  if (picker.initial) {
    mapStore.updateNodeData(picker.target,{query})
    return
  }
  if (query.source === 'algorithms') {
    const node = mapStore.addChild(picker.target,'算法题库')
    if (node) node.data = {...node.data,query}
    return
  }
  const next = {mode:'insert',relation:'child',target:picker.target,view:query.view} as const
  if (query.source === 'graph') graphPicker.value = next
  else viewPicker.value = next
}

// ---------- 表视图（数据集 + 行/列选取的只读视图） ----------

const viewPicker = ref<SourcePicker|null>(null)

function openViewPicker(relation: 'sibling' | 'child') {
  const focusedId = mapStore.focusedId
  if (!focusedId) return
  mapStore.selectNode(focusedId)
  viewPicker.value = { mode: 'insert', relation }
}

function handleViewPickerConfirm(payload: TableViewDef) {
  const picker = viewPicker.value
  viewPicker.value = null
  if (!picker) return
  const datasetStore = useDatasetStore()
  const dataset = datasetStore.byId(payload.datasetId)
  const table = materializeViewTable(dataset, payload)
  if (!table) return setKeymapMessage('选区不可用，请重新选择数据集与列')

  if (picker.mode === 'edit') {
    const node = mapStore.findNode(picker.nodeId)
    if (node?.data) {
      mapStore.updateNodeData(node.id, { tableView: payload, table })
      setKeymapMessage('视图选取已更新')
    }
    return
  }

  const focusedId = mapStore.focusedId
  const rootId = mapStore.document.root.id
  const target = picker.target ?? focusedId ?? rootId
  const isSibling = picker.relation === 'sibling' && target !== rootId
  const node = isSibling
    ? mapStore.addSibling(target, dataset?.name ?? '表视图')
    : mapStore.addChild(target, dataset?.name ?? '表视图')
  if (node) {
    node.data = { ...(node.data || {}), tableView: payload, table, query:{version:1,source:'table',view:picker.view ?? 'table'} }
  }
  setKeymapMessage(`已插入表视图（${isSibling ? '并列' : '子级'}），新节点已聚焦`)
}

// ---------- 图视图（粒子生命：数据集 + 力学定律，画布内 canvas 模拟） ----------

const graphEditNodeId = ref<string | null>(null)
let graphSessionToken: number | null = null
const graphPicker = ref<SourcePicker|null>(null)

function enterGraphEdit(nodeId: string) {
  graphSessionToken = beginSession(
    { kind: 'graph-canvas', targetId: nodeId, source: 'MindMapCanvas' },
    {
      commit: (next) => {
        // 同一图视图节点内进入粒子标签编辑时保留图编辑态
        if (next?.kind === 'graph-label' && next.targetId?.startsWith(`${nodeId}:`)) return
        graphSessionToken = null
        graphEditNodeId.value = null
      },
      cancel: () => {
        graphSessionToken = null
        graphEditNodeId.value = null
      },
    },
  )
  graphEditNodeId.value = nodeId
}

function exitGraphEdit() {
  const token = graphSessionToken
  graphSessionToken = null
  graphEditNodeId.value = null
  if (token !== null) endSession('graph-canvas', token)
}

function toggleGraphEdit(nodeId: string) {
  if (graphEditNodeId.value === nodeId) exitGraphEdit()
  else enterGraphEdit(nodeId)
}

function restoreGraphSession(nodeId: string) {
  if (graphEditNodeId.value !== nodeId) return
  if (editSession.kind !== 'none') return
  enterGraphEdit(nodeId)
}

// 若活跃会话切换为与当前图视图无关的其它会话，自动退出图编辑态，避免状态残留
watch(
  () => editSession.kind,
  (kind) => {
    if (graphEditNodeId.value && kind !== 'graph-canvas' && kind !== 'graph-label') {
      graphSessionToken = null
      graphEditNodeId.value = null
    }
  },
)

function openGraphPicker(relation: 'sibling' | 'child') {
  const focusedId = mapStore.focusedId
  if (!focusedId) return
  mapStore.selectNode(focusedId)
  graphPicker.value = { mode: 'insert', relation }
}

function handleGraphPickerConfirm(payload: { graphId: string }) {
  const picker = graphPicker.value
  graphPicker.value = null
  if (!picker) return
  const graphStore = useGraphStore()
  const graph = graphStore.byId(payload.graphId)
  if (picker.mode === 'edit') {
    const node = mapStore.findNode(picker.nodeId)
    if (node?.data) {
      mapStore.updateNodeData(node.id, { graphView: { ...(node.data.graphView?.graphId === payload.graphId ? node.data.graphView : {}), graphId: payload.graphId } })
      setKeymapMessage('图视图已切换图谱')
    }
    return
  }
  const focusedId = mapStore.focusedId
  const rootId = mapStore.document.root.id
  const target = picker.target ?? focusedId ?? rootId
  const isSibling = picker.relation === 'sibling' && target !== rootId
  const node = isSibling
    ? mapStore.addSibling(target, graph?.name ?? '图谱')
    : mapStore.addChild(target, graph?.name ?? '图谱')
  if (node) {
    node.data = { ...(node.data || {}), graphView: { graphId: payload.graphId }, query:{version:1,source:'graph',view:picker.view ?? 'graph'} }
  }
  setKeymapMessage(`已插入图视图（${isSibling ? '并列' : '子级'}）`)
}

function openGraphManager() {
  window.dispatchEvent(new CustomEvent('onelook:toggle-panel', { detail: 'graphs' }))
}

// ---------- 代码仓视图（CodeBlock View：代码切片数据集的只读物化投影） ----------

const codePicker = ref<null | { mode: 'insert'; relation: 'sibling' | 'child' } | { mode: 'edit'; nodeId: string }>(null)
const codeSlices = useCodeStore()

function openCodeViewPicker(relation: 'sibling' | 'child') {
  const focusedId = mapStore.focusedId
  if (!focusedId) return
  mapStore.selectNode(focusedId)
  codePicker.value = { mode: 'insert', relation }
}

function handleCodeViewPickerConfirm(payload: { codeId: string }) {
  const picker = codePicker.value
  codePicker.value = null
  if (!picker) return
  const slice = codeSlices.byId(payload.codeId)
  const block = materializeCodeBlock(slice, payload.codeId)
  if (!block) return setKeymapMessage('切片缺失或尚无内容，请先刷新切片')

  if (picker.mode === 'edit') {
    const node = mapStore.findNode(picker.nodeId)
    if (node?.data) {
      mapStore.updateNodeData(node.id, { codeView: { codeId: payload.codeId }, codeBlock: block })
      setKeymapMessage('代码仓视图已切换切片')
    }
    return
  }

  const focusedId = mapStore.focusedId
  const rootId = mapStore.document.root.id
  const target = focusedId ?? rootId
  const isSibling = picker.relation === 'sibling' && target !== rootId
  const node = isSibling
    ? mapStore.addSibling(target, slice?.name ?? '代码仓视图')
    : mapStore.addChild(target, slice?.name ?? '代码仓视图')
  if (node) {
    node.data = { ...(node.data || {}), codeView: { codeId: payload.codeId }, codeBlock: block }
  }
  setKeymapMessage(`已插入代码仓视图（${isSibling ? '并列' : '子级'}），选中后可定位源文件`)
}

/** CodeBlock View 一键定位：宿主 showTextDocument 打开源文件并选中行区间（只读） */
function handleCodeLocate(node: MindMapNode) {
  const block = codeSlices.byId(node.data?.codeView?.codeId ?? '')
  if (!block) return
  const endLine = block.startLine + Math.max(1, block.lines.length) - 1
  openSourceFileInEditor(block.path, block.startLine, endLine).catch(() => {
    setKeymapMessage('定位失败：源文件不在 Vault 内或宿主不支持')
  })
}

/** CodeBlock View 刷新：经宿主只读重读源文件，更新切片快照并重新物化 */
function handleCodeRefresh(node: MindMapNode) {
  const codeId = node.data?.codeView?.codeId
  if (!codeId) return
  void useCodeStore().refreshFromSource(codeId).then(ok => {
    setKeymapMessage(ok ? '切片已按源文件刷新' : '刷新失败：需要 VSCode 宿主且源文件存在')
  })
}

// ---------- 文摘视图（Excerpt View：文献摘录数据集的只读物化投影） ----------

const excerptPicker = ref<null | { mode: 'insert'; relation: 'sibling' | 'child' } | { mode: 'edit'; nodeId: string }>(null)

function openExcerptViewPicker(relation: 'sibling' | 'child') {
  const focusedId = mapStore.focusedId
  if (!focusedId) return
  mapStore.selectNode(focusedId)
  excerptPicker.value = { mode: 'insert', relation }
}

function handleExcerptViewPickerConfirm(payload: { excerptId: string }) {
  const picker = excerptPicker.value
  excerptPicker.value = null
  if (!picker) return
  const literatureStore = useLiteratureStore()
  const excerpt = literatureStore.byId(payload.excerptId)
  const materialized = materializeExcerpt(excerpt, payload.excerptId)

  if (picker.mode === 'edit') {
    const node = mapStore.findNode(picker.nodeId)
    if (node?.data) {
      mapStore.updateNodeData(node.id, { excerptView: { excerptId: payload.excerptId }, excerpt: materialized })
      setKeymapMessage('文摘视图已切换摘录')
    }
    return
  }

  const focusedId = mapStore.focusedId
  const rootId = mapStore.document.root.id
  const target = focusedId ?? rootId
  const isSibling = picker.relation === 'sibling' && target !== rootId
  const node = isSibling
    ? mapStore.addSibling(target, excerpt?.name ?? '文摘视图')
    : mapStore.addChild(target, excerpt?.name ?? '文摘视图')
  if (node) {
    node.data = { ...(node.data || {}), excerptView: { excerptId: payload.excerptId }, excerpt: materialized }
  }
  setKeymapMessage(`已插入文摘视图（${isSibling ? '并列' : '子级'}）`)
}

// ---------- 图视图 v3 预览页（[模拟]｜[定义] 双页签；与公式预览共用容器） ----------

const gvPreview = ref<{ nodeId: string; tab: 'sim' | 'def' } | null>(null)
const gvApis = new Map<string, GvPreviewApi>()

/** GraphViewNode 的 defineExpose 代理（按画布节点 id 登记；卸载时清） */
function setGvApiRef(nodeId: string, el: unknown) {
  if (el) gvApis.set(nodeId, el as GvPreviewApi)
  else gvApis.delete(nodeId)
}

function gvApiFor(nodeId: string): GvPreviewApi | null {
  return gvApis.get(nodeId) ?? null
}

/** 当前唯一选中的图视图节点（focused 优先；多选不算） */
const selectedGraphViewNode = computed<MindMapNode | null>(() => {
  const focused = mapStore.focusedId ? mapStore.findNode(mapStore.focusedId) : null
  if (focused && isGraphViewNode(focused)) return focused
  if (mapStore.selectedIds.length === 1) {
    const only = mapStore.findNode(mapStore.selectedIds[0])
    if (only && isGraphViewNode(only)) return only
  }
  return null
})

function graphNameOf(node: MindMapNode): string {
  const gv = node.data?.graphView
  if (!gv) return ''
  return useGraphStore().byId(gv.graphId)?.name ?? ''
}

/** 预览页 [定义] 初始文本：有 definition 用之；无则从旧式结构化字段合成默认 YAML */
function previewDefinitionOf(node: MindMapNode): string {
  const gv = node.data?.graphView
  if (!gv) return ''
  if (gv.definition?.trim()) return gv.definition
  return defaultDefinitionYaml({ graphName: graphNameOf(node), nodeIds: gv.nodeIds })
}

/** v3 定义写回：合法 YAML 才到达这里（面板侧已防抖 + 校验） */
function handleGraphDefinition(nodeId: string, text: string) {
  const node = mapStore.findNode(nodeId)
  const gv = node?.data?.graphView
  if (!node || !gv) return
  if ((gv.definition ?? '') === text) return
  mapStore.updateNodeData(nodeId, { graphView: { ...gv, definition: text } })
}

// 选中变化 → 预览页跟随（选中图视图节点即出现；Esc 关，直到选中变化）
watch(
  () => selectedGraphViewNode.value?.id ?? null,
  (id) => {
    if (!id) { closeGvPreview(); return }
    if (gvPreview.value?.nodeId !== id) {
      if (editSession.kind === 'graph-yaml') editSession.commitSession('graph-yaml')
      gvPreview.value = { nodeId: id, tab: 'sim' }
    }
  },
)

function closeGvPreview() {
  if (editSession.kind === 'graph-yaml') {
    editSession.commitSession('graph-yaml')
  }
  gvPreview.value = null
}

/** 数据集加载完成后（或换文档后），把视图节点的渲染缓存物化一遍 */
function syncViewNodes() {
  let changed = syncDocumentViewNodes(mapStore.document, useDatasetStore().datasetsById())
  changed += syncDocumentCodeViews(mapStore.document, useCodeStore().slicesById())
  changed += syncDocumentExcerptViews(mapStore.document, useLiteratureStore().excerptsById())
  if (changed > 0) mapStore.document.updatedAt = Date.now()
}

function openDatasetManager() {
  window.dispatchEvent(new CustomEvent('onelook:toggle-panel', { detail: 'datasets' }))
}

/**
 * 统一节点编辑入口（双击 / Space / F2 / 右键菜单 / Unikeys 共用）：
 * - 先提交上一个活跃编辑会话，保证单会话互斥且不丢内容；
 * - 视图节点（graphView / tableView / codeView / excerptView）按类型进入各自交互/选取器，
 *   严禁对只读物化视图强开普通文本编辑框。
 */
function openNodeEditOrPicker(node: MindMapNode | null | undefined) {
  if (!node || isPinned(node)) return
  const wasGraphEditing = graphEditNodeId.value === node.id
  editSession.commitSession()
  mapStore.selectNode(node.id)

  if (hasQueryPanel(node)) {
    const query = nodeQuery(node)
    if (query?.source === 'algorithms') queryPicker.value = {target:node.id,initial:query}
    else if (query?.source === 'graph') graphPicker.value = {mode:'edit',nodeId:node.id}
    else if (query?.source === 'table') viewPicker.value = {mode:'edit',nodeId:node.id}
    else if (query?.source === 'inline') switchQuery(node.id,'table')
    return
  }
  // 图视图：切换图编辑态（点空白建点/点两点连线/拖节点）
  if (node.data?.graphView) {
    if (!wasGraphEditing) enterGraphEdit(node.id)
    return
  }
  // 表视图：编辑行/列选取（数据在数据库里改），不进单元格或文本编辑
  if (node.data?.tableView) {
    viewPicker.value = { mode: 'edit', nodeId: node.id }
    return
  }
  // 代码仓视图：切换切片（数据在数据集里改），不进文本编辑
  if (node.data?.codeView) {
    codePicker.value = { mode: 'edit', nodeId: node.id }
    return
  }
  // 文摘视图：切换摘录，不进文本编辑
  if (node.data?.excerptView) {
    excerptPicker.value = { mode: 'edit', nodeId: node.id }
    return
  }
  // 多态指针视图：打开指针绑定编辑弹窗，不进普通文本编辑
  if (isPointerRefNode(node)) {
    pointerBindNodeId.value = node.id
    return
  }
  editingNodeId.value = node.id
}

function handleNodeDblClick(node: LayoutNode) {
  openNodeEditOrPicker(node.node)
}

function getInternalReference(node: LayoutNode): string | undefined {
  const href = node.node.data?.hyperlink
  return href && isInternalReference(href) ? href : undefined
}

async function handleOpenReference(node: LayoutNode) {
  const href = getInternalReference(node)
  if (!href) return

  const result = await openInternalReference(href, mapStore)
  if (result !== 'ok') {
    window.alert(
      result === 'missing-document'
        ? '目标导图尚未导入到当前浏览器。请先导入被绑定的 .um 或 .olook 文件。'
        : '绑定无效或目标节点不存在。',
    )
  }
}

function handleToggleExpand(node: LayoutNode) {
  mapStore.toggleExpand(node.id)
}

function handleNodeMouseDown(node: LayoutNode, event: MouseEvent) {
  if (editingNodeId.value) return
  if (event.button !== 0) return
  const targetEl = event.target instanceof Element ? event.target : null
  if (!targetEl?.closest('input, textarea, select, [contenteditable], button, a')) {
    focusCanvasSurface(event.target)
  }
  
  isDraggingNode.value = true
  draggingNodeId.value = node.id
  dragNodeStartX.value = event.clientX
  dragNodeStartY.value = event.clientY
  dragNodeInitialX.value = node.x
  dragNodeInitialY.value = node.y
  dragMoved.value = false
  dragCursorX.value = node.x
  dragCursorY.value = node.y
  dropTargetId.value = null
  dropInsertIndex.value = -1
  dropInsertMode.value = 'child'
  
  mapStore.selectNode(node.id)
}

function handleNodeContextMenu(node: LayoutNode, event: MouseEvent) {
  mapStore.selectNode(node.id)
  contextMenuRef.value?.open(event.clientX, event.clientY, node.id)
}

const iconEmojiMap: Record<string, string> = {
  'priority-1': '🔴',
  'priority-2': '🟠',
  'priority-3': '🟡',
  check: '✅',
  cross: '❌',
  warning: '⚠️',

  star: '⭐',
  flag: '🚩',
  fire: '🔥',
  idea: '💡',
  question: '❓',
  heart: '❤️',

  calendar: '📅',
  time: '⏰',
  person: '👤',
  group: '👥',
  link: '🔗',
  attach: '📎',
  chart: '📊',
  money: '💰',
  search: '🔍',
  lock: '🔒',
  tool: '🛠️',
  bug: '🐛',
}

function getIconEmoji(icon: string): string {
  return iconEmojiMap[icon] || ''
}

function getNodeRadius(node: LayoutNode): number {
  if (isEdgeTypeNode(node.node)) {
    return node.height / 2
  }
  const shape = node.node.style?.shape || 'rect'
  switch (shape) {
    case 'round': return Math.min(node.width, node.height) / 2
    case 'ellipse': return Math.min(node.width, node.height) / 2
    case 'diamond': return 0
    default: return node.node.parentId ? 6 : 8
  }
}

function getNodeTypeBadge(node: MindMapNode): { label: string; width: number; color?: string } | null {
  const name = getTypeBadgeLabel(node, typeCatalog.value)
  if (!name) return null
  const label = entityRender(node)?.issue ? '⚠ ' + name : name
  let textW = 0
  for (const ch of label) {
    textW += /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch) ? 10 : 6
  }
  return {
    label,
    width: Math.max(30, Math.ceil(textW + 12)),
    color: getTypeBadgeColor(node, typeCatalog.value),
  }
}

// ---------- Wave 1 增量类型化编辑（Block -> EdgeType -> Block + Sorry 边） ----------

const typePicker = ref<{
  mode: 'assign-type' | 'pick-edge-slot'
  nodeId: string
  x: number
  y: number
} | null>(null)

const typePickerTargetNode = computed(() =>
  typePicker.value ? mapStore.findNode(typePicker.value.nodeId) : null,
)

const typePickerEdgeChoices = computed<EdgeSlotChoice[]>(() => {
  if (!typePicker.value || typePicker.value.mode !== 'pick-edge-slot') return []
  const node = typePickerTargetNode.value
  return node ? getEdgeSlotChoices(node, typeCatalog.value) : []
})

const typePickerCurrentTypeId = computed(() =>
  typePickerTargetNode.value?.data?.typeId,
)

const typePickerNodeLabel = computed(() =>
  typePickerTargetNode.value?.text ?? '',
)

function getNodeScreenAnchor(nodeId: string): { x: number; y: number } {
  const rect = svgRef.value?.getBoundingClientRect()
  const layout = layoutNodes.value.find(n => n.id === nodeId)
  if (rect && layout) {
    const cx = rect.left + panX.value + layout.x * scale.value
    const cy = rect.top + panY.value + layout.y * scale.value
    return {
      x: cx + (layout.width / 2) * scale.value + 12,
      y: cy - 16,
    }
  }
  return {
    x: (rect?.left ?? 0) + (rect?.width ?? 600) / 2 - 120,
    y: (rect?.top ?? 0) + (rect?.height ?? 400) / 2 - 80,
  }
}

const displayTargetId = ref<string | null>(null)
const displayTarget = computed(() => displayTargetId.value ? mapStore.findNode(displayTargetId.value) : null)
watch(() => mapStore.document.id, () => { displayTargetId.value = null })

function openDisplayPicker(nodeId: string) {
  if (!canChooseDisplay(mapStore.findNode(nodeId))) return
  mapStore.selectNode(nodeId)
  displayTargetId.value = nodeId
}

function applyDisplay(id: string) {
  const node = displayTarget.value
  displayTargetId.value = null
  if (!node || !canChooseDisplay(node) || (node.data?.entityView?.id ?? '') === id) return
  mapStore.updateNodeData(node.id, { entityView: id ? {id} : undefined })
}

function openAssignTypePicker(nodeId: string) {
  if (!nodeId || !mapStore.findNode(nodeId) || requiresDetach(nodeId)) return
  void refreshTypeCatalog()
  const pos = getNodeScreenAnchor(nodeId)
  typePicker.value = { mode: 'assign-type', nodeId, x: pos.x, y: pos.y }
}

function openEdgeSlotPicker(parentBlockId: string) {
  if (!parentBlockId || !mapStore.findNode(parentBlockId)) return
  const pos = getNodeScreenAnchor(parentBlockId)
  typePicker.value = { mode: 'pick-edge-slot', nodeId: parentBlockId, x: pos.x, y: pos.y }
}

const showEmptyEdgeToggle = computed(() =>
  mapStore.hideEmptyEdgeTypes || hasAnyEdgeTypeNode(mapStore.document.root),
)

interface TypedConfirmRequest {
  action: 'assign' | 'untype'
  nodeId: string
  nodeText: string
  affectedCount: number
  threshold: number
  schema?: UnionTypeSchema
}

const typedConfirm = ref<TypedConfirmRequest | null>(null)
const typedConfirmRef = ref<HTMLElement | null>(null)
let typedConfirmModalToken: number | null = null

function releaseTypedConfirmModal() {
  if (typedConfirmModalToken !== null) {
    const token = typedConfirmModalToken
    typedConfirmModalToken = null
    endSession('modal', token)
  }
}

function openTypedConfirm(req: TypedConfirmRequest) {
  releaseTypedConfirmModal()
  typedConfirm.value = req
  typedConfirmModalToken = beginSession(
    { kind: 'modal', targetId: 'typed-confirm', source: 'MindMapCanvas' },
    { cancel: cancelTypedConfirm },
  )
  void nextTick(() => {
    typedConfirmRef.value?.focus?.()
  })
}

function cancelTypedConfirm() {
  typedConfirm.value = null
  releaseTypedConfirmModal()
  void nextTick(() => {
    const canvas = document.querySelector('.mindmap-canvas') as HTMLElement | null
    canvas?.focus?.({ preventScroll: true })
  })
}

function getTypedConfirmThreshold(): number {
  const configured = vscodeHostSettings.value?.typedConfirmNodeThreshold
  return typeof configured === 'number' && Number.isFinite(configured) && configured >= 1
    ? Math.floor(configured)
    : DEFAULT_TYPED_CONFIRM_NODE_THRESHOLD
}

function executeAssignNodeType(targetId: string, schema: UnionTypeSchema) {
  const res = mapStore.assignNodeType(targetId, schema)
  if (!res) return
  const msg = res.wrappedCount > 0
    ? `已赋予类型「${schema.name}」（${res.wrappedCount} 个已有子节点已包入 Sorry）`
    : `已赋予类型「${schema.name}」`
  setKeymapMessage(msg)
}

function handleSelectNodeType(schema: UnionTypeSchema) {
  const targetId = typePicker.value?.nodeId
  typePicker.value = null
  if (!targetId) return
  const node = mapStore.findNode(targetId)
  if (!node) return
  const threshold = getTypedConfirmThreshold()
  if (needsTypedOperationConfirm(node, threshold)) {
    openTypedConfirm({
      action: 'assign',
      nodeId: targetId,
      nodeText: node.text,
      affectedCount: countAffectedSubtreeNodes(node),
      threshold,
      schema,
    })
    return
  }
  executeAssignNodeType(targetId, schema)
}

function handleManageNodeTypes() {
  typePicker.value = null
  const rawApi = (window as unknown as { __onelookVsCodeApi?: { postMessage(msg: unknown): void } }).__onelookVsCodeApi
  if (rawApi && typeof rawApi.postMessage === 'function') {
    rawApi.postMessage({ __onelookSidebarAction: true, action: 'edit-node-types' })
    return
  }
  pushUiState({ __hostAction: 'edit-node-types' })
}

function handleSelectEdgeSlot(choice: EdgeSlotChoice) {
  const parentBlockId = typePicker.value?.nodeId
  typePicker.value = null
  if (!parentBlockId) return
  const res = mapStore.addChildViaEdgeSlot(parentBlockId, choice, typeCatalog.value)
  if (!res) return
  setKeymapMessage(res.reusedEdge ? `已复用边「${choice.label}」并新增子块` : `已创建边「${choice.label}」与子块`)
}

function executeUntypeNode(nodeId: string) {
  const res = mapStore.untypeNode(nodeId)
  if (!res) return
  const msg = res.flattenedCount > 0
    ? `已去类型化（无损拍平 ${res.flattenedCount} 个边枢纽，提升 ${res.liftedCount} 个子节点）`
    : '已去类型化'
  setKeymapMessage(msg)
}

function handleUntypeNode(nodeId: string) {
  if (!nodeId || requiresDetach(nodeId)) return
  const node = mapStore.findNode(nodeId)
  if (!node) return
  const threshold = getTypedConfirmThreshold()
  if (needsTypedOperationConfirm(node, threshold)) {
    openTypedConfirm({
      action: 'untype',
      nodeId,
      nodeText: node.text,
      affectedCount: countAffectedSubtreeNodes(node),
      threshold,
    })
    return
  }
  executeUntypeNode(nodeId)
}

function confirmTypedOperation() {
  const pending = typedConfirm.value
  cancelTypedConfirm()
  if (!pending) return
  if (pending.action === 'assign' && pending.schema) {
    executeAssignNodeType(pending.nodeId, pending.schema)
  } else if (pending.action === 'untype') {
    executeUntypeNode(pending.nodeId)
  }
}

function handleToggleNodeType(nodeId: string | undefined) {
  if (!nodeId) return
  const node = mapStore.findNode(nodeId)
  if (!node) return
  if (isEdgeTypeNode(node)) {
    setKeymapMessage('边类型枢纽节点不支持直接类型化')
    return
  }
  if (isTypedBlockNode(node)) {
    handleUntypeNode(node.id)
    return
  }
  openAssignTypePicker(node.id)
}

function handleToggleEmptyEdgeTypes() {
  const hidden = mapStore.toggleHideEmptyEdgeTypes()
  updateLayout()
  setKeymapMessage(hidden ? '已隐藏无连接的类型化边节点 (S 恢复)' : '已显示全部类型化边节点')
}

function handleTypedAddChild(nodeId: string) {
  const focusedNode = mapStore.findNode(nodeId)
  if (!focusedNode) return
  if (isTableNode(focusedNode)) {
    const target = layoutNodes.value.find(n => n.id === nodeId)
    const geo = target ? getTableGeometry(target.node) : null
    if (target && geo) {
      handleCellAddChild(target, Math.max(1, geo.rowCount - 1), 0)
      return
    }
  }
  const behavior = resolveTabBehavior(focusedNode)
  if (behavior === 'pick-edge-slot') {
    openEdgeSlotPicker(focusedNode.id)
    return
  }
  if (behavior === 'add-block-under-edge') {
    mapStore.addBlockUnderEdgeHub(focusedNode.id, typeCatalog.value)
    return
  }
  mapStore.addChild(nodeId)
}

function handleTypedAddSibling(nodeId: string) {
  const found = mapStore.findNodeWithParent(nodeId)
  if (!found) return
  const behavior = resolveEnterBehavior(found.node, found.parent)
  if (behavior === 'pick-edge-slot-on-parent' && found.parent) {
    openEdgeSlotPicker(found.parent.id)
    return
  }
  if (behavior === 'add-sibling-under-edge') {
    mapStore.addSiblingUnderEdgeHub(nodeId, typeCatalog.value)
    return
  }
  mapStore.addSibling(nodeId)
}

function getNodeStyle(node: LayoutNode): Record<string, string> {
  const style: Record<string, string> = {}
  if (node.node.style?.background) {
    style.fill = node.node.style.background
  }
  if (node.node.style?.borderColor) {
    style.stroke = node.node.style.borderColor
  } else if (mapStore.document.rainbowBranch && nodeBranchColors.value.has(node.id)) {
    style.stroke = nodeBranchColors.value.get(node.id)!
  }
  return style
}

function getTextStyle(node: LayoutNode): Record<string, string> {
  const style: Record<string, string> = {}
  if (node.node.style?.color) {
    style.fill = node.node.style.color
    style.color = node.node.style.color
  }
  if (node.node.style?.fontSize) {
    style.fontSize = `${node.node.style.fontSize}px`
  }
  if (node.node.style?.fontWeight === 'bold') {
    style.fontWeight = 'bold'
  }
  return style
}

function getRichContentStyle(node: LayoutNode): Record<string, string> {
  const style = getTextStyle(node)
  const { paddingX, paddingY, imageTextGap } = getNodeContentSpacing(node.node.style?.fontSize)
  style['--node-content-pad-x'] = `${paddingX}px`
  style['--node-content-pad-y'] = `${paddingY}px`
  style['--node-content-gap'] = `${imageTextGap}px`
  return style
}

function hasMarkdownFormat(text: string): boolean {
  if (!text) return false
  return /\*|`|\$|~~|\[.*\]\(|^#|\n/.test(text)
}

function hasNodePhoto(node: LayoutNode): boolean {
  const image = node.node.data?.image
  return typeof image === 'string' && image.trim().length > 0
}

function hasNodeText(node: LayoutNode): boolean {
  return typeof node.node.text === 'string' && node.node.text.trim().length > 0
}

function getNodeImageStyle(node: LayoutNode): Record<string, string> {
  const imageWidth = normalizeNodeImageWidth(node.node.data?.imageWidth)
  const imageHeight = estimateNodeImageHeight(imageWidth, node.node.data?.imageAspectRatio)
  return {
    width: `${imageWidth}px`,
    maxWidth: '100%',
    maxHeight: `${imageHeight}px`,
  }
}

function shouldRenderRichContent(node: LayoutNode): boolean {
  // 长文本（估宽超框）也走 foreignObject 分支：SVG <text> 不会换行会溢出
  return hasMarkdownFormat(node.node.text) || hasNodePhoto(node) || willTextWrap(node.node.text)
}

function scrollFormula(event: WheelEvent) {
  const el = event.currentTarget as HTMLElement
  if (!event.ctrlKey && (el.scrollHeight > el.clientHeight || el.scrollWidth > el.clientWidth)
      && getComputedStyle(el).overflow === 'auto') {
    event.stopPropagation()
  }
}

function getRenderedMarkdown(text: string): string {
  return renderMarkdown(text, { mathOutput: nodeLatexOutput })
}

function getExpandBtnX(node: LayoutNode): number {
  if (!node.node.parentId) {
    return node.width / 2 + 8
  }
  const rootNode = layoutNodes.value.find(n => !n.node.parentId)
  if (rootNode && node.x < rootNode.x) {
    return -node.width / 2 - 8
  }
  return node.width / 2 + 8
}

function handleContextEdit(nodeId: string) {
  openNodeEditOrPicker(mapStore.findNode(nodeId))
}

function handleEditSave(text: string) {
  if (editingNodeId.value) {
    mapStore.updateNodeText(editingNodeId.value, text)
  }
  editingNodeId.value = null
  lastEditClosedAt.value = Date.now()
}

function handleEditCancel() {
  editingNodeId.value = null
  lastEditClosedAt.value = Date.now()
}

// ---------- 表格节点：单元格编辑 / 锚点子节点 / 行列增删 ----------

const cellEditInputRef = ref<HTMLInputElement | null>(null)
const cellEdit = ref<{ tableId: string; row: number; col: number; x: number; y: number; value: string } | null>(null)
let cellSessionToken: number | null = null

function anchorCount(node: MindMapNode, row: number, col: number): number {
  return node.children.filter(child => {
    const a = getCellAnchor(child)
    return a !== null && a.row === row && a.col === col
  }).length
}

function startCellEdit(node: LayoutNode, row: number, col: number) {
  // 表视图只读：单元格编辑走数据库
  if (node.node.data?.tableView || isPinned(node.node)) return
  const geo = getTableGeometry(node.node)
  const table = node.node.data?.table
  if (!geo || !table) return
  const targetKey = `${node.id}:${row}:${col}`
  cellSessionToken = beginSession(
    { kind: 'table-cell', targetId: targetKey, source: 'MindMapCanvas' },
    { commit: commitCellEdit, cancel: cancelCellEdit },
  )
  const rect = geo.cellRect(row, col)
  const absX = node.x + rect.x + rect.width / 2 - geo.width / 2
  const absY = node.y + rect.y + rect.height / 2 - geo.height / 2
  const value = row === 0 ? (table.header[col] ?? '') : (table.rows[row - 1]?.[col] ?? '')
  cellEdit.value = {
    tableId: node.id,
    row,
    col,
    x: absX * scale.value + panX.value,
    y: absY * scale.value + panY.value,
    value,
  }
  nextTick(() => cellEditInputRef.value?.focus())
}

function handleCellEditKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  if (event.key === 'Enter') {
    event.preventDefault()
    event.stopPropagation()
    commitCellEdit()
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    cancelCellEdit()
    return
  }
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
    return
  }
  event.stopPropagation()
}

function cancelCellEdit() {
  if (!cellEdit.value) return
  cellEdit.value = null
  const token = cellSessionToken
  cellSessionToken = null
  if (token !== null) endSession('table-cell', token)
  lastEditClosedAt.value = Date.now()
}

function commitCellEdit() {
  const edit = cellEdit.value
  if (!edit) return
  cellEdit.value = null
  const token = cellSessionToken
  cellSessionToken = null
  if (token !== null) endSession('table-cell', token)
  lastEditClosedAt.value = Date.now()
  const tableNode = mapStore.findNode(edit.tableId)
  const table = tableNode?.data?.table
  if (!table) return
  const value = edit.value.trim()
  const prev = edit.row === 0
    ? (table.header[edit.col] ?? '')
    : (table.rows[edit.row - 1]?.[edit.col] ?? '')
  if (prev === value) return
  mapStore.recordHistory()
  if (edit.row === 0) {
    table.header[edit.col] = value
  } else {
    const row = table.rows[edit.row - 1]
    if (row) row[edit.col] = value
  }
  mapStore.document.updatedAt = Date.now()
}

/** 在指定单元格挂一个子节点（锚点 = 行列） */
function handleCellAddChild(node: LayoutNode, row: number, col: number) {
  editSession.commitSession()
  const child = mapStore.addChild(node.id, '新节点')
  if (child) {
    child.data = { ...(child.data || {}), cellAnchor: { row, col } }
    editingNodeId.value = child.id
  }
}

function addTableRow(node: LayoutNode) {
  const table = node.node.data?.table
  if (!table || isPinned(node.node)) return
  mapStore.recordHistory()
  table.rows.push(new Array(table.header.length).fill(''))
  table.cellTypes?.push(new Array(table.header.length).fill(null))
  mapStore.document.updatedAt = Date.now()
}

function addTableCol(node: LayoutNode) {
  const table = node.node.data?.table
  if (!table || isPinned(node.node)) return
  mapStore.recordHistory()
  table.header.push('')
  for (const row of table.rows) row.push('')
  table.cellTypes?.forEach(row => row.push(null))
  mapStore.document.updatedAt = Date.now()
}

function removeTableRow(node: LayoutNode) {
  const table = node.node.data?.table
  if (!table || table.rows.length === 0 || isPinned(node.node)) return
  mapStore.recordHistory()
  table.rows.pop()
  table.cellTypes?.pop()
  mapStore.document.updatedAt = Date.now()
  const geo = getTableGeometry(node.node)
  if (geo) clampCellAnchors(node.node.children, geo.rowCount, geo.colCount)
}

function removeTableCol(node: LayoutNode) {
  const table = node.node.data?.table
  if (!table || table.header.length <= 1 || isPinned(node.node)) return
  mapStore.recordHistory()
  table.header.pop()
  for (const row of table.rows) row.pop()
  table.cellTypes?.forEach(row => row.pop())
  mapStore.document.updatedAt = Date.now()
  const geo = getTableGeometry(node.node)
  if (geo) clampCellAnchors(node.node.children, geo.rowCount, geo.colCount)
}

// ---------- 代码块节点 ----------

// lang 模式：聚焦代码节点的语言标记行，编辑代码正文与调整语言互不干扰
const langNodeId = ref<string | null>(null)
let langSessionToken: number | null = null
const langInputRef = ref<HTMLInputElement | null>(null)
// v-for 里的 ref 不能直接绑定字符串，用函数 ref 确保 langInputRef 是单个元素
function setLangInputRef(el: unknown) {
  langInputRef.value = (el as HTMLInputElement | null) ?? null
}
const langQueryInput = ref('')

function langCandidates(query: string) {
  const q = (query || '').trim().toLowerCase()
  return enabledLanguages.value
    .map(lang => ({ ...lang, score: q ? scoreLanguage(lang, q) : 0 }))
    .filter(lang => Number.isFinite(lang.score))
    .sort((a, b) => a.score - b.score)
}

const currentLangCandidate = computed(() => langCandidates(langQueryInput.value)[0] || null)

function enterLangMode(nodeId: string) {
  const node = mapStore.findNode(nodeId)
  if (!node?.data?.code || isPinned(node)) return
  langSessionToken = beginSession(
    { kind: 'code-lang', targetId: nodeId, source: 'MindMapCanvas' },
    { commit: () => commitLangMode(false), cancel: () => exitLangMode(false) },
  )
  langNodeId.value = nodeId
  langQueryInput.value = ''
  mapStore.selectNode(nodeId)
  setKeymapMessage(`LANG：输入语言名，Enter 保存 / Esc 取消`)
  // DOM 更新后再聚焦；nextTick 此时输入框可能尚未渲染，用 watch 兜底
  nextTick(() => focusLangInput())
}

// 输入框渲染完成后自动聚焦（enterLangMode 的 nextTick 可能早于 DOM 插入）
watch(langNodeId, (id) => {
  if (id) nextTick(() => focusLangInput())
})

function focusLangInput() {
  const input = langInputRef.value
  if (!input) return
  input.focus()
  // 仅当选中节点仍是 LANG 节点时全选，避免打断用户已输入的内容
  if (!langQueryInput.value) input.select()
}

function exitLangMode(_saved: boolean) {
  langNodeId.value = null
  langQueryInput.value = ''
  const token = langSessionToken
  langSessionToken = null
  if (token !== null) endSession('code-lang', token)
}

function commitLangMode(applyWhenEmpty = true) {
  if (!langNodeId.value) return
  const shouldApply = applyWhenEmpty || langQueryInput.value.trim().length > 0
  const nextLang = shouldApply ? currentLangCandidate.value : null
  if (nextLang) {
    const node = mapStore.findNode(langNodeId.value)
    if (node?.data?.code) {
      mapStore.updateNodeData(node.id, { code: { ...node.data.code, language: nextLang.value } })
      mapStore.rememberCodeLanguage(nextLang.value)
      setKeymapMessage(`语言：${nextLang.label}`)
    }
  }
  exitLangMode(Boolean(nextLang))
}

function handleLangBlur() {
  commitLangMode(false)
}

/** lang 输入框的键盘：Enter/Tab 保存，Esc 取消；其余交回输入框 */
function handleLangInputKeydown(event: KeyboardEvent) {
  if (isImeComposing(event)) return
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
    return
  }
  event.stopPropagation()
  const token = keyToken(event)
  if (token === 'Enter' || token === 'Tab') {
    event.preventDefault()
    commitLangMode(true)
  } else if (token === 'Escape') {
    event.preventDefault()
    exitLangMode(false)
  }
  // 其它键（字符、Backspace、方向键）由输入框自身处理，事件不再冒泡到画布
}

function hasCodeTitle(node: MindMapNode): boolean {
  return node.data?.codeFence !== undefined || node.data?.codeBlock?.path === '<inline>'
}

function handleCodeLanguage(language: string) {
  const node = editingNode.value?.node
  if (node?.data?.code) {
    // 走 store 更新以便进入撤销历史；同时更新本文档的默认语言（惰性继承）
    mapStore.updateNodeData(node.id, {
      code: { ...node.data.code, language },
    })
    mapStore.rememberCodeLanguage(language)
  }
}

// 打开代码块编辑也视为一次语言选择：块 A 在写 rust，紧随其后新建的块默认 rust
watch(() => editingNodeId.value, (id) => {
  if (!id) return
  const lang = mapStore.findNode(id)?.data?.code?.language
  if (lang) mapStore.rememberCodeLanguage(lang)
})

function handleSummaryClick(summary: SummaryData) {
  const nodeId = summary.id.replace('summary-', '')
  const node = mapStore.findNode(nodeId)
  if (node) {
    const newText = prompt('编辑概要文本:', summary.text)
    if (newText !== null && newText.trim()) {
      mapStore.setSummary(nodeId, newText.trim(), 0, node.children.length - 1)
    }
  }
}

function handleMouseDown(event: MouseEvent) {
  if (editingNodeId.value) return
  const target = event.target as Element
  if (target?.closest('.node')) return
  if (target?.closest('.summary')) return
  focusCanvasSurface(event.target)
  if (!svgRef.value) return
  const rect = svgRef.value.getBoundingClientRect()
  if (!rect) return

  const action = resolveCanvasDragAction(event)
  if (action === 'box-select') {
    event.preventDefault()
    cancelFocusPanAnimation()
    boxSelectAdditive.value = event.shiftKey || event.metaKey || event.ctrlKey
    if (!boxSelectAdditive.value) {
      mapStore.clearSelection()
    }
    isBoxSelecting.value = true
    const x = (event.clientX - rect.left - panX.value) / scale.value
    const y = (event.clientY - rect.top - panY.value) / scale.value
    boxSelectStart.value = { x, y }
    boxSelectEnd.value = { x, y }
  } else if (action === 'pan') {
    if (event.button === 1 || event.button === 2) {
      event.preventDefault()
    }
    cancelFocusPanAnimation()
    isDragging.value = true
    dragStartX.value = event.clientX
    dragStartY.value = event.clientY
    panStartX.value = panX.value
    panStartY.value = panY.value
  }
}

function handleMouseMove(event: MouseEvent) {
  if (isDragging.value) {
    const dx = event.clientX - dragStartX.value
    const dy = event.clientY - dragStartY.value
    panX.value = panStartX.value + dx
    panY.value = panStartY.value + dy
    return
  }
  
  if (isBoxSelecting.value) {
    const rect = svgRef.value?.getBoundingClientRect()
    if (rect) {
      const x = (event.clientX - rect.left - panX.value) / scale.value
      const y = (event.clientY - rect.top - panY.value) / scale.value
      boxSelectEnd.value = { x, y }
    }
    return
  }
  
  if (isDraggingNode.value && draggingNodeId.value) {
    const dx = event.clientX - dragNodeStartX.value
    const dy = event.clientY - dragNodeStartY.value
    
    if (dragMoved.value || Math.abs(dx) > 5 || Math.abs(dy) > 5) {
      dragMoved.value = true
      const rect = svgRef.value?.getBoundingClientRect()
      if (rect) {
        const mouseX = (event.clientX - rect.left - panX.value) / scale.value
        const mouseY = (event.clientY - rect.top - panY.value) / scale.value
        dragCursorX.value = mouseX
        dragCursorY.value = mouseY

        const descendantIds = new Set<string>()
        const dragRoot = mapStore.findNode(draggingNodeId.value)
        if (dragRoot) {
          const stack = [...dragRoot.children]
          while (stack.length > 0) {
            const cur = stack.pop()!
            descendantIds.add(cur.id)
            for (const ch of cur.children) stack.push(ch)
          }
        }

        const snapMargin = Math.max(44, 52 / Math.max(scale.value, 0.4))
        const candidates = layoutNodes.value.map(n => ({
          id: n.id,
          parentId: n.node.parentId ?? null,
          x: n.x,
          y: n.y,
          width: n.width,
          height: n.height,
        }))

        const result = resolveDragDropTarget({
          mouseX,
          mouseY,
          draggingNodeId: draggingNodeId.value,
          candidates,
          isDescendant: (candidateId) => descendantIds.has(candidateId),
          snapMargin,
        })

        dropTargetId.value = result?.targetId ?? null

        if (result && result.mode !== 'child') {
          const targetNode = mapStore.findNode(result.targetId)
          if (targetNode && targetNode.parentId) {
            const parent = mapStore.findNode(targetNode.parentId)
            const idx = parent ? parent.children.findIndex(c => c.id === result.targetId) : -1
            if (parent && idx !== -1) {
              dropInsertIndex.value = result.mode === 'before' ? idx : idx + 1
              dropInsertMode.value = result.mode
            } else {
              dropInsertIndex.value = -1
              dropInsertMode.value = 'child'
            }
          } else {
            dropInsertIndex.value = -1
            dropInsertMode.value = 'child'
          }
        } else {
          dropInsertIndex.value = -1
          dropInsertMode.value = 'child'
        }
      }
    }
  }
}

function handleMouseUp(event: MouseEvent) {
  if (!isDraggingNode.value && !isBoxSelecting.value && !isDragging.value) {
    return
  }

  if (isDraggingNode.value && draggingNodeId.value) {
    const dx = event.clientX - dragNodeStartX.value
    const dy = event.clientY - dragNodeStartY.value
    
    if (dragMoved.value && dropTargetId.value && draggingNodeId.value !== dropTargetId.value) {
      const targetNode = mapStore.findNode(dropTargetId.value)
      
      if (dropInsertMode.value === 'child') {
        mapStore.moveNode(draggingNodeId.value, dropTargetId.value)
      } else if (targetNode && targetNode.parentId) {
        mapStore.moveNode(draggingNodeId.value, targetNode.parentId, dropInsertIndex.value)
      }
    } else if (dragMoved.value && (Math.abs(dx) > 10 || Math.abs(dy) > 10)) {
      // 默认保持标准布局约束；仅当按住 Alt 明确请求自由定位且非自动布局节点时才写入自由坐标
      if (shouldAllowFreePositionDrop(event)) {
        const dragNode = mapStore.findNode(draggingNodeId.value)
        if (dragNode && !hasAutoLayoutOnly(dragNode)) {
          const newX = dragNodeInitialX.value + dx / scale.value
          const newY = dragNodeInitialY.value + dy / scale.value
          mapStore.updateNodePosition(draggingNodeId.value, newX, newY)
        }
      }
    }
  }
  
  if (isBoxSelecting.value) {
    const box = computeSelectionBox(boxSelectStart.value, boxSelectEnd.value)

    if (box.hasDragArea) {
      suppressFocusPan = true
      try {
        for (const node of layoutNodes.value) {
          if (isNodeIntersectingBox(node, box) && !mapStore.selectedIds.includes(node.id)) {
            mapStore.selectNode(node.id, true)
          }
        }
      } finally {
        void nextTick(() => {
          suppressFocusPan = false
        })
      }
    }
    
    isBoxSelecting.value = false
    boxSelectAdditive.value = false
  }
  
  isDragging.value = false
  resetNodeDragState()
}

function handleWheel(event: WheelEvent) {
  event.preventDefault()
  const delta = event.deltaY > 0 ? -10 : 10
  mapStore.setZoom(mapStore.zoom + delta)
}

// ---------- 可变快捷键：模式化分发（layout / node） ----------

const observeMatcher = computed(() => buildMatcher('observe'))
const layoutMatcher = computed(() => buildMatcher('layout'))

const pendingKeys = ref<string[]>([])
let pendingTimer: number | null = null

const layoutHints = computed(() => sequenceHints(layoutMatcher.value, pendingKeys.value))
const observeHints = computed(() => sequenceHints(observeMatcher.value, pendingKeys.value))

function syncKeyboardStatus() {
  const inLang = editSession.kind === 'code-lang' || !!langNodeId.value
  // keyboardStatus.mode 直接由统一 EditSession 派生：凡文本编辑态均为 'editing'
  const inEditing = editSession.isTextEditing
  if (unikeysActive()) {
    // 自定义模式：模式 id + FSM 状态提示（编辑中仍显示 editing）
    keyboardStatus.mode = inEditing ? 'editing' : (unikeysState.activeModeId ?? 'layout')
    keyboardStatus.pendingKeys = inLang ? ['LANG'] : [unikeysState.activeStateId ?? '']
    keyboardStatus.hints = inLang ? keyboardStatus.hints : unikeysState.hints
  } else {
    keyboardStatus.mode = inEditing ? 'editing' : (mapStore.focusedId ? 'layout' : 'observe')
    keyboardStatus.pendingKeys = inLang ? ['LANG'] : [...pendingKeys.value]
    keyboardStatus.hints = inLang
      ? [
          { key: '↑/↓', label: '切换语言' },
          { key: 'Enter', label: '保存语言并返回布局' },
          { key: 'Esc', label: '取消并返回布局' },
          { key: 'Space/F2', label: '编辑代码' },
        ]
      : keyboardStatus.mode === 'layout'
        ? layoutHints.value
        : observeHints.value
  }
  keyboardStatus.treeSelection = null
}

// 自定义模式提示 / 状态变化 → 状态栏即时刷新
watch(() => [unikeysState.activeModeId, unikeysState.activeStateId, unikeysState.hints], syncKeyboardStatus)

watch(
  [
    () => mapStore.focusedId,
    () => editSession.kind,
    () => editSession.isTextEditing,
    editingNodeId,
    langNodeId,
    layoutHints,
  ],
  syncKeyboardStatus,
  { immediate: true },
)

// 焦点清空（回观察模式）时同时退出活跃的自定义模式
watch(() => mapStore.focusedId, (id) => {
  if (!id && unikeysActive()) exitUnikeysActive('focus-lost')
})

watch(() => mapStore.document.id, () => {
  queryPicker.value = null
  sharedTargetId.value = null
  viewPicker.value = null
  graphPicker.value = null
  // 数据集是异步加载的全局库：文档打开时先同步一遍，加载完成后再由 store 兜底
  void useDatasetStore().load().then(syncViewNodes)
  void useGraphStore().load()
  void useCodeStore().load().then(syncViewNodes)
  void useLiteratureStore().load().then(syncViewNodes)
})

function clearPendingKeys() {
  pendingKeys.value = []
  if (pendingTimer) {
    clearTimeout(pendingTimer)
    pendingTimer = null
  }
  syncKeyboardStatus()
}

function extendPendingKeys(tokens: string[]) {
  pendingKeys.value = tokens
  if (pendingTimer) clearTimeout(pendingTimer)
  pendingTimer = window.setTimeout(clearPendingKeys, 2000)
  syncKeyboardStatus()
}

const CLIPBOARD_DEDUPE_MS = 120
const lastClipboardOp = { copy: 0, cut: 0, paste: 0 }

function isCanvasClipboardBypassed(op: 'copy' | 'cut' | 'paste', target?: EventTarget | null): boolean {
  const hasDomTextSelection = (window.getSelection()?.toString().length ?? 0) > 0
  return shouldBypassCanvasClipboard({
    isEditingNode: editingNodeId.value !== null || editSession.isBlockingCanvasShortcuts,
    activeElementIsTextInput: isDomTextInput(target) || isDomTextInput(document.activeElement),
    hasDomTextSelection,
    op,
  })
}

function resolveSelectedNodesForClipboard(): MindMapNode[] {
  const selectedIds = mapStore.selectedIds
  if (selectedIds.length > 1) {
    const selectedSet = new Set(selectedIds)
    const topLevel: MindMapNode[] = []
    for (const id of selectedIds) {
      const node = mapStore.findNode(id)
      if (!node) continue
      let hasSelectedAncestor = false
      let parentId = node.parentId
      while (parentId) {
        if (selectedSet.has(parentId)) {
          hasSelectedAncestor = true
          break
        }
        parentId = mapStore.findNode(parentId)?.parentId
      }
      if (!hasSelectedAncestor) {
        topLevel.push(node)
      }
    }
    if (topLevel.length > 0) return topLevel
  }

  const primaryId = mapStore.focusedId || selectedIds[0]
  if (!primaryId) return []
  const node = mapStore.findNode(primaryId)
  return node ? [node] : []
}

function performNodeCopy(clipboardData: DataTransfer | null): boolean {
  const nodes = resolveSelectedNodesForClipboard()
  if (nodes.length === 0) return false

  lastClipboardOp.copy = Date.now()
  mapStore.copyNode(nodes[0].id)
  const serialized = serializeNodesForClipboard(nodes)
  if (clipboardData) {
    clipboardData.setData(UNIMAP_CLIPBOARD_MIME, serialized.mimeJson)
    clipboardData.setData('text/plain', serialized.plainText)
  }

  const label = nodes.length === 1
    ? `已复制节点「${nodes[0].text}」`
    : `已复制 ${nodes.length} 个节点`
  setKeymapMessage(label)
  return true
}

function performNodeCut(clipboardData: DataTransfer | null): boolean {
  const nodes = resolveSelectedNodesForClipboard()
  if (nodes.length === 0) return false

  const cuttable = nodes.filter(node => Boolean(node.parentId))
  if (cuttable.length === 0) {
    setKeymapMessage('根节点不能剪切')
    return false
  }

  lastClipboardOp.cut = Date.now()
  mapStore.copyNode(cuttable[0].id)
  const serialized = serializeNodesForClipboard(cuttable)
  if (clipboardData) {
    clipboardData.setData(UNIMAP_CLIPBOARD_MIME, serialized.mimeJson)
    clipboardData.setData('text/plain', serialized.plainText)
  }

  if (cuttable.length === 1) {
    mapStore.deleteNode(cuttable[0].id)
  } else {
    mapStore.deleteSelectedNodes()
  }

  const label = cuttable.length === 1
    ? `已剪切节点「${cuttable[0].text}」`
    : `已剪切 ${cuttable.length} 个节点`
  setKeymapMessage(label)
  return true
}

function performNodePaste(clipboardData: DataTransfer | null): boolean {
  const targetId = mapStore.focusedId || mapStore.selectedIds[0] || mapStore.document.root.id
  if (!targetId) return false

  const parsed = parseNodesFromClipboard(clipboardData)
  if (parsed?.kind === 'nodes') {
    const pasted = mapStore.pasteNodesData(targetId, parsed.nodes)
    if (pasted.length === 0) return false
    lastClipboardOp.paste = Date.now()
    setKeymapMessage(pasted.length > 1 ? `已粘贴 ${pasted.length} 个节点` : '已粘贴节点')
    return true
  }

  if (mapStore.clipboard) {
    const localPlainText = serializeNodesForClipboard([mapStore.clipboard]).plainText.trim()
    if (!parsed || (parsed.kind === 'text' && parsed.text === localPlainText)) {
      const pasted = mapStore.pasteNode(targetId)
      if (!pasted) return false
      lastClipboardOp.paste = Date.now()
      setKeymapMessage('已粘贴节点')
      return true
    }
  }

  if (parsed?.kind === 'text') {
    const view = parseCellViewUri(parsed.text)
    if (view) {
      const datasets = useDatasetStore()
      const data = datasets.byId(view.datasetId)
      const bound = data && bindView(data,view)
      const table = materializeViewTable(data, bound ?? view)
      const node = mapStore.addChild(targetId, parsed.text)
      if (!node) return false
      node.data = { ...node.data, tableView: bound ?? view, table }
      lastClipboardOp.paste = Date.now()
      setKeymapMessage(table ? '已引用单元格' : '已保留单元格引用，正在查找来源')
      // A copied cell may be newer than the last dataset-change notification.
      if (datasets.loaded) void datasets.reloadFromVault()
      else void datasets.load()
      return true
    }
    const added = mapStore.addChild(targetId, parsed.text)
    if (!added) return false
    lastClipboardOp.paste = Date.now()
    setKeymapMessage('已粘贴节点')
    return true
  }

  return false
}

function handleDocumentCopy(event: ClipboardEvent) {
  if (document.body.dataset.surface) return
  if (isCanvasClipboardBypassed('copy', event.target)) return
  if (Date.now() - lastClipboardOp.copy <= CLIPBOARD_DEDUPE_MS) return
  if (performNodeCopy(event.clipboardData)) {
    event.preventDefault()
  }
}

function handleDocumentCut(event: ClipboardEvent) {
  if (document.body.dataset.surface) return
  if (isCanvasClipboardBypassed('cut', event.target)) return
  if (Date.now() - lastClipboardOp.cut <= CLIPBOARD_DEDUPE_MS) return
  if (performNodeCut(event.clipboardData)) {
    event.preventDefault()
  }
}

function handleDocumentPaste(event: ClipboardEvent) {
  if (document.body.dataset.surface) return
  if (isCanvasClipboardBypassed('paste', event.target)) return
  if (Date.now() - lastClipboardOp.paste <= CLIPBOARD_DEDUPE_MS) return
  if (performNodePaste(event.clipboardData)) {
    event.preventDefault()
  }
}

function handleKeyDown(event: KeyboardEvent) {
  // 流程图 / Mermaid 多图视图打开时或事件已被上层拦截时，导图侧不消费键盘
  if (document.body.dataset.surface || event.defaultPrevented) return

  // 统一编辑会话与 DOM 文本输入守卫：彻底移除脆弱的 !inCanvas 例外，
  // 任何文本输入控件（含 <svg>/<foreignObject> 内输入框）或活跃会话均静默画布快捷键，
  // 且严禁在任何文本输入态下通过 imeFallbackToken 劫持中文拼音按键
  if (
    editSession.isBlockingCanvasShortcuts ||
    isDomTextInput(event.target) ||
    isDomTextInput(document.activeElement)
  ) {
    clearPendingKeys()
    return
  }

  if (mapStore.zenMode && event.key === 'Alt') {
    isTemporarilyRevealing.value = true
    return
  }

  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
    const lowerKey = event.key.toLowerCase()
    if (lowerKey === 'c' || lowerKey === 'x' || lowerKey === 'v') {
      const op: 'copy' | 'cut' | 'paste' = lowerKey === 'c' ? 'copy' : lowerKey === 'x' ? 'cut' : 'paste'
      clearPendingKeys()
      if (!isCanvasClipboardBypassed(op, event.target)) {
        // 不调用 event.preventDefault()，让 Chromium/Electron 原生派发带完整 clipboardData 的 copy/cut/paste 事件；
        // 若宿主或浏览器因无 DOM 选区抑制原生剪贴板事件，0ms 兜底确保仍能操作且 120ms 去重绝不双触发。
        window.setTimeout(() => {
          if (Date.now() - lastClipboardOp[op] > CLIPBOARD_DEDUPE_MS) {
            if (op === 'copy') performNodeCopy(null)
            else if (op === 'cut') performNodeCut(null)
            else performNodePaste(null)
          }
        }, 0)
      }
      return
    }
  }

  // 中文 IME 激活时按键会以 Process 键送达（isComposing / keyCode=229）：
  // 仅在确认非编辑会话且非 DOM 文本输入态下，按物理键位还原快捷键
  if (isImeComposing(event)) {
    const imeToken = imeFallbackToken(event)
    if (!imeToken) {
      clearPendingKeys()
      return
    }
    event.preventDefault()
    dispatchKeyToken(imeToken, event)
    return
  }

  const token = keyToken(event)
  if (!token) return
  if (event.altKey && (token === 'T' || token === 's')) return
  dispatchKeyToken(token, event)
}

function dispatchKeyToken(token: string, event: KeyboardEvent) {
  const focusedId = mapStore.focusedId
  const mode: KeymapMode = focusedId ? 'layout' : 'observe'
  const matcher = mode === 'layout' ? layoutMatcher.value : observeMatcher.value

  // 图视图预览页打开时 Esc 优先关面板（面板内部编辑态由 graph-yaml 会话拦截，不走到这里）
  if (token === 'Escape' && gvPreview.value) {
    event.preventDefault()
    closeGvPreview()
    return
  }

  // 预览面板非文本按钮聚焦时：Space/Enter/Tab/方向键留给原生控件交互
  const ae = document.activeElement
  if (gvPreview.value && ae instanceof HTMLElement && ae.closest('.gv-preview')) {
    if (isDomTextInput(ae)) return
    if (
      token === ' ' || token === 'Enter' || token === 'Tab' ||
      token.startsWith('Arrow')
    ) {
      return
    }
  }

  // unikeys 自定义模式：活跃时全部按键交给 FSM（含 Escape 兜底逃逸）
  if (unikeysActive()) {
    event.preventDefault()
    feedUnikeys(token)
    return
  }

  // 禅模式开启时 Escape 优先交由 App.vue 退出禅模式，避免竞态吞事件
  if (token === 'Escape' && mapStore.zenMode) {
    clearPendingKeys()
    return
  }

  // unikeys 模式入口：内置序列无前缀进行时，入口键抢先（无冲突时由分析器保证）
  if (pendingKeys.value.length === 0) {
    const entryMode = matchUnikeysEntry(mode, token)
    if (entryMode) {
      event.preventDefault()
      clearPendingKeys()
      startUnikeysMode(entryMode, mode)
      return
    }
  }

  // 两模式统一支持序列键：节点模式下先选中节点，再 t/c 决定插什么块
  const pressed = [...pendingKeys.value, token]
  const result = matchSequence(matcher, pressed)

  if (result && 'pending' in result) {
    event.preventDefault()
    extendPendingKeys(pressed)
    return
  }

  if (result && 'actionId' in result) {
    event.preventDefault()
    clearPendingKeys()
    dispatchKeymapAction(result.actionId)
    return
  }

  clearPendingKeys()
}

function dispatchKeymapAction(actionId: string, payload?: unknown) {
  const focusedId = mapStore.focusedId

  switch (actionId) {
    // 代码节点上 l 优先进入语言调整；普通节点落到下面的 nav-child
    case 'layout:set-code-lang':
      if (focusedId) {
        const node = mapStore.findNode(focusedId)
        if (node && isCodeNode(node)) {
          enterLangMode(focusedId)
          return
        }
      }
      mapStore.navigateToChild()
      return
    // ---------- 观察模式 ----------
    case 'observe:focus-root':
      mapStore.selectNode(mapStore.document.root.id)
      setKeymapMessage('已聚焦根节点（布局模式）')
      return
    case 'observe:pan-left':
      panX.value -= 60
      return
    case 'observe:pan-right':
      panX.value += 60
      return
    case 'observe:pan-up':
      panY.value -= 60
      return
    case 'observe:pan-down':
      panY.value += 60
      return
    case 'observe:zoom-in':
      mapStore.setZoom(mapStore.zoom + 10)
      return
    case 'observe:zoom-out':
      mapStore.setZoom(mapStore.zoom - 10)
      return
    case 'observe:zoom-reset':
      mapStore.setZoom(100)
      return
    case 'observe:command-palette':
      window.dispatchEvent(new CustomEvent('onelook:open-palette'))
      return

    // ---------- 布局模式 ----------
    // 视图创建统一逻辑（方案 B）：t/g+⏎/⇥ 打开数据源选取器，不允许空引用视图
    case 'layout:table-view-sibling':
      openViewPicker('sibling')
      return
    case 'layout:table-view-child':
      openViewPicker('child')
      return
    case 'layout:graph-view-sibling':
      openGraphPicker('sibling')
      return
    case 'layout:graph-view-child':
      openGraphPicker('child')
      return
    case 'layout:code-view-sibling':
      openCodeViewPicker('sibling')
      return
    case 'layout:code-view-child':
      openCodeViewPicker('child')
      return
    case 'layout:excerpt-view-sibling':
      openExcerptViewPicker('sibling')
      return
    case 'layout:excerpt-view-child':
      openExcerptViewPicker('child')
      return
    case 'layout:code-sibling':
      insertSpecialNode('code', 'sibling')
      return
    case 'layout:code-child':
      insertSpecialNode('code', 'child')
      return
    case 'layout:math-sibling':
      insertSpecialNode('math', 'sibling')
      return
    case 'layout:math-child':
      insertSpecialNode('math', 'child')
      return
    case 'add-table-node':
      insertSpecialNode('table', 'child')
      return
    case 'add-code-node':
      insertSpecialNode('code', 'child')
      return
    case 'add-math-node':
      handleInsertMathNode()
      return
    case 'toggle-math-node':
      handleToggleMathNode()
      return
    case 'layout:add-child': {
      const targetId = focusedId || mapStore.document.root.id
      if (!targetId) return
      handleTypedAddChild(targetId)
      return
    }
    case 'layout:add-sibling':
      if (focusedId && Date.now() - lastEditClosedAt.value > 250) {
        handleTypedAddSibling(focusedId)
      }
      return
    case 'assign-node-type':
    case 'unimap.assignNodeType': {
      const targetId = focusedId || mapStore.document.root.id
      if (targetId) openAssignTypePicker(targetId)
      return
    }
    case 'untype-node':
    case 'unimap.untypeNode': {
      if (focusedId) handleUntypeNode(focusedId)
      return
    }
    case 'layout:toggle-node-type': {
      handleToggleNodeType(focusedId)
      return
    }
    case 'observe:toggle-empty-edge-types':
    case 'layout:toggle-empty-edge-types':
    case 'toggle-empty-edge-types':
    case 'unimap.toggleEmptyEdgeTypes': {
      handleToggleEmptyEdgeTypes()
      return
    }
    case 'layout:edit':
    case 'edit':
    case 'unimap.editNode':
      if (focusedId) openNodeEditOrPicker(mapStore.findNode(focusedId))
      return
    case 'layout:edit-graph-definition': {
      // 仅图视图节点：打开预览页并聚焦 [定义] 页签
      const node = focusedId ? mapStore.findNode(focusedId) : null
      if (!node || !isGraphViewNode(node)) {
        setKeymapMessage('该节点不是图视图（Shift+D 仅图视图节点）')
        return
      }
      editSession.commitSession()
      gvPreview.value = { nodeId: node.id, tab: 'def' }
      return
    }
    case 'layout:delete':
      if (focusedId) {
        mapStore.deleteNode(focusedId)
        setKeymapMessage('已删除节点')
      }
      return
    case 'layout:context-menu':
      if (focusedId) openContextMenuOnNode(focusedId)
      return
    case 'layout:clear-focus':
      mapStore.clearSelection()
      return
    case 'layout:split-node-to-folder':
    case 'split-node-to-folder': {
      if (!focusedId) return
      const node = mapStore.findNode(focusedId)
      if (node) {
        void (async () => {
          try {
            const res = await splitNodeToFolderRpc(node)
            setKeymapMessage(`已拆分为文件夹「${res.folderPath.split('/').pop()}」（${res.createdFiles.length} 篇导图）`)
          } catch (err) {
            setKeymapMessage(`拆分失败: ${err instanceof Error ? err.message : String(err)}`)
          }
        })()
      }
      return
    }
    case 'layout:yank-shelf':
    case 'shelf-yank':
    case 'unimap.shelf.yank': {
      if (!focusedId) return
      yankNodeShallow(focusedId)
      return
    }
    case 'layout:yank-deep-typed':
    case 'shelf-yank-deep':
    case 'unimap.shelf.yankDeep': {
      if (!focusedId) return
      yankTypedNodeDeep(focusedId)
      return
    }
    case 'layout:paste-ref-child':
    case 'shelf-paste-child':
    case 'unimap.shelf.pasteChild': {
      if (typeof payload === 'number' && payload >= 0 && payload < shelf.items.length) {
        setShelfActive(payload)
      }
      const targetId = mapStore.focusedId ?? mapStore.document.root.id
      if (!targetId || !mapStore.findNode(targetId)) return
      const item = activeShelfItem()
      if (!item) {
        setKeymapMessage('缓存栏为空（布局模式按 y 收集）')
        return
      }
      insertShelfRef(item, 'child')
      return
    }
    case 'layout:paste-ref-sibling':
    case 'shelf-paste-sibling':
    case 'unimap.shelf.pasteSibling': {
      if (typeof payload === 'number' && payload >= 0 && payload < shelf.items.length) {
        setShelfActive(payload)
      }
      const targetId = mapStore.focusedId ?? mapStore.document.root.id
      if (!targetId || !mapStore.findNode(targetId)) return
      const item = activeShelfItem()
      if (!item) {
        setKeymapMessage('缓存栏为空（布局模式按 y 收集）')
        return
      }
      insertShelfRef(item, 'sibling')
      return
    }
    case 'layout:replace-ref':
    case 'shelf-replace':
    case 'unimap.shelf.replace': {
      if (typeof payload === 'number' && payload >= 0 && payload < shelf.items.length) {
        setShelfActive(payload)
      }
      const targetId = mapStore.focusedId ?? mapStore.document.root.id
      if (!targetId || !mapStore.findNode(targetId)) return
      const item = activeShelfItem()
      if (!item) {
        setKeymapMessage('缓存栏为空（布局模式按 y 收集）')
        return
      }
      void replaceWithShelfItem(item)
      return
    }
    case 'layout:shelf-prev':
    case 'shelf-prev':
    case 'unimap.shelf.prevSlot': {
      const item = stepShelf(-1)
      if (!item) {
        setKeymapMessage('缓存栏为空（布局模式按 y 收集）')
        return
      }
      setKeymapMessage(
        `缓存栏 ${shelf.activeIndex + 1}/${shelf.items.length}：${item.text.slice(0, 16)}（${item.docName}）` +
        ' — p 绑定为子级 / P 绑定为同级',
      )
      return
    }
    case 'layout:shelf-next':
    case 'shelf-next':
    case 'unimap.shelf.nextSlot': {
      const item = stepShelf(1)
      if (!item) {
        setKeymapMessage('缓存栏为空（布局模式按 y 收集）')
        return
      }
      setKeymapMessage(
        `缓存栏 ${shelf.activeIndex + 1}/${shelf.items.length}：${item.text.slice(0, 16)}（${item.docName}）` +
        ' — p 绑定为子级 / P 绑定为同级',
      )
      return
    }
    case 'layout:shelf-release':
    case 'shelf-release':
    case 'unimap.shelf.releaseSlot': {
      if (shelf.items.length === 0) {
        setKeymapMessage('缓存栏为空（布局模式按 y 收集）')
        return
      }
      const index = typeof payload === 'number' && payload >= 0 && payload < shelf.items.length
        ? payload
        : shelf.activeIndex
      const removed = shelf.items[index]
      if (!removed) return
      removeFromShelf(index)
      const next = activeShelfItem()
      setKeymapMessage(
        `已释放槽位 ${index + 1}：${removed.text.slice(0, 16)}（剩 ${shelf.items.length} 项）` +
        (next ? `，当前：${next.text.slice(0, 12)}` : ''),
      )
      return
    }
    case 'layout:shelf-clear':
    case 'shelf-clear':
    case 'unimap.shelf.clearAll': {
      if (shelf.items.length === 0) {
        setKeymapMessage('缓存栏已经是空的')
        return
      }
      const count = shelf.items.length
      clearShelf()
      setKeymapMessage(`已清空缓存栏（释放 ${count} 个槽位）`)
      return
    }
    case 'layout:unbind': {
      if (!focusedId) return
      const ids = mapStore.selectedIds.length > 0 ? [...mapStore.selectedIds] : [focusedId]
      const count = mapStore.unbindNodes(ids)
      if (count === 0) {
        setKeymapMessage('选中节点中没有绑定')
        return
      }
      setKeymapMessage(`已解除 ${count} 个节点的绑定`)
      // 立即持久化，让 cluster 外框和跨图引用同步更新
      void documentService.save(JSON.parse(JSON.stringify(mapStore.document))).catch(() => setKeymapMessage('未能保存解绑操作，请重试'))
      return
    }
    case 'layout:undo':
      mapStore.undo()
      return
    case 'layout:redo':
      mapStore.redo()
      return
    case 'layout:cut': {
      if (!focusedId) return
      const node = mapStore.findNode(focusedId)
      if (!node) return
      if (!node.parentId) {
        setKeymapMessage('根节点不能剪切')
        return
      }
      mapStore.copyNode(focusedId)
      const result = addToShelf(mapStore.document.id, node.id, mapStore.document.name, node.text, {
        relPath: getCurrentEditorFilePath(mapStore.document.id),
        pointerId: node.data?.pointerRef?.pointerId,
      })
      mapStore.deleteNode(focusedId)
      const msg = result.created
        ? `已剪切进缓存栏（第 ${shelf.items.length} 项）`
        : result.reused === 'cluster'
          ? `已剪切；同一 cluster 已在缓存栏（第 ${shelf.activeIndex + 1} 项）`
          : `已剪切；该节点已在缓存栏（第 ${shelf.activeIndex + 1} 项）`
      setKeymapMessage(msg)
      window.dispatchEvent(new CustomEvent('onelook:notify', { detail: { message: msg, tone: 'info', type: 'info' } }))
      return
    }
    case 'layout:paste':
      if (focusedId) mapStore.pasteNode(focusedId)
      return
    case 'layout:nav-parent':
      mapStore.navigateToParent()
      return
    case 'layout:nav-child':
      mapStore.navigateToChild()
      return
    case 'layout:nav-prev':
      mapStore.navigateToPrevSibling()
      return
    case 'layout:nav-next':
      mapStore.navigateToNextSibling()
      return
  }
}

/** 浅绑定单节点（y）：仅将目标节点本身放入缓存栏（scope: 'node'）并复制到剪贴板 */
function yankNodeShallow(targetId: string) {
  const node = mapStore.findNode(targetId)
  if (!node) return
  mapStore.copyNode(node.id)
  const result = addToShelf(mapStore.document.id, node.id, mapStore.document.name, node.text, {
    scope: 'node',
    relPath: getCurrentEditorFilePath(mapStore.document.id),
    pointerId: node.data?.pointerRef?.pointerId,
  })
  const label = (node.text || '').split('\n')[0].slice(0, 16) || '（空节点）'
  const msg = result.created
    ? `已浅绑定「${label}」并放入缓存栏（第 ${shelf.items.length} 项）`
    : result.reused === 'cluster'
      ? `已浅绑定「${label}」；同一 cluster 已在缓存栏（第 ${shelf.activeIndex + 1} 项）`
      : `已浅绑定「${label}」；该节点已在缓存栏（第 ${shelf.activeIndex + 1} 项）`
  setKeymapMessage(msg)
  window.dispatchEvent(new CustomEvent('onelook:notify', { detail: { message: msg, tone: 'info', type: 'info' } }))
}

/** 深度绑定类型化节点（Y / Shift+Y）：将类型化节点及其全部后续依赖子树作为一个整体槽位（scope: 'tree'）放入缓存栏 */
function yankTypedNodeDeep(targetId: string) {
  const node = mapStore.findNode(targetId)
  if (!node) return
  if (!canDeepBindTypedNode(node)) {
    const msg = '深度绑定仅适用于类型化节点（普通节点请按 y 进行浅绑定）'
    setKeymapMessage(msg)
    window.dispatchEvent(new CustomEvent('onelook:notify', { detail: { message: msg, tone: 'warning', type: 'warning' } }))
    return
  }
  const { totalNodes, dependencyNodes } = countTypedDependencySubtree(node)
  const result = addToShelf(
    mapStore.document.id,
    node.id,
    mapStore.document.name,
    node.text,
    {
      scope: 'tree',
      nodeCount: totalNodes,
      relPath: getCurrentEditorFilePath(mapStore.document.id),
      pointerId: node.data?.pointerRef?.pointerId,
    },
  )
  mapStore.copyNode(node.id)
  const slot = shelf.activeIndex + 1
  const label = (node.text || '').split('\n')[0].slice(0, 16) || '（空节点）'
  const msg = result.created
    ? `已深度绑定类型化节点「${label}」（含 ${dependencyNodes} 个后续依赖，共 ${totalNodes} 节点），放入缓存栏第 ${slot} 项`
    : `已深度绑定类型化节点「${label}」（含 ${dependencyNodes} 个后续依赖，共 ${totalNodes} 节点），位于缓存栏第 ${slot} 项`
  setKeymapMessage(msg)
  window.dispatchEvent(new CustomEvent('onelook:notify', { detail: { message: msg, tone: 'info', type: 'info' } }))
}

/** 用缓存栏活跃项原位替换选中节点：保留节点 id/位置/指向它的引用 */
async function replaceWithShelfItem(item: ShelfItem) {
  const targetId = mapStore.focusedId
  if (!targetId) return
  const target = mapStore.findNode(targetId)
  if (!target) return

  if (item.docId === mapStore.document.id) {
    if (item.nodeId === target.id) {
      setKeymapMessage('不能用节点自身替换')
      return
    }
    if (item.scope === 'tree' && subtreeContains(target, item.nodeId)) {
      setKeymapMessage('不能用待深度绑定子树内的节点替换')
      return
    }
    if (item.scope === 'tree' && isAncestorOf(item.nodeId, target)) {
      setKeymapMessage('不能用选中节点的祖先替换')
      return
    }
  }

  if (!isVaultScoped()) {
    setKeymapMessage('非 Vault 内部导图，禁止跨导图绑定')
    window.alert('【作用域限制】节点镜像绑定仅在 Unimap Vault 内部导图之间生效。\n当前导图不属于当前活跃 Vault，无法绑定。')
    return
  }

  const ref = { docId: item.docId, nodeId: item.nodeId, docName: item.docName }
  let snapshot: MindMapNode
  let boundCount = 1
  let alive = true
  if (item.scope === 'tree') {
    const tree = await createRefTree(ref, target.id)
    if (!tree) return
    snapshot = tree.root
    boundCount = tree.count
    alive = tree.alive
  } else {
    const single = await createRefNode(ref, target.id)
    if (!single) return
    snapshot = single.node
    alive = single.alive
  }
  if (!alive) {
    setKeymapMessage('源节点不存在，不能替换')
    return
  }

  const current = mapStore.findNode(targetId)
  if (!current) return
  mapStore.recordHistory()
  const localAnchor = current.data?.cellAnchor
  current.text = snapshot.text
  current.data = snapshot.data
  current.style = snapshot.style
  if (localAnchor) {
    current.data = { ...(current.data ?? {}), cellAnchor: localAnchor }
  }
  if (item.scope === 'tree') {
    current.children = snapshot.children
    current.isExpanded = true
    delete current.summary
  }
  mapStore.document.updatedAt = Date.now()
  mapStore.selectNode(current.id)
  await documentService.save(JSON.parse(JSON.stringify(mapStore.document)))
  const verb = item.scope === 'tree'
    ? `已替换为子树（${boundCount} 个节点）`
    : '已替换节点（保留原有子节点）'
  setKeymapMessage(verb)
}

/** 缓存栏活跃项 → 在选中节点处建立绑定（实时更新的复制），保持当前槽位 */
async function insertShelfRef(item: ShelfItem, relation: 'child' | 'sibling') {
  if (!isVaultScoped()) {
    setKeymapMessage('非 Vault 内部导图，禁止跨导图绑定')
    window.alert('【作用域限制】节点镜像绑定仅在 Unimap Vault 内部导图之间生效。\n当前导图不属于当前活跃 Vault，无法绑定。')
    return
  }

  const targetId = mapStore.focusedId ?? mapStore.document.root.id
  const targetNode = mapStore.findNode(targetId)
  if (!targetNode) return
  const isSibling = relation === 'sibling' && targetNode.parentId
  const ref = { docId: item.docId, nodeId: item.nodeId, docName: item.docName }

  let newRoot: MindMapNode
  let boundCount = 1
  if (item.scope === 'tree') {
    const tree = await createRefTree(ref, isSibling ? targetNode.parentId! : targetId)
    if (!tree) return
    newRoot = tree.root
    boundCount = tree.count
  } else {
    const single = await createRefNode(ref, isSibling ? targetNode.parentId! : targetId)
    if (!single) return
    newRoot = single.node
  }

  mapStore.recordHistory()
  if (isSibling) {
    const parent = mapStore.findNode(targetNode.parentId!)
    if (!parent) return
    const index = parent.children.findIndex(c => c.id === targetId)
    parent.children.splice(index + 1, 0, newRoot)
  } else {
    targetNode.children.push(newRoot)
    targetNode.isExpanded = true
  }
  mapStore.document.updatedAt = Date.now()
  mapStore.selectNode(newRoot.id)
  // 立即持久化：触发 cluster 扇出与着色，且切标签/关窗不丢新绑定
  await documentService.save(JSON.parse(JSON.stringify(mapStore.document)))
  const bound = item.scope === 'tree'
    ? `已绑定子树（${boundCount} 个节点）`
    : '已建立绑定'
  setKeymapMessage(bound)
}

function insertSpecialNode(kind: 'table' | 'code' | 'math', relation: 'sibling' | 'child') {
  const focusedId = mapStore.focusedId
  const rootId = mapStore.document.root.id
  const target = focusedId ?? rootId
  const isSibling = relation === 'sibling' && target !== rootId

  const initialText = kind === 'table'
    ? '表格'
    : kind === 'code'
      ? defaultCodeText()
      : defaultMathText()

  const node = isSibling
    ? mapStore.addSibling(target, initialText)
    : mapStore.addChild(target, initialText)
  if (node) {
    node.data = {
      ...(node.data || {}),
      // 代码块继承本文档最近使用的语言；无记忆时回落 python
      ...(kind === 'table'
        ? { table: defaultTableData() }
        : kind === 'code'
          ? { code: defaultCodeData(mapStore.document.lastCodeLanguage) }
          : { math: defaultMathData() }),
    }
    if (kind === 'math') {
      mapStore.document.updatedAt = Date.now()
      mapStore.selectNode(node.id)
      setKeymapMessage(`已插入公式节点（${isSibling ? '并列' : '子级'}），可直接编辑 LaTeX`)
      void nextTick(() => {
        editingNodeId.value = node.id
      })
      return
    }
  }
  setKeymapMessage(`已插入${kind === 'table' ? '表格' : '代码块'}（${isSibling ? '并列' : '子级'}），新节点已聚焦`)
}

function handleInsertMathNode(parentId?: string) {
  const target = parentId || mapStore.focusedId || mapStore.document.root.id
  if (!target) return
  const child = mapStore.addChild(target, defaultMathText())
  if (!child) return
  child.data = {
    ...(child.data || {}),
    math: defaultMathData(),
  }
  mapStore.document.updatedAt = Date.now()
  mapStore.selectNode(child.id)
  setKeymapMessage('已插入公式节点（子级），可直接编辑 LaTeX')
  void nextTick(() => {
    editingNodeId.value = child.id
  })
}

function handleToggleMathNode(nodeId?: string) {
  const targetId = nodeId || mapStore.focusedId
  if (!targetId) return
  const node = mapStore.findNode(targetId)
  if (!node) return
  if (isTypedBlockNode(node)) return openDisplayPicker(node.id)
  if (isEdgeTypeNode(node) || isPinned(node)) return
  const wasMath = isMathNode(node)
  mapStore.updateNodeData(node.id, { math: wasMath ? undefined : defaultMathData() })
  setKeymapMessage(wasMath ? '已转为 Markdown 节点' : '已转为公式节点')
}

/** 键盘（m 键）打开节点菜单：定位于节点屏幕坐标 */
function openContextMenuOnNode(nodeId: string) {
  const ln = layoutNodes.value.find(n => n.id === nodeId)
  if (!ln || !svgRef.value) return
  const rect = svgRef.value.getBoundingClientRect()
  const x = rect.left + ln.x * scale.value + panX.value
  const y = rect.top + ln.y * scale.value + panY.value
  contextMenuRef.value?.open(x, y, nodeId)
}

function handleKeyUp(event: KeyboardEvent) {
  if (event.key === 'Alt') {
    isTemporarilyRevealing.value = false
  }
}

function handleWindowBlur() {
  isTemporarilyRevealing.value = false
  isBoxSelecting.value = false
  boxSelectAdditive.value = false
  isDragging.value = false
  resetNodeDragState()
}

// cluster 合并/拓扑变化后收敛缓存栏：同一 cluster 不再占据多个槽位
watch(() => clusterState.owners, () => {
  dedupeShelfByCluster()
})

function updateViewBox() {
  if (svgRef.value) {
    const rect = svgRef.value.getBoundingClientRect()
    viewBox.value = `0 0 ${rect.width} ${rect.height}`
  }
}

async function loadSavedDocument() {
  if (isVsCodeEnv() || vscodeVol.active || vscodeHostMode.value !== 'standalone') {
    // VSCode 环境下，文档必须严格由宿主驱动加载，绝对严禁读取 getRecent 本地最近文档！
    return
  }
  try {
    const docs = await documentService.getRecent(20)
    const latestMindMap = docs.find(isMindMapDocument)
    if (latestMindMap) {
      mapStore.loadDocument(latestMindMap)
    }
  } finally {
    initialLoadDone.value = true
  }
}

/** 外部（文件搜索等）请求定位到某个节点：展开父链并居中 */
async function handleLocateNode(event: Event) {
  const nodeId = (event as CustomEvent<string>).detail
  const node = mapStore.findNode(nodeId)
  if (!node) return

  // 展开所有祖先，保证节点可见
  let current: MindMapNode | null = node
  while (current?.parentId) {
    const parent = mapStore.findNode(current.parentId)
    if (parent && !parent.isExpanded) {
      parent.isExpanded = true
    }
    current = parent
  }

  await nextTick()
  mapStore.selectNode(nodeId)
}

// Unimap（VSCode）侧边栏：宿主命令经 onelook:command 路由后，keymap 动作 id 走这里复用同一套分发
function handleExternalAction(e: Event) {
  const detail = (e as CustomEvent).detail
  let action = ''
  let payload: unknown
  if (typeof detail === 'string' && detail) {
    action = detail
  } else if (detail && typeof detail === 'object' && typeof (detail as { action: string }).action === 'string') {
    action = (detail as { action: string }).action
    payload = (detail as { payload?: unknown }).payload
  }
  if (!action) return
  // 文本编辑态下保护导图树不被宿主转发命令篡改（仅放行白名单如 save / format-*）
  if (editSession.isTextEditing && !isExternalActionAllowedDuringTextEdit(action)) {
    return
  }
  dispatchKeymapAction(action, payload)
}

function handleDocSavedCancelAutoSave(e: Event) {
  const detail = (e as CustomEvent<{ doc?: MindMapDocument }>).detail
  if (saveTimer && detail?.doc && documentKey(detail.doc) === documentKey(mapStore.document)) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
}

onMounted(() => {
  updateViewBox()
  loadSavedDocument()
  refreshClusters().then(() => dedupeShelfByCluster())
  // unikeys 自定义模式：注册画布适配器（编辑/深度绑定/退出选中），初始化跨端配置
  registerUnikeysAdapters({
    beginEdit: (nodeId) => openNodeEditOrPicker(mapStore.findNode(nodeId)),
    selectSubtree: () => dispatchKeymapAction('layout:yank-deep-typed'),
    clearFocus: () => { mapStore.clearSelection() },
  })
  void initUnikeys()
  void refreshTypeCatalog()
  window.addEventListener('resize', updateViewBox)
  window.addEventListener('mousemove', handleMouseMove)
  window.addEventListener('mouseup', handleMouseUp)
  window.addEventListener('keydown', handleKeyDown)
  window.addEventListener('keyup', handleKeyUp)
  document.addEventListener('copy', handleDocumentCopy)
  document.addEventListener('cut', handleDocumentCut)
  document.addEventListener('paste', handleDocumentPaste)
  window.addEventListener('blur', handleWindowBlur)
  window.addEventListener('onelook:locate-node', handleLocateNode as EventListener)
  window.addEventListener('onelook:action', handleExternalAction as EventListener)
  window.addEventListener('onelook:doc-saved', handleDocSavedCancelAutoSave as EventListener)
})

onUnmounted(() => {
  cancelFocusPanAnimation()
  releaseTypedConfirmModal()
  if (saveTimer) clearTimeout(saveTimer)
  if (cellSessionToken !== null) {
    endSession('table-cell', cellSessionToken)
    cellSessionToken = null
  }
  if (langSessionToken !== null) {
    endSession('code-lang', langSessionToken)
    langSessionToken = null
  }
  if (graphSessionToken !== null) {
    endSession('graph-canvas', graphSessionToken)
    graphSessionToken = null
  }
  window.removeEventListener('resize', updateViewBox)
  window.removeEventListener('mousemove', handleMouseMove)
  window.removeEventListener('mouseup', handleMouseUp)
  window.removeEventListener('keydown', handleKeyDown)
  window.removeEventListener('keyup', handleKeyUp)
  document.removeEventListener('copy', handleDocumentCopy)
  document.removeEventListener('cut', handleDocumentCut)
  document.removeEventListener('paste', handleDocumentPaste)
  window.removeEventListener('blur', handleWindowBlur)
  window.removeEventListener('onelook:locate-node', handleLocateNode as EventListener)
  window.removeEventListener('onelook:action', handleExternalAction as EventListener)
  window.removeEventListener('onelook:doc-saved', handleDocSavedCancelAutoSave as EventListener)
})
</script>

<style scoped>
.canvas-wrapper {
  position: relative;
  width: 100%;
  height: 100%;
}

.canvas-edit-preview {
  position: absolute;
  top: 14px;
  right: 14px;
  z-index: 900;
  width: min(380px, calc(100% - 28px));
  pointer-events: none;
}

.mindmap-canvas {
  width: 100%;
  height: 100%;
  cursor: default;
  user-select: none;
}

.mindmap-canvas:focus {
  outline: none;
}

.mindmap-canvas.is-box-selecting {
  cursor: crosshair;
}

.mindmap-canvas.is-panning {
  cursor: grabbing;
}

.node {
  cursor: pointer;
  transition: opacity 0.3s ease;
}

.node.dimmed {
  opacity: 0.35;
}

.node.focus-highlight .node-bg {
  stroke: var(--color-primary);
  stroke-width: 2.6;
}

.node.editing .node-bg {
  stroke: var(--color-primary);
  stroke-width: 2;
  stroke-dasharray: 4 2;
}

.node-bg {
  fill: var(--color-bg);
  stroke: var(--color-border);
  stroke-width: 1.5;
  transition: all 0.15s ease;
}

.node:hover .node-bg {
  stroke: var(--color-primary);
  stroke-width: 2;
}

.node.selected .node-bg {
  stroke: var(--color-primary);
  stroke-width: 2.5;
}

.node.root .node-bg {
  fill: var(--color-primary);
  stroke: var(--color-primary);
}

.node-text {
  font-size: 13px;
  fill: var(--color-text);
  pointer-events: none;
  font-family: 'Inter', system-ui, sans-serif;
}

.node.root .node-text {
  fill: white;
  font-weight: 500;
}

/* ---------- Wave 1 增量类型化：边类型枢纽节点与有类型块徽标 ---------- */

.node.node-edge-type .node-bg {
  fill: var(--vscode-editor-background, var(--color-bg-secondary));
  stroke: var(--vscode-widget-border, var(--color-border));
  stroke-width: 1;
}

.node.node-edge-type .node-text {
  font-size: 11px;
  font-weight: 500;
  fill: var(--vscode-descriptionForeground, var(--color-text-secondary));
}

.node.node-edge-sorry .node-bg {
  fill: var(--vscode-editor-background, var(--color-bg));
  stroke: var(--vscode-descriptionForeground, var(--color-border));
  stroke-width: 1;
  stroke-dasharray: 3 2.5;
  opacity: 0.9;
}

.node.node-edge-sorry .node-text {
  font-size: 11px;
  font-weight: 400;
  fill: var(--vscode-descriptionForeground, var(--color-text-secondary));
  opacity: 0.8;
}

.node.node-edge-type.selected .node-bg,
.node.node-edge-type:hover .node-bg {
  stroke: var(--vscode-focusBorder, var(--color-primary));
  stroke-width: 1.5;
}

.node-type-badge {
  pointer-events: none;
}
.node-type-badge.selectable { pointer-events: auto; cursor: pointer; }
.node-share-badge { cursor:pointer; }
.node-share-badge rect { fill:var(--color-primary,#2968a8); stroke:var(--color-bg); }
.node-share-badge.pinned rect { fill:#625679; }
.node-share-badge text { fill:#fff; font-size:10px; font-weight:600; }
.node-type-badge.has-issue .node-type-badge-bg { stroke: var(--vscode-editorWarning-foreground, #c47c21); }
.entity-source {
  margin: 0; padding: 8px 12px; height: 100%; overflow: auto; box-sizing: border-box;
  font: 13px/19px var(--vscode-editor-font-family, monospace); color: var(--color-text);
}

.node-type-badge-bg {
  fill: var(--vscode-badge-background, var(--color-bg-secondary));
  stroke: var(--vscode-focusBorder, var(--color-primary));
  stroke-width: 1;
}

.node-type-badge-text {
  font-size: 10px;
  font-weight: 600;
  fill: var(--vscode-badge-foreground, var(--color-primary));
  font-family: 'Inter', system-ui, sans-serif;
}

.connection {
  fill: none;
  stroke-width: 2;
  stroke-linecap: round;
  transition: opacity 0.3s ease;
}

.connection.dimmed {
  opacity: 0.25;
}

.connection.focus-highlight {
  stroke-width: 2.8;
  opacity: 1;
}

.connection.offscreen {
  stroke-dasharray: 5 5;
  opacity: 0.45;
}

.offscreen-edge-layer {
  pointer-events: none;
}

.offscreen-edge-marker-halo {
  fill: none;
  stroke: var(--color-bg);
  stroke-width: 5.5;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.offscreen-edge-marker {
  fill: none;
  stroke: var(--color-primary);
  stroke-width: 2.2;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.95;
}

.expand-btn {
  cursor: pointer;
}

.expand-btn-bg {
  fill: var(--color-bg-secondary);
  stroke: var(--color-border);
  stroke-width: 1;
  transition: all 0.15s ease;
}

.expand-btn:hover .expand-btn-bg {
  fill: var(--color-primary);
  stroke: var(--color-primary);
}

.expand-btn-text {
  font-size: 14px;
  fill: var(--color-text-secondary);
  font-weight: 500;
}

.expand-btn:hover .expand-btn-text {
  fill: white;
}

.ref-btn {
  cursor: pointer;
}

.ref-btn-bg {
  fill: var(--color-primary);
  opacity: 0.9;
}

.ref-btn-text {
  font-size: 10px;
  fill: white;
  font-weight: 600;
  pointer-events: none;
}

.ref-btn:hover .ref-btn-bg {
  opacity: 1;
}

.node.dragging {
  opacity: 0.45;
}

.drag-preview-layer {
  pointer-events: none;
}

.drag-target-outline {
  fill: rgba(59, 130, 246, 0.08);
  stroke: var(--color-primary);
  stroke-width: 2;
  stroke-dasharray: 6 3;
}

.drag-child-connector {
  fill: none;
  stroke: var(--color-primary);
  stroke-width: 2;
  stroke-dasharray: 5 4;
  stroke-linecap: round;
  opacity: 0.9;
}

.drag-insert-line {
  stroke: var(--color-primary);
  stroke-width: 2.5;
  stroke-linecap: round;
}

.drag-insert-dot {
  fill: var(--color-primary);
}

.drag-ghost-bg {
  fill: var(--color-bg);
  stroke: var(--color-border);
  stroke-width: 1.5;
  opacity: 0.9;
}

.drag-ghost-pill.has-target .drag-ghost-bg {
  stroke: var(--color-primary);
  stroke-width: 2;
}

.drag-ghost-text {
  font-size: 12px;
  font-weight: 500;
  fill: var(--color-text);
  font-family: 'Inter', system-ui, sans-serif;
}

.md-content {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--node-content-gap, 8px);
  text-align: center;
  padding: var(--node-content-pad-y, 8px) var(--node-content-pad-x, 12px);
  box-sizing: border-box;
  font-family: 'Inter', system-ui, sans-serif;
  overflow: hidden;
  font-size: 13px;
  line-height: 1.4;
  color: var(--color-text);
}

.md-content:not(.md-content-image):has(.katex-block) {
  overflow: auto;
  justify-content: safe center;
  align-items: safe center;
}

.md-content:not(.md-content-image) :deep(.katex-block > .katex-display) {
  min-width: max-content;
}

/* 节点内 MathML 模式：KaTeX 默认把 .katex-mathml 视觉隐藏，这里要显示 */
.md-content :deep(.katex-mathml-node .katex-mathml) {
  position: static;
  clip: auto;
  width: auto;
  height: auto;
  overflow: visible;
  padding: 0;
  border: 0;
  display: inline-block;
  font-size: 1.02em;
}

.md-content :deep(math[display="block"]) {
  margin: 0;
}

/* 公式居中：块级公式独占一行并居中（行内公式保持随文） */
.md-content :deep(.katex-block) {
  display: block;
  width: 100%;
  max-width: 100%;
  text-align: center;
}

/* KaTeX display 公式自带上下 1em 外边距；v-html 内容需 :deep 才能命中 */
.md-content :deep(.katex-display) {
  margin: 0;
  text-align: center;
}

.md-content :deep(.katex-mathml-node) {
  display: block;
  text-align: center;
}

.md-content :deep(math[display="block"]) {
  margin: 0 auto;
}

.md-content.md-content-image {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
}

.md-content p {
  margin: 0;
}

.md-content.md-content-image p {
  margin-bottom: 0;
}

.md-content strong {
  font-weight: bold;
}

.md-content em {
  font-style: italic;
}

.md-content del {
  text-decoration: line-through;
}

.md-content code {
  background: rgba(0,0,0,0.1);
  padding: 1px 4px;
  border-radius: 3px;
  font-family: monospace;
  font-size: 0.9em;
}

.md-content a {
  color: var(--color-primary);
  text-decoration: underline;
}

.node-data-image {
  display: block;
  max-width: 100%;
  max-height: 180px;
  width: auto;
  height: auto;
  margin: 0 auto;
  object-fit: contain;
  border-radius: 4px;
}

.node-rich-text-body {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}

/* Markdown 富文本：v-html 中的换行/缩进是排版空白，不能按 pre 保留，
   否则 <p> 外的空白会生成额外行，把公式挤离垂直中心 */
.node-rich-text-body.node-markdown-body {
  white-space: normal;
}

.node-rich-text-body.node-markdown-body :deep(p) {
  margin: 0;
}

/* 文字换行后接块级公式：留出与高度估算一致的间距，避免贴住上方文字 */
.node-rich-text-body.node-markdown-body :deep(br + .katex-block) {
  margin-top: 6px;
}

.node-rich-text-body.with-image {
  margin: 0;
  color: inherit;
}

.node-photo-text {
  margin-top: 0;
  text-align: center;
  line-height: 1.4;
  word-break: break-word;
  white-space: pre-wrap;
}

.node-rich-text {
  margin: 0;
  text-align: center;
  line-height: 1.4;
  word-break: break-word;
  white-space: pre-wrap;
}

.node.root .md-content {
  color: white;
}

.summary-bracket {
  transition: stroke 0.2s;
}

.summary-text {
  font-size: 12px;
  fill: var(--color-primary);
  font-family: 'Inter', system-ui, sans-serif;
}

/* ---------- 表格节点 ---------- */

.table-node {
  width: 100%;
  height: 100%;
  background: var(--color-bg);
  border-radius: 6px;
  overflow: hidden;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
}

.tn-table {
  width: 100%;
  height: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: 13px;
  color: var(--color-text);
}

.tn-table th,
.tn-table td {
  border: 1px solid var(--color-border);
  padding: 0 6px;
  height: 30px;
  text-align: left;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  position: relative;
}

.tn-table th {
  background: var(--color-bg-secondary);
  font-weight: 600;
}

.tn-table td:hover,
.tn-table th:hover {
  background: color-mix(in srgb, var(--color-primary) 8%, transparent);
}

.tn-cell-text {
  vertical-align: middle;
}

.tn-add {
  display: none;
  position: absolute;
  right: 2px;
  top: 50%;
  transform: translateY(-50%);
  width: 16px;
  height: 16px;
  line-height: 14px;
  padding: 0;
  border: 1px solid var(--color-primary);
  border-radius: 50%;
  background: var(--color-bg);
  color: var(--color-primary);
  font-size: 11px;
  cursor: pointer;
  text-align: center;
}

.tn-table th:hover .tn-add,
.tn-table td:hover .tn-add {
  display: inline-block;
}

.tn-badge {
  display: inline-block;
  margin-left: 3px;
  min-width: 14px;
  height: 14px;
  line-height: 14px;
  padding: 0 3px;
  border-radius: 7px;
  background: var(--color-primary);
  color: #fff;
  font-size: 10px;
  text-align: center;
  vertical-align: middle;
}

.tn-controls {
  display: flex;
  gap: 4px;
  justify-content: flex-end;
}

.query-controls { align-items:center; justify-content:center; white-space:nowrap; }

.tn-controls > button {
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  color: var(--color-text);
  border-radius: 4px;
  font-size: 11px;
  padding: 2px 7px;
  cursor: pointer;
}

.tn-controls > button:hover {
  border-color: var(--color-primary);
  color: var(--color-primary);
}

.tn-controls-ptr {
  justify-content: flex-start;
  flex-wrap: nowrap;
  overflow-x: auto;
}

.tn-controls button.active {
  border-color: var(--color-primary);
  background: var(--color-primary);
  color: #fff;
}

.tn-view-tag {
  align-self: center;
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.5px;
  color: var(--color-primary);
  background: rgba(59, 130, 246, 0.1);
  border-radius: 4px;
  padding: 2px 7px;
  margin-right: auto;
}

.cell-edit-input {
  position: absolute;
  transform: translate(-50%, -50%);
  z-index: 1001;
  min-width: 90px;
  max-width: 260px;
  padding: 4px 8px;
  border: 2px solid var(--color-primary);
  border-radius: 4px;
  background: var(--color-bg);
  color: var(--color-text);
  outline: none;
  box-shadow: 0 4px 12px rgba(59, 130, 246, 0.25);
}

/* ---------- 代码块节点 ---------- */

/* 代码节点背景与普通节点同用主题色；仅深浅主题微调对比度，保持同一色系 */
.node.node-code-bg {
  fill: var(--color-bg-secondary);
  stroke: var(--color-border);
}

.code-node-lang-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  color: var(--color-text);
  font: inherit;
  padding: 0 2px;
  border-radius: 3px;
  outline: none;
}

.code-node-lang-input:focus {
  background: var(--color-bg);
  box-shadow: inset 0 0 0 1px var(--color-primary);
}

.code-node-lang-candidate {
  flex: none;
  color: var(--color-primary);
  font-weight: 600;
  white-space: nowrap;
}

.code-node.code-node-lang {
  outline: 2px solid var(--color-primary);
  outline-offset: 1px;
}

/* ---------- 公式节点 ---------- */

.node-bg.node-math-bg {
  fill: var(--color-bg-secondary);
  stroke: var(--color-border);
}

.math-node-view {
  width: 100%;
  height: 100%;
  display: flex;
  padding: 10px 14px;
  box-sizing: border-box;
  overflow: auto;
  color: var(--color-text);
  font-size: 14px;
}

.math-node-view :deep(.math-node-katex) {
  flex: none;
  width: max-content;
  margin: auto;
  text-align: center;
}

.math-node-view :deep(.katex-display) {
  margin: 0;
  text-align: center;
}

.math-node-view :deep(.katex-mathml-node) {
  display: block;
  text-align: center;
}

.math-node-view :deep(.katex-mathml-node .katex-mathml) {
  position: static;
  clip: auto;
  width: auto;
  height: auto;
  overflow: visible;
  padding: 0;
  border: 0;
  display: inline-block;
  font-size: 1.04em;
}

.math-node-view :deep(math[display="block"]) {
  margin: 0 auto;
}

.math-node-view :deep(.math-node-empty) {
  color: var(--color-text-secondary);
  font-size: 12px;
  font-style: italic;
}


.vault-ref-bg {
  fill: var(--color-primary);
  opacity: 0.92;
}

.vault-ref-text {
  fill: #fff;
  font-size: 10px;
  font-family: 'Inter', system-ui, sans-serif;
  pointer-events: none;
}

.vault-ref-badge:hover .vault-ref-bg {
  opacity: 1;
}

/* ---------- 布局模式序列键提示 ---------- */

.keyseq-hint {
  position: absolute;
  left: 50%;
  bottom: 56px;
  transform: translateX(-50%);
  z-index: 1002;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 14px;
  background: var(--color-bg);
  border: 1px solid var(--color-border);
  border-radius: 8px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
  font-size: 12px;
  color: var(--color-text);
}

.keyseq-prefix {
  color: var(--color-primary);
  font-weight: 600;
}

.keyseq-option {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--color-text-secondary);
}

.keyseq-option kbd {
  display: inline-block;
  min-width: 20px;
  padding: 1px 5px;
  border: 1px solid var(--color-border);
  border-bottom-width: 2px;
  border-radius: 4px;
  background: var(--color-bg-secondary);
  font-family: inherit;
  font-size: 11px;
  text-align: center;
  color: var(--color-text);
}

.keyseq-esc {
  color: var(--color-text-secondary);
  font-size: 11px;
  opacity: 0.7;
}

.canvas-empty-edge-toggle {
  position: absolute;
  top: 12px;
  right: 12px;
  z-index: 25;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  color: var(--color-text-secondary);
  font-size: 11px;
  line-height: 1.4;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.08);
  transition: border-color 0.15s ease, color 0.15s ease, background-color 0.15s ease;
}

.canvas-empty-edge-toggle:hover {
  border-color: var(--color-primary);
  color: var(--color-text);
}

.canvas-empty-edge-toggle.active {
  border-color: var(--color-primary);
  color: var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 10%, var(--color-bg));
}

.canvas-empty-edge-toggle .toggle-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.75;
}

.typed-confirm-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(15, 23, 42, 0.35);
}

.typed-confirm-dialog {
  width: min(420px, calc(100vw - 32px));
  padding: 16px 18px;
  border-radius: 10px;
  border: 1px solid var(--color-border);
  background: var(--color-bg);
  color: var(--color-text);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22);
  outline: none;
}

.typed-confirm-title {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 8px;
}

.typed-confirm-body {
  margin: 0 0 14px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--color-text-secondary);
}

.typed-confirm-body strong {
  color: var(--color-text);
  font-weight: 600;
}

.typed-confirm-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.typed-confirm-btn {
  padding: 5px 12px;
  border-radius: 6px;
  border: 1px solid var(--color-border);
  background: var(--color-bg-secondary);
  color: var(--color-text);
  font-size: 12px;
  cursor: pointer;
}

.typed-confirm-btn.primary {
  border-color: var(--color-primary);
  background: var(--color-primary);
  color: #fff;
}
</style>


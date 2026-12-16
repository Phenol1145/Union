import { describe, it } from 'node:test';
import assert from 'node:assert';
import {
  createMindMapNode,
  computeLayout,
  EntityEngine,
  SkillVault,
  SkillEngine,
  CommunicationMemoryEngine,
  MatrixRunner,
  FsmEngine,
} from '../dist/index.js';

describe('UniEngine: 统一生产力与智能体操作系统核心引擎', () => {
  it('MapEngine: AST 构建与布局算法', () => {
    const root = createMindMapNode({
      text: 'UniEngine 根节点',
      children: [
        createMindMapNode({ text: '子节点 1' }),
        createMindMapNode({ text: '子节点 2' }),
      ],
    });
    const layout = computeLayout(root, { algorithm: 'mind' });
    assert.ok(layout);
    assert.strictEqual(layout.children.length, 2);
  });

  it('AgentsEngine: Entity 声明式实例化与 Memory 向量/SQL', async () => {
    const entityEngine = new EntityEngine();
    const unionAgent = entityEngine.instantiateAgent('UnionAgent');
    assert.ok(unionAgent.id.startsWith('agent_unionagent_'));

    const commEngine = new CommunicationMemoryEngine();
    const mem = await commEngine.writeEntry({
      sender: unionAgent,
      topic: '架构下沉',
      content: '成功将所有核心计算沉淀至 UniEngine',
    });
    assert.strictEqual(mem.topic, '架构下沉');
    const queryRes = commEngine.query({ textSearch: 'UniEngine' });
    assert.strictEqual(queryRes.length, 1);
  });

  it('PtcEngine: 8类正交执行切片 (Node 执行)', async () => {
    const runner = new MatrixRunner();
    const res = await runner.runSlice({
      language: 'node',
      code: 'console.log("Hello from UniEngine PTC")',
      stateful: false,
      batch: false,
      blocking: true,
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.output, 'Hello from UniEngine PTC');
  });

  it('FsmCore: 有限状态机转移', () => {
    const fsm = new FsmEngine();
    fsm.addState({ id: 'NORMAL', name: '浏览模式', isInitial: true });
    fsm.addState({ id: 'INSERT', name: '编辑模式' });
    fsm.addTransition({ from: 'NORMAL', to: 'INSERT', event: 'i' });

    assert.strictEqual(fsm.getCurrentState()?.id, 'NORMAL');
    const trans = fsm.trigger('i');
    assert.strictEqual(trans.ok, true);
    assert.strictEqual(fsm.getCurrentState()?.id, 'INSERT');
  });
});

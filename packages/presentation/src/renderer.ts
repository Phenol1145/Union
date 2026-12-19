import { createRenderer, defineComponent, h, type PropType, type VNode } from 'vue';
import { readSnapshot, type Snapshot } from '@uni/unidataset/medium';
import { bind, type BoundNode } from './bindings.js';
import {
  components, freeze, ViewError, type ComponentName, type DocNode,
  type Header, type Proposal, type ViewSpec,
} from './contracts.js';
import { withTemplate } from './template.js';

// The Vue host is short-lived. Neither the VNode backlinks nor this parent pointer
// belong in the public document.
interface Frame {
  kind: string;
  parent: Frame | null;
  children: Frame[];
  data?: Header;
  text?: string;
}
function frame(kind: string): Frame {
  return { kind, parent: null, children: [] };
}

function remove(child: Frame) {
  if (!child.parent) return;
  const siblings = child.parent.children;
  siblings.splice(siblings.indexOf(child), 1);
  child.parent = null;
}

const renderer = createRenderer<Frame, Frame>({
  createElement: frame,
  createText: text => ({ ...frame('#text'), text }),
  createComment: () => frame('#comment'),
  setText(el, text) { el.text = text; },
  setElementText(el, text) {
    for (const child of el.children) child.parent = null;
    el.children = [];
    el.text = text;
  },
  patchProp(el, key, _prev, next) {
    if (key === 'data') el.data = next;
  },
  insert(child, parent, anchor) {
    remove(child);
    child.parent = parent;
    const list = parent.children;
    list.splice(anchor ? list.indexOf(anchor) : list.length, 0, child);
  },
  remove,
  parentNode: el => el.parent,
  nextSibling(el) {
    const list = el.parent?.children;
    return list?.[list.indexOf(el) + 1] ?? null;
  },
});

function materialize(el: Frame): DocNode {
  const data = el.data;
  if (!data || data.kind !== el.kind) throw new ViewError('INVALID_TEMPLATE', []);
  if (data.kind === 'text') {
    const text = el.text ?? el.children.map(child => child.text).join('');
    return { ...data, attrs: { text }, children: [] };
  }
  return { ...data, children: el.children.map(materialize) };
}

/** Each mounted component receives just its projected props and its declared slots. */
function compose(root: BoundNode, actions: Map<string, () => void>, onProposal: (event: Proposal) => void) {
  const Component = defineComponent({
    name: 'UnionNode',
    props: {
      name: { type: String as PropType<ComponentName>, required: true },
      data: { type: Object as PropType<Header>, required: true },
      event: String as PropType<Proposal['event']>,
    },
    emits: { proposal: (_proposal: Proposal) => true },
    setup({ name, data, event }, { slots, emit }) {
      if (event) actions.set(data.key, () => emit('proposal', { key: data.key, event }));
      return () => {
        if (data.kind === 'text') return h('text', { data }, data.attrs.text);
        // Use contract order even if the source author wrote the answer first.
        const groups = Object.keys(components[name].slots).map(kind => {
          const slot = { kind, key: data.key + '/' + kind, attrs: {} };
          return h(kind, { data: slot }, slots[kind]!());
        });
        return h(data.kind, { data }, groups);
      };
    },
  });

  function build({ component, data, event, slots }: BoundNode): VNode {
    const named = Object.fromEntries(Object.entries(slots).map(([name, items]) =>
      [name, () => items.map(build)]));
    return h(Component, { name: component, key: data.key, data, event, onProposal }, named);
  }
  return build(root);
}

/** Proposals are requests only. Sessions and write authority remain with the host. */
export function createPreview(view: ViewSpec, input: Snapshot, onProposal: (event: Proposal) => void) {
  const root = withTemplate(view, safe => {
    const snapshot = readSnapshot(input);
    for (const key of ['workspace', 'id', 'revision'] as const) {
      if (safe.input[key] !== snapshot.schema[key]) throw new ViewError('SCHEMA_MISMATCH', ['input', key]);
    }
    return bind(safe.root, snapshot.content, ['root']);
  });
  const container = frame('#root');
  const actions = new Map<string, () => void>();
  renderer.render(compose(root, actions, onProposal), container);
  const doc = freeze(materialize(container.children[0]));
  return {
    doc,
    trigger(key: string) {
      const action = actions.get(key);
      if (!action) return false;
      action();
      return true;
    },
    dispose() {
      actions.clear();
      renderer.render(null, container);
    },
  };
}

export function renderDoc(view: ViewSpec, input: Snapshot): DocNode {
  const preview = createPreview(view, input, () => {});
  preview.dispose();
  return preview.doc;
}

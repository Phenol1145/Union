import type { Snapshot } from '@uni/unidataset/medium';
import { components, ViewError, type Binding, type ComponentName, type Header, type Path, type Proposal, type TemplateNode } from './contracts.js';

type Content = Snapshot['content'];

function select(input: Content, binding: Binding, path: Path, many = false): readonly Content[] {
  let value = input;
  for (const [i, step] of binding.path.entries()) {
    const at = [...path, 'path', i];
    if (value.kind !== 'record') throw new ViewError('MISSING_FIELD', at);
    const matches = value.fields.filter(field => field.roleId === step.roleId &&
      (step.occurrenceId === undefined || field.occurrenceId === step.occurrenceId));
    if (!matches.length) throw new ViewError('MISSING_FIELD', at);
    if (many && i === binding.path.length - 1) {
      return matches.sort((a, b) => a.order - b.order).map(field => field.input);
    }
    if (matches.length !== 1) throw new ViewError('AMBIGUOUS_FIELD', at);
    value = matches[0].input;
  }
  return [value];
}

function asText(value: Content, path: Path) {
  if (value.kind !== 'value' || value.type !== 'text') throw new ViewError('INVALID_PROP', path);
  return value.value;
}

function project(node: TemplateNode, input: Content, path: Path): Header {
  const { key, props, component } = node;
  const at = (prop: string) => [...path, 'props', prop];
  const one = (name: string, binding: Binding) => select(input, binding, at(name))[0];
  const text = (name: string, source: string | Binding) => typeof source === 'string'
    ? source : asText(one(name, source), at(name));
  switch (component) {
    case 'Text':
      return { key, kind: 'text', attrs: { text: text('value', props.value) } };
    case 'Sequence': {
      const items = select(input, props.items, at('items'), true).map(item => asText(item, at('items')));
      return { key, kind: 'text', attrs: { text: items.join(text('separator', props.separator)) } };
    }
    case 'Angle': {
      const angle = one('hundredths', props.hundredths);
      const unit = asText(one('unit', props.unit), at('unit'));
      if (angle.kind !== 'value' || angle.type !== 'integer') throw new ViewError('INVALID_PROP', at('hundredths'));
      if (unit !== '0.01 degree') throw new ViewError('INVALID_PROP', at('unit'));
      const hundredths = angle.value;
      const digits = Math.abs(hundredths).toString().padStart(3, '0');
      const alt = (hundredths < 0 ? '−' : '') + digits.slice(0, -2) + '.' + digits.slice(-2) + '°';
      return { key, kind: 'angle', attrs: { hundredths, unit }, alt };
    }
    case 'Code': {
      const value = one('block', props.block);
      if (value.kind !== 'block' || value.block.kind !== 'code') throw new ViewError('INVALID_PROP', at('block'));
      const { kind, ...attrs } = value.block;
      return { key, kind, attrs };
    }
    case 'Table': {
      const value = one('block', props.block);
      if (value.kind !== 'block' || value.block.kind !== 'table') throw new ViewError('INVALID_PROP', at('block'));
      const columns = value.block.columns.map(({ id, label }) => ({ id, label }));
      const rows = value.block.rows.map(row => ({
        id: row.id,
        cells: row.cells.map(cell => {
          if (cell.kind !== 'value') throw new ViewError('INVALID_PROP', at('block'));
          const { kind, v, ...scalar } = cell;
          return scalar;
        }),
      }));
      return { key, kind: 'table', attrs: { columns, rows } };
    }
    case 'Figure': {
      const alt = text('alt', props.alt);
      if (!alt.trim()) throw new ViewError('INVALID_PROP', at('alt'));
      return { key, kind: 'figure', attrs: {}, resourceKey: props.resource, alt };
    }
    case 'Quiz':
    case 'Report':
      return { key, kind: components[component].output, attrs: {} };
  }
}

export interface BoundNode {
  component: ComponentName;
  data: Header;
  event?: Proposal['event'];
  slots: Record<string, BoundNode[]>;
}

/** Resolve every binding before mounting. No host metadata or future graph reads reach Vue. */
export function bind(node: TemplateNode, input: Content, path: Path): BoundNode {
  const data = project(node, input, path);
  const slots: Record<string, BoundNode[]> = {};
  if (node.slots) {
    for (const [name, items] of Object.entries(node.slots)) {
      slots[name] = items.map((item, i) => bind(item, input, [...path, 'slots', name, i]));
    }
  }
  if (node.component === 'Figure' && slots.fallback.every(({ data }) =>
    data.kind === 'text' && !data.attrs.text.trim())) {
    throw new ViewError('MISSING_FALLBACK', [...path, 'slots', 'fallback']);
  }
  return { component: node.component, data, slots, event: node.event };
}

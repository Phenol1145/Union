import type { Block } from '@uni/unidataset/medium';
import { BlockError, listData, plainData } from './blocks.js';
import { freeze } from './contracts.js';

const targets = ['preview', 'html', 'svg', 'pdf', 'docx'] as const;
export type BlockTarget = typeof targets[number];
export type BlockPin = Readonly<{ id: string; version: string }>;
export type BlockRegistration = BlockPin & {
  readonly kind: Block['kind'];
  readonly languages?: readonly string[];
  readonly targets: readonly BlockTarget[];
};
export type BlockSelection =
  | { status: 'selected'; pin: BlockPin }
  | { status: 'choice'; candidates: readonly BlockPin[] }
  | { status: 'fallback' };

function valid(ok: unknown): asserts ok {
  if (!ok) throw new BlockError('INVALID_REGISTRATION');
}

function entries<T extends string>(values: readonly T[]): T[] {
  const items = listData(values, 'INVALID_REGISTRATION');
  valid(items.length && new Set(items).size === items.length);
  valid(items.every(item => typeof item === 'string' && item.trim() === item && item.length));
  return items;
}

function registration(input: BlockRegistration): BlockRegistration {
  const { id, version, kind, languages, targets: formats } = plainData(input, 'INVALID_REGISTRATION');
  valid(Object.keys(input).every(k => ['id', 'version', 'kind', 'languages', 'targets'].includes(k)));
  valid(typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(id));
  valid(typeof version === 'string' && /^\d+(?:\.\d+){0,2}(?:-[a-zA-Z0-9.-]+)?$/.test(version));
  valid(kind === 'code' || kind === 'table');
  const requested = entries(formats);
  valid(requested.every(target => targets.includes(target)));
  valid(languages === undefined || kind === 'code');
  return { id, version, kind, targets: requested, ...(languages === undefined ? {} : { languages: entries(languages) }) };
}

/** Host-owned declarations only. Matching never imports a plugin or calls a renderer. */
export class BlockRegistry {
  readonly #registrations: readonly BlockRegistration[];

  constructor(inputs: readonly BlockRegistration[]) {
    const seen = new Set<string>();
    this.#registrations = freeze(listData(inputs, 'INVALID_REGISTRATION').map(input => {
      const entry = registration(input);
      const key = entry.id + '@' + entry.version;
      if (seen.has(key)) throw new BlockError('DUPLICATE_REGISTRATION');
      seen.add(key);
      return entry;
    }));
  }

  select(block: Block, target: BlockTarget, pin?: BlockPin): BlockSelection {
    plainData(block);
    valid(targets.includes(target));
    const candidates = this.#registrations
      .filter(entry => entry.kind === block.kind && entry.targets.includes(target) &&
        (!entry.languages || (block.kind === 'code' && entry.languages.includes(block.language))))
      .map(({ id, version }) => ({ id, version }));
    if (pin !== undefined) {
      plainData(pin, 'PIN_UNAVAILABLE');
      const match = candidates.find(entry => entry.id === pin.id && entry.version === pin.version);
      if (!match) throw new BlockError('PIN_UNAVAILABLE');
      return freeze({ status: 'selected', pin: match });
    }
    if (!candidates.length) return { status: 'fallback' };
    if (candidates.length > 1) return freeze({ status: 'choice', candidates });
    return freeze({ status: 'selected', pin: candidates[0] });
  }
}

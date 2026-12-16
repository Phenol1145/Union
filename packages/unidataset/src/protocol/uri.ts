import { DATASET_CATEGORIES, DatasetCategory } from '../core/types.js';
import { formatFragment, FragmentSelector, parseFragment } from './fragments.js';

export const UNIDATASET_PROTOCOL = 'unidataset:';

export interface DatasetReference {
  raw: string;
  category: DatasetCategory;
  id: string;
  fragment?: string;
  parsedFragment?: FragmentSelector;
}

/**
 * Parses a unidataset URI string into structured DatasetReference
 * Example: unidataset://code/theorem_add_comm#symbol=Nat.add_comm
 */
export function parseDatasetUri(uri: string): DatasetReference | null {
  if (typeof uri !== 'string' || !uri.startsWith(`${UNIDATASET_PROTOCOL}//`)) {
    return null;
  }

  try {
    // Custom robust parsing to avoid Node vs Browser WHATWG URL host/path inconsistencies
    const remainder = uri.slice(`${UNIDATASET_PROTOCOL}//`.length);
    const hashIndex = remainder.indexOf('#');
    const pathPart = hashIndex >= 0 ? remainder.slice(0, hashIndex) : remainder;
    const rawFragment = hashIndex >= 0 ? remainder.slice(hashIndex + 1) : undefined;

    const parts = pathPart.split('/').filter(Boolean);
    if (parts.length < 2) {
      return null;
    }

    const categoryCandidate = decodeURIComponent(parts[0]) as DatasetCategory;
    if (!DATASET_CATEGORIES.includes(categoryCandidate)) {
      return null;
    }

    // ID can contain slashes if encoded or joined
    const id = decodeURIComponent(parts.slice(1).join('/'));
    if (!id.trim()) {
      return null;
    }

    const parsedFragment = rawFragment !== undefined ? parseFragment(rawFragment) : undefined;

    return {
      raw: uri,
      category: categoryCandidate,
      id,
      fragment: rawFragment,
      parsedFragment,
    };
  } catch {
    return null;
  }
}

/**
 * Builds a standardized unidataset URI string
 */
export function buildDatasetUri(
  category: DatasetCategory,
  id: string,
  fragment?: FragmentSelector | string
): string {
  const encCategory = encodeURIComponent(category);
  const encId = encodeURIComponent(id);
  const base = `${UNIDATASET_PROTOCOL}//${encCategory}/${encId}`;

  if (!fragment) {
    return base;
  }

  const fragStr = typeof fragment === 'string' ? fragment.replace(/^#/, '') : formatFragment(fragment);
  return fragStr ? `${base}#${fragStr}` : base;
}

export function isDatasetUri(val: unknown): boolean {
  if (typeof val !== 'string') return false;
  return parseDatasetUri(val) !== null;
}

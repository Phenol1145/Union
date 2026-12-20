import { UNION_TYPE_ID_RE } from './typeRegistry.js';
import { readTypedFeatures, TypedFeatureError, type TypedFeature, type TypedFeatureFlags } from './typedFeatures.js';

/** A trusted host narrows its accepted feature set for one restored workspace. */
export class TypedRollout {
  private readonly grants = new Map<string, Set<TypedFeature>>();
  readonly features: TypedFeatureFlags;
  private sealed = false;

  constructor(private readonly workspace: string, features: Partial<TypedFeatureFlags> = {}) {
    if (typeof workspace !== 'string' || !workspace.trim()) throw new TypedFeatureError('INVALID_FEATURE');
    this.features = readTypedFeatures(features);
  }

  enable(typeId: string, target: TypedFeature): void {
    if (this.sealed) throw new TypedFeatureError('READ_ONLY');
    if (typeof typeId !== 'string' || !UNION_TYPE_ID_RE.test(typeId) ||
        !Object.hasOwn(this.features, target) || this.features[target] !== true) {
      throw new TypedFeatureError('FEATURE_DISABLED');
    }
    const set = this.grants.get(typeId) ?? new Set<TypedFeature>();
    set.add(target);
    this.grants.set(typeId, set);
  }

  disable(typeId: string, target: TypedFeature): void {
    this.grants.get(typeId)?.delete(target);
  }

  allows(workspace: string, typeId: string, target: TypedFeature): boolean {
    return workspace === this.workspace && !this.sealed && this.grants.get(typeId)?.has(target) === true;
  }

  require(workspace: string, typeId: string, target: TypedFeature): void {
    if (!this.allows(workspace, typeId, target)) this.rejectLegacyWrite();
  }

  /** Unversioned type writers cannot participate in this staged editor protocol. */
  rejectLegacyWrite(): never {
    throw new TypedFeatureError(this.sealed ? 'READ_ONLY' : 'FEATURE_DISABLED');
  }

  downgrade(): void {
    this.sealed = true;
    this.grants.clear();
  }
}

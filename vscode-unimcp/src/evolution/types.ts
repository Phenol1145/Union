export type SecurityTier = 'tier0_pure' | 'tier1_readonly' | 'tier2_network' | 'tier3_mutating';

export interface AuditResult {
  tier: SecurityTier;
  reasons: string[];
  imports: string[];
  calls: string[];
}

export interface ToolLibMetadata {
  name: string;
  language: 'python' | 'typescript';
  path: string;
  tier: SecurityTier;
  signatures: string[];
  docstring?: string;
  updatedAt: number;
}

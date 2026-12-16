import { AuditResult, SecurityTier } from './types';

export class ChainAuditor {
  private static MUTATING_PATTERNS = [
    /\b(fs\.write|fs\.unlink|fs\.rm|fs\.rename|fs\.mkdir)\b/,
    /\b(child_process|exec|execSync|spawn|spawnSync|fork)\b/,
    /\b(os\.system|subprocess|shutil\.rmtree|os\.remove)\b/,
    /\b(open\s*\([^)]*['"][wa\+]['"]\b)/
  ];

  private static NETWORK_PATTERNS = [
    /\b(fetch|axios|http\.request|https\.request|websocket|net\.connect)\b/,
    /\b(requests|urllib|aiohttp|httpx|socket)\b/,
    /from\s+urllib\b|import\s+requests\b|import\s+aiohttp\b/
  ];

  private static READONLY_PATTERNS = [
    /\b(fs\.readFile|fs\.readFileSync|fs\.readdir|fs\.readdirSync|fs\.stat)\b/,
    /\bopen\s*\([^)]*['"]r['"]/,
    /\b(path\.join|path\.resolve|os\.path)\b/
  ];

  public static auditCode(code: string): AuditResult {
    const imports: string[] = [];
    const calls: string[] = [];
    const reasons: string[] = [];
    let tier: SecurityTier = 'tier0_pure';

    // 1. 扫描 import / require 声明
    const importRegex = /(?:import\s+.*?from\s+['"](.*?)['"]|require\s*\(\s*['"](.*?)['"]\s*\)|import\s+([a-zA-Z0-9_]+))/g;
    let match;
    while ((match = importRegex.exec(code)) !== null) {
      const pkg = match[1] || match[2] || match[3];
      if (pkg) imports.push(pkg);
    }

    // 2. 检测变更高危特征 (Tier 3)
    for (const pat of this.MUTATING_PATTERNS) {
      if (pat.test(code)) {
        tier = 'tier3_mutating';
        reasons.push(`Matched mutating pattern: ${pat.toString()}`);
      }
    }

    // 3. 检测网络外联特征 (Tier 2)
    if (tier !== 'tier3_mutating') {
      for (const pat of this.NETWORK_PATTERNS) {
        if (pat.test(code)) {
          tier = 'tier2_network';
          reasons.push(`Matched network outbound pattern: ${pat.toString()}`);
        }
      }
    }

    // 4. 检测只读文件系统特征 (Tier 1)
    if (tier !== 'tier3_mutating' && tier !== 'tier2_network') {
      for (const pat of this.READONLY_PATTERNS) {
        if (pat.test(code)) {
          tier = 'tier1_readonly';
          reasons.push(`Matched readonly filesystem pattern: ${pat.toString()}`);
        }
      }
    }

    if (tier === 'tier0_pure') {
      reasons.push('No I/O, network or system mutating imports detected. Pure calculation.');
    }

    return {
      tier,
      reasons,
      imports,
      calls
    };
  }
}

import { describe, it, expect } from 'vitest';
import { ChainAuditor } from '../src/evolution/chainAuditor';
import { ToolLibraryManager } from '../src/evolution/toolLibraryManager';

describe('UniMCP Tool Evolution & ChainAuditor Security Tests', () => {
  it('identifies Tier 0: Pure functional code', () => {
    const code = `
      def add(a: int, b: int) -> int:
          return a + b
    `;
    const res = ChainAuditor.auditCode(code);
    expect(res.tier).toBe('tier0_pure');
  });

  it('identifies Tier 1: Readonly file system code', () => {
    const code = `
      import os
      with open("data.json", "r") as f:
          content = f.read()
    `;
    const res = ChainAuditor.auditCode(code);
    expect(res.tier).toBe('tier1_readonly');
  });

  it('identifies Tier 2: Network outbound requests', () => {
    const code = `
      import requests
      res = requests.get("https://api.arxiv.org")
    `;
    const res = ChainAuditor.auditCode(code);
    expect(res.tier).toBe('tier2_network');
  });

  it('identifies Tier 3: Mutating system actions and subprocess', () => {
    const code = `
      import subprocess
      subprocess.run(["rm", "-rf", "/tmp/test"])
    `;
    const res = ChainAuditor.auditCode(code);
    expect(res.tier).toBe('tier3_mutating');
  });

  it('extracts Python signatures cleanly', () => {
    const mgr = new ToolLibraryManager('/tmp');
    const py = `
      def crawl_paper(arxiv_id: str) -> dict:
          pass
      def format_summary(title: str, text: str):
          pass
    `;
    const sigs = mgr.extractSignatures(py, '.py');
    expect(sigs).toEqual([
      'crawl_paper(arxiv_id: str) -> dict',
      'format_summary(title: str, text: str)'
    ]);
  });
});

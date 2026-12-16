import * as fs from 'fs';
import * as path from 'path';
import { ToolLibMetadata } from './types';
import { ChainAuditor } from './chainAuditor';

export class ToolLibraryManager {
  private toolsDir: string;
  private libraries = new Map<string, ToolLibMetadata>();

  constructor(workspaceRoot?: string) {
    this.toolsDir = path.join(workspaceRoot || process.cwd(), '.unimap', 'tools');
  }

  public getToolsDirectory(): string {
    return this.toolsDir;
  }

  public ensureDirectoryExists(): void {
    if (!fs.existsSync(this.toolsDir)) {
      fs.mkdirSync(this.toolsDir, { recursive: true });
    }
  }

  public scanLibraries(): ToolLibMetadata[] {
    if (!fs.existsSync(this.toolsDir)) {
      return [];
    }

    this.libraries.clear();
    const files = fs.readdirSync(this.toolsDir);

    for (const f of files) {
      const fullPath = path.join(this.toolsDir, f);
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;

      const ext = path.extname(f);
      if (ext !== '.py' && ext !== '.ts' && ext !== '.js') continue;

      const content = fs.readFileSync(fullPath, 'utf8');
      const audit = ChainAuditor.auditCode(content);
      const signatures = this.extractSignatures(content, ext);

      const meta: ToolLibMetadata = {
        name: path.basename(f, ext),
        language: ext === '.py' ? 'python' : 'typescript',
        path: fullPath,
        tier: audit.tier,
        signatures,
        updatedAt: stat.mtimeMs
      };

      this.libraries.set(meta.name, meta);
    }

    return Array.from(this.libraries.values());
  }

  public extractSignatures(content: string, ext: string): string[] {
    const sigs: string[] = [];
    if (ext === '.py') {
      const fnRegex = /def\s+([a-zA-Z0-9_]+\s*\([^)]*\)(?:\s*->\s*[^:]+)?):/g;
      let m;
      while ((m = fnRegex.exec(content)) !== null) {
        sigs.push(m[1].trim());
      }
    } else {
      const fnRegex = /(?:export\s+)?(?:async\s+)?function\s+([a-zA-Z0-9_]+\s*\([^)]*\)(?:\s*:\s*[^{]+)?)/g;
      let m;
      while ((m = fnRegex.exec(content)) !== null) {
        sigs.push(m[1].trim());
      }
    }
    return sigs;
  }

  public registerToolFile(fileName: string, code: string): ToolLibMetadata {
    this.ensureDirectoryExists();
    const fullPath = path.join(this.toolsDir, fileName);
    fs.writeFileSync(fullPath, code, 'utf8');
    const ext = path.extname(fileName);
    const audit = ChainAuditor.auditCode(code);
    const signatures = this.extractSignatures(code, ext);

    const meta: ToolLibMetadata = {
      name: path.basename(fileName, ext),
      language: ext === '.py' ? 'python' : 'typescript',
      path: fullPath,
      tier: audit.tier,
      signatures,
      updatedAt: Date.now()
    };

    this.libraries.set(meta.name, meta);
    return meta;
  }

  public getLibrary(name: string): ToolLibMetadata | undefined {
    return this.libraries.get(name);
  }

  public listLibraries(): ToolLibMetadata[] {
    return Array.from(this.libraries.values());
  }
}

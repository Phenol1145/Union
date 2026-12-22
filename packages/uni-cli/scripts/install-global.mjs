#!/usr/bin/env node
/**
 * install-global.mjs - 将 UniDataEngine CLI 与兼容命令软链安装到目标 bin 目录
 *
 * 用法:
 *   node scripts/install-global.mjs [--bin-dir <dir>]
 *
 * 默认 bin 目录: ~/.local/bin
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const LINK_NAMES = Object.keys(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).bin);

function expandHome(p) {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function parseBinDir(argv) {
  let binDir = path.join(os.homedir(), '.local', 'bin');
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--bin-dir' && i + 1 < argv.length) {
      binDir = expandHome(argv[++i]);
    } else if (arg.startsWith('--bin-dir=')) {
      binDir = expandHome(arg.slice('--bin-dir='.length));
    } else if (arg === '--help' || arg === '-h') {
      console.log('用法: node scripts/install-global.mjs [--bin-dir <dir>]');
      console.log('默认目标目录: ~/.local/bin');
      process.exit(0);
    } else {
      console.error(`未知参数: ${arg}`);
      process.exit(1);
    }
  }
  return path.resolve(binDir);
}

function atomicSymlink(targetPath, linkPath) {
  try {
    const st = fs.lstatSync(linkPath);
    if (st.isDirectory()) {
      throw new Error(`目标路径是目录，无法覆盖为符号链接: ${linkPath}`);
    }
  } catch (e) {
    if (e && e.code !== 'ENOENT') throw e;
  }
  const tmpPath = `${linkPath}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.symlinkSync(targetPath, tmpPath);
    fs.renameSync(tmpPath, linkPath);
  } catch (e) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw e;
  }
}

function isDirInPath(dir) {
  const resolvedDir = path.resolve(dir);
  const envPath = process.env.PATH ?? '';
  return envPath
    .split(path.delimiter)
    .filter(Boolean)
    .some((entry) => path.resolve(expandHome(entry)) === resolvedDir);
}

function main() {
  const binDir = parseBinDir(process.argv.slice(2));
  const scriptRealPath = fs.realpathSync(fileURLToPath(import.meta.url));
  const targetBin = path.resolve(path.dirname(scriptRealPath), '../bin/uni.mjs');

  if (!fs.existsSync(targetBin)) {
    console.error(`错误: 未找到 CLI 入口文件 ${targetBin}`);
    process.exit(1);
  }

  fs.mkdirSync(binDir, { recursive: true });
  fs.chmodSync(targetBin, 0o755);

  console.log(`安装目标目录: ${binDir}`);
  for (const name of LINK_NAMES) {
    const linkPath = path.join(binDir, name);
    atomicSymlink(targetBin, linkPath);
    console.log(`  [OK] ${linkPath} -> ${targetBin}`);
  }

  if (!isDirInPath(binDir)) {
    console.log('');
    console.log(`提示: ${binDir} 当前不在 PATH 环境变量中，请将其添加到 Shell 配置:`);
    console.log(`  export PATH="${binDir}:$PATH"`);
  } else {
    console.log('');
    console.log(`已就绪: 可直接执行 ${LINK_NAMES.map(name => name + ' --help').join(' / ')}`);
  }
}

main();

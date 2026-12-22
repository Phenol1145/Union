import * as path from 'node:path';

export function isDirectoryCycle(fromAbs: string, toAbs: string, paths: typeof path.win32 = path): boolean {
  const rel = paths.relative(fromAbs, toAbs);
  // win32.relative folds case. Only a leaf rename in the same directory may
  // bypass the empty relative path check. movePath still verifies collisions.
  if (!rel) {
    const from = paths.resolve(fromAbs);
    const to = paths.resolve(toAbs);
    return from === to || paths.dirname(from) !== paths.dirname(to)
      || paths.basename(from).toLowerCase() !== paths.basename(to).toLowerCase();
  }
  return rel !== '..' && !rel.startsWith('..' + paths.sep) && !paths.isAbsolute(rel);
}

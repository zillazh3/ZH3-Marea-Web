import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const forbidden = Buffer.from([115, 108, 95, 115, 107, 95]);

/** Return filenames only: diagnostics must never echo credential contents. */
export async function findForbiddenKeys(paths: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  for (const path of paths) {
    if (!existsSync(path)) continue;
    const entries = await readdir(path, { withFileTypes: true }).catch(() => null);
    if (entries) {
      const children = entries
        .filter((entry) => !entry.isSymbolicLink())
        .map((entry) => join(path, entry.name));
      found.push(...(await findForbiddenKeys(children)));
    } else if ((await readFile(path)).includes(forbidden)) {
      found.push(path);
    }
  }
  return found.sort();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const files = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    {
      cwd: root,
      encoding: 'utf8',
    },
  )
    .split('\0')
    .filter(Boolean)
    .map((path) => join(root, path));
  if (!process.argv.includes('--source-only')) files.push(join(root, 'dist'));
  const found = await findForbiddenKeys(files);
  if (found.length) {
    console.error(`Forbidden secret-key prefix found in:\n${found.join('\n')}`);
    process.exitCode = 1;
  } else {
    console.log('Public-key safety check passed.');
  }
}

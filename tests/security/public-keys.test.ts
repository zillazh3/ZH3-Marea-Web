import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { findForbiddenKeys } from '../../tools/check-public-keys';

const temporary: string[] = [];
afterEach(async () => {
  await Promise.all(temporary.map((path) => rm(path, { recursive: true, force: true })));
  temporary.length = 0;
});

it('rejects the forbidden prefix in source and emitted files without exposing key values', async () => {
  const root = await mkdtemp(join(tmpdir(), 'marea-public-keys-'));
  temporary.push(root);
  await mkdir(join(root, 'assets'));
  const secret = Buffer.from([115, 108, 95, 115, 107, 95]).toString() + 'test';
  await writeFile(join(root, 'source.ts'), `const key = '${secret}';`);
  await writeFile(join(root, 'assets', 'bundle.js'), secret);
  await writeFile(join(root, 'public.ts'), 'sl_pk_REPLACE_ME');
  expect(await findForbiddenKeys([root])).toEqual([
    join(root, 'assets', 'bundle.js'),
    join(root, 'source.ts'),
  ]);
});

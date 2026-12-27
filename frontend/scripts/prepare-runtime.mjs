import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';
const root = fileURLToPath(new URL('../../', import.meta.url));
const revision = '48352c15cf394d0dbc1bd30f9681b0cbac625a4f';
let runtime = root;
if (!existsSync(join(root, 'demo-fixtures/notes-mcp/policy.mts'))) {
  runtime = join(root, 'frontend/node_modules/.agentgate-runtime');
  const paths = execFileSync(
    'git',
    [
      'ls-tree',
      '-r',
      '--name-only',
      revision,
      '--',
      'tsconfig.base.json',
      'sandbox/src',
      'sandbox/tsconfig.json',
      'sandbox/package.json',
      'demo-fixtures/notes-mcp',
      'demo-fixtures/patched-notes-mcp',
    ],
    { cwd: root, encoding: 'utf8' },
  )
    .trim()
    .split('\n');
  for (const item of paths) {
    const path = item.trim();
    if (!/^[\w./-]+$/.test(path) || path.split('/').includes('..'))
      throw new Error('Invalid runtime path');
    const dest = join(runtime, path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(
      dest,
      execFileSync('git', ['show', revision + ':' + path], { cwd: root }),
    );
  }
}
execFileSync(
  process.execPath,
  [
    join(root, 'node_modules/typescript/bin/tsc'),
    '-p',
    join(runtime, 'sandbox/tsconfig.json'),
  ],
  { cwd: root, stdio: 'inherit' },
);

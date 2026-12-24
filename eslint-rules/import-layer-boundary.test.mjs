import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import tsParser from '@typescript-eslint/parser';
import { Linter, RuleTester } from 'eslint';
import { useImportGraphFixture } from './import-graph-fixture.mjs';
import rule from './import-layer-boundary.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

// core/entry.ts -> neutral/bridge.mjs (the .mts) -> cli/run.ts -> core, and more: see the fixture.
const root = useImportGraphFixture();

const options = [{ root }];
const fixtureFile = (file) => path.join(root, file);
const layer = (line) => ({ messageId: 'layer', line });
const unresolved = (line) => ({ messageId: 'unresolved', line });

new RuleTester({ languageOptions: { parser: tsParser } }).run('import-layer-boundary', rule, {
  valid: [
    { filename: fixtureFile('main.ts'), code: "import { v } from './v.js';", options },
    { filename: path.join(os.tmpdir(), 'outside.ts'), code: "import '../cli/run.js';", options },
  ],
  invalid: [
    {
      name: 'core leaves through a neutral folder: flagged where core imports it',
      filename: fixtureFile('core/entry.ts'),
      code: "import '../neutral/bridge.mjs';",
      options,
      errors: [layer(1)],
    },
    {
      name: 'the same path in an unsaved new core file',
      filename: fixtureFile('core/new.ts'),
      code: "export const x = 1;\nimport '../neutral/bridge.mjs';",
      options,
      errors: [layer(2)],
    },
    {
      name: 'and on its last hop',
      filename: fixtureFile('neutral/bridge.mts'),
      code: "import '../cli/run.js';",
      options,
      errors: [layer(1)],
    },
    {
      name: 'on the import, not on an earlier string that looks like its path',
      filename: fixtureFile('core/entry.ts'),
      code: "const hint = '../cli/run.js';\nimport type { Run } from '../cli/run.js';",
      options,
      errors: [{ ...layer(2), column: 26 }],
    },
    {
      name: 'an import() whose target is a + chain of strings, on the import',
      filename: fixtureFile('core/entry.ts'),
      code: "export const a = 1;\nexport const run = () => import('../cli/' + 'run.js');",
      options,
      errors: [layer(2)],
    },
    {
      name: 'a direct import type',
      filename: fixtureFile('core/entry.ts'),
      code: "import type { Run } from '../cli/run.js';",
      options,
      errors: [layer(1)],
    },
    {
      name: 'a direct import()',
      filename: fixtureFile('core/entry.ts'),
      code: "export const run = () => import('../cli/run.js');",
      options,
      errors: [layer(1)],
    },
    {
      name: 'a path that passes back through core: core -> utils -> core -> utils -> server',
      filename: fixtureFile('core/reach.ts'),
      code: "import '../utils/hop.js';",
      options,
      errors: [layer(1)],
    },
    {
      name: 'an extensionless import the scan cannot follow',
      filename: fixtureFile('core/entry.ts'),
      code: "import { x } from '../server/x';",
      options,
      errors: [unresolved(1)],
    },
    {
      name: 'two computed import()s: one report each, on its own line',
      filename: fixtureFile('core/entry.ts'),
      code: 'export const a = (n: string) => import(n);\nexport const b = (n: string) => import(n);',
      options,
      errors: [unresolved(1), unresolved(2)],
    },
    {
      name: 'a computed import()',
      filename: fixtureFile('core/entry.ts'),
      code: 'export const load = (name: string) =>\n  import(name);',
      options,
      errors: [unresolved(2)],
    },
  ],
});

describe('a long-running ESLint process', () => {
  it('re-resolves unchanged files when a file is added', async (t) => {
    // An editor keeps one process; a new file can change what an unchanged import resolves to.
    const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'import-rules-')));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(path.join(dir, 'core'));
    writeFileSync(path.join(dir, 'core', 'a.ts'), "import '../neutral/n.js';");
    const linter = new Linter({ cwd: dir });
    const config = {
      files: ['**/*.ts'],
      languageOptions: { parser: tsParser },
      plugins: { gitnexus: { rules: { 'import-layer-boundary': rule } } },
      rules: { 'gitnexus/import-layer-boundary': ['error', { root: dir }] },
    };
    const lint = () =>
      linter
        .verify("import '../neutral/n.js';", config, path.join(dir, 'core', 'a.ts'))
        .map((m) => m.messageId);

    assert.deepEqual(lint(), ['unresolved']);
    mkdirSync(path.join(dir, 'neutral'));
    mkdirSync(path.join(dir, 'cli'));
    writeFileSync(path.join(dir, 'neutral', 'n.ts'), "import '../cli/c.js';");
    writeFileSync(path.join(dir, 'cli', 'c.ts'), '');
    await new Promise((resolve) => setTimeout(resolve, 2100)); // past REFRESH_MS
    assert.deepEqual(lint(), ['layer']);
  });
});

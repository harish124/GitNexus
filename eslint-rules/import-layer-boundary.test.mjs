import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import tsParser from '@typescript-eslint/parser';
import { RuleTester } from 'eslint';
import rule from './import-layer-boundary.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

// The Vitest scanner fixture: core/entry.ts -> neutral/bridge.mjs (the .mts) -> cli/run.ts -> core.
const gitnexusDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'gitnexus');
const { tsImport } = createRequire(path.join(gitnexusDir, 'package.json'))('tsx/esm/api');
const fixture = path.join(gitnexusDir, 'test', 'helpers', 'import-graph-fixture.ts');
const root = (await tsImport(fixture, import.meta.url)).writeImportGraphFixture();
after(() => rmSync(root, { recursive: true, force: true }));

const options = [{ root }];
const fixtureFile = (file) => path.join(root, file);
const layer = (line) => ({ messageId: 'layer', line });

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
  ],
});

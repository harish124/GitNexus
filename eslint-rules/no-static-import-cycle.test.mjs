import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import tsParser from '@typescript-eslint/parser';
import { RuleTester } from 'eslint';
import rule from './no-static-import-cycle.mjs';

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
const cycle = { messageId: 'cycle', line: 1 };

new RuleTester({ languageOptions: { parser: tsParser } }).run('no-static-import-cycle', rule, {
  valid: [
    {
      name: 'an import type does not close the cycle',
      filename: fixtureFile('cli/run.ts'),
      code: "import type { Entry } from '../core/entry.js';",
      options,
    },
    {
      name: 'nor does an import()',
      filename: fixtureFile('cli/run.ts'),
      code: "export const entry = () => import('../core/entry.js');",
      options,
    },
  ],
  invalid: [
    {
      name: 'the saved cycle, after unsaved edits in another file broke it',
      filename: fixtureFile('neutral/bridge.mts'),
      code: "import '../cli/run.js';",
      options,
      errors: [cycle],
    },
    {
      name: 'the saved cycle, in the file that closes it',
      filename: fixtureFile('cli/run.ts'),
      code: "import '../core/entry.js';",
      options,
      errors: [cycle],
    },
  ],
});

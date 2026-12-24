import path from 'node:path';
import { describe, it } from 'node:test';
import tsParser from '@typescript-eslint/parser';
import { RuleTester } from 'eslint';
import { useImportGraphFixture } from './import-graph-fixture.mjs';
import rule from './no-static-import-cycle.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

// core/entry.ts -> neutral/bridge.mjs (the .mts) -> cli/run.ts -> core, and more: see the fixture.
const root = useImportGraphFixture();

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

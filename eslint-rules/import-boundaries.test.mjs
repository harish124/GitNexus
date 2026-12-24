import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import tsParser from '@typescript-eslint/parser';
import { RuleTester } from 'eslint';
import importLayerBoundary from './import-layer-boundary.mjs';
import noStaticImportCycle from './no-static-import-cycle.mjs';

RuleTester.describe = describe;
RuleTester.it = it;

// Files on disk; each test lints one more file from its own text, as an editor would.
const root = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'import-rules-')));
after(() => rmSync(root, { recursive: true, force: true }));
const disk = {
  'cli/b.ts': 'export const b = 1;',
  'utils/v.ts': 'export const v = 1;',
  'core/t.ts': "import { u } from '../utils/u.js';",
  'utils/u.ts': 'export const u = 1;',
  'cyc/x.ts': "import { y } from './y.js';",
  'cyc/y.ts': 'export const y = 1;',
  'cyc/p.ts': "import { q } from './q.js';",
  'cyc/q.ts': 'export type Q = 1;',
  'cyc/r.ts': "import { s } from './s.js';",
  'cyc/s.ts': 'export const s = 1;',
};
for (const [file, text] of Object.entries(disk)) {
  mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

const tester = new RuleTester({ languageOptions: { parser: tsParser } });
const at = (file) => path.join(root, file);
const options = [{ root }];

tester.run('import-layer-boundary', importLayerBoundary, {
  valid: [
    { filename: at('core/clean.ts'), code: "import { v } from '../utils/v.js';", options },
    { filename: path.join(os.tmpdir(), 'outside.ts'), code: "import '../cli/b.js';", options },
  ],
  invalid: [
    {
      name: 'direct core -> cli import, type-only included',
      filename: at('core/direct.ts'),
      code: "export const a = 1;\nimport type { B } from '../cli/b.js';",
      options,
      errors: [{ messageId: 'layer', line: 2 }],
    },
    {
      name: 'core -> utils -> cli, reported on the last hop',
      filename: at('utils/u.ts'),
      code: "import { b } from '../cli/b.js';\nexport const u = b;",
      options,
      errors: [{ messageId: 'layer', line: 1 }],
    },
  ],
});

tester.run('no-static-import-cycle', noStaticImportCycle, {
  valid: [
    { filename: at('cyc/q.ts'), code: "import type { P } from './p.js';", options },
    { filename: at('cyc/s.ts'), code: "export const s = () => import('./r.js');", options },
  ],
  invalid: [
    {
      name: 'a static import that closes a cycle',
      filename: at('cyc/y.ts'),
      code: "import { x } from './x.js';\nexport const y = x;",
      options,
      errors: [{ messageId: 'cycle', line: 1 }],
    },
  ],
});

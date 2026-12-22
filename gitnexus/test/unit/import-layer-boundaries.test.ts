import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { findImportCycles } from '../../src/core/graph/import-cycles.js';
import {
  BASELINE_INITIALIZATION_CYCLES,
  BASELINE_LAYER_VIOLATIONS,
} from '../helpers/import-boundary-baseline.js';
import {
  findLayerViolations,
  scanSourceImports,
  type SourceImport,
} from '../helpers/source-import-graph.js';

/** `core` is the engine; the layers that sit on top of it must not leak back into it. */
const LOWER_LAYER = 'core';
const UPPER_LAYERS = ['cli', 'mcp', 'server'];

const srcRoot = path.resolve(__dirname, '../../src');
const edges = scanSourceImports(srcRoot);

const describeEdge = (e: SourceImport): string => `${e.source} -> ${e.target} (${e.kind})`;

const edge = (source: string, target: string, kind: SourceImport['kind'] = 'static') => ({
  source,
  target,
  kind,
});

/** What is in `actual` but not `accepted`, and what `accepted` lists that no longer exists. */
function diffBaseline(actual: readonly string[], accepted: readonly string[]) {
  const known = new Set(accepted);
  const present = new Set(actual);
  return {
    added: actual.filter((entry) => !known.has(entry)),
    stale: accepted.filter((entry) => !present.has(entry)),
  };
}

describe('import layer boundaries', () => {
  it('keeps core from importing cli, mcp or server beyond the baseline', () => {
    const actual = findLayerViolations(edges, LOWER_LAYER, UPPER_LAYERS).map(describeEdge);
    const { added } = diffBaseline(actual, BASELINE_LAYER_VIOLATIONS);
    expect(added, 'new core -> cli/mcp/server imports; move the shared code into core').toEqual([]);
  });

  it('has no layer baseline entry that was already fixed', () => {
    const actual = findLayerViolations(edges, LOWER_LAYER, UPPER_LAYERS).map(describeEdge);
    const { stale } = diffBaseline(actual, BASELINE_LAYER_VIOLATIONS);
    expect(stale, 'fixed; delete these lines from import-boundary-baseline.ts').toEqual([]);
  });

  it('adds no static initialization cycle beyond the baseline', () => {
    const report = findImportCycles(
      edges.filter((e) => e.kind === 'static').map(({ source, target }) => ({ source, target })),
    );
    expect(report.enumeration, 'cycle search hit its bound; it cannot vouch for new cycles').toBe(
      'complete',
    );
    const actual = report.enumeration === 'complete' ? report.cycles.map((c) => c.join(' > ')) : [];
    const { added, stale } = diffBaseline(actual, BASELINE_INITIALIZATION_CYCLES);
    expect(added, 'new static import cycles; break the cycle or import lazily').toEqual([]);
    expect(stale, 'fixed; delete these lines from import-boundary-baseline.ts').toEqual([]);
  });

  it('scans the real sources, with every import kind present', () => {
    // A scanner that silently finds nothing would pass every check above.
    expect(edges.length).toBeGreaterThan(1000);
    for (const kind of ['static', 'deferred', 'type-only'] as const) {
      expect(
        edges.some((e) => e.kind === kind),
        `no ${kind} imports found`,
      ).toBe(true);
    }
  });
});

describe('findLayerViolations', () => {
  it('reports a direct import from the lower layer', () => {
    const direct = edge('core/a.ts', 'mcp/b.ts');
    expect(findLayerViolations([direct], 'core', ['mcp'])).toEqual([direct]);
  });

  it('reports a transitive import through a neutral layer, on its last hop', () => {
    const hop = edge('utils/shared.ts', 'cli/c.ts');
    const reported = findLayerViolations([edge('core/a.ts', 'utils/shared.ts'), hop], 'core', [
      'cli',
    ]);
    expect(reported).toEqual([hop]);
  });

  it('ignores upper-layer files that core never reaches', () => {
    const unrelated = edge('server/a.ts', 'mcp/b.ts');
    expect(findLayerViolations([unrelated], 'core', ['mcp', 'server'])).toEqual([]);
  });

  it('does not follow edges out of an upper layer', () => {
    const edgesOut = [edge('core/a.ts', 'mcp/b.ts'), edge('mcp/b.ts', 'cli/c.ts')];
    expect(findLayerViolations(edgesOut, 'core', ['mcp', 'cli'])).toEqual([edgesOut[0]]);
  });
});

describe('scanSourceImports', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'import-graph-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const write = (file: string, text: string): void => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  for (const file of ['t', 'v', 'd', 'r', 'i', 'rt', 'ti', 'mix', 'n']) write(`${file}.ts`, '');
  write('dir/index.ts', '');
  write(
    'main.ts',
    [
      "import { v } from './v.js';",
      "import type { T } from './t.js';",
      "import { type A, type B } from './ti.js';",
      "import { type C, value } from './mix.js';",
      "import './n.js';",
      "export { r } from './r.js';",
      "export type { RT } from './rt.js';",
      "import * as dir from './dir/index.js';",
      "import 'node:fs';",
      "import external from 'zod';",
      "export const lazy = () => import('./d.js');",
      "export type Inline = import('./i.js').Shape;",
    ].join('\n'),
  );

  it('classifies static, type-only and deferred imports', () => {
    const kinds = Object.fromEntries(
      scanSourceImports(root)
        .filter((e) => e.source === 'main.ts')
        .map((e) => [e.target, e.kind]),
    );
    expect(kinds).toEqual({
      'v.ts': 'static',
      't.ts': 'type-only',
      'ti.ts': 'type-only',
      'mix.ts': 'static',
      'n.ts': 'static',
      'r.ts': 'static',
      'rt.ts': 'type-only',
      'dir/index.ts': 'static',
      'd.ts': 'deferred',
      'i.ts': 'type-only',
    });
  });
});

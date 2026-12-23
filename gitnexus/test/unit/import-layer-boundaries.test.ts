import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  BASELINE_COMPUTED_IMPORTS,
  BASELINE_INITIALIZATION_CYCLES,
  BASELINE_LAYER_VIOLATIONS,
} from '../helpers/import-boundary-baseline.js';
import {
  describeEdge,
  findInitializationCycles,
  findLayerViolations,
  scanSourceImports,
  type SourceImport,
} from '../helpers/source-import-graph.js';

/** `core` is the engine; the layers that sit on top of it must not leak back into it. */
const LOWER_LAYER = 'core';
const UPPER_LAYERS = ['cli', 'mcp', 'server'];

const srcRoot = path.resolve(__dirname, '../../src');
const scan = scanSourceImports(srcRoot);
const { edges } = scan;

const edge = (source: string, target: string, kind: SourceImport['kind'] = 'static') => ({
  source,
  target,
  kind,
});

/**
 * What is in `actual` but not `accepted`, and what `accepted` lists that no
 * longer exists. Counts occurrences, so a second identical entry is still new.
 */
function diffBaseline(actual: readonly string[], accepted: readonly string[]) {
  const remaining = new Map<string, number>();
  for (const entry of accepted) remaining.set(entry, (remaining.get(entry) ?? 0) + 1);
  const added: string[] = [];
  for (const entry of actual) {
    const left = remaining.get(entry) ?? 0;
    if (left > 0) remaining.set(entry, left - 1);
    else added.push(entry);
  }
  const stale = [...remaining].flatMap(([entry, left]) => Array<string>(left).fill(entry));
  return { added, stale };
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
    const { added, stale } = diffBaseline(
      findInitializationCycles(edges),
      BASELINE_INITIALIZATION_CYCLES,
    );
    expect(added, 'new static import cycles; break the cycle or import lazily').toEqual([]);
    expect(stale, 'fixed; delete these lines from import-boundary-baseline.ts').toEqual([]);
  });

  it('scans the real sources completely, with every import kind present', () => {
    // A scanner that silently finds nothing, or drops imports, would pass every check above.
    expect(scan.fileCount).toBeGreaterThan(0);
    const { added, stale } = diffBaseline(scan.unresolved, BASELINE_COMPUTED_IMPORTS);
    expect(added, 'imports the scan cannot follow; use a literal relative path').toEqual([]);
    expect(stale, 'fixed; delete these lines from import-boundary-baseline.ts').toEqual([]);
    expect(edges.length).toBeGreaterThan(1000);
    for (const kind of ['static', 'deferred', 'type-only'] as const) {
      expect(
        edges.some((e) => e.kind === kind),
        `no ${kind} imports found`,
      ).toBe(true);
    }
  });
});

/** The gate as the real-source tests apply it: what is new against a baseline. */
const newViolations = (found: readonly SourceImport[], baseline: readonly string[]) =>
  diffBaseline(found.map(describeEdge), baseline).added;

describe('baseline gate on synthetic graphs', () => {
  const baseline = ['core/a.ts -> mcp/old.ts (static)'];
  const baselinedEdge = edge('core/a.ts', 'mcp/old.ts');

  it('fails on a new direct core -> upper edge', () => {
    const added = edge('core/a.ts', 'cli/new.ts');
    expect(
      newViolations(findLayerViolations([baselinedEdge, added], 'core', UPPER_LAYERS), baseline),
    ).toEqual([describeEdge(added)]);
  });

  it('fails on a new transitive edge, even when type-only or deferred', () => {
    const hop = edge('utils/u.ts', 'server/s.ts', 'type-only');
    const found = findLayerViolations(
      [baselinedEdge, edge('core/a.ts', 'utils/u.ts', 'deferred'), hop],
      'core',
      UPPER_LAYERS,
    );
    expect(newViolations(found, baseline)).toEqual([describeEdge(hop)]);
  });

  it('fails on a second identical entry when the baseline lists it once', () => {
    const entry = 'cli/w.ts: <computed import()>';
    expect(diffBaseline([entry, entry], [entry]).added).toEqual([entry]);
  });

  it('fails on a new static cycle', () => {
    const cycles = findInitializationCycles([
      edge('a.ts', 'b.ts'),
      edge('b.ts', 'a.ts'),
      edge('x.ts', 'y.ts'),
      edge('y.ts', 'x.ts'),
    ]);
    expect(diffBaseline(cycles, ['a.ts > b.ts > a.ts']).added).toEqual(['x.ts > y.ts > x.ts']);
  });

  it('passes a cycle closed by a type-only or deferred import', () => {
    for (const kind of ['type-only', 'deferred'] as const) {
      expect(findInitializationCycles([edge('x.ts', 'y.ts'), edge('y.ts', 'x.ts', kind)])).toEqual(
        [],
      );
    }
  });

  it('fails when the cycle search cannot finish', () => {
    // Every pair of 10 files imports each other: far more elementary cycles than the search cap.
    const files = Array.from({ length: 10 }, (_, i) => `f${i}.ts`);
    const complete = files.flatMap((a) => files.filter((b) => b !== a).map((b) => edge(a, b)));
    expect(() => findInitializationCycles(complete)).toThrow(/cycle search was/);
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
  for (const file of ['t', 'v', 'd', 'r', 'i', 'rt', 'ta', 'ti', 'mix', 'n'])
    write(`${file}.ts`, '');
  write('dir/index.ts', '');
  write('comp/index.tsx', '');
  write('esm.mts', '');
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
      "export type * from './ta.js';",
      "import { esm } from './esm.mjs';",
      "import * as dir from './dir/index.js';",
      "import * as comp from './comp';",
      "import 'node:fs';",
      "import external from 'zod';",
      "export const lazy = () => import('./d.js');",
      "export type Inline = import('./i.js').Shape;",
    ].join('\n'),
  );
  write('broken.ts', "import { gone } from './missing.js';");
  write('computed.ts', 'export const load = (name: string) => import(name);');

  it('classifies static, type-only and deferred imports', () => {
    const kinds = Object.fromEntries(
      scanSourceImports(root)
        .edges.filter((e) => e.source === 'main.ts')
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
      'ta.ts': 'type-only',
      'esm.mts': 'static',
      'dir/index.ts': 'static',
      'comp/index.tsx': 'static',
      'd.ts': 'deferred',
      'i.ts': 'type-only',
    });
  });

  it('reports relative and computed imports it cannot resolve', () => {
    expect(scanSourceImports(root).unresolved).toEqual([
      'broken.ts: ./missing.js',
      'computed.ts: <computed import()>',
    ]);
  });
});

/**
 * The import graph behind `import-layer-boundary` and `no-static-import-cycle`.
 *
 * ESLint checks one file at a time, but both checks need every file's imports.
 * This module scans the whole source tree once, with the same TypeScript code
 * the Vitest gate in gitnexus/test/unit/import-layer-boundaries.test.ts uses,
 * then keeps it fresh: the file being linted is re-read from its live text,
 * and files changed on disk are re-read at most every REFRESH_MS.
 */
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const gitnexusDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'gitnexus');
export const SOURCE_ROOT = path.join(gitnexusDir, 'src');
const REFRESH_MS = 2000;

// Loaded up front because rules are synchronous. A failed load only fails
// when a rule runs, so linting other packages works without gitnexus installed.
let scanner;
let baseline;
let loadError;
try {
  const { tsImport } = createRequire(path.join(gitnexusDir, 'package.json'))('tsx/esm/api');
  const helpers = path.join(gitnexusDir, 'test', 'helpers');
  scanner = await tsImport(path.join(helpers, 'source-import-graph.ts'), import.meta.url);
  baseline = await tsImport(path.join(helpers, 'import-boundary-baseline.ts'), import.meta.url);
} catch (cause) {
  loadError = new Error(
    'import boundary rules need the gitnexus packages: run `npm ci` in gitnexus/',
    { cause },
  );
}

/** Per source root: each file's text, mtime and imports, plus the last analysis. */
const graphs = new Map();

function parsed(root, file, text, mtimeMs, sourceFiles) {
  return { mtimeMs, text, ...scanner.importsOfFile(root, file, text, sourceFiles) };
}

function refreshFromDisk(graph, root) {
  const files = scanner.listSourceFiles(root);
  graph.sourceFiles = new Set(files);
  for (const file of graph.byFile.keys()) {
    if (graph.sourceFiles.has(file)) continue;
    graph.byFile.delete(file);
    graph.result = undefined;
  }
  for (const file of files) {
    const full = path.join(root, file);
    const { mtimeMs } = statSync(full);
    if (graph.byFile.get(file)?.mtimeMs === mtimeMs) continue;
    graph.byFile.set(
      file,
      parsed(root, file, readFileSync(full, 'utf8'), mtimeMs, graph.sourceFiles),
    );
    graph.result = undefined;
  }
  graph.checkedAt = Date.now();
}

/**
 * New layer violations and cycles against the baseline, with `text` standing
 * in for `filename` on disk. Undefined when `filename` is outside `root`.
 */
export function analyse(root, filename, text) {
  if (loadError) throw loadError;
  const rel = path.relative(root, filename).split(path.sep).join('/');
  if (rel.startsWith('..') || path.isAbsolute(rel) || !scanner.SOURCE_FILE.test(rel)) {
    return undefined;
  }

  let graph = graphs.get(root);
  if (!graph) graphs.set(root, (graph = { byFile: new Map(), checkedAt: 0 }));
  if (Date.now() - graph.checkedAt > REFRESH_MS) refreshFromDisk(graph, root);

  if (graph.byFile.get(rel)?.text !== text) {
    // Unsaved edits: mtime -1 makes the next refresh re-read the saved file.
    graph.byFile.set(rel, parsed(root, rel, text, -1, graph.sourceFiles));
    graph.result = undefined;
  }

  if (!graph.result) {
    const edges = [...graph.byFile.values()].flatMap((entry) => entry.edges);
    const acceptedEdges = new Set(baseline.BASELINE_LAYER_VIOLATIONS);
    const acceptedCycles = new Set(baseline.BASELINE_INITIALIZATION_CYCLES);
    graph.result = {
      layer: scanner
        .findLayerViolations(edges, baseline.LOWER_LAYER, baseline.UPPER_LAYERS)
        .filter((e) => !acceptedEdges.has(scanner.describeEdge(e))),
      cycles: scanner.findInitializationCycles(edges).filter((cycle) => !acceptedCycles.has(cycle)),
    };
  }
  const resolve = (specifier) => scanner.resolveRelative(root, rel, specifier, graph.sourceFiles);
  return { rel, resolve, describeEdge: scanner.describeEdge, ...graph.result };
}

/**
 * Visitors that make each report (`{ messageId, data }`) on the import whose
 * specifier resolves to its target, or on the first line when none does.
 */
export function reportAtImports(context, resolve, reportsByTarget) {
  const reportAll = (where, target) => {
    for (const report of reportsByTarget.get(target) ?? []) context.report({ ...where, ...report });
    reportsByTarget.delete(target);
  };
  const atSpecifier = (node, specifier) => {
    if (typeof specifier === 'string' && specifier.startsWith('.')) {
      reportAll({ node }, resolve(specifier));
    }
  };
  return {
    Literal: (node) => atSpecifier(node, node.value),
    TemplateLiteral: (node) => {
      if (node.expressions.length === 0) atSpecifier(node, node.quasis[0].value.cooked);
    },
    'Program:exit': () => {
      for (const target of [...reportsByTarget.keys()]) {
        reportAll({ loc: { line: 1, column: 0 } }, target);
      }
    },
  };
}

/** The option both rules take: the source tree to scan, gitnexus/src by default. */
export const rootOption = {
  type: 'object',
  properties: { root: { type: 'string' } },
  additionalProperties: false,
};

/** `[target, report]` pairs grouped by target. */
export function byTarget(pairs) {
  const grouped = new Map();
  for (const [target, report] of pairs)
    grouped.set(target, [...(grouped.get(target) ?? []), report]);
  return grouped;
}

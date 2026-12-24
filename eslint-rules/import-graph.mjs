/**
 * The import graph behind `import-layer-boundary` and `no-static-import-cycle`.
 *
 * ESLint checks one file at a time, but both checks need every file's imports.
 * This module scans the whole source tree with the same TypeScript scanner and
 * baseline the Vitest gate uses (gitnexus/test/helpers/), then keeps it fresh
 * for long-running editor processes:
 * - the linted file is checked from its live text, without storing that text,
 *   so unsaved edits never leak into other files' results;
 * - every REFRESH_MS, files changed on disk are re-read, and all files are
 *   re-read when one is added or removed, since that can change any resolution.
 */
import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const gitnexusDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'gitnexus');
const SOURCE_ROOT = path.join(gitnexusDir, 'src');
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

/** The option both rules take: the source tree to scan, gitnexus/src by default. */
export const rootOption = {
  type: 'object',
  properties: { root: { type: 'string' } },
  additionalProperties: false,
};

/** Per source root: each file's saved text, mtime and imports, and their analysis. */
const diskGraphs = new Map();

function cacheEntry(root, file, text, mtimeMs, sourceFiles) {
  return { mtimeMs, text, ...scanner.importsOfFile(root, file, text, sourceFiles) };
}

function refreshFromDisk(graph, root) {
  const files = scanner.listSourceFiles(root);
  const sameFiles =
    files.length === graph.sourceFiles.size && files.every((f) => graph.sourceFiles.has(f));
  if (!sameFiles) {
    graph.sourceFiles = new Set(files);
    graph.byFile.clear();
  }
  for (const file of files) {
    const full = path.join(root, file);
    const { mtimeMs } = statSync(full);
    if (graph.byFile.get(file)?.mtimeMs === mtimeMs) continue;
    graph.byFile.set(
      file,
      cacheEntry(root, file, readFileSync(full, 'utf8'), mtimeMs, graph.sourceFiles),
    );
    graph.analysis = undefined;
  }
  graph.checkedAt = Date.now();
}

function diskGraph(root) {
  let graph = diskGraphs.get(root);
  if (!graph) {
    graph = { byFile: new Map(), sourceFiles: new Set(), checkedAt: 0 };
    diskGraphs.set(root, graph);
  }
  if (Date.now() - graph.checkedAt > REFRESH_MS) refreshFromDisk(graph, root);
  return graph;
}

/** Layer violations and cycles the baseline does not list. */
function analyse(edges) {
  const acceptedEdges = new Set(baseline.BASELINE_LAYER_VIOLATIONS);
  const acceptedCycles = new Set(baseline.BASELINE_INITIALIZATION_CYCLES);
  const outgoing = new Map();
  for (const { source, target } of edges) {
    outgoing.set(source, [...(outgoing.get(source) ?? []), target]);
  }
  return {
    edges,
    outgoing,
    layer: scanner
      .findLayerViolations(edges, baseline.LOWER_LAYER, baseline.UPPER_LAYERS)
      .filter((e) => !acceptedEdges.has(scanner.describeEdge(e))),
    cycles: scanner
      .findInitializationCycles(edges)
      .filter((files) => !acceptedCycles.has(scanner.describeCycle(files))),
  };
}

const inLayer = (file, layers) => layers.includes(scanner.layerOf(file));

/**
 * For a lower-layer file: each of its imports that leaves the lower layer and
 * leads, without entering an upper layer, to a new layer violation. Lets the
 * file that leaves `core` be flagged, not only the last hop.
 */
function crossingsOutOfCore(analysis, file) {
  const { LOWER_LAYER, UPPER_LAYERS } = baseline;
  if (!inLayer(file, [LOWER_LAYER]) || analysis.layer.length === 0) return [];
  const crossings = [];
  for (const start of new Set(analysis.outgoing.get(file) ?? [])) {
    if (inLayer(start, [LOWER_LAYER, ...UPPER_LAYERS])) continue;
    const reached = new Set([start]);
    const queue = [start];
    for (const current of queue) {
      for (const next of analysis.outgoing.get(current) ?? []) {
        if (reached.has(next) || inLayer(next, UPPER_LAYERS)) continue;
        reached.add(next);
        queue.push(next);
      }
    }
    for (const violation of analysis.layer) {
      if (reached.has(violation.source)) crossings.push([start, violation]);
    }
  }
  return crossings;
}

/**
 * What the two rules report in the linted file, from its live text:
 * `layer` and `cycles` are `[imported file, message data]` pairs, `unresolved`
 * is `[specifier, message data]` pairs, and `resolve` maps a specifier written
 * in the file to the file it imports, or to itself when it resolves to none.
 * Undefined when the file is outside the scanned tree.
 */
export function importGraphFor(context) {
  if (loadError) throw loadError;
  const root = context.options[0]?.root ?? SOURCE_ROOT;
  const file = path.relative(root, context.filename).split(path.sep).join('/');
  if (file.startsWith('..') || path.isAbsolute(file) || !scanner.SOURCE_FILE.test(file)) {
    return undefined;
  }
  const graph = diskGraph(root);
  const text = context.sourceCode.text;

  let analysis;
  let own = graph.byFile.get(file);
  if (own?.text === text) {
    analysis = graph.analysis ??= analyse([...graph.byFile.values()].flatMap((e) => e.edges));
  } else {
    // Unsaved or new file: swap its imports in for this lint only.
    own = scanner.importsOfFile(root, file, text, graph.sourceFiles);
    const saved = [...graph.byFile].flatMap(([name, entry]) => (name === file ? [] : entry.edges));
    analysis = analyse([...saved, ...own.edges]);
  }

  const layer = [
    ...analysis.layer
      .filter((e) => e.source === file)
      .map((e) => [e.target, { edge: scanner.describeEdge(e) }]),
    ...crossingsOutOfCore(analysis, file).map(([start, e]) => [
      start,
      { edge: scanner.describeEdge(e) },
    ]),
  ];
  // Neither check can follow these, so they hide violations; entries read `file: specifier`.
  const acceptedUnresolved = new Set(baseline.BASELINE_COMPUTED_IMPORTS);
  const unresolved = own.unresolved
    .filter((entry) => !acceptedUnresolved.has(entry))
    .map((entry) => entry.slice(file.length + 2))
    .map((specifier) => [specifier, { specifier }]);
  // A cycle's files repeat the first last, so this file's hop is the import of the next one.
  const cycles = analysis.cycles.flatMap((files) => {
    const index = files.indexOf(file);
    return index === -1 ? [] : [[files[index + 1], { cycle: scanner.describeCycle(files) }]];
  });
  // An import that resolves to nothing is keyed by its own specifier, as `unresolved` is.
  const resolve = (specifier) =>
    scanner.resolveRelative(root, file, specifier, graph.sourceFiles) ?? specifier;
  return { file, layer, cycles, unresolved, resolve, computedImport: scanner.COMPUTED_IMPORT };
}

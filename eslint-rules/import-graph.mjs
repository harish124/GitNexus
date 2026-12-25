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
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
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

/** The real path, so a checkout opened through a symlink matches the scan; a new file's folder is resolved instead. */
function realPath(file) {
  try {
    return realpathSync.native(file);
  } catch {
    const dir = path.dirname(file);
    return dir === file ? file : path.join(realPath(dir), path.basename(file));
  }
}

/** Per source root: each file's saved text, mtime and imports, and their analysis. */
const diskGraphs = new Map();

function cacheEntry(root, file, text, mtimeMs, sourceFiles) {
  let imports;
  try {
    imports = scanner.importsOfFile(root, file, text, sourceFiles);
  } catch {
    // A saved file that does not parse gets ESLint's own parse error when linted;
    // it must not abort linting every other file.
    imports = { edges: [], unresolved: [] };
  }
  const jsonPaths = [
    ...imports.edges.map((e) => e.target),
    ...imports.unresolved.map((entry) =>
      path.posix.join(path.posix.dirname(file), entry.slice(file.length + 2)),
    ),
  ].filter((target) => target.endsWith('.json'));
  return { mtimeMs, text, jsonPaths, jsonState: jsonState(root, jsonPaths), ...imports };
}

/** Which of a file's JSON imports exist: JSON files are not listed, so their adds and deletes show here. */
const jsonState = (root, jsonPaths) =>
  jsonPaths.map((target) => (existsSync(path.join(root, target)) ? 1 : 0)).join('');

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
    const cached = graph.byFile.get(file);
    if (cached?.mtimeMs === mtimeMs && cached.jsonState === jsonState(root, cached.jsonPaths)) {
      continue;
    }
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

/** Files reachable from `from` without entering an upper layer, `from` included. */
function reachableBelowUpper(analysis, from) {
  const reached = new Set(from);
  const queue = [...reached];
  for (const current of queue) {
    for (const next of analysis.outgoing.get(current) ?? []) {
      if (reached.has(next) || inLayer(next, baseline.UPPER_LAYERS)) continue;
      reached.add(next);
      queue.push(next);
    }
  }
  return reached;
}

/**
 * For a file on a path out of the lower layer: each of its imports that leads,
 * without entering an upper layer, to a new layer violation. Flags every hop
 * of the path, not only the last; a lower-to-lower import is left to the
 * lower-layer file it reaches.
 */
function hopsToViolations(analysis, file) {
  const { LOWER_LAYER, UPPER_LAYERS } = baseline;
  if (analysis.layer.length === 0 || inLayer(file, UPPER_LAYERS)) return [];
  const inLower = inLayer(file, [LOWER_LAYER]);
  analysis.fromLower ??= reachableBelowUpper(
    analysis,
    [...analysis.outgoing.keys()].filter((f) => inLayer(f, [LOWER_LAYER])),
  );
  if (!analysis.fromLower.has(file)) return [];
  const hops = [];
  for (const start of new Set(analysis.outgoing.get(file) ?? [])) {
    if (inLayer(start, UPPER_LAYERS) || (inLower && inLayer(start, [LOWER_LAYER]))) continue;
    const reached = reachableBelowUpper(analysis, [start]);
    for (const violation of analysis.layer) {
      if (reached.has(violation.source)) hops.push([start, violation]);
    }
  }
  return hops;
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
  const root = realPath(context.options[0]?.root ?? SOURCE_ROOT);
  const file = path.relative(root, realPath(context.filename)).split(path.sep).join('/');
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
    ...hopsToViolations(analysis, file).map(([start, e]) => [
      start,
      { edge: scanner.describeEdge(e) },
    ]),
  ];
  // Neither check can follow these, so they hide violations; entries read `file: specifier`.
  // Counted, as the Vitest gate does: one baseline line excuses one import.
  const accepted = [...baseline.BASELINE_COMPUTED_IMPORTS];
  const unresolved = own.unresolved
    .filter((entry) => {
      const index = accepted.indexOf(entry);
      if (index !== -1) accepted.splice(index, 1);
      return index === -1;
    })
    .map((entry) => entry.slice(file.length + 2))
    .map((specifier) => [specifier, { specifier }]);
  // A cycle's files repeat the first last, so this file's hop is the import of the next one.
  const cycles = analysis.cycles.flatMap((files) => {
    const index = files.indexOf(file);
    return index === -1 ? [] : [[files[index + 1], { cycle: scanner.describeCycle(files) }]];
  });
  // An import that resolves to nothing is keyed by its own specifier, as `unresolved` is.
  // `commonJs`: an `import x = require()`, resolved by CommonJS rules in any file.
  const resolve = (specifier, commonJs) =>
    scanner.resolveRelative(
      root,
      file,
      specifier,
      graph.sourceFiles,
      commonJs || scanner.isCommonJsFile(file),
    ) ?? specifier;
  return { file, layer, cycles, unresolved, resolve, computedImport: scanner.COMPUTED_IMPORT };
}
